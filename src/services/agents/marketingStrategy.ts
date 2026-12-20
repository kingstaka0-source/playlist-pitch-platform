import { getMarketingImageTheme } from "./marketingMediaRotation";

export type MarketingAudience =
    "ARTIST" | "CURATOR";

export type MarketingContentType =
    "IMAGE" | "SHORT_VIDEO" | "SEO_ARTICLE";

export type MarketingPlan = {
    date: string;
    audience: MarketingAudience;
    contentType: MarketingContentType;
    topic: string;
    headline: string;
    caption: string;
    hashtags: string[];
    callToAction: string;
    destinationUrl: string;
    assetKey: string | null;
    approvalRequired: true;
    publishingAllowed: false;
    apiRequests: 0;
    estimatedCostUsd: 0;
};

const themes = [
    {
        audience: "ARTIST",
        contentType: "SHORT_VIDEO",
        topic: "Independent music promotion",
        headline: "Your Music. Your Reach.",
        caption: "Discover relevant playlists and manage your music promotion with TuneReach.",
        assetKey: "artist-know-your-roots-video"
    },
    {
        audience: "CURATOR",
        contentType: "IMAGE",
        topic: "Playlist discovery",
        headline: "Great music. Less searching.",
        caption: "Receive track submissions in one place. Spend more time discovering music.",
        assetKey: "curator-great-music"
    },
    {
        audience: "ARTIST",
        contentType: "SEO_ARTICLE",
        topic: "Music promotion for independent artists",
        headline: "How to promote your music independently",
        caption: "A practical guide to preparing your release, discovering relevant playlists and writing a personal pitch.",
        assetKey: null
    },
    {
        audience: "CURATOR",
        contentType: "IMAGE",
        topic: "Curator independence",
        headline: "Your playlist. Your rules.",
        caption: "Listen, review and decide which tracks fit your playlist.",
        assetKey: "curator-your-rules"
    },
    {
        audience: "ARTIST",
        contentType: "IMAGE",
        topic: "Playlist pitching",
        headline: "Make your pitch personal.",
        caption: "Create tailored music pitches and organize your promotion in one workspace.",
        assetKey: "artist-playlist-promotion"
    },
    {
        audience: "CURATOR",
        contentType: "SEO_ARTICLE",
        topic: "Receiving music submissions",
        headline: "How playlist curators can manage music submissions",
        caption: "Practical tips for discovering independent artists and organizing incoming tracks.",
        assetKey: null
    },
    {
        audience: "ARTIST",
        contentType: "IMAGE",
        topic: "Independent artists",
        headline: "Created by musicians. Built for musicians.",
        caption: "Take control of your music promotion with TuneReach.",
        assetKey: "artist-independent-music"
    },
    {
        audience: "CURATOR",
        contentType: "IMAGE",
        topic: "Curator workflow",
        headline: "Less admin. More listening.",
        caption: "Manage incoming tracks in one workspace and focus on the music.",
        assetKey: "curator-less-admin"
    }
] as const;

export function getDailyMarketingPlan(
    now: Date = new Date(),
    preference?: { audience: MarketingAudience; contentType: MarketingContentType }
): MarketingPlan {

    const day = Math.floor(
        Date.UTC(
            now.getUTCFullYear(),
            now.getUTCMonth(),
            now.getUTCDate()
        ) / 86400000
    );

    const defaultSlot =
        ((day % themes.length) + themes.length) % themes.length;
    const preferredSlots = preference
        ? themes.map((theme, index) => ({ theme, index })).filter(({ theme }) =>
            theme.audience === preference.audience && theme.contentType === preference.contentType)
        : [];
    const slot = preferredSlots.length
        ? preferredSlots[((day % preferredSlots.length) + preferredSlots.length) % preferredSlots.length].index
        : defaultSlot;

    const scheduledTheme = themes[slot];

    const theme = scheduledTheme.contentType === "IMAGE"
        ? getMarketingImageTheme(
            scheduledTheme.audience,
            day,
            slot
        )
        : scheduledTheme;

    return {
        date: now.toISOString().slice(0, 10),
        audience: theme.audience,
        contentType: theme.contentType,
        topic: theme.topic,
        headline: theme.headline,
        caption: theme.caption,
        hashtags: theme.audience === "ARTIST"
            ? [
                "#TuneReach",
                "#IndependentArtist",
                "#MusicPromotion",
                "#PlaylistPitching"
            ]
            : [
                "#TuneReach",
                "#PlaylistCurator",
                "#MusicDiscovery",
                "#IndependentMusic"
            ],
        callToAction: theme.audience === "ARTIST"
            ? "Get Started Free"
            : "Join as a curator",
        destinationUrl: "https://tunereach.app",
        assetKey: theme.assetKey,
        approvalRequired: true,
        publishingAllowed: false,
        apiRequests: 0,
        estimatedCostUsd: 0
    };
}
