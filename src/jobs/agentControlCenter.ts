import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { assertSafeAgentDatabase } from "../services/agents/agentDatabaseGuard";
import { createAgentMemory } from "../services/agents/agentMemory";
import { createCommercialRelationships } from "../services/agents/commercialRelationships";
import { createSalesManager } from "../services/agents/salesManager";

async function main() {
    assertSafeAgentDatabase();

    if (
        process.env.RENDER === "true" ||
        process.env.NODE_ENV === "production"
    ) {
        throw new Error("CONTROL_CENTER_LOCAL_ONLY");
    }

    const prisma = new PrismaClient();
    const memory = createAgentMemory(prisma);
    const commercial = createCommercialRelationships(prisma);
    const sales = createSalesManager(prisma);

    const rl = createInterface({
        input: stdin,
        output: stdout
    });

    async function ask(question: string) {
        return (await rl.question(question)).trim();
    }

    async function runJob(file: string) {
        rl.pause();

        try {
            const result = spawnSync(
                process.execPath,
                [join(__dirname, file)],
                {
                    stdio: "inherit",
                    env: process.env
                }
            );

            if (result.error || result.status !== 0) {
                throw new Error("AGENT_JOB_FAILED");
            }
        } finally {
            rl.resume();
        }
    }

    async function listLeads() {
        const search = await ask("Search name (Enter = all): ");

        const leads = await prisma.agentLead.findMany({
            where: search ? {
                name: {
                    contains: search,
                    mode: "insensitive"
                }
            } : {},
            orderBy: { updatedAt: "desc" },
            take: 50,
            select: {
                id: true,
                name: true,
                leadType: true,
                priority: true,
                status: true,
                identityVerified: true,
                contactVerified: true,
                consentVerified: true,
                outreachAllowed: true
            }
        });

        console.table(leads);
    }

    async function listTasks(followUpsOnly = false) {
        const tasks = await prisma.agentTask.findMany({
            where: {
                status: {
                    in: ["PENDING", "RUNNING", "WAITING_REVIEW"]
                },
                ...(followUpsOnly ? {
                    taskType: "REVIEW_COMMERCIAL_FOLLOW_UP"
                } : {})
            },
            orderBy: { runAt: "asc" },
            take: 50,
            include: {
                lead: {
                    select: {
                        id: true,
                        name: true,
                        status: true
                    }
                }
            }
        });

        console.table(tasks.map(task => ({
            taskId: task.id,
            leadId: task.lead?.id,
            lead: task.lead?.name,
            agent: task.agent,
            task: task.taskType,
            priority: task.priority,
            status: task.status,
            due: task.runAt.toISOString()
        })));
    }

    async function reviewLead() {
        const leadId = await ask("Lead ID: ");

        const lead = await prisma.agentLead.findUnique({
            where: { id: leadId }
        });

        if (!lead) {
            throw new Error("AGENT_LEAD_NOT_FOUND");
        }

        console.log(JSON.stringify({
            lead,
            recommendation: await sales.reviewLead(leadId)
        }, null, 2));
    }

    async function recordAction() {
        const leadId = await ask("Lead ID: ");

        const lead = await prisma.agentLead.findUnique({
            where: { id: leadId }
        });

        if (!lead) {
            throw new Error("AGENT_LEAD_NOT_FOUND");
        }

        console.log(`Lead: ${lead.name}`);
        console.log(`Current status: ${lead.status}`);

        console.log(`
1. CONTACTED
2. FOLLOW_UP_DUE
3. FOLLOW_UP_SENT
4. REPLIED
5. CONVERTED
6. NOT_INTERESTED
7. DO_NOT_CONTACT
0. Cancel
`);

        const actions = [
            "CONTACTED",
            "FOLLOW_UP_DUE",
            "FOLLOW_UP_SENT",
            "REPLIED",
            "CONVERTED",
            "NOT_INTERESTED",
            "DO_NOT_CONTACT"
        ] as const;

        const choice = await ask("Action: ");

        if (choice === "0") return;

        if (!/^[1-7]$/.test(choice)) {
            throw new Error("INVALID_ACTION");
        }

        const action = actions[Number(choice) - 1];

        const note = await ask("Record what actually happened: ");

        const date = await ask(
            "Event date YYYY-MM-DDTHH:mm:ssZ (Enter = now): "
        );

        const occurredAt = date ? new Date(date) : undefined;

        console.log({
            lead: lead.name,
            action,
            note,
            occurredAt: occurredAt ?? "Now",
            emailsWillBeSent: 0
        });

        if (await ask("Confirm recording? (YES / NO): ") !== "YES") {
            console.log("ACTION CANCELLED");
            return;
        }

        const result = await commercial.recordAction({
            leadId,
            action,
            note,
            occurredAt
        });

        console.log(JSON.stringify(result, null, 2));
    }

    try {
        while (true) {
            console.log(`
========================================
       TUNEREACH CONTROL CENTER
       Founder & Management
========================================
Environment: LOCAL DEVELOPMENT
Automatic outreach: DISABLED

1. Management overview
2. Register new lead
3. Browse leads
4. Review open tasks
5. Record commercial action
6. Review follow-ups
7. Run Agent Team
8. Inspect lead and recommendation
9. Daily management report
0. Exit
========================================
`);

            const choice = await ask("Select option: ");

            try {
                switch (choice) {
                    case "1":
                        console.log(await memory.getOverview());
                        break;
                    case "2":
                        await runJob("registerAgentLead.js");
                        break;
                    case "3":
                        await listLeads();
                        break;
                    case "4":
                        await listTasks();
                        break;
                    case "5":
                        await recordAction();
                        break;
                    case "6":
                        await listTasks(true);
                        break;
                    case "7":
                        if (
                            await ask("Run local Agent Team? (YES / NO): ")
                            === "YES"
                        ) {
                            await runJob("runAgentTeam.js");
                        }
                        break;
                    case "8":
                        await reviewLead();
                        break;
                    case "9":
                        await runJob("runAgentDailyReport.js");
                        break;
                    case "0":
                        console.log("CONTROL CENTER CLOSED");
                        return;
                    default:
                        console.log("INVALID OPTION");
                }
            } catch (error) {
                console.error(
                    error instanceof Error
                        ? error.message
                        : "CONTROL_CENTER_ACTION_FAILED"
                );
            }
        }
    } finally {
        rl.close();
        await prisma.$disconnect();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});