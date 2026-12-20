import type { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";

const DAY=86400000;
export const CLAIM_TTL=7*DAY;
export const RETENTION=90*DAY;
const origins=new Set(["https://tunereach.app","https://www.tunereach.app"]);
const paths=new Set(["/","/pricing","/sign-up","/for-curators","/curator/sign-up","/articles"]);
const keys=["utm_source","utm_medium","utm_campaign","utm_content"] as const;
function fail(code:string):never {throw new Error(code);}
export function readCampaign(value:unknown){
    if(typeof value!=="string"||value.length>500) return null;
    let url:URL;try{url=new URL(value);}catch{return null;}
    const path=url.pathname.replace(/\/$/,"")||"/";
    if(!origins.has(url.origin)||url.username||url.password||url.hash||(!paths.has(path)&&!/^\/articles\/[a-z0-9-]{1,80}$/.test(path)))return null;
    const tags=keys.map(k=>url.searchParams.get(k));
    if(keys.some(k=>url.searchParams.getAll(k).length!==1)||!tags[0]||!["facebook","instagram"].includes(tags[0])||tags[1]!=="organic_social"||
       !tags[2]||!/^tunereach_(artist|curator)_\d{4}-\d{2}-\d{2}$/.test(tags[2])||!tags[3]||! /^[a-f0-9]{24}$/.test(tags[3]))return null;
    // Ignore ancillary ad/referral query values; only reconstruct our four allowlisted tags.
    const normalized=new URL("https://tunereach.app"+path);
    keys.forEach((key,i)=>normalized.searchParams.set(key,tags[i]!));
    const links=[normalized.toString(),normalized.toString().replace("https://tunereach.app","https://www.tunereach.app")];
    if(path!=="/")links.push(...links.map(link=>link.replace("?", "/?")));
    return {canonical:normalized.toString(),links,channel:tags[0].toUpperCase()};
}
export function normalizeToken(value:unknown){
    if(typeof value!=="string"||! /^[a-f0-9]{64}$/.test(value))fail("INVALID_ATTRIBUTION_TOKEN");
    return createHash("sha256").update("tr-visit-v1:"+value).digest("hex");
}
export function accountHash(userId:string){return createHash("sha256").update("tr-account-v1:"+userId).digest("hex");}
export function eligibleRegistration(visitedAt:Date,createdAt:number,now:Date,verified:boolean,excluded:boolean){
    return verified&&!excluded&&Number.isFinite(createdAt)&&createdAt>=visitedAt.getTime()&&createdAt<=now.getTime()&&
        now.getTime()-visitedAt.getTime()<=CLAIM_TTL&&now>=visitedAt;
}
function object(value:unknown):Record<string,unknown>{
    if(!value||typeof value!=="object"||Array.isArray(value))fail("INVALID_ATTRIBUTION_INPUT");
    return value as Record<string,unknown>;
}
export async function captureVisit(db:PrismaClient,body:unknown,now=new Date()){
    const data=object(body);
    if(data.consent!==true)fail("ATTRIBUTION_CONSENT_REQUIRED");
    const tokenHash=normalizeToken(data.token);
    const campaign=readCampaign(data.campaignUrl);
    if(!campaign)fail("INVALID_ATTRIBUTION_CAMPAIGN");
    // Match only the exact link of a founder-confirmed publication, never an arbitrary UTM label.
    const publications=await db.marketingSocialPublication.findMany({
        where:{campaignUrl:{in:campaign.links},channel:campaign.channel,recordedAt:{lte:now},publishedAt:{lte:now}},
        select:{id:true},take:2
    });
    if(publications.length!==1)fail("ATTRIBUTION_CAMPAIGN_NOT_REGISTERED");
    const result=await db.marketingCampaignVisit.upsert({
        where:{tokenHash},create:{tokenHash,publicationId:publications[0].id,consentedAt:now,expiresAt:new Date(now.getTime()+RETENTION)},update:{},
        select:{publicationId:true,consentedAt:true,expiresAt:true}
    });
    if(result.expiresAt<=now)fail("ATTRIBUTION_EXPIRED");
    return {ok:true,expiresAt:result.expiresAt,claimUntil:new Date(result.consentedAt.getTime()+CLAIM_TTL)};
}
export type VerifiedAccount={id:string;createdAt:number;verified:boolean;excluded:boolean};
export async function claimVisit(db:PrismaClient,token:unknown,userId:string,getAccount:()=>Promise<VerifiedAccount>,now=new Date()){
    const tokenHash=normalizeToken(token);
    const row=await db.marketingCampaignVisit.findUnique({where:{tokenHash},select:{consentedAt:true,expiresAt:true,accountHash:true}});
    if(!row||row.expiresAt<=now||now.getTime()-row.consentedAt.getTime()>CLAIM_TTL)return {ok:true,status:"ineligible"};
    const hash=accountHash(userId);
    if(row.accountHash)return {ok:true,status:row.accountHash===hash?"linked":"ineligible"};
    const account=await getAccount();
    if(account.id!==userId||!eligibleRegistration(row.consentedAt,account.createdAt,now,account.verified,account.excluded))return {ok:true,status:"ineligible"};
    try{
        const result=await db.marketingCampaignVisit.updateMany({where:{tokenHash,accountHash:null,expiresAt:{gt:now}},data:{accountHash:hash,registeredAt:new Date(account.createdAt)}});
        return {ok:true,status:result.count?"linked":"ineligible"};
    }catch(error){
        if(error&&typeof error==="object"&&"code" in error&&error.code==="P2002")return {ok:true,status:"already_attributed"};
        throw error;
    }
}
export async function withdrawVisit(db:PrismaClient,token:unknown,userId:string|null){
    const conditions:{tokenHash?:string;accountHash?:string}[]=[];
    if(token!==undefined&&token!==null)conditions.push({tokenHash:normalizeToken(token)});
    if(userId)conditions.push({accountHash:accountHash(userId)});
    if(!conditions.length)fail("INVALID_ATTRIBUTION_INPUT");
    await db.marketingCampaignVisit.deleteMany({where:{OR:conditions}});
    return {ok:true};
}
export function readFramework(input:unknown){
    const data=object(input);
    const result={annualMessage:"",quarterlySpotlight:"",weeklyFormat:""};
    for(const key of Object.keys(result) as (keyof typeof result)[]){
        const value=data[key];
        if(typeof value!=="string"||value.length>180||/[\u0000-\u001f\u007f]/.test(value))fail("INVALID_FRAMEWORK_INPUT");
        result[key]=value.trim();
    }
    return result;
}
const GLOBAL_FRAMEWORK="__current_plan_v1__";
export async function saveFramework(db:PrismaClient,id:string|null,input:unknown){
    const data=readFramework(input);
    if(id&&!await db.marketingSocialPublication.findUnique({where:{id},select:{id:true}}))fail("ATTRIBUTION_PUBLICATION_NOT_FOUND");
    const publicationId=id??GLOBAL_FRAMEWORK;
    return db.marketingCampaignFramework.upsert({where:{publicationId},create:{publicationId,...data},update:data});
}
export async function publicationAttribution(db:PrismaClient,id:string|null,now=new Date()){
    if(id&&!await db.marketingSocialPublication.findUnique({where:{id},select:{id:true}}))fail("ATTRIBUTION_PUBLICATION_NOT_FOUND");
    const start=new Date(now.getTime()-30*DAY);
    // Account hashes are retained for 90 days; never returned to the dashboard.
    const scope={...(id?{publicationId:id}:{}),consentedAt:{gte:start,lte:now},expiresAt:{gt:now}};
    const [groups,framework]=await Promise.all([
        db.marketingCampaignVisit.groupBy({by:["accountHash"],where:scope,_count:{_all:true}}),
        db.marketingCampaignFramework.findUnique({where:{publicationId:id??GLOBAL_FRAMEWORK},select:{annualMessage:true,quarterlySpotlight:true,weeklyFormat:true}})
    ]);
    const visits=groups.reduce((sum,g)=>sum+g._count._all,0);
    const hashes=new Set(groups.flatMap(g=>g.accountHash?[g.accountHash]:[]));
    let artists=0,curators=0,pro=0;
    if(hashes.size){
        const [artistRows,curatorRows]=await Promise.all([
            db.artist.findMany({where:{clerkUserId:{not:null}},select:{clerkUserId:true,plan:true,subscriptionStatus:true,stripeCustomerId:true,stripeSubscriptionId:true}}),
            db.curator.findMany({where:{clerkUserId:{not:null}},select:{clerkUserId:true}})
        ]);
        for(const a of artistRows)if(a.clerkUserId&&hashes.has(accountHash(a.clerkUserId))){
            artists++;
            if(a.plan==="PRO"&&a.subscriptionStatus==="ACTIVE"&&a.stripeCustomerId&&a.stripeSubscriptionId)pro++;
        }
        for(const c of curatorRows)if(c.clerkUserId&&hashes.has(accountHash(c.clerkUserId)))curators++;
    }
    return {ok:true,windowStart:start,asOf:now,visits,registrations:hashes.size,artists,curators,pro,
        framework:framework??{annualMessage:"",quarterlySpotlight:"",weeklyFormat:""}};
}
export function cleanupExpiredAttribution(db:PrismaClient,now=new Date()){
    return db.marketingCampaignVisit.deleteMany({where:{expiresAt:{lte:now}}});
}
