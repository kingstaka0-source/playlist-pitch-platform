import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dir = resolve(process.argv[2] || "dist/services/agents");
const ext = process.argv[3] || "js";
async function load(name) {
    const module = await import(pathToFileURL(resolve(dir, name + "." + ext)).href);
    return { ...(module.default || {}), ...module };
}
const { prepareCommercialProposal, isAgentPreparedDraft } = await load("commercialPreparationRules");
const { prepareCommercialDrafts, assertPreparedDraftCurrent, getFounderPreparation } = await load("commercialPreparation");
const { classifyCandidate } = await load("leadResearcher");

const now = new Date();
const older = new Date(now.getTime() - 8 * 86400000);
const due = new Date(now.getTime() - 86400000);
const lead = {
    id: "lead-a", name: "Sample curator", leadType: "CURATOR", sourceType: "FIRST_PARTY",
    status: "FOLLOW_UP_DUE", priority: "HIGH", identityVerified: true, contactVerified: true,
    consentVerified: true, outreachAllowed: false,
    evidence: { commercialHistory: [{ action: "CONTACTED", occurredAt: older.toISOString(), source: "MANUAL" }] }
};
// Synthetic addresses are used only in isolated fake storage. No transport is imported or called.
const contact = { email: "hello@synthetic-fixture.net", active: true, confirmedAt: older, sourceType: "MANUAL_CONFIRMATION" };
const task = { id: "followup-a", taskType: "REVIEW_COMMERCIAL_FOLLOW_UP", status: "WAITING_REVIEW", runAt: due };
const make = (l = lead, c = [contact], t = [task]) => prepareCommercialProposal(l, c, t, now);
let count = 0;
async function check(name, fn) { await fn(); count++; console.log("PASS", name); }

await check("follow-up template, stable cycle id and verified contact", () => {
    const p = make();
    assert.equal(p.kind, "FOLLOW_UP"); assert.equal(p.blockers.length, 0);
    assert.ok(p.body.includes("earlier contact"));
    assert.ok(isAgentPreparedDraft(p.draftId));
    assert.equal(p.draftId, make().draftId);
    assert.notEqual(p.draftId, make(lead,[contact],[{...task,id:"new-cycle"}]).draftId);
});
await check("Brave, test records and terminal statuses excluded", () => {
    for (const sourceType of ["BRAVE_STORAGE_RIGHTS","TEST_FIXTURE"]) assert.equal(make({...lead,sourceType}),null);
    for (const status of ["DO_NOT_CONTACT","NOT_INTERESTED","CONVERTED"]) assert.equal(make({...lead,status}),null);
});
await check("missing permission is suggestion only", () => {
    const p = make({...lead,consentVerified:false});
    assert.ok(p.body); assert.ok(p.blockers.some(x=>x.includes("permission")));
});
await check("multiple or inactive contacts blocked", () => {
    assert.ok(make(lead,[contact,{...contact,email:"other@synthetic-fixture.net"}]).blockers.length);
    assert.ok(make(lead,[{...contact,active:false}]).blockers.length);
    assert.ok(make(lead,[{...contact,sourceType:"BRAVE_STORAGE_RIGHTS"}]).blockers.length);
});
await check("no invalid recipient", () => {
    for (const email of ["hello@example.com","hello@domain.invalid","dimitri@tunereach.app","a@b.c"]) assert.equal(make(lead,[{...contact,email}]).recipient,null);
});
await check("reply review overrides follow-up", () => {
    const p = make(lead,[contact],[task,{...task,taskType:"REVIEW_POSSIBLE_COMMERCIAL_REPLY"}]);
    assert.equal(p.kind,"REVIEW_REPLY"); assert.equal(p.body,null); assert.equal(p.draftId,null);
});
await check("no contact history and overlapping due tasks blocked", () => {
    assert.equal(make({...lead,evidence:null}).body,null);
    assert.ok(make(lead,[contact],[task,{...task,id:"duplicate"}]).blockers.length);
    assert.ok(make(lead,[contact],[{...task,runAt:new Date(now.getTime()+86400000)}]).blockers.length);
});
await check("initial draft requires approved status; qualification not sendable", () => {
    const p = make({...lead,status:"READY_FOR_OUTREACH",evidence:{}},[contact],[]);
    assert.equal(p.kind,"INITIAL"); assert.equal(p.blockers.length,0);
    assert.ok(make({...lead,status:"READY_FOR_OUTREACH"}).blockers.length);
    assert.equal(make({...lead,status:"PENDING_REVIEW"}).body,null);
});

