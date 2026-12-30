import type { PrismaClient } from "@prisma/client";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { socialReadiness } from "../socialCampaigns";
import { createMarketingPublisher, matchesApprovedSocialPublishCopy, type MarketingPublishProvider } from "./marketingPublishing";
import { createMarketingInstagramRecheck } from "./marketingInstagramRecheck";
import { createMarketingReelRecheck } from "./marketingReelRecheck";
import { createMarketingMetaProvider, readMarketingMetaConfig, type MetaConfig } from "./marketingMetaProvider";

type Payload = Parameters<MarketingPublishProvider["publish"]>[0];
const MAX_BYTES = 10*1024*1024;
const IMAGE_LIFETIME = 10*60_000;
const jobPattern = /^[A-Za-z0-9_-]{1,80}$/;
const pngSignature=Buffer.from([137,80,78,71,13,10,26,10]);
const enabled = () => process.env.AGENT_MARKETING_META_PUBLISH_ENABLED === "true";
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function fail(code: string): never { throw new Error(code); }

export function metaMediaSignature(secret: string, jobId: string, expiry: number) {
    return createHmac("sha256", Buffer.from(secret,"hex")).update(`instagram-image-v1:${jobId}:${expiry}`).digest("hex");
}
export function validMetaMediaSignature(secret: string, jobId: string, expiryText: string, signature: string, now = Date.now()) {
    if (!jobPattern.test(jobId) || !/^\d{13}$/.test(expiryText) || !/^[a-f0-9]{64}$/.test(signature)) return false;
    const expiry=Number(expiryText);
    if (expiry <= now || expiry > now+IMAGE_LIFETIME) return false;
    const expected=metaMediaSignature(secret,jobId,expiry);
    return timingSafeEqual(Buffer.from(signature,"hex"),Buffer.from(expected,"hex"));
}

// Convert the approved PNG only. Keep the whole artwork (no crop); add a narrow
// brand-dark margin only if its ratio would otherwise be rejected by Instagram.
export async function metaJpegFromPng(source: Buffer): Promise<Buffer> {
    if (source.length < 24 || source.length > MAX_BYTES || !source.subarray(0,8).equals(pngSignature) || source.readUInt32BE(16) > 8000 || source.readUInt32BE(20) > 8000 || source.readUInt32BE(16)*source.readUInt32BE(20)>32_000_000) fail("META_IMAGE_INVALID");
    const dir=await mkdtemp(join(tmpdir(),"tunereach-meta-image-"));
    try {
        await writeFile(join(dir,"approved.png"),source);
        await new Promise<void>((resolve,reject) => execFile(process.env.AGENT_MARKETING_FFMPEG_PATH || "ffmpeg", [
            "-nostdin","-hide_banner","-loglevel","error","-y","-threads","1","-filter_threads","1","-protocol_whitelist","file,pipe","-f","png_pipe","-i","approved.png","-frames:v","1",
            "-vf","scale=1080:1350:force_original_aspect_ratio=decrease:force_divisible_by=2,pad='max(iw,ceil(ih*4/5/2)*2)':'max(ih,ceil(iw/1.91/2)*2)':(ow-iw)/2:(oh-ih)/2:color=0x0B1813,setsar=1",
            "-map_metadata","-1","-c:v","mjpeg","-q:v","3","-threads","1","-f","image2","approved.jpg"
        ], {cwd:dir,timeout:20_000,maxBuffer:64*1024,windowsHide:true,killSignal:"SIGKILL"}, err => err ? reject(new Error("META_IMAGE_CONVERSION_FAILED")) : resolve()));
        const path=join(dir,"approved.jpg");
        const size=(await stat(path)).size;
        if (size<16 || size>8*1024*1024) fail("META_IMAGE_CONVERSION_FAILED");
        const result=await readFile(path);
        if (result[0]!==0xff || result[1]!==0xd8 || result[result.length-2]!==0xff || result[result.length-1]!==0xd9) fail("META_IMAGE_CONVERSION_FAILED");
        return result;
    } finally { await rm(dir,{recursive:true,force:true}).catch(()=>undefined); }
}

