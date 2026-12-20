// Development presentation fixtures only. This module has no storage or API calls.
const timestamp = '2026-10-17T08:30:00.000Z';
const definitions = [
  ['performance', 'performance_testing', 'settled', [182, 196, 171, 234, 198]],
  ['accessibility', 'accessibility_testing', 'settled', [247]],
  ['localization', 'localization_testing', 'settled', [201]],
  ['fetch', 'PUBLIC_DATA_FETCH', 'settled', []],
];
// ── DEMO DATA: performance report scenarios ──────────────────────────────────
// Three complete GET /tasks/:id-shaped samples for /dev/results?view=performance:
//   single-failed  one request answered with HTTP 503
//   multi-success  five fast successful requests with socket phases
//   multi-region   six requests (one timeout) in a three-region comparison group
// Metrics are COMPUTED from the sample runs with the backend's resultEvidenceService
// formulas (all rows with a measured value count; nearest-rank percentiles; population
// std-dev consistency), never typed in. Billing rows deliberately include a node reward
// and platform commission so the demo also exercises the client-only billing filter.

const nearestRank = (sorted, fraction) => (sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] : null);

function buildDemoPerformanceEvidence(task, runs, { exitCountry, exitCountryCode, executionSource = 'node', minute = 30 }) {
  // run: [latencyMs, ttfbMs, dns, tcp, tls, download, success, statusCode, failureCategory, error, bytes]
  const executions = runs.map(([latencyMs, ttfbMs, dnsLookupMs, tcpConnectMs, tlsHandshakeMs, contentDownloadMs, success, statusCode, failureCategory = null, error = null, bytes = null], index) => ({
    execution: index + 1, success, statusCode, latencyMs, ttfbMs, dnsLookupMs, tcpConnectMs, tlsHandshakeMs, contentDownloadMs,
    responseSizeBytes: bytes, failureCategory, error, completedAt: `2026-10-17T08:${String(minute + index).padStart(2, '0')}:00.000Z`, finalUrl: task.targetUrl,
  }));
  const nums = (key) => executions.map((row) => row[key]).filter((v) => typeof v === 'number');
  const avg = (values) => (values.length ? values.reduce((x, y) => x + y, 0) / values.length : null);
  const latencies = nums('latencyMs');
  const sorted = [...latencies].sort((x, y) => x - y);
  const mean = avg(latencies);
  const stdDev = latencies.length >= 2 ? Math.round(Math.sqrt(latencies.reduce((acc, v) => acc + (v - mean) ** 2, 0) / latencies.length) * 10) / 10 : null;
  const mid = Math.floor(sorted.length / 2);
  const successful = executions.filter((row) => row.success === true).length;
  const failureBreakdown = {};
  for (const row of executions) if (row.success === false) failureBreakdown[row.failureCategory || 'network_error'] = (failureBreakdown[row.failureCategory || 'network_error'] || 0) + 1;
  const bytes = nums('responseSizeBytes');
  const metrics = {
    recordedExecutions: executions.length,
    successfulExecutions: successful,
    failedExecutions: executions.length - successful,
    successRatePercent: executions.length ? Math.round((successful / executions.length) * 100) : null,
    averageLatencyMs: mean,
    medianLatencyMs: sorted.length >= 2 ? (sorted.length % 2 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10) : null,
    minLatencyMs: sorted.length ? sorted[0] : null,
    maxLatencyMs: sorted.length ? sorted[sorted.length - 1] : null,
    stdDevLatencyMs: stdDev,
    consistencyScorePercent: stdDev !== null && mean > 0 ? Math.max(0, Math.min(100, Math.round((1 - stdDev / mean) * 100))) : null,
    p50LatencyMs: latencies.length >= 2 ? nearestRank(sorted, 0.5) : null,
    p95LatencyMs: latencies.length >= 5 ? nearestRank(sorted, 0.95) : null,
    p99LatencyMs: latencies.length >= 5 ? nearestRank(sorted, 0.99) : null,
    percentilesMeaningful: latencies.length >= 5,
    averageTtfbMs: avg(nums('ttfbMs')),
    averageDnsLookupMs: avg(nums('dnsLookupMs')),
    averageTcpConnectMs: avg(nums('tcpConnectMs')),
    averageTlsHandshakeMs: avg(nums('tlsHandshakeMs')),
    averageContentDownloadMs: avg(nums('contentDownloadMs')),
    failureBreakdown,
    latencySamples: latencies.length,
    ttfbSamples: nums('ttfbMs').length,
    transferredBytes: bytes.length ? bytes.reduce((x, y) => x + y, 0) : null,
    throughputBytesPerSec: bytes.length && latencies.length ? Math.round((bytes.reduce((x, y) => x + y, 0) * 1000) / latencies.reduce((x, y) => x + y, 0)) : null,
  };
  const httpStatus = [...executions].reverse().find((row) => typeof row.statusCode === 'number')?.statusCode ?? null;
  return {
    origin: { kind: 'demo', label: 'DEMO DATA · sample execution', live: false },
    hasResult: true, success: successful > 0, quality: 'structured', recordedAt: timestamp, httpStatus,
    observedExitCountry: exitCountry, observedExitCountryCode: exitCountryCode, executionSource,
    executions, metrics, languages: [], tun: { samples: executions.length, bytesInDelta: bytes.length ? bytes.reduce((x, y) => x + y, 0) + 1840 : 1840, bytesOutDelta: 920 * executions.length, packetsInDelta: 14 * executions.length, packetsOutDelta: 11 * executions.length }, error: null,
  };
}

