// Development presentation fixtures only. This module has no storage or API calls.
const timestamp = '2026-10-17T08:30:00.000Z';
const definitions = [
  ['performance', 'performance_testing', 'settled', [182, 196, 171, 234, 198]],
  ['accessibility', 'accessibility_testing', 'settled', [247]],
  ['localization', 'localization_testing', 'settled', [201]],
  ['fetch', 'PUBLIC_DATA_FETCH', 'settled', []],
];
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
    return { task, evidence: { origin: { kind: 'demo', label: 'DEMO DATA · sample execution', live: false }, hasResult: true, success: true, quality: 'structured', recordedAt: timestamp, httpStatus: 200, executions, metrics, languages: name === 'localization' ? ['en-PK', 'en'] : [], tun: { samples: 0 }, error: null } };
  }),
};
export const demoFetch = { content: '{"region":"PK","available":true}', contentType: 'application/json', httpStatus: 200, responseSizeBytes: 32, ttfbMs: 71, totalTimeMs: 109, contractVersion: 1 };
const hashA = '3a'.repeat(32), hashB = '7b'.repeat(32);
export const demoUptime = { monitor: { spentCredits: 36 }, summary: { measuredChecks: 6, successfulChecks: 5, unavailableChecks: 1, uptimePercent: 83.33, p50LatencyMs: 196, p95LatencyMs: 234 }, runs: [182, 196, 0, 234, 198, 171].map((value,index)=>({ sequence: index+1, status: value ? 'completed' : 'failed', availabilitySuccess: Boolean(value), responseLatencyMs: value || null, region: 'Pakistan', completedAt: `2026-10-17T08:${String(index*5).padStart(2,'0')}:00Z`, errorReason: value ? null : 'Node disconnected before an HTTP response was recorded.' })) };
export const demoContent = { monitor: { baselineContentHash: hashA, lastContentHash: hashB, totalChanges: 2, spentCredits: 24 }, summary: { totalChanges: 2 }, runs: ['first_observation','no_change','changed','failed','changed'].map((status,index)=>({ sequence:index+1,status,contentHash: status === 'failed' ? null : status === 'changed' ? hashB : hashA, region:'Pakistan', completedAt:`2026-10-17T09:${String(index*5).padStart(2,'0')}:00Z`,errorReason:status === 'failed' ? 'HTTP request timed out; no hash was recorded.' : null })) };
