import type { PrismaClient } from "@prisma/client";
import { getDailyMarketingPlan } from "./marketingStrategy";
import { getMarketingArticle } from "./marketingArticles";
import { getSeoArticlePriorities } from "./marketingSeo";
import {
    isMarketingAssetReady,
    marketingAssetReadinessSelect
} from "./marketingAssetService";

export function createMarketingAgent(prisma: PrismaClient) {

    async function prepareDailyDraft(now: Date = new Date()) {

        const plan = getDailyMarketingPlan(now);
        let article = getMarketingArticle(plan);
        let seoSelection = "ROTATION";
        if (plan.contentType === "SEO_ARTICLE" && process.env.AGENT_SEO_ENABLED === "true") {
            const preferred = await getSeoArticlePriorities(prisma, now).catch(() => [] as string[]);
            const existing = await prisma.marketingDraft.findMany({
                where: { generationKey: { startsWith: "seo:" } },
                select: { generationKey: true }
            });
            const used = existing.map(draft => draft.generationKey.slice(4));
            article = getMarketingArticle(plan, { preferredKeys: preferred, usedKeys: used });
            if (article && preferred.includes(article.key) && !used.includes(article.key)) {
                seoSelection = "SEARCH_CONSOLE";
            }
        }

        const generationKey = article
            ? `seo:${article.key}`
            : `daily:${plan.date}`;

        return prisma.$transaction(async tx => {

            const asset = plan.assetKey
                ? await tx.marketingAsset.findUnique({
                    where: { key: plan.assetKey },
                    select: marketingAssetReadinessSelect
                })
                : null;

            const assetReady = isMarketingAssetReady(asset, plan);

            const result = await tx.marketingDraft.createMany({
                data: [{
                    generationKey,
                    planDate: plan.date,
                    audience: plan.audience,
                    contentType: plan.contentType,
                    topic: article?.topic ?? plan.topic,
                    headline: article?.headline ?? plan.headline,
                    caption: article?.caption ?? plan.caption,
                    hashtags: plan.hashtags,
                    callToAction: plan.callToAction,
                    destinationUrl: plan.destinationUrl,
                    assetKey: plan.assetKey,
                    articleBody: article?.articleBody ?? null,
                    materialStatus: article
                        ? "READY"
                        : plan.contentType === "SEO_ARTICLE"
                            ? "NEEDS_ARTICLE"
                            : assetReady
                                ? "READY"
                                : "NEEDS_ASSET",
                    status: "DRAFT"
                }],
                skipDuplicates: true
            });

            const draft = await tx.marketingDraft.findUniqueOrThrow({
                where: { generationKey }
            });

            const report = {
                agent: "MARKETING_AGENT",
                mode: "DRAFT_ONLY",
                status: result.count === 1
                    ? "CREATED"
                    : "ALREADY_EXISTS",
                draftId: draft.id,
                date: plan.date,
                draftPlanDate: draft.planDate,
                articleKey: article?.key ?? null,
                seoSelection,
                audience: draft.audience,
                contentType: draft.contentType,
                materialStatus: draft.materialStatus,
                approvalRequired: true,
                publishingAllowed: false,
                postsPublished: 0,
                apiRequests: 0,
                emailsSent: 0,
                estimatedCostUsd: 0
            };

            if (result.count === 1) {

                await tx.agentRun.create({
                    data: {
                        agent: "MARKETING_AGENT",
                        mode: "DRAFT_ONLY",
                        status: "COMPLETED",
                        databaseWrites: 2,
                        apiRequests: 0,
                        emailsSent: 0,
                        estimatedCostUsd: 0,
                        completedAt: new Date(),
                        report
                    }
                });
            }

            return report;

        });
    }

    return {
        prepareDailyDraft
    };
}
