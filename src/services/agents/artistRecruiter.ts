import type { Prisma, PrismaClient } from "@prisma/client";
import { createAgentMemory } from "./agentMemory";

type ArtistCandidate = {
    name: string;
    identityKey: string;
    sourceType: "MANUAL" | "FIRST_PARTY" | "TEST_FIXTURE";
    sourceUrl?: string;
    relationshipEvidence?: Prisma.InputJsonObject;
    independent?: boolean;
    activeRelease?: boolean;
    seekingPromotion?: boolean;
    professionalPresence?: boolean;
};

export function assessArtistCandidate(
    candidate: ArtistCandidate
) {
    let score = 0;
    const reasons: string[] = [];

    if (candidate.independent === true) {
        score += 30;
        reasons.push("Independent artist");
    }

    if (candidate.activeRelease === true) {
        score += 30;
        reasons.push("Active music release");
    }

    if (candidate.seekingPromotion === true) {
        score += 30;
        reasons.push("Seeking music promotion");
    }

    if (candidate.professionalPresence === true) {
        score += 10;
        reasons.push("Professional presence");
    }

    const priority =
        score >= 70 ? "HIGH" :
        score >= 40 ? "MEDIUM" : "LOW";

    return {
        name: candidate.name,
        score,
        priority,
        reasons,
        status: "PENDING_REVIEW",
        outreachAllowed: false
    };
}

export function createArtistRecruiter(
    prisma: PrismaClient
) {
    const memory = createAgentMemory(prisma);

    async function registerCandidate(
        candidate: ArtistCandidate
    ) {
        const assessment = assessArtistCandidate(candidate);

        const lead = await memory.registerLead({
            leadType: "ARTIST",
            name: candidate.name,
            identityKey: candidate.identityKey,
            sourceType: candidate.sourceType,
            sourceUrl: candidate.sourceUrl,
            priority: assessment.priority as "HIGH" | "MEDIUM" | "LOW",
            evidence: {
                ...(candidate.relationshipEvidence
                    ? { relationship: candidate.relationshipEvidence }
                    : {}),
                artistQualification: {
                    score: assessment.score,
                    priority: assessment.priority,
                    reasons: assessment.reasons,
                    criteria: {
                        independent: candidate.independent === true,
                        activeRelease: candidate.activeRelease === true,
                        seekingPromotion: candidate.seekingPromotion === true,
                        professionalPresence: candidate.professionalPresence === true
                    },
                    assessedAt: new Date().toISOString(),
                    assessmentVersion: 1,
                    source: "MANUAL_ASSESSMENT"
                }
            }
        });

        return {
            lead,
            assessment:
                lead.evidence &&
                typeof lead.evidence === "object" &&
                !Array.isArray(lead.evidence)
                    ? lead.evidence.artistQualification ?? null
                    : null,
            nextAction: "REVIEW_ARTIST_CANDIDATE",
            outreachAllowed: false
        };
    }

    return {
        assessArtistCandidate,
        registerCandidate
    };
}
