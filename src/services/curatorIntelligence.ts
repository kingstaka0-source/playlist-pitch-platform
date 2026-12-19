import type { PrismaClient, Prisma } from "@prisma/client";

const DAY_MS = 24 * 60 * 60 * 1000;
const TOP_REVIEWERS = 20;
type StatusRow = { status: string; _count: { _all: number } };

function summarizeStatuses(rows: StatusRow[], expected: string[]) {
    const result = new Map<string, number>(expected.map(status => [status, 0] as const));
    let total = 0;
    for (const row of rows) {
        result.set(row.status, (result.get(row.status) ?? 0) + row._count._all);
        total += row._count._all;
    }
    return { total, byStatus: Object.fromEntries(result) };
}

// Existing records only. No external API, metadata, emails, or write operations.
export async function getCuratorIntelligence(prisma: PrismaClient, now = new Date()) {
    const from = new Date(now.getTime() - 30 * DAY_MS);
    const staleBefore = new Date(now.getTime() - 7 * DAY_MS);
    const window = { gte: from, lt: now };
    const open: Prisma.SubmissionWhereInput = { status: { in: ["PENDING", "IN_REVIEW"] } };
    const reviewed: Prisma.SubmissionWhereInput = {
        status: { in: ["ACCEPTED", "REJECTED"] }, reviewedAt: window
    };
    const linked: Prisma.CuratorWhereInput = { clerkUserId: { not: null } };
    const verifiedClaim: Prisma.PlaylistClaimWhereInput = { status: "VERIFIED" };
    const lead: Prisma.AgentLeadWhereInput = { leadType: "CURATOR" };

    return prisma.$transaction(async tx => {
        const [
            curatorProfiles, linkedProfiles, profilesWithPlaylist, verifiedClaimCurators,
            linkedVerifiedClaimCurators, reviewerCount, linkedReviewerCount,
            playlistCount, spotifyReferenceCount, claimRows, newlyVerifiedClaims,
            submissionRows, receivedRows, reviewedRows, staleOpen, openCurators,
            leadRows, newLeads, outreachEligible, reviewerGroups
        ] = await Promise.all([
            tx.curator.count(),
            tx.curator.count({ where: linked }),
            tx.curator.count({ where: { playlists: { some: {} } } }),
            tx.curator.count({ where: { claims: { some: verifiedClaim } } }),
            tx.curator.count({ where: { ...linked, claims: { some: verifiedClaim } } }),
            tx.curator.count({ where: { submissions: { some: reviewed } } }),
            tx.curator.count({ where: { ...linked, submissions: { some: reviewed } } }),
            tx.playlist.count(),
            tx.playlist.count({ where: { spotifyPlaylistId: { not: null } } }),
            tx.playlistClaim.groupBy({ by: ["status"], _count: { _all: true } }),
            tx.playlistClaim.count({ where: { ...verifiedClaim, verifiedAt: window } }),
            tx.submission.groupBy({ by: ["status"], _count: { _all: true } }),
            tx.submission.groupBy({ by: ["status"], where: { submittedAt: window }, _count: { _all: true } }),
            tx.submission.groupBy({ by: ["status"], where: reviewed, _count: { _all: true } }),
            tx.submission.count({ where: { ...open, submittedAt: { lt: staleBefore } } }),
            tx.curator.count({ where: { submissions: { some: open } } }),
            tx.agentLead.groupBy({ by: ["status"], where: lead, _count: { _all: true } }),
            tx.agentLead.count({ where: { ...lead, createdAt: window } }),
            tx.agentLead.count({ where: { ...lead, outreachAllowed: true } }),
            // Select at most 20 reviewers with actual terminal decisions in the window.
            tx.submission.groupBy({
                by: ["curatorId"], where: reviewed, _count: { curatorId: true },
                orderBy: [{ _count: { curatorId: "desc" } }, { curatorId: "asc" }],
                take: TOP_REVIEWERS
            })
        ]);

        const selectedIds = reviewerGroups.map(row => row.curatorId);
        const [names, decisions] = selectedIds.length ? await Promise.all([
            tx.curator.findMany({
                where: { id: { in: selectedIds } },
                select: { id: true, name: true, clerkUserId: true }
            }),
            tx.submission.groupBy({
                by: ["curatorId", "status"], where: { ...reviewed, curatorId: { in: selectedIds } },
                _count: { _all: true }
            })
        ]) : [[], []];
        const namesById = new Map(names.map(row => [row.id, row]));
        const decisionByCurator = new Map<string, { accepted: number; rejected: number }>();
        for (const row of decisions) {
            const counts = decisionByCurator.get(row.curatorId) ?? { accepted: 0, rejected: 0 };
            if (row.status === "ACCEPTED") counts.accepted += row._count._all;
            if (row.status === "REJECTED") counts.rejected += row._count._all;
            decisionByCurator.set(row.curatorId, counts);
        }
        const reviewers = reviewerGroups.map(row => {
            const profile = namesById.get(row.curatorId);
            const counts = decisionByCurator.get(row.curatorId) ?? { accepted: 0, rejected: 0 };
            return {
                name: profile?.name || "Unknown curator",
                linkedAccount: Boolean(profile?.clerkUserId),
                decisions: row._count.curatorId,
                ...counts
            };
        });
        const submissionStatuses = ["PENDING", "IN_REVIEW", "ACCEPTED", "REJECTED"];
        const all = summarizeStatuses(submissionRows, submissionStatuses);
        const received = summarizeStatuses(receivedRows, submissionStatuses);
        const decided = summarizeStatuses(reviewedRows, ["ACCEPTED", "REJECTED"]);
        const claims = summarizeStatuses(claimRows, ["PENDING", "VERIFIED", "REJECTED"]);
        const currentOpen = all.byStatus.PENDING + all.byStatus.IN_REVIEW;

        return {
            ok: true as const, asOf: now.toISOString(), from: from.toISOString(),
            curators: {
                profiles: curatorProfiles, linkedProfiles, unlinkedProfiles: curatorProfiles - linkedProfiles,
                profilesWithPlaylist, verifiedClaimCurators, linkedVerifiedClaimCurators,
                reviewersLast30Days: reviewerCount, linkedReviewersLast30Days: linkedReviewerCount
            },
            playlists: { total: playlistCount, withSpotifyReference: spotifyReferenceCount,
                claims, newlyVerifiedClaims },
            submissions: {
                all, receivedLast30Days: received, decisionsLast30Days: decided,
                currentOpen, openOlderThan7Days: staleOpen, curatorsWithOpen: openCurators
            },
            reviewers,
            recruitment: {
                leads: summarizeStatuses(leadRows, []),
                createdLast30Days: newLeads, markedOutreachAllowed: outreachEligible
            },
            coverage: {
                testFounderRecordsNotSeparated: true,
                recruitmentConversionAttributionAvailable: false,
                historicalDecisionEventsAvailable: false
            }
        };
    }, { isolationLevel: "RepeatableRead", maxWait: 5000, timeout: 20000 });
}
