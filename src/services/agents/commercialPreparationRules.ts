import { createHash } from "node:crypto";
import { repliedReviewState } from "./commercialActivity";

export const COMMERCIAL_SOURCES = ["MANUAL", "FIRST_PARTY"];
export const ACTIVE_TASKS = ["PENDING", "RUNNING", "WAITING_REVIEW"];
export const PREPARED_DRAFT_PREFIX = "agent-prep-v1-";

type LeadFacts = {
    id: string;
    name: string;
    leadType: string;
    sourceType: string;
    status: string;
    priority: string;
    identityVerified: boolean;
    contactVerified: boolean;
    consentVerified: boolean;
    outreachAllowed: boolean;
    evidence: unknown;
};

type ContactFacts = { email: string; confirmedAt: Date | null; active: boolean; sourceType: string };
type TaskFacts = { id: string; taskType: string; runAt: Date; status: string };

export function isAgentPreparedDraft(id: string) {
    return id.startsWith(PREPARED_DRAFT_PREFIX);
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown> : null;
}

function outboundHistory(evidence: unknown) {
    const history = asRecord(evidence)?.commercialHistory;
    if (!Array.isArray(history)) return [];
    return history.flatMap(value => {
        const event = asRecord(value);
        if (!event || !["CONTACTED", "FOLLOW_UP_SENT"].includes(String(event.action)) ||
            typeof event.occurredAt !== "string" ||
            !["MANUAL", "BUSINESS_EMAIL"].includes(String(event.source))) return [];
        const date = Date.parse(event.occurredAt);
        return Number.isFinite(date) ? [{ date, action: String(event.action) }] : [];
    }).sort((a,b) => a.date - b.date);
}

export function prepareCommercialProposal(
    lead: LeadFacts,
    contacts: ContactFacts[],
    tasks: TaskFacts[],
    now: Date
) {
    if (!COMMERCIAL_SOURCES.includes(lead.sourceType) ||
        !["ARTIST", "CURATOR", "PARTNER"].includes(lead.leadType) ||
        !["READY_FOR_OUTREACH", "FOLLOW_UP_DUE", "REPLIED", "CONTACTED", "PENDING_REVIEW", "VERIFIED"].includes(lead.status)) return null;

    const activeTasks = tasks.filter(task => ACTIVE_TASKS.includes(task.status));
    const replyPending = activeTasks.some(task => task.taskType === "REVIEW_POSSIBLE_COMMERCIAL_REPLY");
    const history = outboundHistory(lead.evidence);
    const latestContact = history[history.length - 1];
    const lastContactAt = latestContact ? new Date(latestContact.date).toISOString() : null;
    const common = { leadId: lead.id, name: lead.name, leadType: lead.leadType, priority: lead.priority, lastContactAt, reviewInInbox: replyPending };
    const blockers: string[] = [];
    let kind: "INITIAL" | "FOLLOW_UP" | "REVIEW_REPLY" | "QUALIFICATION";
    let subject: string | null = null;
    let body: string | null = null;
    let draftId: string | null = null;

    const repliedState = lead.status === "REPLIED" ? repliedReviewState(activeTasks, now) : null;
    if (replyPending || repliedState === "REVIEW_REPLY") {
        return { ...common, kind: "REVIEW_REPLY" as const, subject, body, draftId,
            blockers: ["A recorded or possible reply needs founder review."], recipient: null };
    }
    if (repliedState === "WAIT_FOR_REPLY") return null;
    if (repliedState === "FOLLOW_UP") {
        // An existing interested relationship stays REPLIED; reminders are manual only.
        return { ...common, kind: "FOLLOW_UP" as const, subject, body, draftId,
            blockers: ["Follow-up due for an existing relationship. Review the conversation and record any actual contact manually."],
            recipient: null };
    }
    if (lead.status === "CONTACTED") return null;
    if (lead.status === "PENDING_REVIEW" || lead.status === "VERIFIED") {
        kind = "QUALIFICATION";
    } else if (lead.status === "FOLLOW_UP_DUE") {
        kind = "FOLLOW_UP";
        const due = activeTasks.filter(task => task.taskType === "REVIEW_COMMERCIAL_FOLLOW_UP" && task.runAt <= now);
        if (!latestContact || latestContact.date > now.getTime()) blockers.push("No reliable previous contact date.");
        if (due.length !== 1) blockers.push("A single due follow-up task is required.");
        if (latestContact && latestContact.date <= now.getTime() && due.length === 1) {
            draftId = PREPARED_DRAFT_PREFIX + createHash("sha256")
                .update(JSON.stringify([lead.id, kind, due[0].id, latestContact.date])).digest("hex");
        }
    } else {
        kind = "INITIAL";
        if (history.length) blockers.push("Previous contact exists; review the relationship first.");
        draftId = PREPARED_DRAFT_PREFIX + createHash("sha256")
            .update(JSON.stringify([lead.id, kind])).digest("hex");
    }

    if (!lead.identityVerified) blockers.push("Identity verification missing.");
    if (!lead.contactVerified) blockers.push("Contact verification missing.");
    if (!lead.consentVerified) blockers.push("Contact permission not verified.");
    if (lead.outreachAllowed !== false) blockers.push("Unexpected outreach setting; manual review required.");
    const confirmed = contacts.filter(item => item.active && item.confirmedAt && item.sourceType === "MANUAL_CONFIRMATION");
    const email = confirmed.length === 1 ? confirmed[0].email : null;
    const recipient = email && email === email.trim().toLowerCase() &&
        /^[^\s@<>(),;:"\\]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) &&
        email.length <= 254 && !email.includes("..") &&
        email !== "dimitri@tunereach.app" &&
        !/(^|\.)(invalid|test|example|localhost)$/.test(email.split("@")[1]) &&
        !/^(.*\.)?example\.(com|org|net)$/.test(email.split("@")[1]) ? email : null;
    if (!recipient) blockers.push("One independently confirmed, active business contact is required.");
    if (kind === "QUALIFICATION") {
        if (!blockers.length) blockers.push("Founder must complete relationship approval.");
        return { ...common, kind, subject, body, draftId, blockers, recipient: null };
    }

    // Only factual, role-specific templates; no assumptions about prior replies, releases or playlist ownership.
    const topic = lead.leadType === "CURATOR"
        ? "receiving and organising independent music submissions"
        : lead.leadType === "ARTIST"
        ? "finding relevant playlist curators for independent music"
        : "a potential collaboration around independent music";
    const question = lead.leadType === "CURATOR"
        ? "Would you be interested in a short look at the curator workspace?"
        : lead.leadType === "ARTIST"
        ? "Would you like to take a look at how TuneReach works for artists?"
        : "Would you be open to a short conversation about a possible collaboration?";
    if (kind === "FOLLOW_UP") {
        if (latestContact && latestContact.date <= now.getTime()) {
            subject = "Following up | TuneReach";
            body = `Hi,\n\nI wanted to follow up on our earlier contact and see whether TuneReach might be relevant for ${topic}.\n\n${question} If not, no worries at all.\n\nBest,\nDimitri\nTuneReach\nhttps://tunereach.app`;
        }
    } else {
        subject = "An introduction to TuneReach";
        body = `Hi,\n\nI'm Dimitri, founder of TuneReach, a platform for independent artists and playlist curators. I'm reaching out about ${topic}.\n\n${question} If not, no worries at all.\n\nBest,\nDimitri\nTuneReach\nhttps://tunereach.app`;
    }
    return { ...common, kind, subject, body, draftId, blockers, recipient };
}
