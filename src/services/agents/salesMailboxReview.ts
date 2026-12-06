import type { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { listBusinessInbox } from "../businessMailbox";
import { createMailboxRecognition } from "./mailboxRecognition";

export function createSalesMailboxReview(prisma: PrismaClient) {

    const recognition = createMailboxRecognition(prisma);

    async function reviewInbox() {

        const report = {
            status: "SKIPPED_NOT_CONFIGURED",
            messagesReviewed: 0,
            knownSenders: 0,
            unknownSenders: 0,
            possibleReplies: 0,
            tasksCreated: 0,
            duplicatesSkipped: 0,
            databaseWrites: 0,
            apiRequests: 0,
            emailsSent: 0
        };

        if (
            process.env.AGENT_MAILBOX_REVIEW_ENABLED !== "true" ||
            process.env.BUSINESS_MAIL_ENABLED !== "true" ||
            !process.env.BUSINESS_MAIL_PASSWORD
        ) {
            return report;
        }

        let inbox: Awaited<ReturnType<typeof listBusinessInbox>>;

        try {
            inbox = await listBusinessInbox();
        } catch {
            report.status = "MAILBOX_UNAVAILABLE";

            console.warn(
                "SALES MAILBOX REVIEW: Mailbox temporarily unavailable."
            );

            return report;
        }

        report.status = "COMPLETED";

        const reviewedLeads = new Set<string>();

        for (const message of inbox.messages) {

            report.messagesReviewed++;

            const result = await recognition.recognize(
                message.from
            );

            if (!result.lead) {
                report.unknownSenders++;
                continue;
            }

            report.knownSenders++;

            if (
                result.nextAction !==
                "REVIEW_POSSIBLE_COMMERCIAL_REPLY"
            ) {
                continue;
            }

            report.possibleReplies++;

            const leadId = result.lead.id;

            const receivedAt = message.receivedAt
                ? new Date(message.receivedAt).getTime()
                : NaN;

            if (!Number.isFinite(receivedAt)) {
                continue;
            }

            const messageKey = createHash("sha256")
                .update(JSON.stringify([
                    inbox.mailbox,
                    inbox.folder,
                    inbox.uidValidity,
                    message.uid
                ]))
                .digest("hex");

            if (reviewedLeads.has(leadId)) {
                report.duplicatesSkipped++;
                continue;
            }

            // Mark reviewed only after successful task creation.

            const created = await prisma.$transaction(async tx => {

                const lead = await tx.agentLead.findUnique({
                    where: { id: leadId }
                });

                if (
                    !lead ||
                    !["CONTACTED", "FOLLOW_UP_DUE"]
                        .includes(lead.status)
                ) {
                    return false;
                }

                const evidence = lead.evidence;

                if (
                    !evidence ||
                    typeof evidence !== "object" ||
                    Array.isArray(evidence)
                ) {
                    return false;
                }

                const history = evidence.commercialHistory;

                if (!Array.isArray(history)) {
                    return false;
                }

                let latestContact = 0;

                for (const event of history) {
                    if (
                        !event ||
                        typeof event !== "object" ||
                        Array.isArray(event)
                    ) {
                        continue;
                    }

                    if (
                        event.action !== "CONTACTED" &&
                        event.action !== "FOLLOW_UP_SENT"
                    ) {
                        continue;
                    }

                    if (typeof event.occurredAt !== "string") {
                        continue;
                    }

                    const timestamp = Date.parse(event.occurredAt);

                    if (Number.isFinite(timestamp)) {
                        latestContact = Math.max(
                            latestContact,
                            timestamp
                        );
                    }
                }

                if (
                    latestContact === 0 ||
                    receivedAt <= latestContact
                ) {
                    return false;
                }

                const previousMessage =
                    await tx.agentTask.findUnique({
                        where: {
                            mailboxMessageKey: messageKey
                        },
                        select: { id: true }
                    });

                if (previousMessage) {
                    return false;
                }

                const existing = await tx.agentTask.findFirst({
                    where: {
                        leadId,
                        agent: "SALES_MANAGER",
                        taskType: "REVIEW_POSSIBLE_COMMERCIAL_REPLY",
                        status: {
                            in: [
                                "PENDING",
                                "RUNNING",
                                "WAITING_REVIEW"
                            ]
                        }
                    },
                    select: { id: true }
                });

                if (existing) {
                    return false;
                }

                await tx.agentTask.create({
                    data: {
                        leadId,
                        agent: "SALES_MANAGER",
                        taskType: "REVIEW_POSSIBLE_COMMERCIAL_REPLY",
                        title: "Review possible commercial reply",
                        mailboxMessageKey: messageKey,
                        priority: lead.priority,
                        status: "WAITING_REVIEW"
                    }
                });

                return true;

            }, {
                isolationLevel: "Serializable",
                timeout: 30000
            });

            if (created) {
                reviewedLeads.add(leadId);
                report.tasksCreated++;
                report.databaseWrites++;
            } else {
                report.duplicatesSkipped++;
            }
        }

        return report;
    }

    return { reviewInbox };
}