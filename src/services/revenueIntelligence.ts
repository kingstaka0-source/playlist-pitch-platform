import Stripe from "stripe";
import { prisma } from "../db";
import {
    summarizeBalanceMovements, summarizeSubscriptionObservations,
    type BalanceMovement, type SubscriptionObservation
} from "./revenueIntelligenceRules";

const PERIOD_MS = 30 * 24 * 60 * 60 * 1000;
const CACHE_MS = 5 * 60 * 1000;
const MAX_PAGES = 10;
const MAX_REQUESTS = 60;
const MAX_LINKS = 5000;

function record(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
}
function idOf(value: unknown): string | null {
    if (typeof value === "string") return value;
    const id = record(value)?.id;
    return typeof id === "string" ? id : null;
}
function positiveInt(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function monthlyListPrice(subscription: Stripe.Subscription): number | null {
    // A conservative list-price proxy, NOT Stripe's official MRR. No conversion, annualisation or
    // assumption about discounted prices. Only simple EUR, fixed monthly subscriptions are included.
    if (subscription.items.has_more || subscription.items.data.length !== 1) return null;
    const item = subscription.items.data[0];
    const price = item.price;
    const quantity = item.quantity;
    if (price.currency !== "eur" || price.billing_scheme !== "per_unit" ||
        price.recurring?.interval !== "month" || price.recurring.interval_count !== 1 ||
        price.recurring.usage_type !== "licensed" || !positiveInt(price.unit_amount) || !positiveInt(quantity)) return null;
    const result = price.unit_amount * quantity;
    return Number.isSafeInteger(result) ? result : null;
}

type StripeReady = {
    status: "available";
    currency: "EUR";
    movements: ReturnType<typeof summarizeBalanceMovements>;
    subscriptions: ReturnType<typeof summarizeSubscriptionObservations>;
    missingCustomerReferenceCount: number;
    otherReportingRows: number;
    apiRequests: number;
};
type StripeResult = StripeReady | { status: "unavailable"; reason: "NOT_CONFIGURED" | "NON_LIVE_OR_UNRESTRICTED_KEY" | "READ_FAILED_OR_LIMIT_REACHED" };
type Link = { stripeCustomerId: string | null; stripeSubscriptionId: string | null };

async function readStripe(links: Link[], from: Date, to: Date): Promise<StripeResult> {
    const key = process.env.REVENUE_STRIPE_READ_KEY?.trim();
    if (!key) return { status: "unavailable", reason: "NOT_CONFIGURED" };
    // Never use the checkout key or sandbox data as a fallback.
    if (!key.startsWith("rk_live_")) return { status: "unavailable", reason: "NON_LIVE_OR_UNRESTRICTED_KEY" };
    if (links.length > MAX_LINKS) return { status: "unavailable", reason: "READ_FAILED_OR_LIMIT_REACHED" };
    const customers = new Set<string>();
    const expected = new Map<string, string>();
    let missingCustomerReferenceCount = 0;
    for (const row of links) {
        if (row.stripeCustomerId) customers.add(row.stripeCustomerId);
        if (row.stripeCustomerId && row.stripeSubscriptionId) expected.set(row.stripeSubscriptionId, row.stripeCustomerId);
        else if (row.stripeSubscriptionId) missingCustomerReferenceCount++;
    }
    const stripe = new Stripe(key, { timeout: 3500, maxNetworkRetries: 0 });
    let requests = 0;
    const deadline = Date.now() + 12000;
    function consume() {
        if (++requests > MAX_REQUESTS || Date.now() >= deadline) throw new Error("REVENUE_READ_BUDGET");
    }
    const charges = new Map<string, Record<string, unknown>>();
    async function readCharge(value: unknown): Promise<Record<string, unknown>> {
        const expanded = record(value);
        if (expanded?.object === "charge") {
            const id = idOf(expanded);
            if (id) charges.set(id, expanded);
            return expanded;
        }
        const id = idOf(value);
        if (!id) throw new Error("MISSING_CHARGE_REFERENCE");
        const cached = charges.get(id);
        if (cached) return cached;
        consume();
        const charge = record(await stripe.charges.retrieve(id));
        if (!charge || charge.object !== "charge") throw new Error("UNEXPECTED_CHARGE");
        charges.set(id, charge);
        return charge;
    }
    async function sourceCharge(row: Stripe.BalanceTransaction): Promise<Record<string, unknown>> {
        if (row.reporting_category === "charge") return readCharge(row.source);
        let refund = record(row.source);
        if (refund?.object !== "refund") {
            const id = idOf(row.source);
            if (!id) throw new Error("MISSING_REFUND_REFERENCE");
            consume();
            refund = record(await stripe.refunds.retrieve(id));
        }
        if (!refund || refund.object !== "refund") throw new Error("UNEXPECTED_REFUND");
        return readCharge(refund.charge);
    }
    const rows: BalanceMovement[] = [];
    const subscriptions: SubscriptionObservation[] = [];
    let otherReportingRows = 0;
    try {
        // List in bounded pages. If results are truncated or cannot be read, never return false zeroes.
        let cursor: string | undefined;
        for (let page = 0; ; page++) {
            if (page >= MAX_PAGES) throw new Error("BALANCE_PAGE_LIMIT");
            consume();
            const result = await stripe.balanceTransactions.list({
                limit: 100, created: { gte: Math.floor(from.getTime() / 1000), lt: Math.floor(to.getTime() / 1000) },
                expand: ["data.source"], ...(cursor ? { starting_after: cursor } : {})
            });
            for (const row of result.data) {
                if (row.reporting_category !== "charge" && row.reporting_category !== "refund") {
                    otherReportingRows++;
                    continue;
                }
                const charge = await sourceCharge(row);
                if (charge.livemode !== true) throw new Error("NON_LIVE_CHARGE");
                if (row.reporting_category === "charge" && (charge.paid !== true || charge.captured !== true)) {
                    // A non-captured or non-paid charge is not a verified receipt.
                    otherReportingRows++;
                    continue;
                }
                rows.push({ id: row.id, customerId: idOf(charge.customer), live: true,
                    category: row.reporting_category, currency: row.currency, amount: row.amount, fee: row.fee, net: row.net });
            }
            if (!result.has_more) break;
            cursor = result.data[result.data.length - 1]?.id;
            if (!cursor) throw new Error("INVALID_BALANCE_CURSOR");
        }

        // Match only the exact current subscription/customer pair held by TuneReach.
        cursor = undefined;
        if (expected.size > 0) {
            for (let page = 0; ; page++) {
                if (page >= MAX_PAGES) throw new Error("SUBSCRIPTION_PAGE_LIMIT");
                consume();
                const result: Stripe.ApiList<Stripe.Subscription> = await stripe.subscriptions.list({
                    status: "all", limit: 100, expand: ["data.latest_invoice"],
                    ...(cursor ? { starting_after: cursor } : {})
                });
                for (const sub of result.data) {
                    const customerId = idOf(sub.customer);
                    if (!customerId || expected.get(sub.id) !== customerId) continue;
                    if (!sub.livemode) throw new Error("NON_LIVE_SUBSCRIPTION");
                    const invoice = record(sub.latest_invoice);
                    const paid = invoice?.object === "invoice" && invoice.status === "paid" &&
                        invoice.livemode === true && positiveInt(invoice.amount_paid)
                        ? invoice.amount_paid : null;
                    subscriptions.push({
                        id: sub.id, customerId, live: true, status: sub.status,
                        pendingCancellation: sub.cancel_at_period_end || typeof sub.cancel_at === "number",
                        latestInvoicePaidMinor: paid, monthlyListPriceMinor: monthlyListPrice(sub)
                    });
                }
                if (!result.has_more) break;
                cursor = result.data[result.data.length - 1]?.id;
                if (!cursor) throw new Error("INVALID_SUBSCRIPTION_CURSOR");
            }
        }
        return { status: "available", currency: "EUR",
            movements: summarizeBalanceMovements(rows, customers),
            subscriptions: summarizeSubscriptionObservations(subscriptions, expected),
            missingCustomerReferenceCount, otherReportingRows, apiRequests: requests };
    } catch {
        // No Stripe error payload, customer identity or credentials are returned or logged.
        return { status: "unavailable", reason: "READ_FAILED_OR_LIMIT_REACHED" };
    }
}

async function buildSnapshot() {
    // Align timestamps with Stripe's second granularity. This is a rolling 30-day window, not a calendar month.
    const to = new Date(Math.floor(Date.now() / 1000) * 1000);
    const from = new Date(to.getTime() - PERIOD_MS);
    const [distribution, links, runCosts, pendingCancellation] = await Promise.all([
        prisma.artist.groupBy({ by: ["plan", "subscriptionStatus"], _count: { _all: true } }),
        prisma.artist.findMany({
            where: { OR: [{ stripeCustomerId: { not: null } }, { stripeSubscriptionId: { not: null } }] },
            select: { stripeCustomerId: true, stripeSubscriptionId: true }, take: MAX_LINKS + 1
        }),
        prisma.agentRun.aggregate({ where: { startedAt: { gte: from, lt: to } },
            _sum: { estimatedCostUsd: true }, _count: { _all: true } }),
        prisma.artist.count({ where: { cancelAtPeriodEnd: true } })
    ]);
    const estimatedCostUsd = Number(runCosts._sum.estimatedCostUsd ?? 0);
    if (!Number.isFinite(estimatedCostUsd) || estimatedCostUsd < 0) throw new Error("INVALID_AGENT_COST");
    return { ok: true as const, asOf: to.toISOString(), from: from.toISOString(), to: to.toISOString(),
        stripe: await readStripe(links, from, to),
        database: {
            distribution: distribution.map(row => ({ plan: row.plan, status: row.subscriptionStatus, count: row._count._all })),
            pendingCancellation
        },
        agentCosts: { estimatedUsd: estimatedCostUsd, runs: runCosts._count._all },
        operatingExpensesComplete: false as const };
}

type Snapshot = Awaited<ReturnType<typeof buildSnapshot>>;
let cached: { value: Snapshot; expires: number; key: string | undefined } | null = null;
let pending: Promise<Snapshot> | null = null;

export async function getRevenueIntelligence(): Promise<Snapshot> {
    const key = process.env.REVENUE_STRIPE_READ_KEY;
    if (cached && cached.key === key && cached.expires > Date.now()) return cached.value;
    if (pending) return pending;
    const work = buildSnapshot().then(value => {
        cached = { value, expires: Date.now() + CACHE_MS, key };
        return value;
    });
    pending = work;
    try { return await work; }
    finally { if (pending === work) pending = null; }
}
