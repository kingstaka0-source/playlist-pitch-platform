import type { PrismaClient } from "@prisma/client";

const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
const STALE_MINUTES = 30;
const DUE_MINUTES = 15;

type StatusRow = { status: string; _count: { _all: number } };
function counts(rows: StatusRow[], expected: string[] = []) {
    const result = new Map<string, number>(expected.map(status => [status, 0] as const));
    for (const row of rows) result.set(row.status, (result.get(row.status) ?? 0) + row._count._all);
    return Object.fromEntries(result);
}
function present(env: Record<string, string | undefined>, name: string) {
    return Boolean(env[name]?.trim());
}
export function integrationConfiguration(env: Record<string, string | undefined>) {
    return {
        stripeRevenue: (env.REVENUE_STRIPE_READ_KEY ?? "").trim().startsWith("rk_live_"),
        stripeBilling: present(env, "STRIPE_SECRET_KEY"),
        spotify: present(env, "SPOTIFY_CLIENT_ID") && present(env, "SPOTIFY_CLIENT_SECRET"),
        resend: present(env, "RESEND_API_KEY"),
        openai: present(env, "OPENAI_API_KEY"),
        clerkLifecycle: present(env, "CLERK_LIFECYCLE_WEBHOOK_SIGNING_SECRET")
    };
}

