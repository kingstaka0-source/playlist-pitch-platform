import type { Prisma, PrismaClient } from "@prisma/client";

const DAY_MS = 86400000;
const MAX_COHORT = 5000;
type Scope = Prisma.ArtistWhereInput;
type StageCounts = {
    linked: number; track: number; pitch: number; sent: number; delivered: number;
};

export function buildActivationStages(counts: StageCounts) {
    const ordered = [
        { key: "linked", count: counts.linked },
        { key: "track", count: counts.track },
        { key: "pitch", count: counts.pitch },
        { key: "sent", count: counts.sent },
        { key: "delivered", count: counts.delivered }
    ];
    return ordered.map((stage, index) => {
        const preceding = index === 0 ? null : ordered[index - 1].count;
        if (!Number.isSafeInteger(stage.count) || stage.count < 0 ||
            (preceding !== null && stage.count > preceding)) throw new Error("INVALID_ACTIVATION_COUNTS");
        return {
            ...stage,
            shareOfCohort: counts.linked > 0 ? stage.count / counts.linked : null,
            shareOfPreceding: preceding !== null && preceding > 0 ? stage.count / preceding : null
        };
    });
}

const hasTrack: Scope = { tracks: { some: {} } };
function withPitch(pitch: Prisma.PitchWhereInput): Scope {
    return { tracks: { some: { matches: { some: { pitch: { is: pitch } } } } } };
}
const hasPitch = withPitch({});
const sentPitch: Prisma.PitchWhereInput = { status: "SENT", sentAt: { not: null } };
const hasSent = withPitch(sentPitch);
const hasDelivered = withPitch({
    ...sentPitch, channel: "EMAIL", deliveryStatus: "DELIVERED",
    deliveredAt: { not: null }, providerMessageId: { not: null }
});
const withSubscriptionReference: Scope = {
    stripeCustomerId: { not: null }, stripeSubscriptionId: { not: null }
};

async function readProgress(tx: Prisma.TransactionClient, scope: Scope) {
    const [
        linked, track, pitch, sent, delivered, submission, free, trialing, proActive,
        linkedProActive, pastDue, cancelAtPeriodEnd, distribution
    ] = await Promise.all([
        tx.artist.count({ where: scope }),
        tx.artist.count({ where: { AND: [scope, hasTrack] } }),
        tx.artist.count({ where: { AND: [scope, hasPitch] } }),
        tx.artist.count({ where: { AND: [scope, hasSent] } }),
        tx.artist.count({ where: { AND: [scope, hasDelivered] } }),
        tx.artist.count({ where: { AND: [scope, { submissions: { some: {} } }] } }),
        tx.artist.count({ where: { AND: [scope, { plan: "FREE" }] } }),
        tx.artist.count({ where: { AND: [scope, { subscriptionStatus: "TRIALING" }] } }),
        tx.artist.count({ where: { AND: [scope, { plan: "PRO", subscriptionStatus: "ACTIVE" }] } }),
        tx.artist.count({ where: { AND: [scope, { plan: "PRO", subscriptionStatus: "ACTIVE" }, withSubscriptionReference] } }),
        tx.artist.count({ where: { AND: [scope, { subscriptionStatus: "PAST_DUE" }] } }),
        tx.artist.count({ where: { AND: [scope, { cancelAtPeriodEnd: true }] } }),
        tx.artist.groupBy({ by: ["plan", "subscriptionStatus"], where: scope,
            _count: { _all: true }, orderBy: [{ plan: "asc" }, { subscriptionStatus: "asc" }] })
    ]);
    if (distribution.reduce((sum, item) => sum + item._count._all, 0) !== linked ||
        linkedProActive > proActive) throw new Error("INCONSISTENT_BILLING_COUNTS");
    return {
        activation: buildActivationStages({ linked, track, pitch, sent, delivered }),
        artistsWithSubmissions: submission,
        billing: { free, trialing, proActive, linkedProActive, pastDue, cancelAtPeriodEnd,
            distribution: distribution.map(row => ({ plan: row.plan, status: row.subscriptionStatus, count: row._count._all })) }
    };
}

export async function getAcquisitionFunnel(prisma: PrismaClient, founderId: string, now = new Date()) {
    if (!founderId) throw new Error("FOUNDER_REQUIRED");
    const from = new Date(now.getTime() - 30 * DAY_MS);
    // The founder's known account is excluded. No assumption about other test accounts.
    const scope: Scope = { AND: [{ clerkUserId: { not: null } }, { clerkUserId: { not: founderId } }] };
    return prisma.$transaction(async tx => {
        const tracking = await tx.businessLifecycleTracking.findUnique({ where: { id: "v1" },
            select: { startedAt: true } });
        const current = await readProgress(tx, scope);
        let recent: {
            status: "available"; observedFrom: string; partialCoverage: boolean;
            progress: Awaited<ReturnType<typeof readProgress>>;
        } | { status: "unavailable"; reason: "NOT_TRACKED" | "COHORT_LIMIT" } = {
            status: "unavailable", reason: "NOT_TRACKED"
        };
        if (tracking && tracking.startedAt < now) {
            const observedFrom = tracking.startedAt > from ? tracking.startedAt : from;
            // Each recorded link (including relinks) maps to a profile. No historical signup
            // claim is made. Only still-linked profiles enter the recent cohort.
            const ids = await tx.businessLifecycleEvent.groupBy({
                by: ["profileId"],
                where: { role: "ARTIST", kind: "ROLE_LINKED", occurredAt: { gte: observedFrom, lt: now } },
                orderBy: { profileId: "asc" }, take: MAX_COHORT + 1
            });
            if (ids.length > MAX_COHORT) recent = { status: "unavailable", reason: "COHORT_LIMIT" };
            else {
                const progress = await readProgress(tx, { AND: [scope, { id: { in: ids.map(row => row.profileId) } }] });
                recent = { status: "available", observedFrom: observedFrom.toISOString(),
                    partialCoverage: tracking.startedAt > from, progress };
            }
        }
        return {
            ok: true as const, asOf: now.toISOString(), from: from.toISOString(),
            current, recent,
            coverage: {
                founderExcluded: true, otherTestsSeparatelyIdentified: false,
                visitorCount: null, signupConversion: null, trialToPaidConversion: null, renewalRate: null,
                sourceAttribution: null, paymentVerification: "SEE_REVENUE" as const
            }
        };
    }, { isolationLevel: "RepeatableRead", maxWait: 5000, timeout: 20000 });
}
