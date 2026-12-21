import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTENT_OBJECTIVE_CATEGORIES,
  CONTENT_CHANGE_SENSITIVITIES,
  buildCollapsedContentTimeline,
  buildContentFindingSummary,
  computeContentVerdict,
  computeDiffStats,
  escapeRegex,
  formatObjectiveLabel,
  formatUnifiedDiffText,
  getChangeStatusMeta,
  splitKeywordHighlights,
  summarizeContentDashboard,
  getLastChange,
  CONTENT_MONITOR_PRESETS,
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

test("escapeRegex and splitKeywordHighlights handle regex metacharacters safely", () => {
  assert.equal(escapeRegex("$29 (Pro)+?"), "\\$29 \\(Pro\\)\\+\\?");
  const parts = splitKeywordHighlights("Price is $29 (Pro) today.", ["$29", "(Pro)"]);
  const matched = parts.filter((p) => p.matched).map((p) => p.text);
  assert.deepEqual(matched, ["$29", "(Pro)"]);
});

test("computeContentVerdict, diff helpers, and collapsed timeline match B2 rules", () => {
  const verdict = computeContentVerdict({
    baselineContentHash: "h1",
    completedRuns: 5,
    totalChanges: 1,
    changeStatus: "changed",
    lastChangeImportance: "high",
    lastChangeCategory: "pricing_change",
    lastDiffSummary: {
      headline: "Pro plan raised from $29 to $35",
      meaningfulSummary: "The Pro tier went up 20.7%.",
      recommendedAction: "Review your Pro pricing tier.",
      matchedKeywords: ["Pro", "price"],
      diffHunks: [{ before: "Pro $29", after: "Pro $35\nTeam $79" }],
    },
  });
  assert.equal(verdict.badge, "HIGH");
  assert.equal(verdict.tone, "warn");
  assert.ok(verdict.chips.some((c) => c.includes("+2 / −1 lines")));
  assert.equal(verdict.recommendedAction, "Review your Pro pricing tier.");

  const formattingOnly = computeContentVerdict(
    { baselineContentHash: "h1", completedRuns: 2, totalChanges: 0, changeStatus: "no_change" },
    [{ sequence: 2, status: "no_change", visualOrNoiseOnly: true, completedAt: "2026-12-20T10:00:00Z" }]
  );
  assert.equal(formattingOnly.headline, "Only formatting changed");

  assert.deepEqual(computeDiffStats([{ before: "a\nb", after: "c" }]), { addedLines: 1, removedLines: 2, changeCount: 1 });
  assert.match(formatUnifiedDiffText([{ before: "old", after: "new" }]), /- old\n\+ new/);

  const timeline = buildCollapsedContentTimeline([
    { sequence: 5, status: "changed", changeImportance: "high", headline: "Price raised", diffHunks: [{ before: "a", after: "b" }], completedAt: "2026-12-20T11:00:00Z" },
    { sequence: 4, status: "no_change", completedAt: "2026-12-19T11:00:00Z" },
    { sequence: 3, status: "no_change", completedAt: "2026-12-18T11:00:00Z" },
    { sequence: 2, status: "no_change", completedAt: "2026-12-17T11:00:00Z" },
    { sequence: 1, status: "first_observation", completedAt: "2026-12-16T11:00:00Z" },
  ]);
  assert.equal(timeline.length, 3);
  assert.equal(timeline[1].title, "3 checks, no change");
  assert.equal(timeline[2].title, "First snapshot saved");
});

test('content dashboard adds up stored activity and shows the last change', () => {
  const monitors = [
    { status: 'active', activity: { changes24h: 2, highImportance24h: 1, failed24h: 0 }, lastDiffSummary: { headline: 'Pro price raised', importance: 'high', observedAt: '2026-12-21T00:00:00Z' } },
    { status: 'paused' },
  ];
  assert.deepEqual(summarizeContentDashboard(monitors), { monitors: 2, active: 1, changes24h: 2, highImportance24h: 1, failed24h: 0 });
  assert.equal(getLastChange(monitors[0]).importance.label, 'HIGH');
  assert.equal(getLastChange(monitors[1]), null);
});

test('keyword highlights match whole words, as the monitor does', () => {
  assert.deepEqual(splitKeywordHighlights('The art of starting', ['art']).filter((p) => p.matched).map((p) => p.text), ['art']);
});

test('every preset uses an objective the form knows', () => {
  assert.equal(CONTENT_MONITOR_PRESETS.length, 3);
  for (const preset of CONTENT_MONITOR_PRESETS) assert.ok(CONTENT_OBJECTIVE_CATEGORIES.some((c) => c.value === preset.params.objectiveCategory));
});
