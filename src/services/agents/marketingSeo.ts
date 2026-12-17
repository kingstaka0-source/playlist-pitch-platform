import type { PrismaClient } from "@prisma/client";
import { readFile } from "node:fs/promises";

// Search Console data never enters the public article body, email, or an AI API.
const PROPERTY = "sc-domain:tunereach.app";
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const DAY = 86400000;
const ROW_LIMIT = 100;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY = 20 * 60 * 60 * 1000;
const STRATEGY_MAX_AGE = 14 * DAY;

type Metrics = {
    clicks: number;
    impressions: number;
    ctr: number | null;
    position: number | null;
};
type Row = Metrics & { key: string };
type Period = { startDate: string; endDate: string };
const ARTICLE_RULES = [
    { key: "independent-music-promotion", pattern: /\b(music promotion|promot(?:e|ing) (?:my |your |independent )?music|independent artist promotion)\b/i },
    { key: "effective-playlist-pitch", pattern: /\b(playlist pitch(?:ing|es)?|pitch (?:my |your )?(?:music|song|track)|pitch to (?:playlist )?curators)\b/i },
    { key: "independent-release-checklist", pattern: /\b(music release (?:plan|checklist)|release checklist|release planning)\b/i },
    { key: "manage-music-submissions", pattern: /\b(manag(?:e|ing) (?:music |track )?submissions|music submission workflow)\b/i },
    { key: "discover-independent-artists", pattern: /\b(discover(?:ing)? independent artists|find independent artists|music discovery for curators)\b/i },
    { key: "playlist-curator-workflow", pattern: /\b(playlist curator workflow|playlist curator tools|playlist curation workflow)\b/i }
] as const;

function object(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown> : null;
}

function dateKey(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10);
}

export function getSeoPeriods(now: Date) {
    // Search Console dates use Pacific time. Anchor to Monday for consistent retries.
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(now);
    const part = (name: string) => Number(parts.find(p => p.type === name)?.value);
    const date = Date.UTC(part("year"), part("month") - 1, part("day"));
    const monday = date - ((new Date(date).getUTCDay() + 6) % 7) * DAY;
    // End on Friday before this week, allowing time for data finalization.
    const end = monday - 3 * DAY;
    const start = end - 27 * DAY;
    return {
        weekKey: dateKey(monday),
        current: { startDate: dateKey(start), endDate: dateKey(end) },
        previous: { startDate: dateKey(start - 28 * DAY), endDate: dateKey(start - DAY) }
    };
}

class SeoFailure extends Error {
    constructor(readonly code: string) { super(code); }
}

function count(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        throw new SeoFailure("SEO_INVALID_RESPONSE");
    }
    return value;
}

function metrics(raw: unknown): Metrics {
    const row = object(raw);
    if (!row) throw new SeoFailure("SEO_INVALID_RESPONSE");
    const clicks = count(row.clicks);
    const impressions = count(row.impressions);
    const ctr = row.ctr;
    const position = row.position;
    if (typeof ctr !== "number" || !Number.isFinite(ctr) || ctr < 0 || ctr > 1 ||
        typeof position !== "number" || !Number.isFinite(position) || position < 0) {
        throw new SeoFailure("SEO_INVALID_RESPONSE");
    }
    return { clicks, impressions, ctr: impressions ? ctr : null, position: impressions ? position : null };
}

function resultRows(raw: unknown): unknown[] {
    const value = object(raw);
    if (!value) throw new SeoFailure("SEO_INVALID_RESPONSE");
    if (value.rows === undefined) return [];
    if (!Array.isArray(value.rows) || value.rows.length > ROW_LIMIT) {
        throw new SeoFailure("SEO_INVALID_RESPONSE");
    }
    return value.rows;
}

function totals(raw: unknown) {
    const rows = resultRows(raw);
    if (rows.length === 0) return { clicks: 0, impressions: 0, ctr: null, position: null, hasRows: false };
    if (rows.length !== 1) throw new SeoFailure("SEO_INVALID_RESPONSE");
    return { ...metrics(rows[0]), hasRows: true };
}

