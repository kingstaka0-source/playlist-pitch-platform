import { getSubmissionCostStatus, type SubmissionCostEvidence } from "../../lib/curatorSubmissionPolicy";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createAgentMemory } from "./agentMemory";

type CuratorCandidate = {
    name: string;
    identityKey: string;
    sourceType: "MANUAL" | "FIRST_PARTY" | "TEST_FIXTURE";
    sourceUrl?: string;
    relationshipEvidence?: Prisma.InputJsonObject;
    activePlaylistCurator?: boolean;
    acceptsSubmissions?: boolean;
    relevantGenres?: boolean;
    professionalPresence?: boolean;
    submissionCostEvidence?: SubmissionCostEvidence;
};

export function assessCuratorCandidate(
    candidate: CuratorCandidate
) {
    let score = 0;
    const reasons: string[] = [];

    if (candidate.activePlaylistCurator === true) {
        score += 30;
        reasons.push("Active playlist curator");
    }

    if (candidate.acceptsSubmissions === true) {
        score += 30;
        reasons.push("Accepts music submissions");
    }

    if (candidate.relevantGenres === true) {
        score += 30;
        reasons.push("Relevant music genres");
    }

    if (candidate.professionalPresence === true) {
        score += 10;
        reasons.push("Professional presence");
    }

    const basePriority =
        score >= 70 ? "HIGH" :
        score >= 40 ? "MEDIUM" : "LOW";

    const submissionCostStatus = getSubmissionCostStatus(candidate.submissionCostEvidence);
    const priority =
        submissionCostStatus === "PAID_PLACEMENT" ? "LOW" :
        submissionCostStatus === "PAID_REVIEW" ? "LOW" :
        submissionCostStatus === "FREE_SUBMISSION" && score >= 40 ? "HIGH" :
        basePriority;

    return {
        name: candidate.name,
        score,
        submissionCostStatus,
        priority,
        reasons,
        status: "PENDING_REVIEW",
        outreachAllowed: false
    };
}

export function createCuratorRecruiter(
    prisma: PrismaClient
) {
    const memory = createAgentMemory(prisma);

    async function registerCandidate(
        candidate: CuratorCandidate
    ) {
        const assessment = assessCuratorCandidate(candidate);

        const lead = await memory.registerLead({
            leadType: "CURATOR",
            name: candidate.name,
            identityKey: candidate.identityKey,
            sourceType: candidate.sourceType,
            sourceUrl: candidate.sourceUrl,
            priority: assessment.priority as "HIGH" | "MEDIUM" | "LOW",
            evidence: {
                ...(candidate.relationshipEvidence
                    ? { relationship: candidate.relationshipEvidence }
                    : {}),
                ...(candidate.submissionCostEvidence ? {
                    submissionCostEvidence: {
                        status: assessment.submissionCostStatus,
                        sourceUrl: candidate.submissionCostEvidence.sourceUrl ?? null,
                        evidenceText: candidate.submissionCostEvidence.evidenceText ?? null,
                        verifiedAt: candidate.submissionCostEvidence.verifiedAt ?? null
                    }
                } : {}),
                curatorQualification: {
                    score: assessment.score,
                    submissionCostStatus: assessment.submissionCostStatus,
                    priority: assessment.priority,
                    reasons: assessment.reasons,
                    criteria: {
                        activePlaylistCurator:
                            candidate.activePlaylistCurator === true,
                        acceptsSubmissions:
                            candidate.acceptsSubmissions === true,
                        relevantGenres:
                            candidate.relevantGenres === true,
                        professionalPresence:
                            candidate.professionalPresence === true
                    },
                    assessedAt: new Date().toISOString(),
                    assessmentVersion: 2,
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
                    ? lead.evidence.curatorQualification ?? null
                    : null,
            nextAction: "VERIFY_IDENTITY",
            outreachAllowed: false
        };
    }

    return {
        assessCuratorCandidate,
        registerCandidate
    };
}