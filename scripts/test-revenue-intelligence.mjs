import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const mod = await import(pathToFileURL(resolve(process.argv[2] || "dist/services/revenueIntelligenceRules.js")).href);
const { summarizeBalanceMovements, summarizeSubscriptionObservations } = { ...(mod.default || {}), ...mod };
const customers = new Set(["cus_a", "cus_b"]);
const charge = { id:"txn_1", customerId:"cus_a", live:true, category:"charge", currency:"eur", amount:1900, fee:100, net:1800 };
const refund = { ...charge, id:"txn_2", category:"refund", amount:-400, fee:0, net:-400 };
const result = summarizeBalanceMovements([
    charge, refund, charge,
    {...charge,id:"txn_unrelated",customerId:"cus_other"},
    {...charge,id:"txn_usd",currency:"usd"},
    {...charge,id:"txn_test",live:false},
    {...charge,id:"txn_payout",category:"payout"},
    {...charge,id:"txn_missing",customerId:null},
], customers);
assert.equal(result.grossMinor,1900);
assert.equal(result.refundDebitsMinor,400);
assert.equal(result.transactionFeesMinor,100);
assert.equal(result.selectedNetMinor,1400);
assert.equal(result.chargeCustomers,1);
assert.equal(result.chargeCount,1);
assert.equal(result.refundCount,1);
assert.equal(result.otherCurrencyCount,1);
assert.equal(result.unlinkedCount,2);
assert.throws(()=>summarizeBalanceMovements([{...charge,net:1900}],customers),/INVALID_BALANCE/);
assert.throws(()=>summarizeBalanceMovements([{...charge,amount:-100,fee:10,net:-110}],customers),/INVALID_BALANCE/);
assert.equal(summarizeBalanceMovements([],customers).grossMinor,0);
const base={id:"sub_a",customerId:"cus_a",live:true,status:"active",pendingCancellation:false,latestInvoicePaidMinor:1900,monthlyListPriceMinor:1900};
const expected=new Map([["sub_a","cus_a"],["sub_b","cus_b"],["sub_c","cus_c"],["sub_d","cus_d"],["sub_e","cus_e"]]);
const subs=summarizeSubscriptionObservations([
    base,base,
    {...base,id:"sub_b",customerId:"cus_b",status:"trialing",pendingCancellation:true},
    {...base,id:"sub_c",customerId:"cus_c",latestInvoicePaidMinor:0},
    {...base,id:"sub_d",customerId:"cus_d",monthlyListPriceMinor:null},
    {...base,id:"sub_e",customerId:"wrong"},
    {...base,id:"sub_unrelated",customerId:"cus_a"},
    {...base,id:"sub_e",customerId:"cus_e",live:false},
],expected);
assert.equal(subs.active,3);
assert.equal(subs.trialing,1);
assert.equal(subs.pendingCancellation,1);
assert.equal(subs.activePositivePaidInvoice,2);
assert.equal(subs.monthlyListValueMinor,1900);
assert.equal(subs.monthlyListValueIncluded,1);
assert.equal(subs.monthlyListValueExcluded,2);
assert.equal(subs.matchedReferences,4);
assert.equal(subs.unmatchedReferences,1);
console.log("PASS: receipt/refund/fee, deduplication, test and unrelated exclusion, currency and subscription eligibility rules.");
