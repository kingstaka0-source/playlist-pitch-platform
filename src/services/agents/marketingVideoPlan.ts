import type { MarketingAudience, MarketingPlan } from "./marketingStrategy";
import type { selectMarketingFramework } from "./marketingFramework";

// Only these reviewed source masters can be used. Matching key alone is not consent
// or evidence that the file is the same artwork. The founder must also enable derivative rendering.
const sources = {
    "artist-playlist-promotion": { audience: "ARTIST", contentType: "IMAGE", sha256: "629da21f38a27b206445f8832df506753f10504bb3c4eb6de8f48a1606820d27" },
    "artist-independent-music": { audience: "ARTIST", contentType: "IMAGE", sha256: "11f0cdcb009976e61438c76e58b2261f7ece4cb5eb450d5b026355dfbcc689b7" },
    "artist-your-music-your-reach": { audience: "ARTIST", contentType: "IMAGE", sha256: "5104784691320dc8577a00b53eedc428dbe70abf360dd3e7ab809e7ab75d0fe7" },
    "curator-your-rules": { audience: "CURATOR", contentType: "IMAGE", sha256: "939c9f2b7fd84b3634cee714c955087b6e6de19c8555fed0a07f02a31be44057" },
    "curator-less-admin": { audience: "CURATOR", contentType: "IMAGE", sha256: "ad8cc1959b4a381e95e4162ffd41df95804f855a3ac1894fb8a7ad4f21ddd7a2" },
    "curator-great-music": { audience: "CURATOR", contentType: "IMAGE", sha256: "eff3b9fa586ced0917089824911e455e2fe3d4a32a967ee3418f7bd566a875a8" },
    // Exact founder-supplied 30s master. Founder explicitly approved reuse of its existing soundtrack in TuneReach Reels.
    "artist-know-your-roots-video": { audience: "ARTIST", contentType: "SHORT_VIDEO", sha256: "f5e806e420ce2a11fb081d1ff62c9824774eb2c6cb198f637518747368447695" }
} as const;
export type ReelSourceKey = keyof typeof sources;
export const REEL_SOUNDTRACK_KEY = "artist-know-your-roots-video" as const;
export const REEL_KEY_PREFIX = "generated-reel-v1-";
export const REEL_MAX_BYTES = 768 * 1024;
export const REEL_TOTAL_BYTES = 8 * 1024 * 1024;
export const REEL_REGISTERED_BY = "MARKETING_VIDEO_ENGINE_V1";

export function reelSource(key: string) {
    return Object.prototype.hasOwnProperty.call(sources, key) ? sources[key as ReelSourceKey] : null;
}
export function reelSourcePrefix(key: string) { return `${REEL_KEY_PREFIX}${key}--`; }
export function parseGeneratedReelKey(key: string) {
    if (!key.startsWith(REEL_KEY_PREFIX)) return null;
    const parts = key.slice(REEL_KEY_PREFIX.length).split("--");
    if (parts.length !== 2 || !/^\d{4}-\d{2}-\d{2}$/.test(parts[1])) return null;
    const source = reelSource(parts[0]);
    return source ? { sourceKey: parts[0] as ReelSourceKey, date: parts[1], audience: source.audience } : null;
}

