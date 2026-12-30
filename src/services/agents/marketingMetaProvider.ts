import type { MarketingPublishProvider } from "./marketingPublishing";
import { diagnosticFailure, MetaRequestError, readMetaDiagnostic, type MetaDiagnostic, type MetaPhase } from "./marketingMetaDiagnostics";

type Payload = Parameters<MarketingPublishProvider["publish"]>[0];
type Receipt = Awaited<ReturnType<MarketingPublishProvider["publish"]>>;
type MetaObject = Record<string, unknown>;
export type MetaConfig = { pageId: string; instagramId: string; token: string; mediaOrigin: string; signingSecret: string };
type Dependencies = {
    assertApproved: (input: Payload) => Promise<{ aiGenerated: boolean }>;
    imageUrl: (input: Payload) => Promise<string>;
    fetcher?: typeof fetch;
    sleep?: (ms: number) => Promise<unknown>;
};
const API_VERSION = "v27.0";
const graph = `https://graph.facebook.com/${API_VERSION}`;
const upload = `https://rupload.facebook.com`;
const idPattern = /^\d{1,40}$/;
const validJobId = /^[A-Za-z0-9_-]{1,80}$/;
function fail(code: string): never { throw new Error(code); }
function object(x: unknown): MetaObject { return x && typeof x === "object" && !Array.isArray(x) ? x as MetaObject : {}; }
function id(x: unknown): string { if (typeof x !== "string" || !idPattern.test(x)) return fail("META_INVALID_ID"); return x; }
function postId(x: unknown): string { if (typeof x !== "string" || !/^\d{1,40}_\d{1,40}$/.test(x)) return fail("META_INVALID_POST_ID"); return x; }
function date(x: unknown): Date {
    if (typeof x !== "string" && typeof x !== "number") return fail("META_INVALID_RECEIPT");
    const parsed = typeof x === "number" || /^\d{10}$/.test(x) ? new Date(Number(x) * 1000) : new Date(x);
    if (!Number.isFinite(parsed.getTime()) || parsed.getTime() > Date.now() + 60_000) fail("META_INVALID_RECEIPT");
    return parsed;
}
function link(x: unknown, channel: "FACEBOOK" | "INSTAGRAM"): string {
    if (typeof x !== "string" || !x || x.length > 2000) return fail("META_INVALID_RECEIPT");
    const url = new URL(channel === "FACEBOOK" && /^\/(?!\/)/.test(x) ? `https://www.facebook.com${x}` : x);
    const allowed = channel === "FACEBOOK" ? ["facebook.com", "www.facebook.com", "m.facebook.com"] : ["instagram.com", "www.instagram.com"];
    if (url.protocol !== "https:" || url.username || url.password || url.port || !allowed.includes(url.hostname)) fail("META_INVALID_RECEIPT");
    return url.toString(); // Existing publisher additionally canonicalizes / validates the path.
}
export function readMarketingMetaConfig(env: NodeJS.ProcessEnv = process.env): MetaConfig | undefined {
    const pageId = env.META_FACEBOOK_PAGE_ID?.trim() ?? "";
    const instagramId = env.META_INSTAGRAM_ACCOUNT_ID?.trim() ?? "";
    const token = env.META_PAGE_ACCESS_TOKEN?.trim() ?? "";
    const signingSecret = env.META_MEDIA_SIGNING_SECRET?.trim() ?? "";
    const origin = env.META_MEDIA_BASE_URL?.trim() ?? "";
    if (!idPattern.test(pageId) || !idPattern.test(instagramId) || !token || /\s/.test(token) || !/^[a-f0-9]{64}$/i.test(signingSecret)) return undefined;
    try {
        const u = new URL(origin);
        if (u.protocol !== "https:" || u.username || u.password || u.port || u.pathname !== "/" || u.search || u.hash) return undefined;
        return { pageId, instagramId, token, mediaOrigin: u.origin, signingSecret };
    } catch { return undefined; }
}
export function createMarketingMetaProvider(config: MetaConfig, deps: Dependencies) {
    const fetcher = deps.fetcher ?? globalThis.fetch;
    const wait = deps.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)));
    const targets = { FACEBOOK: {accountId: config.pageId, label: "TuneReach Facebook"}, INSTAGRAM: {accountId: config.instagramId, label: "TuneReach Instagram"} };
    async function request(url: string, method: "GET" | "POST", body?: RequestInit["body"], headers?: Record<string, string>, binary = false) {
        try {
            // Fixed Meta hosts, no redirects and no token in the URL or surfaced errors.
            const parsed = new URL(url);
            if (parsed.protocol !== "https:" || !["graph.facebook.com", "rupload.facebook.com"].includes(parsed.hostname) || parsed.username || parsed.password || parsed.port) fail("META_HOST_INVALID");
            const response = await fetcher(url, {method, body, redirect: "error", signal: AbortSignal.timeout(binary ? 90_000 : 25_000),
                headers: { Authorization: `${binary ? "OAuth" : "Bearer"} ${config.token}`, ...headers }});
            let json:MetaObject;
            try { json=object(await response.json()); } catch { throw new MetaRequestError(response.status); }
            if (!response.ok || json.error || json.debug_info) {
                const err=object(json.error);
                throw new MetaRequestError(response.status,err.code,err.error_subcode);
            }
            return json;
        } catch (error) { throw error instanceof MetaRequestError ? error : new MetaRequestError(); }
    }
    function get(path: string, fields: string) { return request(`${graph}/${path}?${new URLSearchParams({fields})}`, "GET"); }
    function post(path: string, params: Record<string, string>) { return request(`${graph}/${path}`, "POST", new URLSearchParams(params)); }
    async function verifyTargets() {
        const result = await get("me", "id,name,instagram_business_account");
        if (result.id !== config.pageId || object(result.instagram_business_account).id !== config.instagramId) fail("META_DESTINATION_MISMATCH");
        return true;
    }
    async function poll(check: () => Promise<boolean>, intervalMs = 60_000, attempts = 6) {
        for (let i=0; i<attempts; i++) {
            if (await check()) return;
            if (i !== attempts-1) await wait(intervalMs);
        }
        fail("META_CONFIRMATION_TIMEOUT");
    }
    async function binaryUpload(path: string, input: Payload) {
        const ack = await request(`${upload}/${path}`, "POST", new Uint8Array(input.content),
            {"Content-Type":"application/octet-stream", offset:"0", file_size:String(input.content.length)}, true);
        if (ack.success !== true) fail("META_UPLOAD_FAILED");
    }
    type Step = (phase:MetaPhase, patch?:Partial<MetaDiagnostic>)=>Promise<void>;
    async function facebookImage(input: Payload, step:Step) {
        await deps.assertApproved(input);
        const form = new FormData();
        form.set("published", "true"); form.set("caption", input.caption);
        form.set("source", new Blob([new Uint8Array(input.content)], {type:"image/png"}), "tunereach.png");
        await step("PUBLISH_MEDIA");
        const photo = await request(`${graph}/${config.pageId}/photos`, "POST", form);
        await step("VERIFY_RECEIPT",typeof photo.id==="string"&&idPattern.test(photo.id)?{uploadId:photo.id}:{});
        const externalId = photo.post_id ? postId(photo.post_id) : postId((await get(id(photo.id), "page_story_id")).page_story_id);
        await step("VERIFY_RECEIPT",{mediaId:externalId});
        if (!externalId.startsWith(`${config.pageId}_`)) fail("META_DESTINATION_MISMATCH");
        const receipt = await get(externalId, "id,from{id},is_published,permalink_url,created_time");
        if (receipt.id !== externalId || object(receipt.from).id !== config.pageId || receipt.is_published !== true) fail("META_UNVERIFIED_PUBLICATION");
        return {externalId, postUrl:link(receipt.permalink_url,"FACEBOOK"), publishedAt:date(receipt.created_time)};
    }
    async function facebookReel(input: Payload, aiGenerated: boolean, step:Step) {
        await step("CREATE_CONTAINER");
        const start = await post(`${config.pageId}/video_reels`, {upload_phase:"start"});
        const videoId = id(start.video_id);
        await step("UPLOAD_MEDIA",{uploadId:videoId});
        // Construct the upload URL ourselves; do not follow a response-provided URL.
        await binaryUpload(`video-upload/${API_VERSION}/${videoId}`, input);
        await deps.assertApproved(input);
        await step("PUBLISH_MEDIA");
        const result = await post(`${config.pageId}/video_reels`, {upload_phase:"finish",video_id:videoId,video_state:"PUBLISHED",description:input.caption,...(aiGenerated ? {is_ai_generated:"true"} : {})});
        if (result.success !== true) fail("META_PUBLISH_FAILED");
        await step("PROCESS_MEDIA");
        let published: unknown;
        await poll(async () => {
            const status=object((await get(videoId,"status")).status);
            const phase=object(status.publishing_phase);
            if (["error","expired","upload_failed"].includes(String(status.video_status)) || phase.status === "error" || phase.publish_status === "error") fail("META_PUBLISH_FAILED");
            if (phase.publish_status !== "published" || !["completed","complete"].includes(String(phase.status))) return false;
            published=phase.publish_time;
            return true;
        });
        await step("VERIFY_RECEIPT",{mediaId:videoId});
        const receipt=await get(videoId,"id,permalink_url");
        if (receipt.id !== videoId) fail("META_UNVERIFIED_PUBLICATION");
        return {externalId:videoId,postUrl:link(receipt.permalink_url,"FACEBOOK"),publishedAt:date(published)};
    }
    // Explicit recovery of an existing post: no upload, POST, or polling.
    async function verifyExistingFacebookReel(videoId: string, expectedCaption: string, expectedBytes: number): Promise<Receipt> {
        id(videoId);
        const statusResponse = await get(videoId,"status");
        const status = object(statusResponse.status);
        const phase = object(status.publishing_phase);
        const uploaded = object(status.uploading_phase);
        if (statusResponse.id !== videoId || status.video_status !== "ready" ||
            phase.publish_status !== "published" || !["complete","completed"].includes(String(phase.status)))
            fail("REEL_RECHECK_UNCONFIRMED");
        if (uploaded.bytes_transferred !== expectedBytes) fail("REEL_RECHECK_MISMATCH");
        const receipt = await get(videoId,"id,from{id},description,permalink_url");
        // A founder-provided URL is not sufficient evidence. Match the destination and the exact
        // approved caption (including the unique per-revision campaign link).
        const normalize = (value: string) => value.replace(/\r\n/g,"\n").trim();
        if (receipt.id !== videoId || object(receipt.from).id !== config.pageId ||
            typeof receipt.description !== "string" || normalize(receipt.description) !== normalize(expectedCaption))
            fail("REEL_RECHECK_MISMATCH");
        const postUrl = link(receipt.permalink_url,"FACEBOOK");
        if (new URL(postUrl).pathname.replace(/\/$/,"") !== `/reel/${videoId}`) fail("REEL_RECHECK_MISMATCH");
        return {externalId:videoId,postUrl,publishedAt:date(phase.publish_time)};
    }
    async function instagram(input: Payload, aiGenerated: boolean, step:Step) {
        await step("CREATE_CONTAINER");
        const params:Record<string,string> = {caption:input.caption,...(aiGenerated ? {is_ai_generated:"true"} : {})};
        if (input.contentType === "IMAGE") {
            const u=new URL(await deps.imageUrl(input));
            if (u.origin !== config.mediaOrigin || u.username || u.password || u.search || u.hash || !u.pathname.startsWith("/admin/meta-publish-media/")) fail("META_MEDIA_URL_INVALID");
            params.image_url=u.toString();
        } else { params.media_type="REELS"; params.upload_type="resumable"; }
        const containerId=id((await post(`${config.instagramId}/media`,params)).id);
        await step(input.contentType==="SHORT_VIDEO"?"UPLOAD_MEDIA":"PROCESS_MEDIA",{uploadId:containerId});
        if (input.contentType === "SHORT_VIDEO") await binaryUpload(`ig-api-upload/${API_VERSION}/${containerId}`,input);
        await step("PROCESS_MEDIA");
        await poll(async () => {
            const status=(await get(containerId,"status_code")).status_code;
            const checkpoint=readMetaDiagnostic({phase:"PROCESS_MEDIA",containerStatus:status});
            if(checkpoint?.containerStatus) await step("PROCESS_MEDIA",{containerStatus:checkpoint.containerStatus});
            if (status === "FINISHED") return true;
            if (status !== "IN_PROGRESS") fail("META_CONTAINER_UNAVAILABLE");
            return false;
        });
        // A revocation / approval change during asynchronous processing blocks publication.
        await deps.assertApproved(input);
        await step("PUBLISH_MEDIA");
        const mediaId=id((await post(`${config.instagramId}/media_publish`,{creation_id:containerId})).id);
        await step("VERIFY_RECEIPT",{mediaId});
        const receipt=await get(mediaId,"id,permalink,timestamp,media_type,media_product_type");
        if (receipt.id !== mediaId || (input.contentType === "IMAGE" ? receipt.media_type !== "IMAGE" : receipt.media_product_type !== "REELS")) fail("META_UNVERIFIED_PUBLICATION");
        return {externalId:mediaId,postUrl:link(receipt.permalink,"INSTAGRAM"),publishedAt:date(receipt.timestamp)};
    }
    // The media ID is captured from the response to the pinned account's own publish request.
    // No caller-supplied media ID, no media_publish retry, no guessing by shared bio link.
    async function verifyExistingInstagramMedia(mediaId:string, expectedCaption:string, contentType:string):Promise<Receipt> {
        id(mediaId);
        await verifyTargets();
        const receipt=await get(mediaId,"id,caption,permalink,timestamp,media_type,media_product_type");
        const normalize=(text:string)=>text.replace(/\r\n/g,"\n").trim();
        if(receipt.id!==mediaId||typeof receipt.caption!=="string"||normalize(receipt.caption)!==normalize(expectedCaption)||
            (contentType==="IMAGE"?receipt.media_type!=="IMAGE"||receipt.media_product_type!=="FEED":
                contentType!=="SHORT_VIDEO"||receipt.media_type!=="VIDEO"||receipt.media_product_type!=="REELS"))fail("IG_RECHECK_MISMATCH");
        const postUrl=link(receipt.permalink,"INSTAGRAM");
        if(!(contentType==="IMAGE"?/^\/p\/[A-Za-z0-9_-]+\/?$/:/^\/reel\/[A-Za-z0-9_-]+\/?$/).test(new URL(postUrl).pathname))fail("IG_RECHECK_MISMATCH");
        return {externalId:mediaId,postUrl,publishedAt:date(receipt.timestamp)};
    }
    async function publish(input: Payload, checkpoint?: (diagnostic:MetaDiagnostic)=>Promise<void>):Promise<Receipt> {
        let diagnostic:MetaDiagnostic={phase:"VERIFY_TARGET"};
        const step:Step=async(phase,patch={})=>{
            diagnostic={...diagnostic,...patch,phase};
            if(checkpoint)await checkpoint(diagnostic);
        };
        try {
            await step("VERIFY_TARGET");
            if (!Object.prototype.hasOwnProperty.call(targets,input.channel) || input.accountId !== targets[input.channel].accountId || !validJobId.test(input.jobId) ||
                !Buffer.isBuffer(input.content) || input.content.length < 16 || input.content.length > 10*1024*1024 || !input.caption.trim() || input.caption.length > 2200 ||
                !(input.contentType === "IMAGE" ? input.mimeType === "image/png" : input.contentType === "SHORT_VIDEO" && input.mimeType === "video/mp4")) fail("META_INVALID_PAYLOAD");
            await verifyTargets();
            await step("CHECK_APPROVAL");
            const {aiGenerated}=await deps.assertApproved(input);
            const receipt=input.channel==="FACEBOOK"?(input.contentType==="IMAGE"?await facebookImage(input,step):await facebookReel(input,aiGenerated,step)):await instagram(input,aiGenerated,step);
            await step("RECEIPT_VERIFIED",{mediaId:receipt.externalId});
            return receipt;
        } catch(error) {
            if(checkpoint)await checkpoint({...diagnostic,...diagnosticFailure(error)});
            throw error;
        }
    }
    return {targets,publish,verifyTargets,verifyExistingFacebookReel,verifyExistingInstagramMedia};
}
