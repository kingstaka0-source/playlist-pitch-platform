import { assertSafeAgentDatabase } from "../services/agents/agentDatabaseGuard";
import { createAgentTaskScheduler } from "../services/agents/agentTaskScheduler";
import { createAgentTaskProcessor } from "../services/agents/agentTaskProcessor";
import "dotenv/config";
import { prepareCommercialDrafts } from "../services/agents/commercialPreparation";
import { createSalesMailboxReview } from "../services/agents/salesMailboxReview";
import { PrismaClient } from "@prisma/client";
import { createAgentMemory } from "../services/agents/agentMemory";
import { createManagerAgent } from "../services/agents/managerAgent";
import { createLeadResearcher } from "../services/agents/leadResearcher";
import { createMarketingAgent } from "../services/agents/marketingAgent";
import { collectWeeklyMarketingSeo } from "../services/agents/marketingSeo";

assertSafeAgentDatabase();

const prisma = new PrismaClient();

async function main() {
    const memory = createAgentMemory(prisma);
    const manager = createManagerAgent(prisma);

    const run = await memory.startRun("MANAGER_AGENT");

    try {
        const researcher = createLeadResearcher(prisma);
        const researchReport = await researcher.discover().catch(() => {
            console.warn("LEAD RESEARCH: Research temporarily unavailable.");

            return {
                agent: "LEAD_RESEARCHER",
                status: "RESEARCH_UNAVAILABLE",
                apiRequests: null,
                candidatesFound: null,
                candidatesRegistered: null,
                candidatesVerified: 0,
                duplicatesSkipped: null,
                failedRequests: null,
                emailsSent: 0,
                estimatedCostUsd: null
            };
        });

        if (
            researchReport.emailsSent !== 0 ||
            researchReport.candidatesVerified !== 0
        ) {
            throw new Error("RESEARCH_SAFETY_CHECK_FAILED");
        }

        console.log(
            "LEAD RESEARCH REPORT",
            JSON.stringify(researchReport)
        );

        const scheduler = createAgentTaskScheduler(prisma);
        const scheduleReport = await scheduler.scheduleTasks();

        console.log(
            "AGENT SCHEDULE REPORT",
            JSON.stringify(scheduleReport)
        );

        const processor = createAgentTaskProcessor(prisma);
        const taskReport = await processor.processPendingTasks(20);
        console.log("AGENT TASK REPORT", JSON.stringify(taskReport));

        const mailboxReview = createSalesMailboxReview(prisma);
        const mailboxReport = await mailboxReview.reviewInbox();

        if (
            mailboxReport.emailsSent !== 0 ||
            mailboxReport.apiRequests !== 0
        ) {
            throw new Error("MAILBOX_REVIEW_SAFETY_CHECK_FAILED");
        }

        console.log(
            "SALES MAILBOX REPORT",
            JSON.stringify(mailboxReport)
        );

        const commercialPreparationReport = await prepareCommercialDrafts(
            prisma, mailboxReport.status === "COMPLETED"
        ).catch(() => {
            console.warn("COMMERCIAL PREPARATION: Assessment unavailable.");
            return { status: "FAILED", assessed: null, draftsCreated: null, databaseWrites: 0, emailsSent: 0, apiRequests: 0 };
        });
        if (commercialPreparationReport.emailsSent !== 0 || commercialPreparationReport.apiRequests !== 0) {
            throw new Error("COMMERCIAL_PREPARATION_SAFETY_CHECK_FAILED");
        }
        console.log("COMMERCIAL PREPARATION REPORT", JSON.stringify(commercialPreparationReport));

        // Independent, opt-in Google read-only collector. Never changes the draft agent safety counters.
        const seoReport = await collectWeeklyMarketingSeo(prisma).catch(() => {
            console.warn("SEO INTELLIGENCE: Collection unavailable.");
            return { status: "FAILED", searchRequests: null, oauthRequests: null };
        });
        console.log("SEO INTELLIGENCE REPORT", JSON.stringify(seoReport));

        const marketingReport =
            process.env.AGENT_MARKETING_ENABLED === "true"
                ? await createMarketingAgent(prisma).prepareDailyDraft()
                    .catch(() => {
                        console.warn("MARKETING AGENT: Draft preparation failed.");

                        return {
                            agent: "MARKETING_AGENT",
                            status: "FAILED",
                            postsPublished: 0,
                            apiRequests: 0,
                            emailsSent: 0,
                            estimatedCostUsd: 0
                        };
                    })
                : {
                    agent: "MARKETING_AGENT",
                    status: "DISABLED",
                    postsPublished: 0,
                    apiRequests: 0,
                    emailsSent: 0,
                    estimatedCostUsd: 0
                };

        if (
            marketingReport.postsPublished !== 0 ||
            marketingReport.apiRequests !== 0 ||
            marketingReport.emailsSent !== 0 ||
            marketingReport.estimatedCostUsd !== 0
        ) {
            throw new Error("MARKETING_SAFETY_CHECK_FAILED");
        }

        console.log(
            "MARKETING AGENT REPORT",
            JSON.stringify(marketingReport)
        );

        const plan = await manager.prepareDailyPlan();

        if (
            plan.apiRequests !== 0 ||
            plan.databaseWrites !== 0 ||
            plan.emailsSent !== 0 ||
            plan.recommendations.some(
                item => item.outreachAllowed !== false
            )
        ) {
            throw new Error("AGENT_SAFETY_CHECK_FAILED");
        }

        await prisma.agentRun.update({
            where: { id: run.id },
            data: {
                status: "COMPLETED",
                report: JSON.parse(JSON.stringify({ ...plan, scheduleReport, taskReport, mailboxReport, researchReport, marketingReport, seoReport, commercialPreparationReport })),
                completedAt: new Date(),
                apiRequests: 0,
                candidatesFound: 0,
                candidatesVerified: 0,
                databaseWrites: 2 + scheduleReport.created + scheduleReport.recovered + taskReport.claimed * 2 + mailboxReport.databaseWrites + commercialPreparationReport.databaseWrites,
                emailsSent: 0,
                estimatedCostUsd: 0
            }
        });

        console.log("TUNEREACH AGENT TEAM REPORT");
        console.log(JSON.stringify(plan, null, 2));
        console.log("Run ID:", run.id);
        console.log("Run registration writes: 2");
        console.log("Research leads registered:", researchReport.candidatesRegistered);
        console.log("Task writes:", scheduleReport.created + scheduleReport.recovered + taskReport.claimed * 2 + mailboxReport.databaseWrites);
        console.log("Research API requests:", researchReport.apiRequests);
        console.log("Emails sent: 0");
        console.log("Estimated research cost USD:", researchReport.estimatedCostUsd);
        console.log("AGENT TEAM RUN COMPLETED");

    } catch (error) {
        await prisma.agentRun.update({
            where: { id: run.id },
            data: {
                status: "FAILED",
                error: "AGENT_TEAM_RUN_FAILED",
                completedAt: new Date()
            }
        });

        throw error;
    }
}

main()
    .catch(error => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
