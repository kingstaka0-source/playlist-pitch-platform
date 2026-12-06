import type { PrismaClient } from "@prisma/client";
import {
    createCommercialContactMemory,
    normalizeCommercialEmail
} from "./commercialContactMemory";

type Sender = {
    name?: string;
    address?: string;
};

export function createMailboxRecognition(prisma: PrismaClient) {
    const memory = createCommercialContactMemory(prisma);

    async function recognize(senders: Sender[]) {
        const safety = {
            identityVerified: false,
            consentVerified: false,
            outreachAllowed: false,
            requiresFounderReview: true
        };

        if (!Array.isArray(senders) || senders.length !== 1) {
            return {
                ...safety,
                status: "SENDER_REQUIRES_REVIEW",
                lead: null,
                nextAction: "MANUAL_RELATIONSHIP_REVIEW"
            };
        }

        let email: string;

        try {
            email = normalizeCommercialEmail(
                senders[0].address || ""
            );
        } catch {
            return {
                ...safety,
                status: "INVALID_SENDER",
                lead: null,
                nextAction: "MANUAL_RELATIONSHIP_REVIEW"
            };
        }

        if (email === "dimitri@tunereach.app") {
            return {
                ...safety,
                status: "OWN_MAILBOX",
                lead: null,
                nextAction: "NO_ACTION"
            };
        }

        try {
            return await memory.recognizeSender(email);
        } catch {
            return {
                ...safety,
                status: "RECOGNITION_UNAVAILABLE",
                lead: null,
                nextAction: "MANUAL_RELATIONSHIP_REVIEW"
            };
        }
    }

    return { recognize };
}