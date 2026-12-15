import type { Prisma, PrismaClient } from "@prisma/client";

type LeadType = "CURATOR" | "ARTIST" | "PARTNER";

type AgentName =
    | "LEAD_RESEARCHER"
    | "CURATOR_RECRUITER"
    | "ARTIST_RECRUITER"
    | "SALES_MANAGER"
    | "MANAGER_AGENT";

type LeadInput = {
    leadType: LeadType;
    name: string;
    identityKey: string;
    sourceType: "MANUAL" | "FIRST_PARTY" | "TEST_FIXTURE" | "BRAVE_STORAGE_RIGHTS";
    sourceUrl?: string;
    priority?: "HIGH" | "MEDIUM" | "LOW";
    evidence?: Prisma.InputJsonObject;
};

const allowedSources = new Set([
    "MANUAL",
    "FIRST_PARTY",
    "TEST_FIXTURE",
    "BRAVE_STORAGE_RIGHTS"
]);

export function createAgentMemory(prisma: PrismaClient) {

    async function registerLead(input: LeadInput) {

        if (!allowedSources.has(input.sourceType)) {
            throw new Error("AGENT_SOURCE_NOT_ALLOWED");
        }

        if (!["CURATOR", "ARTIST", "PARTNER"].includes(input.leadType)) {
            throw new Error("INVALID_LEAD_TYPE");
        }

        const name = input.name.trim();
        const key = input.identityKey.trim().toLowerCase();

        if (!name || !key || name.length > 200 || key.length > 500) {
            throw new Error("INVALID_AGENT_LEAD");
        }

        let sourceUrl: string | undefined;

        if (input.sourceUrl) {
            const url = new URL(input.sourceUrl);

            if (
                url.protocol !== "https:" ||
                url.username ||
                url.password
            ) {
                throw new Error("INVALID_SOURCE_URL");
            }

            url.hash = "";
            sourceUrl = url.href;
        }

        const identityKey =
            (input.sourceType === "BRAVE_STORAGE_RIGHTS"
                ? "brave:"
                : "") +
            input.leadType.toLowerCase() + ":" + key;

        return prisma.agentLead.upsert({
            where: { identityKey },
            update: {},
            create: {
                leadType: input.leadType,
                name,
                identityKey,
                sourceType: input.sourceType,
                sourceUrl,
                status: "PENDING_REVIEW",
                priority: input.priority ?? "MEDIUM",
                evidence: input.evidence,
                identityVerified: false,
                contactVerified: false,
                consentVerified: false,
                outreachAllowed: false
            }
        });
    }

    async function createTask(input: {
        agent: AgentName;
        taskType: string;
        title: string;
        leadId?: string;
        priority?: "HIGH" | "MEDIUM" | "LOW";
    }) {
        return prisma.agentTask.create({
            data: {
                agent: input.agent,
                taskType: input.taskType,
                title: input.title,
                leadId: input.leadId,
                priority: input.priority || "MEDIUM",
                status: "PENDING"
            }
        });
    }

    async function startRun(agent: AgentName) {
        return prisma.agentRun.create({
            data: {
                agent,
                status: "RUNNING",
                mode: "PREVIEW_ONLY"
            }
        });
    }

    async function finishRun(
        id: string,
        input: {
            apiRequests?: number;
            candidatesFound?: number;
            candidatesVerified?: number;
            estimatedCostUsd?: number;
        }
    ) {
        const values = [
            input.apiRequests ?? 0,
            input.candidatesFound ?? 0,
            input.candidatesVerified ?? 0
        ];

        if (values.some(value =>
            !Number.isSafeInteger(value) || value < 0
        )) {
            throw new Error("INVALID_RUN_COUNTER");
        }

        const cost = input.estimatedCostUsd ?? 0;

        if (!Number.isFinite(cost) || cost < 0) {
            throw new Error("INVALID_RUN_COST");
        }

        return prisma.agentRun.updateMany({
            where: {
                id,
                status: "RUNNING"
            },
            data: {
                status: "COMPLETED",
                apiRequests: values[0],
                candidatesFound: values[1],
                candidatesVerified: values[2],
                estimatedCostUsd: cost,
                completedAt: new Date()
            }
        });
    }

    async function getOverview() {
        const [
            leads,
            researchCandidates,
            pendingTasks,
            runningTasks,
            completedRuns,
            verifiedLeads,
            outreachAllowed
        ] = await Promise.all([
            prisma.agentLead.count({
                where: {
                    sourceType: {
                        in: ["MANUAL", "FIRST_PARTY"]
                    }
                }
            }),
            prisma.agentLead.count({
                where: {
                    sourceType: "BRAVE_STORAGE_RIGHTS"
                }
            }),
            prisma.agentTask.count({
                where: { status: "PENDING" }
            }),
            prisma.agentTask.count({
                where: { status: "RUNNING" }
            }),
            prisma.agentRun.count({
                where: { status: "COMPLETED" }
            }),
            prisma.agentLead.count({
                where: { identityVerified: true }
            }),
            prisma.agentLead.count({
                where: { outreachAllowed: true }
            })
        ]);

        return {
            leads,
            researchCandidates,
            pendingTasks,
            runningTasks,
            completedRuns,
            verifiedLeads,
            outreachAllowed
        };
    }

    return {
        registerLead,
        createTask,
        startRun,
        finishRun,
        getOverview
    };
}
