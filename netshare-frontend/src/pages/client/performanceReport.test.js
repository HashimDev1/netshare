import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gradePerformance,
  withMedianTtfb,
  resolveTtfb,
  buildVerdict,
  isPlainEnglishConclusion,
  buildKpiTiles,
  buildPerformanceFindings,
  classifyAnalysisText,
  filterClientBillingTransactions,
  summarizeClientCharge,
  derivePerformanceTimings,
  buildLatencyStats,
  buildRegionComparison,
  describeHttpStatus,
  GRADE_RULES,
} from './performanceReport.js';

const ok = (extra = {}) => ({ recordedExecutions: 5, successfulExecutions: 5, successRatePercent: 100, latencySamples: 5, ...extra });

// ── gradePerformance ───────────────────────────────────────────────────────────

test('grade is null when no request was recorded', () => {
  assert.equal(gradePerformance({ recordedExecutions: 0 }, null).grade, null);
  assert.equal(gradePerformance({}, 200).grade, null);
  assert.equal(gradePerformance(null).grade, null);
});

test('grade F for any 5xx or success under 50%', () => {
  assert.equal(gradePerformance(ok({ averageTtfbMs: 50 }), 503).grade, 'F');
  assert.equal(gradePerformance(ok({ successRatePercent: 49, averageTtfbMs: 50 }), 200).grade, 'F');
  assert.equal(gradePerformance({ recordedExecutions: 1, successRatePercent: 0 }, null).grade, 'F');
});

test('grade D for any 4xx or success under 90%', () => {
  assert.equal(gradePerformance(ok({ averageTtfbMs: 50 }), 404).grade, 'D');
  assert.equal(gradePerformance(ok({ successRatePercent: 89, averageTtfbMs: 50 }), 200).grade, 'D');
  assert.equal(gradePerformance(ok({ successRatePercent: 50, averageTtfbMs: 50 }), 200).grade, 'D');
});

test('otherwise graded by TTFB (median preferred) with exclusive upper bounds', () => {
  const g = (ttfb) => gradePerformance(ok({ averageTtfbMs: ttfb }), 200).grade;
  assert.equal(g(199), 'A');
  assert.equal(g(200), 'B');
  assert.equal(g(499), 'B');
  assert.equal(g(500), 'C');
  assert.equal(g(999), 'C');
  assert.equal(g(1000), 'D');
  assert.equal(gradePerformance(ok({ successRatePercent: 90, averageTtfbMs: 150 }), 200).grade, 'A');
  // Median beats average: one slow outlier drags the average but not the median.
  const execs = [{ ttfbMs: 100 }, { ttfbMs: 110 }, { ttfbMs: 2000 }];
  const metrics = withMedianTtfb(ok({ averageTtfbMs: 736 }), execs);
  assert.equal(metrics.medianTtfbMs, 110);
  assert.equal(gradePerformance(metrics, 200).grade, 'A');
});

test('grade null (not guessed) when TTFB or success rate was not measured', () => {
  assert.equal(gradePerformance(ok({ averageTtfbMs: null }), 200).grade, null);
  assert.equal(gradePerformance({ recordedExecutions: 2, successRatePercent: null, averageTtfbMs: 50 }, 200).grade, null);
  assert.equal(GRADE_RULES.length, 3);
});

test('resolveTtfb: median of 2+, the single value for 1, else the API average', () => {
  assert.deepEqual(resolveTtfb({}, [{ ttfbMs: 300 }, { ttfbMs: null }, { ttfbMs: 100 }]), { value: 200, basis: 'median', samples: 2 });
  assert.deepEqual(resolveTtfb({}, [{ ttfbMs: 90 }]), { value: 90, basis: 'single', samples: 1 });
  assert.equal(resolveTtfb({ averageTtfbMs: 120, ttfbSamples: 3 }, []).basis, 'average');
  assert.equal(resolveTtfb({}, []).value, null);
});

// ── buildVerdict ───────────────────────────────────────────────────────────────

test('verdict headlines are plain English and never contain raw codes or numbers', () => {
  const v5xx = buildVerdict({ metrics: { recordedExecutions: 1, successRatePercent: 0, failureBreakdown: { http_error: 1 } }, httpStatus: 503, grade: 'F', region: 'Pakistan' });
  assert.equal(v5xx.headline, 'The site returned a server error to visitors in Pakistan');
  assert.equal(v5xx.tone, 'bad');

  const fast = buildVerdict({ metrics: ok(), httpStatus: 200, grade: 'A', region: 'Germany' });
  assert.equal(fast.headline, 'Fast and reliable from Germany');
  assert.equal(fast.tone, 'good');

  const timeout = buildVerdict({ metrics: { recordedExecutions: 1, successRatePercent: 0, failureBreakdown: { timeout: 1 } }, httpStatus: null, grade: 'F', region: 'Brazil' });
  assert.equal(timeout.headline, 'The site could not be reached from Brazil');
  assert.equal(timeout.explanation, 'Every request timed out before the server answered.');

  const unknownCategory = buildVerdict({ metrics: { recordedExecutions: 2, successRatePercent: 0, failureBreakdown: { weird_internal_code: 2 } }, grade: 'F' });
  for (const v of [v5xx, fast, timeout, unknownCategory]) {
    assert.ok(!/[a-z]+_[a-z]+/.test(`${v.headline} ${v.explanation}`), `no snake_case: ${v.headline} / ${v.explanation}`);
    assert.ok(!/\d/.test(v.headline), `no numbers in headline: ${v.headline}`);
  }
  assert.ok(unknownCategory.headline.endsWith('the tested region'));
});