const envNames = ["AGENT_COMMERCIAL_PREPARATION_ENABLED","BUSINESS_MAIL_FOUNDER_USER_ID","BUSINESS_MAIL_ENABLED"];
const oldEnv = Object.fromEntries(envNames.map(key=>[key,process.env[key]]));
function fake(leads=[lead]) {
    const drafts = new Map();
    const contacts = new Map(leads.map(l=>[l.id,[{...contact}]]));
    const tasks = new Map(leads.map(l=>[l.id,[{...task,id:"task-"+l.id}]]));
    let blocked = false;
    let shared = false;
    const db = {
        agentLead: {
            findMany: async ({where,take}) => leads.filter(l=>
                where.sourceType.in.includes(l.sourceType) && l.priority===where.priority &&
                !where.id.notIn.includes(l.id) &&
                (where.OR || [where]).some(branch => {
                    const status = typeof branch.status === "string" ? l.status === branch.status : branch.status.in.includes(l.status);
                    const match = filter => (tasks.get(l.id) || []).some(t =>
                        t.taskType === filter.taskType && filter.status.in.includes(t.status) &&
                        (!filter.runAt || t.runAt <= filter.runAt.lte));
                    return status && (!branch.tasks?.some || match(branch.tasks.some)) &&
                        (!branch.tasks?.none || !match(branch.tasks.none));
                })
            ).slice(0,take),
            findUnique: async ({where}) => leads.find(l=>l.id===where.id) || null
        },
        agentLeadContact: {
            findMany: async ({where,take}) => (contacts.get(where.leadId)||[]).filter(c=>c.active&&c.confirmedAt&&c.sourceType==="MANUAL_CONFIRMATION").slice(0,take),
            findFirst: async ({where}) => where.lead ? (blocked?{id:"blocked"}:null) : (shared?{id:"shared"}:null)
        },
        agentTask: { findMany: async ({where}) => tasks.get(where.leadId)||[] },
        agentRun: { findFirst: async () => null },
        businessEmailDraft: {
            findUnique: async ({where}) => drafts.get(where.id)||null,
            findFirst: async ({where}) => [...drafts.values()].find(d=>d.leadId===where.leadId && d.id!==where.id?.not &&
                (["DRAFT","SENDING","UNKNOWN"].includes(d.status) || (d.status==="SENT" && (!where.OR[1].sentAt || d.sentAt>where.OR[1].sentAt.gt)))) || null,
            createMany: async ({data}) => {
                if(drafts.has(data[0].id)) return {count:0};
                drafts.set(data[0].id,{...data[0]});
                return {count:1};
            }
        },
        $transaction: async fn => fn(db)
    };
    return { db, drafts, tasks, contacts, block:()=>{blocked=true;}, share:()=>{shared=true;} };
}
try {
    process.env.AGENT_COMMERCIAL_PREPARATION_ENABLED="true";
    process.env.BUSINESS_MAIL_FOUNDER_USER_ID="test-founder";
    process.env.BUSINESS_MAIL_ENABLED="true";
    await check("daily preparation creates one unsent founder-owned draft and is idempotent", async () => {
        const f=fake(); const first=await prepareCommercialDrafts(f.db,true);
        const second=await prepareCommercialDrafts(f.db,true);
        assert.equal(first.draftsCreated,1); assert.equal(first.emailsSent,0); assert.equal(first.apiRequests,0);
        assert.equal(second.draftsCreated,0); assert.equal(f.drafts.size,1);
        const d=[...f.drafts.values()][0];
        assert.equal(d.status,"DRAFT"); assert.equal(d.createdBy,"test-founder"); assert.equal(d.kind,"COMPOSE");
        await assertPreparedDraftCurrent(f.db,d,lead);
        await assert.rejects(assertPreparedDraftCurrent(f.db,d,{...lead,consentVerified:false}), /STALE/);
        await assert.rejects(assertPreparedDraftCurrent(f.db,d,{...lead,status:"REPLIED"}), /STALE/);
        f.tasks.get(lead.id).push({...task,taskType:"REVIEW_POSSIBLE_COMMERCIAL_REPLY"});
        await assert.rejects(assertPreparedDraftCurrent(f.db,d,lead), /STALE/);
    });
    await check("dismissal receipt prevents recreation", async () => {
        const f=fake(); await prepareCommercialDrafts(f.db,true);
        const d=[...f.drafts.values()][0]; Object.assign(d,{status:"DISMISSED",leadId:null,recipient:"",subject:"",body:""});
        const result=await prepareCommercialDrafts(f.db,true); assert.equal(result.draftsCreated,0);
    });
    await check("blocked, shared and unverified contacts produce no saved draft", async () => {
        const a=fake();a.block();assert.equal((await prepareCommercialDrafts(a.db,true)).draftsCreated,0);
        const b=fake();b.share();assert.equal((await prepareCommercialDrafts(b.db,true)).draftsCreated,0);
        const c=fake([{...lead,consentVerified:false}]);assert.equal((await prepareCommercialDrafts(c.db,true)).draftsCreated,0);
    });
    await check("manual unsent draft prevents duplicate", async () => {
        const f=fake();f.drafts.set("manual",{id:"manual",leadId:lead.id,status:"DRAFT"});
        assert.equal((await prepareCommercialDrafts(f.db,true)).draftsCreated,0);
    });
    await check("missing mailbox review, missing founder or disabled flag means no draft writes", async () => {
        const f=fake();assert.equal((await prepareCommercialDrafts(f.db,false)).draftsCreated,0);
        delete process.env.BUSINESS_MAIL_FOUNDER_USER_ID;
        assert.equal((await prepareCommercialDrafts(f.db,true)).draftsCreated,0);
        process.env.BUSINESS_MAIL_FOUNDER_USER_ID="test-founder";
        process.env.AGENT_COMMERCIAL_PREPARATION_ENABLED="false";
        assert.equal((await prepareCommercialDrafts(f.db,true)).draftsCreated,0);
        process.env.AGENT_COMMERCIAL_PREPARATION_ENABLED="true";
    });
    await check("waiting interested leads do not crowd out due reviews, and new inbox replies take priority", async () => {
        const waiting = Array.from({length: 21}, (_,i) => ({...lead,id:"waiting-"+i,status:"REPLIED"}));
        const dueLead = {...lead,id:"due-replied",status:"REPLIED"};
        const newReply = {...lead,id:"new-reply",status:"REPLIED"};
        const f = fake([...waiting,dueLead,newReply]);
        const future = new Date(now.getTime()+86400000);
        for (const l of [...waiting,newReply]) f.tasks.set(l.id,[{...task,runAt:future,status:"PENDING"}]);
        f.tasks.get(newReply.id).push({...task,taskType:"REVIEW_POSSIBLE_COMMERCIAL_REPLY"});
        const result = await getFounderPreparation(f.db);
        assert.equal(result.items.length,2);
        assert.equal(result.items[0].leadId,newReply.id);
        assert.equal(result.items[0].kind,"REVIEW_REPLY");
        assert.equal(result.items[0].reviewInInbox,true);
        assert.equal(result.items[1].leadId,dueLead.id);
        assert.equal(result.items[1].kind,"FOLLOW_UP");
        assert.equal(result.items[1].body,null);
        assert.equal((await prepareCommercialDrafts(f.db,true)).draftsCreated,0);
    });
    await check("maximum five new drafts per run", async () => {
        // Unique synthetic addresses for each relationship; otherOutgoing is keyed by lead.
        const f=fake(Array.from({length:8},(_,i)=>({...lead,id:"lead-"+i})));
        assert.equal((await prepareCommercialDrafts(f.db,true)).draftsCreated,5);
    });
} finally {
    for (const key of envNames) {
        if(oldEnv[key]===undefined) delete process.env[key]; else process.env[key]=oldEnv[key];
    }
}
const { createLeadVerification } = await load("leadVerification");
await check("active relationship verification preserves commercial history and status", async () => {
    let record = {...lead, consentVerified:false};
    const db = {
        agentLead: {
            findUnique: async () => record,
            update: async ({data}) => { record={...record,...data}; return record; }
        },
        agentTask: { updateMany: async () => ({count:0}) },
        $transaction: async fn => fn(db)
    };
    const verifier = createLeadVerification(db);
    const input={leadId:lead.id,reviewerId:"founder",note:"Synthetic recorded evidence",confirmed:true};
    await verifier.recordVerification({...input,step:"PERMISSION"});
    assert.equal(record.consentVerified,true);
    assert.equal(record.status,"FOLLOW_UP_DUE");
    assert.equal(record.evidence.commercialHistory[0].action,"CONTACTED");
    assert.equal(record.evidence.verificationHistory[0].source,"MANUAL_VERIFICATION");
    await verifier.recordVerification({...input,step:"REVOKE"});
    assert.equal(record.consentVerified,false);
    assert.equal(record.status,"FOLLOW_UP_DUE");
    record={...record,sourceType:"BRAVE_STORAGE_RIGHTS"};
    await assert.rejects(verifier.recordVerification({...input,step:"IDENTITY"}),/BRAVE_RESEARCH_ONLY/);
});

