import "dotenv/config";
import { Prisma, PrismaClient } from "@prisma/client";
import { assertSafeAgentDatabase } from "../services/agents/agentDatabaseGuard";

assertSafeAgentDatabase();

const prisma = new PrismaClient();

async function main() {
    const sourceType = "BRAVE_STORAGE_RIGHTS";

    const report = await prisma.$transaction(async tx => {
        const total = await tx.agentLead.count({
            where: { sourceType }
        });

        const untouched = await tx.agentLead.count({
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

        const researchRuns = await tx.agentRun.count({
            where: {
                agent: "LEAD_RESEARCHER",
                mode: "BRAVE_REQUEST"
            }
        });

        const independentLeads = await tx.agentLead.count({
            where: {
                sourceType: {
                    in: ["MANUAL", "FIRST_PARTY"]
                }
            }
        });

        return {
            mode: "INVENTORY_ONLY",
            braveLeads: total,
            untouchedCandidates: untouched,
            requiresIndividualReview: total - untouched,
            relatedTasks,
            relatedContacts,
            researchBudgetRecords: researchRuns,
            independentLeads,
            databaseWrites: 0,
            deletedRecords: 0,
            apiRequests: 0,
            emailsSent: 0
        };
    }, {
        isolationLevel: "RepeatableRead",
        timeout: 30000
    });

    console.log("BRAVE DATA MANAGEMENT REPORT");
    console.log(JSON.stringify(report, null, 2));
    console.log("BRAVE DATA INVENTORY COMPLETED");
}

main()
    .catch(() => {
        console.error("BRAVE_DATA_INVENTORY_FAILED");
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());