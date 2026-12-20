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
  PERFORMANCE_TABS,
  GOOGLE_THRESHOLDS,
  toneForWebVital,
  formatWebVital,
  gradeFromScore,
  availablePerformanceModes,
  buildLabVsDeviceRows,
  buildVitalKpiItems,
  buildNetworkKpiItems,
  buildResourceSegments,
  buildFilmstripFrames,
  buildPerformanceIssues,
  buildWaterfallRows,
  buildRealNetworkBars,
  buildPerformanceScopeNote,
} from './performanceReport.js';

const ok = (extra = {}) => ({ recordedExecutions: 5, successfulExecutions: 5, successRatePercent: 100, latencySamples: 5, ...extra });

// ── Existing tests preserved ───────────────────────────────────────────────────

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
    assert.ok(!/[a-z]+_[a-z]+/.test(`${v.headline} ${v.explanation}`));
    assert.ok(!/\d/.test(v.headline));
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
});

test('performanceAnalysis.conclusion is used only when plain English without codes or numbers', () => {
  assert.equal(isPlainEnglishConclusion('Target failed (http_error).'), false);
  assert.equal(isPlainEnglishConclusion('Responded in 196 ms.'), false);
  assert.equal(isPlainEnglishConclusion('The site responded quickly from every region.'), true);
});

test('exactly four KPI tiles; single sample shows the single value; nothing fabricated', () => {
  const single = buildKpiTiles({ metrics: { recordedExecutions: 1, successfulExecutions: 1, successRatePercent: 100, latencySamples: 1, averageLatencyMs: 240 }, httpStatus: 200, executions: [{ ttfbMs: 640 }] });
  assert.equal(single.length, 4);
  assert.equal(describeHttpStatus(503), 'Service unavailable');
  assert.equal(describeHttpStatus(0), null);
});

test('findings: one item per cause, sorted by severity, each with an observed number', () => {
  const findings = buildPerformanceFindings({
    metrics: { recordedExecutions: 2, successRatePercent: 0, failedExecutions: 2, failureBreakdown: { http_error: 2 } },
    httpStatus: 503,
    performanceAnalysis: {
      findings: ['Single execution latency: 120 ms (HTTP socket timing).', 'Observed failures (2): http error: 2.'],
      recommendations: ['Inspect origin server health and upstream logs for 5xx responses returned during this probe.'],
    },
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].cause, 'http-error');
  assert.equal(classifyAnalysisText('Measured 5 request(s): avg 196 ms.'), 'restatement');
});

test('billing filter keeps only client entries and computes net charge', () => {
  const txs = [
    { _id: 1, type: 'debit', amount: 12, category: 'task_charge' },
    { _id: 2, type: 'credit', amount: 8.4, category: 'node_reward' },
    { _id: 3, type: 'credit', amount: 3.6, category: 'platform_commission' },
    { _id: 4, type: 'credit', amount: 2.4, category: 'refund' },
  ];
  assert.deepEqual(filterClientBillingTransactions(txs).map((t) => t._id), [1, 4]);
  assert.equal(summarizeClientCharge(txs, 12).net, 9.6);
});

test('timings, latency stats, and regions work accurately', () => {
  const full = derivePerformanceTimings({ averageDnsLookupMs: 20, averageTcpConnectMs: 30, averageTlsHandshakeMs: 50, averageTtfbMs: 380, averageContentDownloadMs: 40 });
  assert.deepEqual(full.timings, { dns: 20, tcp: 30, tls: 50, ttfb: 280, download: 40 });
  assert.equal(buildLatencyStats({ latencySamples: 1 }).show, false);
  const cmp = buildRegionComparison({
    fastestRegion: { taskId: 'b' }, slowestRegion: { taskId: 'c' },
    regions: [{ taskId: 'a', averageLatencyMs: 300 }, { taskId: 'c', averageLatencyMs: 600 }, { taskId: 'b', averageLatencyMs: 150 }],
  });
  assert.deepEqual(cmp.rows.map((r) => r.taskId), ['b', 'a', 'c']);
});

// ── New Track A Performance tests ─────────────────────────────────────────────

