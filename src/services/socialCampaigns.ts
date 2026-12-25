import type { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { getMarketingMediaDefinition } from "./agents/marketingMediaCatalog";

type Channel = "FACEBOOK" | "INSTAGRAM";
type Draft = { id: string; planDate: string; audience: string; contentType: string; headline: string;
    caption: string; hashtags: string[]; callToAction: string; destinationUrl: string; assetKey: string | null;
    status: string; materialStatus: string; revision: number; approvedAt: Date | null; reviewedBy: string | null };
type Asset = { key: string; audience: string; contentType: string; mimeType: string; byteLength: number;
    rightsConfirmedAt: Date; revokedAt: Date | null };
const originNames = new Set(["https://tunereach.app", "https://www.tunereach.app"]);
const publicPaths = new Set(["/", "/pricing", "/sign-up", "/for-curators", "/curator/sign-up", "/articles"]);
const utmKeys = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id"]);
const draftSelect = { id:true, planDate:true, audience:true, contentType:true, headline:true, caption:true,
    hashtags:true, callToAction:true, destinationUrl:true, assetKey:true, status:true, materialStatus:true,
    revision:true, approvedAt:true, reviewedBy:true } as const;
const assetSelect = { key:true, audience:true, contentType:true, mimeType:true, byteLength:true,
    rightsConfirmedAt:true, revokedAt:true } as const;
const recordSelect = { id:true, draftId:true, sourceRevision:true, audience:true, contentType:true,
    headline:true, channel:true, campaignUrl:true, postUrl:true, publishedAt:true, recordedAt:true,
    reach:true, linkClicks:true, metricsRecordedAt:true, providerVerifiedAt:true } as const;
const typeWhere = { contentType: { in: ["IMAGE", "SHORT_VIDEO"] } };
function fail(code: string): never { throw new Error(code); }
function isChannel(value: unknown): value is Channel { return value === "FACEBOOK" || value === "INSTAGRAM"; }
function safeUrl(value: unknown): URL {
    if (typeof value !== "string" || value !== value.trim() || value.length > 2000) fail("INVALID_SOCIAL_URL");
    let url: URL;
    try { url = new URL(value); } catch { return fail("INVALID_SOCIAL_URL"); }
    if (url.protocol !== "https:" || url.username || url.password || url.port) fail("INVALID_SOCIAL_URL");
    return url;
}
function validPlanDate(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
}
export function campaignUrl(draft: Pick<Draft,"id"|"audience"|"planDate"|"revision"|"destinationUrl">, channel: Channel) {
    if (!isChannel(channel) || !["ARTIST","CURATOR"].includes(draft.audience) || !validPlanDate(draft.planDate) ||
        !Number.isSafeInteger(draft.revision) || draft.revision < 1) fail("INVALID_SOCIAL_CAMPAIGN");
    const url = safeUrl(draft.destinationUrl);
    const path = url.pathname.replace(/\/$/, "") || "/";
    if (!originNames.has(url.origin) || (!publicPaths.has(path) && !/^\/articles\/[a-z0-9-]{1,80}$/.test(path)) || url.hash) fail("INVALID_SOCIAL_DESTINATION");
    for (const key of url.searchParams.keys()) if (!utmKeys.has(key)) fail("INVALID_SOCIAL_DESTINATION");
    // Only attribution parameters are replaced; the approved public destination is preserved.
    url.search = "";
    const key = createHash("sha256").update(`${draft.id}:${draft.revision}`).digest("hex").slice(0,24);
    url.searchParams.set("utm_source", channel.toLowerCase());
    url.searchParams.set("utm_medium", "organic_social");
    url.searchParams.set("utm_campaign", `tunereach_${draft.audience.toLowerCase()}_${draft.planDate}`);
    url.searchParams.set("utm_content", key);
    return url.toString();
}
export function socialReadiness(draft: Draft, asset: Asset | null | undefined, founderId: string) {
    if (!["ARTIST","CURATOR"].includes(draft.audience) || !["IMAGE","SHORT_VIDEO"].includes(draft.contentType)) return {ready:false as const, reason:"UNSUPPORTED_DRAFT"};
    if (draft.status !== "APPROVED" || !draft.approvedAt || draft.reviewedBy !== founderId) return {ready:false as const, reason:"FOUNDER_APPROVAL_REQUIRED"};
    if (draft.materialStatus !== "READY" || !draft.assetKey || !asset || asset.key !== draft.assetKey || getMarketingMediaDefinition(asset.key)?.sourceOnly || asset.revokedAt ||
        !asset.rightsConfirmedAt || asset.audience !== draft.audience || asset.contentType !== draft.contentType ||
        asset.mimeType !== (draft.contentType === "IMAGE" ? "image/png" : "video/mp4") ||
        !Number.isInteger(asset.byteLength) || asset.byteLength <= 0 || asset.byteLength > 10 * 1024 * 1024) return {ready:false as const, reason:"CURRENT_MEDIA_REQUIRED"};
    if (!draft.headline.trim() || !draft.caption.trim() || !draft.callToAction.trim()) return {ready:false as const, reason:"CONTENT_REQUIRED"};
    try {
        return {ready:true as const, links:{FACEBOOK:campaignUrl(draft,"FACEBOOK"), INSTAGRAM:campaignUrl(draft,"INSTAGRAM")},
            asset:{key:asset.key,mimeType:asset.mimeType,byteLength:asset.byteLength}};
    } catch { return {ready:false as const, reason:"REVIEW_DESTINATION"}; }
}
export function canonicalPostUrl(value: unknown, channel: Channel) {
    const url = safeUrl(value);
    const path = url.pathname.replace(/\/$/, "");
    const segment = "[A-Za-z0-9._-]+";
    if (channel === "INSTAGRAM") {
        if (!["instagram.com","www.instagram.com"].includes(url.hostname) || !new RegExp(`^/(p|reel|tv)/${segment}$`).test(path)) fail("INVALID_SOCIAL_POST_LINK");
        return `https://www.instagram.com${path}/`;
    }
    if (channel !== "FACEBOOK" || !["facebook.com","www.facebook.com","m.facebook.com"].includes(url.hostname)) fail("INVALID_SOCIAL_POST_LINK");
    if (new RegExp(`^/(${segment}/posts/${segment}|reel/${segment}|watch/${segment}|${segment}/videos/${segment}|share/[prv]/${segment})$`).test(path)) return `https://www.facebook.com${path}`;
    if (["/permalink.php","/story.php","/photo.php","/photo","/watch"].includes(path)) {
        const keys = path === "/permalink.php" || path === "/story.php" ? ["story_fbid","id"] : path === "/watch" ? ["v"] : ["fbid"];
        const result = new URL(`https://www.facebook.com${path === "/photo.php" ? "/photo" : path === "/story.php" ? "/permalink.php" : path}`);
        for (const key of keys) {
            const item = url.searchParams.get(key);
            if (!item || !/^[A-Za-z0-9_-]{1,200}$/.test(item) || url.searchParams.getAll(key).length !== 1) fail("INVALID_SOCIAL_POST_LINK");
            result.searchParams.set(key,item);
        }
        return result.toString();
    }
    return fail("INVALID_SOCIAL_POST_LINK");
}
function objectInput(value: unknown): Record<string,unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_SOCIAL_INPUT");
    return value as Record<string,unknown>;
}
function page(value: unknown) {
    if (value === undefined) return 1;
    if (typeof value !== "string" || !/^[1-9]\d{0,3}$/.test(value)) fail("INVALID_SOCIAL_INPUT");
    return Number(value);
}
export function parseSocialQuery(input: Record<string,unknown>) {
    const audience = input.audience, status = input.status;
    if (audience !== undefined && audience !== "ARTIST" && audience !== "CURATOR") fail("INVALID_SOCIAL_INPUT");
    if (status !== undefined && status !== "DRAFT" && status !== "APPROVED" && status !== "REJECTED") fail("INVALID_SOCIAL_INPUT");
    return {page:page(input.page),recordPage:page(input.recordPage), audience, status};
}
export async function listSocialCampaigns(prisma: PrismaClient, founderId: string, query: ReturnType<typeof parseSocialQuery>) {
    const pageSize = 20;
    const where = { ...typeWhere, ...(query.audience ? {audience:query.audience} : {}), ...(query.status ? {status:query.status} : {}) };
    return prisma.$transaction(async tx => {
        const [drafts,total,counts,records,recordTotal] = await Promise.all([
            tx.marketingDraft.findMany({where,orderBy:[{planDate:"desc"},{id:"desc"}],skip:(query.page-1)*pageSize,take:pageSize,select:draftSelect}),
            tx.marketingDraft.count({where}),
            tx.marketingDraft.groupBy({by:["status"],where:typeWhere,_count:{_all:true}}),
            tx.marketingSocialPublication.findMany({orderBy:[{recordedAt:"desc"},{id:"desc"}],skip:(query.recordPage-1)*pageSize,take:pageSize,select:recordSelect}),
            tx.marketingSocialPublication.count()
        ]);
        const keys = Array.from(new Set(drafts.flatMap(d => d.assetKey ? [d.assetKey] : [])));
        const [assets, linked, intents] = await Promise.all([
            keys.length ? tx.marketingAsset.findMany({where:{key:{in:keys}},select:assetSelect}) : [],
            drafts.length ? tx.marketingSocialPublication.findMany({where:{draftId:{in:drafts.map(d=>d.id)}},select:recordSelect}) : [],
            drafts.length ? tx.marketingSocialPublishJob.findMany({where:{draftId:{in:drafts.map(d=>d.id)}},select:{draftId:true,channel:true,status:true}}) : []
        ]);
        const assetMap = new Map(assets.map(a=>[a.key,a]));
        return {ok:true,asOf:new Date().toISOString(),pageSize,page:query.page,recordPage:query.recordPage,total,recordTotal,
            counts:Object.fromEntries(counts.map(row=>[row.status,row._count._all])),
            drafts:drafts.map(d=>{
                const {reviewedBy: _reviewedBy, ...visible}=d;
                return {...visible,readiness:socialReadiness(d,d.assetKey ? assetMap.get(d.assetKey) : undefined,founderId),
                    records:linked.filter(r=>r.draftId===d.id),publishIntent:intents.some(job=>job.draftId===d.id)};
            }),records, automaticPublishing:false, providerMetricsConnected:false};
    },{isolationLevel:"RepeatableRead"});
}
export async function recordSocialPublication(prisma: PrismaClient, founderId: string, id: string, raw: unknown, now = new Date()) {
    const input=objectInput(raw);
    const channel=input.channel, revision=input.revision;
    if (!isChannel(channel) || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1 || input.confirmed !== true || input.usedCampaignLink !== true) fail("INVALID_SOCIAL_INPUT");
    const postUrl=canonicalPostUrl(input.postUrl,channel);
    if (typeof input.publishedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.publishedAt)) fail("INVALID_SOCIAL_INPUT");
    const publishedAt=new Date(input.publishedAt);
    if (!Number.isFinite(publishedAt.getTime()) || publishedAt.toISOString()!==input.publishedAt || publishedAt > now) fail("INVALID_SOCIAL_INPUT");
    return prisma.$transaction(async tx => {
        const draft=await tx.marketingDraft.findUnique({where:{id},select:draftSelect});
        if (!draft) return fail("SOCIAL_DRAFT_NOT_FOUND");
        if (draft.revision!==revision) fail("SOCIAL_REVISION_CONFLICT");
        if (await tx.marketingSocialPublishJob.count({where:{draftId:id}})) fail("SOCIAL_PUBLISH_INTENT_EXISTS");
        const asset=draft.assetKey ? await tx.marketingAsset.findUnique({where:{key:draft.assetKey},select:assetSelect}) : null;
        const readiness=socialReadiness(draft,asset,founderId);
        if (!readiness.ready || !draft.approvedAt || publishedAt < draft.approvedAt || !draft.assetKey) fail("SOCIAL_DRAFT_NOT_READY");
        const existing=await tx.marketingSocialPublication.findUnique({where:{draftId_channel:{draftId:id,channel}},select:{id:true}});
        if (existing) fail("SOCIAL_ALREADY_RECORDED");
        return tx.marketingSocialPublication.create({data:{draftId:id,sourceRevision:revision,audience:draft.audience,
            contentType:draft.contentType,headline:draft.headline,assetKey:draft.assetKey,channel,campaignUrl:readiness.links[channel],
            postUrl,publishedAt,recordedBy:founderId},select:recordSelect});
    },{isolationLevel:"Serializable"});
}
export async function recordSocialMetrics(prisma: PrismaClient, founderId: string, id: string, raw: unknown, now=new Date()) {
    const input=objectInput(raw);
    function metric(value: unknown) {
        if (value === null) return null;
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 2147483647) fail("INVALID_SOCIAL_METRICS");
        return value;
    }
    if (input.confirmed !== true) fail("INVALID_SOCIAL_INPUT");
    const reach=metric(input.reach),linkClicks=metric(input.linkClicks);
    if (reach===null && linkClicks===null) fail("INVALID_SOCIAL_METRICS");
    // Values are explicitly a replacement snapshot, not an increment or an independently verified report.
    return prisma.$transaction(async tx => {
        const record=await tx.marketingSocialPublication.findUnique({where:{id},select:{id:true,metricsRecordedAt:true}});
        if (!record) fail("SOCIAL_RECORD_NOT_FOUND");
        const prior=input.priorMetricsRecordedAt;
        if (prior !== (record.metricsRecordedAt?.toISOString() ?? null)) fail("SOCIAL_METRICS_CONFLICT");
        return tx.marketingSocialPublication.update({where:{id},data:{reach,linkClicks,metricsRecordedAt:now,metricsRecordedBy:founderId},select:recordSelect});
    },{isolationLevel:"Serializable"});
}
