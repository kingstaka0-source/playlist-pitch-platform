import type { PrismaClient, AgentTask } from "@prisma/client";
import { createSalesManager } from "./salesManager";

const allowedAgents = new Set([
    "LEAD_RESEARCHER",
    "CURATOR_RECRUITER",
    "ARTIST_RECRUITER",
    "SALES_MANAGER",
    "MANAGER_AGENT"
]);

const reviewTasks = new Set([
    "VERIFY_IDENTITY",
    "VERIFY_CONTACT",
    "REVIEW_PERMISSION",
    "PREPARE_MANUAL_APPROVAL",
    "REVIEW_ARTIST_CANDIDATE",
    "REVIEW_LEAD"
]);

export function createAgentTaskProcessor(
    prisma: PrismaClient
) {
    const sales = createSalesManager(prisma);

    async function processPendingTasks(limit = 20) {

        if (
            !Number.isSafeInteger(limit) ||
            limit < 1 ||
            limit > 20
        ) {
            throw new Error("INVALID_AGENT_TASK_LIMIT");
        }

        const now = new Date();
        const tasks: AgentTask[] = [];

        for (const priority of ["HIGH", "MEDIUM", "LOW"]) {
            const remaining: number = limit - tasks.length;

            if (remaining <= 0) break;

            const batch: AgentTask[] = await prisma.agentTask.findMany({
                where: {
                    status: "PENDING",
                    priority,
                    runAt: { lte: now }
                },
                orderBy: [
                    { createdAt: "asc" },
                    { id: "asc" }
                ],
                take: remaining
            });

            tasks.push(...batch);
        }

        const report = {
            selected: tasks.length,
            claimed: 0,
            waitingReview: 0,
            completed: 0,
            failed: 0,
            skipped: 0,
            apiRequests: 0,
            emailsSent: 0
        };

        for (const task of tasks) {

            const claim = await prisma.agentTask.updateMany({
                where: {
                    id: task.id,
                    status: "PENDING",
                    attempts: task.attempts,
                    runAt: { lte: now }
                },
                data: {
                    status: "RUNNING",
                    startedAt: new Date(),
                    attempts: { increment: 1 }
                }
            });

            if (claim.count !== 1) {
                report.skipped++;
                continue;
            }

            report.claimed++;

            try {

                if (!allowedAgents.has(task.agent)) {
                    throw new Error("UNKNOWN_AGENT");
                }

                if (!reviewTasks.has(task.taskType)) {
                    throw new Error("UNKNOWN_AGENT_TASK");
                }

                if (!task.leadId) {
                    throw new Error("AGENT_TASK_LEAD_REQUIRED");
                }

                const review = await sales.reviewLead(
                    task.leadId
                );

                if (review.outreachAllowed !== false) {
                    throw new Error("OUTREACH_SAFETY_VIOLATION");
                }

                const result = await prisma.agentTask.updateMany({
                    where: {
                        id: task.id,
                        status: "RUNNING",
                        attempts: task.attempts + 1
                    },
                    data: {
                        status: "WAITING_REVIEW",
                        lastError: null
                    }
                });

                if (result.count !== 1) {
                    report.skipped++;
                    continue;
                }

                report.waitingReview++;

                console.log(
                    "TASK WAITING FOR REVIEW",
                    task.id,
                    review.nextAction
                );

            } catch (error) {

                const result = await prisma.agentTask.updateMany({
                    where: {
                        id: task.id,
                        status: "RUNNING",
                        attempts: task.attempts + 1
                    },
                    data: {
                        status: "FAILED",
                        lastError: "AGENT_TASK_PROCESSING_FAILED",
                        completedAt: new Date()
                    }
                });

                if (result.count === 1) {
                    report.failed++;
                } else {
                    report.skipped++;
                }
            }
        }

        return report;
    }

    return {
        processPendingTasks
    };
}