test('verdict covers 404, other 4xx, unreliable, slow and unmeasured-TTFB cases', () => {
  assert.match(buildVerdict({ metrics: ok(), httpStatus: 404, grade: 'D', region: 'X' }).headline, /^The page was not found/);
  assert.match(buildVerdict({ metrics: ok(), httpStatus: 403, grade: 'D', region: 'X' }).headline, /^The site refused the request/);
  assert.match(buildVerdict({ metrics: ok({ successRatePercent: 60 }), httpStatus: 200, grade: 'D', region: 'X' }).headline, /^The site was unreliable/);
  assert.match(buildVerdict({ metrics: ok(), httpStatus: 200, grade: 'C', region: 'X' }).headline, /slow to respond/);
  const noTtfb = buildVerdict({ metrics: ok(), httpStatus: 200, grade: null, region: 'X' });
  assert.equal(noTtfb.headline, 'Reachable from X');
  assert.equal(noTtfb.tone, 'neutral');
  assert.equal(buildVerdict({ metrics: { recordedExecutions: 0 } }).headline, 'No request was recorded for this test');
  assert.equal(buildVerdict({ metrics: {}, taskStatus: 'running' }).headline, 'The test is still running');
  const didNotRun = buildVerdict({ metrics: {}, taskStatus: 'failed' });
  assert.equal(didNotRun.headline, 'The test did not complete');
  assert.equal(didNotRun.tone, 'bad');
});

test('performanceAnalysis.conclusion is used only when plain English without codes or numbers', () => {
  const backendFailure = 'Target failed or degraded from Pakistan (http_error, 0% success across 1 request).';
  const backendSuccess = 'Target responded with HTTP 200 from Pakistan in 196 ms average (fast response, 100% success across 5 requests).';
  assert.equal(isPlainEnglishConclusion(backendFailure), false);
  assert.equal(isPlainEnglishConclusion(backendSuccess), false, 'numbers belong in the KPI tiles, not the headline');
  assert.equal(isPlainEnglishConclusion('The site responded quickly from every region.'), true);
  const v = buildVerdict({ metrics: ok(), httpStatus: 200, grade: 'A', region: 'Germany', conclusion: backendFailure });
  assert.equal(v.usedConclusion, false);
  assert.equal(v.headline, 'Fast and reliable from Germany');
  assert.equal(buildVerdict({ metrics: ok(), grade: 'A', conclusion: 'The site responded quickly from every region.' }).usedConclusion, true);
});

// ── KPI tiles ──────────────────────────────────────────────────────────────────

test('exactly four KPI tiles; single sample shows the single value; nothing fabricated', () => {
  const single = buildKpiTiles({ metrics: { recordedExecutions: 1, successfulExecutions: 1, successRatePercent: 100, latencySamples: 1, averageLatencyMs: 240 }, httpStatus: 200, executions: [{ ttfbMs: 640 }] });
  assert.deepEqual(single.map((t) => [t.label, t.value, t.sub]), [
    ['Result', 'HTTP 200', 'OK'],
    ['Success rate', '100%', '1 of 1 request'],
    ['Response time', '240 ms', 'Single request'],
    ['Server wait (TTFB)', '640 ms', 'Slow · single request'],
  ]);
  const failed = buildKpiTiles({ metrics: { recordedExecutions: 1, successfulExecutions: 0, successRatePercent: 0, latencySamples: 0, failureBreakdown: { timeout: 1 } }, httpStatus: null });
  assert.deepEqual(failed.map((t) => t.value), ['No response', '0%', 'Not measured', 'Not measured']);
  assert.equal(failed[0].sub, 'Requests timed out');
  assert.ok(buildKpiTiles({}).every((t) => t.value === 'Not measured'));
  assert.equal(describeHttpStatus(503), 'Service unavailable');
  assert.equal(describeHttpStatus(0), null);
});

// ── Findings merge & de-duplication ────────────────────────────────────────────

