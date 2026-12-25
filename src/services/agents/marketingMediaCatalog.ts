export type MarketingMediaDefinition = {
    key: string;
    title: string;
    audience: "ARTIST" | "CURATOR";
    contentType: "IMAGE" | "SHORT_VIDEO";
    sourceOnly?: true;
};

export const PREMIUM_VISUAL_KEY = "artist-premium-visuals-v2" as const;

export const MARKETING_MEDIA_LIMIT_BYTES =
    40 * 1024 * 1024;

export const MARKETING_FILE_LIMIT_BYTES =
    10 * 1024 * 1024;

export const marketingMediaCatalog:
    readonly MarketingMediaDefinition[] = [
        {
            key: "artist-independent-music",
            title: "Independent Artist, Unlimited Ambition",
            audience: "ARTIST",
            contentType: "IMAGE"
        },
        {
            key: "artist-your-music-your-reach",
            title: "Your Music. Your Reach.",
            audience: "ARTIST",
            contentType: "IMAGE"
        },
        {
            key: "artist-playlist-discovery",
            title: "Find the Right Playlists",
            audience: "ARTIST",
            contentType: "IMAGE"
        },
        {
            key: "artist-music-community",
            title: "Connect With Independent Music",
            audience: "ARTIST",
            contentType: "IMAGE"
        },
        {
            key: "artist-trial",
            title: "Start Your 7-Day Free Trial",
            audience: "ARTIST",
            contentType: "IMAGE"
        },
        {
            key: "artist-playlist-promotion",
            title: "5 Music Pitching Mistakes",
            audience: "ARTIST",
            contentType: "IMAGE"
        },
        {
            key: "artist-know-your-roots-video",
            title: "Your Music. Your Reach. - Know Your Roots",
            audience: "ARTIST",
            contentType: "SHORT_VIDEO"
        },
        {
            key: PREMIUM_VISUAL_KEY,
            title: "Premium Reel visual master (internal source only)",
            audience: "ARTIST",
            contentType: "SHORT_VIDEO",
            sourceOnly: true
        },
        {
            key: "curator-great-music",
            title: "Great Music. Less Searching.",
            audience: "CURATOR",
            contentType: "IMAGE"
        },
        {
            key: "curator-your-rules",
            title: "Your Playlist. Your Rules.",
            audience: "CURATOR",
            contentType: "IMAGE"
        },
        {
            key: "curator-less-admin",
            title: "Less Admin. More Listening.",
            audience: "CURATOR",
            contentType: "IMAGE"
        },
        {
            key: "curator-next-sound",
            title: "Discover the Next Sound",
            audience: "CURATOR",
            contentType: "IMAGE"
        },
        {
            key: "curator-receive-listen-review",
            title: "Receive. Listen. Review.",
            audience: "CURATOR",
            contentType: "IMAGE"
        },
        {
            key: "curator-find-music",
            title: "Find Music Worth Sharing",
            audience: "CURATOR",
            contentType: "IMAGE"
        }
    ];

export function getMarketingMediaDefinition(key: string) {
    return marketingMediaCatalog.find(
        asset => asset.key === key
    ) ?? null;
}