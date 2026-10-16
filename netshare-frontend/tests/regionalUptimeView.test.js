import test from "node:test";
import assert from "node:assert/strict";
import {
  UPTIME_MONITOR_LIMITS,
  isRegionalUptimeMonitorEnabled,
  generateUptimeIdempotencyKey,
  validateUptimeUrl,
  validateRegionalUptimeInput,
  formatUptimePercent,
  formatLatency,
  getMonitorStatusMeta,
} from "../src/pages/client/regionalUptimeView.js";

test("uptime monitor limits define valid bounds", () => {
  assert.equal(UPTIME_MONITOR_LIMITS.minIntervalMinutes, 5);
  assert.equal(UPTIME_MONITOR_LIMITS.maxIntervalMinutes, 1440);
  assert.equal(UPTIME_MONITOR_LIMITS.maxRuns, 500);
  assert.equal(UPTIME_MONITOR_LIMITS.maxBudgetCredits, 50000);
});

test("regional uptime monitor capability is opt-in from backend response", () => {
  assert.equal(isRegionalUptimeMonitorEnabled(null), false);
  assert.equal(isRegionalUptimeMonitorEnabled({}), false);
  assert.equal(isRegionalUptimeMonitorEnabled({ regionalUptimeMonitorEnabled: false }), false);
  assert.equal(isRegionalUptimeMonitorEnabled({ regionalUptimeMonitorEnabled: true }), true);
});

test("generates safe 8-100 character idempotency key", () => {
  const key = generateUptimeIdempotencyKey();
  assert.match(key, /^[A-Za-z0-9._:-]{8,100}$/);
  assert.ok(key.startsWith("uptime-"));
});

test("validates target URL strictly according to backend security constraints", () => {
  assert.equal(validateUptimeUrl("").valid, false);
  assert.equal(validateUptimeUrl("http://insecure.com").valid, false);
  assert.equal(validateUptimeUrl("https://example.com:8443").valid, false);
  assert.equal(validateUptimeUrl("https://user:pass@example.com").valid, false);
  assert.equal(validateUptimeUrl("https://example.com/path#fragment").valid, false);
  assert.equal(validateUptimeUrl("not-a-url").valid, false);

  const valid = validateUptimeUrl("https://api.example.com/health");
  assert.equal(valid.valid, true);
  assert.equal(valid.url, "https://api.example.com/health");

  const validExplicit443 = validateUptimeUrl("https://api.example.com:443/health");
  assert.equal(validExplicit443.valid, true);
});

test("validates form fields with limits and dynamic per-run credit quotes", () => {
  const goodInput = {
    targetUrl: "https://example.com/status",
    targetRegion: "Pakistan",
    expectedStatusCode: 200,
    intervalMinutes: 15,
    maxRuns: 20,
    creditBudget: 200,
  };
  const validCheck = validateRegionalUptimeInput(goodInput, 10);
  assert.equal(validCheck.valid, true);
  assert.deepEqual(validCheck.errors, {});

  // Out of bounds interval
  const invalidInterval = validateRegionalUptimeInput({ ...goodInput, intervalMinutes: 2 }, 10);
  assert.equal(invalidInterval.valid, false);
  assert.ok(invalidInterval.errors.intervalMinutes);

  // Out of bounds status code
  const invalidStatus = validateRegionalUptimeInput({ ...goodInput, expectedStatusCode: 999 }, 10);
  assert.equal(invalidStatus.valid, false);
  assert.ok(invalidStatus.errors.expectedStatusCode);

  // Budget under 1 run
  const underBudget = validateRegionalUptimeInput({ ...goodInput, creditBudget: 5 }, 10);
  assert.equal(underBudget.valid, false);
  assert.ok(underBudget.errors.creditBudget);

  // Budget over max runs limit
  const overBudget = validateRegionalUptimeInput({ ...goodInput, creditBudget: 300 }, 10);
  assert.equal(overBudget.valid, false);
  assert.ok(overBudget.errors.creditBudget);
});

test("formats uptime percentage without fabricating missing data", () => {
  assert.equal(formatUptimePercent(null), "N/A");
  assert.equal(formatUptimePercent(undefined), "N/A");
  assert.equal(formatUptimePercent(NaN), "N/A");
  assert.equal(formatUptimePercent(100), "100.00%");
  assert.equal(formatUptimePercent(98.456), "98.46%");
  assert.equal(formatUptimePercent(0), "0.00%");
});

test("formats latency without fabricating missing metrics", () => {
  assert.equal(formatLatency(null), "--");
  assert.equal(formatLatency(undefined), "--");
  assert.equal(formatLatency(NaN), "--");
  assert.equal(formatLatency(42.8), "43 ms");
  assert.equal(formatLatency(150), "150 ms");
});

test("returns correct status metadata and cancellation ability", () => {
  assert.deepEqual(getMonitorStatusMeta("active"), {
    label: "Active",
    className: "badge-active",
    canCancel: true,
  });
  assert.deepEqual(getMonitorStatusMeta("completed"), {
    label: "Completed",
    className: "badge-completed",
    canCancel: false,
  });
  assert.deepEqual(getMonitorStatusMeta("budget_exhausted"), {
    label: "Budget Exhausted",
    className: "badge-exhausted",
    canCancel: false,
  });
  assert.deepEqual(getMonitorStatusMeta("cancelled"), {
    label: "Cancelled",
    className: "badge-cancelled",
    canCancel: false,
  });
});
