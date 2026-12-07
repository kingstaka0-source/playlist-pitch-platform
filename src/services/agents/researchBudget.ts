import type { PrismaClient } from "@prisma/client";

export const RESEARCH_DAILY_LIMIT = 15;
export const RESEARCH_MONTHLY_LIMIT = 450;
export const RESEARCH_REQUEST_COST_USD = 0.01;

export function createResearchBudget(prisma: PrismaClient) {

    async function reserveRequest() {

        const now = new Date();

        const dayStart = new Date(Date.UTC(
            now.getUTCFullYear(),
            now.getUTCMonth(),
            now.getUTCDate()
        ));

        const monthStart = new Date(Date.UTC(
            now.getUTCFullYear(),
            now.getUTCMonth(),
            1
        ));

        return prisma.$transaction(async tx => {

            const monthly = await tx.agentRun.aggregate({
                where: {
                    agent: "LEAD_RESEARCHER",
                    mode: "BRAVE_REQUEST",
                    startedAt: { gte: monthStart }
                },
                _sum: { apiRequests: true }
            });

            const daily = await tx.agentRun.aggregate({
                where: {
                    agent: "LEAD_RESEARCHER",
                    mode: "BRAVE_REQUEST",
                    startedAt: { gte: dayStart }
                },
                _sum: { apiRequests: true }
            });

            const monthlyUsed = monthly._sum.apiRequests ?? 0;
            const dailyUsed = daily._sum.apiRequests ?? 0;

            if (dailyUsed >= RESEARCH_DAILY_LIMIT) {
                return {
                    allowed: false as const,
                    reason: "DAILY_LIMIT_REACHED"
                };
            }

            if (monthlyUsed >= RESEARCH_MONTHLY_LIMIT) {
                return {
                    allowed: false as const,
                    reason: "MONTHLY_LIMIT_REACHED"
                };
            }

            const reservation = await tx.agentRun.create({
                data: {
                    agent: "LEAD_RESEARCHER",
                    mode: "BRAVE_REQUEST",
                    status: "RUNNING",
                    apiRequests: 1,
                    estimatedCostUsd: RESEARCH_REQUEST_COST_USD,
                    databaseWrites: 1,
                    emailsSent: 0,
                    startedAt: now
                }
            });

            return {
                allowed: true as const,
                reservationId: reservation.id,
                dailyUsed: dailyUsed + 1,
                monthlyUsed: monthlyUsed + 1
            };

        }, {
            isolationLevel: "Serializable",
            timeout: 15000
        });
    }

    async function finishRequest(
        reservationId: string,
        success: boolean
    ) {
        return prisma.agentRun.updateMany({
            where: {
                id: reservationId,
                agent: "LEAD_RESEARCHER",
                mode: "BRAVE_REQUEST",
                status: "RUNNING"
            },
            data: {
                status: success ? "COMPLETED" : "FAILED",
                completedAt: new Date(),
                databaseWrites: 2,
                error: success ? null : "BRAVE_REQUEST_FAILED"
            }
        });
    }

    return {
        reserveRequest,
        finishRequest
    };
}
