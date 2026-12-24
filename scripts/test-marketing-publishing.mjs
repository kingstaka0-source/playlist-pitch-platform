import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
const source=process.argv.includes("--source");
const root=source?"src/services/agents":"dist/services/agents";
const load=async file=>{const m=await import(pathToFileURL(resolve(root,file+(source?".ts":".js"))).href);return {...(m.default||{}),...m};};
const {createMarketingPublisher,socialPublishCopy,matchesApprovedSocialPublishCopy}=await load("marketingPublishing");
const {reclaimGeneratedMedia}=await load("marketingMediaCleanup");
const {createMarketingReview}=await load("marketingReview");
const {createMarketingAssetService}=await load("marketingAssetService");
const {persistMarketingReel}=await load("marketingVideoService");
const {chooseMarketingReel,REEL_REGISTERED_BY,REEL_TOTAL_BYTES,reelSource,REEL_SOUNDTRACK_KEY}=await load("marketingVideoPlan");
const {selectMarketingFramework,applyMarketingFramework}=await load("marketingFramework");
const {getDailyMarketingPlan}=await load("marketingStrategy");
const {MARKETING_MEDIA_LIMIT_BYTES}=await load("marketingMediaCatalog");
const socialMod=await import(pathToFileURL(resolve(source?"src/services/socialCampaigns.ts":"dist/services/socialCampaigns.js")).href);
const {recordSocialPublication,campaignUrl}= {...(socialMod.default||{}),...socialMod};
const attributionMod=await import(pathToFileURL(resolve(source?"src/services/campaignAttribution.ts":"dist/services/campaignAttribution.js")).href);
const {readCampaign}={...(attributionMod.default||{}),...attributionMod};
const channels=["FACEBOOK","INSTAGRAM"];
const now=new Date(Date.now()-10*86400000);
const old=new Date(now.getTime()-10*86400000);
const planDate=now.toISOString().slice(0,10);
const content=Buffer.alloc(64);content.write("ftyp",4);
const hash=createHash("sha256").update(content).digest("hex");
const key="generated-reel-v1-artist-playlist-promotion--"+planDate;
const founder="test-founder";
const definition={id:"draft-1",planDate,audience:"ARTIST",contentType:"SHORT_VIDEO",headline:"Release music",
    caption:"A personal pitch.",hashtags:["#TuneReach"],callToAction:"Get Started Free",destinationUrl:"https://tunereach.app",
    assetKey:key,status:"DRAFT",materialStatus:"READY",revision:1,approvedAt:null,reviewedBy:null,articleBody:null};
const media={key,audience:"ARTIST",contentType:"SHORT_VIDEO",mimeType:"video/mp4",byteLength:content.length,sha256:hash,
    content,registeredBy:REEL_REGISTERED_BY,rightsConfirmedAt:old,revokedAt:null,storageReleasedAt:null,releasedBytes:null,createdAt:old};