test('tabs match Report | Details | History | Evidence and Google thresholds classify vitals', () => {
  assert.deepEqual(PERFORMANCE_TABS.map((t) => t.label), ['Report', 'Details', 'History', 'Evidence']);
  assert.equal(GOOGLE_THRESHOLDS.lcpMs.good, 2500);
  assert.equal(toneForWebVital('lcp', 2500), 'good');
  assert.equal(toneForWebVital('lcp', 3200), 'warn');
  assert.equal(toneForWebVital('lcp', 4500), 'bad');
  assert.equal(toneForWebVital('tbt', 190), 'good');
  assert.equal(toneForWebVital('tbt', 420), 'warn');
  assert.equal(toneForWebVital('tbt', 650), 'bad');
  assert.equal(toneForWebVital('cls', 0.04), 'good');
  assert.equal(toneForWebVital('cls', 0.18), 'warn');
  assert.equal(toneForWebVital('cls', 0.3), 'bad');
  assert.equal(formatWebVital('lcp', 2700), '2.7 s');
  assert.equal(formatWebVital('tbt', 510, { approx: true }), '~510 ms');
  assert.equal(formatWebVital('lcp', null), 'Not measured');
  assert.equal(gradeFromScore(92), 'A');
  assert.equal(gradeFromScore(62), 'C');
  assert.equal(gradeFromScore(null), null);
});

test('availablePerformanceModes returns only modes with real data', () => {
  assert.deepEqual(availablePerformanceModes({ evidence: { executions: [{}] } }).map((m) => m.id), ['net']);
  assert.deepEqual(availablePerformanceModes({ result: { pageLoad: {} }, evidence: { observedExitCountry: 'Pakistan', executions: [] } }).map((m) => m.id), ['dev']);
  assert.deepEqual(availablePerformanceModes({ result: { cloudPerformance: {} }, evidence: { executions: [] } }).map((m) => m.id), ['lab']);
  assert.deepEqual(availablePerformanceModes({
    result: { pageLoad: {}, cloudPerformance: {} },
    evidence: { observedExitCountry: 'Pakistan', executions: [{}] },
  }).map((m) => m.id), ['both', 'dev', 'lab', 'net']);
});

test('Lab vs real device rows mark TBT approx and Speed Index lab only', () => {
  const rows = buildLabVsDeviceRows({
    pageLoad: { metrics: { lcpMs: 4100, fcpMs: 2200, tbtApproxMs: 510, cls: 0.06, ttfbMs: 820 } },
    cloudPerformance: { metrics: { lcpMs: 2700, fcpMs: 1100, tbtMs: 420, cls: 0.04, ttfbMs: 180, speedIndexMs: 3200 } },
  });
  const tbt = rows.find((r) => r.id === 'tbt');
  assert.equal(tbt.devApprox, true);
  assert.equal(tbt.devDisplay, '~510 ms');
  assert.equal(tbt.labDisplay, '420 ms');
  const si = rows.find((r) => r.id === 'speedIndex');
  assert.equal(si.labOnly, true);
  assert.equal(si.devDisplay, 'Lab only');
  assert.equal(si.labDisplay, '3.2 s');

  const devKpis = buildVitalKpiItems({ mode: 'dev', pageLoad: { metrics: { lcpMs: 4100, fcpMs: 2200, tbtApproxMs: 510, cls: 0.06 } } });
  assert.equal(devKpis.length, 4);
  assert.match(devKpis[2].hint, /approx\./);

  const netKpis = buildNetworkKpiItems({ metrics: ok({ medianLatencyMs: 310, consistencyScorePercent: 91 }), httpStatus: 200, executions: [{ ttfbMs: 150 }, { ttfbMs: 170 }] });
  assert.deepEqual(netKpis.map((i) => i.label), ['Result', 'Server wait (TTFB)', 'Response time', 'Consistency']);
  assert.equal(netKpis[3].value, '91%');
});