test('findings: one item per cause, sorted by severity, each with an observed number', () => {
  const findings = buildPerformanceFindings({
    metrics: { recordedExecutions: 2, successRatePercent: 0, failedExecutions: 2, failureBreakdown: { http_error: 2 } },
    httpStatus: 503,
    performanceAnalysis: {
      findings: ['Single execution latency: 120 ms (HTTP socket timing).', 'Observed failures (2): http error: 2.'],
      recommendations: ['Inspect origin server health and upstream logs for 5xx responses returned during this probe.'],
    },
  });
  assert.equal(findings.length, 1, JSON.stringify(findings, null, 1));
  assert.equal(findings[0].cause, 'http-error');
  assert.equal(findings[0].severity, 'HIGH');
  assert.equal(findings[0].observed, 'HTTP 503 (Service unavailable).');
});

test('findings: TTFB/TLS/variability rules and failure categories, deduped against analysis text', () => {
  const findings = buildPerformanceFindings({
    metrics: {
      recordedExecutions: 5, successRatePercent: 80, failedExecutions: 1, failureBreakdown: { timeout: 1, tls_error: 1, tls_failure: 1 },
      averageTlsHandshakeMs: 360, consistencyScorePercent: 40, latencySamples: 4, minLatencyMs: 120, maxLatencyMs: 940,
    },
    executions: [{ ttfbMs: 700 }, { ttfbMs: 900 }, { ttfbMs: 800 }],
    performanceAnalysis: { recommendations: ['Verify TLS certificate chain validity and cipher compatibility on port 443.', 'Run a multi-region comparison or convert this check into a recurring Regional Uptime Monitor.'] },
  });
  const causes = findings.map((f) => f.cause);
  assert.equal(new Set(causes).size, causes.length, 'no duplicate causes');
  assert.deepEqual(causes, ['timeout', 'tls', 'slow-server', 'slow-tls', 'variability']);
  assert.deepEqual(findings.map((f) => f.severity), ['MEDIUM', 'MEDIUM', 'MEDIUM', 'MEDIUM', 'MEDIUM']);
  assert.equal(findings.find((f) => f.cause === 'slow-server').observed, 'Server wait (TTFB) was 800 ms.');
  assert.equal(findings.find((f) => f.cause === 'timeout').observed, '1 of 5 requests timed out.');
  assert.ok(!findings.some((f) => /multi-region/i.test(f.fix)), 'next-step suggestions are covered by buttons');
  for (const f of findings) assert.ok(!/[a-z]+_[a-z]+/.test(`${f.title} ${f.observed} ${f.fix}`), 'no raw codes');
});

test('findings: success-rate item only without a failure breakdown; healthy run has none', () => {
  const generic = buildPerformanceFindings({ metrics: { recordedExecutions: 4, successRatePercent: 75, failedExecutions: 1 } });
  assert.deepEqual(generic.map((f) => [f.cause, f.severity, f.observed]), [['failed-requests', 'MEDIUM', '1 of 4 requests failed (75% succeeded).']]);
  assert.deepEqual(buildPerformanceFindings({ metrics: ok({ averageTtfbMs: 120, consistencyScorePercent: 92 }), httpStatus: 200 }), []);
  assert.equal(classifyAnalysisText('Measured 5 request(s): avg 196 ms.'), 'restatement');
  assert.equal(classifyAnalysisText('Re-test from an alternate region to isolate the failure.'), 'next-step');
});

// ── Billing filter ─────────────────────────────────────────────────────────────

test('billing filter keeps only the client charge, refunds and adjustments', () => {
  const txs = [
    { _id: 1, type: 'debit', amount: 12, category: 'task_charge', description: 'Task charge' },
    { _id: 2, type: 'credit', amount: 8.4, category: 'node_reward', description: 'Node reward (70% share)' },
    { _id: 3, type: 'credit', amount: 3.6, category: 'platform_commission', description: 'Platform commission' },
    { _id: 4, type: 'credit', amount: 2.4, category: 'refund', description: 'Partial refund' },
    { _id: 5, type: 'credit', amount: 5, category: 'other', description: 'Node dynamic reward for task' },
    { _id: 6, type: 'debit', amount: 1, category: 'other', description: 'Legacy task debit' },
    { _id: 7, type: 'debit', amount: 9, category: 'withdrawal', description: 'Withdrawal reserved' },
    { _id: 8, type: 'credit', amount: 50, category: 'topup', description: 'Top-up' },
    { _id: 9, type: 'credit', amount: null, category: 'refund' },
    null,
  ];
  assert.deepEqual(filterClientBillingTransactions(txs).map((t) => t._id), [1, 4, 6]);
  assert.deepEqual(filterClientBillingTransactions(undefined), []);
});