const q=(leadType,genre="hiphop")=>({leadType,genre,query:""});
const result=(title,url,description="")=>({title,url,description});
await check("observed aggregator and archive noise filtered", () => {
    for(const [role,title,url,desc] of [
        ["CURATOR","Hip Hop Playlist Curators - Find 1703+ Curators with Contact Info | PlaylistLookup","https://playlistlookup.com/hip-hop",""],
        ["CURATOR","Indie Hip Hop Playlist Pitch: One Track, 10–20 Curator Emails with AI | Playlist Pilot","https://playlistpilot.app/hip-hop",""],
        ["CURATOR","Free Spotify Playlists Curators For Hip-Hop & Rap | iMusician","https://imusician.pro/en/resources/hip-hop",""],
        ["PARTNER","indie artist Archives - I Am Hip-Hop Magazine","https://example.test/tag/indie-artist",""],
        ["ARTIST","Singles | IndieHipHop.com","https://indiehiphop.test/singles","Hip hop artist new single release"],
        ["CURATOR","Find Hip Hop Playlist Curators","https://directory.example.test/hip-hop","Curator submissions"]
    ]) assert.equal(classifyCandidate(result(title,url,desc),q(role)),null,title);
});
await check("relevant references remain research-only", () => {
    const good=classifyCandidate(result("Example Beats – Hip Hop Playlist","https://example.test/playlists/hip-hop?utm_source=x","Hip hop playlist curator accepting music submissions"),q("CURATOR"));
    assert.ok(good);assert.equal(good.priority,"MEDIUM");assert.equal(good.sourceType,"BRAVE_STORAGE_RIGHTS");
    assert.equal(good.sourceUrl,"https://example.test/playlists/hip-hop");
    assert.ok(classifyCandidate(result("Example independent hip hop artist – single release","https://artist.example.test/music"),q("ARTIST")));
    assert.ok(classifyCandidate(result("Example Hip Hop Radio","https://station.example.test/","Hip hop radio independent music"),q("PARTNER")));
    assert.equal(classifyCandidate(result("Example Hip Hop Radio","http://station.example.test"),q("PARTNER")),null);
});
console.log(`${count} checks passed. No network, real database or SMTP used.`);