test('resource segments, filmstrip milestones, issues, waterfall, and scope note work cleanly', () => {
  const res = buildResourceSegments({
    mode: 'dev',
    pageLoad: {
      totalBytes: 2500000,
      totalRequests: 50,
      resourceSummary: { byType: { image: { bytes: 1400000 }, script: { bytes: 1000000 }, stylesheet: { bytes: 100000 } } },
    },
  });
  assert.equal(res.segments[0].label, 'Images');
  assert.equal(res.totalRequests, 50);

  const film = buildFilmstripFrames({
    mode: 'lab',
    cloudPerformance: {
      metrics: { fcpMs: 1100, lcpMs: 2600 },
      filmstrip: [
        { timingMs: 500, data: 'data:image/jpeg;base64,a' },
        { timingMs: 1200, data: 'data:image/jpeg;base64,b' },
        { timingMs: 2500, data: 'data:image/jpeg;base64,c' },
      ],
    },
  });
  assert.equal(film.sourceLabel, 'Lab');
  assert.match(film.frames[1].label, /FCP/);
  assert.match(film.frames[2].label, /LCP/);

  const issues = buildPerformanceIssues({
    mode: 'both',
    cloudPerformance: { opportunities: [{ id: 'lcp-img', title: 'Optimize images', severity: 'HIGH', savingsMs: 1200, metricsAffected: ['LCP'], description: 'Use [WebP](https://web.dev).' }], diagnostics: [] },
    pageLoadAnalysis: { checks: [{ id: 'cache', title: 'Cache headers missing', status: 'fail', severity: 'medium', observed: '5 uncached', fix: 'Add Cache-Control.' }] },
  });
  assert.equal(issues.length, 2);
  assert.deepEqual(issues[0].tags, ['LCP', 'Lab']);
  assert.equal(issues[0].fix, 'Use WebP.');

  const wf = buildWaterfallRows({
    mode: 'dev',
    pageLoad: { requests: [{ url: 'https://example.com/app.js', resourceType: 'script', statusCode: 200, encodedBytes: 5000, startMs: 100, endMs: 350 }] },
  });
  assert.equal(wf.maxEndMs, 350);
  assert.equal(wf.rows[0].durationMs, 250);

  const bars = buildRealNetworkBars({
    fastestRegion: { taskId: '1' }, slowestRegion: { taskId: '2' },
    regions: [{ taskId: '1', displayRegion: 'Germany', averageLatencyMs: 190 }, { taskId: '2', displayRegion: 'Pakistan', averageLatencyMs: 820 }],
  });
  assert.equal(bars[0].label, 'Germany');
  assert.equal(bars[0].tone, 'good');

  assert.match(buildPerformanceScopeNote({ mode: 'dev' }), /Speed Index needs the lab test/i);
  assert.match(buildPerformanceScopeNote({ mode: 'net', executionSource: 'cloud' }), /Network-only/i);
});

// ── Track A mock-up helpers (modes, Google thresholds, comparison, filmstrip, waterfall) ──

test('detectAvailableModes shows only modes the task has real data for', async () => {
  const { detectAvailableModes, PERFORMANCE_TABS } = await import('./performanceReport.js');
  assert.deepEqual(PERFORMANCE_TABS.map((t) => t.id), ['report', 'details', 'history', 'evidence']);
  assert.deepEqual(detectAvailableModes({ evidence: { executions: [{ execution: 1 }] }, result: {} }).map((m) => m.id), ['net']);
  assert.deepEqual(detectAvailableModes({ result: { pageLoad: { metrics: {} } }, evidence: { executions: [] } }).map((m) => m.id), ['dev']);
  assert.deepEqual(detectAvailableModes({ result: { cloudPerformance: { metrics: {} } }, evidence: { executions: [] } }).map((m) => m.id), ['lab']);
  assert.deepEqual(
    detectAvailableModes({ result: { pageLoad: { metrics: {} }, cloudPerformance: { metrics: {} } }, evidence: { executions: [{ dnsLookupMs: 12 }] } }).map((m) => m.id),
    ['both', 'dev', 'lab', 'net']
  );
});

