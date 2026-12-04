import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { assertSafeAgentDatabase } from "../services/agents/agentDatabaseGuard";
import { createAgentMemory } from "../services/agents/agentMemory";

async function main() {
    assertSafeAgentDatabase();

    if (
        process.env.RENDER === "true" ||
        process.env.NODE_ENV === "production"
    ) {
        throw new Error("MANUAL_REGISTRATION_LOCAL_ONLY");
    }

    const rl = createInterface({
        input: stdin,
        output: stdout
    });

    const prisma = new PrismaClient();

    try {
        console.log("\n=== TUNEREACH LEAD REGISTRATION ===\n");

        const leadType = (
            await rl.question("Type (CURATOR / ARTIST / PARTNER): ")
        ).trim().toUpperCase();

        if (
            leadType !== "CURATOR" &&
            leadType !== "ARTIST" &&
            leadType !== "PARTNER"
        ) {
            throw new Error("INVALID_LEAD_TYPE");
        }

        const name = (
            await rl.question("Name: ")
        ).trim();

        const sourceUrl = (
            await rl.question("Official website or profile URL: ")
        ).trim();

        const url = new URL(sourceUrl);

        if (
            url.protocol !== "https:" ||
            url.username ||
            url.password
        ) {
            throw new Error("INVALID_SOURCE_URL");
        }

        url.hash = "";
        url.search = "";

        const priority = (
            await rl.question("Priority (HIGH / MEDIUM / LOW): ")
        ).trim().toUpperCase();

        if (
            priority !== "HIGH" &&
            priority !== "MEDIUM" &&
            priority !== "LOW"
        ) {
            throw new Error("INVALID_PRIORITY");
        }

        const confirmed = (
            await rl.question(
                "Independently sourced and permitted to store? (YES / NO): "
            )
        ).trim().toUpperCase();

        if (confirmed !== "YES") {
            console.log("REGISTRATION CANCELLED");
            return;
        }

        const memory = createAgentMemory(prisma);

        const lead = await memory.registerLead({
            leadType,
            name,
            identityKey: url.href.replace(/\/$/, ""),
            sourceType: "MANUAL",
            sourceUrl: url.href,
            priority
        });

        console.log(JSON.stringify({
            leadId: lead.id,
            name: lead.name,
            leadType: lead.leadType,
            priority: lead.priority,
            status: lead.status,
            identityVerified: lead.identityVerified,
            contactVerified: lead.contactVerified,
            consentVerified: lead.consentVerified,
            outreachAllowed: lead.outreachAllowed
        }, null, 2));

        console.log("LEAD REGISTERED FOR REVIEW");

    } finally {
        rl.close();
        await prisma.$disconnect();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});