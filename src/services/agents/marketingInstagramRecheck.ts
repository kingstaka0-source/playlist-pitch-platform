import type { Prisma, PrismaClient } from "@prisma/client";
import { campaignUrl, canonicalPostUrl } from "../socialCampaigns";
import { matchesApprovedSocialPublishCopy } from "./marketingPublishing";
import { numericId, readMetaDiagnostic } from "./marketingMetaDiagnostics";

type Receipt={externalId:string;postUrl:string;publishedAt:Date};
type Reader=(mediaId:string,caption:string,contentType:string)=>Promise<Receipt>;
type Database=Pick<Prisma.TransactionClient,"marketingDraft"|"marketingSocialPublishJob"|"marketingAsset"|"marketingSocialPublication">;
function fail(code:string):never {throw new Error(code);}

// A stored ID from the pinned account's own media_publish response is required.
// Legacy jobs and jobs that never received a media ID cannot be recorded by guessing.
export function createMarketingInstagramRecheck(prisma:PrismaClient,accountId:string,verify:Reader,assertDatabase:()=>void) {
    async function candidate(db:Database,draftId:string,jobId:string,founderId:string,revision:number) {
        const job=await db.marketingSocialPublishJob.findUnique({where:{id:jobId}});
        if(!job||job.draftId!==draftId||job.channel!=="INSTAGRAM"||job.status!=="NEEDS_REVIEW"||
            job.errorCode!=="PROVIDER_OUTCOME_UNKNOWN"||job.accountId!==accountId||job.approvedBy!==founderId||
            job.sourceRevision!==revision||!job.processingAt||job.postUrl||job.publishedAt||job.externalId) return fail("IG_RECHECK_NOT_ELIGIBLE");
        const diagnostic=readMetaDiagnostic(job.providerDiagnostics);
        const mediaId=diagnostic?.mediaId;
        if(!numericId(mediaId)||!numericId(diagnostic?.uploadId)||!["VERIFY_RECEIPT","RECEIPT_VERIFIED"].includes(diagnostic!.phase))return fail("IG_RECHECK_ID_REQUIRED");
        const draft=await db.marketingDraft.findUnique({where:{id:draftId}});
        if(!draft||draft.status!=="APPROVED"||draft.revision!==revision||draft.reviewedBy!==founderId||
            !draft.approvedAt||draft.assetKey!==job.assetKey||!["SHORT_VIDEO","IMAGE"].includes(draft.contentType)||
            !matchesApprovedSocialPublishCopy(draft,"INSTAGRAM",campaignUrl(draft,"INSTAGRAM"),job))return fail("IG_RECHECK_NOT_ELIGIBLE");
        // Historical receipt verification does not grant new media use.
        const asset=await db.marketingAsset.findUnique({where:{key:job.assetKey},select:{sha256:true,audience:true,contentType:true,mimeType:true}});
        if(!asset||asset.sha256!==job.assetSha256||asset.audience!==draft.audience||asset.contentType!==draft.contentType||
            asset.mimeType!==(draft.contentType==="IMAGE"?"image/png":"video/mp4"))return fail("IG_RECHECK_NOT_ELIGIBLE");
        if(await db.marketingSocialPublication.count({where:{OR:[{draftId,channel:"INSTAGRAM"},{channel:"INSTAGRAM",providerExternalId:mediaId}]}})||
            await db.marketingSocialPublishJob.count({where:{id:{not:job.id},channel:"INSTAGRAM",OR:[
                {externalId:mediaId},{providerDiagnostics:{path:["mediaId"],equals:mediaId}}
            ]}}))return fail("IG_RECHECK_ALREADY_RECORDED");
        return {job,draft,mediaId,earliest:Math.floor(Math.max(+draft.approvedAt,+job.processingAt)/1000)*1000};
    }
    return async function recheck(draftId:string,jobId:string,founderId:string,raw:unknown) {
        if(!process.env.BUSINESS_MAIL_FOUNDER_USER_ID||founderId!==process.env.BUSINESS_MAIL_FOUNDER_USER_ID)return fail("IG_RECHECK_NOT_ELIGIBLE");
        if(!raw||typeof raw!=="object"||Array.isArray(raw))return fail("IG_RECHECK_INVALID_INPUT");
        const input=raw as Record<string,unknown>,revision=input.revision;
        if(Object.keys(input).some(k=>!["revision","confirmed"].includes(k))||input.confirmed!==true||typeof revision!=="number"||
            !Number.isSafeInteger(revision)||revision<1||! /^[A-Za-z0-9_-]{1,80}$/.test(draftId)||! /^[A-Za-z0-9_-]{1,80}$/.test(jobId))return fail("IG_RECHECK_INVALID_INPUT");
        assertDatabase();
        const before=await candidate(prisma,draftId,jobId,founderId,revision);
        const receipt=await verify(before.mediaId,before.job.caption,before.draft.contentType);
        if(receipt.externalId!==before.mediaId||!(receipt.publishedAt instanceof Date)||!Number.isFinite(+receipt.publishedAt)||
            +receipt.publishedAt<before.earliest||+receipt.publishedAt>Date.now()+60_000)return fail("IG_RECHECK_MISMATCH");
        const postUrl=canonicalPostUrl(receipt.postUrl,"INSTAGRAM");
        if(!(before.draft.contentType==="IMAGE"?postUrl.startsWith("https://www.instagram.com/p/"):postUrl.startsWith("https://www.instagram.com/reel/")))return fail("IG_RECHECK_MISMATCH");
        assertDatabase();
        return prisma.$transaction(async tx=>{
            const current=await candidate(tx,draftId,jobId,founderId,revision);
            const {job,draft,mediaId}=current;
            if(mediaId!==before.mediaId||job.caption!==before.job.caption||job.campaignUrl!==before.job.campaignUrl||
                job.assetKey!==before.job.assetKey||job.assetSha256!==before.job.assetSha256||
                current.earliest!==before.earliest||draft.contentType!==before.draft.contentType)return fail("IG_RECHECK_NOT_ELIGIBLE");
            const done=await tx.marketingSocialPublishJob.updateMany({where:{id:job.id,status:"NEEDS_REVIEW",sourceRevision:revision,errorCode:"PROVIDER_OUTCOME_UNKNOWN"},
                data:{status:"PUBLISHED",externalId:mediaId,postUrl,publishedAt:receipt.publishedAt,errorCode:null}});
            if(done.count!==1)return fail("IG_RECHECK_NOT_ELIGIBLE");
            await tx.marketingSocialPublication.create({data:{draftId:draft.id,sourceRevision:revision,audience:draft.audience,
                contentType:draft.contentType,headline:draft.headline,assetKey:job.assetKey,channel:"INSTAGRAM",campaignUrl:job.campaignUrl,
                postUrl,publishedAt:receipt.publishedAt,recordedBy:founderId,providerVerifiedAt:new Date(),providerExternalId:mediaId}});
            return {status:"PUBLISHED",postUrl,publishedAt:receipt.publishedAt,postsPublished:0};
        },{isolationLevel:"Serializable"});
    };
}
