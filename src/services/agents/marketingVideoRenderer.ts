import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { access, copyFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const encoder = ["-an","-map_metadata","-1","-c:v","libx264","-threads","1","-preset","veryfast","-pix_fmt","yuv420p","-r","24","-b:v","320k","-maxrate","420k","-bufsize","840k","-movflags","+faststart"];
const bg = `color=c=0x0B1813:s=${REEL_WIDTH}x${REEL_HEIGHT}:r=24`;
async function copyFont(dir:string) {
    const candidates=[process.env.AGENT_MARKETING_VIDEO_FONT, "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf", "C:/Windows/Fonts/arialbd.ttf"].filter((x):x is string=>!!x);
    for (const candidate of candidates) {
        try { await access(candidate); await copyFile(candidate,join(dir,"font.ttf")); return; } catch { /* try next known path */ }
    }
    throw new Error("VIDEO_FONT_UNAVAILABLE");
}
async function label(dir:string,name:string,value:string,size:number,y:string|number,color="white",x="(w-tw)/2") {
    // Only controlled template strings, never any user or internal framework text.
    if (!/^[\x20-\x7e]{1,65}$/.test(value)) throw new Error("VIDEO_TEXT_INVALID");
    await writeFile(join(dir,`${name}.txt`),value,"utf8");
    return `drawtext=fontfile=font.ttf:textfile=${name}.txt:expansion=none:fontsize=${size}:fontcolor=${color}:x=${x}:y=${y}`;
}
async function card(dir:string, name:string, lines:readonly string[], cta:boolean, audience:string) {
    const filters = ["drawbox=x=52:y=162:w=92:h=6:color=0x2CE889:t=fill", "drawbox=x=52:y=1010:w=616:h=2:color=0x215B42:t=fill"];
    // A compact animated sound-wave motif, in the TuneReach brand colors.
    const waveHeights=[20,38,64,92,64,38,20];
    waveHeights.forEach((height,index)=>filters.push(`drawbox=x=${52+index*24}:y=${264-height/2}:w=10:h=${height}:color=0x2CE889:t=fill:enable='gte(t,${0.04*index})'`));
    filters.push(await label(dir,`${name}brand`,"TuneReach",40,94,"0x2CE889","52"));
    for (let i=0;i<lines.length;i++) {
        const y=380+i*86+(lines.length===2?40:0);
        filters.push(await label(dir,`${name}line${i}`,lines[i],64,`'${y}+20*max(0,1-t*3)'`,i===lines.length-1?"0x2CE889":"white","52"));
    }
    if (cta) {
        filters.push("drawbox=x=52:y=718:w=616:h=100:color=0x16CC78:t=fill");
        filters.push(await label(dir,`${name}cta`,audience==="ARTIST"?"Get Started Free":"Join as a curator",38,751,"0x08130F"));
    }
    filters.push(await label(dir,`${name}url`,"tunereach.app",32,1039,"0xDBF6E7"));
    await ffmpeg(dir,["-f","lavfi","-i",bg, "-vf",filters.join(","),"-t","3",...encoder,`${name}.mp4`]);
}
async function body(dir:string,reel:MarketingReelPlan,source:Buffer) {
    const definition=reelSource(reel.sourceKey)!;
    if (definition.contentType==="SHORT_VIDEO") {
        // Fixed, visually inspected excerpt of the exact approved master. No audio, no external URLs.
        await writeFile(join(dir,"source.mp4"),source);
        await ffmpeg(dir,["-protocol_whitelist","file,pipe","-ss","8.0","-t","6","-threads","1","-f","mov","-i","source.mp4","-vf",`scale=${REEL_WIDTH}:${REEL_HEIGHT},setsar=1,fps=24`,"-t","6",...encoder,"body.mp4"]);
        return;
    }
    await writeFile(join(dir,"source.png"),source);
    const labels=[await label(dir,"bodybrand","TuneReach",40,94,"0x2CE889","52")];
    for(let i=0;i<reel.creative.body.length;i++) labels.push(await label(dir,`bodyline${i}`,reel.creative.body[i],31,922+i*47,i===0?"white":"0x2CE889"));
    const filter=`[1:v]scale=580:660:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=620:710:(ow-iw)/2:(oh-ih)/2:color=0x0B1813,zoompan=z='1+0.035*on/144':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=620x710:fps=24,setsar=1[art];[0:v][art]overlay=x=(W-w)/2:y=205:shortest=1,${labels.join(",")}[out]`;
    await ffmpeg(dir,["-f","lavfi","-i",bg,"-protocol_whitelist","file,pipe","-loop","1","-framerate","24","-threads","1","-f","image2","-c:v","png","-i","source.png","-filter_complex",filter,"-map","[out]","-t","6",...encoder,"body.mp4"]);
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
        await copyFont(dir);
        await card(dir,"hook",reel.creative.hook,false,reel.plan.audience);
        await body(dir,reel,source);
        await card(dir,"end",reel.plan.audience==="ARTIST"?["Your music.","Your reach."]:["Your playlist.","Your rules."],true,reel.plan.audience);
        await writeFile(join(dir,"concat.txt"),"file 'hook.mp4'\nfile 'body.mp4'\nfile 'end.mp4'\n","utf8");
        // Use only the existing recording in the pinned, founder-approved master.
        // 5s through 17s aligns its original 8s–14s body excerpt with the 3s hook.
        // No synthesis, looping, padding, replacement audio or external fetch.
        await writeFile(join(dir,"soundtrack.mp4"),soundtrack);
        await ffmpeg(dir,["-f","concat","-safe","1","-protocol_whitelist","file,pipe","-i","concat.txt","-protocol_whitelist","file,pipe","-ss","5","-f","mov","-i","soundtrack.mp4","-map","0:v:0","-map","1:a:0","-c:v","copy","-af","volume=0.85,afade=t=in:st=0:d=0.15,afade=t=out:st=11.6:d=0.4","-c:a","aac","-b:a","96k","-t",String(REEL_SECONDS),"-map_metadata","-1","-movflags","+faststart","reel.mp4"],10000);
        const path=join(dir,"reel.mp4");
        const info=await stat(path);
        if(info.size<16 || info.size>REEL_MAX_BYTES) throw new Error("VIDEO_OUTPUT_SIZE");
        await verifyMp4(dir);
        const result=await readFile(path);
        if(result.subarray(4,8).toString("ascii")!=="ftyp") throw new Error("VIDEO_OUTPUT_INVALID");
        return result;
    } finally { try { if(dir) await rm(dir,{recursive:true,force:true}); } finally { busy=false; } }
}