function demoScenario({ id, region, exitCountry, exitCountryCode, runs, executionSource = 'node', estimatedCost, conclusion, findings = [], recommendations = [], groupComparison = null, minute }) {
  const task = { _id: id, serviceType: 'performance_testing', status: 'settled', targetUrl: 'https://example.com/', targetRegion: region, executionLimit: runs.length, executionSource, estimatedCost, createdAt: '2026-10-17T08:20:00.000Z' };
  const evidence = buildDemoPerformanceEvidence(task, runs, { exitCountry, exitCountryCode, executionSource, minute });
  const completedAt = evidence.executions[evidence.executions.length - 1].completedAt;
  const refund = evidence.metrics.failedExecutions > 0 ? Math.round((estimatedCost / runs.length) * evidence.metrics.failedExecutions * 100) / 100 : 0;
  return {
    task,
    result: { completedAt, executionSource, statusCode: evidence.httpStatus },
    evidence,
    performanceAnalysis: { conclusion, findings, recommendations, disclosures: ['DEMO DATA: no live request was made.'] },
    groupComparison,
    regionAttribution: { requestedRegion: region, verifiedExitRegion: exitCountry, assignedNodeRegion: exitCountry },
    timeline: {
      taskCreatedAt: task.createdAt,
      executionCompletedAt: completedAt,
      stateHistory: [
        { from: 'created', to: 'negotiating', reason: 'backend_offer_created', timestamp: '2026-10-17T08:20:05.000Z' },
        { from: 'negotiating', to: 'active', reason: 'datachannel_open', timestamp: '2026-10-17T08:20:07.000Z' },
        { from: 'active', to: 'completed', reason: 'task_result_settled', timestamp: completedAt },
      ],
    },
    billing: {
      estimatedCost,
      transactions: [
        { _id: `${id}-charge`, type: 'debit', amount: estimatedCost, category: 'task_charge', description: 'Sample: performance test charge', createdAt: task.createdAt },
        ...(refund > 0 ? [{ _id: `${id}-refund`, type: 'credit', amount: refund, category: 'refund', description: 'Sample: refund for failed requests', createdAt: completedAt }] : []),
        // Must never be shown to the client (filtered by filterClientBillingTransactions):
        { _id: `${id}-reward`, type: 'credit', amount: Math.round(estimatedCost * 0.7 * 100) / 100, category: 'node_reward', description: 'Sample: node reward (70% share)', createdAt: completedAt },
        { _id: `${id}-commission`, type: 'credit', amount: Math.round(estimatedCost * 0.3 * 100) / 100, category: 'platform_commission', description: 'Sample: platform commission (30%)', createdAt: completedAt },
      ],
      settlements: [],
    },
  };
}

