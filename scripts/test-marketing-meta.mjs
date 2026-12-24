import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const source=process.argv.includes("--source");
const load=async file=>{const m=await import(pathToFileURL(resolve(source?"src/services/agents":"dist/services/agents",file+(source?".ts":".js"))).href);return {...(m.default||{}),...m};};
const {createMarketingMetaProvider,readMarketingMetaConfig}=await load("marketingMetaProvider");
const {metaMediaSignature,validMetaMediaSignature,createMetaApprovalGate,metaJpegFromPng,createMarketingMetaRuntime}=await load("marketingMetaRuntime");
const social=await import(pathToFileURL(resolve(source?"src/services/socialCampaigns.ts":"dist/services/socialCampaigns.js")).href);
const {campaignUrl}= {...(social.default||{}),...social};
const {socialPublishCopy}=await load("marketingPublishing");
const env={META_FACEBOOK_PAGE_ID:"100",META_INSTAGRAM_ACCOUNT_ID:"200",META_PAGE_ACCESS_TOKEN:"FAKE_LOCAL_TEST_ONLY",META_MEDIA_BASE_URL:"https://api.example.test",META_MEDIA_SIGNING_SECRET:"a".repeat(64)};
const config=readMarketingMetaConfig(env);assert.ok(config);
assert.equal(readMarketingMetaConfig({...env,META_MEDIA_SIGNING_SECRET:"invalid"}),undefined);
assert.equal(readMarketingMetaConfig({...env,META_MEDIA_BASE_URL:"http://api.example.test"}),undefined);
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAYCAIAAAB8wupbAAAAHUlEQVR4nGPkidJhIAUwkaR6VMOohlENoxpI1gAAEHEAwmqmJ5cAAAAASUVORK5CYII=","base64");
const video=Buffer.alloc(64);video.write("ftyp",4);
const now=new Date();
const time=now.toISOString();
const correct={id:"100",name:"TuneReach",instagram_business_account:{id:"200"}};
const p=(channel,contentType)=>({channel,accountId:channel==="FACEBOOK"?"100":"200",caption:"Founder-approved caption",contentType,content:contentType==="IMAGE"?png:video,mimeType:contentType==="IMAGE"?"image/png":"video/mp4",jobId:"job-1"});
function fixture(replies,denyAt=0){
    const calls=[];let checks=0;
    const provider=createMarketingMetaProvider(config,{assertApproved:async()=>{if(++checks===denyAt)throw new Error("REVOKED");return {aiGenerated:true};},imageUrl:async()=>"https://api.example.test/admin/meta-publish-media/job-1/123/signed",sleep:async()=>{},fetcher:async(url,init)=>{
        const u=new URL(url);assert.ok(["graph.facebook.com","rupload.facebook.com"].includes(u.hostname));assert.ok(!url.includes(config.token));assert.equal(init.redirect,"error");
        assert.equal(init.headers.Authorization,`${u.hostname==="rupload.facebook.com"?"OAuth":"Bearer"} ${config.token}`);
        const response=replies.shift();assert.ok(response,"Unexpected API call");
        calls.push({path:u.pathname,method:init.method,body:init.body});
        if(response instanceof Error)throw response;
        return new Response(JSON.stringify(response));
    }});
    return {provider,calls,replies,get checks(){return checks;}};
}
const oldFetch=globalThis.fetch;globalThis.fetch=()=>{throw new Error("Real network prohibited");};
const previousFounder=process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
const previousEnabled=process.env.AGENT_MARKETING_META_PUBLISH_ENABLED;
try {
    process.env.AGENT_MARKETING_META_PUBLISH_ENABLED="false";
    const disabled=createMarketingMetaRuntime({},()=>{});assert.equal((await disabled.readiness()).available,false);
    let f=fixture([correct,{id:"300",post_id:"100_400"},{id:"100_400",from:{id:"100"},is_published:true,permalink_url:"https://www.facebook.com/tunereach/posts/400",created_time:time}]);
    let receipt=await f.provider.publish(p("FACEBOOK","IMAGE"));assert.equal(receipt.externalId,"100_400");assert.equal(f.replies.length,0);assert.equal(f.calls[1].body.get("published"),"true");assert.equal(f.calls[1].body.get("source").type,"image/png");
    f=fixture([correct,{video_id:"300",upload_url:"https://evil.example/ignored"},{success:true},{success:true},{status:{publishing_phase:{status:"in_progress"}}},{status:{publishing_phase:{status:"completed",publish_status:"published",publish_time:Math.floor(+now/1000)}}},{id:"300",permalink_url:"/reel/300"}]);
    receipt=await f.provider.publish(p("FACEBOOK","SHORT_VIDEO"));assert.equal(receipt.postUrl,"https://www.facebook.com/reel/300");assert.equal(f.calls[2].path,"/video-upload/v27.0/300");assert.equal(f.calls[3].body.get("upload_phase"),"finish");assert.equal(f.calls[3].body.get("is_ai_generated"),"true");assert.equal(f.replies.length,0);
    f=fixture([correct,{id:"301"},{status_code:"IN_PROGRESS"},{status_code:"FINISHED"},{id:"401"},{id:"401",permalink:"https://www.instagram.com/p/ABC/",timestamp:time,media_type:"IMAGE",media_product_type:"FEED"}]);
    receipt=await f.provider.publish(p("INSTAGRAM","IMAGE"));assert.equal(receipt.externalId,"401");assert.match(f.calls[1].body.get("image_url"),/\/admin\/meta-publish-media\//);assert.equal(f.calls[4].body.get("creation_id"),"301");assert.equal(f.replies.length,0);
    f=fixture([correct,{id:"302"},{success:true},{status_code:"FINISHED"},{id:"402"},{id:"402",permalink:"https://www.instagram.com/reel/ABC/",timestamp:time,media_type:"VIDEO",media_product_type:"REELS"}]);
    receipt=await f.provider.publish(p("INSTAGRAM","SHORT_VIDEO"));assert.equal(receipt.externalId,"402");assert.equal(f.calls[2].path,"/ig-api-upload/v27.0/302");assert.equal(f.calls[1].body.get("upload_type"),"resumable");assert.equal(f.replies.length,0);
    // Wrong destination, approval revoked mid-processing, timeouts and unverified receipts fail closed.
    f=fixture([{...correct,id:"999"}]);await assert.rejects(f.provider.publish(p("FACEBOOK","IMAGE")),/META_DESTINATION_MISMATCH/);assert.equal(f.calls.filter(x=>x.method==="POST").length,0);
    f=fixture([]);await assert.rejects(f.provider.publish({...p("FACEBOOK","IMAGE"),accountId:"999"}),/META_INVALID_PAYLOAD/);assert.equal(f.calls.length,0);
    f=fixture([correct,{id:"301"},{status_code:"FINISHED"}],2);await assert.rejects(f.provider.publish(p("INSTAGRAM","IMAGE")),/REVOKED/);assert.equal(f.calls.filter(x=>x.method==="POST").length,1);
    f=fixture([correct,{id:"301"},{status_code:"FINISHED"},new Error("FAKE_LOCAL_TEST_ONLY")]);await assert.rejects(f.provider.publish(p("INSTAGRAM","IMAGE")),e=>e.message==="META_REQUEST_FAILED");assert.equal(f.calls.filter(x=>x.path.endsWith("media_publish")).length,1);
    f=fixture([correct,{id:"300",post_id:"100_400"},{id:"100_400",from:{id:"100"},is_published:false,permalink_url:"https://www.facebook.com/tunereach/posts/400",created_time:time}]);await assert.rejects(f.provider.publish(p("FACEBOOK","IMAGE")),/META_UNVERIFIED_PUBLICATION/);
    // Signed access is limited to a current, founder-approved, PROCESSING image job.
    process.env.BUSINESS_MAIL_FOUNDER_USER_ID="fixture-founder";
    const hash=createHash("sha256").update(png).digest("hex");
    const draft={id:"draft-1",planDate:time.slice(0,10),audience:"ARTIST",contentType:"IMAGE",assetKey:"poster",status:"APPROVED",materialStatus:"READY",revision:2,approvedAt:now,reviewedBy:"fixture-founder",caption:"Caption",headline:"Head",hashtags:[],callToAction:"Start",destinationUrl:"https://tunereach.app"};
    const asset={key:"poster",content:png,sha256:hash,contentType:"IMAGE",audience:"ARTIST",mimeType:"image/png",byteLength:png.length,revokedAt:null,rightsConfirmedAt:now,storageReleasedAt:null,registeredBy:"fixture-founder"};
    const job={id:"job-1",draftId:draft.id,sourceRevision:2,channel:"INSTAGRAM",accountId:"200",assetKey:asset.key,assetSha256:hash,status:"PROCESSING",approvedBy:"fixture-founder",...socialPublishCopy(draft,"INSTAGRAM",campaignUrl(draft,"INSTAGRAM"))};
    const db={marketingSocialPublishJob:{findUnique:async()=>job},marketingDraft:{findUnique:async()=>draft},marketingAsset:{findUnique:async()=>asset},marketingSocialPublication:{count:async()=>0}};
    let gateOpen=true;let clock=Date.now();let converted=0;
    const gate=createMetaApprovalGate(db,config,()=>{},{isEnabled:()=>gateOpen,now:()=>clock,convert:async bytes=>{assert.ok(bytes.equals(png));converted++;return Buffer.from("fake-jpeg");}});
    const url=new URL(await gate.imageUrl({...p("INSTAGRAM","IMAGE"),caption:job.caption}));const [jobId,expiry,signature]=url.pathname.split("/").slice(-3);
    assert.equal(validMetaMediaSignature(config.signingSecret,jobId,expiry,signature,clock),true);assert.equal(signature,metaMediaSignature(config.signingSecret,jobId,Number(expiry)));
    assert.equal((await gate.getImage(jobId,expiry,signature)).toString(),"fake-jpeg");assert.equal(converted,1);
    const approvedCaption=job.caption;
    job.caption="Altered after approval";
    await assert.rejects(gate.getImage(jobId,expiry,signature),/META_APPROVAL_REQUIRED/);
    job.caption=approvedCaption;
    await assert.rejects(gate.getImage(jobId,expiry,"b".repeat(64)),/META_IMAGE_NOT_FOUND/);
    await assert.rejects(gate.getImage("another-job",expiry,signature),/META_IMAGE_NOT_FOUND/);
    job.status="QUEUED";await assert.rejects(gate.getImage(jobId,expiry,signature),/META_APPROVAL_REQUIRED/);job.status="PROCESSING";
    asset.revokedAt=now;await assert.rejects(gate.getImage(jobId,expiry,signature),/META_APPROVAL_REQUIRED/);asset.revokedAt=null;
    gateOpen=false;await assert.rejects(gate.getImage(jobId,expiry,signature),/META_IMAGE_NOT_FOUND/);gateOpen=true;
    clock=Number(expiry);await assert.rejects(gate.getImage(jobId,expiry,signature),/META_IMAGE_NOT_FOUND/);
    assert.equal(converted,1);
    if(process.argv.includes("--jpeg")) {const jpeg=await metaJpegFromPng(png);assert.equal(jpeg[0],255);assert.equal(jpeg[1],216);assert.equal(jpeg[jpeg.length-1],217);console.log("PASS: actual FFmpeg JPEG conversion on synthetic fixture");}
    console.log("PASS: four mocked Meta paths, pinned targets, no redirect/token in URLs, no retry after uncertain publication, revocation gate, signed short-lived approved-image access and disabled startup. No real network.");
} finally {
    globalThis.fetch=oldFetch;
    if(previousFounder===undefined)delete process.env.BUSINESS_MAIL_FOUNDER_USER_ID;else process.env.BUSINESS_MAIL_FOUNDER_USER_ID=previousFounder;
    if(previousEnabled===undefined)delete process.env.AGENT_MARKETING_META_PUBLISH_ENABLED;else process.env.AGENT_MARKETING_META_PUBLISH_ENABLED=previousEnabled;
}
