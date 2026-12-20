import { Router, json } from "express";
import type { Request, Response, NextFunction } from "express";
import { getAuth } from "@clerk/express";
import { createClerkClient } from "@clerk/backend";
import { prisma } from "../db";
import { captureVisit, claimVisit, withdrawVisit, cleanupExpiredAttribution } from "../services/campaignAttribution";

const router=Router();
const allowedOrigins=new Set(["https://tunereach.app","https://www.tunereach.app"]);
const client=createClerkClient({secretKey:process.env.CLERK_SECRET_KEY});
const limits=new Map<string,{start:number;count:number}>();
function limit(key:string,max:number){
    const now=Date.now();let item=limits.get(key);
    if(!item||now-item.start>=60000){item={start:now,count:0};limits.set(key,item);}
    return ++item.count<=max;
}
router.use(json({limit:"4kb"}));
router.use((req:Request,res:Response,next:NextFunction)=>{
    res.set("Cache-Control","private, no-store");
    if(!allowedOrigins.has(req.get("origin")??""))return res.status(403).json({error:"ATTRIBUTION_ORIGIN_REQUIRED"});
    return next();
});
function handle(res:Response,error:unknown){
    const code=error instanceof Error?error.message:"";
    const known:Record<string,number>={INVALID_ATTRIBUTION_INPUT:400,INVALID_ATTRIBUTION_TOKEN:400,INVALID_ATTRIBUTION_CAMPAIGN:400,
        ATTRIBUTION_CONSENT_REQUIRED:400,ATTRIBUTION_CAMPAIGN_NOT_REGISTERED:404,ATTRIBUTION_EXPIRED:410};
    if(Object.prototype.hasOwnProperty.call(known,code))return res.status(known[code]).json({error:code});
    return res.status(503).json({error:"ATTRIBUTION_UNAVAILABLE"});
}
router.post("/visit",async(req,res)=>{
    if(!limit("visit",120))return res.status(429).json({error:"ATTRIBUTION_RATE_LIMIT"});
    try{
        if(getAuth(req).userId)return res.status(409).json({error:"ATTRIBUTION_SIGNED_IN"});
        return res.json(await captureVisit(prisma,req.body));
    }catch(error){return handle(res,error);}
});
router.post("/claim",async(req,res)=>{
    if(!limit("claim",120))return res.status(429).json({error:"ATTRIBUTION_RATE_LIMIT"});
    try{
        const {userId}=getAuth(req);
        if(!userId)return res.status(401).json({error:"UNAUTHORIZED"});
        const founder=process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
        if(!founder)return res.status(503).json({error:"ATTRIBUTION_UNAVAILABLE"});
        return res.json(await claimVisit(prisma,req.body?.token,userId,async()=>{
            const user=await client.users.getUser(userId);
            const verified=user.emailAddresses.some(e=>e.id===user.primaryEmailAddressId&&e.verification?.status==="verified");
            return {id:userId,createdAt:user.createdAt,verified,excluded:userId===founder||user.publicMetadata?.role==="admin"};
        }));
    }catch(error){return handle(res,error);}
});
router.post("/withdraw",async(req,res)=>{
    try{
        const {userId}=getAuth(req);
        return res.json(await withdrawVisit(prisma,req.body?.token,userId??null));
    }catch(error){return handle(res,error);}
});
// Only our own expired measurement rows are removed. A failed cleanup never blocks the API.
let running=false;
async function sweep(){
    if(running)return;running=true;
    try{await cleanupExpiredAttribution(prisma);}catch{console.warn("CAMPAIGN_ATTRIBUTION: Retention cleanup unavailable.");}
    finally{running=false;}
}
export function startCampaignAttributionCleanup(){
    const initial=setTimeout(()=>void sweep(),15000);initial.unref();
    const interval=setInterval(()=>void sweep(),3600000);interval.unref();
}
export default router;
