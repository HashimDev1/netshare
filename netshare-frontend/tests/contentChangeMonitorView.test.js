import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTENT_CHANGE_MONITOR_LIMITS,
  isContentChangeMonitorCreationEnabled,
  generateContentChangeIdempotencyKey,
  validateContentChangeUrl,
  validateContentChangeInput,
  formatLatency,
  formatHash,
  getRunStatusMeta,
  getMonitorStatusMeta,
  getChangeStatusMeta,
} from "../src/pages/client/contentChangeMonitorView.js";

test("content change monitor limits define valid bounds", () => {
  assert.equal(CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes, 5);
  assert.equal(CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes, 1440);
  assert.equal(CONTENT_CHANGE_MONITOR_LIMITS.maxRuns, 500);
  assert.equal(CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits, 50000);
  assert.equal(CONTENT_CHANGE_MONITOR_LIMITS.maxPayloadBytes, 16384);
});

test("creation requires BOTH contentChangeMonitorEnabled and publicDataFetchEnabled", () => {
  assert.equal(isContentChangeMonitorCreationEnabled(null), false);
  assert.equal(isContentChangeMonitorCreationEnabled({}), false);
  assert.equal(
    isContentChangeMonitorCreationEnabled({
      contentChangeMonitorEnabled: true,
      publicDataFetchEnabled: false,
    }),
    false
  );
  assert.equal(
    isContentChangeMonitorCreationEnabled({
      contentChangeMonitorEnabled: false,
      publicDataFetchEnabled: true,
    }),
    false
  );
  assert.equal(
    isContentChangeMonitorCreationEnabled({
      contentChangeMonitorEnabled: true,
      publicDataFetchEnabled: true,
    }),
    true
  );
});

test("generates safe 8-100 character idempotency key with ccm prefix", () => {
  const key = generateContentChangeIdempotencyKey();
  assert.match(key, /^[A-Za-z0-9._:-]{8,100}$/);
  assert.ok(key.startsWith("ccm-"));
});

test("validates target URL strictly according to backend security constraints", () => {
  assert.equal(validateContentChangeUrl("").valid, false);
  assert.equal(validateContentChangeUrl("http://insecure.com").valid, false);
  assert.equal(validateContentChangeUrl("https://example.com:8443").valid, false);
  assert.equal(validateContentChangeUrl("https://user:pass@example.com").valid, false);
  assert.equal(validateContentChangeUrl("https://example.com/path#fragment").valid, false);
  assert.equal(validateContentChangeUrl("not-a-url").valid, false);

  const valid = validateContentChangeUrl("https://api.example.com/v1/page");
  assert.equal(valid.valid, true);
  assert.equal(valid.url, "https://api.example.com/v1/page");

  const validExplicit443 = validateContentChangeUrl("https://api.example.com:443/v1/page");
  assert.equal(validExplicit443.valid, true);
});

test("validates form fields with limits and dynamic per-run credit quotes", () => {
  const goodInput = {
    targetUrl: "https://example.com/page",
    targetRegion: "Pakistan",
    intervalMinutes: 15,
    maxRuns: 20,
    creditBudget: 200,
  };
  const validCheck = validateContentChangeInput(goodInput, 10);
  assert.equal(validCheck.valid, true);

  const badUrl = validateContentChangeInput({ ...goodInput, targetUrl: "ftp://bad" });
  assert.equal(badUrl.valid, false);
  assert.ok(badUrl.errors.targetUrl);

  const badInterval = validateContentChangeInput({ ...goodInput, intervalMinutes: 2 });
  assert.equal(badInterval.valid, false);
  assert.ok(badInterval.errors.intervalMinutes);

  const badRuns = validateContentChangeInput({ ...goodInput, maxRuns: 1000 });
  assert.equal(badRuns.valid, false);
  assert.ok(badRuns.errors.maxRuns);

  const underBudget = validateContentChangeInput({ ...goodInput, creditBudget: 5 }, 10);
  assert.equal(underBudget.valid, false);
  assert.match(underBudget.errors.creditBudget, /must cover at least 1 run/);

  const overBudget = validateContentChangeInput({ ...goodInput, creditBudget: 500, maxRuns: 10 }, 10);
  assert.equal(overBudget.valid, false);
  assert.match(overBudget.errors.creditBudget, /cannot exceed/);
});

test("formats latency and SHA-256 hash safely without raw content fabrication", () => {
  assert.equal(formatLatency(null), "--");
  assert.equal(formatLatency(undefined), "--");
  assert.equal(formatLatency("not a number"), "--");
  assert.equal(formatLatency(124.6), "125 ms");
  assert.equal(formatLatency(0), "0 ms");

  assert.equal(formatHash(null), "--");
  assert.equal(formatHash(""), "--");
  assert.equal(formatHash("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"), "e3b0c44298fc...");
  assert.equal(formatHash("short", 12), "short");
});

test("clearly distinguishes all execution run outcomes", () => {
  assert.equal(getRunStatusMeta("first_observation").label, "FIRST OBSERVATION");
  assert.equal(getRunStatusMeta("no_change").label, "NO CHANGE");
  assert.equal(getRunStatusMeta("changed").label, "CONTENT CHANGED");
  assert.equal(getRunStatusMeta("failed").label, "FETCH FAILED");
  assert.equal(getRunStatusMeta("queued").label, "QUEUED");
  assert.equal(getRunStatusMeta("running").label, "RUNNING");
  assert.equal(getRunStatusMeta("cancelled").label, "CANCELLED");
});

test("monitor status and change status metadata accurately indicate state", () => {
  assert.equal(getMonitorStatusMeta("active").canCancel, true);
  assert.equal(getMonitorStatusMeta("completed").canCancel, false);
  assert.equal(getMonitorStatusMeta("budget_exhausted").canCancel, false);
  assert.equal(getMonitorStatusMeta("cancelled").canCancel, false);

  assert.equal(getChangeStatusMeta(null).label, "Awaiting Baseline");
  assert.equal(getChangeStatusMeta("no_change").label, "Baseline Intact");
  assert.equal(getChangeStatusMeta("changed", 3).label, "Changed (3)");
});
