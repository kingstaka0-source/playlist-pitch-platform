import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
// No environment credentials, database connection, publishing or network use.
const sourceMode=process.argv.includes("--source");
const moduleRoot=sourceMode?"src/services/agents":"dist/services/agents";
const load=async file=>{const m=await import(pathToFileURL(resolve(moduleRoot,file+(sourceMode?".ts":".js"))).href);return {...(m.default||{}),...m};};
const {chooseMarketingReel,reelSource,parseGeneratedReelKey,reelSourcePrefix,REEL_MAX_BYTES,REEL_TOTAL_BYTES,REEL_REGISTERED_BY,REEL_SOUNDTRACK_KEY}=await load("marketingVideoPlan");
const {selectMarketingFramework,applyMarketingFramework}=await load("marketingFramework");
const {getDailyMarketingPlan}=await load("marketingStrategy");
const {createMarketingAgent}=await load("marketingAgent");
const {createMarketingAssetService,isMarketingAssetReady}=await load("marketingAssetService");
const {createMarketingReview}=await load("marketingReview");
const {prepareMarketingReel,persistMarketingReel}=await load("marketingVideoService");
const {MARKETING_MEDIA_LIMIT_BYTES,PREMIUM_VISUAL_KEY,getMarketingMediaDefinition}=await load("marketingMediaCatalog");
const {renderMarketingVideo}=await load("marketingVideoRenderer");
const framework={annualMessage:"Independent music deserves to be heard. PRIVATE_FINANCES",quarterlySpotlight:"Q1 2027: Activate artists and curators. PRIVATE_TARGET",weeklyFormat:"Monday: Artist tips. Tuesday: Product demo. Wednesday: Curator recruitment. Thursday: Music education. Friday: Artist acquisition. Saturday: Community. Sunday: Review."};
const day=d=>new Date(`2026-12-${d}T04:07:00Z`);
function reelFor(d,f=framework){const s=selectMarketingFramework(f,day(d)),p=applyMarketingFramework(getDailyMarketingPlan(s.date,s.preference),s);return chooseMarketingReel(p,s);}
assert.deepEqual([21,22,23,24,25,26,27].map(d=>!!reelFor(d)),[true,true,false,true,true,false,false]);
for(const d of [21,22,24,25]){
    const r=reelFor(d);assert.equal(r.plan.contentType,"SHORT_VIDEO");assert.equal(r.plan.publishingAllowed,false);assert.equal(reelSource(r.sourceKey).audience,r.plan.audience);
    assert.deepEqual(parseGeneratedReelKey(r.plan.assetKey),{sourceKey:r.sourceKey,date:r.plan.date,audience:r.plan.audience});
    assert.ok(!JSON.stringify(r).includes("PRIVATE_"));assert.equal(r.plan.destinationUrl,r.plan.audience==="ARTIST"?"https://tunereach.app":"https://tunereach.app/for-curators");
}
assert.equal(reelSource(reelFor(22).sourceKey).contentType,"SHORT_VIDEO");
assert.equal(reelFor(21).sourceKey,PREMIUM_VISUAL_KEY);
assert.equal(reelFor(22).sourceKey,PREMIUM_VISUAL_KEY);
assert.equal(reelFor(25).sourceKey,PREMIUM_VISUAL_KEY);
assert.equal(getMarketingMediaDefinition(PREMIUM_VISUAL_KEY).sourceOnly,true);
assert.equal(parseGeneratedReelKey("generated-reel-v1-artist-independent-music--2026-12-25").sourceKey,"artist-independent-music");