function publicPage(key: string): string | null {
    try {
        const url = new URL(key);
        if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash ||
            !["tunereach.app", "www.tunereach.app"].includes(url.hostname)) return null;
        if (!/^\/(?:pricing|for-curators|privacy|terms|articles(?:\/[a-z0-9-]{1,120})?)?\/?$/.test(url.pathname)) return null;
        return url.href;
    } catch { return null; }
}

function dimensionRows(raw: unknown, dimension: "query" | "page" | "country"): Row[] {
    const output: Row[] = [];
    for (const rawRow of resultRows(raw)) {
        const row = object(rawRow);
        if (!row || !Array.isArray(row.keys) || row.keys.length !== 1 || typeof row.keys[0] !== "string") {
            throw new SeoFailure("SEO_INVALID_RESPONSE");
        }
        let key: string | null = row.keys[0];
        if (dimension === "page") key = publicPage(key);
        if (dimension === "country" && !/^[a-z]{3}$/i.test(key ?? "")) key = null;
        if (dimension === "query" && key && (key.length > 160 || /[\x00-\x1f\x7f]/.test(key))) key = null;
        if (key) output.push({ key, ...metrics(row) });
    }
    return output.sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks).slice(0, 30);
}

export function deriveSeoAdvice(current: Metrics, queries: Row[]) {
    const smallSample = current.impressions < 100;
    const articlePriorities = smallSample ? [] : ARTICLE_RULES.map(rule => {
        const relevant = queries.filter(row => rule.pattern.test(row.key));
        return { key: rule.key, impressions: relevant.reduce((sum, row) => sum + row.impressions, 0), matchingQueries: relevant.length };
    }).filter(row => row.impressions >= 10).sort((a, b) => b.impressions - a.impressions);
    const recommendations: string[] = [];
    if (smallSample) recommendations.push("Limited search data: continue the planned content rotation. Do not infer demand or ranking trends from this sample.");
    else if (articlePriorities.length) recommendations.push("Prioritize an unpublished guide matching observed search intent on the next scheduled SEO article day.");
    else recommendations.push("No strong match to the existing guide library. Continue the planned content rotation and review search terms manually.");
    recommendations.push("Review public page performance and keep articles subject to founder approval. Search results do not guarantee rankings or conversions.");
    return { smallSample, articlePriorities, recommendations };
}

async function jsonRequest(url: string, init: RequestInit, tokenRequest = false): Promise<unknown> {
    try {
        const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20000), cache: "no-store" });
        if (!res.ok) {
            if (tokenRequest) throw new SeoFailure(res.status === 429 ? "SEO_RATE_LIMITED" : "SEO_TOKEN_EXCHANGE_FAILED");
            if (res.status === 401 || res.status === 403) throw new SeoFailure("SEO_PROPERTY_ACCESS_DENIED");
            if (res.status === 429) throw new SeoFailure("SEO_RATE_LIMITED");
            throw new SeoFailure("SEO_GOOGLE_REQUEST_FAILED");
        }
        return await res.json();
    } catch (error) {
        if (error instanceof SeoFailure) throw error;
        throw new SeoFailure(tokenRequest ? "SEO_TOKEN_EXCHANGE_FAILED" : "SEO_GOOGLE_REQUEST_FAILED");
    }
}

async function credentials() {
    const file = process.env.GSC_OAUTH_CREDENTIALS_FILE ||
        (process.env.RENDER === "true" ? "/etc/secrets/google-search-console-oauth.json" : "");
    if (!file) throw new SeoFailure("SEO_CREDENTIALS_MISSING");
    try {
        const value = object(JSON.parse(await readFile(file, "utf8")));
        if (!value || value.type !== "authorized_user" || typeof value.client_id !== "string" ||
            !value.client_id.endsWith(".apps.googleusercontent.com") || typeof value.client_secret !== "string" ||
            !value.client_secret || typeof value.refresh_token !== "string" || !value.refresh_token) {
            throw new Error("Invalid configuration");
        }
        return { client_id: value.client_id, client_secret: value.client_secret, refresh_token: value.refresh_token };
    } catch { throw new SeoFailure("SEO_CREDENTIALS_MISSING_OR_INVALID"); }
}