export const demoPerformanceScenarios = {
  'single-failed': demoScenario({
    id: 'demo-perf-single-failed', region: 'Pakistan', exitCountry: 'Pakistan', exitCountryCode: 'PK', estimatedCost: 2, minute: 10,
    // backend-style conclusion with a raw code: the page must NOT show it verbatim
    conclusion: 'Target failed or degraded from Pakistan (http_error, 0% success across 1 request).',
    findings: ['Single execution latency: 412 ms (TTFB 398 ms).', 'Observed failures (1): http error: 1.'],
    recommendations: ['Inspect origin server health and upstream logs for 5xx responses returned during this probe.'],
    runs: [[412, 398, null, null, null, null, false, 503, 'http_error', 'Sample: HTTP 503 Service Unavailable', 1180]],
  }),
  'multi-success': demoScenario({
    id: 'demo-perf-multi-success', region: 'Germany', exitCountry: 'Germany', exitCountryCode: 'DE', estimatedCost: 10, minute: 20,
    conclusion: 'Target responded with HTTP 200 from Germany in 158 ms average (fast response, 100% success across 5 requests).',
    findings: ['Measured 5 request(s): avg 158 ms, median 156 ms.'],
    recommendations: ['Run a multi-region comparison or convert this check into a recurring Regional Uptime Monitor to detect regional latency regressions over time.'],
    runs: [
      [161, 118, 12, 18, 31, 43, true, 200, null, null, 14210],
      [152, 112, 11, 17, 30, 40, true, 200, null, null, 14210],
      [156, 115, 10, 18, 32, 41, true, 200, null, null, 14210],
      [149, 108, 12, 16, 29, 41, true, 200, null, null, 14210],
      [172, 126, 13, 19, 33, 46, true, 200, null, null, 14210],
    ],
  }),
  'multi-region': demoScenario({
    id: 'demo-performance', region: 'Pakistan', exitCountry: 'Pakistan', exitCountryCode: 'PK', estimatedCost: 12, minute: 30,
    conclusion: 'Target failed or degraded from Pakistan (timeout, 83% success across 6 requests).',
    findings: ['Measured 6 request(s): avg 277 ms.', 'Observed failures (1): timeout: 1.'],
    recommendations: ['Re-test from an alternate region to isolate whether the failure is region-specific or origin-wide.'],
    runs: [
      [182, 128, 18, 24, 41, 54, true, 200, null, null, 2048],
      [196, 141, 16, 26, 44, 55, true, 200, null, null, 2140],
      [171, 119, 15, 23, 39, 52, true, 200, null, null, 2232],
      [640, 590, 17, 25, 43, 50, true, 200, null, null, 2324],
      [null, null, 16, 24, null, null, false, null, 'timeout', 'Sample: request timed out after 15000 ms', null],
      [198, 140, 19, 27, 46, 58, true, 200, null, null, 2508],
    ],
    groupComparison: {
      conclusion: 'Sample comparison across three regions (DEMO DATA).',
      conditionDisclosure: 'DEMO DATA: all sample regions used GET with 6 requests per region.',
      totalRegions: 3, completedRegions: 3,
      fastestRegion: { taskId: 'demo-performance' },
      slowestRegion: { taskId: 'demo-performance-br' },
      regions: [
        { taskId: 'demo-performance-de', displayRegion: 'Germany', status: 'settled', httpStatus: 200, averageLatencyMs: 341.2, successRatePercent: 100, averageTtfbMs: 262.5 },
        { taskId: 'demo-performance-br', displayRegion: 'Brazil', status: 'settled', httpStatus: 200, averageLatencyMs: 612.8, successRatePercent: 100, averageTtfbMs: 511 },
        { taskId: 'demo-performance', displayRegion: 'Pakistan', status: 'settled', httpStatus: 200, averageLatencyMs: 277.4, successRatePercent: 83, averageTtfbMs: 223.6 },
      ],
    },
  }),
};

/** DEMO DATA: static AI summary text for the demo (the real page loads it from the API). */
export const demoAiSummary = {
  'single-failed': { takeaway: 'Sample: the server is up but answering with a temporary-unavailable error, so visitors in Pakistan see a failure instead of the page.', nextStep: 'Check the origin server health and logs for the time of this test.' },
  'multi-success': { takeaway: 'Sample: the site is fast and stable from Germany; no action is needed.', nextStep: 'Compare more regions to confirm visitors elsewhere get the same experience.' },
  'multi-region': { takeaway: 'Sample: Pakistan is the fastest of the three regions, but one request timed out and one was much slower than the rest.', nextStep: 'Run the test again to see whether the timeout repeats.' },
};

