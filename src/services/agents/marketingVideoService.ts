import type { Prisma, PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { MARKETING_MEDIA_LIMIT_BYTES, MARKETING_FILE_LIMIT_BYTES } from "./marketingMediaCatalog";
import { REEL_KEY_PREFIX, REEL_SOUNDTRACK_KEY, REEL_MAX_BYTES, REEL_REGISTERED_BY, REEL_TOTAL_BYTES, reelSource, type MarketingReelPlan } from "./marketingVideoPlan";
import { renderMarketingVideo } from "./marketingVideoRenderer";
import { reclaimGeneratedMediaWithinTransaction } from "./marketingMediaCleanup";

type SourceMeta = { key:string; audience:string; contentType:string; mimeType:string; sha256:string; byteLength:number; rightsConfirmedAt:Date; revokedAt:Date|null; storageReleasedAt:Date|null };
const sourceSelect = { key:true, audience:true, contentType:true, mimeType:true, sha256:true, byteLength:true, rightsConfirmedAt:true, revokedAt:true, storageReleasedAt:true } as const;
export type Renderer = typeof renderMarketingVideo;
type Prepared = { status:"RENDERED"; reel:MarketingReelPlan; bytes:Buffer };
export type VideoStatus = "NOT_SCHEDULED"|"DISABLED"|"EXISTING_DRAFT_UNCHANGED"|"RENDERED"|"READY"|"SOURCE_NOT_APPROVED"|"SOUNDTRACK_NOT_APPROVED"|"CAPACITY_REACHED"|"RENDER_FAILED"|"ASSET_CONFLICT";
type VideoResult = Prepared | { status:Exclude<VideoStatus,"RENDERED"|"READY"> };
function sourceIsApproved(asset:SourceMeta|null, key:string, audience:string): asset is SourceMeta {
    const def = reelSource(key);
    return !!asset && !!def && asset.key===key && asset.audience===audience && asset.audience===def.audience && asset.contentType===def.contentType && asset.mimeType===(def.contentType==="IMAGE"?"image/png":"video/mp4") && asset.sha256===def.sha256 && !!asset.rightsConfirmedAt && !asset.revokedAt && !asset.storageReleasedAt && asset.byteLength>16 && asset.byteLength<=MARKETING_FILE_LIMIT_BYTES;
}
// Check both limits outside the render and again within the serializable write transaction.
async function capacity(db: Pick<Prisma.TransactionClient,"marketingAsset">, size:number) {
    const total = await db.marketingAsset.aggregate({_sum:{byteLength:true}});
    const generated = await db.marketingAsset.aggregate({where:{key:{startsWith:REEL_KEY_PREFIX}},_sum:{byteLength:true}});
    return (total._sum.byteLength??0)+size<=MARKETING_MEDIA_LIMIT_BYTES && (generated._sum.byteLength??0)+size<=REEL_TOTAL_BYTES;
}
function validOutput(bytes:Buffer) { return Buffer.isBuffer(bytes) && bytes.length>=16 && bytes.length<=REEL_MAX_BYTES && bytes.subarray(4,8).toString("ascii")==="ftyp"; }
export async function prepareMarketingReel(prisma:PrismaClient, reel:MarketingReelPlan, renderer:Renderer=renderMarketingVideo):Promise<VideoResult> {
    // Reclaim only for a valid new render that actually needs space.
    if (!await capacity(prisma,16) && process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED!=="true") return {status:"CAPACITY_REACHED"};
    const asset=await prisma.marketingAsset.findUnique({where:{key:reel.sourceKey},select:{...sourceSelect,content:true}});
    if(!sourceIsApproved(asset,reel.sourceKey,reel.plan.audience)) return {status:"SOURCE_NOT_APPROVED"};
    // All hashes are checked again against the actual bytes, even with an injected renderer in tests.
    const original=Buffer.from(asset.content);
    if(original.length!==asset.byteLength || createHash("sha256").update(original).digest("hex")!==asset.sha256) return {status:"SOURCE_NOT_APPROVED"};
    const audioAsset=reel.sourceKey===REEL_SOUNDTRACK_KEY?asset:await prisma.marketingAsset.findUnique({where:{key:REEL_SOUNDTRACK_KEY},select:{...sourceSelect,content:true}});
    if(!sourceIsApproved(audioAsset,REEL_SOUNDTRACK_KEY,"ARTIST"))return {status:"SOUNDTRACK_NOT_APPROVED"};
    const soundtrack=audioAsset===asset?original:Buffer.from(audioAsset.content);
    if(soundtrack.length!==audioAsset.byteLength || createHash("sha256").update(soundtrack).digest("hex")!==audioAsset.sha256)return {status:"SOUNDTRACK_NOT_APPROVED"};
    try {
        const bytes=await renderer(reel,original,soundtrack);
        if(!validOutput(bytes))return {status:"RENDER_FAILED"};
        if(!await capacity(prisma,bytes.length) && process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED!=="true")return {status:"CAPACITY_REACHED"};
        return {status:"RENDERED",reel,bytes};
    } catch { return {status:"RENDER_FAILED"}; }
}
export async function persistMarketingReel(tx:Prisma.TransactionClient, prepared:Prepared):Promise<VideoStatus> {
    const {reel,bytes}=prepared;
    if(!validOutput(bytes))return "RENDER_FAILED";
    const key=reel.plan.assetKey;
    if(!key)return "ASSET_CONFLICT";
    const source=await tx.marketingAsset.findUnique({where:{key:reel.sourceKey},select:sourceSelect});
    if(!sourceIsApproved(source,reel.sourceKey,reel.plan.audience))return "SOURCE_NOT_APPROVED";
    const soundtrack=reel.sourceKey===REEL_SOUNDTRACK_KEY?source:await tx.marketingAsset.findUnique({where:{key:REEL_SOUNDTRACK_KEY},select:sourceSelect});
    if(!sourceIsApproved(soundtrack,REEL_SOUNDTRACK_KEY,"ARTIST"))return "SOUNDTRACK_NOT_APPROVED";
    if(await tx.marketingAsset.findUnique({where:{key},select:{key:true}})) return "ASSET_CONFLICT";
    if(!await capacity(tx,bytes.length)) {
        // Release binaries inside the same transaction as the replacement asset and new daily draft.
        await reclaimGeneratedMediaWithinTransaction(tx,bytes.length);
        if(!await capacity(tx,bytes.length))return "CAPACITY_REACHED";
    }
    await tx.marketingAsset.create({data:{key,audience:reel.plan.audience,contentType:"SHORT_VIDEO",mimeType:"video/mp4",byteLength:bytes.length,
        sha256:createHash("sha256").update(bytes).digest("hex"),content:bytes,
        // Both declarations were checked; inherit the later date, not a new founder declaration.
        registeredBy:REEL_REGISTERED_BY,rightsConfirmedAt:new Date(Math.max(source.rightsConfirmedAt.getTime(),soundtrack.rightsConfirmedAt.getTime()))},select:{key:true}});
    return "READY";
}
