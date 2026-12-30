import assert from "node:assert/strict";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
const source=process.argv.includes("--source");
const load=async file=>{const m=await import(pathToFileURL(resolve(source?"src":"dist",file+(source?".ts":".js"))).href);return {...(m.default||{}),...m};};
const {createMarketingMetaProvider}=await load("services/agents/marketingMetaProvider");
const {createMarketingInstagramRecheck}=await load("services/agents/marketingInstagramRecheck");
const {createMarketingPublisher,socialPublishCopy}=await load("services/agents/marketingPublishing");
const {readMetaDiagnostic}=await load("services/agents/marketingMetaDiagnostics");
const {campaignUrl}=await load("services/socialCampaigns");
const {createHash}=await import("node:crypto");
const founder="fake-founder",now=new Date(Date.now()-10000),config={pageId:"100",instagramId:"200",token:"FAKE_SECRET_DO_NOT_LOG",mediaOrigin:"https://api.example.test",signingSecret:"a".repeat(64)};
const correct={id:"100",instagram_business_account:{id:"200"}};
const draft={id:"draft123",status:"APPROVED",contentType:"SHORT_VIDEO",revision:2,reviewedBy:founder,approvedAt:new Date(+now-4000),
    audience:"ARTIST",planDate:"2026-12-29",headline:"Find playlists",caption:"Test caption",hashtags:[],callToAction:"Start",destinationUrl:"https://tunereach.app/",assetKey:"video",materialStatus:"READY"};
const content=Buffer.alloc(64), asset={key:"video",content:Uint8Array.from(content),sha256:createHash("sha256").update(content).digest("hex"),byteLength:64,audience:"ARTIST",contentType:"SHORT_VIDEO",mimeType:"video/mp4",rightsConfirmedAt:now,revokedAt:null,storageReleasedAt:null};
const copy=socialPublishCopy(draft,"INSTAGRAM",campaignUrl(draft,"INSTAGRAM"));
const input={channel:"INSTAGRAM",accountId:"200",jobId:"job123",caption:copy.caption,contentType:"SHORT_VIDEO",content,mimeType:"video/mp4"};
const job={id:input.jobId,draftId:draft.id,channel:"INSTAGRAM",status:"NEEDS_REVIEW",sourceRevision:2,approvedBy:founder,accountId:"200",
    processingAt:new Date(+now-2000),errorCode:"PROVIDER_OUTCOME_UNKNOWN",assetKey:"video",assetSha256:asset.sha256,externalId:null,postUrl:null,publishedAt:null,
    providerDiagnostics:{phase:"VERIFY_RECEIPT",uploadId:"301",mediaId:"401",failure:"META_REQUEST_FAILED"},...copy};