export const demoResults = {
  source: 'demo', total: 4, summary: { total: 4, completed: 4, failed: 0, pending: 0 },
  tasks: definitions.map(([name, serviceType, status, latencies]) => {
    const task = { _id: `demo-${name}`, serviceType, status, targetUrl: `https://example.com/${name}`, targetRegion: 'Pakistan', executionLimit: latencies.length || 1, createdAt: timestamp };
    const executions = latencies.map((latencyMs, index) => ({ execution: index + 1, success: true, statusCode: 200, latencyMs, responseSizeBytes: name === 'accessibility' ? 189517 : 2048 + index * 92, completedAt: timestamp, finalUrl: task.targetUrl,
      serviceEvidence: name === 'localization'
        ? { contentLanguage: 'en-PK', htmlLanguage: 'en', responseHeaders: { 'content-language': 'en-PK', 'content-type': 'text/html; charset=utf-8', vary: 'Accept-Language' } }
        : name === 'accessibility'
          ? { httpReachable: true, httpSuccess: true, hasHtmlLang: true, htmlLangValue: 'en', hasDocumentTitle: true, documentTitleText: 'Example Accessibility Page', hasViewportMeta: true, hasMainLandmark: true, hasH1Heading: false, imageCount: 12, imagesMissingAlt: 0, imagesEmptyAltCount: 2 }
          : null,
      error: null }));
    const metrics = { recordedExecutions: executions.length, averageLatencyMs: latencies.length ? latencies.reduce((a,b)=>a+b,0)/latencies.length : 109, minLatencyMs: latencies.length ? Math.min(...latencies) : 109, maxLatencyMs: latencies.length ? Math.max(...latencies) : 109, averageTtfbMs: null, latencySamples: latencies.length || 1, transferredBytes: executions.length ? executions.reduce((n,row)=>n+row.responseSizeBytes,0) : 32 };
    if (name === 'performance') return { task, evidence: demoPerformanceScenarios['multi-region'].evidence };
    return { task, evidence: { origin: { kind: 'demo', label: 'DEMO DATA · sample execution', live: false }, hasResult: true, success: true, quality: 'structured', recordedAt: timestamp, httpStatus: 200, executions, metrics, languages: name === 'localization' ? ['en-PK', 'en'] : [], tun: { samples: 0 }, error: null } };
  }),
};

export const demoFetch = { content: '{"region":"PK","available":true}', contentType: 'application/json', httpStatus: 200, responseSizeBytes: 32, ttfbMs: 71, totalTimeMs: 109, contractVersion: 1 };
const hashA = '3a'.repeat(32), hashB = '7b'.repeat(32);
export const demoUptime = { monitor: { spentCredits: 36 }, summary: { measuredChecks: 6, successfulChecks: 5, unavailableChecks: 1, uptimePercent: 83.33, p50LatencyMs: 196, p95LatencyMs: 234 }, runs: [182, 196, 0, 234, 198, 171].map((value,index)=>({ sequence: index+1, status: value ? 'completed' : 'failed', availabilitySuccess: Boolean(value), responseLatencyMs: value || null, region: 'Pakistan', completedAt: `2026-10-17T08:${String(index*5).padStart(2,'0')}:00Z`, errorReason: value ? null : 'Node disconnected before an HTTP response was recorded.' })) };
export const demoContent = { monitor: { baselineContentHash: hashA, lastContentHash: hashB, totalChanges: 2, spentCredits: 24 }, summary: { totalChanges: 2 }, runs: ['first_observation','no_change','changed','failed','changed'].map((status,index)=>({ sequence:index+1,status,contentHash: status === 'failed' ? null : status === 'changed' ? hashB : hashA, region:'Pakistan', completedAt:`2026-10-17T09:${String(index*5).padStart(2,'0')}:00Z`,errorReason:status === 'failed' ? 'HTTP request timed out; no hash was recorded.' : null })) };
