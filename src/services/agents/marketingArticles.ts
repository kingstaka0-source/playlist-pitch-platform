import type { MarketingPlan } from "./marketingStrategy";

type MarketingArticle = {
    key: string;
    topic: string;
    headline: string;
    caption: string;
    articleBody: string;
};

const artistArticles: MarketingArticle[] = [
    {
        key: "independent-music-promotion",
        topic: "Independent music promotion",
        headline: "How to Promote Your Music as an Independent Artist",
        caption: "Learn how to plan your release, find relevant playlists and build meaningful relationships with music curators.",
        articleBody: [
            "Releasing great music is only part of an independent artist's journey. Building an audience takes preparation, consistency and meaningful connections with people who believe in your sound.",
            "Start before release day\nPrepare your artwork, artist biography, release information and short promotional videos before your track becomes available. Make it easy for listeners and music professionals to understand your identity.",
            "Find the right playlists\nFocus on playlists that genuinely fit your genre, mood and audience. Listen to their existing selections before submitting your music. A smaller, relevant playlist can be a better fit than a large playlist with a completely different audience.",
            "Write a personal pitch\nExplain who you are, what makes your release interesting and why it fits the curator's selection. Avoid generic messages or promises about streaming numbers.",
            "Build lasting relationships\nKeep track of submissions and responses. Respect a curator's decisions and preferred submission process. A rejection today does not mean you cannot build a professional relationship in the future.",
            "Create an organized promotion workflow\nTuneReach helps independent artists organize playlist discovery and music promotion in one workspace. Explore TuneReach at https://tunereach.app."
        ].join("\n\n")
    },
    {
        key: "effective-playlist-pitch",
        topic: "Writing an effective playlist pitch",
        headline: "How to Write a Playlist Pitch That Respects the Curator",
        caption: "Create a clear, relevant music pitch that helps playlist curators understand your release without wasting their time.",
        articleBody: [
            "A good playlist pitch is not simply a request to add a song. It introduces your music, explains its relevance and respects the curator's creative independence.",
            "Research the playlist first\nListen to several tracks and understand the musical direction. Consider whether your track actually complements the playlist rather than assuming every playlist in your genre is suitable.",
            "Keep your introduction short\nIntroduce your artist name, track title and musical style. Explain one or two distinctive qualities of your release. Avoid sending a long biography unless the curator specifically requests it.",
            "Explain the connection\nTell the curator why you believe your track fits their audience. A specific observation about the playlist is more useful than generic compliments.",
            "Provide the necessary information\nInclude an appropriate listening link, release date and relevant genre information. Use the preferred submission channel and avoid sending unsolicited attachments.",
            "Respect the outcome\nCurators should be free to accept or reject a track. A pitch is an introduction, not a guarantee of placement.",
            "TuneReach provides a workspace for independent artists to organize their music promotion and create personalized pitches. Discover more at https://tunereach.app."
        ].join("\n\n")
    },
    {
        key: "independent-release-checklist",
        topic: "Independent music release planning",
        headline: "A Practical Music Release Checklist for Independent Artists",
        caption: "Prepare your next independent release with a simple checklist covering artwork, promotion, playlist research and follow-ups.",
        articleBody: [
            "Independent artists manage many responsibilities before releasing new music. A structured checklist can reduce unnecessary stress and help you focus on the creative side of your release.",
            "Prepare your release materials\nConfirm your final audio master, artwork, artist name, credits and release date. Keep your promotional materials together so they are easy to find.",
            "Define your audience\nDescribe the genre, mood and listeners your music is most likely to connect with. These details can help you identify suitable media platforms, playlist curators and communities.",
            "Plan your promotional content\nPrepare short videos, photographs and release announcements. Use authentic content that reflects your identity instead of making unrealistic promises about your music.",
            "Organize playlist submissions\nResearch relevant playlists and respect the submission requirements of each curator. Keep a record of where you have submitted your track and when.",
            "Review your progress\nAfter release day, monitor the responses you receive and evaluate which promotional activities are effective. Focus on meaningful engagement rather than guaranteed streaming outcomes.",
            "TuneReach helps artists organize their playlist promotion workflow. Learn more at https://tunereach.app."
        ].join("\n\n")
    }
];

