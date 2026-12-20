import type { MarketingAudience, MarketingContentType, MarketingPlan } from "./marketingStrategy";

export const GLOBAL_MARKETING_FRAMEWORK_KEY = "__current_plan_v1__";
export type MarketingFramework = {
    annualMessage: string;
    quarterlySpotlight: string;
    weeklyFormat: string;
};
type WeeklyFormat = "ARTIST_TIPS" | "PRODUCT_DEMO" | "CURATOR_RECRUITMENT" | "MUSIC_EDUCATION" | "ARTIST_ACQUISITION" | "COMMUNITY" | "REVIEW";
type Focus = "BOTH" | "CURATOR" | "ARTIST" | "UNMAPPED" | "EXPIRED" | "FUTURE" | "NONE";
type Brand = "INDEPENDENT_MUSIC" | "CURATOR_INDEPENDENCE" | "UNMAPPED" | "NONE";
type Preference = { audience: MarketingAudience; contentType: MarketingContentType };

const weekdays = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"] as const;
const formats: Record<string, WeeklyFormat> = {
    "artist tips":"ARTIST_TIPS",
    "product demo":"PRODUCT_DEMO",
    "curator recruitment":"CURATOR_RECRUITMENT",
    "music education":"MUSIC_EDUCATION",
    "artist acquisition":"ARTIST_ACQUISITION",
    "community":"COMMUNITY",
    "review":"REVIEW"
};
const DAY = 86400000;
export function amsterdamMarketingDay(now: Date) {
    const parts = new Intl.DateTimeFormat("en-GB", {timeZone:"Europe/Amsterdam",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);
    const get = (type:string) => parts.find(part=>part.type===type)?.value;
    const date = new Date(`${get("year")}-${get("month")}-${get("day")}T00:00:00.000Z`);
    if(!Number.isFinite(date.getTime())) throw new Error("INVALID_MARKETING_DATE");
    return date;
}
export function readWeeklyFormat(value: string, day: typeof weekdays[number]): WeeklyFormat | null {
    if(!value || value.length>180) return null;
    // The founder's weekly field is a restricted set of day labels, never an executable prompt.
    const re = /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s*:\s*/gi;
    const matches = [...value.matchAll(re)];
    if(!matches.length || new Set(matches.map(m=>m[1].toLowerCase())).size!==matches.length ||
        value.slice(0,matches[0].index).trim()!=="") return null;
    const index = matches.findIndex(m=>m[1].toLowerCase()===day.toLowerCase());
    if(index<0) return null;
    const start=matches[index].index!+matches[index][0].length;
    const end=matches[index+1]?.index??value.length;
    const key=value.slice(start,end).trim().replace(/[.;]+$/,"").trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(formats,key)?formats[key]:null;
}
function brandTheme(text:string):Brand {
    if(!text.trim())return "NONE";
    if(/\bindependent (music|artists?)\b/i.test(text))return "INDEPENDENT_MUSIC";
    if(/\bcurator (independence|control)\b|\byour playlist[,. ]+your rules\b/i.test(text))return "CURATOR_INDEPENDENCE";
    return "UNMAPPED";
}
function focusTheme(text:string,date:Date):Focus {
    if(!text.trim())return "NONE";
    const quarter=/\bQ([1-4])\s+(20\d{2})\b/i.exec(text);
    if(quarter){
        const target=Number(quarter[2])*4+Number(quarter[1])-1;
        const current=date.getUTCFullYear()*4+Math.floor(date.getUTCMonth()/3);
        if(target<current)return "EXPIRED";
        if(target>current+1)return "FUTURE";
    }
    const artist=/\b(artists?|pro customers?|subscribers?)\b/i.test(text);
    const curator=/\bcurators?\b/i.test(text);
    return artist&&curator?"BOTH":curator?"CURATOR":artist?"ARTIST":"UNMAPPED";
}
export function selectMarketingFramework(framework:MarketingFramework|null, now:Date) {
    const date=amsterdamMarketingDay(now);
    const weekday=weekdays[(date.getUTCDay()+6)%7];
    const format=framework?readWeeklyFormat(framework.weeklyFormat,weekday):null;
    const brand=brandTheme(framework?.annualMessage??"");
    const focus=focusTheme(framework?.quarterlySpotlight??"",date);
    const week=Math.floor((date.getTime()/DAY+3)/7);
    function flexible(otherDay=false):MarketingAudience {
        if(focus==="CURATOR")return "CURATOR";
        if(focus==="ARTIST")return "ARTIST";
        return ((week+(otherDay?1:0))%2===0)?"ARTIST":"CURATOR";
    }
    let preference:Preference|undefined;
    switch(format){
        case "ARTIST_TIPS":preference={audience:"ARTIST",contentType:"IMAGE"};break;
        case "PRODUCT_DEMO":preference={audience:focus==="CURATOR"?"CURATOR":"ARTIST",contentType:"IMAGE"};break;
        case "CURATOR_RECRUITMENT":preference={audience:"CURATOR",contentType:"IMAGE"};break;
        case "MUSIC_EDUCATION":preference={audience:flexible(),contentType:"SEO_ARTICLE"};break;
        case "ARTIST_ACQUISITION":preference={audience:"ARTIST",contentType:"SHORT_VIDEO"};break;
        case "COMMUNITY":preference={audience:flexible(true),contentType:"IMAGE"};break;
    }
    return {
        date, preference, reviewOnly:format==="REVIEW",
        report:{frameworkStatus:framework?(format?"WEEKLY_FORMAT_APPLIED":"ROTATION_FALLBACK"):"NOT_CONFIGURED",weekday,
            weeklySlot:format??"DEFAULT_ROTATION",brandTheme:brand,spotlightFocus:focus}
    };
}
type Strategy = ReturnType<typeof selectMarketingFramework>;
const topics:Partial<Record<WeeklyFormat,string>>={
    ARTIST_TIPS:"Practical artist pitching tip",
    PRODUCT_DEMO:"TuneReach product workflow",
    CURATOR_RECRUITMENT:"Curator recruitment",
    ARTIST_ACQUISITION:"Independent artist acquisition",
    COMMUNITY:"Independent music community"
};
const artistTips=[
    "Before pitching, listen to the playlist and explain why your track fits.",
    "Keep your pitch short: introduce your release, describe its sound and share a suitable listening link.",
    "Prepare your artwork, release details and a clear track description before contacting curators.",
    "Keep a record of your submissions and respect each curator's preferred process."
];
const artistLines:Partial<Record<WeeklyFormat,string>>={
    PRODUCT_DEMO:"Prepare your track, organize relevant playlist opportunities and keep your pitches in one workspace.",
    ARTIST_ACQUISITION:"Start organizing your next release and approach relevant playlists with a personalized pitch.",
    COMMUNITY:"Build meaningful connections in independent music. Respect every curator's creative decision."
};
const curatorLines:Partial<Record<WeeklyFormat,string>>={
    PRODUCT_DEMO:"Organize track submissions and review music on your own terms.",
    CURATOR_RECRUITMENT:"Discover independent music and manage submissions while keeping full control over your playlist.",
    COMMUNITY:"Give emerging artists a fair listening opportunity and keep your playlist identity your own."
};
export function applyMarketingFramework(plan:MarketingPlan,strategy:Strategy):MarketingPlan {
    const slot=strategy.report.weeklySlot as WeeklyFormat;
    // Existing SEO catalog copy and publication behavior remain entirely unchanged.
    if(plan.contentType==="SEO_ARTICLE")return plan;
    const week=Math.floor((strategy.date.getTime()/DAY+3)/7);
    const line=slot==="ARTIST_TIPS"&&plan.audience==="ARTIST"
        ? artistTips[((week%artistTips.length)+artistTips.length)%artistTips.length]
        : plan.audience==="ARTIST"?artistLines[slot]:curatorLines[slot];
    const brand=strategy.report.brandTheme==="INDEPENDENT_MUSIC"
        ? "Independent music deserves to be heard."
        : strategy.report.brandTheme==="CURATOR_INDEPENDENCE"&&plan.audience==="CURATOR"
            ? "Your playlist. Your rules." : "";
    // Only controlled public copy is added. Never copy internal objectives, financial targets,
    // free-text scheduling instructions or user-entered links to a public caption.
    const caption=[plan.caption,line,brand].filter((value):value is string=>!!value)
        .filter((value,index,all)=>all.findIndex(item=>item.toLowerCase()===value.toLowerCase())===index)
        .join("\n\n");
    return {...plan,topic:topics[slot]??plan.topic,caption,
        destinationUrl:strategy.preference&&plan.audience==="CURATOR"?"https://tunereach.app/for-curators":plan.destinationUrl};
}
