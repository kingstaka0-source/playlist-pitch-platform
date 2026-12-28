import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dir = resolve(process.argv[2] || "dist/services/agents");
const ext = process.argv[3] || "js";
async function load(name) {
    const mod = await import(pathToFileURL(resolve(dir, name + "." + ext)).href);
    return { ...(mod.default || {}), ...mod };
}
const { createCommercialRelationships } = await load("commercialRelationships");
const { createAgentTaskProcessor } = await load("agentTaskProcessor");
const { createSalesManager } = await load("salesManager");
const { prepareCommercialProposal } = await load("commercialPreparationRules");
const { isNewCommercialReply, latestCommercialActivity } = await load("commercialActivity");
const { createCommercialContactMemory } = await load("commercialContactMemory");

const DAY = 86400000;
const now = new Date();
const first = new Date(now.getTime() - 20 * DAY);
const reply = new Date(now.getTime() - 18 * DAY);
const follow = new Date(now.getTime() - DAY);
const entry = (action, date) => ({ action, occurredAt: date.toISOString(), recordedAt: date.toISOString(), source: "MANUAL", note: action });
const leadTemplate = {
    id: "fixture-lead", name: "Synthetic artist", leadType: "ARTIST",
    sourceType: "MANUAL", status: "REPLIED", priority: "HIGH",
    identityVerified: false, contactVerified: false, consentVerified: false, outreachAllowed: false,
    evidence: { relationship: { note: "Preserved" }, commercialHistory: [entry("CONTACTED", first), entry("REPLIED", reply)] }
};
const active = task => ["PENDING", "RUNNING", "WAITING_REVIEW"].includes(task.status);
function fake(status = "REPLIED", sourceType = "MANUAL") {
    const lead = { ...structuredClone(leadTemplate), status, sourceType };
    const tasks = [];
    let txCount = 0;
    const matches = (t, where) => (!where.id || t.id === where.id) &&
        (!where.leadId || t.leadId === where.leadId) &&
        (!where.priority || t.priority === where.priority) &&
        (where.attempts === undefined || t.attempts === where.attempts) &&
        (!where.runAt?.lte || t.runAt <= where.runAt.lte) &&
        (!where.status || (typeof where.status === "string" ? t.status === where.status : where.status.in.includes(t.status))) &&
        (!where.taskType || (typeof where.taskType === "string" ? t.taskType === where.taskType :
            where.taskType.in ? where.taskType.in.includes(t.taskType) : t.taskType !== where.taskType.not));
    const db = {
        agentLead: {
            findUnique: async ({ where }) => where.id === lead.id ? structuredClone(lead) : null,
            update: async ({ where, data }) => { assert.equal(where.id, lead.id); Object.assign(lead, data); return structuredClone(lead); }
        },
        agentTask: {
            findFirst: async ({ where }) => tasks.find(t => matches(t, where)) || null,
            findMany: async ({ where, take }) => tasks.filter(t => matches(t, where)).slice(0, take ?? tasks.length).map(t => structuredClone(t)),
            updateMany: async ({ where, data }) => {
                const rows = tasks.filter(t => matches(t, where));
                for (const t of rows) {
                    const { attempts, ...rest } = data;
                    Object.assign(t, rest);
                    if (attempts?.increment) t.attempts += attempts.increment;
                }
                return { count: rows.length };
            },
            create: async ({ data }) => {
                const t = { id: "task-" + (tasks.length + 1), attempts: 0, ...data };
                tasks.push(t); return structuredClone(t);
            }
        },
        agentLeadContact: { findMany: async () => [{ lead: { id: lead.id, status: lead.status, name: lead.name } }] },
        $transaction: async (fn, options) => {
            assert.equal(options.isolationLevel, "Serializable");
            txCount++;
            return fn(db);
        }
    };
    return { db, lead, tasks, txCount: () => txCount,
        record: (action, occurredAt, note = "Actual event recorded by founder.") =>
            createCommercialRelationships(db).recordAction({ leadId: lead.id, action, note, occurredAt }) };
}
const proposal = (f, time = now) => prepareCommercialProposal(f.lead, [], f.tasks, time);
const addTask = (f, taskType, runAt, status = "WAITING_REVIEW") => f.tasks.push({
    id: "manual-" + f.tasks.length, taskType, runAt, status, leadId: f.lead.id,
    agent: "SALES_MANAGER", priority: f.lead.priority, attempts: 0
});
let passed = 0;
async function check(name, run) { await run(); passed++; console.log("PASS", name); }

