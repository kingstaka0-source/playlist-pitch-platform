import { Prisma, PrismaClient } from "@prisma/client";

type VerificationStep =
    | "IDENTITY"
    | "CONTACT"
    | "PERMISSION"
    | "FOUNDER_APPROVAL" | "REVOKE" | "REJECT";

const taskTypes: Record<VerificationStep, string> = {
    IDENTITY: "VERIFY_IDENTITY",
    CONTACT: "VERIFY_CONTACT",
    PERMISSION: "REVIEW_PERMISSION",
    FOUNDER_APPROVAL: "PREPARE_MANUAL_APPROVAL",
    REVOKE: "REVOKE",
    REJECT: "REJECT"
};

export function createLeadVerification(
    prisma: PrismaClient
) {
    async function recordVerification(input: {
        leadId: string;
        step: VerificationStep;
        note: string;
        reviewerId: string;
        confirmed: boolean;
    }) {
        const note = input.note.trim();

        if (
            !Object.prototype.hasOwnProperty.call(
                taskTypes, input.step
            ) ||
            !note ||
            note.length > 2000 ||
            !input.reviewerId ||
            input.confirmed !== true
        ) {
            throw new Error("INVALID_VERIFICATION_INPUT");
        }

        return prisma.$transaction(async tx => {
            const lead = await tx.agentLead.findUnique({
                where: { id: input.leadId }
            });

            if (!lead) {
                throw new Error("AGENT_LEAD_NOT_FOUND");
            }

            if (lead.sourceType === "BRAVE_STORAGE_RIGHTS") {
                throw new Error("BRAVE_RESEARCH_ONLY");
            }

            const existingRelationship = ["CONTACTED", "FOLLOW_UP_DUE", "REPLIED"].includes(lead.status);
            if (
                (!["PENDING_REVIEW", "VERIFIED", "READY_FOR_OUTREACH"].includes(lead.status) && !existingRelationship) ||
                lead.outreachAllowed
            ) {
                throw new Error(
                    "VERIFICATION_STATUS_NOT_ALLOWED"
                );
            }

            const existing = lead.evidence ?? {};

            if (
                typeof existing !== "object" ||
                Array.isArray(existing)
            ) {
                throw new Error("INVALID_EXISTING_EVIDENCE");
            }

            const previousHistory =
                existing.verificationHistory;

            if (
                previousHistory !== undefined &&
                !Array.isArray(previousHistory)
            ) {
                throw new Error(
                    "INVALID_VERIFICATION_HISTORY"
                );
            }

            let identityVerified = lead.identityVerified;
            let contactVerified = lead.contactVerified;
            let consentVerified = lead.consentVerified;
            let status = lead.status;

            const isReset =
                input.step === "REVOKE" ||
                input.step === "REJECT";

            if (
                lead.status === "READY_FOR_OUTREACH" &&
                !isReset
            ) {
                throw new Error(
                    "VERIFICATION_STATUS_NOT_ALLOWED"
                );
            }

            if (
                input.step === "REVOKE" &&
                !identityVerified &&
                !contactVerified &&
                !consentVerified
            ) {
                throw new Error(
                    "VERIFICATION_STATUS_NOT_ALLOWED"
                );
            }

            switch (input.step) {
                case "REVOKE":
                case "REJECT":
                    identityVerified = false;
                    contactVerified = false;
                    consentVerified = false;

                    status = input.step === "REJECT"
                        ? "DO_NOT_CONTACT"
                        : existingRelationship ? lead.status : "PENDING_REVIEW";
                    break;

                case "IDENTITY":
                    if (identityVerified) {
                        throw new Error(
                            "VERIFICATION_ALREADY_RECORDED"
                        );
                    }

                    identityVerified = true;
                    break;

                case "CONTACT":
                    if (!identityVerified) {
                        throw new Error(
                            "VERIFICATION_PREREQUISITE_REQUIRED"
                        );
                    }

                    if (contactVerified) {
                        throw new Error(
                            "VERIFICATION_ALREADY_RECORDED"
                        );
                    }

                    contactVerified = true;
                    break;

                case "PERMISSION":
                    if (
                        !identityVerified ||
                        !contactVerified
                    ) {
                        throw new Error(
                            "VERIFICATION_PREREQUISITE_REQUIRED"
                        );
                    }

                    if (consentVerified) {
                        throw new Error(
                            "VERIFICATION_ALREADY_RECORDED"
                        );
                    }

                    consentVerified = true;
                    if (!existingRelationship) status = "VERIFIED";
                    break;

                case "FOUNDER_APPROVAL":
                    if (
                        !identityVerified ||
                        !contactVerified ||
                        !consentVerified ||
                        status !== "VERIFIED"
                    ) {
                        throw new Error(
                            "VERIFICATION_PREREQUISITE_REQUIRED"
                        );
                    }

                    status = "READY_FOR_OUTREACH";
                    break;
            }

            const now = new Date();

            const evidence: Prisma.InputJsonObject = {
                ...existing,
                verificationHistory: [
                    ...(previousHistory ?? []),
                    {
                        step: input.step,
                        note,
                        reviewerId: input.reviewerId,
                        reviewedAt: now.toISOString(),
                        source: "MANUAL_VERIFICATION"
                    }
                ]
            };

            const updated = await tx.agentLead.update({
                where: { id: lead.id },
                data: {
                    identityVerified,
                    contactVerified,
                    consentVerified,
                    status,
                    evidence,
                    lastReviewedAt: now,
                    outreachAllowed: false
                }
            });

            const finishedTaskTypes: string[] = [
                "REVIEW_LEAD"
            ];

            if (identityVerified) {
                finishedTaskTypes.push(
                    "VERIFY_IDENTITY",
                    "REVIEW_ARTIST_CANDIDATE"
                );
            }

            if (contactVerified) {
                finishedTaskTypes.push("VERIFY_CONTACT");
            }

            if (consentVerified) {
                finishedTaskTypes.push("REVIEW_PERMISSION");
            }

            if (status === "READY_FOR_OUTREACH") {
                finishedTaskTypes.push(
                    "PREPARE_MANUAL_APPROVAL"
                );
            }

            const completedTasks =
                await tx.agentTask.updateMany({
                    where: {
                        leadId: lead.id,
                        ...(input.step === "REJECT"
                            ? {}
                            : {
                                taskType: {
                                    in: isReset
                                        ? [
                                            "VERIFY_IDENTITY",
                                            "VERIFY_CONTACT",
                                            "REVIEW_PERMISSION",
                                            "PREPARE_MANUAL_APPROVAL",
                                            "REVIEW_ARTIST_CANDIDATE",
                                            "REVIEW_LEAD"
                                        ]
                                        : finishedTaskTypes
                                }
                            }),
                        status: {
                            in: [
                                "PENDING",
                                "RUNNING",
                                "WAITING_REVIEW"
                            ]
                        }
                    },
                    data: {
                        status: isReset
                            ? "CANCELLED"
                            : "COMPLETED",
                        completedAt: now,
                        lastError: isReset
                            ? input.step === "REJECT"
                                ? "LEAD_REJECTED"
                                : "VERIFICATION_REVOKED"
                            : null
                    }
                });

            return {
                lead: updated,
                completedTasks: completedTasks.count,
                outreachAllowed: false,
                emailsSent: 0
            };

        }, {
            isolationLevel:
                Prisma.TransactionIsolationLevel.Serializable,
            timeout: 30000
        });
    }

    return {
        recordVerification
    };
}