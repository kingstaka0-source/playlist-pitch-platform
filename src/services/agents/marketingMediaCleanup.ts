import type { Prisma, PrismaClient } from "@prisma/client";
import { MARKETING_MEDIA_LIMIT_BYTES } from "./marketingMediaCatalog";
import { parseGeneratedReelKey, REEL_KEY_PREFIX, REEL_MAX_BYTES, REEL_REGISTERED_BY, REEL_TOTAL_BYTES } from "./marketingVideoPlan";

export const MEDIA_RETENTION_DAYS=7;
const channels=["FACEBOOK","INSTAGRAM"];
const zero={releasedBytes:0,archivedAssets:0};
/**
 * Free only generated Reel binary data under pressure; retain immutable metadata and
 * the complete publication history. Both channels must have current, provider-verified
 * publication evidence. Manual-recorded links alone are deliberately not sufficient.
 * If eligible media cannot free enough space, commit no deletion.
 */
export async function reclaimGeneratedMediaWithinTransaction(tx:Prisma.TransactionClient,requiredBytes:number,now=new Date()) {
    if(process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED!=="true" ||
        !Number.isSafeInteger(requiredBytes) || requiredBytes<1 || requiredBytes>REEL_MAX_BYTES) return zero;
    {
        const total=await tx.marketingAsset.aggregate({_sum:{byteLength:true}});
        const generated=await tx.marketingAsset.aggregate({where:{key:{startsWith:REEL_KEY_PREFIX}},_sum:{byteLength:true}});
        const shortage=Math.max(0,(total._sum.byteLength??0)+requiredBytes-MARKETING_MEDIA_LIMIT_BYTES,
            (generated._sum.byteLength??0)+requiredBytes-REEL_TOTAL_BYTES);
        if(!shortage) return zero;
        const cutoff=new Date(now.getTime()-MEDIA_RETENTION_DAYS*86400000);
        const assets=await tx.marketingAsset.findMany({
            where:{key:{startsWith:REEL_KEY_PREFIX},registeredBy:REEL_REGISTERED_BY,contentType:"SHORT_VIDEO",
                mimeType:"video/mp4",revokedAt:null,storageReleasedAt:null,byteLength:{gt:0}},
            select:{key:true,audience:true,byteLength:true,sha256:true,rightsConfirmedAt:true,createdAt:true}
        });
        const eligible:{key:string;byteLength:number;sha256:string;lastPublished:number;draftIds:string[]}[]=[];
        for(const asset of assets) {
            const parsed=parseGeneratedReelKey(asset.key);
            if(!parsed || parsed.audience!==asset.audience || !asset.rightsConfirmedAt ||
                asset.byteLength>REEL_MAX_BYTES || !/^[a-f0-9]{64}$/.test(asset.sha256)) continue;
            const drafts=await tx.marketingDraft.findMany({where:{assetKey:asset.key},select:{
                id:true,status:true,materialStatus:true,revision:true,approvedAt:true
            }});
            if(!drafts.length || drafts.some(d=>d.status!=="APPROVED" || d.materialStatus!=="READY" || !d.approvedAt)) continue;
            const draftIds=drafts.map(d=>d.id);
            const outstanding=await tx.marketingSocialPublishJob.count({where:{
                assetKey:asset.key,status:{not:"PUBLISHED"}
            }});
            if(outstanding) continue;
            const records=await tx.marketingSocialPublication.findMany({where:{assetKey:asset.key,draftId:{in:draftIds}},
                select:{draftId:true,sourceRevision:true,channel:true,publishedAt:true,providerVerifiedAt:true,providerExternalId:true,postUrl:true}
            });
            let lastPublished=0;
            const complete=drafts.every(draft=>channels.every(channel=>{
                const record=records.find(r=>r.draftId===draft.id&&r.sourceRevision===draft.revision&&r.channel===channel);
                if(!record || !record.providerVerifiedAt || !record.providerExternalId || !record.postUrl ||
                    record.providerVerifiedAt>now || !draft.approvedAt || record.publishedAt<draft.approvedAt ||
                    record.publishedAt>cutoff || record.providerVerifiedAt<record.publishedAt) return false;
                lastPublished=Math.max(lastPublished,record.publishedAt.getTime());
                return true;
            }));
            if(complete) eligible.push({...asset,lastPublished,draftIds});
        }
        eligible.sort((a,b)=>a.lastPublished-b.lastPublished || a.key.localeCompare(b.key));
        const chosen:typeof eligible=[];
        let releasedBytes=0;
        for(const asset of eligible) {
            chosen.push(asset);releasedBytes+=asset.byteLength;
            if(releasedBytes>=shortage)break;
        }
        if(releasedBytes<shortage)return zero;
        for(const asset of chosen) {
            // Keep a tombstone: generated keys cannot be re-registered or reused.
            const updated=await tx.marketingAsset.updateMany({where:{key:asset.key,sha256:asset.sha256,byteLength:asset.byteLength,
                storageReleasedAt:null,revokedAt:null,registeredBy:REEL_REGISTERED_BY},
                data:{content:Buffer.alloc(0),byteLength:0,releasedBytes:asset.byteLength,storageReleasedAt:now}});
            if(updated.count!==1) throw new Error("MARKETING_CLEANUP_CONFLICT");
            const drafts=await tx.marketingDraft.updateMany({where:{id:{in:asset.draftIds},assetKey:asset.key,status:"APPROVED",materialStatus:"READY"},
                data:{materialStatus:"MEDIA_ARCHIVED"}});
            if(drafts.count!==asset.draftIds.length) throw new Error("MARKETING_CLEANUP_CONFLICT");
        }
        return {releasedBytes,archivedAssets:chosen.length};
    }
}
export function reclaimGeneratedMedia(prisma:PrismaClient,requiredBytes:number,now=new Date()) {
    return prisma.$transaction(tx=>reclaimGeneratedMediaWithinTransaction(tx,requiredBytes,now),{isolationLevel:"Serializable",timeout:15000});
}
