import type { PrismaClient } from "@prisma/client";

import { createResearchBudget } from "./researchBudget";

import {
    getDailyResearchQueries,
    type ResearchQuery,
    type ResearchLeadType
} from "./researchStrategy";

type SearchResult = {
    title?: string;
    url?: string;
    description?: string;
};

export function classifyCandidate(
    item: SearchResult,
    research: ResearchQuery
) {
    if (
        !item ||
        typeof item.url !== "string" ||
        typeof item.title !== "string"
    ) return null;

    let url: URL;

    try {
        url = new URL(item.url);
    } catch {
        return null;
    }

    if (
        url.protocol !== "https:" ||
        url.username ||
        url.password
    ) return null;

    url.hash = "";
    url.search = "";

    const host = url.hostname.toLowerCase().replace(/^www\./, "");

    const excluded = [
        "playlistsupply.com",
        "playlistmap.com",
        "isitagoodplaylist.com",
        "playlistdock.com",
        "pitchplus.app",
        "magicnothing.xyz",
        "submithub.com",
        "groover.co",
        "one-submit.com",
        "droptrack.com",
        "soundplate.com",
        "submitlink.io",
        "playlistpartner.com",
        "playlistlookup.com",
        "playlistpilot.com",
        "playlistpilot.io",
        "playlistpilot.app",
        "imusician.pro",
        "spotify.com",
        "apple.com",
        "amazon.com",
        "qobuz.com",
        "reddit.com",
        "youtube.com",
        "facebook.com",
        "instagram.com",
        "tiktok.com"
    ];

    if (excluded.some(domain =>
        host === domain || host.endsWith("." + domain)
    )) return null;

    const name = item.title
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();

    // A search result is a research reference, not a verified person or organisation.
    // Prefer specific pages over generic indexes and query-shaped SEO titles.
    if (!name || name.length > 160 || url.href.length > 500) return null;

    const path = url.pathname.toLowerCase();
    if (/(?:^|\/)(?:category|categories|tag|tags|archive|archives|search|author|authors|page)(?:\/|$)/.test(path)) {
        return null;
    }
    if (/\b(?:archives|directory|directories|list of|top \d+|best \d+|find \d+|curator database|curators with contact info|playlist pitching service|playlist pitching platform)\b/i.test(name)) {
        return null;
    }
    if (/^(?:singles|albums|releases|new music|news|home|artists|playlists)\s*(?:[|–—-]|$)/i.test(name)) {
        return null;
    }

    const text = `${name} ${item.description || ""}`.toLowerCase();

    const genrePatterns: Record<string, RegExp> = {
    reggae: /\b(reggae|roots reggae|caribbean)\b/i,
    dancehall: /\b(dancehall|reggae|caribbean)\b/i,
    dub: /\b(dub|reggae)\b/i,
    afrobeats: /\b(afrobeats?|afropop|afrobeat|african music)\b/i,
    soul: /\b(soul|r&b|rnb|rhythm and blues)\b/i,
    hiphop: /\b(hip[\s-]?hop|rap)\b/i,
    "world music": /\b(world music|global music|traditional music)\b/i
};

const genrePattern = genrePatterns[research.genre];

if (!genrePattern || !genrePattern.test(text)) {
    return null;
}

const partnerSignal =
    /\b(radio|blog|magazine|media platform|music news|airplay|music publication)\b/i;

const curatorSignal =
    /\b(playlist|curator|playlist submissions)\b/i;

const artistSignal =
    /\b(artist|musician|singer|rapper|band|songwriter|producer)\b/i;

const releaseSignal =
    /\b(single|album|ep|release|discography|new music)\b/i;

let leadType: ResearchLeadType;
let priority: "HIGH" | "MEDIUM";

switch (research.leadType) {
    case "ARTIST":
        if (
            partnerSignal.test(text) ||
            curatorSignal.test(text) ||
            !artistSignal.test(text) ||
            !releaseSignal.test(text)
        ) {
            return null;
        }

        leadType = "ARTIST";
        priority = "MEDIUM";
        break;

    case "CURATOR":
        if (
            partnerSignal.test(text) ||
            !curatorSignal.test(text) ||
            /\b(?:find (?:[a-z&-]+ ){0,5}playlist curators|find (?:spotify )?curators|playlist directories|curator lists|curator contacts|pitching (?:tool|service|platform)|music distribution)\b/i.test(text)
        ) {
            return null;
        }

        leadType = "CURATOR";
        priority = "MEDIUM";
        break;

    case "PARTNER":
        if (!partnerSignal.test(text)) {
            return null;
        }

        leadType = "PARTNER";
        priority = "MEDIUM";
        break;

    default:
        return null;
}

    return {
        name,
        leadType,
        priority,
        sourceUrl: url.href,
        identityKey: url.href.replace(/\/$/, ""),
        ...(leadType === "CURATOR" ? {
            evidence: {
                submissionCostStatus: "UNKNOWN",
                submissionCostVerificationRequired: true
            }
        } : {}),
        sourceType: "BRAVE_STORAGE_RIGHTS" as const
    };
}

