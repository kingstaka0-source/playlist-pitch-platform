import type { PrismaClient } from "@prisma/client";
import { getDailyMarketingPlan } from "./marketingStrategy";
import { getMarketingArticle } from "./marketingArticles";
import { getSeoArticlePriorities } from "./marketingSeo";
import {
    isMarketingAssetReady,
    marketingAssetReadinessSelect
} from "./marketingAssetService";
import {
    GLOBAL_MARKETING_FRAMEWORK_KEY,
    selectMarketingFramework,
    applyMarketingFramework
} from "./marketingFramework";

import { chooseMarketingReel } from "./marketingVideoPlan";
import { prepareMarketingReel, persistMarketingReel, type Renderer, type VideoStatus } from "./marketingVideoService";

const safety = {
    approvalRequired: true,
    publishingAllowed: false,
    postsPublished: 0,
    apiRequests: 0,
    emailsSent: 0,
    estimatedCostUsd: 0
} as const;

export function createMarketingAgent(prisma: PrismaClient, renderer?: Renderer) {

    async function prepareDailyDraft(now: Date = new Date()) {

        const framework = await prisma.marketingCampaignFramework.findUnique({
            where: { publicationId: GLOBAL_MARKETING_FRAMEWORK_KEY },
            select: { annualMessage: true, quarterlySpotlight: true, weeklyFormat: true }
        });
        const strategy = selectMarketingFramework(framework, now);
        const planDate = (framework ? strategy.date : now).toISOString().slice(0, 10);

        if (strategy.reviewOnly) {
            // A rolling seven-day, consented cohort, not complete website traffic or revenue.
            // Report via the existing manager run; no draft, approval, post or external request.
            const start = new Date(now.getTime() - 7 * 86400000);
            const scope = { consentedAt: { gte: start, lte: now }, expiresAt: { gt: now } };
            // accountHash is nullable and unique: each non-null value represents one attributed account.
            // Count in the database, without selecting or grouping private account hashes.
            const [retainedOptInTokens, verifiedAccountsOnRetainedTokens, recordedPosts, currentDraftsAwaitingReview] =
                await prisma.$transaction([
                    prisma.marketingCampaignVisit.count({ where: scope }),
                    prisma.marketingCampaignVisit.count({ where: { ...scope, accountHash: { not: null } } }),
                    prisma.marketingSocialPublication.count({
                        where: { publishedAt: { gte: start, lte: now }, recordedAt: { lte: now } }
                    }),
                    prisma.marketingDraft.count({ where: { status: "DRAFT" } })
                ], { isolationLevel: "RepeatableRead" });
            return {
                agent: "MARKETING_AGENT", mode: "REVIEW_ONLY", status: "WEEKLY_REVIEW",
                draftId: null, date: planDate, draftPlanDate: null, articleKey: null,
                seoSelection: "NOT_APPLICABLE", audience: null, contentType: null, materialStatus: null,
                strategy: strategy.report,
                review: { windowStart: start.toISOString(), asOf: now.toISOString(), retainedOptInTokens,
                    verifiedAccountsOnRetainedTokens, recordedPosts, currentDraftsAwaitingReview,
                    visitorCoverage: "OPT_IN_TOKENS_ONLY", revenueVerified: false },
                ...safety
            };
        }

        const basePlan = applyMarketingFramework(getDailyMarketingPlan(framework ? strategy.date : now, strategy.preference), strategy);
        let baseArticle = getMarketingArticle(basePlan);
        let baseSeoSelection = "ROTATION";
        if (basePlan.contentType === "SEO_ARTICLE" && process.env.AGENT_SEO_ENABLED === "true") {
            const preferred = await getSeoArticlePriorities(prisma, now).catch(() => [] as string[]);
            const existing = await prisma.marketingDraft.findMany({
                where: { generationKey: { startsWith: "seo:" } },
                select: { generationKey: true }
            });
            const used = existing.map(draft => draft.generationKey.slice(4));
            baseArticle = getMarketingArticle(basePlan, { preferredKeys: preferred, usedKeys: used });
            if (baseArticle && preferred.includes(baseArticle.key) && !used.includes(baseArticle.key)) {
                baseSeoSelection = "SEARCH_CONSOLE";
            }
        }

        const reel = chooseMarketingReel(basePlan, strategy);
        let videoStatus: VideoStatus = !reel ? "NOT_SCHEDULED" : "DISABLED";
        let prepared: Awaited<ReturnType<typeof prepareMarketingReel>> | null = null;
        // Rendering can take seconds. Never hold a database transaction during FFmpeg.
        if (reel && process.env.AGENT_MARKETING_VIDEO_ENABLED === "true") {
            const existing = await prisma.marketingDraft.findFirst({ where: { planDate: basePlan.date }, select: { id: true } });
            if (!existing) {
                prepared = await prepareMarketingReel(prisma, reel, renderer);
                videoStatus = prepared.status;
            } else videoStatus = "EXISTING_DRAFT_UNCHANGED";
        }
        return prisma.$transaction(async tx => {
            let plan = basePlan;
            let article = baseArticle;
            let seoSelection = baseSeoSelection;

            // Changing the weekly plan must not create another draft on a day already covered.
            // Serialize overlapping runs; a conflicting transaction may safely retry next run.
            const existingToday = await tx.marketingDraft.findFirst({
                where: { planDate: plan.date },
                orderBy: [{ createdAt: "asc" }, { id: "asc" }]
            });
            if (existingToday) {
                return {
                    agent: "MARKETING_AGENT", mode: "DRAFT_ONLY", status: "ALREADY_EXISTS",
                    draftId: existingToday.id, date: plan.date, draftPlanDate: existingToday.planDate,
                    articleKey: existingToday.generationKey.startsWith("seo:") ? existingToday.generationKey.slice(4) : null,
                    seoSelection: "EXISTING_DRAFT", audience: existingToday.audience,
                    contentType: existingToday.contentType, materialStatus: existingToday.materialStatus,
                    strategy: { ...strategy.report, frameworkStatus: "EXISTING_DRAFT_UNCHANGED" },
                    video: { status: "EXISTING_DRAFT_UNCHANGED" },
                    ...safety
                };
            }

            // The final source, capacity and existing draft checks are atomic with the new asset + draft.
            if (prepared?.status === "RENDERED") {
                videoStatus = await persistMarketingReel(tx, prepared);
                if (videoStatus === "READY") {
                    plan = prepared.reel.plan;
                    article = null;
                    seoSelection = "VIDEO_EDITION";
                }
            }
            const generationKey = article ? `seo:${article.key}` : `daily:${plan.date}`;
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

            if (videoStatus === "READY" && result.count !== 1) throw new Error("VIDEO_DRAFT_CONFLICT");
            const draft = await tx.marketingDraft.findUniqueOrThrow({ where: { generationKey } });
            const report = {
                agent: "MARKETING_AGENT",
                mode: "DRAFT_ONLY",
                status: result.count === 1 ? "CREATED" : "ALREADY_EXISTS",
                draftId: draft.id,
                date: plan.date,
                draftPlanDate: draft.planDate,
                articleKey: article?.key ?? null,
                seoSelection,
                audience: draft.audience,
                contentType: draft.contentType,
                materialStatus: draft.materialStatus,
                strategy: result.count === 1 ? strategy.report : { ...strategy.report, frameworkStatus: "EXISTING_DRAFT_UNCHANGED" },
                video: { status: videoStatus, sourceKey: videoStatus === "READY" ? reel?.sourceKey : null, bytes: videoStatus === "READY" && prepared?.status === "RENDERED" ? prepared.bytes.length : 0 },
                ...safety
            };

            if (result.count === 1) {
                await tx.agentRun.create({
                    data: {
                        agent: "MARKETING_AGENT",
                        mode: "DRAFT_ONLY",
                        status: "COMPLETED",
                        databaseWrites: videoStatus === "READY" ? 3 : 2,
                        apiRequests: 0,
                        emailsSent: 0,
                        estimatedCostUsd: 0,
                        completedAt: new Date(),
                        report
                    }
                });
            }

            return report;
        }, { isolationLevel: "Serializable" });
    }

    return { prepareDailyDraft };
}
