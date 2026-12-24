import type { PrismaClient } from "@prisma/client";
import { assertNoSocialPublishIntent } from "./marketingPublishing";
import {
    isMarketingAssetReady,
    marketingAssetReadinessSelect
} from "./marketingAssetService";

function requiredText(
    value: unknown,
    maxLength: number
): string {
    if (
        typeof value !== "string" ||
        !value.trim() ||
        value.trim().length > maxLength
    ) {
        throw new Error("INVALID_MARKETING_CONTENT");
    }

    return value.trim();
}

function validateRevision(value: unknown): number {
    if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 1
    ) {
        throw new Error("INVALID_MARKETING_REVISION");
    }

    return value;
}

export function createMarketingReview(prisma: PrismaClient) {

    async function editDraft(
        id: string,
        reviewerId: string,
        input: {
            revision?: unknown;
            headline?: unknown;
            caption?: unknown;
            hashtags?: unknown;
            articleBody?: unknown;
        }
    ) {
        const revision = validateRevision(input.revision);

        const headline = requiredText(input.headline, 200);
        const caption = requiredText(input.caption, 2200);

        if (
            !Array.isArray(input.hashtags) ||
            input.hashtags.length > 20 ||
            input.hashtags.some(
                tag => typeof tag !== "string" ||
                    !/^#[a-zA-Z0-9_]{1,60}$/.test(tag)
            )
        ) {
            throw new Error("INVALID_MARKETING_HASHTAGS");
        }

        return prisma.$transaction(async tx => {

            const draft = await tx.marketingDraft.findUnique({
                where: { id }
            });

            if (!draft) {
                throw new Error("MARKETING_DRAFT_NOT_FOUND");
            }

            if (draft.revision !== revision) {
                throw new Error("MARKETING_REVISION_CONFLICT");
            }

            await assertNoSocialPublishIntent(tx,id);
            if (draft.materialStatus==="MEDIA_ARCHIVED") throw new Error("MARKETING_MEDIA_ARCHIVED");

            if (!["DRAFT", "APPROVED", "REJECTED"].includes(draft.status)) {
                throw new Error("INVALID_MARKETING_STATE");
            }

            let articleBody = draft.articleBody;
            let materialStatus = draft.materialStatus;

            if (draft.contentType === "SEO_ARTICLE") {
                if (input.articleBody !== undefined) {
                    articleBody = requiredText(
                        input.articleBody,
                        20000
                    );
                }

                materialStatus = articleBody &&
                    articleBody.length >= 250
                    ? "READY"
                    : "NEEDS_ARTICLE";
            } else if (input.articleBody !== undefined) {
                throw new Error("INVALID_MARKETING_CONTENT");
            }

            const updated = await tx.marketingDraft.updateMany({
                where: { id, revision },
                data: {
                    headline,
                    caption,
                    hashtags: input.hashtags as string[],
                    articleBody,
                    materialStatus,
                    status: "DRAFT",
                    revision: { increment: 1 },
                    reviewedBy: reviewerId,
                    reviewNote: null,
                    approvedAt: null,
                    rejectedAt: null
                }
            });

            if (updated.count !== 1) {
                throw new Error("MARKETING_REVISION_CONFLICT");
            }

            if (draft.contentType === "SEO_ARTICLE") {
                await tx.marketingPublication.updateMany({
                    where: { draftId: id, unpublishedAt: null },
                    data: { unpublishedAt: new Date(), unpublishedBy: reviewerId }
                });
            }

            return tx.marketingDraft.findUniqueOrThrow({
                where: { id }
            });

        }, { isolationLevel: "Serializable" });
    }

    async function reviewDraft(
        id: string,
        reviewerId: string,
        input: {
            revision?: unknown;
            action?: unknown;
            confirmed?: unknown;
            note?: unknown;
        }
    ) {
        const revision = validateRevision(input.revision);

        if (
            input.confirmed !== true ||
            (input.action !== "APPROVE" && input.action !== "REJECT")
        ) {
            throw new Error("INVALID_MARKETING_DECISION");
        }

        const action = input.action;
        const note = input.note === undefined ||
            input.note === ""
            ? null
            : requiredText(input.note, 1000);

        return prisma.$transaction(async tx => {

            const draft = await tx.marketingDraft.findUnique({
                where: { id }
            });

            if (!draft) {
                throw new Error("MARKETING_DRAFT_NOT_FOUND");
            }

            if (draft.revision !== revision) {
                throw new Error("MARKETING_REVISION_CONFLICT");
            }

            await assertNoSocialPublishIntent(tx,id);
            if (draft.materialStatus==="MEDIA_ARCHIVED") throw new Error("MARKETING_MEDIA_ARCHIVED");

            if (!["DRAFT", "APPROVED", "REJECTED"].includes(draft.status)) {
                throw new Error("INVALID_MARKETING_STATE");
            }

            if (action === "APPROVE") {

                let materialReady = false;

                if (draft.contentType === "SEO_ARTICLE") {
                    materialReady =
                        (draft.articleBody?.trim().length ?? 0) >= 250;
                } else if (draft.assetKey) {
                    const asset = await tx.marketingAsset.findUnique({
                        where: { key: draft.assetKey },
                        select: marketingAssetReadinessSelect
                    });

                    materialReady =
                        isMarketingAssetReady(asset, draft);
                }

                if (
                    draft.status !== "DRAFT" ||
                    draft.materialStatus !== "READY" ||
                    !materialReady
                ) {
                    throw new Error("MARKETING_CONTENT_NOT_READY");
                }
            }

            const now = new Date();

            const updated = await tx.marketingDraft.updateMany({
                where: { id, revision },
                data: {
                    status: action === "APPROVE"
                        ? "APPROVED"
                        : "REJECTED",
                    reviewedBy: reviewerId,
                    reviewNote: note,
                    approvedAt: action === "APPROVE"
                        ? now
                        : null,
                    rejectedAt: action === "REJECT"
                        ? now
                        : null,
                    revision: { increment: 1 }
                }
            });

            if (updated.count !== 1) {
                throw new Error("MARKETING_REVISION_CONFLICT");
            }

            if (draft.contentType === "SEO_ARTICLE") {
                await tx.marketingPublication.updateMany({
                    where: { draftId: id, unpublishedAt: null },
                    data: { unpublishedAt: new Date(), unpublishedBy: reviewerId }
                });
            }

            return tx.marketingDraft.findUniqueOrThrow({
                where: { id }
            });

        }, { isolationLevel: "Serializable" });
    }

    return {
        editDraft,
        reviewDraft
    };
}
