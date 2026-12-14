import type { PrismaClient, AgentLead } from "@prisma/client";
import { createAgentMemory } from "./agentMemory";
import { createSalesManager } from "./salesManager";

export function createManagerAgent(prisma: PrismaClient) {

    const memory = createAgentMemory(prisma);
    const sales = createSalesManager(prisma);

    async function prepareDailyPlan() {
        const overview = await memory.getOverview();

        const leads: AgentLead[] = [];

        for (const priority of ["HIGH", "MEDIUM", "LOW"]) {
            const remaining: number = 20 - leads.length;

            if (remaining <= 0) break;

            const batch: AgentLead[] = await prisma.agentLead.findMany({
                where: {
                    status: { in: ["PENDING_REVIEW", "VERIFIED"] },
                    sourceType: { not: "BRAVE_STORAGE_RIGHTS" },
                    priority,
                    tasks: {
                        none: {
                            status: {
                                in: [
                                    "PENDING",
                                    "RUNNING",
                                    "WAITING_REVIEW"
                                ]
                            }
                        }
                    }
                },
                orderBy: [
                    { createdAt: "asc" },
                    { id: "asc" }
                ],
                take: remaining
            });

            leads.push(...batch);
        }

        const recommendations = [];

        for (const lead of leads.slice(0, 20)) {
            const review = await sales.reviewLead(lead.id);

            if (![
                "VERIFY_IDENTITY",
                "VERIFY_CONTACT",
                "REVIEW_PERMISSION",
                "PREPARE_MANUAL_APPROVAL"
            ].includes(review.nextAction)) {
                continue;
            }

            const agent =
                review.nextAction === "PREPARE_MANUAL_APPROVAL"
                    ? "SALES_MANAGER"
                    : lead.leadType === "CURATOR"
                        ? "CURATOR_RECRUITER"
                        : lead.leadType === "ARTIST"
                            ? "ARTIST_RECRUITER"
                            : "SALES_MANAGER";

            recommendations.push({
                leadId: lead.id,
                name: lead.name,
                agent,
                priority: lead.priority,
                nextAction: review.nextAction,
                outreachAllowed: false
            });
        }

        return {
            agent: "MANAGER_AGENT",
            mode: "PREVIEW_ONLY",
            generatedAt: new Date().toISOString(),
            overview,
            recommendations,
            apiRequests: 0,
            databaseWrites: 0,
            emailsSent: 0
        };
    }

    return {
        prepareDailyPlan
    };
}
