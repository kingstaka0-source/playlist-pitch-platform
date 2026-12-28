import { Prisma, PrismaClient } from "@prisma/client";
import { latestCommercialActivity } from "./commercialActivity";

type CommercialAction =
    | "CONTACTED"
    | "FOLLOW_UP_DUE"
    | "FOLLOW_UP_SENT"
    | "REPLIED"
    | "CONVERTED"
    | "NOT_INTERESTED"
    | "DO_NOT_CONTACT";

const transitions: Record<string, CommercialAction[]> = {
    PENDING_REVIEW: ["CONTACTED", "DO_NOT_CONTACT"],
    VERIFIED: ["CONTACTED", "DO_NOT_CONTACT"],
    READY_FOR_OUTREACH: ["CONTACTED", "DO_NOT_CONTACT"],
    CONTACTED: [
        "FOLLOW_UP_SENT",
        "FOLLOW_UP_DUE",
        "REPLIED",
        "NOT_INTERESTED",
        "DO_NOT_CONTACT"
    ],
    FOLLOW_UP_DUE: [
        "FOLLOW_UP_SENT",
        "REPLIED",
        "NOT_INTERESTED",
        "DO_NOT_CONTACT"
    ],
    REPLIED: [
        "FOLLOW_UP_SENT",
        "REPLIED",
        "CONVERTED",
        "NOT_INTERESTED",
        "DO_NOT_CONTACT"
    ],
    CONVERTED: ["DO_NOT_CONTACT"],
    NOT_INTERESTED: ["DO_NOT_CONTACT"],
    DO_NOT_CONTACT: []
};

export function createCommercialRelationships(
    prisma: PrismaClient
) {
    async function recordAction(input: {
        leadId: string;
        action: CommercialAction;
        note: string;
        occurredAt?: Date;
    }) {
        const note = input.note.trim();
        const now = new Date();
        const occurredAt = input.occurredAt ?? now;

        if (!note || note.length > 2000) {
            throw new Error("INVALID_COMMERCIAL_NOTE");
        }

        if (
            !Number.isFinite(occurredAt.getTime()) ||
            occurredAt > now
        ) {
            throw new Error("INVALID_COMMERCIAL_DATE");
        }

        return prisma.$transaction(async tx => {
            const lead = await tx.agentLead.findUnique({
                where: { id: input.leadId }
            });

            if (!lead) {
                throw new Error("AGENT_LEAD_NOT_FOUND");
            }

            if (lead.sourceType === "BRAVE_STORAGE_RIGHTS") {
                throw new Error("BRAVE_RESEARCH_ONLY");
            }

            const allowed = transitions[lead.status] ?? [];

            if (!allowed.includes(input.action)) {
                throw new Error("INVALID_COMMERCIAL_TRANSITION");
            }

            if (input.action === "FOLLOW_UP_DUE") {
                const dueTask = await tx.agentTask.findFirst({
                    where: {
                        leadId: lead.id,
                        taskType: "REVIEW_COMMERCIAL_FOLLOW_UP",
                        status: {
                            in: ["PENDING", "RUNNING", "WAITING_REVIEW"]
                        },
                        runAt: { lte: now }
                    }
                });

                if (!dueTask) {
                    throw new Error("FOLLOW_UP_NOT_DUE");
                }
            }

            const evidence = lead.evidence;

            if (
                evidence !== null &&
                (
                    typeof evidence !== "object" ||
                    Array.isArray(evidence)
                )
            ) {
                throw new Error("INVALID_EXISTING_EVIDENCE");
            }

            const existing = (evidence ?? {}) as Prisma.JsonObject;

            const previousHistory = existing.commercialHistory;

            if (
                previousHistory !== undefined &&
                !Array.isArray(previousHistory)
            ) {
                throw new Error("INVALID_COMMERCIAL_HISTORY");
            }

            const history = previousHistory ?? [];
            // A new activity must not reset the clock to before a recorded contact/reply.
            if (input.action === "FOLLOW_UP_SENT" || (lead.status === "REPLIED" && input.action === "REPLIED")) {
                if (!["MANUAL", "FIRST_PARTY"].includes(lead.sourceType)) {
                    throw new Error("INVALID_COMMERCIAL_TRANSITION");
                }
                const latest = latestCommercialActivity(existing).latest;
                if (latest > 0 && occurredAt.getTime() <= latest) {
                    throw new Error("INVALID_COMMERCIAL_DATE");
                }
            }
            const nextStatus =
                input.action === "FOLLOW_UP_SENT"
                    ? (lead.status === "REPLIED" ? "REPLIED" : "CONTACTED")
                    : input.action;

            const nextEvidence: Prisma.InputJsonObject = {
                ...existing,
                commercialHistory: [
                    ...history,
                    {
                        action: input.action,
                        note,
                        occurredAt: occurredAt.toISOString(),
                        recordedAt: now.toISOString(),
                        source: "MANUAL"
                    }
                ]
            };

            const updated = await tx.agentLead.update({
                where: { id: lead.id },
                data: {
                    status: nextStatus,
                    evidence: nextEvidence,
                    lastReviewedAt: now,
                    outreachAllowed: false
                }
            });

            const closedTasks = input.action === "FOLLOW_UP_DUE"
                ? { count: 0 }
                : await tx.agentTask.updateMany({
                where: {
                    leadId: lead.id,
                    // Recording a send does not acknowledge an unreviewed inbox reply.
                    ...(input.action === "FOLLOW_UP_SENT" ? {
                        taskType: { not: "REVIEW_POSSIBLE_COMMERCIAL_REPLY" }
                    } : {}),
                    status: {
                        in: ["PENDING", "RUNNING", "WAITING_REVIEW"]
                    }
                },
                data: {
                    status: "CANCELLED",
                    completedAt: now,
                    lastError: "COMMERCIAL_STATUS_CHANGED"
                }
            });

            if (
                input.action === "CONTACTED" ||
                input.action === "FOLLOW_UP_SENT"
            ) {
                const followUpAt = new Date(
                    occurredAt.getTime() + 7 * 24 * 60 * 60 * 1000
                );

                await tx.agentTask.create({
                    data: {
                        agent: "SALES_MANAGER",
                        leadId: lead.id,
                        taskType: "REVIEW_COMMERCIAL_FOLLOW_UP",
                        title: "Review commercial follow-up",
                        priority: lead.priority,
                        status: "PENDING",
                        runAt: followUpAt
                    }
                });
            }

            return {
                leadId: updated.id,
                name: updated.name,
                status: updated.status,
                action: input.action,
                cancelledTasks: closedTasks.count,
                outreachAllowed: false,
                emailsSent: 0
            };

        }, {
            isolationLevel:
                Prisma.TransactionIsolationLevel.Serializable,
            timeout: 30000
        });
    }

    return {
        recordAction
    };
}