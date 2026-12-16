import type { MarketingAudience } from "./marketingStrategy";

type ImageTheme = {
    topic: string;
    headline: string;
    caption: string;
    assetKey: string;
};

const artistImages: ImageTheme[] = [
    {
        assetKey: "artist-playlist-promotion",
        topic: "Playlist pitching",
        headline: "Make your pitch personal.",
        caption: "Avoid common pitching mistakes. Discover relevant playlists and prepare personalized music submissions with TuneReach."
    },
    {
        assetKey: "artist-independent-music",
        topic: "Independent artists",
        headline: "Independent Artist. Unlimited Ambition.",
        caption: "Your independence is your strength. Organize your music promotion and connect with relevant curators."
    },
    {
        assetKey: "artist-your-music-your-reach",
        topic: "Music promotion",
        headline: "Your Music. Your Reach.",
        caption: "Take control of your music promotion with an organized workspace built for independent artists."
    },
    {
        assetKey: "artist-playlist-discovery",
        topic: "Playlist discovery",
        headline: "Find the Right Playlists.",
        caption: "Focus on playlists that genuinely suit your sound, rather than submitting your music everywhere."
    },
    {
        assetKey: "artist-music-community",
        topic: "Independent music connections",
        headline: "Connect With Independent Music.",
        caption: "Build meaningful connections between artists, playlist curators and the independent music community."
    },
    {
        assetKey: "artist-trial",
        topic: "Getting started with TuneReach",
        headline: "Explore Your 7-Day Trial.",
        caption: "Discover whether TuneReach fits your music promotion workflow. Trial and subscription terms apply."
    }
];

const curatorImages: ImageTheme[] = [
    {
        assetKey: "curator-great-music",
        topic: "Music discovery",
        headline: "Great Music. Less Searching.",
        caption: "Receive track submissions in one organized workspace and spend more time discovering independent music."
    },
    {
        assetKey: "curator-your-rules",
        topic: "Curator independence",
        headline: "Your Playlist. Your Rules.",
        caption: "Listen, review and decide which tracks genuinely fit your playlist. The final decision remains yours."
    },
    {
        assetKey: "curator-less-admin",
        topic: "Curator workflow",
        headline: "Less Admin. More Listening.",
        caption: "Simplify your submission workflow and focus on selecting music your audience will appreciate."
    },
    {
        assetKey: "curator-next-sound",
        topic: "Discover emerging artists",
        headline: "Discover the Next Sound.",
        caption: "Give emerging independent artists an opportunity to introduce their music to your playlist."
    },
    {
        assetKey: "curator-receive-listen-review",
        topic: "Music submissions",
        headline: "Receive. Listen. Review.",
        caption: "Manage incoming music submissions, listen at your own pace and maintain full creative control."
    },
    {
        assetKey: "curator-find-music",
        topic: "Playlist quality",
        headline: "Find Music Worth Sharing.",
        caption: "Discover independent tracks that match your musical direction and enrich your listeners' experience."
    }
];

export function getMarketingImageTheme(
    audience: MarketingAudience,
    day: number,
    slot: number
) {
    const images = audience === "ARTIST"
        ? artistImages
        : curatorImages;

    const slots = audience === "ARTIST"
        ? [4, 6]
        : [1, 3, 7];

    const position = slots.indexOf(slot);

    if (position === -1) {
        throw new Error("INVALID_MARKETING_IMAGE_SLOT");
    }

    const week = Math.floor(day / 8);

    const index =
        ((week * slots.length + position) % images.length +
            images.length) % images.length;

    return {
        ...images[index],
        audience,
        contentType: "IMAGE" as const
    };
}