const details={id:"401",caption:copy.caption,permalink:"https://www.instagram.com/reel/ABC/",timestamp:now.toISOString(),media_type:"VIDEO",media_product_type:"REELS"};
const origFetch=globalThis.fetch,origFounder=process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
globalThis.fetch=()=>{throw new Error("LIVE NETWORK PROHIBITED");};process.env.BUSINESS_MAIL_FOUNDER_USER_ID=founder;
function provider(replies) {
    const calls=[],checkpoints=[];
    return {calls,checkpoints,api:createMarketingMetaProvider(config,{
        assertApproved:async()=>({aiGenerated:true}),imageUrl:async()=>{throw new Error("Not image");},sleep:async()=>{},
        fetcher:async(url,init)=>{
            assert.ok(!url.includes(config.token));assert.equal(init.redirect,"error");
            calls.push({method:init.method,path:new URL(url).pathname});
            const item=replies.shift();assert.ok(item,"Unexpected call");
            if(item instanceof Error)throw item;
            if(item instanceof Response)return item;
            return new Response(JSON.stringify(item));
        }
    }),checkpoint:async d=>{checkpoints.push(structuredClone(d));}};
}
function dbFixture(queued=false) {
    let rows={job:structuredClone(job),draft:structuredClone(draft),asset:structuredClone(asset),publications:[],other:false};
    if(queued)Object.assign(rows.job,{status:"QUEUED",processingAt:null,errorCode:null,providerDiagnostics:null});
    let inTx=false,failCreate=false;
    const db={
        marketingDraft:{findUnique:async()=>structuredClone(rows.draft)},
        marketingAsset:{findUnique:async()=>structuredClone(rows.asset)},
        marketingSocialPublishJob:{
            findUnique:async()=>structuredClone(rows.job),findMany:async()=>[structuredClone(rows.job)],
            findFirst:async()=>rows.job.status==="QUEUED"?structuredClone(rows.job):null,count:async()=>Number(rows.other),
            updateMany:async({where,data})=>{if(where.status!==rows.job.status)return {count:0};Object.assign(rows.job,structuredClone(data));return {count:1};}
        },
        marketingSocialPublication:{count:async()=>rows.publications.length,create:async({data})=>{
            assert.ok(inTx);if(failCreate)throw new Error("DB write failed");rows.publications.push(structuredClone(data));return data;
        }},
        $transaction:async(fn,options)=>{assert.equal(options.isolationLevel,"Serializable");assert.equal(inTx,false);const snap=structuredClone(rows);inTx=true;
            try{return await fn(db);}catch(e){rows=snap;throw e;}finally{inTx=false;}
        }
    };
    return {db,get rows(){return rows;},get inTx(){return inTx;},failCreate(){failCreate=true;}};
}
try {
    const secretError=new Response(JSON.stringify({error:{message:config.token,error_user_msg:"secret signed link",code:9007,error_subcode:123,fbtrace_id:"PRIVATE"} }),{status:400});
    let p=provider([correct,{id:"301"},{success:true},{status_code:"FINISHED"},secretError]);
    await assert.rejects(p.api.publish(input,p.checkpoint),/META_REQUEST_FAILED/);
    const failure=p.checkpoints.at(-1);
    assert.deepEqual(failure,{phase:"PUBLISH_MEDIA",uploadId:"301",containerStatus:"FINISHED",failure:"META_REQUEST_FAILED",httpStatus:400,metaCode:9007,metaSubcode:123});
    assert.ok(!JSON.stringify(p.checkpoints).includes(config.token));assert.ok(!JSON.stringify(p.checkpoints).includes("PRIVATE"));
    assert.equal(p.calls.filter(x=>x.path.endsWith("media_publish")).length,1);
    p=provider([correct,{id:"301"},{success:true},{status_code:"ERROR"}]);
    await assert.rejects(p.api.publish(input,p.checkpoint),/META_CONTAINER_UNAVAILABLE/);
    assert.equal(p.checkpoints.at(-1).containerStatus,"ERROR");assert.equal(p.checkpoints.at(-1).phase,"PROCESS_MEDIA");
    assert.equal(p.calls.filter(x=>x.path.endsWith("media_publish")).length,0);
    p=provider([correct,{id:"301"},{success:true},{status_code:"FINISHED"},{id:"401"},new Error(config.token)]);
    await assert.rejects(p.api.publish(input,p.checkpoint),/META_REQUEST_FAILED/);
    assert.equal(p.checkpoints.at(-1).mediaId,"401");assert.equal(p.checkpoints.at(-1).phase,"VERIFY_RECEIPT");
    assert.ok(!JSON.stringify(p.checkpoints).includes(config.token));
    p=provider([correct,{id:"301"}]);
    await assert.rejects(p.api.publish(input,async d=>{if(d.uploadId)throw new Error("DB unavailable");}),/DB unavailable/);
    assert.equal(p.calls.length,2); // no upload after checkpoint failure
    p=provider([correct,{video_id:"300"},{success:true},{success:true},{status:{publishing_phase:{publish_status:"published",status:"complete",publish_time:now.toISOString()}}},{id:"300",permalink_url:"/reel/300/"}]);
    const fb=await p.api.publish({...input,channel:"FACEBOOK",accountId:"100"},p.checkpoint);
    assert.equal(fb.externalId,"300");assert.equal(p.checkpoints.at(-1).phase,"RECEIPT_VERIFIED");
    assert.equal(p.checkpoints.at(-1).uploadId,"300");assert.equal(p.checkpoints.at(-1).mediaId,"300");
    p=provider([correct,new Response("private raw text",{status:502})]);
    await assert.rejects(p.api.publish(input,p.checkpoint),/META_REQUEST_FAILED/);
    assert.equal(p.checkpoints.at(-1).httpStatus,502);assert.ok(!JSON.stringify(p.checkpoints).includes("private raw text"));
    // Actual publisher persists sanitized diagnostics while job is PROCESSING; no second attempt.
    const queued=dbFixture(true);
    p=provider([correct,{id:"301"},{success:true},{status_code:"FINISHED"},{id:"401"},new Error(config.token)]);
    const publisher=createMarketingPublisher(queued.db,p.api,true);
    assert.equal((await publisher.processNext()).status,"NEEDS_REVIEW");
    assert.equal(queued.rows.job.providerDiagnostics.mediaId,"401");
    assert.equal(queued.rows.job.errorCode,"PROVIDER_OUTCOME_UNKNOWN");
    assert.equal((await publisher.processNext()).status,"IDLE");
    assert.equal(p.calls.filter(x=>x.path.endsWith("media_publish")).length,1);
    queued.rows.job.providerDiagnostics.raw= config.token;
    assert.ok(!JSON.stringify(await publisher.listJobs([draft.id])).includes(config.token));
    assert.deepEqual(readMetaDiagnostic({phase:"PUBLISH_MEDIA",uploadId:"abc",failure:"raw secret",raw:config.token}),{phase:"PUBLISH_MEDIA"});
    // GET-only reconciliation from recorded media ID, exact caption/type/time, atomic receipt.
    const run=(f,p)=>createMarketingInstagramRecheck(f.db,"200",async(...args)=>{assert.equal(f.inTx,false);return p.api.verifyExistingInstagramMedia(...args);},()=>{});
    let f=dbFixture();p=provider([correct,details]);let recheck=run(f,p);
    const result=await recheck(draft.id,job.id,founder,{revision:2,confirmed:true});
    assert.equal(result.postsPublished,0);assert.equal(f.rows.job.status,"PUBLISHED");assert.equal(f.rows.publications[0].providerExternalId,"401");
    assert.ok(p.calls.every(x=>x.method==="GET"));assert.equal(p.calls.length,2);
    await assert.rejects(recheck(draft.id,job.id,founder,{revision:2,confirmed:true}),/IG_RECHECK_NOT_ELIGIBLE/);
    for(const mutate of [x=>x.rows.job.providerDiagnostics=null,x=>delete x.rows.job.providerDiagnostics.mediaId,x=>x.rows.job.status="PROCESSING",
        x=>x.rows.job.accountId="999",x=>x.rows.job.caption="tampered",x=>x.rows.other=true]) {
        f=dbFixture();mutate(f);p=provider([]);await assert.rejects(run(f,p)(draft.id,job.id,founder,{revision:2,confirmed:true}));assert.equal(p.calls.length,0);
    }
    for(const wrong of [{...details,caption:"wrong"},{...details,media_product_type:"FEED"},{...details,id:"402"},{...details,timestamp:new Date(+now-5000).toISOString()}]) {
        f=dbFixture();p=provider([correct,wrong]);await assert.rejects(run(f,p)(draft.id,job.id,founder,{revision:2,confirmed:true}),/IG_RECHECK_MISMATCH/);
        assert.equal(f.rows.job.status,"NEEDS_REVIEW");assert.equal(f.rows.publications.length,0);
    }
    f=dbFixture();p=provider([]);await assert.rejects(run(f,p)(draft.id,job.id,founder,{revision:2,confirmed:true,mediaId:"999"}),/IG_RECHECK_INVALID_INPUT/);assert.equal(p.calls.length,0);
    f=dbFixture();f.failCreate();p=provider([correct,details]);await assert.rejects(run(f,p)(draft.id,job.id,founder,{revision:2,confirmed:true}),/DB write failed/);
    assert.equal(f.rows.job.status,"NEEDS_REVIEW");assert.equal(f.rows.publications.length,0);
    console.log("PASS: sanitized Meta checkpoints, numeric errors, ID persistence, fail-closed DB writes, no retry, GET-only Instagram recheck, legacy/mismatch/duplicate rejection and rollback. No live network.");
} finally {
    globalThis.fetch=origFetch;
    if(origFounder===undefined)delete process.env.BUSINESS_MAIL_FOUNDER_USER_ID;else process.env.BUSINESS_MAIL_FOUNDER_USER_ID=origFounder;
}