type Creative = {
    sourceKey: ReelSourceKey;
    headline: string;
    hook: readonly string[];
    body: readonly string[];
    caption: string;
};
const tips: readonly Creative[] = [
    { sourceKey:"artist-playlist-promotion", headline:"Make your pitch personal.", hook:["Don't send", "the same pitch", "to everyone."], body:["Explain why your track fits.", "Keep it personal."], caption:"Listen to the playlist first. Introduce your release, describe its sound and explain why it fits the curator's selection." },
    { sourceKey:"artist-playlist-promotion", headline:"Keep your pitch short.", hook:["A better pitch", "starts here."], body:["Who you are. How it sounds.", "One clear listening link."], caption:"Give a curator the essentials: your artist name, a short description of the sound and one listening link. Make every sentence useful." },
    { sourceKey:"artist-independent-music", headline:"Pitch the right playlists.", hook:["More pitches", "isn't always", "better."], body:["Prioritize genuine fit.", "Respect submission guidelines."], caption:"Focus on playlists that genuinely suit the music. A thoughtful submission is more relevant than sending your track indiscriminately." }
];
const artistDemo: readonly Creative[] = [
    { sourceKey:"artist-know-your-roots-video", headline:"Find playlists that fit.", hook:["New release?", "Find relevant", "playlists."], body:[], caption:"See a short excerpt of the TuneReach playlist discovery workflow. Prepare your release and explore relevant playlist opportunities." },
    { sourceKey:"artist-know-your-roots-video", headline:"From track to playlist discovery.", hook:["Your track.", "The right", "opportunities."], body:[], caption:"A glimpse of TuneReach: organize your track and explore playlist opportunities that may suit its sound." }
];
const curatorDemo: Creative = { sourceKey:"curator-less-admin", headline:"Make time for music.", hook:["Less admin.", "More listening."], body:["Organize submissions.", "Keep the final decision yours."], caption:"Organize your submissions and spend more time listening. TuneReach helps streamline curator workflows." };
const artistEducation: readonly Creative[] = [
    { sourceKey:"artist-independent-music", headline:"Plan your next release.", hook:["Before you", "release music..."], body:["Prepare artwork and details.", "Research relevant playlists."], caption:"Prepare your release artwork, artist information and a clear music description before pitching. Research the playlists that genuinely fit your sound." },
    { sourceKey:"artist-your-music-your-reach", headline:"Build a music promotion routine.", hook:["Your music", "needs a plan."], body:["Find relevant opportunities.", "Track your submissions."], caption:"Keep an organized record of your submissions. Learn which curators are relevant to your music and respect their submission preferences." }
];
const curatorEducation: readonly Creative[] = [
    { sourceKey:"curator-your-rules", headline:"Your playlist. Your rules.", hook:["Good curation", "starts with", "a clear identity."], body:["Set clear genre guidelines.", "Choose tracks on their merits."], caption:"Describe the music you are looking for and review tracks on their merits. The final playlist decision remains with the curator." },
    { sourceKey:"curator-great-music", headline:"Discover music on your terms.", hook:["Find music", "worth sharing."], body:["Review at your own pace.", "Focus on your listeners."], caption:"Listen carefully to submissions and select tracks that genuinely suit your playlist identity and audience." }
];
const acquisition: readonly Creative[] = [
    { sourceKey:"artist-your-music-your-reach", headline:"Your music. Your reach.", hook:["You make", "the music."], body:["Find relevant playlists.", "Prepare personal pitches."], caption:"Explore relevant playlists, prepare personalized pitches and organize your music promotion in TuneReach." },
    { sourceKey:"artist-independent-music", headline:"Independent artist. Unlimited ambition.", hook:["Independent", "artist?"], body:["Organize your next release.", "Make your pitch personal."], caption:"Take control of your music promotion. Prepare your release, discover relevant playlist opportunities and organize pitches in one workspace." }
];
export type MarketingReelPlan = { plan: MarketingPlan; creative: Creative; sourceKey: ReelSourceKey };
export function chooseMarketingReel(plan: MarketingPlan, strategy: ReturnType<typeof selectMarketingFramework>): MarketingReelPlan | null {
    const week = Math.floor((strategy.date.getTime()/86400000+3)/7);
    function pick(items: readonly Creative[]) { return items[((week%items.length)+items.length)%items.length]; }
    let creative: Creative;
    let audience: MarketingAudience = plan.audience;
    switch (strategy.report.weeklySlot) {
        case "ARTIST_TIPS": audience="ARTIST"; creative=pick(tips); break;
        case "PRODUCT_DEMO": creative=audience==="ARTIST"?pick(artistDemo):curatorDemo; break;
        case "MUSIC_EDUCATION": creative=audience==="ARTIST"?pick(artistEducation):pick(curatorEducation); break;
        case "ARTIST_ACQUISITION": audience="ARTIST"; creative=pick(acquisition); break;
        default: return null;
    }
    const brand = strategy.report.brandTheme==="INDEPENDENT_MUSIC" ? "Independent music deserves to be heard." : strategy.report.brandTheme==="CURATOR_INDEPENDENCE"&&audience==="CURATOR" ? "Your playlist. Your rules." : "";
    return { creative, sourceKey: creative.sourceKey, plan: { ...plan, audience, contentType:"SHORT_VIDEO",
        headline: creative.headline, topic: strategy.report.weeklySlot==="PRODUCT_DEMO"&&audience==="CURATOR"?"Curator workflow overview":strategy.report.weeklySlot==="MUSIC_EDUCATION"?"Music education":plan.topic,
        caption:[creative.caption,brand].filter(Boolean).join("\n\n"),
        assetKey:`${reelSourcePrefix(creative.sourceKey)}${plan.date}`,
        callToAction:audience==="ARTIST"?"Get Started Free":"Join as a curator",
        destinationUrl:audience==="ARTIST"?"https://tunereach.app":"https://tunereach.app/for-curators" } };
}
