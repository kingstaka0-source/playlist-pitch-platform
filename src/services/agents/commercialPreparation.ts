import type { Prisma, PrismaClient, AgentLead, BusinessEmailDraft } from "@prisma/client";
import {
    ACTIVE_TASKS, COMMERCIAL_SOURCES, isAgentPreparedDraft, prepareCommercialProposal
} from "./commercialPreparationRules";

type Tx = Prisma.TransactionClient;
const MAX_SHORTLIST = 20;
const MAX_NEW_DRAFTS = 5;

async function getProposal(tx: Tx, lead: AgentLead, now: Date) {
    const [contacts, tasks] = await Promise.all([
        tx.agentLeadContact.findMany({
            where: { leadId: lead.id, active: true, confirmedAt: { not: null }, sourceType: "MANUAL_CONFIRMATION" },
            take: 2,
            select: { email: true, active: true, confirmedAt: true, sourceType: true }
        }),
        tx.agentTask.findMany({
            where: {
                leadId: lead.id,
                status: { in: ACTIVE_TASKS },
                taskType: { in: ["REVIEW_COMMERCIAL_FOLLOW_UP", "REVIEW_POSSIBLE_COMMERCIAL_REPLY"] }
            },
            select: { id: true, taskType: true, runAt: true, status: true }
        })
    ]);
    const result = prepareCommercialProposal(lead, contacts, tasks, now);
    if (!result) return null;
    if (result.recipient) {
        const blocked = await tx.agentLeadContact.findFirst({
            where: { email: result.recipient, lead: { is: { status: { in: ["DO_NOT_CONTACT", "NOT_INTERESTED"] } } } },
            select: { id: true }
        });
        if (blocked) {
            result.blockers.push("This contact is blocked.");
            result.subject = null;
            result.body = null;
        }
        const shared = await tx.agentLeadContact.findFirst({
            where: { email: result.recipient, active: true, confirmedAt: { not: null }, leadId: { not: lead.id } },
            select: { id: true }
        });
        if (shared) result.blockers.push("Contact is linked to more than one relationship.");
    }
    return result;
}

async function otherOutgoing(tx: Tx, leadId: string, lastContactAt: string | null, excluded?: string) {
    return tx.businessEmailDraft.findFirst({
        where: {
            leadId,
            ...(excluded ? { id: { not: excluded } } : {}),
            OR: [
                { status: { in: ["DRAFT", "SENDING", "UNKNOWN"] } },
                { status: "SENT", ...(lastContactAt ? { sentAt: { gt: new Date(lastContactAt) } } : {}) }
            ]
        },
        select: { id: true }
    });
}

async function shortlist(prisma: PrismaClient) {
    const selected: AgentLead[] = [];
    const now = new Date();
    const followup = { taskType: "REVIEW_COMMERCIAL_FOLLOW_UP", status: { in: ACTIVE_TASKS } };
    // Real replies first, then due follow-ups, then approved prospects, then remaining assessments.
    for (const stage of ["REPLY", "FOLLOW_UP_DUE", "READY_FOR_OUTREACH", "QUALIFICATION"]) {
        for (const priority of ["HIGH", "MEDIUM", "LOW"]) {
            const remaining: number = MAX_SHORTLIST - selected.length;
            if (remaining <= 0) return selected;
            const rows: AgentLead[] = await prisma.agentLead.findMany({
                where: {
                    sourceType: { in: COMMERCIAL_SOURCES }, priority,
                    id: { notIn: selected.map(item => item.id) },
                    ...(stage === "REPLY" ? { OR: [
                        { status: "REPLIED", tasks: { none: followup } },
                        { status: { in: ["CONTACTED", "FOLLOW_UP_DUE", "REPLIED"] }, tasks: { some: {
                            taskType: "REVIEW_POSSIBLE_COMMERCIAL_REPLY", status: { in: ACTIVE_TASKS }
                        } } }
                    ] } : stage === "FOLLOW_UP_DUE" ? { OR: [
                        { status: "FOLLOW_UP_DUE" },
                        { status: "REPLIED", tasks: { some: { ...followup, runAt: { lte: now } } } }
                    ] } : stage === "QUALIFICATION"
                        ? { status: { in: ["PENDING_REVIEW", "VERIFIED"] } }
                        : { status: stage })
                },
                orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
                take: remaining
            });
            selected.push(...rows);
        }
    }
    return selected;
}