async function readDiagnostics(prisma: PrismaClient, now: Date) {
    const since = new Date(now.getTime() - DAY);
    const stale = new Date(now.getTime() - STALE_MINUTES * MINUTE);
    const overdue = new Date(now.getTime() - DUE_MINUTES * MINUTE);
    const window = { gte: since, lt: now };
    return prisma.$transaction(async tx => {
        const [
            matchStates, dueMatches, overdueMatches, staleMatches, matchWithoutLock,
            matchesUpdatedToday, latestMatch,
            taskStates, dueTasks, staleTasks, tasksMissingStart, tasksUpdatedToday,
            agentRunsToday, staleRuns, latestManagerRun,
            emailSent, emailFailed, reservedStale,
            deliveredPitchRecords, emailPitchStates, businessSent, businessSendingStale
        ] = await Promise.all([
            tx.matchJob.groupBy({ by: ["status"], _count: { _all: true } }),
            tx.matchJob.count({ where: { status: "QUEUED", runAt: { lte: now } } }),
            tx.matchJob.count({ where: { status: "QUEUED", runAt: { lt: overdue } } }),
            tx.matchJob.count({ where: { status: "RUNNING", lockedAt: { lt: stale } } }),
            tx.matchJob.count({ where: { status: "RUNNING", lockedAt: null } }),
            tx.matchJob.groupBy({ by: ["status"], where: { updatedAt: window }, _count: { _all: true } }),
            tx.matchJob.findFirst({ where: { status: { in: ["SUCCEEDED", "FAILED"] } },
                orderBy: { updatedAt: "desc" }, select: { status: true, updatedAt: true } }),
            tx.agentTask.groupBy({ by: ["status"], _count: { _all: true } }),
            tx.agentTask.count({ where: { status: "PENDING", runAt: { lte: now } } }),
            tx.agentTask.count({ where: { status: "RUNNING", startedAt: { lt: stale } } }),
            tx.agentTask.count({ where: { status: "RUNNING", startedAt: null } }),
            tx.agentTask.groupBy({ by: ["status"], where: { updatedAt: window }, _count: { _all: true } }),
            tx.agentRun.groupBy({ by: ["status"], where: { startedAt: window }, _count: { _all: true } }),
            tx.agentRun.count({ where: { status: "RUNNING", startedAt: { lt: stale } } }),
            tx.agentRun.findFirst({ where: { agent: "MANAGER_AGENT" }, orderBy: { startedAt: "desc" },
                select: { status: true, startedAt: true, completedAt: true } }),
            tx.outreachDelivery.count({ where: { sentAt: window } }),
            tx.outreachDelivery.count({ where: { failedAt: window } }),
            tx.outreachDelivery.count({ where: { status: "RESERVED", reservedAt: { lt: stale } } }),
            tx.pitch.count({ where: { channel: "EMAIL", deliveryStatus: "DELIVERED", deliveredAt: window,
                providerMessageId: { not: null } } }),
            tx.pitch.groupBy({ by: ["deliveryStatus"], where: { channel: "EMAIL", updatedAt: window },
                _count: { _all: true } }),
            tx.businessEmailDraft.count({ where: { sentAt: window } }),
            tx.businessEmailDraft.count({ where: { status: "SENDING", OR: [
                { sendStartedAt: { lt: stale } }, { sendStartedAt: null }
            ] } })
        ]);
        return {
            matching: {
                statuses: counts(matchStates, ["QUEUED","RUNNING","SUCCEEDED","FAILED"]),
                due: dueMatches, overdue: overdueMatches,
                runningOlderThanThreshold: staleMatches, runningWithoutLock: matchWithoutLock,
                updatedLast24Hours: counts(matchesUpdatedToday, ["QUEUED","RUNNING","SUCCEEDED","FAILED"]),
                latestTerminal: latestMatch ? { status: latestMatch.status, updatedAt: latestMatch.updatedAt.toISOString() } : null
            },
            agents: {
                taskStatuses: counts(taskStates, ["PENDING","RUNNING","WAITING_REVIEW","COMPLETED","FAILED"]),
                due: dueTasks, runningOlderThanThreshold: staleTasks, runningWithoutStart: tasksMissingStart,
                tasksUpdatedLast24Hours: counts(tasksUpdatedToday, ["PENDING","RUNNING","WAITING_REVIEW","COMPLETED","FAILED"]),
                runsStartedLast24Hours: counts(agentRunsToday, ["RUNNING","COMPLETED","FAILED"]),
                runsOlderThanThreshold: staleRuns,
                latestManager: latestManagerRun ? { status: latestManagerRun.status,
                    startedAt: latestManagerRun.startedAt.toISOString(), completedAt: latestManagerRun.completedAt?.toISOString() ?? null } : null
            },
            email: {
                outreachSentAtLast24Hours: emailSent, outreachFailedAtLast24Hours: emailFailed,
                reservationsOlderThanThreshold: reservedStale,
                pitchDeliveryRecordedLast24Hours: deliveredPitchRecords,
                pitchStatesUpdatedLast24Hours: counts(emailPitchStates.map(row => ({ status: row.deliveryStatus ?? "NOT_RECORDED", _count: row._count }))),
                businessSentAtLast24Hours: businessSent, businessSendingNeedsReview: businessSendingStale
            }
        };
    }, { isolationLevel: "RepeatableRead", maxWait: 5000, timeout: 20000 });
}

export async function getSystemHealth(prisma: PrismaClient, now = new Date(), env = process.env) {
    const started = Date.now();
    const common = {
        ok: true as const, asOf: now.toISOString(), last24HoursFrom: new Date(now.getTime()-DAY).toISOString(),
        thresholds: { reviewMinutes: STALE_MINUTES, queuedOverdueMinutes: DUE_MINUTES },
        respondingProcessUptimeSeconds: Math.floor(process.uptime()),
        configuration: integrationConfiguration(env),
        coverage: { independentWorkerHeartbeat: false, continuousUptime: false, externalProbe: false }
    };
    try {
        const diagnostics = await readDiagnostics(prisma, now);
        return { ...common, data: { status: "available" as const, readElapsedMs: Date.now()-started, ...diagnostics } };
    } catch {
        // This is a snapshot/query failure; it is not proof the entire DB is offline.
        // Never expose raw Prisma errors, configuration values, customer records or secrets.
        return { ...common, data: { status: "unavailable" as const } };
    }
}