export function createMetaApprovalGate(prisma: PrismaClient, config: MetaConfig, assertDatabase: () => void,
    options: { isEnabled?: () => boolean; now?: () => number; convert?: (source:Buffer) => Promise<Buffer> } = {}) {
    const isEnabled=options.isEnabled ?? enabled;
    const now=options.now ?? Date.now;
    const convert=options.convert ?? metaJpegFromPng;
    async function approvedJob(jobId: string) {
        if (!isEnabled() || !jobPattern.test(jobId)) fail("SOCIAL_PUBLISH_DISABLED");
        assertDatabase();
        const job=await prisma.marketingSocialPublishJob.findUnique({where:{id:jobId}});
        const founder=process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
        if (!job || job.status!=="PROCESSING" || !founder || job.approvedBy!==founder || (job.channel!=="FACEBOOK" && job.channel!=="INSTAGRAM") ||
            job.accountId!==(job.channel==="FACEBOOK"?config.pageId:config.instagramId)) return fail("META_APPROVAL_REQUIRED");
        const draft=await prisma.marketingDraft.findUnique({where:{id:job.draftId}});
        const asset=await prisma.marketingAsset.findUnique({where:{key:job.assetKey}});
        if (!draft || !asset || asset.storageReleasedAt || draft.revision!==job.sourceRevision || draft.assetKey!==job.assetKey || asset.sha256!==job.assetSha256) return fail("META_APPROVAL_REQUIRED");
        const ready=socialReadiness(draft,asset,job.approvedBy);
        if (!ready.ready || !matchesApprovedSocialPublishCopy(draft,job.channel,ready.links[job.channel],job) || await prisma.marketingSocialPublication.count({where:{draftId:draft.id,channel:job.channel}})) fail("META_APPROVAL_REQUIRED");
        const bytes=Buffer.from(asset.content);
        if (bytes.length!==asset.byteLength || sha(bytes)!==job.assetSha256) fail("META_APPROVAL_REQUIRED");
        return {job,draft,asset,bytes};
    }
    async function assertApproved(input: Payload) {
        const {job,draft,asset,bytes}=await approvedJob(input.jobId);
        if (job.channel!==input.channel || job.accountId!==input.accountId || job.caption!==input.caption || asset.mimeType!==input.mimeType || draft.contentType!==input.contentType || !bytes.equals(input.content)) fail("META_APPROVAL_REQUIRED");
        return { aiGenerated: asset.registeredBy==="MARKETING_VIDEO_ENGINE_V1" || (asset.contentType==="IMAGE" && process.env.META_AI_GENERATED_IMAGES==="true") };
    }
    async function imageUrl(input: Payload) {
        await assertApproved(input);
        if (input.channel!=="INSTAGRAM" || input.contentType!=="IMAGE") fail("META_IMAGE_INVALID");
        const expiry=now()+IMAGE_LIFETIME;
        return `${config.mediaOrigin}/admin/meta-publish-media/${input.jobId}/${expiry}/${metaMediaSignature(config.signingSecret,input.jobId,expiry)}`;
    }
    // Coalesce duplicate crawler fetches for the same job; private in-memory conversion only.
    const conversions=new Map<string,Promise<Buffer>>();
    async function getImage(jobId: string, expiry: string, signature: string) {
        if (!isEnabled() || !validMetaMediaSignature(config.signingSecret,jobId,expiry,signature,now())) fail("META_IMAGE_NOT_FOUND");
        const {job,asset,bytes}=await approvedJob(jobId);
        if (job.channel!=="INSTAGRAM" || asset.mimeType!=="image/png") fail("META_IMAGE_NOT_FOUND");
        let pending=conversions.get(jobId);
        if (!pending) {
            if (conversions.size>=2) fail("META_IMAGE_BUSY");
            pending=convert(bytes).finally(()=>{conversions.delete(jobId);});
            conversions.set(jobId,pending);
        }
        const jpeg=await pending;
        // Rights and job state can change while FFmpeg is active; recheck before release.
        await approvedJob(jobId);
        if (!validMetaMediaSignature(config.signingSecret,jobId,expiry,signature,now())) fail("META_IMAGE_NOT_FOUND");
        return jpeg;
    }
    return {assertApproved,imageUrl,getImage};
}

export function createMarketingMetaRuntime(prisma: PrismaClient, assertDatabase: () => void) {
    const config=readMarketingMetaConfig();
    const disabled=createMarketingPublisher(prisma);
    const gate=config ? createMetaApprovalGate(prisma,config,assertDatabase) : undefined;
    const provider=config && gate ? createMarketingMetaProvider(config,gate) : undefined;
    const active=provider ? createMarketingPublisher(prisma,provider,true) : disabled;
    const recheck = config && provider ? createMarketingReelRecheck(prisma,config.pageId,provider.verifyExistingFacebookReel,assertDatabase) : undefined;
    const instagramRecheck = config && provider ? createMarketingInstagramRecheck(prisma,config.instagramId,provider.verifyExistingInstagramMedia,assertDatabase) : undefined;
    let lastVerified=0;
    let refreshing:Promise<boolean>|undefined;
    let busy=false;
    async function connected(force=false) {
        if (!enabled() || !provider) return false;
        if (!force && lastVerified && Date.now()-lastVerified<60_000) return true;
        if (!refreshing) refreshing=Promise.resolve().then(async()=>{
            try { assertDatabase(); await provider.verifyTargets(); lastVerified=Date.now(); return true; }
            catch { lastVerified=0; return false; }
            finally { refreshing=undefined; }
        });
        return refreshing;
    }
    async function pump() {
        if (busy || !enabled() || !provider) return;
        busy=true;
        try {
            assertDatabase();
            // No API calls at idle, and no retry of uncertain PROCESSING or NEEDS_REVIEW jobs.
            if (!await prisma.marketingSocialPublishJob.count({where:{status:"QUEUED"}}) || !await connected()) return;
            for (let i=0;i<2 && enabled();i++) {
                const result=await active.processNext();
                if (result.status==="IDLE") break;
            }
        } catch { console.warn("MARKETING META: processing unavailable; no uncertain job retried."); }
        finally { busy=false; }
    }
    if (enabled() && provider) { const timer=setInterval(()=>{void pump();},30_000); timer.unref(); }
    return {
        readiness:async()=>await connected()?active.readiness():disabled.readiness(),
        listJobs:disabled.listJobs,
        approveAndQueue:async(id:string,founderId:string,raw:unknown)=>{
            if (!await connected(true)) return fail("SOCIAL_PUBLISH_DISABLED");
            const result=await active.approveAndQueue(id,founderId,raw);
            setImmediate(()=>{void pump();});
            return result;
        },
        recheckFacebookReel:async(draftId:string,jobId:string,founderId:string,raw:unknown)=>{
            if (!enabled() || !recheck) return fail("SOCIAL_PUBLISH_DISABLED");
            return recheck(draftId,jobId,founderId,raw);
        },
        recheckInstagram:async(draftId:string,jobId:string,founderId:string,raw:unknown)=>{
            if(!enabled()||!instagramRecheck)return fail("SOCIAL_PUBLISH_DISABLED");
            return instagramRecheck(draftId,jobId,founderId,raw);
        },
        getImage:async(jobId:string,expiry:string,signature:string)=>{
            if(!gate) return fail("META_IMAGE_NOT_FOUND");
            return gate.getImage(jobId,expiry,signature);
        }
    };
}
