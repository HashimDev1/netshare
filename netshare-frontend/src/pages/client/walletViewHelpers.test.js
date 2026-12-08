import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildClientFallbackQuote,
  formatTopUpStatusLabel,
  formatTransactionCategoryLabel,
} from "./walletViewHelpers.js";

describe("walletViewHelpers Add Funds & Ledger Labels", () => {
  it("formats canonical top-up statuses and transaction labels clearly", () => {
    assert.equal(formatTopUpStatusLabel("pending_payment"), "Pending payment");
    assert.equal(formatTopUpStatusLabel("pending_verification"), "Pending verification");
    assert.equal(formatTopUpStatusLabel("completed"), "Completed");
    assert.equal(
      formatTransactionCategoryLabel({ category: "topup", metadata: { paymentProvider: "safepay" } }),
      "Credit purchase — Safepay"
    );
    assert.equal(
      formatTransactionCategoryLabel({ category: "topup", metadata: { paymentProvider: "manual_bank" } }),
      "Credit purchase — Bank transfer"
    );
    assert.equal(
      formatTransactionCategoryLabel({ category: "promotional_bonus" }),
      "Promotional credit bonus"
    );
    assert.equal(
      formatTransactionCategoryLabel({ category: "task_charge" }),
      "Task execution debit"
    );
  });

  it("computes consistent quote preview from configured rate, fees, and package bonuses", () => {
    const q = buildClientFallbackQuote({
      creditsRequested: 500,
      method: "safepay",
      config: {
        conversionRatePkrPerCredit: 2,
        currency: "PKR",
        policyVersion: "rule-v2",
        creditPackages: [{ credits: 500, bonusCredits: 25 }],
        fees: { safepayPercent: 2, safepayFixedPkr: 10 },
      },
    });
    assert.equal(q.subtotalPkr, 1000);
    assert.equal(q.feePkr, 30);
    assert.equal(q.totalPayablePkr, 1030);
    assert.equal(q.bonusCredits, 25);
    assert.equal(q.totalCreditsToReceive, 525);
  });
});