export async function getFounderPreparation(prisma: PrismaClient) {
    const now = new Date();
    const rows = await shortlist(prisma);
    const items = [];
    for (const lead of rows) {
        const proposal = await getProposal(prisma, lead, now);
        if (!proposal) continue;
        const { recipient: _recipient, draftId, ...preview } = proposal;
        const saved = draftId ? await prisma.businessEmailDraft.findUnique({
            where: { id: draftId }, select: { status: true, createdBy: true }
        }) : null;
        const other = !saved && draftId
            ? await otherOutgoing(prisma, lead.id, proposal.lastContactAt) : null;
        const blockers = [...preview.blockers];
        if (other) blockers.push("An outgoing draft or later send already exists; review it first.");
        if (saved && saved.createdBy !== process.env.BUSINESS_MAIL_FOUNDER_USER_ID) {
            blockers.push("Draft owner differs from the configured founder; review required.");
        }
        // Do not expose recipients, or return other founders' draft ids to the general admin route.
        items.push({
            ...preview, blockers,
            draftStatus: saved?.status === "DISMISSED" ? "DISMISSED" :
                blockers.length ? "REVIEW_REQUIRED" :
                saved?.status === "DRAFT" ? "DRAFT_READY" :
                saved ? "ALREADY_HANDLED" : "PREPARED_PREVIEW"
        });
    }
    const last = await prisma.agentRun.findFirst({
        where: { agent: "MANAGER_AGENT", status: "COMPLETED" },
        orderBy: { completedAt: "desc" }, select: { completedAt: true, report: true }
    });
    const report = last?.report;
    const lastPreparation = report && typeof report === "object" && !Array.isArray(report) ? report.commercialPreparationReport : null;
    return { generatedAt: now.toISOString(), items, limit: MAX_SHORTLIST, lastRunAt: last?.completedAt ?? null, lastPreparation };
}

export async function prepareCommercialDrafts(prisma: PrismaClient, mailboxReviewed: boolean) {
    const report = { status: "COMPLETED", assessed: 0, draftsCreated: 0, alreadyHandled: 0,
        blocked: 0, conflicts: 0, databaseWrites: 0, emailsSent: 0, apiRequests: 0 };
    const rows = await shortlist(prisma);
    const founderId = process.env.BUSINESS_MAIL_FOUNDER_USER_ID?.trim();
    const enabled = process.env.AGENT_COMMERCIAL_PREPARATION_ENABLED === "true";
    const canCreate = enabled && !!founderId && process.env.BUSINESS_MAIL_ENABLED === "true" && mailboxReviewed;
    if (!enabled) report.status = "PREVIEW_ONLY_DISABLED";
    else if (!founderId) report.status = "PREVIEW_ONLY_FOUNDER_NOT_CONFIGURED";
    else if (!mailboxReviewed || process.env.BUSINESS_MAIL_ENABLED !== "true") report.status = "PREVIEW_ONLY_MAILBOX_UNAVAILABLE";

    for (const selected of rows) {
        report.assessed++;
        // Separate serializable transactions; re-read state immediately before writing.
        try {
            const result = await prisma.$transaction(async tx => {
                const lead = await tx.agentLead.findUnique({ where: { id: selected.id } });
                if (!lead) return "BLOCKED";
                const now = new Date();
                const proposal = await getProposal(tx, lead, now);
                if (!proposal || proposal.blockers.length || !proposal.draftId ||
                    !proposal.subject || !proposal.body || !proposal.recipient) return "BLOCKED";
                const existing = await tx.businessEmailDraft.findUnique({ where: { id: proposal.draftId }, select: { id: true } });
                if (existing || await otherOutgoing(tx, lead.id, proposal.lastContactAt)) return "EXISTS";
                if (!canCreate || !founderId || report.draftsCreated >= MAX_NEW_DRAFTS) return "PREVIEW";
                const created = await tx.businessEmailDraft.createMany({
                    data: [{
                        id: proposal.draftId, leadId: lead.id, recipient: proposal.recipient,
                        subject: proposal.subject, body: proposal.body,
                        createdBy: founderId, status: "DRAFT", kind: "COMPOSE"
                    }],
                    skipDuplicates: true
                });
                return created.count === 1 ? "CREATED" : "EXISTS";
            }, { isolationLevel: "Serializable", timeout: 10000 });
            if (result === "CREATED") { report.draftsCreated++; report.databaseWrites++; }
            else if (result === "EXISTS") report.alreadyHandled++;
            else if (result === "BLOCKED") report.blocked++;
        } catch {
            // No automatic retries; no duplicate or uncertain sending.
            report.conflicts++;
        }
    }
    if (report.conflicts && report.status === "COMPLETED") report.status = "PARTIAL";
    return report;
}

// Re-run the same source, permission, contact, reply and follow-up-cycle checks immediately before SMTP reservation.
export async function assertPreparedDraftCurrent(tx: Tx, draft: BusinessEmailDraft, lead: AgentLead) {
    if (!isAgentPreparedDraft(draft.id)) return;
    const proposal = await getProposal(tx, lead, new Date());
    if (!proposal || proposal.blockers.length || proposal.draftId !== draft.id ||
        proposal.recipient !== draft.recipient || draft.kind !== "COMPOSE" ||
        await otherOutgoing(tx, lead.id, proposal.lastContactAt, draft.id)) {
        throw new Error("AGENT_PREPARED_DRAFT_STALE");
    }
}
