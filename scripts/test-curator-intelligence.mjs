import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const mod = await import(pathToFileURL(resolve(process.argv[2] || "dist/services/curatorIntelligence.js")).href);
const getCuratorIntelligence = mod.getCuratorIntelligence ?? mod.default?.getCuratorIntelligence;
const now = new Date("2026-12-19T15:00:00Z");
const since = new Date("2026-11-19T15:00:00Z");
const cutoff = new Date("2026-12-12T15:00:00Z");
const window = { gte: since, lt: now };
const review = { status: { in: ["ACCEPTED", "REJECTED"] }, reviewedAt: window };
const open = { status: { in: ["PENDING", "IN_REVIEW"] } };
const linked = { clerkUserId: { not: null } };
const verified = { status: "VERIFIED" };
const rows = values => Object.entries(values).map(([status, count]) => ({ status, _count: { _all: count } }));
const lead = { leadType: "CURATOR" };

function stub(expectations) {
    return async args => {
        assert.ok(expectations.length, "Unexpected read");
        const [expected, result] = expectations.shift();
        assert.deepEqual(args, expected);
        return result;
    };
}
function fixture(empty = false) {
    const groups = empty ? [] : [{ curatorId: "c1", _count: { curatorId: 3 } }];
    const db = {
        curator: {
            count: stub([
                [undefined, 100], [{ where: linked }, 2], [{ where: { playlists: { some: {} } } }, 80],
                [{ where: { claims: { some: verified } } }, 1],
                [{ where: { ...linked, claims: { some: verified } } }, 1],
                [{ where: { submissions: { some: review } } }, empty ? 0 : 1],
                [{ where: { ...linked, submissions: { some: review } } }, empty ? 0 : 1],
                [{ where: { submissions: { some: open } } }, 3],
            ]),
            findMany: stub(empty ? [] : [
                [{ where: { id: { in: ["c1"] } }, select: { id: true, name: true, clerkUserId: true } },
                    [{ id: "c1", name: "Example curator", clerkUserId: "private-clerk-id" }]]
            ])
        },
        playlist: { count: stub([[undefined, 200], [{ where: { spotifyPlaylistId: { not: null } } }, 190]]) },
        playlistClaim: {
            count: stub([[{ where: { ...verified, verifiedAt: window } }, 1]]),
            groupBy: stub([[{ by: ["status"], _count: { _all: true } }, rows({ VERIFIED: 2, PENDING: 1 })]])
        },
        submission: {
            count: stub([[{ where: { ...open, submittedAt: { lt: cutoff } } }, 2]]),
            groupBy: stub([
                [{ by: ["status"], _count: { _all: true } }, rows({ PENDING: 4, IN_REVIEW: 2, ACCEPTED: 2, REJECTED: 1 })],
                [{ by: ["status"], where: { submittedAt: window }, _count: { _all: true } }, rows({ PENDING: 1, ACCEPTED: 1 })],
                [{ by: ["status"], where: review, _count: { _all: true } }, rows(empty ? {} : { ACCEPTED: 2, REJECTED: 1 })],
                [{ by: ["curatorId"], where: review, _count: { curatorId: true },
                    orderBy: [{ _count: { curatorId: "desc" } }, { curatorId: "asc" }], take: 20 }, groups],
                ...(!empty ? [[{ by: ["curatorId", "status"], where: { ...review, curatorId: { in: ["c1"] } },
                    _count: { _all: true } }, [
                        { curatorId: "c1", status: "ACCEPTED", _count: { _all: 2 } },
                        { curatorId: "c1", status: "REJECTED", _count: { _all: 1 } },
                    ]]] : [])
            ])
        },
        agentLead: {
            groupBy: stub([[{ by: ["status"], where: lead, _count: { _all: true } }, rows({ PENDING_REVIEW: 4, QUALIFIED: 2 })]]),
            count: stub([
                [{ where: { ...lead, createdAt: window } }, 4],
                [{ where: { ...lead, outreachAllowed: true } }, 2]
            ])
        }
    };
    return { $transaction: async (cb, options) => {
        assert.equal(options.isolationLevel, "RepeatableRead");
        return cb(db);
    } };
}
const result = await getCuratorIntelligence(fixture(), now);
assert.equal(result.curators.unlinkedProfiles, 98);
assert.equal(result.curators.linkedProfiles, 2);
assert.equal(result.curators.reviewersLast30Days, 1);
assert.equal(result.playlists.claims.byStatus.VERIFIED, 2);
assert.equal(result.playlists.claims.byStatus.REJECTED, 0);
assert.equal(result.submissions.currentOpen, 6);
assert.equal(result.submissions.openOlderThan7Days, 2);
assert.equal(result.submissions.receivedLast30Days.total, 2);
assert.equal(result.submissions.decisionsLast30Days.total, 3);
assert.deepEqual(result.reviewers, [{name:"Example curator", linkedAccount:true, decisions:3, accepted:2, rejected:1}]);
assert.equal(result.recruitment.leads.total, 6);
assert.equal(result.coverage.recruitmentConversionAttributionAvailable, false);
assert.ok(!JSON.stringify(result).includes("private-clerk-id"));
const empty = await getCuratorIntelligence(fixture(true), now);
assert.deepEqual(empty.reviewers, []);
assert.equal(empty.submissions.decisionsLast30Days.total, 0);
console.log("PASS: curator coverage, claims, distinct reviewers, submission windows, overdue backlog, recruitment separation, and empty-review handling.");