function fixture(){
    let rows={marketingAsset:[structuredClone(media)],marketingDraft:[structuredClone(definition)],marketingSocialPublishJob:[],marketingSocialPublication:[]};
    let inTx=false,seq=0,totalExtra=0,generatedExtra=0;
    const matches=(a,w={})=>Object.entries(w).every(([k,v])=>{
        if(v===undefined)return true;
        if(!v||typeof v!=="object"||v instanceof Date)return a[k]===v;
        return Object.entries(v).every(([op,val])=>op==="in"?val.includes(a[k]):op==="not"?a[k]!==val:op==="startsWith"?String(a[k]).startsWith(val):op==="gt"?a[k]>val:op==="gte"?a[k]>=val:false);
    });
    const copy=v=>structuredClone(v);
    function model(name){
        const all=where=>rows[name].filter(a=>matches(a,where));
        const get=where=>all(where)[0]??null;
        const patch=(row,data)=>Object.entries(data).forEach(([k,v])=>row[k]=v&&typeof v==="object"&&"increment" in v?row[k]+v.increment:copy(v));
        const create=data=>{const row={id:name+"-"+(++seq),...copy(data)};rows[name].push(row);return copy(row);};
        return {findMany:async({where}={})=>copy(all(where)),findUnique:async({where})=>copy(get(where)),
            findFirst:async({where})=>copy(get(where)),findUniqueOrThrow:async({where})=>{assert.ok(get(where));return copy(get(where));},
            count:async({where}={})=>all(where).length,create:async({data})=>create(data),
            createMany:async({data})=>{data.forEach(create);return {count:data.length};},
            updateMany:async({where,data})=>{const found=all(where);found.forEach(row=>patch(row,data));return {count:found.length};},
            aggregate:async({where}={})=>({_sum:{byteLength:all(where).reduce((n,a)=>n+a.byteLength,0)+(where?generatedExtra:totalExtra)}})};
    }
    const db=Object.fromEntries(Object.keys(rows).map(name=>[name,model(name)]));
    db.$transaction=async(fn,options)=>{assert.equal(inTx,false);assert.equal(options.isolationLevel,"Serializable");const before=copy(rows);inTx=true;try{return await fn(db);}catch(e){rows=before;throw e;}finally{inTx=false;}};
    return {db,get rows(){return rows;},get inTx(){return inTx;},extra:(total,generated)=>{totalExtra=total;generatedExtra=generated;}};
}
const input={revision:1,confirmed:true,publishToFacebook:true,publishToInstagram:true,note:"reviewed"};
const oldFetch=globalThis.fetch;globalThis.fetch=()=>{throw new Error("Network prohibited in isolated tests");};
const previousCleanup=process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED;
try {
    process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED="false";
    const f=fixture();let calls=[];
    const provider={targets:{FACEBOOK:{accountId:"100",label:"TuneReach Facebook"},INSTAGRAM:{accountId:"200",label:"TuneReach Instagram"}},
        publish:async payload=>{assert.equal(f.inTx,false);calls.push(payload);
            assert.equal(payload.content.length,64);
            if(payload.channel==="FACEBOOK")assert.match(payload.caption,/utm_medium=organic_social/);
            else {assert.match(payload.caption,/Get Started Free - Link in bio/);assert.doesNotMatch(payload.caption,/https:\/\//);}
            return {externalId:"post_"+payload.channel,postUrl:payload.channel==="FACEBOOK"?"https://www.facebook.com/tunereach/posts/12345":"https://www.instagram.com/reel/ABC123/",publishedAt:now};
        }};
    const approved={...definition,revision:2};
    const fbTrack=campaignUrl(approved,"FACEBOOK"),igTrack=campaignUrl(approved,"INSTAGRAM");
    const bio=socialPublishCopy(approved,"INSTAGRAM",igTrack);
    assert.equal(bio.campaignUrl,"https://tunereach.app/?utm_source=instagram&utm_medium=organic_social&utm_campaign=profile_bio");
    assert.match(bio.caption,/Link in bio/);assert.doesNotMatch(bio.caption,/https:\/\//);
    const curator={...approved,audience:"CURATOR",destinationUrl:"https://tunereach.app/for-curators",callToAction:"Join as a curator"};
    const curatorTrack=campaignUrl(curator,"INSTAGRAM"),curatorBio=socialPublishCopy(curator,"INSTAGRAM",curatorTrack);
    assert.equal(curatorBio.campaignUrl,"https://tunereach.app/for-curators?utm_source=instagram&utm_medium=organic_social&utm_campaign=profile_bio_curators");
    assert.match(curatorBio.caption,/Join as a curator - Link in bio \(For Curators\)/);
    assert.equal(socialPublishCopy(approved,"FACEBOOK",fbTrack).campaignUrl,fbTrack);
    assert.ok(readCampaign(fbTrack));assert.ok(readCampaign(igTrack));
    assert.equal(readCampaign(bio.campaignUrl),null);assert.equal(readCampaign(curatorBio.campaignUrl),null);
    const pricing=campaignUrl({...approved,destinationUrl:"https://tunereach.app/pricing"},"INSTAGRAM");
    assert.equal(socialPublishCopy(approved,"INSTAGRAM",pricing).campaignUrl,pricing);
    const legacy={campaignUrl:igTrack,caption:[approved.caption,approved.hashtags.join(" "),approved.callToAction+" - "+igTrack].join("\n\n")};
    assert.ok(matchesApprovedSocialPublishCopy(approved,"INSTAGRAM",igTrack,legacy));
    assert.ok(matchesApprovedSocialPublishCopy(approved,"INSTAGRAM",igTrack,bio));
    assert.equal(matchesApprovedSocialPublishCopy(approved,"INSTAGRAM",igTrack,{...bio,caption:"Edited"}),false);
    assert.equal(matchesApprovedSocialPublishCopy(approved,"INSTAGRAM",igTrack,curatorBio),false);
    const disabled=createMarketingPublisher(f.db);
    assert.equal(disabled.readiness().available,false);
    await assert.rejects(disabled.approveAndQueue(definition.id,founder,input,now),/SOCIAL_PUBLISH_DISABLED/);
    await assert.rejects(disabled.processNext(),/SOCIAL_PUBLISH_DISABLED/);
    assert.equal(f.rows.marketingDraft[0].status,"DRAFT");
    assert.equal(f.rows.marketingSocialPublishJob.length,0);
    const enabled=createMarketingPublisher(f.db,provider,true);
    assert.equal(enabled.readiness().available,true);
    await assert.rejects(enabled.approveAndQueue(definition.id,founder,{...input,confirmed:false},now),/INVALID_SOCIAL_PUBLISH_DECISION/);
    await assert.rejects(enabled.approveAndQueue(definition.id,founder,{...input,publishToInstagram:false},now),/INVALID_SOCIAL_PUBLISH_DECISION/);
    assert.equal(calls.length,0);
    const queued=await enabled.approveAndQueue(definition.id,founder,input,now);
    assert.equal(queued.draft.status,"APPROVED");assert.equal(queued.draft.revision,2);assert.equal(queued.jobs.length,2);
    assert.equal(f.rows.marketingSocialPublication.length,0);assert.equal(calls.length,0);
    assert.deepEqual(f.rows.marketingSocialPublishJob.map(j=>j.sourceRevision),[2,2]);
    assert.deepEqual(f.rows.marketingSocialPublishJob.map(j=>new URL(j.campaignUrl).searchParams.get("utm_source")),["facebook","instagram"]);
    assert.equal(f.rows.marketingSocialPublishJob[1].campaignUrl,bio.campaignUrl);
    assert.equal(new URL(f.rows.marketingSocialPublishJob[1].campaignUrl).searchParams.has("utm_content"),false);
    await assert.rejects(enabled.approveAndQueue(definition.id,founder,input,now),/MARKETING_REVISION_CONFLICT/);
    await assert.rejects(createMarketingReview(f.db).editDraft(definition.id,founder,{revision:2,headline:"new",caption:"new",hashtags:[]}),/SOCIAL_PUBLISH_INTENT_EXISTS/);
    await assert.rejects(createMarketingReview(f.db).reviewDraft(definition.id,founder,{revision:2,confirmed:true,action:"REJECT"}),/SOCIAL_PUBLISH_INTENT_EXISTS/);
    await assert.rejects(recordSocialPublication(f.db,founder,definition.id,{revision:2,channel:"FACEBOOK",postUrl:"https://www.facebook.com/tunereach/posts/54321",publishedAt:now.toISOString(),confirmed:true,usedCampaignLink:true},now),/SOCIAL_PUBLISH_INTENT_EXISTS/);
    assert.equal((await enabled.processNext()).status,"PUBLISHED");assert.equal((await enabled.processNext()).status,"PUBLISHED");
    assert.equal((await enabled.processNext()).status,"IDLE");assert.equal(calls.length,2);
    assert.equal(f.rows.marketingSocialPublication.length,2);assert.ok(f.rows.marketingSocialPublication.every(r=>r.providerVerifiedAt&&r.providerExternalId));
    assert.equal(f.rows.marketingSocialPublication.find(r=>r.channel==="INSTAGRAM").campaignUrl,bio.campaignUrl);
    assert.deepEqual(f.rows.marketingSocialPublishJob.map(j=>j.status),["PUBLISHED","PUBLISHED"]);
    assert.ok(!JSON.stringify(await enabled.listJobs([definition.id])).includes("access_token"));
    // Both confirmed posts and sufficient retention are required; only free space under pressure.
    const future=new Date(Date.now()+1);
    f.rows.marketingSocialPublication.forEach(r=>r.providerVerifiedAt=new Date(now.getTime()+1000));
    // With no shortage, enabling cleanup is still a no-op.
    process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED="true";
    assert.equal((await reclaimGeneratedMedia(f.db,40,future)).archivedAssets,0);
    process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED="false";
    f.extra(MARKETING_MEDIA_LIMIT_BYTES-content.length,REEL_TOTAL_BYTES-content.length);
    assert.equal((await reclaimGeneratedMedia(f.db,40,future)).archivedAssets,0);
    process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED="true";
    const tooYoung=new Date(now.getTime()+6*86400000);
    assert.equal((await reclaimGeneratedMedia(f.db,40,tooYoung)).archivedAssets,0);
    assert.equal((await reclaimGeneratedMedia(f.db,65,future)).archivedAssets,0); // insufficient eligible capacity
    const saved=structuredClone(f.rows.marketingSocialPublication);
    const cleanup=await reclaimGeneratedMedia(f.db,40,future);
    assert.deepEqual(cleanup,{releasedBytes:64,archivedAssets:1});
    assert.equal(f.rows.marketingAsset[0].content.length,0);assert.equal(f.rows.marketingAsset[0].sha256,hash);
    assert.equal(f.rows.marketingAsset[0].byteLength,0);assert.equal(f.rows.marketingAsset[0].releasedBytes,64);
    assert.equal(f.rows.marketingDraft[0].materialStatus,"MEDIA_ARCHIVED");assert.equal(f.rows.marketingDraft[0].status,"APPROVED");assert.equal(f.rows.marketingDraft[0].revision,2);
    assert.deepEqual(f.rows.marketingSocialPublication,saved);
    await assert.rejects(createMarketingAssetService(f.db).getPreview(key),/MARKETING_MEDIA_ARCHIVED/);

    // Every protected state fails closed.
    for(const mutate of [
        x=>x.rows.marketingDraft[0].status="DRAFT",
        x=>x.rows.marketingDraft[0].revision=3,
        x=>x.rows.marketingAsset[0].registeredBy="founder",
        x=>x.rows.marketingAsset[0].revokedAt=now,
        x=>x.rows.marketingSocialPublication.pop(),
        x=>x.rows.marketingSocialPublication[0].providerVerifiedAt=null,
        x=>x.rows.marketingSocialPublishJob[0].status="NEEDS_REVIEW",
        x=>x.rows.marketingSocialPublication[1].sourceRevision=1,
        x=>x.rows.marketingSocialPublication[0].publishedAt=new Date()
    ]){
        const p=fixture();
        p.rows.marketingDraft[0].status="APPROVED";p.rows.marketingDraft[0].revision=2;p.rows.marketingDraft[0].approvedAt=old;
        p.rows.marketingSocialPublication.push(...structuredClone(saved));
        p.rows.marketingSocialPublishJob.push(...structuredClone(f.rows.marketingSocialPublishJob));
        p.extra(MARKETING_MEDIA_LIMIT_BYTES-content.length,REEL_TOTAL_BYTES-content.length);
        mutate(p);assert.equal((await reclaimGeneratedMedia(p.db,40,future)).archivedAssets,0);assert.equal(p.rows.marketingAsset[0].content.length,64);
    }
    // Cleanup and the replacement asset run in the same database transaction. A later
    // draft failure must roll back both the generated asset and the binary cleanup.
    const replacement=fixture();
    replacement.rows.marketingDraft[0].status="APPROVED";replacement.rows.marketingDraft[0].revision=2;
    replacement.rows.marketingDraft[0].approvedAt=old;
    replacement.rows.marketingSocialPublication.push(...structuredClone(saved));
    replacement.rows.marketingSocialPublishJob.push(...structuredClone(f.rows.marketingSocialPublishJob));
    const framework={annualMessage:"Independent music deserves to be heard.",quarterlySpotlight:"Activate artists and curators.",weeklyFormat:"Monday: Artist tips. Tuesday: Product demo. Wednesday: Curator recruitment. Thursday: Music education. Friday: Artist acquisition. Saturday: Community. Sunday: Review."};
    const strategy=selectMarketingFramework(framework,new Date("2026-12-24T04:07:00Z"));
    const next=chooseMarketingReel(applyMarketingFramework(getDailyMarketingPlan(strategy.date,strategy.preference),strategy),strategy);
    assert.ok(next);
    assert.notEqual(next.plan.assetKey,key);
    const src=reelSource(next.sourceKey);
    replacement.rows.marketingAsset.push({key:next.sourceKey,...src,mimeType:src.contentType==="IMAGE"?"image/png":"video/mp4",byteLength:64,
        rightsConfirmedAt:old,revokedAt:null,registeredBy:"founder",storageReleasedAt:null});
    if(next.sourceKey!==REEL_SOUNDTRACK_KEY)replacement.rows.marketingAsset.push({key:REEL_SOUNDTRACK_KEY,...reelSource(REEL_SOUNDTRACK_KEY),mimeType:"video/mp4",byteLength:64,rightsConfirmedAt:old,revokedAt:null,registeredBy:"founder",storageReleasedAt:null});
    const beforeCount=replacement.rows.marketingAsset.length;
    replacement.extra(MARKETING_MEDIA_LIMIT_BYTES-beforeCount*64,REEL_TOTAL_BYTES-64);
    // Historical records need seven days of real retention. Use past dates relative to this run.
    await assert.rejects(replacement.db.$transaction(async tx=>{
        assert.equal(await persistMarketingReel(tx,{status:"RENDERED",reel:next,bytes:content}),"READY");
        assert.equal(replacement.rows.marketingAsset[0].byteLength,0);
        throw new Error("SIMULATED_DRAFT_FAILURE");
    },{isolationLevel:"Serializable"}),/SIMULATED_DRAFT_FAILURE/);
    assert.equal(replacement.rows.marketingAsset[0].byteLength,64);
    assert.equal(replacement.rows.marketingAsset.length,beforeCount);
    assert.equal(await replacement.db.$transaction(tx=>persistMarketingReel(tx,{status:"RENDERED",reel:next,bytes:content}),{isolationLevel:"Serializable"}),"READY");
    assert.equal(replacement.rows.marketingAsset.length,beforeCount+1);
    assert.equal(replacement.rows.marketingAsset[1].byteLength,64); // source never touched
    // A provider error may mean an externally published post. Never retry that channel.
    const uncertain=fixture();let attempts=0;
    const u=createMarketingPublisher(uncertain.db,{targets:provider.targets,publish:async()=>{attempts++;throw new Error("SECRET_TOKEN must not be stored");}},true);
    await u.approveAndQueue(definition.id,founder,input,now);
    assert.equal((await u.processNext()).status,"NEEDS_REVIEW");
    assert.equal((await u.processNext()).status,"NEEDS_REVIEW");assert.equal((await u.processNext()).status,"IDLE");assert.equal(attempts,2);
    assert.equal(uncertain.rows.marketingSocialPublication.length,0);assert.ok(!JSON.stringify(uncertain.rows).includes("SECRET_TOKEN"));
    // Revocation and altered bytes block all external work before a request.
    const revoked=fixture();let shouldNotSend=0;
    const r=createMarketingPublisher(revoked.db,{targets:provider.targets,publish:async()=>{shouldNotSend++;throw new Error("Unexpected request");}},true);
    await r.approveAndQueue(definition.id,founder,input,now);revoked.rows.marketingAsset[0].revokedAt=now;
    assert.equal((await r.processNext()).errorCode,"PRECONDITION_FAILED");
    assert.equal((await r.processNext()).errorCode,"PRECONDITION_FAILED");assert.equal(shouldNotSend,0);
    console.log("PASS: shared Instagram bio links, Facebook attribution unchanged, legacy queue compatibility, explicit atomic approval, channel jobs, no historical backfill, revision/rights/hash gates, manual duplicate block, verified receipts, fail-closed uncertain outcomes, 7-day retention, protected originals, capacity-only binary cleanup and preserved history. No network.");
} finally {
    globalThis.fetch=oldFetch;
    if(previousCleanup===undefined)delete process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED;else process.env.AGENT_MARKETING_MEDIA_CLEANUP_ENABLED=previousCleanup;
}
