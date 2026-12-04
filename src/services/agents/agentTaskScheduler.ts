import { Prisma, PrismaClient } from "@prisma/client";
import { createManagerAgent } from "./managerAgent";

export function createAgentTaskScheduler(
    prisma: PrismaClient
) {
    async function scheduleTasks() {

        return prisma.$transaction(async tx => {

            const manager = createManagerAgent(
                tx as unknown as PrismaClient
            );

            const plan = await manager.prepareDailyPlan();

            const report = {
                recommendations: plan.recommendations.length,
                created: 0,
                duplicatesSkipped: 0,
                recovered: 0,
                apiRequests: 0,
                emailsSent: 0
            };

            const staleBefore = new Date(
                Date.now() - 30 * 60 * 1000
            );

            const recovered = await tx.agentTask.updateMany({
                where: {
                    status: "RUNNING",
                    startedAt: { lt: staleBefore }
                },
                data: {
                    status: "WAITING_REVIEW",
                    lastError: "STALE_TASK_REQUIRES_REVIEW"
                }
            });

            report.recovered = recovered.count;

            for (const item of plan.recommendations) {

                if (item.outreachAllowed !== false) {
                    throw new Error("UNSAFE_AGENT_RECOMMENDATION");
                }

                const existing = await tx.agentTask.findFirst({
                    where: {
                        leadId: item.leadId,
                        agent: item.agent,
                        taskType: item.nextAction,
                        status: {
                            in: [
                                "PENDING",
                                "RUNNING",
                                "WAITING_REVIEW",
                                "COMPLETED"
                            ]
                        }
                    },
                    select: { id: true }
                });

                if (existing) {
                    report.duplicatesSkipped++;
                    continue;
                }

                await tx.agentTask.create({
                    data: {
                        leadId: item.leadId,
                        agent: item.agent,
                        taskType: item.nextAction,
                        title: item.nextAction,
                        priority: item.priority,
                        status: "PENDING"
                    }
                });

                report.created++;
            }

            return report;

        }, {
            isolationLevel:
                Prisma.TransactionIsolationLevel.Serializable,
            timeout: 30000
        });
    }

    return {
        scheduleTasks
    };
}
