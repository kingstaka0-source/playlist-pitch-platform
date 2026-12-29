import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const source=process.argv.includes("--source");
const root=source?"src":"dist";
const load=async file=>{const m=await import(pathToFileURL(resolve(root,file+(source?".ts":".js"))).href);return {...(m.default||{}),...m};};
const {createMarketingMetaProvider}=await load("services/agents/marketingMetaProvider");
const {createMarketingReelRecheck,facebookReelId}=await load("services/agents/marketingReelRecheck");
const {socialPublishCopy}=await load("services/agents/marketingPublishing");
const {campaignUrl}=await load("services/socialCampaigns");
const founder="fake-founder", pageId="100", videoId="3652204841610097";
const postUrl=`https://www.facebook.com/reel/${videoId}`;
const now=new Date(Date.now()-10_000);
const draft={id:"draft123",status:"APPROVED",contentType:"SHORT_VIDEO",revision:2,reviewedBy:founder,approvedAt:new Date(now-3000),
    audience:"ARTIST",planDate:"2026-12-28",headline:"Keep your pitch short.",caption:"Give a curator the essentials.",hashtags:["#TuneReach"],
    callToAction:"Get Started Free",destinationUrl:"https://tunereach.app/",assetKey:"video"};
const copy=socialPublishCopy(draft,"FACEBOOK",campaignUrl(draft,"FACEBOOK"));
const asset={sha256:"a".repeat(64),byteLength:741243,audience:"ARTIST",contentType:"SHORT_VIDEO",mimeType:"video/mp4"};
const job={id:"job123",draftId:draft.id,channel:"FACEBOOK",status:"NEEDS_REVIEW",sourceRevision:2,approvedBy:founder,accountId:pageId,processingAt:new Date(now-2000),
    errorCode:"PROVIDER_OUTCOME_UNKNOWN",assetKey:draft.assetKey,assetSha256:asset.sha256,externalId:null,postUrl:null,publishedAt:null,...copy};
const config={pageId,instagramId:"200",token:"FAKE_LOCAL_TEST_ONLY",mediaOrigin:"https://api.example.test",signingSecret:"a".repeat(64)};
const status={id:videoId,status:{video_status:"ready",uploading_phase:{status:"complete",bytes_transferred:asset.byteLength},
    publishing_phase:{status:"complete",publish_status:"published",publish_time:now.toISOString()}}};
