import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTENT_OBJECTIVE_CATEGORIES,
  CONTENT_CHANGE_SENSITIVITIES,
  formatObjectiveLabel,
  getChangeStatusMeta,
  buildContentFindingSummary,
} from "./contentChangeMonitorView.js";

test("content change objectives and sensitivities cover commercial use cases", () => {
  const values = CONTENT_OBJECTIVE_CATEGORIES.map((c) => c.value);
  assert.ok(values.includes("competitor_pricing"));
  assert.ok(values.includes("policy_changes"));
  assert.ok(values.includes("product_availability"));
  assert.equal(formatObjectiveLabel("competitor_pricing"), "Competitor Pricing");
  assert.equal(CONTENT_CHANGE_SENSITIVITIES.length, 3);
});

test("buildContentFindingSummary produces readable conclusions without fabricating changes on baseline", () => {
  const baseline = buildContentFindingSummary({
    baselineContentHash: "abc123",
    completedRuns: 1,
    totalChanges: 0,
    changeStatus: "no_change",
  });
  assert.equal(baseline.tone, "good");
  assert.match(baseline.headline, /Baseline created/i);

  const changed = buildContentFindingSummary({
    baselineContentHash: "abc123",
    completedRuns: 2,
    totalChanges: 1,
    changeStatus: "changed",
    objectiveCategory: "competitor_pricing",
    lastDiffSummary: {
      headline: "Price dropped from USD 120 to USD 99",
      relevanceReason: "Competitor pricing decreased by 17.5%",
      recommendedAction: "Review competitive pricing tier",
      priceDelta: { currency: "USD", fromAmount: 120, toAmount: 99, percentChange: -17.5 },
      matchedKeywords: ["discount"],
      diffHunks: [{ before: "$120", after: "$99" }],
    },
  });
  assert.equal(changed.tone, "warn");
  assert.equal(changed.priceDelta.percentChange, -17.5);
  assert.equal(changed.diffHunks.length, 1);

  const meta = getChangeStatusMeta("no_change", 0, { completedRuns: 1, baselineContentHash: "abc" });
  assert.equal(meta.label, "Baseline Created");
});