test('client charge: net of refunds from the ledger, or the estimate when nothing was charged', () => {
  const summary = summarizeClientCharge([
    { type: 'debit', amount: 12, category: 'task_charge' },
    { type: 'credit', amount: 8.4, category: 'node_reward' },
    { type: 'credit', amount: 2.4, category: 'refund' },
  ], 12);
  assert.deepEqual({ ...summary, transactions: summary.transactions.length }, { source: 'ledger', charged: 12, refunded: 2.4, net: 9.6, transactions: 2 });
  assert.deepEqual(summarizeClientCharge([], 7), { source: 'estimate', charged: null, refunded: null, net: 7, transactions: [] });
  assert.equal(summarizeClientCharge(null, null).net, null);
});

// ── Measurements helpers ───────────────────────────────────────────────────────

test('timings: server wait = TTFB − measured connection phases; counts measured phases', () => {
  const full = derivePerformanceTimings({ averageDnsLookupMs: 20, averageTcpConnectMs: 30, averageTlsHandshakeMs: 50, averageTtfbMs: 380, averageContentDownloadMs: 40 });
  assert.deepEqual(full.timings, { dns: 20, tcp: 30, tls: 50, ttfb: 280, download: 40 });
  assert.equal(full.measuredCount, 5);
  const ttfbOnly = derivePerformanceTimings({ averageTtfbMs: 210 });
  assert.equal(ttfbOnly.measuredCount, 1);
  assert.equal(ttfbOnly.rawTtfbMeasured, true);
  assert.equal(derivePerformanceTimings({ averageDnsLookupMs: 300, averageTtfbMs: 100 }).timings.ttfb, null);
});

test('latency stats need 2+ samples; p95/p99 need percentilesMeaningful', () => {
  assert.equal(buildLatencyStats({ latencySamples: 1 }).show, false);
  const three = buildLatencyStats({ latencySamples: 3, p50LatencyMs: 190, p95LatencyMs: 300, consistencyScorePercent: 88 });
  assert.deepEqual(three.stats.map((s) => s.value), ['190 ms', 'Not measured', 'Not measured', '88%']);
  const five = buildLatencyStats({ latencySamples: 5, percentilesMeaningful: true, p50LatencyMs: 190, p95LatencyMs: 640, p99LatencyMs: 640 });
  assert.deepEqual(five.stats.map((s) => s.value).slice(0, 3), ['190 ms', '640 ms', '640 ms']);
});

test('regions sorted fastest to slowest with backend fastest/slowest marks', () => {
  const cmp = buildRegionComparison({
    fastestRegion: { taskId: 'b' }, slowestRegion: { taskId: 'c' },
    regions: [{ taskId: 'a', averageLatencyMs: 300 }, { taskId: 'x', averageLatencyMs: null }, { taskId: 'c', averageLatencyMs: 600 }, { taskId: 'b', averageLatencyMs: 150 }],
  });
  assert.deepEqual(cmp.rows.map((r) => r.taskId), ['b', 'a', 'c', 'x']);
  assert.deepEqual(cmp.rows.map((r) => r.barPercent), [25, 50, 100, null]);
  assert.equal(buildRegionComparison({ regions: [{ taskId: 'a' }] }), null);
});

test('every failure category has a sentence title and a short per-request label, never a raw code', async () => {
  const { FAILURE_WORDS, describeFailureCategory } = await import('./performanceReport.js');
  for (const [key, words] of Object.entries(FAILURE_WORDS)) {
    assert.ok(words.title && words.row && words.fix && words.cause, key);
    assert.ok(!/_/.test(`${words.title} ${words.row}`), `${key} labels are words`);
  }
  assert.equal(describeFailureCategory('timeout').row, 'Timed out');
  assert.equal(describeFailureCategory('never_seen_before').row, 'Failed');
});

test('cloud runs are labelled "NetShare Cloud", never as a country or the "Cloud" region keyword', async () => {
  const { derivePerformanceContext } = await import('./performanceReport.js');
  const cloud = derivePerformanceContext({
    task: { targetRegion: 'Cloud', executionSource: 'cloud' },
    evidence: { executionSource: 'cloud', observedExitCountry: 'United States', metrics: {} },
    regionAttribution: { requestedRegion: 'Cloud' },
  });
  assert.equal(cloud.locationLabel, 'NetShare Cloud');
  assert.equal(cloud.testedFrom, 'NetShare Cloud server');
  assert.equal(cloud.exitCountry, null, 'no exit country is claimed for cloud runs');
  const v = buildVerdict({ metrics: ok(), httpStatus: 200, grade: 'C', region: cloud.locationLabel });
  assert.equal(v.headline, 'Reliable but slow to respond from NetShare Cloud');

  const node = derivePerformanceContext({ task: { targetRegion: 'Pakistan' }, evidence: { observedExitCountry: 'Pakistan', metrics: {} } });
  assert.equal(node.testedFrom, 'Pakistan · Android device');
});
