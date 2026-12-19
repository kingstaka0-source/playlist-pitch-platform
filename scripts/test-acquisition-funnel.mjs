import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const mod = await import(pathToFileURL(resolve(process.argv[2] || "dist/services/acquisitionFunnel.js")).href);
const { buildActivationStages, getAcquisitionFunnel } = { ...(mod.default || {}), ...mod };
const now = new Date("2026-12-19T15:00:00Z");
const since = new Date("2026-12-17T15:00:00Z");
const founder = "founder_test";
const scope = { AND: [{clerkUserId:{not:null}}, {clerkUserId:{not:founder}}] };
const hasPitch = pitch => ({tracks:{some:{matches:{some:{pitch:{is:pitch}}}}}});
const sent = {status:"SENT",sentAt:{not:null}};
const predicates = [
    null, {tracks:{some:{}}}, hasPitch({}), hasPitch(sent),
    hasPitch({...sent,channel:"EMAIL",deliveryStatus:"DELIVERED",deliveredAt:{not:null},providerMessageId:{not:null}}),
    {submissions:{some:{}}}, {plan:"FREE"}, {subscriptionStatus:"TRIALING"}, {plan:"PRO",subscriptionStatus:"ACTIVE"}
];
const stripeRef = {stripeCustomerId:{not:null},stripeSubscriptionId:{not:null}};
function expectedCounts(s) {
    return [...predicates.map(p => ({where:p ? {AND:[s,p]} : s})),
        {where:{AND:[s,{plan:"PRO",subscriptionStatus:"ACTIVE"},stripeRef]}},
        {where:{AND:[s,{subscriptionStatus:"PAST_DUE"}]}},
        {where:{AND:[s,{cancelAtPeriodEnd:true}]}}];
}
function fixture(mode) {
    const ids = mode === "limit" ? Array.from({length:5001},(_,i)=>({profileId:`p${i}`})) : [{profileId:"p1"}];
    const recentScope = {AND:[scope,{id:{in:["p1"]}}]};
    const recent = mode === "normal";
    const countCalls = [...expectedCounts(scope).map((args,i)=>[args,[4,3,2,1,1,1,2,1,1,1,0,0][i]]),
        ...(recent ? expectedCounts(recentScope).map((args,i)=>[args,[1,1,1,0,0,0,1,0,0,0,0,0][i]]) : [])];
    const groupCalls = [
        [scope,[{plan:"FREE",subscriptionStatus:"NONE",_count:{_all:2}},
            {plan:"TRIAL",subscriptionStatus:"TRIALING",_count:{_all:1}},
            {plan:"PRO",subscriptionStatus:"ACTIVE",_count:{_all:1}}]],
        ...(recent ? [[recentScope,[{plan:"FREE",subscriptionStatus:"NONE",_count:{_all:1}}]]] : [])
    ];
    const tx = {
        businessLifecycleTracking:{findUnique:async args=>{
            assert.deepEqual(args,{where:{id:"v1"},select:{startedAt:true}});
            return mode==="not-tracked" ? null : {startedAt:since};
        }},
        businessLifecycleEvent:{groupBy:async args=>{
            assert.notEqual(mode,"not-tracked");
            assert.deepEqual(args,{by:["profileId"],where:{role:"ARTIST",kind:"ROLE_LINKED",
                occurredAt:{gte:since,lt:now}},orderBy:{profileId:"asc"},take:5001});
            return ids;
        }},
        artist:{
            count:async args=>{
                const next=countCalls.shift(); assert.ok(next,"Unexpected count");
                assert.deepEqual(args,next[0]); return next[1];
            },
            groupBy:async args=>{
                const next=groupCalls.shift(); assert.ok(next,"Unexpected group");
                assert.deepEqual(args,{by:["plan","subscriptionStatus"],where:next[0],
                    _count:{_all:true},orderBy:[{plan:"asc"},{subscriptionStatus:"asc"}]});
                return next[1];
            }
        }
    };
    return {$transaction:async (work,options)=>{
        assert.equal(options.isolationLevel,"RepeatableRead");
        const r=await work(tx);
        assert.equal(countCalls.length,0);
        assert.equal(groupCalls.length,0);
        return r;
    }};
}
assert.deepEqual(buildActivationStages({linked:0,track:0,pitch:0,sent:0,delivered:0}).map(s=>s.shareOfCohort),[null,null,null,null,null]);
assert.throws(()=>buildActivationStages({linked:2,track:1,pitch:2,sent:0,delivered:0}),/INVALID_ACTIVATION_COUNTS/);
const result=await getAcquisitionFunnel(fixture("normal"),founder,now);
assert.deepEqual(result.current.activation.map(s=>s.count),[4,3,2,1,1]);
assert.equal(result.current.activation[2].shareOfCohort,0.5);
assert.equal(result.current.activation[3].shareOfPreceding,0.5);
assert.equal(result.current.billing.linkedProActive,1);
assert.equal(result.recent.status,"available");
assert.equal(result.recent.partialCoverage,true);
assert.equal(result.recent.progress.activation[0].count,1);
assert.equal(result.coverage.visitorCount,null);
assert.equal(result.coverage.trialToPaidConversion,null);
assert.ok(!JSON.stringify(result).includes(founder));
assert.equal((await getAcquisitionFunnel(fixture("not-tracked"),founder,now)).recent.reason,"NOT_TRACKED");
assert.equal((await getAcquisitionFunnel(fixture("limit"),founder,now)).recent.reason,"COHORT_LIMIT");
console.log("PASS: founder exclusion, nested distinct activation stages, delivery filters, cohort coverage and unavailable metrics.");
