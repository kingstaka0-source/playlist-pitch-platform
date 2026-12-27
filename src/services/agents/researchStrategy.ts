export type ResearchLeadType =
    "ARTIST" | "CURATOR" | "PARTNER";

export type ResearchQuery = {
    query: string;
    leadType: ResearchLeadType;
    genre: string;
};

const researchDays = [
    {
        genre: "reggae",
        artist: "independent reggae artist new single release official website",
        curator: "independent reggae playlist curator music submissions free submissions",
        partner: "reggae music magazine independent artist submissions"
    },
    {
        genre: "dancehall",
        artist: "emerging independent dancehall artist new music release",
        curator: "dancehall playlist curator submit music free submissions",
        partner: "caribbean music radio independent artist submissions"
    },
    {
        genre: "dub",
        artist: "independent dub music artist new release",
        curator: "dub music playlist curator submissions free submissions",
        partner: "dub reggae music blog independent artists"
    },
    {
        genre: "afrobeats",
        artist: "independent afrobeats artist new single release",
        curator: "afrobeats playlist curator music submissions free submissions",
        partner: "african music magazine emerging independent artists"
    },
    {
        genre: "soul",
        artist: "independent soul R&B artist new music release",
        curator: "independent soul R&B playlist curator submissions free submissions",
        partner: "soul music blog independent artist submissions"
    },
    {
        genre: "hiphop",
        artist: "independent hip hop artist new single release",
        curator: "independent hip hop playlist curator submit music free submissions",
        partner: "hip hop music magazine emerging independent artists"
    },
    {
        genre: "world music",
        artist: "independent world music artist new album release",
        curator: "world music playlist curator music submissions free submissions",
        partner: "world music media independent artist promotion"
    }
];

export function getDailyResearchQueries(
    now: Date = new Date()
): ResearchQuery[] {
    const day = researchDays[now.getUTCDay()];

    return [
        {
            query: day.artist,
            leadType: "ARTIST",
            genre: day.genre
        },
        {
            query: day.curator,
            leadType: "CURATOR",
            genre: day.genre
        },
        {
            query: day.partner,
            leadType: "PARTNER",
            genre: day.genre
        }
    ];
}
