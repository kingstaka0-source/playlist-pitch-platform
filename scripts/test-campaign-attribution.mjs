import assert from "node:assert/strict";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
const mod=await import(pathToFileURL(resolve(process.argv[2]||"dist/services/campaignAttribution.js")).href);
const {readCampaign,normalizeToken,accountHash,eligibleRegistration,CLAIM_TTL,RETENTION,captureVisit,claimVisit,withdrawVisit,readFramework,saveFramework,publicationAttribution,cleanupExpiredAttribution}={...(mod.default||{}),...mod};
const now=new Date("2026-12-20T10:00:00Z");
const base="https://tunereach.app/pricing?utm_source=facebook&utm_medium=organic_social&utm_campaign=tunereach_artist_2026-12-19&utm_content=abcdef012345abcdef012345";
const campaign=readCampaign(base);
assert.equal(campaign.canonical,base);
assert.equal(readCampaign(base+"&fbclid=extra").canonical,base);
assert.equal(readCampaign(base.replace("tunereach.app","www.tunereach.app")).canonical,base);
assert.ok(campaign.links.includes(base.replace("pricing?","pricing/?")));
for(const invalid of [base+"&utm_content=abcdef012345abcdef012345",base.replace("tunereach.app","tunereach.app.evil.test"),base.replace("/pricing","/admin"),base.replace("organic_social","paid"),base.replace("facebook","twitter"),base+"#fragment",null,base.replace("https:","http:")])assert.equal(readCampaign(invalid),null);
const token="a".repeat(64),other="b".repeat(64),hash=normalizeToken(token);
assert.notEqual(hash,token);assert.throws(()=>normalizeToken("x"));assert.notEqual(accountHash("user_test"),normalizeToken(token));
assert.equal(eligibleRegistration(now,now.getTime()+1,new Date(now.getTime()+10),true,false),true);
assert.equal(eligibleRegistration(now,now.getTime()-1,new Date(now.getTime()+10),true,false),false);
assert.equal(eligibleRegistration(now,now.getTime()+1,new Date(now.getTime()+CLAIM_TTL+1),true,false),false);
assert.equal(eligibleRegistration(now,now.getTime()+1,new Date(now.getTime()+10),false,false),false);
assert.equal(eligibleRegistration(now,now.getTime()+1,new Date(now.getTime()+10),true,true),false);
let known=true,writes=0,reads=0,rows=new Map(),frameworks=new Map(),deleted=[];
const db={
    marketingSocialPublication:{findMany:async a=>{reads++;assert.equal(a.where.channel,"FACEBOOK");assert.ok(a.where.campaignUrl.in.includes(base));return known?[{id:"record1"}]:[];},findUnique:async a=>a.where.id==="record1"?{id:"record1"}:null},
    marketingCampaignVisit:{
        upsert:async a=>{writes++;if(!rows.has(a.where.tokenHash))rows.set(a.where.tokenHash,{...a.create,accountHash:null});return rows.get(a.where.tokenHash);},
        findUnique:async a=>rows.get(a.where.tokenHash)??null,
        updateMany:async a=>{const row=rows.get(a.where.tokenHash);if(!row||row.accountHash)return {count:0};
            if([...rows.values()].some(v=>v.accountHash===a.data.accountHash))throw Object.assign(new Error(),{code:"P2002"});
            Object.assign(row,a.data);return {count:1};},
        groupBy:async a=>{
            const groups=new Map();
            for(const r of rows.values())if((!a.where.publicationId||r.publicationId===a.where.publicationId)&&r.expiresAt>a.where.expiresAt.gt&&r.consentedAt>=a.where.consentedAt.gte)groups.set(r.accountHash,(groups.get(r.accountHash)??0)+1);
            return [...groups].map(([accountHash,count])=>({accountHash,_count:{_all:count}}));
        },
        deleteMany:async a=>{deleted.push(a.where);for(const [k,v] of rows)if(a.where.OR?.some(c=>c.tokenHash===k||c.accountHash&&c.accountHash===v.accountHash)||a.where.expiresAt&&v.expiresAt<=a.where.expiresAt.lte)rows.delete(k);return {count:0};}
    },
    marketingCampaignFramework:{findUnique:async a=>frameworks.get(a.where.publicationId)??null,upsert:async a=>{frameworks.set(a.where.publicationId,a.create);return a.create;}},
    artist:{findMany:async()=>[{clerkUserId:"user_new",plan:"PRO",subscriptionStatus:"ACTIVE",stripeCustomerId:"cus_test",stripeSubscriptionId:"sub_test"},{clerkUserId:"user_other",plan:"PRO",subscriptionStatus:"ACTIVE",stripeCustomerId:"cus_other",stripeSubscriptionId:"sub_other"}]},
    curator:{findMany:async()=>[{clerkUserId:"user_new"}]}
};
await assert.rejects(captureVisit(db,{token,campaignUrl:base,consent:false},now),/CONSENT_REQUIRED/);
assert.equal(reads,0);assert.equal(writes,0);
known=false;await assert.rejects(captureVisit(db,{token,campaignUrl:base,consent:true},now),/NOT_REGISTERED/);assert.equal(writes,0);known=true;
let v=await captureVisit(db,{token,campaignUrl:base,consent:true},now);
assert.equal(v.expiresAt.getTime(),now.getTime()+RETENTION);
assert.ok(!JSON.stringify(v).includes(hash));assert.ok(!JSON.stringify([...rows.values()]).includes(base));
await captureVisit(db,{token,campaignUrl:base,consent:true},new Date(now.getTime()+1000));assert.equal(rows.size,1);assert.equal(rows.get(hash).consentedAt.getTime(),now.getTime());
const later=new Date(now.getTime()+10000);
const account={id:"user_new",createdAt:now.getTime()+1000,verified:true,excluded:false};
assert.equal((await claimVisit(db,token,"user_new",async()=>({...account,createdAt:now.getTime()-1}),later)).status,"ineligible");
assert.equal((await claimVisit(db,token,"user_new",async()=>({...account,verified:false}),later)).status,"ineligible");
assert.equal((await claimVisit(db,token,"user_new",async()=>({...account,excluded:true}),later)).status,"ineligible");
assert.equal((await claimVisit(db,token,"user_new",async()=>account,later)).status,"linked");
assert.equal((await claimVisit(db,token,"user_new",async()=>{throw new Error("Already linked should not re-query Clerk");},later)).status,"linked");
assert.equal((await claimVisit(db,token,"user_other",async()=>({...account,id:"user_other"}),later)).status,"ineligible");
await captureVisit(db,{token:other,campaignUrl:base,consent:true},now);
assert.equal((await claimVisit(db,other,"user_new",async()=>account,later)).status,"already_attributed");
const framework={annualMessage:" Independent music ",quarterlySpotlight:"Artist activation",weeklyFormat:"Monday tip"};
assert.equal(readFramework(framework).annualMessage,"Independent music");
assert.throws(()=>readFramework({...framework,weeklyFormat:"a".repeat(181)}));
assert.throws(()=>readFramework({...framework,weeklyFormat:"a\nb"}));
await saveFramework(db,"record1",framework);
await saveFramework(db,null,framework);
const report=await publicationAttribution(db,"record1",later);
assert.equal(report.visits,2);assert.equal(report.registrations,1);assert.equal(report.artists,1);assert.equal(report.curators,1);assert.equal(report.pro,1);
assert.ok(!JSON.stringify(report).includes("user_new"));assert.ok(!JSON.stringify(report).includes(hash));assert.equal(report.framework.annualMessage,"Independent music");
assert.equal((await publicationAttribution(db,null,later)).registrations,1);
await withdrawVisit(db,null,"user_new");assert.equal(rows.size,1);assert.deepEqual(deleted.at(-1),{OR:[{accountHash:accountHash("user_new")}]});
await cleanupExpiredAttribution(db,new Date(now.getTime()+RETENTION+10));assert.equal(rows.size,0);
console.log("PASS: known publication links, affirmative consent, no raw identifiers in reports, deduplicated first touch, verified new accounts, founder exclusion, current profile counts, framework labels, withdrawal and expiry.");
