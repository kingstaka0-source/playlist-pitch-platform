import "dotenv/config";
import { Prisma, PrismaClient } from "@prisma/client";
import { assertSafeAgentDatabase } from "../services/agents/agentDatabaseGuard";

assertSafeAgentDatabase();

const prisma = new PrismaClient();
const sourceType = "BRAVE_STORAGE_RIGHTS";

async function main() {
    const args = process.argv.slice(2);
    const purge = args.includes("--purge");

    if (args.some(arg =>
        !["--purge", "--confirm-brave-deletion"].includes(arg)
    )) {
        throw new Error("INVALID_BRAVE_MANAGEMENT_ARGUMENT");
    }

    if (purge) {
        if (!args.includes("--confirm-brave-deletion")) {
            throw new Error("BRAVE_DELETION_CONFIRMATION_REQUIRED");
        }

        if (process.env.AGENT_RESEARCH_ENABLED !== "false") {
            throw new Error("DISABLE_BRAVE_RESEARCH_FIRST");
        }

        if (process.env.BRAVE_STORAGE_RIGHTS_ENABLED !== "false") {
            throw new Error("DISABLE_BRAVE_STORAGE_FIRST");
        }

        if (process.env.BRAVE_PURGE_MAINTENANCE_CONFIRMED !== "true") {
            throw new Error("MAINTENANCE_CONFIRMATION_REQUIRED");
        }
    }

    const report = await prisma.$transaction(async tx => {
        const braveLeads = await tx.agentLead.count({
            where: { sourceType }
        });

        const untouchedCandidates = await tx.agentLead.count({
            where: {
                sourceType,
                status: "PENDING_REVIEW",
                identityVerified: false,
                contactVerified: false,
                consentVerified: false,
                outreachAllowed: false,
                lastReviewedAt: null,
                evidence: { equals: Prisma.DbNull },
                notes: null,
                contacts: { none: {} }
            }
        });

        const relatedTasks = await tx.agentTask.count({
            where: {
                lead: { is: { sourceType } }
            }
        });

        const relatedContacts = await tx.agentLeadContact.count({
            where: {
                lead: { is: { sourceType } }
            }
        });

        const relatedDrafts = await tx.businessEmailDraft.count({
            where: {
                lead: { is: { sourceType } }
            }
        });

        const independentLeads = await tx.agentLead.count({
            where: {
                sourceType: {
                    in: ["MANUAL", "FIRST_PARTY"]
                }
            }
        });

        const researchRuns = await tx.agentRun.count({
            where: {
                agent: "LEAD_RESEARCHER",
                mode: "BRAVE_REQUEST"
            }
        });

        const managerReports = await tx.agentRun.count({
            where: {
                agent: "MANAGER_AGENT",
                report: { not: Prisma.DbNull }
            }
        });

        const activeRuns = await tx.agentRun.count({
            where: { status: "RUNNING" }
        });

        const inventory = {
            braveLeads,
            untouchedCandidates,
            requiresIndividualReview:
                braveLeads - untouchedCandidates,
            relatedTasks,
            relatedContacts,
            relatedDrafts,
            independentLeads,
            researchRuns,
            managerReports,
            activeRuns
        };

        if (!purge) {
            return {
                mode: "INVENTORY_ONLY",
                ...inventory,
                deletedRecords: 0,
                databaseWrites: 0,
                apiRequests: 0,
                emailsSent: 0
            };
        }

        if (activeRuns > 0) {
            throw new Error("ACTIVE_AGENT_RUNS_PRESENT");
        }

        if (
            braveLeads !== untouchedCandidates ||
            relatedDrafts > 0
        ) {
            throw new Error("INDIVIDUAL_BRAVE_DATA_REVIEW_REQUIRED");
        }

        const tasks = await tx.agentTask.deleteMany({
            where: {
                lead: { is: { sourceType } }
            }
        });

        const contacts = await tx.agentLeadContact.deleteMany({
            where: {
                lead: { is: { sourceType } }
            }
        });

        const leads = await tx.agentLead.deleteMany({
            where: { sourceType }
        });

        const reports = await tx.agentRun.updateMany({
            where: {
                OR: [
                    { agent: "MANAGER_AGENT" },
                    {
                        agent: "LEAD_RESEARCHER",
                        mode: "BRAVE_REQUEST"
                    }
                ],
                report: { not: Prisma.DbNull }
            },
            data: {
                report: Prisma.DbNull
            }
        });

        const remainingBraveLeads = await tx.agentLead.count({
            where: { sourceType }
        });

        const remainingIndependentLeads = await tx.agentLead.count({
            where: {
                sourceType: {
                    in: ["MANUAL", "FIRST_PARTY"]
                }
            }
        });

        if (
            remainingBraveLeads !== 0 ||
            remainingIndependentLeads !== independentLeads
        ) {
            throw new Error("BRAVE_PURGE_VERIFICATION_FAILED");
        }

        return {
            mode: "PURGE_COMPLETED",
            deletedLeads: leads.count,
            deletedTasks: tasks.count,
            deletedContacts: contacts.count,
            clearedReports: reports.count,
            remainingBraveLeads,
            preservedIndependentLeads:
                remainingIndependentLeads,
            apiRequests: 0,
            emailsSent: 0
        };

    }, {
        isolationLevel: "Serializable",
        timeout: 30000
    });

    console.log("BRAVE DATA MANAGEMENT REPORT");
    console.log(JSON.stringify(report, null, 2));
}

main()
    .catch(error => {
        console.error(
            "BRAVE_DATA_MANAGEMENT_FAILED",
            error instanceof Error ? error.message : "UNKNOWN_ERROR"
        );
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());