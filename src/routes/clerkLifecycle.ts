import type { Request, Response } from "express";
import { verifyWebhook } from "@clerk/express/webhooks";
import { createClerkClient } from "@clerk/backend";
import { prisma } from "../db";
import { accountHash } from "../services/campaignAttribution";

// Reporting only. Never deletes the local account, changes entitlements, or cancels Stripe.
export async function clerkLifecycleWebhookHandler(req: Request, res: Response) {
    const secret = process.env.CLERK_LIFECYCLE_WEBHOOK_SIGNING_SECRET;
    if (!secret) return res.status(503).json({ error: "CLERK_LIFECYCLE_NOT_CONFIGURED" });
    if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: "INVALID_WEBHOOK_BODY" });
    let event;
    try {
        event = await verifyWebhook(req, { signingSecret: secret });
    } catch {
        return res.status(400).json({ error: "INVALID_WEBHOOK_SIGNATURE" });
    }
    if (event.type !== "user.deleted") return res.json({ received: true, ignored: true });
    const data = event.data as { id?: unknown; deleted?: unknown };
    if (data.deleted !== true || typeof data.id !== "string" || !/^user_[A-Za-z0-9_]{1,160}$/.test(data.id)) {
        return res.status(400).json({ error: "INVALID_DELETION_EVENT" });
    }
    const userId = data.id;
    try {
        const [artist, curator] = await Promise.all([
            prisma.artist.findUnique({ where: { clerkUserId: userId }, select: { id: true } }),
            prisma.curator.findUnique({ where: { clerkUserId: userId }, select: { id: true } })
        ]);
        // A signed synthetic test event must not mark a real existing identity as gone.
        let confirmed = false;
        const attribution = await prisma.marketingCampaignVisit.findUnique({ where: { accountHash: accountHash(userId) }, select: { tokenHash: true } });
        if (artist || curator || attribution) {
            const apiSecret = process.env.CLERK_SECRET_KEY;
            if (!apiSecret) throw new Error("CLERK_API_NOT_CONFIGURED");
            const client = createClerkClient({ secretKey: apiSecret });
            try {
                await client.users.getUser(userId);
            } catch (error) {
                const code = error && typeof error === "object" && "status" in error ? error.status : null;
                if (code !== 404) throw error;
                confirmed = true;
            }
        }
        await prisma.$transaction(async tx => {
            // Lock current profile rows before writing state, so repeated delivery or later
            // local unlinking cannot count the same departure twice.
            if (confirmed) {
                await tx.marketingCampaignVisit.deleteMany({ where: { accountHash: accountHash(userId) } });
                const artists = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Artist" WHERE "clerkUserId" = ${userId} FOR UPDATE`;
                const curators = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Curator" WHERE "clerkUserId" = ${userId} FOR UPDATE`;
                for (const profile of artists) await tx.$queryRaw`SELECT tr_business_role_transition('ARTIST', ${profile.id}, false, 'CLERK_VERIFIED') AS recorded`;
                for (const profile of curators) await tx.$queryRaw`SELECT tr_business_role_transition('CURATOR', ${profile.id}, false, 'CLERK_VERIFIED') AS recorded`;
            }
            const now = new Date();
            await tx.businessLifecycleTracking.updateMany({ where: { id: "v1", clerkFirstVerifiedAt: null }, data: { clerkFirstVerifiedAt: now } });
            await tx.businessLifecycleTracking.update({ where: { id: "v1" }, data: { clerkLastVerifiedAt: now } });
        });
        return res.json({ received: true });
    } catch {
        // Separate endpoint: failing reporting deliveries retry without affecting billing or sign-in.
        console.warn("CLERK_LIFECYCLE: Reporting delivery failed.");
        return res.status(503).json({ error: "CLERK_LIFECYCLE_RETRY" });
    }
}
