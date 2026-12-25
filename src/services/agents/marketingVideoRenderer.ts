import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PREMIUM_VISUAL_KEY } from "./marketingMediaCatalog";
import { REEL_MAX_BYTES, REEL_SOUNDTRACK_KEY, reelSource, type MarketingReelPlan } from "./marketingVideoPlan";

export const REEL_WIDTH = 720;
export const REEL_HEIGHT = 1280;
export const REEL_SECONDS = 12;
// One in-process render, one encoder thread, bounded output and wall time.
let busy = false;
async function ffmpeg(cwd: string, args: string[], timeout = 30000) {
    const binary = process.env.AGENT_MARKETING_FFMPEG_PATH || "ffmpeg";
    return new Promise<void>((resolve, reject) => {
        execFile(binary, ["-nostdin","-hide_banner","-loglevel","error","-y","-filter_threads","1","-filter_complex_threads","1",...args],
            {cwd, timeout, maxBuffer:128*1024, windowsHide:true, killSignal:"SIGKILL", encoding:"utf8"}, err => {
                if (err) reject(new Error("VIDEO_ENCODER_UNAVAILABLE_OR_FAILED")); else resolve();
            });
    });
}
async function verifyMp4(dir:string) {
    const binary = process.env.AGENT_MARKETING_FFPROBE_PATH || "ffprobe";
    const output=await new Promise<string>((resolve,reject)=>{
        execFile(binary,["-v","error","-show_entries","stream=codec_type,codec_name,width,height,pix_fmt,duration:format=duration","-of","json","reel.mp4"],
            {cwd:dir,timeout:10000,maxBuffer:64*1024,windowsHide:true,killSignal:"SIGKILL",encoding:"utf8"},(err,stdout)=>err?reject(new Error("VIDEO_PROBE_FAILED")):resolve(stdout));
    });
    const info=JSON.parse(output) as {streams?:Array<{codec_type?:string;codec_name?:string;width?:number;height?:number;pix_fmt?:string;duration?:string}>;format?:{duration?:string}};
    const video=info.streams?.find(s=>s.codec_type==="video");
    const audio=info.streams?.find(s=>s.codec_type==="audio");
    const duration=Number(info.format?.duration);
    if(info.streams?.length!==2||video?.codec_name!=="h264"||video.width!==REEL_WIDTH||video.height!==REEL_HEIGHT||video.pix_fmt!=="yuv420p"||audio?.codec_name!=="aac"||!Number.isFinite(Number(audio.duration))||Math.abs(Number(audio.duration)-REEL_SECONDS)>0.1||!Number.isFinite(duration)||Math.abs(duration-REEL_SECONDS)>0.1)throw new Error("VIDEO_OUTPUT_INVALID");
}
// Render only approved local visual masters. Assets are deliberately versioned with the source.
const designDir=()=>join(process.cwd(),"assets","tunereach-reels");
const segmentEncoder=["-an","-map_metadata","-1","-c:v","libx264","-threads","1","-preset","veryfast","-crf","20","-pix_fmt","yuv420p","-r","24","-movflags","+faststart"];
const sceneStarts={MATCH:10,PITCH:14,LIBRARY:18} as const;
const green="0x34E78A";
async function prepareDesign(dir:string) {
    // Bundled Inter under the SIL OFL; identical typography on Windows and Render.
    await copyFile(join(designDir(),"Inter_700Bold.ttf"),join(dir,"bold.ttf"));
    await copyFile(join(designDir(),"Inter_400Regular.ttf"),join(dir,"regular.ttf"));
}
async function label(dir:string,name:string,value:string,size:number,y:number,color="white",regular=false,delay=0) {
    if(!/^[\x20-\x7e]{1,65}$/.test(value))throw new Error("VIDEO_TEXT_INVALID");
    await writeFile(join(dir,name+".txt"),value,"utf8");
    const alpha=delay===0?"1":`'clip((t-${delay})/0.32,0,1)'`;
    const yy=delay===0?String(y):`'${y}+10*max(0,1-(t-${delay})/0.38)'`;
    return `drawtext=fontfile=${regular?"regular":"bold"}.ttf:textfile=${name}.txt:expansion=none:fontsize=${size}:fontcolor=${color}:x=56:y=${yy}:alpha=${alpha}:shadowcolor=black@0.18:shadowx=0:shadowy=1`;
}
async function segment(dir:string,start:number,duration:number,name:string,filters:string[]) {
    await ffmpeg(dir,["-protocol_whitelist","file,pipe","-ss",String(start),"-threads","1","-f","mov","-i","visual.mp4",
        "-map","0:v:0","-vf",[...filters,"setsar=1","fps=24","format=yuv420p"].join(","),"-t",String(duration),...segmentEncoder,name+".mp4"],60000);
}
async function artistVideo(dir:string,reel:MarketingReelPlan,source:Buffer) {
    if(reel.sourceKey!==PREMIUM_VISUAL_KEY||!reel.creative.scene||!Object.prototype.hasOwnProperty.call(sceneStarts,reel.creative.scene)) throw new Error("PREMIUM_VISUAL_REQUIRED");
    await writeFile(join(dir,"visual.mp4"),source);
    const hook=reel.creative.hook;
    if(hook.length<1||hook.length>2||reel.creative.body.length!==2)throw new Error("VIDEO_TEXT_INVALID");
    const first=["drawbox=x=56:y=766:w=66:h=5:color=0x22D876:t=fill"];
    for(let i=0;i<hook.length;i++)first.push(await label(dir,"hook"+i,hook[i],i===0?66:68,796+i*74,i===hook.length-1&&hook.length>1?green:"white",false,i*.08));
    first.push(await label(dir,"kicker",reel.creative.kicker||"Make your next move count.",29,970,"0xE2E9E5",true,.25));
    await segment(dir,.2,3.5,"intro",first);
    await segment(dir,sceneStarts[reel.creative.scene],4,"product",[
        await label(dir,"body0",reel.creative.body[0],60,238),
        await label(dir,"body1",reel.creative.body[1],66,307,green,false,.08),
        await label(dir,"productLabel","TuneReach in action",24,1034,"0xD5E8DC",true)
    ]);
    await segment(dir,5.5,4.5,"outro",[
        "drawbox=x=56:y=725:w=66:h=5:color=0x22D876:t=fill",
        await label(dir,"end0","Your Music.",64,755),
        await label(dir,"end1","Your Reach.",64,829,green,false,.08),
        await label(dir,"cta","Get started free",32,938,"white",false,.25),
        "drawbox=x=56:y=985:w=243:h=3:color=0x34E78A:t=fill",
        await label(dir,"url","tunereach.app",26,1011,"0xCFE8D9",true,.25)
    ]);
    await writeFile(join(dir,"concat.txt"),"file 'intro.mp4'\nfile 'product.mp4'\nfile 'outro.mp4'\n","utf8");
}
async function curatorVideo(dir:string,source:Buffer) {
    // Curator visuals are approved portrait posters, not real motion footage. The entire art stays
    // readable while the camera gently pushes in. No blank title cards, inventing UI or new imagery.
    await writeFile(join(dir,"source.png"),source);
    const filter="[0:v]split=2[back][front];[back]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,boxblur=24:2,eq=brightness=-0.16:saturation=0.8,setsar=1[bg];[front]scale=600:800:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=620:820:(ow-iw)/2:(oh-ih)/2:color=0x091510,zoompan=z='1+0.022*on/287':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=620x820:fps=24,setsar=1[art];[bg][art]overlay=50:210:shortest=1,format=yuv420p[out]";
    await ffmpeg(dir,["-protocol_whitelist","file,pipe","-loop","1","-framerate","24","-threads","1","-f","image2","-c:v","png","-i","source.png",
        "-filter_complex",filter,"-map","[out]","-t","12",...segmentEncoder,"poster.mp4"],90000);
    await writeFile(join(dir,"concat.txt"),"file 'poster.mp4'\n","utf8");
}
async function encodeFinal(dir:string) {
    const input=["-f","concat","-safe","1","-protocol_whitelist","file,pipe","-i","concat.txt"];
    const encoder=["-c:v","libx264","-threads","1","-preset","fast","-b:v","380k","-maxrate","500k","-bufsize","1000k","-pix_fmt","yuv420p","-passlogfile","reel-pass"];
    // Two-pass keeps the premium design within the existing 768 KiB allocation.
    await ffmpeg(dir,[...input,"-map","0:v:0","-an",...encoder,"-pass","1","-t","12","-f","null","-"],90000);
    await ffmpeg(dir,[...input,"-protocol_whitelist","file,pipe","-ss","5","-f","mov","-i","soundtrack.mp4",
        "-map","0:v:0","-map","1:a:0",...encoder,"-pass","2",
        "-af","volume=0.85,afade=t=in:st=0:d=0.15,afade=t=out:st=11.6:d=0.4","-c:a","aac","-b:a","96k","-t","12",
        "-map_metadata","-1","-movflags","+faststart","reel.mp4"],90000);
}
export async function renderMarketingVideo(reel:MarketingReelPlan,source:Buffer,soundtrack:Buffer):Promise<Buffer> {
    const def=reelSource(reel.sourceKey);
    if (!def || !Buffer.isBuffer(source) || source.length>10*1024*1024 || createHash("sha256").update(source).digest("hex")!==def.sha256) throw new Error("VIDEO_SOURCE_NOT_REVIEWED");
    const audioDef=reelSource(REEL_SOUNDTRACK_KEY)!;
    if (!Buffer.isBuffer(soundtrack) || soundtrack.length>10*1024*1024 || createHash("sha256").update(soundtrack).digest("hex")!==audioDef.sha256) throw new Error("VIDEO_SOUNDTRACK_NOT_REVIEWED");
    if (busy) throw new Error("VIDEO_RENDER_BUSY");
    busy=true;
    let dir:string|undefined;
    try {
        dir=await mkdtemp(join(tmpdir(),"tunereach-reel-"));
        if(reel.plan.audience==="ARTIST") {
            await prepareDesign(dir);
            await artistVideo(dir,reel,source);
        } else {
            if(def.contentType!=="IMAGE"||def.audience!=="CURATOR")throw new Error("VIDEO_SOURCE_NOT_REVIEWED");
            await curatorVideo(dir,source);
        }
        // Only the founder-approved excerpt of the existing recording is used.
        await writeFile(join(dir,"soundtrack.mp4"),soundtrack);
        await encodeFinal(dir);
        const path=join(dir,"reel.mp4");
        const info=await stat(path);
        if(info.size<16 || info.size>REEL_MAX_BYTES) throw new Error("VIDEO_OUTPUT_SIZE");
        await verifyMp4(dir);
        const result=await readFile(path);
        if(result.subarray(4,8).toString("ascii")!=="ftyp") throw new Error("VIDEO_OUTPUT_INVALID");
        return result;
    } finally { try { if(dir) await rm(dir,{recursive:true,force:true}); } finally { busy=false; } }
}