const details={id:videoId,from:{id:pageId},description:copy.caption,permalink_url:`/reel/${videoId}/`};
const raw={revision:2,postUrl,confirmed:true};
const originalFetch=globalThis.fetch;
globalThis.fetch=()=>{throw new Error("Live network prohibited");};
function reader(mutate=()=>{}) {
    const calls=[];
    const provider=createMarketingMetaProvider(config,{
        assertApproved:async()=>{throw new Error("Unexpected publish");},
        imageUrl:async()=>{throw new Error("Unexpected media send");},
        fetcher:async(url,init)=>{
            assert.equal(init.method,"GET");
            assert.equal(init.body,undefined);
            assert.equal(new URL(url).hostname,"graph.facebook.com");
            assert.equal(new URL(url).pathname,`/v27.0/${videoId}`);
            assert.equal(new URL(url).searchParams.has("access_token"),false);
            const fields=new URL(url).searchParams.get("fields");
            calls.push(fields);
            let result=structuredClone(fields==="status"?status:details);
            mutate(result,fields);
            return new Response(JSON.stringify(result),{status:200});
        }
    });
    return {read:provider.verifyExistingFacebookReel,calls};
}
function fixture() {
    let rows={draft:structuredClone(draft),job:structuredClone(job),asset:structuredClone(asset),publications:[],otherJob:false};
    let inTx=false,writes=0,failCreate=false;
    const db={
        marketingDraft:{findUnique:async()=>structuredClone(rows.draft)},
        marketingSocialPublishJob:{findUnique:async()=>structuredClone(rows.job),
            count:async()=>Number(rows.otherJob),
            updateMany:async({where,data})=>{
                assert.ok(inTx);assert.equal(where.status,"NEEDS_REVIEW");
                if(rows.job.status!==where.status)return {count:0};
                Object.assign(rows.job,structuredClone(data));writes++;return {count:1};
            }},
        marketingAsset:{findUnique:async()=>structuredClone(rows.asset)},
        marketingSocialPublication:{count:async()=>rows.publications.length,
            create:async({data})=>{assert.ok(inTx);if(failCreate)throw new Error("PERSIST_FAILED");rows.publications.push(structuredClone(data));writes++;return data;}},
        $transaction:async(fn,options)=>{
            assert.equal(options.isolationLevel,"Serializable");assert.equal(inTx,false);
            const backup=structuredClone(rows);
            inTx=true;
            try{return await fn(db);}catch(e){rows=backup;throw e;}finally{inTx=false;}
        }
    };
    return {db,get rows(){return rows;},get writes(){return writes;},get inTx(){return inTx;},failCreate(){failCreate=true;}};
}
const prev=process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
process.env.BUSINESS_MAIL_FOUNDER_USER_ID=founder;
let checks=0;
function service(f,r){
    return createMarketingReelRecheck(f.db,pageId,async(...args)=>{
        assert.equal(f.inTx,false);
        return r.read(...args);
    },()=>checks++);
}
try {
    assert.equal(facebookReelId(postUrl+"/"),videoId);
    for(const url of ["https://evil.example/reel/123","http://www.facebook.com/reel/123","https://www.facebook.com.evil.example/reel/123","https://evil@www.facebook.com/reel/123","https://www.facebook.com/posts/123","https://www.facebook.com/reel/hello"])
        assert.throws(()=>facebookReelId(url),/INVALID_REEL_RECHECK_INPUT/);
    const f=fixture(),r=reader(),run=service(f,r);
    const result=await run(draft.id,job.id,founder,raw);
    assert.deepEqual(r.calls,["status","id,from{id},description,permalink_url"]);
    assert.equal(result.status,"PUBLISHED");assert.equal(result.postsPublished,0);
    assert.equal(f.rows.job.status,"PUBLISHED");assert.equal(f.rows.job.errorCode,null);
    assert.equal(f.rows.job.externalId,videoId);assert.equal(f.rows.job.postUrl,postUrl);
    const p=f.rows.publications[0];
    assert.equal(p.campaignUrl,copy.campaignUrl);assert.equal(p.providerExternalId,videoId);
    assert.equal(p.recordedBy,founder);assert.ok(p.providerVerifiedAt instanceof Date);
    assert.equal(p.publishedAt.getTime(),now.getTime());assert.equal(f.rows.draft.revision,2);
    assert.equal(checks,2);
    await assert.rejects(run(draft.id,job.id,founder,raw),/REEL_RECHECK_NOT_ELIGIBLE/);
    assert.equal(f.rows.publications.length,1);assert.equal(r.calls.length,2);

    for(const mutate of [
        x=>x.rows.job.status="QUEUED",x=>x.rows.job.status="PROCESSING",x=>x.rows.job.channel="INSTAGRAM",
        x=>x.rows.job.errorCode="PRECONDITION_FAILED",x=>x.rows.job.accountId="999",
        x=>x.rows.job.approvedBy="different",x=>x.rows.draft.revision=3,x=>x.rows.draft.status="DRAFT",
        x=>x.rows.draft.contentType="IMAGE",x=>x.rows.asset.sha256="bad",x=>x.rows.job.caption="modified",
        x=>x.rows.job.externalId="999",x=>x.rows.job.processingAt=null
    ]) {
        const a=fixture(),b=reader();mutate(a);
        await assert.rejects(service(a,b)(draft.id,job.id,founder,raw),/REEL_RECHECK_NOT_ELIGIBLE/);
        assert.equal(b.calls.length,0);assert.equal(a.writes,0);
    }
    for(const input of [{...raw,confirmed:false},{...raw,revision:"2"},{...raw,postUrl:"https://evil.example/reel/123"}]) {
        const a=fixture(),b=reader();
        await assert.rejects(service(a,b)(draft.id,job.id,founder,input),/INVALID_REEL_RECHECK_INPUT/);
        assert.equal(b.calls.length,0);assert.equal(a.writes,0);
    }
    const unauthorized=fixture(),noRead=reader();
    await assert.rejects(service(unauthorized,noRead)(draft.id,job.id,"different",raw),/REEL_RECHECK_NOT_ELIGIBLE/);
    assert.equal(noRead.calls.length,0);
    for(const mutate of [x=>x.rows.publications.push({id:"existing"}),x=>x.rows.otherJob=true]) {
        const a=fixture(),b=reader();mutate(a);
        await assert.rejects(service(a,b)(draft.id,job.id,founder,raw),/REEL_RECHECK_ALREADY_RECORDED/);
        assert.equal(b.calls.length,0);assert.equal(a.writes,0);
    }
    for(const [mutate,code] of [
        [(o,k)=>{if(k==="status")o.status.publishing_phase.publish_status="processing";},"REEL_RECHECK_UNCONFIRMED"],
        [(o,k)=>{if(k==="status")o.status.uploading_phase.bytes_transferred=123;},"REEL_RECHECK_MISMATCH"],
        [(o,k)=>{if(k!=="status")o.from.id="999";},"REEL_RECHECK_MISMATCH"],
        [(o,k)=>{if(k!=="status")delete o.from;},"REEL_RECHECK_MISMATCH"],
        [(o,k)=>{if(k!=="status")o.description="Other campaign";},"REEL_RECHECK_MISMATCH"],
        [(o,k)=>{if(k!=="status")o.permalink_url="/reel/999/";},"REEL_RECHECK_MISMATCH"],
        [(o,k)=>{if(k==="status")o.status.publishing_phase.publish_time=new Date(now-60000).toISOString();},"REEL_RECHECK_MISMATCH"],
        [(o,k)=>{if(k==="status")o.status.publishing_phase.publish_time="invalid";},"META_INVALID_RECEIPT"]
    ]) {
        const a=fixture(),b=reader(mutate);
        await assert.rejects(service(a,b)(draft.id,job.id,founder,raw),new RegExp(code));
        assert.equal(a.rows.job.status,"NEEDS_REVIEW");assert.equal(a.rows.publications.length,0);assert.equal(a.writes,0);
    }
    const race=fixture(),raced=reader((o,k)=>{if(k!=="status")race.rows.job.status="PUBLISHED";});
    await assert.rejects(service(race,raced)(draft.id,job.id,founder,raw),/REEL_RECHECK_NOT_ELIGIBLE/);
    assert.equal(race.writes,0);assert.equal(race.rows.publications.length,0);
    const rollback=fixture();rollback.failCreate();
    await assert.rejects(service(rollback,reader())(draft.id,job.id,founder,raw),/PERSIST_FAILED/);
    assert.equal(rollback.rows.job.status,"NEEDS_REVIEW");assert.equal(rollback.rows.publications.length,0);
    console.log("PASS: Facebook Reel recheck verified existing receipt, GET only, fail-closed checks, duplicate protection and atomic rollback.");
} finally {
    globalThis.fetch=originalFetch;
    if(prev===undefined)delete process.env.BUSINESS_MAIL_FOUNDER_USER_ID;else process.env.BUSINESS_MAIL_FOUNDER_USER_ID=prev;
}