const curatorArticles: MarketingArticle[] = [
    {
        key: "manage-music-submissions",
        topic: "Managing music submissions",
        headline: "How Playlist Curators Can Manage Music Submissions",
        caption: "Discover practical ways to organize incoming tracks and spend more time discovering independent music.",
        articleBody: [
            "Playlist curators play an important role in independent music discovery. However, managing submissions from multiple channels can become time-consuming.",
            "Centralize your incoming tracks\nKeeping submissions in one organized workspace can reduce the time spent searching through emails, direct messages and separate spreadsheets.",
            "Define your playlist direction\nMake your preferred genres, musical moods and submission expectations clear. This helps artists understand whether their music is a suitable fit before submitting.",
            "Create a listening routine\nSet aside time to review music rather than responding to every submission immediately. Evaluate each track according to its musical relevance and the expectations of your listeners.",
            "Keep your decisions organized\nRecording accepted, rejected and pending submissions helps prevent duplicate reviews. It also makes your workflow easier to manage as your playlist grows.",
            "Protect your creative independence\nYou should remain free to choose the music featured in your playlist. No submission should guarantee placement.",
            "TuneReach connects independent artists and playlist curators through an organized submission experience. Discover the platform at https://tunereach.app."
        ].join("\n\n")
    },
    {
        key: "discover-independent-artists",
        topic: "Discovering independent artists",
        headline: "How Playlist Curators Can Discover More Independent Artists",
        caption: "Build a more diverse music discovery workflow while maintaining the identity and quality of your playlists.",
        articleBody: [
            "Discovering emerging musicians is one of the most rewarding parts of playlist curation. With so much new music available, however, finding relevant tracks can take considerable time.",
            "Develop a clear musical identity\nIdentify the genres, moods and listening experiences that define your playlist. A consistent musical direction can help attract artists whose work fits your audience.",
            "Welcome relevant submissions\nAn organized submission process gives independent artists a clearer opportunity to introduce their music. Ask for the information you actually need to evaluate a track.",
            "Explore beyond established names\nGive lesser-known artists a fair listening opportunity. Their musical quality and relevance may be more important to your playlist than their current popularity.",
            "Review music on your own terms\nChoose a listening routine that suits your schedule. Maintain full control over your selections and avoid arrangements that require you to guarantee playlist placement.",
            "Continue building your community\nStrong relationships between artists and curators can support a healthier independent music ecosystem.",
            "TuneReach helps bring artists and curators together while respecting the curator's final decision. Visit https://tunereach.app."
        ].join("\n\n")
    },
    {
        key: "playlist-curator-workflow",
        topic: "Playlist curator workflow",
        headline: "Less Administration, More Listening: A Guide for Playlist Curators",
        caption: "Simplify your playlist submission workflow and focus on selecting music that genuinely fits your listeners.",
        articleBody: [
            "Curating music should be about discovery, creativity and creating a meaningful listening experience. Administrative work can easily take time away from those priorities.",
            "Reduce unnecessary submission channels\nReceiving music through many unrelated inboxes makes it harder to remember which tracks you have already reviewed. Consider using a consistent submission workflow.",
            "Communicate your preferences\nClearly describe the genres, moods and styles you are interested in. Artists can then prepare more relevant submissions instead of sending music without context.",
            "Separate listening from administration\nCreate dedicated listening sessions and review tracks at a pace that works for you. Keep short notes when necessary and avoid collecting information that does not help your selection process.",
            "Maintain playlist quality\nA growing number of submissions should not change your artistic standards. Evaluate whether each track fits the playlist and its listeners.",
            "Keep the final decision yours\nIndependent curation depends on honest musical judgment. Artists can introduce their music, but the decision to include it should remain with the curator.",
            "Explore TuneReach for a more organized independent music submission experience at https://tunereach.app."
        ].join("\n\n")
    }
];

export function getMarketingArticle(
    plan: MarketingPlan,
    options?: { preferredKeys: readonly string[]; usedKeys: readonly string[] }
): MarketingArticle | null {

    if (plan.contentType !== "SEO_ARTICLE") {
        return null;
    }

    const library = plan.audience === "ARTIST"
        ? artistArticles
        : curatorArticles;

    const day = Math.floor(
        Date.parse(`${plan.date}T00:00:00.000Z`) / 86400000
    );

    const rotation = Math.floor(day / 8);

    const index =
        ((rotation % library.length) + library.length) %
        library.length;

    if (options) {
        const used = new Set(options.usedKeys);
        for (const key of options.preferredKeys) {
            const preferred = library.find(item => item.key === key && !used.has(item.key));
            if (preferred) return preferred;
        }
        for (let offset = 0; offset < library.length; offset++) {
            const next = library[(index + offset) % library.length];
            if (!used.has(next.key)) return next;
        }
        // All catalog articles already exist: preserve the existing deduplication behavior.
    }
    return library[index];
}