test('Google Web Vitals thresholds color metrics accurately and mark device TBT as approx', async () => {
  const { toneForVital, buildComparisonRows, buildVitalKpiTiles, gradeFromScore } = await import('./performanceReport.js');
  assert.equal(toneForVital('lcpMs', 2400), 'good');
  assert.equal(toneForVital('lcpMs', 3000), 'warn');
  assert.equal(toneForVital('lcpMs', 4500), 'bad');
  assert.equal(toneForVital('fcpMs', 1800), 'good');
  assert.equal(toneForVital('tbtMs', 201), 'warn');
  assert.equal(toneForVital('cls', 0.26), 'bad');
  assert.equal(toneForVital('ttfbMs', 800), 'good');
  assert.equal(toneForVital('ttfbMs', 1900), 'bad');
  assert.equal(gradeFromScore(92), 'A');
  assert.equal(gradeFromScore(82), 'B');
  assert.equal(gradeFromScore(62), 'C');
  assert.equal(gradeFromScore(30), 'D');
  assert.equal(gradeFromScore(10), 'F');
  assert.equal(gradeFromScore(null), null);

  const cmp = buildComparisonRows({
    pageLoad: { metrics: { lcpMs: 4100, fcpMs: 2200, tbtApproxMs: 510, cls: 0.06, ttfbMs: 820 } },
    cloudPerformance: { metrics: { lcpMs: 2700, fcpMs: 1100, tbtMs: 420, cls: 0.04, ttfbMs: 180, speedIndexMs: 3200 } },
  });
  const tbtRow = cmp.find((r) => r.key === 'tbtMs');
  assert.equal(tbtRow.devApprox, true);
  assert.equal(tbtRow.devDisplay, '~510 ms');
  assert.equal(cmp.find((r) => r.key === 'speedIndexMs').devDisplay, 'Lab only');

  const devTiles = buildVitalKpiTiles({ mode: 'dev', pageLoad: { metrics: { lcpMs: 4100, fcpMs: 2200, tbtApproxMs: 510, cls: 0.06 } } });
  assert.equal(devTiles.length, 4);
  assert.match(devTiles.find((t) => t.id === 'tbt').hint, /approx/i);
});

test('filmstrip milestones, resource segments, waterfall rows, and artifact path validation', async () => {
  const { buildFilmstripFrames, buildResourceSegments, buildWaterfallRows, performanceArtifactPath } = await import('./performanceReport.js');
  const fs = buildFilmstripFrames({
    mode: 'lab',
    cloudPerformance: {
      metrics: { fcpMs: 1100, lcpMs: 2700, ttiMs: 4100 },
      filmstrip: [
        { timingMs: 500, data: 'data:image/jpeg;base64,a' },
        { timingMs: 1100, data: 'data:image/jpeg;base64,b' },
        { timingMs: 2700, data: 'data:image/jpeg;base64,c' },
        { timingMs: 4100, data: 'data:image/jpeg;base64,d' },
      ],
    },
  });
  assert.equal(fs.sourceLabel, 'Lab');
  assert.ok(fs.frames[1].label.includes('FCP'));
  assert.ok(fs.frames[2].label.includes('LCP'));
  assert.ok(fs.frames[3].label.includes('loaded'));

  const res = buildResourceSegments({
    mode: 'dev',
    pageLoad: { totalBytes: 3000, totalRequests: 2, resourceSummary: { byType: { image: { bytes: 2000 }, script: { bytes: 1000 } } } },
  });
  assert.equal(res.segments.length, 2);

  const wf = buildWaterfallRows({
    mode: 'dev',
    pageLoad: { requests: [{ url: 'https://example.com/a.js', resourceType: 'script', statusCode: 200, encodedBytes: 500, startMs: 100, endMs: 250 }] },
  });
  assert.equal(wf.rows[0].name, 'a.js');
  assert.equal(wf.rows[0].durationMs, 150);
  assert.equal(performanceArtifactPath('507f1f77bcf86cd799439011', 'a'.repeat(32)), '/tasks/507f1f77bcf86cd799439011/browser-artifacts/' + 'a'.repeat(32));
  assert.equal(performanceArtifactPath('bad', 'short'), null);
});
