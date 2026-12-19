export type BalanceMovement = {
    id: string;
    customerId: string | null;
    live: boolean;
    category: string;
    currency: string;
    amount: number;
    fee: number;
    net: number;
};

export function summarizeBalanceMovements(rows: BalanceMovement[], customers: Set<string>) {
    const seen = new Set<string>();
    const totals = {
        grossMinor: 0, refundDebitsMinor: 0, transactionFeesMinor: 0, selectedNetMinor: 0,
        chargeCount: 0, refundCount: 0, otherCurrencyCount: 0, unlinkedCount: 0,
        chargeCustomers: 0
    };
    const payingCustomers = new Set<string>();
    for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        if (!row.live || (row.category !== "charge" && row.category !== "refund")) continue;
        if (!row.customerId || !customers.has(row.customerId)) {
            totals.unlinkedCount++;
            continue;
        }
        if (row.currency !== "eur") {
            totals.otherCurrencyCount++;
            continue;
        }
        if (![row.amount, row.fee, row.net].every(Number.isSafeInteger) ||
            row.amount - row.fee !== row.net ||
            (row.category === "charge" ? row.amount <= 0 : row.amount >= 0)) {
            throw new Error("INVALID_BALANCE_MOVEMENT");
        }
        if (row.category === "charge") {
            totals.grossMinor += row.amount;
            totals.chargeCount++;
            payingCustomers.add(row.customerId);
        } else {
            totals.refundDebitsMinor -= row.amount;
            totals.refundCount++;
        }
        totals.transactionFeesMinor += row.fee;
        totals.selectedNetMinor += row.net;
        if (![totals.grossMinor, totals.refundDebitsMinor, totals.transactionFeesMinor, totals.selectedNetMinor].every(Number.isSafeInteger)) {
            throw new Error("BALANCE_OVERFLOW");
        }
    }
    totals.chargeCustomers = payingCustomers.size;
    return totals;
}

export type SubscriptionObservation = {
    id: string;
    customerId: string | null;
    live: boolean;
    status: string;
    pendingCancellation: boolean;
    latestInvoicePaidMinor: number | null;
    monthlyListPriceMinor: number | null;
};

export function summarizeSubscriptionObservations(rows: SubscriptionObservation[], expected: Map<string, string>) {
    const seen = new Set<string>();
    const totals = {
        active: 0, trialing: 0, pastDue: 0, canceled: 0, other: 0, pendingCancellation: 0,
        activePositivePaidInvoice: 0, monthlyListValueMinor: 0, monthlyListValueIncluded: 0,
        monthlyListValueExcluded: 0, matchedReferences: 0, unmatchedReferences: 0
    };
    for (const row of rows) {
        if (!row.live || !row.customerId || expected.get(row.id) !== row.customerId || seen.has(row.id)) continue;
        seen.add(row.id);
        totals.matchedReferences++;
        switch (row.status) {
            case "active": totals.active++; break;
            case "trialing": totals.trialing++; break;
            case "past_due": totals.pastDue++; break;
            case "canceled": totals.canceled++; break;
            default: totals.other++;
        }
        if ((row.status === "active" || row.status === "trialing" || row.status === "past_due") && row.pendingCancellation) totals.pendingCancellation++;
        if (row.status !== "active") continue;
        if (row.latestInvoicePaidMinor !== null && Number.isSafeInteger(row.latestInvoicePaidMinor) && row.latestInvoicePaidMinor > 0) {
            totals.activePositivePaidInvoice++;
            if (row.monthlyListPriceMinor !== null && Number.isSafeInteger(row.monthlyListPriceMinor) && row.monthlyListPriceMinor > 0) {
                totals.monthlyListValueMinor += row.monthlyListPriceMinor;
                totals.monthlyListValueIncluded++;
            } else totals.monthlyListValueExcluded++;
        } else totals.monthlyListValueExcluded++;
    }
    totals.unmatchedReferences = expected.size - totals.matchedReferences;
    if (!Number.isSafeInteger(totals.monthlyListValueMinor)) throw new Error("SUBSCRIPTION_VALUE_OVERFLOW");
    return totals;
}