export function createLeadResearcher(prisma: PrismaClient) {

    const budget = createResearchBudget(prisma);

    async function discover() {
        const report = {
            agent: "LEAD_RESEARCHER",
            status: "DISABLED",
            apiRequests: 0,
            candidatesFound: 0,
            candidatesRegistered: 0,
            candidatesVerified: 0,
            duplicatesSkipped: 0,
            filteredOut: 0,
            failedRequests: 0,
            emailsSent: 0,
            estimatedCostUsd: 0
        };

        if (
            process.env.AGENT_RESEARCH_ENABLED !== "true" ||
            process.env.BRAVE_STORAGE_RIGHTS_ENABLED !== "true"
        ) {
            return report;
        }

        const key = process.env.BRAVE_SEARCH_API_KEY;

        if (!key) {
            report.status = "NOT_CONFIGURED";
            return report;
        }

        report.status = "COMPLETED";

        const seen = new Set<string>();

        const queries = getDailyResearchQueries();

for (const research of queries) {
            const reservation = await budget.reserveRequest();

            if (!reservation.allowed) {
                report.status = reservation.reason;
                break;
            }

            report.apiRequests++;
            report.estimatedCostUsd =
                Number((report.apiRequests * 0.01).toFixed(2));

            let results: SearchResult[];

            try {
                const params = new URLSearchParams({
                    q: research.query,
                    count: "10"
                });

                const response = await fetch(
                    "https://api.search.brave.com/res/v1/web/search?" + params,
                    {
                        headers: {
                            Accept: "application/json",
                            "X-Subscription-Token": key
                        },
                        redirect: "error",
                        signal: AbortSignal.timeout(30000)
                    }
                );

                if (!response.ok) {
                    throw new Error("BRAVE_HTTP_" + response.status);
                }

                const data = await response.json() as {
                    web?: { results?: SearchResult[] }
                };

                results = Array.isArray(data.web?.results)
                    ? data.web.results
                    : [];

            } catch {
                await budget.finishRequest(
                    reservation.reservationId,
                    false
                );

                report.failedRequests++;
                report.status = "SEARCH_UNAVAILABLE";
                break;
            }

            const requestReport = await prisma.$transaction(async tx => {
                let found = 0;
                let registered = 0;
                let duplicates = 0;
                let filteredOut = 0;

                for (const item of results) {
                    const candidate = classifyCandidate(item, research);

                    if (!candidate) {
                        filteredOut++;
                        continue;
                    }

                    const identityKey =
                        "brave:" +
                        candidate.leadType.toLowerCase() +
                        ":" +
                        candidate.identityKey.toLowerCase();

                    // A publication can appear as several article URLs in one search run.
                    // Group partner references by exact website host for this run only.
                    const partnerKey = candidate.leadType === "PARTNER"
                        ? "partner-host:" + new URL(candidate.sourceUrl).hostname.toLowerCase().replace(/^www\./, "")
                        : null;
                    if (seen.has(identityKey) || (partnerKey && seen.has(partnerKey))) {
                        duplicates++;
                        continue;
                    }

                    seen.add(identityKey);
                    if (partnerKey) seen.add(partnerKey);
                    found++;

                    const result = await tx.agentLead.createMany({
                        data: [{
                            ...candidate,
                            identityKey,
                            status: "PENDING_REVIEW",
                            identityVerified: false,
                            contactVerified: false,
                            consentVerified: false,
                            outreachAllowed: false
                        }],
                        skipDuplicates: true
                    });

                    registered += result.count;
                    duplicates += 1 - result.count;
                }

                const completed = await tx.agentRun.updateMany({
                    where: {
                        id: reservation.reservationId,
                        agent: "LEAD_RESEARCHER",
                        mode: "BRAVE_REQUEST",
                        status: "RUNNING"
                    },
                    data: {
                        status: "COMPLETED",
                        completedAt: new Date(),
                        candidatesFound: found,
                        candidatesVerified: 0,
                        databaseWrites: 2 + registered,
                        report: {
                            candidatesRegistered: registered,
                            duplicatesSkipped: duplicates,
                            filteredOut
                        }
                    }
                });

                if (completed.count !== 1) {
                    throw new Error("RESEARCH_RESERVATION_NOT_ACTIVE");
                }

                return { found, registered, duplicates, filteredOut };
            }, {
                timeout: 30000
            }).catch(async () => {
                await budget.finishRequest(
                    reservation.reservationId,
                    false
                );

                return null;
            });

            if (!requestReport) {
                report.failedRequests++;
                report.status = "REGISTRATION_UNAVAILABLE";
                break;
            }

            report.candidatesFound += requestReport.found;
            report.candidatesRegistered += requestReport.registered;
            report.duplicatesSkipped += requestReport.duplicates;
            report.filteredOut += requestReport.filteredOut;
        }

        return report;
    }

    return { discover };
}
