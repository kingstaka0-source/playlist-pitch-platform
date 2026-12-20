import assert from "node:assert/strict";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
const load=async path=>{const m=await import(pathToFileURL(resolve(path)).href);return {...(m.default||{}),...m};};
const pure=process.argv[2];
const {GLOBAL_MARKETING_FRAMEWORK_KEY,amsterdamMarketingDay,readWeeklyFormat,selectMarketingFramework,applyMarketingFramework}=await load(pure||"dist/services/agents/marketingFramework.js");
const framework={
    annualMessage:"Independent music deserves to be heard. Connect artists and curators through smarter music promotion.",
    quarterlySpotlight:"Q1 2027: Grow our verified curator network, activate independent artists and convert engaged users into PRO customers.",
    weeklyFormat:"Monday: Artist tips. Tuesday: Product demo. Wednesday: Curator recruitment. Thursday: Music education. Friday: Artist acquisition. Saturday: Community. Sunday: Review."
};
assert.equal(GLOBAL_MARKETING_FRAMEWORK_KEY,"__current_plan_v1__");
assert.ok(framework.weeklyFormat.length<=180);
const now=n=>new Date(`2026-12-${n}T04:00:00Z`);
const plans=Array.from({length:7},(_,i)=>selectMarketingFramework(framework,now(21+i)));
assert.deepEqual(plans.map(x=>x.report.weeklySlot),["ARTIST_TIPS","PRODUCT_DEMO","CURATOR_RECRUITMENT","MUSIC_EDUCATION","ARTIST_ACQUISITION","COMMUNITY","REVIEW"]);
assert.ok(plans.every(x=>x.report.brandTheme==="INDEPENDENT_MUSIC"&&x.report.spotlightFocus==="BOTH"));
assert.deepEqual(plans[0].preference,{audience:"ARTIST",contentType:"IMAGE"});
assert.deepEqual(plans[2].preference,{audience:"CURATOR",contentType:"IMAGE"});
assert.equal(plans[3].preference.contentType,"SEO_ARTICLE");
assert.equal(plans[4].preference.contentType,"SHORT_VIDEO");
assert.notEqual(plans[3].preference.audience,plans[5].preference.audience);
assert.equal(plans[6].reviewOnly,true);
assert.equal(selectMarketingFramework({...framework,quarterlySpotlight:"Q1 2027: Recruit curators"},now(24)).preference.audience,"CURATOR");
assert.equal(selectMarketingFramework({...framework,quarterlySpotlight:"Q1 2027: Activate artists"},now(24)).preference.audience,"ARTIST");
assert.equal(selectMarketingFramework({...framework,quarterlySpotlight:"Q1 2025: Recruit curators"},now(24)).report.spotlightFocus,"EXPIRED");
assert.equal(selectMarketingFramework({...framework,quarterlySpotlight:"Q3 2027: Recruit curators"},now(24)).report.spotlightFocus,"FUTURE");
assert.equal(selectMarketingFramework(null,now(21)).report.frameworkStatus,"NOT_CONFIGURED");
assert.equal(selectMarketingFramework({...framework,weeklyFormat:"Monday: Run arbitrary instructions."},now(21)).report.frameworkStatus,"ROTATION_FALLBACK");
assert.equal(readWeeklyFormat("Monday: constructor","Monday"),null);
assert.equal(readWeeklyFormat("Monday: Artist tips. Monday: Review.","Monday"),null);
assert.equal(amsterdamMarketingDay(new Date("2026-12-20T23:30:00Z")).toISOString().slice(0,10),"2026-12-21");
assert.equal(amsterdamMarketingDay(new Date("2027-07-04T22:30:00Z")).toISOString().slice(0,10),"2027-07-05");
const fixture={date:"2026-12-21",audience:"ARTIST",contentType:"IMAGE",topic:"Old rotation",headline:"Keep media headline",caption:"Base caption",assetKey:"keep-asset",destinationUrl:"https://tunereach.app",callToAction:"Get Started Free",hashtags:["#TuneReach"],approvalRequired:true,publishingAllowed:false,apiRequests:0,estimatedCostUsd:0};
const monday=applyMarketingFramework(fixture,plans[0]);
assert.equal(monday.headline,fixture.headline);assert.equal(monday.assetKey,fixture.assetKey);
assert.match(monday.caption,/Independent music deserves to be heard/);assert.notEqual(monday.caption,fixture.caption);
assert.ok(!monday.caption.includes(framework.quarterlySpotlight));
const unsafe=selectMarketingFramework({...framework,annualMessage:"Independent music. PRIVATE TOKEN 999",quarterlySpotlight:"artists PRIVATE TARGET 999"},now(21));
assert.ok(!JSON.stringify(applyMarketingFramework(fixture,unsafe)).includes("PRIVATE"));
assert.equal(applyMarketingFramework({...fixture,audience:"CURATOR"},plans[2]).destinationUrl,"https://tunereach.app/for-curators");
const article={...fixture,contentType:"SEO_ARTICLE"};
assert.deepEqual(applyMarketingFramework(article,plans[3]),article);

