import { assertSafeAgentDatabase } from "../services/agents/agentDatabaseGuard";
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

assertSafeAgentDatabase();

const prisma = new PrismaClient();

async function main() {
    const now = new Date();

    const since = new Date(
        now.getTime() - 24 * 60 * 60 * 1000
    );

    const [
        totalLeads,
        newLeads,
        verifiedLeads,
        pendingTasks,
        runningTasks,
        waitingReview,
        completedTasks,
        failedTasks,
        runs,
        totals,
        reviewQueue
    ] = await Promise.all([
        prisma.agentLead.count(),

        prisma.agentLead.count({
            where: {
                createdAt: { gte: since }
            }
        }),

        prisma.agentLead.count({
            where: { identityVerified: true }
        }),

        prisma.agentTask.count({
            where: { status: "PENDING" }
        }),

        prisma.agentTask.count({
            where: { status: "RUNNING" }
        }),

        prisma.agentTask.count({
            where: { status: "WAITING_REVIEW" }
        }),

        prisma.agentTask.count({
            where: {
                status: "COMPLETED",
                completedAt: { gte: since }
            }
        }),

        prisma.agentTask.count({
            where: {
                status: "FAILED",
                completedAt: { gte: since }
            }
        }),

        prisma.agentRun.groupBy({
            by: ["agent", "status"],
            where: {
                startedAt: { gte: since }
            },
            _count: { _all: true }
        }),

        prisma.agentRun.aggregate({
            where: {
                startedAt: { gte: since }
            },
            _sum: {
                apiRequests: true,
                candidatesFound: true,
                candidatesVerified: true,
                estimatedCostUsd: true,
                databaseWrites: true,
                emailsSent: true
            }
        }),

        prisma.agentTask.findMany({
            where: {
                status: "WAITING_REVIEW"
            },
            orderBy: { createdAt: "asc" },
            take: 20,
            select: {
                id: true,
                agent: true,
                taskType: true,
                title: true,
                priority: true,
                lead: {
                    select: {
                        name: true,
                        leadType: true
                    }
                }
            }
        })
    ]);

    const report = {
        company: "TuneReach",
        reportType: "DAILY_MANAGEMENT_REPORT",
        generatedAt: now.toISOString(),
        periodStart: since.toISOString(),

        leads: {
            total: totalLeads,
            newLast24Hours: newLeads,
            identityVerified: verifiedLeads
        },

        tasks: {
            pending: pendingTasks,
            running: runningTasks,
            waitingReview,
            completedLast24Hours: completedTasks,
            failedLast24Hours: failedTasks
        },

        activity: {
            apiRequests: totals._sum.apiRequests ?? 0,
            candidatesFound: totals._sum.candidatesFound ?? 0,
            candidatesVerified: totals._sum.candidatesVerified ?? 0,
            databaseWrites: totals._sum.databaseWrites ?? 0,
            emailsSent: totals._sum.emailsSent ?? 0,
            estimatedCostUsd: Number(
                totals._sum.estimatedCostUsd ?? 0
            )
        },

        agentRuns: runs.map(run => ({
            agent: run.agent,
            status: run.status,
            count: run._count._all
        })),

        founderReviewQueue: reviewQueue
    };

    console.log("TUNEREACH DAILY MANAGEMENT REPORT");
    console.log(JSON.stringify(report, null, 2));
    console.log("Report database writes: 0");
    console.log("Report API requests: 0");
    console.log("Report emails sent: 0");
    console.log("DAILY MANAGEMENT REPORT COMPLETED");
}

main()
    .catch(error => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