async function collect(periods: ReturnType<typeof getSeoPeriods>, counters: { searchRequests: number; oauthRequests: number }) {
    const auth = await credentials();
    counters.oauthRequests++;
    const token = object(await jsonRequest("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...auth, grant_type: "refresh_token" })
    }, true));
    if (!token || typeof token.access_token !== "string" || !token.access_token ||
        (typeof token.scope === "string" && token.scope.trim() !== SCOPE)) {
        throw new SeoFailure("SEO_TOKEN_SCOPE_INVALID");
    }
    const accessToken = token.access_token;
    async function query(period: Period, dimension?: "query" | "page" | "country") {
        counters.searchRequests++;
        return jsonRequest(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(PROPERTY)}/searchAnalytics/query`, {
            method: "POST",
            headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({ ...period, type: "web", dataState: "final",
                aggregationType: dimension === "page" ? "byPage" : "byProperty",
                ...(dimension ? { dimensions: [dimension] } : {}), rowLimit: dimension ? ROW_LIMIT : 1 })
        });
    }
    const current = totals(await query(periods.current));
    const previous = totals(await query(periods.previous));
    const queries = dimensionRows(await query(periods.current, "query"), "query");
    const pages = dimensionRows(await query(periods.current, "page"), "page");
    const countries = dimensionRows(await query(periods.current, "country"), "country");
    return {
        version: 1, property: PROPERTY, searchType: "web", dataState: "final", timezone: "America/Los_Angeles",
        current, previous, queries, pages, countries,
        ...deriveSeoAdvice(current, queries),
        notes: ["Totals use domain property aggregation, including subdomains.", "Lists show up to 30 of the top 100 rows returned by Google; anonymized queries are omitted by Google, and only known public pages are shown. Row totals may differ from domain totals.", "A missing totals row means no returned data; average position and CTR are null when there are no impressions."]
    };
}

export async function collectWeeklyMarketingSeo(prisma: PrismaClient, now = new Date()) {
    const counters = { searchRequests: 0, oauthRequests: 0 };
    if (process.env.AGENT_SEO_ENABLED !== "true") return { status: "DISABLED", ...counters };
    const periods = getSeoPeriods(now);
    const { weekKey } = periods;
    const inserted = await prisma.marketingSeoSnapshot.createMany({
        data: [{ weekKey, startDate: periods.current.startDate, endDate: periods.current.endDate,
            previousStartDate: periods.previous.startDate, previousEndDate: periods.previous.endDate,
            status: "RUNNING", attempts: 1, startedAt: now }], skipDuplicates: true
    });
    let attempt = 1;
    if (inserted.count !== 1) {
        const existing = await prisma.marketingSeoSnapshot.findUniqueOrThrow({ where: { weekKey } });
        if (existing.status === "COMPLETED") return { status: "ALREADY_COLLECTED", weekKey, ...counters };
        if (existing.attempts >= MAX_ATTEMPTS || existing.startedAt.getTime() > now.getTime() - RETRY_DELAY) {
            return { status: existing.attempts >= MAX_ATTEMPTS ? "ATTEMPT_LIMIT" : "RETRY_LATER", weekKey, ...counters };
        }
        const claim = await prisma.marketingSeoSnapshot.updateMany({
            where: { weekKey, attempts: existing.attempts, status: { in: ["RUNNING", "FAILED"] },
                startedAt: { lte: new Date(now.getTime() - RETRY_DELAY) } },
            data: { status: "RUNNING", attempts: { increment: 1 }, startedAt: now, completedAt: null, error: null }
        });
        if (!claim.count) return { status: "ALREADY_CLAIMED", weekKey, ...counters };
        attempt = existing.attempts + 1;
    }
    let status: "COMPLETED" | "FAILED" = "COMPLETED";
    let errorCode: string | null = null;
    let data: Awaited<ReturnType<typeof collect>> | null = null;
    try { data = await collect(periods, counters); }
    catch (error) {
        status = "FAILED";
        errorCode = error instanceof SeoFailure ? error.code : "SEO_COLLECTION_FAILED";
    }
    const saved = await prisma.marketingSeoSnapshot.updateMany({
        where: { weekKey, attempts: attempt, status: "RUNNING" },
        data: { status, error: errorCode, completedAt: new Date(),
            searchRequests: { increment: counters.searchRequests }, oauthRequests: { increment: counters.oauthRequests },
            ...(data ? { data: JSON.parse(JSON.stringify(data)) } : {}) }
    });
    if (!saved.count) return { status: "CLAIM_LOST", weekKey, ...counters };
    const report = { status, weekKey, attempt, ...counters, error: errorCode, postsPublished: 0, emailsSent: 0, estimatedCostUsd: 0 };
    // Only operational metadata enters the general agent log, not the actual query data.
    await prisma.agentRun.create({ data: {
        agent: "SEO_INTELLIGENCE", mode: "READ_ONLY", status, startedAt: now, completedAt: new Date(),
        apiRequests: counters.searchRequests + counters.oauthRequests, databaseWrites: 3,
        emailsSent: 0, estimatedCostUsd: 0, error: errorCode, report
    } }).catch(() => { console.warn("SEO INTELLIGENCE: Run log unavailable."); });
    return report;
}

export async function getSeoArticlePriorities(prisma: PrismaClient, now = new Date()): Promise<string[]> {
    const latest = await prisma.marketingSeoSnapshot.findFirst({
        where: { status: "COMPLETED", completedAt: { gte: new Date(now.getTime() - STRATEGY_MAX_AGE) } },
        orderBy: { weekKey: "desc" }, select: { data: true }
    });
    const priorities = object(latest?.data)?.articlePriorities;
    if (!Array.isArray(priorities)) return [];
    const allowed = new Set<string>(ARTICLE_RULES.map(rule => rule.key));
    return priorities.flatMap(item => {
        const key = object(item)?.key;
        return typeof key === "string" && allowed.has(key) ? [key] : [];
    });
}

export async function getMarketingSeoOverview(prisma: PrismaClient) {
    const selection = {
        weekKey: true, startDate: true, endDate: true, previousStartDate: true, previousEndDate: true,
        status: true, attempts: true, startedAt: true, completedAt: true,
        searchRequests: true, oauthRequests: true, error: true, data: true
    } as const;
    const [lastAttempt, snapshots] = await Promise.all([
        prisma.marketingSeoSnapshot.findFirst({ orderBy: { weekKey: "desc" }, select: selection }),
        prisma.marketingSeoSnapshot.findMany({ where: { status: "COMPLETED" }, orderBy: { weekKey: "desc" }, take: 26, select: selection })
    ]);
    const latest = snapshots[0] ?? null;
    return {
        property: PROPERTY, latest,
        lastAttempt: lastAttempt ? { weekKey: lastAttempt.weekKey, status: lastAttempt.status, attempts: lastAttempt.attempts,
            startedAt: lastAttempt.startedAt, completedAt: lastAttempt.completedAt, searchRequests: lastAttempt.searchRequests,
            oauthRequests: lastAttempt.oauthRequests, error: lastAttempt.error } : null,
        history: snapshots.map(snapshot => ({ weekKey: snapshot.weekKey, startDate: snapshot.startDate, endDate: snapshot.endDate,
            completedAt: snapshot.completedAt, current: object(snapshot.data)?.current ?? null })),
        automaticPublishing: false
    };
}