assert.equal(reelFor(22,{...framework,quarterlySpotlight:"Q1 2027: Recruit curators"}).plan.audience,"CURATOR");
assert.equal(parseGeneratedReelKey("generated-reel-v1-../../secret--2026-12-22"),null);
assert.equal(reelSource("constructor"),null);
// Fake MP4 header is ONLY for service/data-flow unit tests. Real render tests below use exact source master files.
const fakeMp4=Buffer.alloc(64);fakeMp4.write("ftyp",4);
const meta=r=>({key:r.sourceKey,...reelSource(r.sourceKey),mimeType:reelSource(r.sourceKey).contentType==="IMAGE"?"image/png":"video/mp4",byteLength:64,rightsConfirmedAt:new Date("2026-12-16T12:00:00Z"),revokedAt:null,storageReleasedAt:null,registeredBy:"founder",createdAt:new Date(),content:Buffer.alloc(64)});
function fixture(){
    const assets=new Map(),drafts=new Map(),runs=[];
    let totalExtra=0,generatedExtra=0,transaction=false;
    const matches=(a,w)=>!w||Object.entries(w).every(([k,v])=>v===undefined||typeof v!=="object"||v===null?a[k]===v: v.in?v.in.includes(a[k]):v.startsWith?String(a[k]).startsWith(v.startsWith):v.not!==undefined?a[k]!==v.not:true);
    const marketingAsset={findUnique:async({where})=>assets.get(where.key)??null,findMany:async({where}={})=>[...assets.values()].filter(a=>matches(a,where)),
        aggregate:async({where})=>({_sum:{byteLength:[...assets.values()].filter(a=>matches(a,where)).reduce((n,a)=>n+a.byteLength,0)+(where?generatedExtra:totalExtra)}}),
        create:async({data})=>{assert.equal(transaction,true);assert.ok(!assets.has(data.key));const a={...data,revokedAt:null,createdAt:new Date()};assets.set(data.key,a);return a;},
        update:async({where,data})=>{assert.equal(transaction,true);Object.assign(assets.get(where.key),data);return assets.get(where.key);},
        updateMany:async({where,data})=>{assert.equal(transaction,true);let count=0;for(const a of assets.values())if(matches(a,where)){Object.assign(a,data);count++;}return {count};}};
    const update=(a,data)=>{for(const [k,v] of Object.entries(data))a[k]=v&&typeof v==="object"&&"increment" in v?a[k]+v.increment:v;};
    const marketingDraft={findFirst:async({where})=>[...drafts.values()].find(d=>matches(d,where))??null,findMany:async()=>[...drafts.values()],count:async()=>drafts.size,
        createMany:async({data,skipDuplicates})=>{assert.equal(transaction,true);assert.equal(skipDuplicates,true);const d=data[0];assert.equal(d.status,"DRAFT");if(drafts.has(d.generationKey))return {count:0};drafts.set(d.generationKey,{id:"d-"+drafts.size,revision:1,approvedAt:null,...d});return {count:1};},
        findUnique:async({where})=>[...drafts.values()].find(d=>matches(d,where))??null,findUniqueOrThrow:async({where})=>{const d=[...drafts.values()].find(d=>matches(d,where));assert.ok(d);return d;},
        updateMany:async({where,data})=>{assert.equal(transaction,true);let count=0;for(const d of drafts.values())if(matches(d,where)){update(d,data);count++;}return {count};}};
    const db={marketingAsset,marketingDraft,marketingCampaignFramework:{findUnique:async()=>framework},agentRun:{create:async({data})=>{assert.equal(transaction,true);runs.push(data);}},
        $transaction:async(work,opts)=>{assert.equal(transaction,false);if(Array.isArray(work))return Promise.all(work);transaction=true;try{return await work(db);}finally{transaction=false;}},
        marketingCampaignVisit:{count:async()=>0},marketingSocialPublication:{count:async()=>0},marketingSocialPublishJob:{count:async()=>0}};
    return {db,assets,drafts,runs,inside:()=>transaction,setExtra:(a,b)=>{totalExtra=a;generatedExtra=b;}};
}
const f=fixture(),r=reelFor(21);f.assets.set(r.sourceKey,meta(r));
assert.equal(isMarketingAssetReady(meta(r),{assetKey:r.sourceKey,audience:"ARTIST",contentType:"SHORT_VIDEO"}),false);
await assert.rejects(createMarketingAssetService(f.db).registerAsset(PREMIUM_VISUAL_KEY,fakeMp4,"founder",true),/MARKETING_MEDIA_INVALID/);

