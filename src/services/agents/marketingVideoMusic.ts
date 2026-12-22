// A small original instrumental bed synthesized from primitives. Never samples, copies
// or takes audio from a registered master. No external API or media downloads.
export function originalReelAudio(seed: number, seconds = 12): Buffer {
    const rate=44100;
    const n=Math.round(rate*seconds);
    const pcm=Buffer.alloc(44+n*2);
    pcm.write("RIFF",0);pcm.writeUInt32LE(pcm.length-8,4);pcm.write("WAVEfmt ",8);
    pcm.writeUInt32LE(16,16);pcm.writeUInt16LE(1,20);pcm.writeUInt16LE(1,22);
    pcm.writeUInt32LE(rate,24);pcm.writeUInt32LE(rate*2,28);pcm.writeUInt16LE(2,32);pcm.writeUInt16LE(16,34);
    pcm.write("data",36);pcm.writeUInt32LE(n*2,40);
    // 100 BPM, restrained bass / percussion / soft chord pulses, deliberately non-lyrical.
    const beat=0.6, tau=2*Math.PI;
    const progressions=[[146.83,174.61,220],[130.81,164.81,196],[116.54,146.83,174.61],[98,130.81,155.56]];
    let state=(seed>>>0)||1, prev=0;
    for(let i=0;i<n;i++) {
        const t=i/rate, b=t/beat, k=Math.floor(b), phase=(b-k)*beat;
        const chord=progressions[(Math.floor(k/4)+seed%4)%4];
        state=(Math.imul(state,1664525)+1013904223)>>>0;
        const noise=state/2147483648-1, bright=noise-prev;prev=noise;
        const kick=(k%4===0||k%4===2)?0.18*Math.sin(tau*(53*phase+2.6*(1-Math.exp(-phase*34))))*Math.exp(-phase*16):0;
        const hatPhase=(b*2-Math.floor(b*2))*beat/2;
        const hat=0.022*bright*Math.exp(-hatPhase*58);
        const rim=k%4===1||k%4===3?0.035*noise*Math.exp(-phase*29)+0.028*Math.sin(tau*287*phase)*Math.exp(-phase*43):0;
        const off=phase-beat/2;
        const bassPhase=(b*2-Math.floor(b*2))*beat/2;
        const f=chord[0]/2;
        const bass=0.12*(Math.sin(tau*f*bassPhase)+0.22*Math.sin(tau*f*2*bassPhase))*Math.min(1,bassPhase*120)*Math.exp(-bassPhase*6);
        let pluck=0;
        if(off>=0) for(const note of chord) pluck+=0.019*(Math.sin(tau*note*off)+0.1*Math.sin(tau*note*2*off))*Math.min(1,off*100)*Math.exp(-off*12);
        const fade=Math.min(1,t/0.04,(seconds-t)/0.28);
        pcm.writeInt16LE(Math.round(Math.max(-0.9,Math.min(0.9,(kick+hat+rim+bass+pluck)*fade))*32767),44+i*2);
    }
    return pcm;
}
