import type { Prisma } from "@prisma/client";

type Period = { key: string; start: Date; end: Date; partial: boolean };
const empty = () => ({ artistLinks: 0, curatorLinks: 0, artistDepartures: 0, curatorDepartures: 0,
    clerkDepartures: 0, curatorReviewers: 0, scheduledCancellations: 0, canceledStates: 0, trialToActive: 0 });
export async function getLifecycleOverview(tx: Prisma.TransactionClient, periods: Period[], now: Date) {
    const tracking = await tx.businessLifecycleTracking.findUnique({ where: { id: "v1" } });
    if (!tracking) throw new Error("BUSINESS_LIFECYCLE_NOT_INITIALIZED");
    const since = tracking.startedAt;
    const start = periods[0].start > since ? periods[0].start : since;
    // Aggregate in PostgreSQL; identities never leave this query.
    const groups = await tx.$queryRaw<{ month: string; role: string; kind: string; source: string; count: number }[]>`
        SELECT to_char("occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM') AS month,
               "role", "kind", "source", COUNT(*)::int AS count
        FROM "BusinessLifecycleEvent"
        WHERE "occurredAt" >= (${start.toISOString()}::timestamptz AT TIME ZONE 'UTC') AND "occurredAt" < (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        GROUP BY 1, 2, 3, 4
    `;
    const reviews = await tx.$queryRaw<{ month: string; count: number }[]>`
        SELECT to_char("occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM') AS month,
               COUNT(DISTINCT "profileId")::int AS count
        FROM "BusinessLifecycleEvent"
        WHERE "occurredAt" >= (${start.toISOString()}::timestamptz AT TIME ZONE 'UTC') AND "occurredAt" < (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC') AND "role" = 'CURATOR' AND "kind" = 'CURATOR_REVIEWED'
        GROUP BY 1
    `;
    const months = periods.map(period => {
        if (period.end <= since) return { month: period.key, partial: period.partial, partialCoverage: false, counts: null };
        const counts = empty();
        for (const row of groups.filter(group => group.month === period.key)) {
            if (row.kind === "ROLE_LINKED" && row.role === "ARTIST") counts.artistLinks += row.count;
            if (row.kind === "ROLE_LINKED" && row.role === "CURATOR") counts.curatorLinks += row.count;
            if (row.kind === "ROLE_LEFT" && row.role === "ARTIST") counts.artistDepartures += row.count;
            if (row.kind === "ROLE_LEFT" && row.role === "CURATOR") counts.curatorDepartures += row.count;
            if (row.kind === "ROLE_LEFT" && row.source === "CLERK_VERIFIED") counts.clerkDepartures += row.count;
            if (row.kind === "CANCEL_SCHEDULED") counts.scheduledCancellations += row.count;
            if (row.kind === "SUBSCRIPTION_CANCELED") counts.canceledStates += row.count;
            if (row.kind === "TRIAL_TO_ACTIVE") counts.trialToActive += row.count;
        }
        counts.curatorReviewers = reviews.find(row => row.month === period.key)?.count ?? 0;
        return { month: period.key, partial: period.partial, partialCoverage: period.start < since, counts };
    });
    return {
        startedAt: since.toISOString(),
        clerkWebhookConfigured: !!process.env.CLERK_LIFECYCLE_WEBHOOK_SIGNING_SECRET,
        clerkFirstVerifiedAt: tracking.clerkFirstVerifiedAt?.toISOString() ?? null,
        clerkLastVerifiedAt: tracking.clerkLastVerifiedAt?.toISOString() ?? null,
        months,
        // No paid churn or conversion rate until verified invoice/cohort data exists.
        paidChurn: null, trialConversion: null
    };
}
