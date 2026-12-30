import type { Prisma, PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { readMetaDiagnostic, type MetaDiagnostic } from "./marketingMetaDiagnostics";
import { canonicalPostUrl, socialReadiness } from "../socialCampaigns";

export const SOCIAL_CHANNELS = ["FACEBOOK", "INSTAGRAM"] as const;
export type SocialChannel = typeof SOCIAL_CHANNELS[number];
type ApprovedPayload = {
    channel: SocialChannel; accountId: string; caption: string; contentType: string;
    content: Buffer; mimeType: string; jobId: string;
};
type Receipt = { externalId: string; postUrl: string; publishedAt: Date };
/**
 * A production adapter must return only a verified published receipt, not a container/upload ID.
 * No adapter is registered in this release. An HTTP timeout/unknown outcome must throw;
 * the worker will never automatically retry it. Credentials must remain in the adapter.
 */
export interface MarketingPublishProvider {
    targets: Record<SocialChannel, { accountId: string; label: string }>;
    publish(input: ApprovedPayload, checkpoint?: (diagnostic: MetaDiagnostic) => Promise<void>): Promise<Receipt>;
}
const publicJobSelect = {
    id: true, draftId: true, channel: true, status: true, postUrl: true,
    errorCode: true, providerDiagnostics: true, createdAt: true, processingAt: true, publishedAt: true
} as const;
const assetSelect = { key:true, audience:true, contentType:true, mimeType:true, byteLength:true,
    rightsConfirmedAt:true, revokedAt:true, storageReleasedAt:true, sha256:true } as const;

function fail(code: string): never { throw new Error(code); }
function validTarget(target: {accountId:string; label:string} | undefined) {
    return !!target && /^\d{1,40}$/.test(target.accountId) && !!target.label.trim() && target.label.length <= 120;
}
type CaptionDraft = {caption:string; hashtags:string[]; callToAction:string};
const PROFILE_BIO_LINKS: Record<string,{url:string;cta:string}> = {
    "/": {url:"https://tunereach.app/?utm_source=instagram&utm_medium=organic_social&utm_campaign=profile_bio",cta:"Link in bio"},
    "/for-curators": {url:"https://tunereach.app/for-curators?utm_source=instagram&utm_medium=organic_social&utm_campaign=profile_bio_curators",cta:"Link in bio (For Curators)"}
};
function makeCaption(draft: CaptionDraft, campaignUrl:string) {
    const text = [draft.caption.trim(), draft.hashtags.join(" "), draft.callToAction.trim() + " - " + campaignUrl].filter(Boolean).join("\n\n");
    if (text.length > 2200 || !text.trim()) fail("SOCIAL_PUBLISH_CAPTION_TOO_LONG");
    return text;
}
// Shared profile links are not unique post-attribution URLs. Only use them
// when the approved landing page matches an actual link in the TuneReach bio.
// Manual publishing and unsupported landing pages keep their unique links.
export function socialPublishCopy(draft:CaptionDraft, channel:SocialChannel, trackedUrl:string) {
    const path=new URL(trackedUrl).pathname.replace(/\/$/,"")||"/";
    const bio=channel==="INSTAGRAM"&&Object.prototype.hasOwnProperty.call(PROFILE_BIO_LINKS,path)?PROFILE_BIO_LINKS[path]:undefined;
    return bio ? {caption:makeCaption(draft,bio.cta),campaignUrl:bio.url}
        : {caption:makeCaption(draft,trackedUrl),campaignUrl:trackedUrl};
}
export function matchesApprovedSocialPublishCopy(draft:CaptionDraft,channel:SocialChannel,trackedUrl:string,job:{caption:string;campaignUrl:string}) {
    const current=socialPublishCopy(draft,channel,trackedUrl);
    if(job.caption===current.caption&&job.campaignUrl===current.campaignUrl)return true;
    // Preserve already queued V1 jobs exactly as approved; never rewrite or backfill them.
    return job.campaignUrl===trackedUrl&&job.caption===makeCaption(draft,trackedUrl);
}
function safeExternalId(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
}
export function createMarketingPublisher(prisma:PrismaClient, provider?:MarketingPublishProvider, enabled=false) {
    function readiness() {
        const available = !!provider && enabled && SOCIAL_CHANNELS.every(c=>validTarget(provider.targets[c]));
        return {available, reason: available ? null : "META_CONNECTION_REQUIRED",
            targets: available && provider ? SOCIAL_CHANNELS.map(channel=>({channel,label:provider.targets[channel].label})) : []};
    }
    function requireProvider() {
        if (!provider || !readiness().available) return fail("SOCIAL_PUBLISH_DISABLED");
        return provider;
    }
    async function listJobs(draftIds:string[]) {
        const jobs = draftIds.length ? await prisma.marketingSocialPublishJob.findMany({
            where:{draftId:{in:draftIds}},select:publicJobSelect,orderBy:{channel:"asc"}
        }) : [];
        return jobs.map(job=>({...job,providerDiagnostics:readMetaDiagnostic(job.providerDiagnostics)??null}));
    }
    async function approveAndQueue(id:string, founderId:string, raw:unknown, now=new Date()) {
        const adapter=requireProvider();
        if (!founderId || !raw || typeof raw!=="object" || Array.isArray(raw)) fail("INVALID_SOCIAL_PUBLISH_DECISION");
        const input=raw as Record<string,unknown>;
        const revision=input.revision;
        if (input.confirmed!==true || typeof revision!=="number" || !Number.isSafeInteger(revision) || revision<1 ||
            input.publishToFacebook!==true || input.publishToInstagram!==true ||
            (input.note!==undefined && (typeof input.note!=="string" || input.note.trim().length>1000))) fail("INVALID_SOCIAL_PUBLISH_DECISION");
        const note=typeof input.note==="string"?input.note.trim()||null:null;
        return prisma.$transaction(async tx=>{
            const draft=await tx.marketingDraft.findUnique({where:{id}});
            if(!draft) return fail("MARKETING_DRAFT_NOT_FOUND");
            if(draft.revision!==revision) fail("MARKETING_REVISION_CONFLICT");
            // Do not backfill any previously approved, rejected or already recorded content.
            if(draft.status!=="DRAFT" || !draft.assetKey) fail("MARKETING_CONTENT_NOT_READY");
            if(await tx.marketingSocialPublishJob.count({where:{draftId:id}}) ||
                await tx.marketingSocialPublication.count({where:{draftId:id}})) fail("SOCIAL_PUBLISH_ALREADY_EXISTS");
            const asset=await tx.marketingAsset.findUnique({where:{key:draft.assetKey},select:assetSelect});
            if(!asset || asset.storageReleasedAt || !/^[a-f0-9]{64}$/.test(asset.sha256)) return fail("MARKETING_CONTENT_NOT_READY");
            const approved={...draft,status:"APPROVED",approvedAt:now,reviewedBy:founderId,revision:revision+1};
            const ready=socialReadiness(approved,asset,founderId);
            if(!ready.ready) return fail("MARKETING_CONTENT_NOT_READY");
            const data=SOCIAL_CHANNELS.map(channel=>({
                draftId:id, sourceRevision:approved.revision, channel, assetKey:asset.key, assetSha256:asset.sha256,
                accountId:adapter.targets[channel].accountId, approvedBy:founderId, status:"QUEUED",
                ...socialPublishCopy(approved,channel,ready.links[channel]),
                createdAt:now
            }));
            const updated=await tx.marketingDraft.updateMany({where:{id,revision,status:"DRAFT"},data:{
                status:"APPROVED",approvedAt:now,reviewedBy:founderId,reviewNote:note,rejectedAt:null,revision:{increment:1}
            }});
            if(updated.count!==1) fail("MARKETING_REVISION_CONFLICT");
            await tx.marketingSocialPublishJob.createMany({data});
            return {draft:await tx.marketingDraft.findUniqueOrThrow({where:{id}}),jobs:await tx.marketingSocialPublishJob.findMany({where:{draftId:id},select:publicJobSelect})};
        },{isolationLevel:"Serializable"});
    }
    async function processNext(now=new Date()) {
        const adapter=requireProvider();
        // Atomic single claim. PROCESSING is intentionally never requeued after a worker crash.
        const claim=await prisma.$transaction(async tx=>{
            const job=await tx.marketingSocialPublishJob.findFirst({where:{status:"QUEUED"},orderBy:[{createdAt:"asc"},{id:"asc"}]});
            if(!job) return null;
            const channel=job.channel as SocialChannel;
            if(!SOCIAL_CHANNELS.includes(channel)) fail("INVALID_SOCIAL_PUBLISH_CHANNEL");
            const updated=await tx.marketingSocialPublishJob.updateMany({where:{id:job.id,status:"QUEUED"},data:{status:"PROCESSING",processingAt:now}});
            if(updated.count!==1) return null;
            return job;
        },{isolationLevel:"Serializable"});
        if(!claim) return {status:"IDLE"};
        const channel=claim.channel as SocialChannel;
        let errorCode="PRECONDITION_FAILED";
        try {
            // Validate current rights, bytes, approved revision, destination and channel immediately
            // before a request. Revocation can stop a queued job, but cannot undo an in-flight post.
            const draft=await prisma.marketingDraft.findUnique({where:{id:claim.draftId}});
            const asset=await prisma.marketingAsset.findUnique({where:{key:claim.assetKey},select:{...assetSelect,content:true}});
            if(!draft || !asset || asset.storageReleasedAt || draft.revision!==claim.sourceRevision ||
                draft.assetKey!==claim.assetKey || asset.sha256!==claim.assetSha256 ||
                adapter.targets[channel].accountId!==claim.accountId ||
                await prisma.marketingSocialPublication.count({where:{draftId:claim.draftId,channel}})) fail("PRECONDITION_FAILED");
            const ready=socialReadiness(draft,asset,claim.approvedBy);
            if(!ready.ready || !matchesApprovedSocialPublishCopy(draft,channel,ready.links[channel],claim)) fail("PRECONDITION_FAILED");
            const content=Buffer.from(asset.content);
            if(content.length!==asset.byteLength || createHash("sha256").update(content).digest("hex")!==claim.assetSha256) fail("PRECONDITION_FAILED");
            errorCode="PROVIDER_OUTCOME_UNKNOWN";
            const receipt=await adapter.publish({channel,accountId:claim.accountId,caption:claim.caption,content,
                mimeType:asset.mimeType,contentType:draft.contentType,jobId:claim.id}, async diagnostic => {
                    const safe=readMetaDiagnostic(diagnostic);
                    if(!safe)fail("META_DIAGNOSTIC_INVALID");
                    const updated=await prisma.marketingSocialPublishJob.updateMany({where:{id:claim.id,status:"PROCESSING"},data:{providerDiagnostics:safe}});
                    if(updated.count!==1)fail("META_DIAGNOSTIC_STATE_CONFLICT");
                });
            if(!safeExternalId(receipt.externalId) || !(receipt.publishedAt instanceof Date) ||
                !Number.isFinite(receipt.publishedAt.getTime()) || !draft.approvedAt ||
                receipt.publishedAt<draft.approvedAt || receipt.publishedAt.getTime()>Date.now()+60_000) fail("INVALID_PROVIDER_RECEIPT");
            const postUrl=canonicalPostUrl(receipt.postUrl,channel);
            const publishedAt=receipt.publishedAt;
            // Keep historical facts and the audit trail even if rights were subsequently revoked.
            await prisma.$transaction(async tx=>{
                await tx.marketingSocialPublication.create({data:{
                    draftId:draft.id, sourceRevision:claim.sourceRevision, audience:draft.audience,
                    contentType:draft.contentType, headline:draft.headline, assetKey:claim.assetKey,
                    channel,campaignUrl:claim.campaignUrl,postUrl,publishedAt,recordedBy:claim.approvedBy,
                    providerVerifiedAt:new Date(),providerExternalId:receipt.externalId
                }});
                const done=await tx.marketingSocialPublishJob.updateMany({where:{id:claim.id,status:"PROCESSING"},data:{
                    status:"PUBLISHED",externalId:receipt.externalId,postUrl,publishedAt,errorCode:null
                }});
                if(done.count!==1) fail("SOCIAL_PUBLISH_STATE_CONFLICT");
            },{isolationLevel:"Serializable"});
            return {status:"PUBLISHED",channel,jobId:claim.id};
        } catch {
            // Never resend an uncertain request. Avoid exposing provider errors/tokens to logs or UI.
            await prisma.marketingSocialPublishJob.updateMany({where:{id:claim.id,status:"PROCESSING"},data:{
                status:"NEEDS_REVIEW",errorCode
            }});
            return {status:"NEEDS_REVIEW",channel,jobId:claim.id,errorCode};
        }
    }
    return {readiness,listJobs,approveAndQueue,processNext};
}
// A draft with a publish intent is immutable. No edits, rejection or manual duplicate recording
// until a future explicit reconciliation workflow resolves the job.
export async function assertNoSocialPublishIntent(db:Pick<Prisma.TransactionClient,"marketingSocialPublishJob">, draftId:string) {
    if(await db.marketingSocialPublishJob.count({where:{draftId}})) fail("SOCIAL_PUBLISH_INTENT_EXISTS");
}
