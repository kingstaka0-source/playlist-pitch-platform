// Commercial history and review state only. No sending or database access.
export const ACTIVE_COMMERCIAL_TASKS = ["PENDING", "RUNNING", "WAITING_REVIEW"];

export function latestCommercialActivity(evidence: unknown) {
    const value = evidence as { commercialHistory?: unknown } | null;
    const history = value?.commercialHistory;
    let outbound = 0;
    let replied = 0;
    if (Array.isArray(history)) {
        for (const event of history) {
            if (!event || typeof event !== "object" || Array.isArray(event) ||
                typeof event.occurredAt !== "string") continue;
            const timestamp = Date.parse(event.occurredAt);
            if (!Number.isFinite(timestamp)) continue;
            if (["CONTACTED", "FOLLOW_UP_SENT", "BUSINESS_EMAIL_SENT_HISTORY"].includes(event.action)) {
                outbound = Math.max(outbound, timestamp);
            } else if (event.action === "REPLIED") {
                replied = Math.max(replied, timestamp);
            }
        }
    }
    return { outbound, replied, latest: Math.max(outbound, replied) };
}

export function isNewCommercialReply(evidence: unknown, receivedAt: number, now: number) {
    const activity = latestCommercialActivity(evidence);
    return activity.outbound > 0 && Number.isFinite(receivedAt) &&
        receivedAt <= now && receivedAt > activity.latest;
}

type ReviewTask = { taskType: string; status: string; runAt: Date };
export function repliedReviewState(tasks: ReviewTask[], now: Date) {
    const active = tasks.filter(task => ACTIVE_COMMERCIAL_TASKS.includes(task.status));
    if (active.some(task => task.taskType === "REVIEW_POSSIBLE_COMMERCIAL_REPLY")) return "REVIEW_REPLY";
    const followups = active.filter(task => task.taskType === "REVIEW_COMMERCIAL_FOLLOW_UP");
    if (followups.some(task => task.runAt <= now)) return "FOLLOW_UP";
    return followups.length ? "WAIT_FOR_REPLY" : "REVIEW_REPLY";
}
