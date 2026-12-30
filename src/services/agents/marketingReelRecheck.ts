import type { Prisma, PrismaClient } from "@prisma/client";
import { campaignUrl, canonicalPostUrl } from "../socialCampaigns";
import { readMetaDiagnostic } from "./marketingMetaDiagnostics";
import { matchesApprovedSocialPublishCopy } from "./marketingPublishing";

type ReelReceipt = { externalId: string; postUrl: string; publishedAt: Date };
type ReelReader = (videoId: string, expectedCaption: string, expectedBytes: number) => Promise<ReelReceipt>;
type Database = Pick<Prisma.TransactionClient,"marketingDraft"|"marketingSocialPublishJob"|"marketingAsset"|"marketingSocialPublication">;
function fail(code: string): never { throw new Error(code); }
export function facebookReelId(value: unknown): string {
    if (typeof value !== "string" || value.length > 2000) return fail("INVALID_REEL_RECHECK_INPUT");
    let url: URL;
    try { url = new URL(value.trim()); } catch { return fail("INVALID_REEL_RECHECK_INPUT"); }
    const match = /^\/reel\/(\d{1,40})\/?$/.exec(url.pathname);
    if (url.protocol !== "https:" || !["www.facebook.com","facebook.com","m.facebook.com"].includes(url.hostname) ||
        url.username || url.password || url.port || !match) return fail("INVALID_REEL_RECHECK_INPUT");
    return match[1];
}

// Historical reconciliation only. Never call a publisher, change approval, or requeue a job.
export function createMarketingReelRecheck(prisma: PrismaClient, pageId: string, verify: ReelReader, assertDatabase: () => void) {
    async function candidate(db: Database, draftId: string, jobId: string, founderId: string, revision: number, videoId: string) {
        const job = await db.marketingSocialPublishJob.findUnique({where:{id:jobId}});
        if (!job || job.draftId !== draftId || job.channel !== "FACEBOOK" || job.status !== "NEEDS_REVIEW" ||
            job.errorCode !== "PROVIDER_OUTCOME_UNKNOWN" || job.sourceRevision !== revision || job.approvedBy !== founderId ||
            job.accountId !== pageId || !job.processingAt || (job.externalId && job.externalId !== videoId) ||
            job.postUrl || job.publishedAt) return fail("REEL_RECHECK_NOT_ELIGIBLE");
        const capturedId=readMetaDiagnostic(job.providerDiagnostics)?.uploadId;
        if(capturedId&&capturedId!==videoId)return fail("REEL_RECHECK_MISMATCH");
        const draft = await db.marketingDraft.findUnique({where:{id:draftId}});
        if (!draft || draft.status !== "APPROVED" || draft.contentType !== "SHORT_VIDEO" || draft.revision !== revision ||
            !draft.approvedAt || draft.reviewedBy !== founderId || draft.assetKey !== job.assetKey ||
            !matchesApprovedSocialPublishCopy(draft,"FACEBOOK",campaignUrl(draft,"FACEBOOK"),job)) return fail("REEL_RECHECK_NOT_ELIGIBLE");
        const asset = await db.marketingAsset.findUnique({where:{key:job.assetKey},select:{
            sha256:true,byteLength:true,audience:true,contentType:true,mimeType:true
        }});
        // Recording historic publication is not approval for additional use of the asset.
        if (!asset || asset.sha256 !== job.assetSha256 || asset.audience !== draft.audience || asset.contentType !== "SHORT_VIDEO" ||
            asset.mimeType !== "video/mp4" || !Number.isSafeInteger(asset.byteLength) || asset.byteLength <= 0 ||
            asset.byteLength > 10*1024*1024) return fail("REEL_RECHECK_NOT_ELIGIBLE");
        const postUrl = `https://www.facebook.com/reel/${videoId}`;
        if (await db.marketingSocialPublication.count({where:{OR:[
            {draftId,channel:"FACEBOOK"},{channel:"FACEBOOK",providerExternalId:videoId},{postUrl}
        ]}})) return fail("REEL_RECHECK_ALREADY_RECORDED");
        // Other pending jobs must not already claim this provider ID.
        if (await db.marketingSocialPublishJob.count({where:{channel:"FACEBOOK",externalId:videoId,id:{not:job.id}}}))
            return fail("REEL_RECHECK_ALREADY_RECORDED");
        return {job,draft,asset,earliest:Math.floor(Math.max(draft.approvedAt.getTime(),job.processingAt.getTime())/1000)*1000};
    }
    return async function recheck(draftId: string, jobId: string, founderId: string, raw: unknown) {
        const founder = process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
        if (!founder || founderId !== founder) return fail("REEL_RECHECK_NOT_ELIGIBLE");
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("INVALID_REEL_RECHECK_INPUT");
        const input = raw as Record<string,unknown>;
        const revision = input.revision;
        if (input.confirmed !== true || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1 ||
            !/^[A-Za-z0-9_-]{1,80}$/.test(draftId) || !/^[A-Za-z0-9_-]{1,80}$/.test(jobId)) return fail("INVALID_REEL_RECHECK_INPUT");
        const videoId = facebookReelId(input.postUrl);
        assertDatabase();
        const before = await candidate(prisma,draftId,jobId,founderId,revision,videoId);
        // All network I/O occurs outside the database transaction; the reader issues GETs only.
        const receipt = await verify(videoId,before.job.caption,before.asset.byteLength);
        if (receipt.externalId !== videoId || !(receipt.publishedAt instanceof Date) ||
            !Number.isFinite(receipt.publishedAt.getTime()) || receipt.publishedAt.getTime() < before.earliest ||
            receipt.publishedAt.getTime() > Date.now()+60_000 ||
            canonicalPostUrl(receipt.postUrl,"FACEBOOK") !== `https://www.facebook.com/reel/${videoId}`)
            return fail("REEL_RECHECK_MISMATCH");
        assertDatabase();
        return prisma.$transaction(async tx => {
            const current = await candidate(tx,draftId,jobId,founderId,revision,videoId);
            const {job,draft,asset} = current;
            if (job.caption !== before.job.caption || job.campaignUrl !== before.job.campaignUrl ||
                job.assetKey !== before.job.assetKey || job.assetSha256 !== before.job.assetSha256 ||
                asset.byteLength !== before.asset.byteLength || current.earliest !== before.earliest)
                return fail("REEL_RECHECK_NOT_ELIGIBLE");
            const postUrl = `https://www.facebook.com/reel/${videoId}`;
            const updated = await tx.marketingSocialPublishJob.updateMany({where:{
                id:job.id,status:"NEEDS_REVIEW",sourceRevision:revision,errorCode:"PROVIDER_OUTCOME_UNKNOWN"
            },data:{status:"PUBLISHED",externalId:videoId,postUrl,publishedAt:receipt.publishedAt,errorCode:null}});
            if (updated.count !== 1) return fail("REEL_RECHECK_NOT_ELIGIBLE");
            await tx.marketingSocialPublication.create({data:{
                draftId:draft.id,sourceRevision:revision,audience:draft.audience,contentType:draft.contentType,
                headline:draft.headline,assetKey:job.assetKey,channel:"FACEBOOK",campaignUrl:job.campaignUrl,
                postUrl,publishedAt:receipt.publishedAt,recordedBy:founderId,providerVerifiedAt:new Date(),providerExternalId:videoId
            }});
            return {status:"PUBLISHED",postUrl,publishedAt:receipt.publishedAt,postsPublished:0};
        },{isolationLevel:"Serializable"});
    };
}
