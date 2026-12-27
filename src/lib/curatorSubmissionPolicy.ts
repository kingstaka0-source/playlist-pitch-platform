export type SubmissionCostStatus =
  | "FREE_SUBMISSION"
  | "PAID_REVIEW"
  | "PAID_PLACEMENT"
  | "UNKNOWN";

export type SubmissionCostEvidence = {
  status: SubmissionCostStatus;
  sourceUrl?: string;
  evidenceText?: string;
  verifiedAt?: string;
};

export function getSubmissionCostStatus(
  evidence?: SubmissionCostEvidence | null
): SubmissionCostStatus {
  if (!evidence?.sourceUrl || !evidence.evidenceText?.trim()) return "UNKNOWN";
  if (!evidence.verifiedAt) return "UNKNOWN";
  const verifiedAt = Date.parse(evidence.verifiedAt);
  if (!Number.isFinite(verifiedAt) || verifiedAt > Date.now()) return "UNKNOWN";
  try {
    const url = new URL(evidence.sourceUrl);
    if (!["http:", "https:"].includes(url.protocol)) return "UNKNOWN";
  } catch {
    return "UNKNOWN";
  }
  switch (evidence.status) {
    case "FREE_SUBMISSION":
    case "PAID_REVIEW":
    case "PAID_PLACEMENT":
      return evidence.status;
    default:
      return "UNKNOWN";
  }
}
