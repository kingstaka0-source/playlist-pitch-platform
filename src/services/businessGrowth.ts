import type { PrismaClient } from "@prisma/client";

const TIME_ZONE = "Europe/Amsterdam";
const MONTH_COUNTS = [3, 6, 12] as const;
export type GrowthMonthCount = typeof MONTH_COUNTS[number];

// A month boundary is local midnight, not UTC midnight. The formatter uses
// the actual Amsterdam UTC offset at that instant (including summer time).
const calendar = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
});
function dateParts(date: Date) {
    const parts = calendar.formatToParts(date);
    function part(name: Intl.DateTimeFormatPartTypes) {
        return Number(parts.find(p => p.type === name)?.value);
    }
    return { year: part("year"), month: part("month"), day: part("day"),
        hour: part("hour"), minute: part("minute"), second: part("second") };
}
function startOfMonth(year: number, zeroBasedMonth: number) {
    const utc = new Date(Date.UTC(year, zeroBasedMonth, 1));
    const local = dateParts(utc);
    const localAsUtc = Date.UTC(local.year, local.month - 1, local.day,
        local.hour, local.minute, local.second);
    return new Date(utc.getTime() - (localAsUtc - utc.getTime()));
}
export function parseGrowthMonthCount(value: unknown): GrowthMonthCount | null {
    if (value === undefined) return 12;
    if (value === "3") return 3;
    if (value === "6") return 6;
    if (value === "12") return 12;
    return null;
}
export function growthPeriods(now: Date, count: GrowthMonthCount) {
    const current = dateParts(now);
    return Array.from({ length: count }, (_, index) => {
        const offset = current.month - count + index;
        const calendarDate = new Date(Date.UTC(current.year, offset, 1));
        const key = calendarDate.toISOString().slice(0, 7);
        const start = startOfMonth(current.year, offset);
        const next = startOfMonth(current.year, offset + 1);
        const partial = index === count - 1;
        return { key, start, end: partial ? now : next, partial };
    });
}

// Only aggregate database counts. No identities, customer records, Stripe API
// calls, external Clerk queries, or changes to account/billing behavior.
export async function getBusinessGrowthOverview(
    prisma: PrismaClient, count: GrowthMonthCount, founderUserId: string, now = new Date()
) {
    const periods = growthPeriods(now, count);
    const linked = { clerkUserId: { not: null } } as const;
    return prisma.$transaction(async tx => {
        const [artistProfiles, linkedArtists, founderArtists, curatorProfiles, linkedCurators,
            founderCurators, proActiveWithStripeReference, trialStatus, pastDueStatus,
            pendingCancellation, distribution] = await Promise.all([
            tx.artist.count(),
            tx.artist.count({ where: linked }),
            tx.artist.count({ where: { clerkUserId: founderUserId } }),
            tx.curator.count(),
            tx.curator.count({ where: linked }),
            tx.curator.count({ where: { clerkUserId: founderUserId } }),
            tx.artist.count({ where: { ...linked, plan: "PRO", subscriptionStatus: "ACTIVE",
                stripeSubscriptionId: { not: null }, stripeCustomerId: { not: null } } }),
            tx.artist.count({ where: { ...linked, subscriptionStatus: "TRIALING" } }),
            tx.artist.count({ where: { ...linked, subscriptionStatus: "PAST_DUE" } }),
            tx.artist.count({ where: { ...linked, cancelAtPeriodEnd: true } }),
            tx.artist.groupBy({ by: ["plan", "subscriptionStatus"], where: linked,
                _count: { _all: true }, orderBy: [{ plan: "asc" }, { subscriptionStatus: "asc" }] })
        ]);
        const months = await Promise.all(periods.map(async period => {
            const createdAt = { gte: period.start, lt: period.end };
            const [artistProfilesCreated, curatorProfilesCreated, artistsAddingTracks] = await Promise.all([
                tx.artist.count({ where: { ...linked, createdAt } }),
                tx.curator.count({ where: { ...linked, createdAt } }),
                tx.artist.count({ where: { ...linked, tracks: { some: { createdAt } } } })
            ]);
            return { month: period.key, partial: period.partial, artistProfilesCreated,
                curatorProfilesCreated, artistsAddingTracks };
        }));
        return {
            asOf: now.toISOString(), timeZone: TIME_ZONE, monthCount: count,
            current: {
                artists: { profiles: artistProfiles, linked: linkedArtists,
                    unlinked: artistProfiles - linkedArtists, founderLinked: founderArtists },
                curators: { profiles: curatorProfiles, linked: linkedCurators,
                    unlinked: curatorProfiles - linkedCurators, founderLinked: founderCurators }
            },
            months,
            billing: {
                proActiveWithStripeReference, trialStatus, pastDueStatus, pendingCancellation,
                distribution: distribution.map(row => ({ plan: row.plan,
                    status: row.subscriptionStatus, count: row._count._all })),
                paymentVerification: "NOT_RECONCILED" as const
            },
            lifecycle: {
                exactRegistrations: null, departedAccounts: null, netGrowth: null,
                paidChurn: null, trialConversion: null, curatorActivity: null
            },
            coverage: {
                linkedProfilesAreCurrentRecords: true,
                testRecordsSeparatelyIdentified: false,
                historicalLinkDatesAvailable: false,
                accountClosureHistoryAvailable: false
            }
        };
    }, { isolationLevel: "RepeatableRead", maxWait: 5000, timeout: 20000 });
}