const soundMeta=()=>meta({sourceKey:REEL_SOUNDTRACK_KEY});
const prepared={status:"RENDERED",reel:r,bytes:fakeMp4};
assert.equal(await f.db.$transaction(tx=>persistMarketingReel(tx,prepared)),"SOUNDTRACK_NOT_APPROVED");
f.assets.set(REEL_SOUNDTRACK_KEY,soundMeta());
let calls=0;
assert.equal((await prepareMarketingReel(f.db,r,async()=>{calls++;return fakeMp4;})).status,"SOURCE_NOT_APPROVED");assert.equal(calls,0); // spoofed hash, not real source bytes
f.setExtra(MARKETING_MEDIA_LIMIT_BYTES,0);assert.equal((await prepareMarketingReel(f.db,r,async()=>fakeMp4)).status,"CAPACITY_REACHED");f.setExtra(0,REEL_TOTAL_BYTES);
assert.equal((await f.db.$transaction(tx=>persistMarketingReel(tx,{status:"RENDERED",reel:r,bytes:fakeMp4}))).toString(),"CAPACITY_REACHED");
f.setExtra(0,0);
assert.equal(await f.db.$transaction(tx=>persistMarketingReel(tx,prepared)),"READY");
assert.equal(await f.db.$transaction(tx=>persistMarketingReel(tx,prepared)),"ASSET_CONFLICT");
const generated=f.assets.get(r.plan.assetKey);assert.equal(generated.registeredBy,REEL_REGISTERED_BY);assert.equal(generated.rightsConfirmedAt.getTime(),f.assets.get(r.sourceKey).rightsConfirmedAt.getTime());
assert.equal((await createMarketingAssetService(f.db).listAssets()).assets.find(a=>a.key===generated.key).registered.key,generated.key);
await assert.rejects(createMarketingAssetService(f.db).registerAsset(generated.key,fakeMp4,"founder",true),/MARKETING_MEDIA_UNKNOWN/);
const draft={id:"generated",generationKey:"daily:2026-12-21",planDate:r.plan.date,audience:r.plan.audience,contentType:"SHORT_VIDEO",assetKey:generated.key,materialStatus:"READY",status:"DRAFT",revision:1};f.drafts.set(draft.generationKey,draft);
await createMarketingReview(f.db).reviewDraft(draft.id,"founder",{revision:1,confirmed:true,action:"APPROVE"});assert.equal(draft.status,"APPROVED");
await createMarketingAssetService(f.db).revokeAsset(r.sourceKey,"founder");assert.ok(generated.revokedAt);assert.equal(draft.status,"DRAFT");assert.equal(draft.materialStatus,"NEEDS_ASSET");assert.equal(draft.approvedAt,null);
await assert.rejects(createMarketingAssetService(f.db).getPreview(generated.key),/MARKETING_MEDIA_REVOKED/);
await assert.rejects(createMarketingReview(f.db).reviewDraft(draft.id,"founder",{revision:draft.revision,confirmed:true,action:"APPROVE"}),/MARKETING_CONTENT_NOT_READY/);
assert.equal(await f.db.$transaction(tx=>persistMarketingReel(tx,prepared)),"SOURCE_NOT_APPROVED");
// Shared soundtrack revocation blocks descendants of unrelated visual sources.
const shared=fixture();
shared.assets.set(r.sourceKey,meta(r));shared.assets.set(REEL_SOUNDTRACK_KEY,soundMeta());
assert.equal(await shared.db.$transaction(tx=>persistMarketingReel(tx,prepared)),"READY");
const sharedDraft={...draft,status:"APPROVED",materialStatus:"READY",approvedAt:new Date(),revision:2};
shared.drafts.set(sharedDraft.generationKey,sharedDraft);
await createMarketingAssetService(shared.db).revokeAsset(REEL_SOUNDTRACK_KEY,"founder");
assert.ok(shared.assets.get(r.plan.assetKey).revokedAt);
assert.equal(shared.assets.get(r.sourceKey).revokedAt,null);
assert.equal(sharedDraft.materialStatus,"NEEDS_ASSET");assert.equal(sharedDraft.status,"DRAFT");
assert.equal(await shared.db.$transaction(tx=>persistMarketingReel(tx,prepared)),"SOUNDTRACK_NOT_APPROVED");
const previous={video:process.env.AGENT_MARKETING_VIDEO_ENABLED,seo:process.env.AGENT_SEO_ENABLED};
const oldFetch=globalThis.fetch; globalThis.fetch=()=>{throw new Error("Unexpected network call");};
try{
    process.env.AGENT_MARKETING_VIDEO_ENABLED="true";process.env.AGENT_SEO_ENABLED="false";
    const fallback=fixture();
    const agent=createMarketingAgent(fallback.db,async()=>{throw new Error("Unexpected render");});
    const bad=await agent.prepareDailyDraft(day(21));assert.equal(bad.video.status,"SOURCE_NOT_APPROVED");assert.equal(bad.contentType,"IMAGE");assert.equal(fallback.assets.size,0);
    const education=await agent.prepareDailyDraft(day(24));assert.equal(education.contentType,"SEO_ARTICLE");assert.equal(education.materialStatus,"READY");
    // Optional real source masters (not distributed in the code repository).
    const mediaDir=process.env.TUNEREACH_VIDEO_TEST_MEDIA_DIR;
    if(mediaDir){
        const e=fixture();let rendered=0;
        for(const d of [21,22,24,25]){const rr=reelFor(d);const def=reelSource(rr.sourceKey);const content=await readFile(resolve(mediaDir,rr.sourceKey+(def.contentType==="IMAGE"?".png":".mp4")));assert.equal(createHash("sha256").update(content).digest("hex"),def.sha256);e.assets.set(rr.sourceKey,{...meta(rr),byteLength:content.length,content});}
        const audio=await readFile(resolve(mediaDir,REEL_SOUNDTRACK_KEY+".mp4"));
        assert.equal(createHash("sha256").update(audio).digest("hex"),reelSource(REEL_SOUNDTRACK_KEY).sha256);
        e.assets.set(REEL_SOUNDTRACK_KEY,{...soundMeta(),byteLength:audio.length,content:audio});
        const agent=createMarketingAgent(e.db,async(reel,original,soundtrack)=>{assert.equal(e.inside(),false);assert.ok(soundtrack.equals(audio));rendered++;return await renderMarketingVideo(reel,original,soundtrack);});
        for(const d of [21,22,24,25]){const report=await agent.prepareDailyDraft(day(d));assert.equal(report.video.status,"READY");assert.equal(report.materialStatus,"READY");assert.equal(report.contentType,"SHORT_VIDEO");assert.equal(report.postsPublished,0);assert.equal(report.emailsSent,0);assert.equal(report.apiRequests,0);assert.ok(report.video.bytes<=REEL_MAX_BYTES);assert.equal(e.runs.at(-1).databaseWrites,3);}
        assert.equal(rendered,4);const again=await agent.prepareDailyDraft(day(21));assert.equal(again.status,"ALREADY_EXISTS");assert.equal(rendered,4);
        assert.equal(e.drafts.size,4);assert.ok([...e.drafts.values()].every(d=>d.status==="DRAFT"));
        const failure=fixture();failure.assets.set(r.sourceKey,e.assets.get(r.sourceKey));failure.assets.set(REEL_SOUNDTRACK_KEY,{...e.assets.get(REEL_SOUNDTRACK_KEY)});const fail=await createMarketingAgent(failure.db,async()=>{throw new Error("Missing FFmpeg");}).prepareDailyDraft(day(21));assert.equal(fail.video.status,"RENDER_FAILED");assert.equal(failure.assets.size,2);assert.equal(fail.contentType,"IMAGE");
        const race=fixture();race.assets.set(r.sourceKey,{...e.assets.get(r.sourceKey)});
        for(const invalid of [null,{...e.assets.get(REEL_SOUNDTRACK_KEY),revokedAt:new Date()}, {...e.assets.get(REEL_SOUNDTRACK_KEY),content:Buffer.alloc(audio.length)}, {...e.assets.get(REEL_SOUNDTRACK_KEY),storageReleasedAt:new Date()}]){
            if(invalid)race.assets.set(REEL_SOUNDTRACK_KEY,invalid);else race.assets.delete(REEL_SOUNDTRACK_KEY);
            assert.equal((await prepareMarketingReel(race.db,r,async()=>{throw new Error("Must not render");})).status,"SOUNDTRACK_NOT_APPROVED");
        }
        race.assets.set(REEL_SOUNDTRACK_KEY,{...e.assets.get(REEL_SOUNDTRACK_KEY)});
        const revokedDuringRender=await createMarketingAgent(race.db,async()=>{race.assets.get(REEL_SOUNDTRACK_KEY).revokedAt=new Date();return fakeMp4;}).prepareDailyDraft(day(21));assert.equal(revokedDuringRender.video.status,"SOUNDTRACK_NOT_APPROVED");assert.equal(race.assets.size,2);
        await assert.rejects(renderMarketingVideo(r,e.assets.get(r.sourceKey).content,Buffer.alloc(64)),/VIDEO_SOUNDTRACK_NOT_REVIEWED/);
        // Render matching, pitch and library variants, plus a separate curator motion poster;
        // the routine above covers the four normal daily slots incl. education.
        const previewDir=process.env.TUNEREACH_VIDEO_TEST_PREVIEW_DIR;
        if(previewDir) {
            const {writeFile,mkdir}=await import("node:fs/promises");
            await mkdir(previewDir,{recursive:true});
            const sample=await renderMarketingVideo(reelFor(25),e.assets.get(PREMIUM_VISUAL_KEY).content,audio);
            await writeFile(resolve(previewDir,"artist-acquisition.mp4"),sample);
            const c=reelFor(22,{...framework,quarterlySpotlight:"Q1 2027: Recruit curators"});
            const cd=reelSource(c.sourceKey);
            const art=await readFile(resolve(mediaDir,c.sourceKey+".png"));
            assert.equal(createHash("sha256").update(art).digest("hex"),cd.sha256);
            await writeFile(resolve(previewDir,"curator.mp4"),await renderMarketingVideo(c,art,audio));
        }
        console.log("PASS: real premium Reel renders, approved soundtrack, atomic writes, no repeats, fallback and rights revocation.");
    }else console.log("INFO: real source rendering is tested separately; this run uses isolated data-flow tests only.");
}finally{
    if(previous.video===undefined)delete process.env.AGENT_MARKETING_VIDEO_ENABLED;else process.env.AGENT_MARKETING_VIDEO_ENABLED=previous.video;
    if(previous.seo===undefined)delete process.env.AGENT_SEO_ENABLED;else process.env.AGENT_SEO_ENABLED=previous.seo;
    globalThis.fetch=oldFetch;
}
console.log("PASS: schedule, bounded output, private template text, visual and shared soundtrack hashes and rights, capacity, immutable generated media, manual approval and revocation.");