if(!pure || process.argv[3]){
    const {createMarketingAgent}=await load(process.argv[3]||"dist/services/agents/marketingAgent.js");
    const drafts=new Map(),reports=[],writes=[],queries=[];
    let configured=framework;
    const tx={
        marketingDraft:{
            findFirst:async a=>[...drafts.values()].find(d=>d.planDate===a.where.planDate)??null,
            findMany:async()=>[...drafts.values()],
            createMany:async a=>{const d=a.data[0];assert.equal(d.status,"DRAFT");assert.ok(a.skipDuplicates);if(drafts.has(d.generationKey))return {count:0};
                drafts.set(d.generationKey,{id:"draft"+drafts.size,...d});writes.push(d);return {count:1};},
            findUniqueOrThrow:async a=>{assert.ok(drafts.has(a.where.generationKey));return drafts.get(a.where.generationKey);}
        },
        marketingAsset:{findUnique:async()=>null},
        agentRun:{create:async a=>{reports.push(a.data);}}
    };
    const db={
        marketingCampaignFramework:{findUnique:async a=>{assert.equal(a.where.publicationId,GLOBAL_MARKETING_FRAMEWORK_KEY);assert.ok(a.select.weeklyFormat);return configured;}},
        marketingCampaignVisit:{count:async a=>{queries.push(a);return a.where.accountHash?.not===null?1:4;}},
        marketingSocialPublication:{count:async()=>2},
        marketingDraft:{count:async()=>4,findMany:tx.marketingDraft.findMany},
        $transaction:async (work,options)=>{if(Array.isArray(work)){assert.equal(options.isolationLevel,"RepeatableRead");return Promise.all(work);}assert.equal(options.isolationLevel,"Serializable");return work(tx);}
    };
    process.env.AGENT_SEO_ENABLED="false";
    const originalFetch=globalThis.fetch;
    globalThis.fetch=()=>{throw new Error("Unexpected external API call");};
    try{
        const agent=createMarketingAgent(db);
        for(let i=0;i<6;i++){
            const result=await agent.prepareDailyDraft(now(21+i));
            assert.equal(result.status,"CREATED");assert.equal(result.strategy.weeklySlot,plans[i].report.weeklySlot);
            assert.equal(result.audience,plans[i].preference.audience);
            assert.equal(result.contentType,plans[i].preference.contentType);
            assert.equal(result.postsPublished,0);assert.equal(result.emailsSent,0);assert.equal(result.apiRequests,0);
        }
        assert.equal(writes.length,6);assert.equal(reports.length,6);
        assert.equal(writes[0].materialStatus,"NEEDS_ASSET");assert.equal(writes[3].materialStatus,"READY");
        assert.ok(writes[3].articleBody);assert.equal(writes[2].destinationUrl,"https://tunereach.app/for-curators");
        const saved=JSON.stringify(drafts.get("daily:2026-12-21"));
        drafts.get("daily:2026-12-21").status="APPROVED";
        configured={...framework,weeklyFormat:"Monday: Music education."};
        const repeat=await agent.prepareDailyDraft(now(21));
        assert.equal(repeat.status,"ALREADY_EXISTS");assert.equal(repeat.strategy.frameworkStatus,"EXISTING_DRAFT_UNCHANGED");
        assert.equal(drafts.get("daily:2026-12-21").status,"APPROVED");
        assert.equal(JSON.stringify({...drafts.get("daily:2026-12-21"),status:"DRAFT"}),saved);
        assert.equal(writes.length,6);
        configured=framework;
        const review=await agent.prepareDailyDraft(now(27));
        assert.equal(review.status,"WEEKLY_REVIEW");assert.equal(review.draftId,null);assert.equal(writes.length,6);
        assert.equal(review.review.retainedOptInTokens,4);assert.equal(review.review.verifiedAccountsOnRetainedTokens,1);
        assert.equal(review.review.recordedPosts,2);assert.equal(review.review.currentDraftsAwaitingReview,4);
        assert.equal(review.review.revenueVerified,false);assert.ok(!JSON.stringify(review).includes("pseudonymous"));
        assert.equal(queries.length,2);
        assert.deepEqual(queries[0].where,{consentedAt:{gte:new Date(now(27).getTime()-7*86400000),lte:now(27)},expiresAt:{gt:now(27)}});
        assert.deepEqual(queries[1].where,{...queries[0].where,accountHash:{not:null}});
        configured=null;
        const fallback=await agent.prepareDailyDraft(new Date("2027-01-03T04:00:00Z"));
        assert.ok(["CREATED","ALREADY_EXISTS"].includes(fallback.status));
        assert.ok(!JSON.stringify(reports).includes(framework.quarterlySpotlight));
    }finally{globalThis.fetch=originalFetch;}
    console.log("PASS: actual agent scheduling, new-only writes, approval preservation, asset gate, SEO catalog and review aggregation.");
}
console.log("PASS: Amsterdam local week, approved framework mapping, ABM/QS application, safe fallback and no internal text in captions.");
