import type { PrismaClient } from "@prisma/client";
import { ACTIVE_COMMERCIAL_TASKS, repliedReviewState } from "./commercialActivity";

export function createSalesManager(prisma: PrismaClient) {

    async function reviewLead(leadId: string) {
        const lead = await prisma.agentLead.findUnique({
            where: { id: leadId }
        });

        if (!lead) {
            throw new Error("AGENT_LEAD_NOT_FOUND");
        }

        if (lead.sourceType === "BRAVE_STORAGE_RIGHTS") {
            return {
                leadId: lead.id,
                name: lead.name,
                leadType: lead.leadType,
                priority: lead.priority,
                nextAction: "INDEPENDENT_RESEARCH_REQUIRED",
                outreachAllowed: false,
                emailsSent: 0
            };
        }

        let nextAction = "MANUAL_REVIEW";

        if (lead.status === "CONTACTED") {
            nextAction = "WAIT_FOR_REPLY";
        } else if (lead.status === "FOLLOW_UP_DUE") {
            nextAction = "REVIEW_COMMERCIAL_FOLLOW_UP";
        } else if (lead.status === "REPLIED") {
            const tasks = await prisma.agentTask.findMany({
                where: {
                    leadId: lead.id,
                    status: { in: ACTIVE_COMMERCIAL_TASKS },
                    taskType: { in: ["REVIEW_COMMERCIAL_FOLLOW_UP", "REVIEW_POSSIBLE_COMMERCIAL_REPLY"] }
                },
                select: { taskType: true, status: true, runAt: true }
            });
            const state = repliedReviewState(tasks, new Date());
            nextAction = state === "FOLLOW_UP" ? "REVIEW_COMMERCIAL_FOLLOW_UP"
                : state === "WAIT_FOR_REPLY" ? "WAIT_FOR_REPLY" : "REVIEW_COMMERCIAL_REPLY";
        } else if (
            ["CONVERTED", "NOT_INTERESTED", "DO_NOT_CONTACT"]
                .includes(lead.status)
        ) {
            nextAction = "NO_ACTION";
        } else if (
            lead.status === "READY_FOR_OUTREACH"
        ) {
            nextAction =
                lead.identityVerified &&
                lead.contactVerified &&
                lead.consentVerified
                    ? "MANUAL_OUTREACH_REVIEW"
                    : "MANUAL_REVIEW";
        } else if (!lead.identityVerified) {
            nextAction = "VERIFY_IDENTITY";
        } else if (!lead.contactVerified) {
            nextAction = "VERIFY_CONTACT";
        } else if (!lead.consentVerified) {
            nextAction = "REVIEW_PERMISSION";
        } else {
            nextAction = "PREPARE_MANUAL_APPROVAL";
        }

        return {
            leadId: lead.id,
            name: lead.name,
            leadType: lead.leadType,
            priority: lead.priority,
            nextAction,
            outreachAllowed: false,
            emailsSent: 0
        };
    }

    return {
        reviewLead
    };
}
