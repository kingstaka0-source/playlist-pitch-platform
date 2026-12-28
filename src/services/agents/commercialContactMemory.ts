import type { PrismaClient } from "@prisma/client";

export function normalizeCommercialEmail(value: string): string {
    if (typeof value !== "string") {
        throw new Error("INVALID_COMMERCIAL_EMAIL");
    }

    const email = value.trim().toLowerCase();

    if (
        email.length > 254 ||
        !/^[^\s@<>(),;:"\\]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) ||
        email.includes("..")
    ) {
        throw new Error("INVALID_COMMERCIAL_EMAIL");
    }

    return email;
}

export function createCommercialContactMemory(prisma: PrismaClient) {

    async function confirmContact(input: {
        leadId: string;
        email: string;
        displayName?: string;
        confirmed: boolean;
    }) {
        if (input.confirmed !== true) {
            throw new Error("CONTACT_CONFIRMATION_REQUIRED");
        }

        const email = normalizeCommercialEmail(input.email);
        const displayName = input.displayName?.trim() || null;

        if (displayName && displayName.length > 200) {
            throw new Error("INVALID_CONTACT_NAME");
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

            if (lead.status === "DO_NOT_CONTACT") {
                throw new Error("CONTACT_BLOCKED");
            }

            return tx.agentLeadContact.upsert({
                where: {
                    leadId_email: {
                        leadId: lead.id,
                        email
                    }
                },
                create: {
                    leadId: lead.id,
                    email,
                    displayName,
                    sourceType: "MANUAL_CONFIRMATION",
                    confirmedAt: new Date(),
                    active: true
                },
                update: {
                    displayName,
                    confirmedAt: new Date(),
                    active: true
                }
            });
        }, {
            isolationLevel: "Serializable"
        });
    }

    async function deactivateContact(
        leadId: string,
        contactId: string
    ) {
        return prisma.agentLeadContact.updateMany({
            where: {
                id: contactId,
                leadId,
                active: true
            },
            data: {
                active: false
            }
        });
    }

    async function recognizeSender(value: string) {
        const email = normalizeCommercialEmail(value);

        const contacts = await prisma.agentLeadContact.findMany({
            where: {
                email,
                active: true,
                confirmedAt: { not: null }
            },
            select: {
                id: true,
                leadId: true,
                lead: {
                    select: {
                        id: true,
                        name: true,
                        leadType: true,
                        priority: true,
                        status: true
                    }
                }
            },
            orderBy: { id: "asc" },
            take: 2
        });

        const safety = {
            identityVerified: false,
            consentVerified: false,
            outreachAllowed: false,
            requiresFounderReview: true
        };

        if (contacts.length === 0) {
            return {
                ...safety,
                status: "UNKNOWN_SENDER",
                lead: null,
                nextAction: "MANUAL_RELATIONSHIP_REVIEW"
            };
        }

        if (contacts.length > 1) {
            return {
                ...safety,
                status: "AMBIGUOUS_SENDER",
                lead: null,
                nextAction: "MANUAL_RELATIONSHIP_REVIEW"
            };
        }

        const lead = contacts[0].lead;

        if ([
            "DO_NOT_CONTACT",
            "NOT_INTERESTED",
            "CONVERTED"
        ].includes(lead.status)) {
            return {
                ...safety,
                status: "KNOWN_SENDER_NO_ACTION",
                lead,
                nextAction: "NO_ACTION"
            };
        }

        return {
            ...safety,
            status: "KNOWN_SENDER",
            lead,
            nextAction: [
                "CONTACTED",
                "FOLLOW_UP_DUE",
                "REPLIED"
            ].includes(lead.status)
                ? "REVIEW_POSSIBLE_COMMERCIAL_REPLY"
                : "REVIEW_INCOMING_MESSAGE"
        };
    }

    return {
        confirmContact,
        deactivateContact,
        recognizeSender
    };
}