await check("interested lead follow-up preserves status, evidence, verification and no sending", async () => {
    const f = fake();
    addTask(f, "REVIEW_COMMERCIAL_FOLLOW_UP", reply);
    const result = await f.record("FOLLOW_UP_SENT", follow);
    assert.equal(result.status, "REPLIED");
    assert.equal(result.emailsSent, 0);
    assert.equal(result.outreachAllowed, false);
    assert.equal(f.lead.evidence.relationship.note, "Preserved");
    assert.deepEqual(f.lead.evidence.commercialHistory.slice(0, 2), leadTemplate.evidence.commercialHistory);
    assert.equal(f.lead.evidence.commercialHistory.at(-1).action, "FOLLOW_UP_SENT");
    assert.equal(latestCommercialActivity(f.lead.evidence).latest, +follow);
    assert.equal(f.lead.identityVerified, false);
    assert.equal(f.lead.consentVerified, false);
    assert.equal(f.tasks.filter(active).length, 1);
    assert.equal(+f.tasks.filter(active)[0].runAt, +follow + 7 * DAY);
    assert.equal(f.txCount(),1);
    assert.equal(proposal(f), null);
    assert.equal((await createSalesManager(f.db).reviewLead(f.lead.id)).nextAction, "WAIT_FOR_REPLY");
    const due = proposal(f, new Date(+follow + 7 * DAY));
    assert.equal(due.kind, "FOLLOW_UP");
    assert.equal(due.draftId, null);
    assert.equal(due.body, null);
    assert.equal(due.recipient, null);
});

