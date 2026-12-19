import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const mod=await import(pathToFileURL(resolve(process.argv[2] || "dist/services/systemHealth.js")).href);
const {getSystemHealth,integrationConfiguration}={...(mod.default||{}),...mod};
const now=new Date("2026-12-19T15:00:00Z");
const since=new Date("2026-12-18T15:00:00Z");
const stale=new Date("2026-12-19T14:30:00Z");
const overdue=new Date("2026-12-19T14:45:00Z");
const window={gte:since,lt:now};
const rows=values=>Object.entries(values).map(([status,count])=>({status,_count:{_all:count}}));
const group=(where)=>({by:["status"],...(where?{where}:{}),_count:{_all:true}});
function stub(expected) {
    return async args=>{
        assert.ok(expected.length,"Unexpected read");
        const [wanted,result]=expected.shift(); assert.deepEqual(args,wanted);return result;
    };
}
const tx={
    matchJob:{
        groupBy:stub([[group(),rows({QUEUED:3,RUNNING:2,SUCCEEDED:5,FAILED:1})],
            [group({updatedAt:window}),rows({SUCCEEDED:4,FAILED:1})]]),
        count:stub([[{where:{status:"QUEUED",runAt:{lte:now}}},2],
            [{where:{status:"QUEUED",runAt:{lt:overdue}}},1],
            [{where:{status:"RUNNING",lockedAt:{lt:stale}}},1],
            [{where:{status:"RUNNING",lockedAt:null}},1]]),
        findFirst:stub([[{where:{status:{in:["SUCCEEDED","FAILED"]}},orderBy:{updatedAt:"desc"},
            select:{status:true,updatedAt:true}},{status:"SUCCEEDED",updatedAt:since}]])
    },
    agentTask:{
        groupBy:stub([[group(),rows({PENDING:4,WAITING_REVIEW:9,RUNNING:2})],
            [group({updatedAt:window}),rows({FAILED:1,WAITING_REVIEW:2})]]),
        count:stub([[{where:{status:"PENDING",runAt:{lte:now}}},3],
            [{where:{status:"RUNNING",startedAt:{lt:stale}}},1],
            [{where:{status:"RUNNING",startedAt:null}},1]])
    },
    agentRun:{
        groupBy:stub([[group({startedAt:window}),rows({COMPLETED:2,FAILED:1})]]),
        count:stub([[{where:{status:"RUNNING",startedAt:{lt:stale}}},1]]),
        findFirst:stub([[{where:{agent:"MANAGER_AGENT"},orderBy:{startedAt:"desc"},
            select:{status:true,startedAt:true,completedAt:true}},{status:"COMPLETED",startedAt:since,completedAt:now}]])
    },
    outreachDelivery:{count:stub([[{where:{sentAt:window}},2],[{where:{failedAt:window}},1],
        [{where:{status:"RESERVED",reservedAt:{lt:stale}}},1]])},
    pitch:{
        count:stub([[{where:{channel:"EMAIL",deliveryStatus:"DELIVERED",deliveredAt:window,providerMessageId:{not:null}}},1]]),
        groupBy:stub([[{by:["deliveryStatus"],where:{channel:"EMAIL",updatedAt:window},_count:{_all:true}},
            [{deliveryStatus:null,_count:{_all:3}},{deliveryStatus:"DELIVERED",_count:{_all:1}}]]])
    },
    businessEmailDraft:{count:stub([[{where:{sentAt:window}},2],
        [{where:{status:"SENDING",OR:[{sendStartedAt:{lt:stale}},{sendStartedAt:null}]}},1]])}
};
const env={REVENUE_STRIPE_READ_KEY:"rk_live_test_secret",STRIPE_SECRET_KEY:"secret",SPOTIFY_CLIENT_ID:"id",
    SPOTIFY_CLIENT_SECRET:"secret",RESEND_API_KEY:"secret",OPENAI_API_KEY:"secret"};
const db={$transaction:async (work,options)=>{assert.equal(options.isolationLevel,"RepeatableRead");return work(tx);}};
const result=await getSystemHealth(db,now,env);
assert.equal(result.data.status,"available");
assert.equal(result.data.matching.overdue,1);
assert.equal(result.data.matching.updatedLast24Hours.FAILED,1);
assert.equal(result.data.agents.taskStatuses.WAITING_REVIEW,9);
assert.equal(result.data.agents.runsStartedLast24Hours.COMPLETED,2);
assert.equal(result.data.email.pitchStatesUpdatedLast24Hours.NOT_RECORDED,3);
assert.equal(result.data.email.pitchDeliveryRecordedLast24Hours,1);
assert.equal(result.configuration.stripeRevenue,true);
assert.equal(result.coverage.independentWorkerHeartbeat,false);
assert.ok(!JSON.stringify(result).includes("test_secret"));
assert.equal(integrationConfiguration({REVENUE_STRIPE_READ_KEY:"rk_test_test",SPOTIFY_CLIENT_ID:"id"}).stripeRevenue,false);
assert.equal(integrationConfiguration({SPOTIFY_CLIENT_ID:"id"}).spotify,false);
const unavailable=await getSystemHealth({$transaction:async()=>{throw new Error("private diagnostic secret");}},now,env);
assert.deepEqual(unavailable.data,{status:"unavailable"});
assert.ok(!JSON.stringify(unavailable).includes("private diagnostic secret"));
console.log("PASS: queue thresholds, recent evidence, email recording, independent-monitoring limits and secret-safe failure handling.");