await check("replied reminder reaches waiting review without status downgrade", async () => {
    const f = fake();
    const older = new Date(+now - 8 * DAY);
    await f.record("FOLLOW_UP_SENT", older);
    const report = await createAgentTaskProcessor(f.db).processPendingTasks();
    assert.equal(report.waitingReview, 1);
    assert.equal(report.emailsSent, 0);
    assert.equal(f.lead.status, "REPLIED");
    assert.equal(f.tasks[0].status, "WAITING_REVIEW");
    assert.equal((await createSalesManager(f.db).reviewLead(f.lead.id)).nextAction, "REVIEW_COMMERCIAL_FOLLOW_UP");
    assert.equal(proposal(f).kind, "FOLLOW_UP");
});
await check("new manual reply closes reminder and goes to relationship review again", async () => {
    const f = fake();
    await f.record("FOLLOW_UP_SENT", follow);
    const newReply = new Date(+now - 3600000);
    await f.record("REPLIED", newReply);
    assert.equal(f.lead.status, "REPLIED");
    assert.equal(f.tasks.filter(active).length, 0);
    assert.equal(f.lead.evidence.commercialHistory.at(-1).action, "REPLIED");
    assert.equal(proposal(f).kind, "REVIEW_REPLY");
    assert.equal(proposal(f).reviewInInbox, false);
    await assert.rejects(f.record("REPLIED", newReply), /INVALID_COMMERCIAL_DATE/);
});
await check("unreviewed inbox reply is not silently cancelled by a follow-up", async () => {
    const f = fake();
    addTask(f, "REVIEW_POSSIBLE_COMMERCIAL_REPLY", now);
    await f.record("FOLLOW_UP_SENT", follow);
    assert.equal(f.tasks.filter(active).length, 2);
    assert.equal(proposal(f).kind, "REVIEW_REPLY");
    assert.equal(proposal(f).reviewInInbox, true);
    assert.equal((await createSalesManager(f.db).reviewLead(f.lead.id)).nextAction, "REVIEW_COMMERCIAL_REPLY");
});
await check("a second actual follow-up replaces the existing reminder", async () => {
    const f = fake();
    await f.record("FOLLOW_UP_SENT", follow);
    await f.record("FOLLOW_UP_SENT", new Date(+now - 2000));
    assert.equal(f.tasks.filter(active).length, 1);
    assert.equal(f.lead.evidence.commercialHistory.length, 4);
    assert.equal(f.lead.status, "REPLIED");
});
await check("contacted and due leads retain original contacted outcome", async () => {
    for (const status of ["CONTACTED", "FOLLOW_UP_DUE"]) {
        const f = fake(status);
        assert.equal((await f.record("FOLLOW_UP_SENT", follow)).status, "CONTACTED");
        assert.equal(f.tasks.filter(active).length, 1);
    }
});
await check("terminal, research-only and unknown-source leads cannot use new transitions", async () => {
    for (const status of ["CONVERTED", "NOT_INTERESTED", "DO_NOT_CONTACT", "PENDING_REVIEW"]) {
        const f = fake(status);
        for (const action of ["FOLLOW_UP_SENT", "REPLIED"]) {
            await assert.rejects(f.record(action, follow), /INVALID_COMMERCIAL_TRANSITION/);
        }
        assert.equal(f.tasks.length, 0);
    }
    await assert.rejects(fake("REPLIED","BRAVE_STORAGE_RIGHTS").record("FOLLOW_UP_SENT", follow), /BRAVE_RESEARCH_ONLY/);
    await assert.rejects(fake("REPLIED","TEST_FIXTURE").record("FOLLOW_UP_SENT", follow), /INVALID_COMMERCIAL_TRANSITION/);
});
await check("invalid, stale, future and empty records are rejected", async () => {
    const f = fake();
    await assert.rejects(f.record("FOLLOW_UP_SENT", first), /INVALID_COMMERCIAL_DATE/);
    await assert.rejects(f.record("FOLLOW_UP_SENT", new Date(+now + DAY)), /INVALID_COMMERCIAL_DATE/);
    await assert.rejects(f.record("FOLLOW_UP_SENT", new Date(NaN)), /INVALID_COMMERCIAL_DATE/);
    await assert.rejects(f.record("FOLLOW_UP_SENT", follow, " "), /INVALID_COMMERCIAL_NOTE/);
    assert.equal(f.tasks.length, 0);
    assert.equal(f.lead.evidence.commercialHistory.length, 2);
});
await check("only newly received inbox activity is eligible and sender recognition stays safe", async () => {
    const f = fake();
    await f.record("FOLLOW_UP_SENT", follow);
    assert.equal(isNewCommercialReply(f.lead.evidence, +reply, +now), false);
    assert.equal(isNewCommercialReply(f.lead.evidence, +follow, +now), false);
    assert.equal(isNewCommercialReply(f.lead.evidence, +now + DAY, +now), false);
    assert.equal(isNewCommercialReply(null, +now, +now), false);
    const recent = new Date(+now - 3600000);
    assert.equal(isNewCommercialReply(f.lead.evidence, +recent, +now), true);
    const known = await createCommercialContactMemory(f.db).recognizeSender("test@synthetic-fixture.net");
    assert.equal(known.nextAction, "REVIEW_POSSIBLE_COMMERCIAL_REPLY");
    assert.equal(known.requiresFounderReview, true);
    assert.equal(known.outreachAllowed, false);
    await f.record("REPLIED", recent);
    assert.equal(isNewCommercialReply(f.lead.evidence, +recent, +now), false);
});
console.log("PASS:", passed, "isolated follow-up cases. No database or network.");
