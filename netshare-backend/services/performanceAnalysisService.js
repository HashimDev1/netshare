import PDFDocument from 'pdfkit';
import { analysePageLoad } from './pageLoadAnalysis.js';
import { summarizeResult } from './resultEvidenceService.js';

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const csvCell = (value) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

const round1 = (num) => (typeof num === 'number' && Number.isFinite(num) ? Math.round(num * 10) / 10 : null);

/**
 * Deterministic conclusion, findings, recommendations, and honest disclosures
 * for a single performance test task. Never invents root causes or single-sample
 * percentiles.
 */
export const analyzeSinglePerformanceTask = (task, result, precomputedEvidence = null) => {
  const evidence = precomputedEvidence || summarizeResult(task, result);
  const metrics = evidence?.metrics || {};
  const region =
    evidence?.observedExitCountry && evidence.observedExitCountry !== 'Unknown'
      ? evidence.observedExitCountry
      : task?.targetRegion || 'requested region';

  if (!evidence?.hasResult) {
    return {
      conclusion:
        task?.status === 'failed'
          ? `Performance check failed before completion from ${region}: ${task?.resultSummary?.message || 'execution did not finish'}.`
          : `Performance test is ${task?.status || 'pending'} in ${region}; results will appear after execution completes.`,
      findings: [],
      recommendations: [],
      disclosures: ['No completed execution measurements have been recorded yet.'],
      failureBreakdown: {},
      sampleQuality: 'none',
    };
  }

  const count = metrics.recordedExecutions || 0;
  const successRate = metrics.successRatePercent ?? (evidence.success ? 100 : 0);
  const avg = metrics.averageLatencyMs != null ? Math.round(metrics.averageLatencyMs) : null;
  const httpStatus = evidence.httpStatus ?? result?.statusCode ?? null;
  const breakdown = metrics.failureBreakdown || {};

  let conclusion;
  if (evidence.success && avg !== null) {
    const speedNote =
      avg > 2000 ? 'elevated response time (>2s)' : avg > 800 ? 'moderate latency' : 'fast response';
    conclusion = `Target responded with HTTP ${httpStatus ?? 'OK'} from ${region} in ${avg} ms average (${speedNote}, ${successRate}% success across ${count || 1} request${count === 1 ? '' : 's'}).`;
  } else {
    const topFailure = Object.keys(breakdown)[0] || (httpStatus >= 400 ? `HTTP ${httpStatus}` : 'request failure');
    conclusion = `Target failed or degraded from ${region} (${topFailure}, ${successRate}% success across ${count || 1} request${count === 1 ? '' : 's'}).`;
  }

  const findings = [];
  if (avg !== null) {
    findings.push(
      count >= 2
        ? `Measured ${count} request(s): avg ${avg} ms, median ${metrics.medianLatencyMs ?? 'N/A'} ms, min ${metrics.minLatencyMs ?? 'N/A'} ms, max ${metrics.maxLatencyMs ?? 'N/A'} ms${metrics.consistencyScorePercent != null ? ` (${metrics.consistencyScorePercent}% consistency)` : ''}.`
        : `Single execution latency: ${avg} ms (${metrics.averageTtfbMs != null ? `TTFB ${Math.round(metrics.averageTtfbMs)} ms` : 'HTTP socket timing'}).`
    );
  }
  const phaseParts = [];
  if (metrics.averageDnsLookupMs != null) phaseParts.push(`DNS ${Math.round(metrics.averageDnsLookupMs)} ms`);
  if (metrics.averageTcpConnectMs != null) phaseParts.push(`TCP ${Math.round(metrics.averageTcpConnectMs)} ms`);
  if (metrics.averageTlsHandshakeMs != null) phaseParts.push(`TLS ${Math.round(metrics.averageTlsHandshakeMs)} ms`);
  if (metrics.averageTtfbMs != null) phaseParts.push(`TTFB ${Math.round(metrics.averageTtfbMs)} ms`);
  if (metrics.averageContentDownloadMs != null) phaseParts.push(`Download ${Math.round(metrics.averageContentDownloadMs)} ms`);
  if (phaseParts.length > 0) {
    findings.push(`Measured timing phases: ${phaseParts.join(', ')}.`);
  }

  if (Object.keys(breakdown).length > 0) {
    const summary = Object.entries(breakdown)
      .map(([cat, n]) => `${cat.replace(/_/g, ' ')}: ${n}`)
      .join(', ');
    findings.push(`Observed failures (${metrics.failedExecutions || 0}): ${summary}.`);
  }

  const recommendations = [];
  if (httpStatus >= 500 || breakdown.http_error) {
    recommendations.push('Inspect origin server health and upstream logs for 5xx responses returned during this probe.');
  } else if (breakdown.dns_failure) {
    recommendations.push(`Verify authoritative DNS records and regional resolver propagation for ${region}.`);
  } else if (breakdown.tls_failure) {
    recommendations.push('Verify TLS certificate chain validity and cipher compatibility on port 443.');
  } else if (metrics.averageTtfbMs != null && avg && metrics.averageTtfbMs / avg > 0.7 && avg > 600) {
    recommendations.push('TTFB accounts for over 70% of response time; evaluate origin caching or CDN edge proximity without guessing unmeasured backend causes.');
  } else if (evidence.success) {
    recommendations.push('Run a multi-region comparison or convert this check into a recurring Regional Uptime Monitor to detect regional latency regressions over time.');
  } else {
    recommendations.push('Re-test from an alternate region to isolate whether the failure is region-specific or origin-wide.');
  }

  const disclosures = [
    ...(evidence.standardContract?.warnings || []),
    ...(!metrics.percentilesMeaningful
      ? [`Percentiles (p95/p99) require at least 5 samples (current run has ${metrics.latencySamples || 0}); single-run charts are hidden.`]
      : []),
    'Origin root-cause attribution requires server-side APM/logs not visible from external HTTP observations.',
  ];

  return {
    conclusion,
    findings,
    recommendations,
    disclosures,
    failureBreakdown: breakdown,
    sampleQuality: count >= 5 ? 'multi_sample_with_percentiles' : count >= 2 ? 'multi_sample_basic' : 'single_sample',
  };
};

/**
 * Compares equivalent performance tasks across regions (linked by executionGroupId
 * or explicit comparable group).
 */
export const summarizePerformanceGroup = (tasks = [], resultsByTaskId = new Map()) => {
  if (!Array.isArray(tasks) || tasks.length === 0) return null;

  const regions = tasks.map((task) => {
    const id = String(task._id);
    const result = resultsByTaskId.get(id) || null;
    const evidence = summarizeResult(task, result);
    const m = evidence.metrics || {};
    const verifiedRegion =
      evidence.observedExitCountry && evidence.observedExitCountry !== 'Unknown'
        ? evidence.observedExitCountry
        : null;
    const execs = evidence.executions || [];
    const timestamps = execs
      .flatMap((e) => [e?.startedAt, e?.completedAt])
      .filter(Boolean)
      .map((ts) => new Date(ts).getTime())
      .filter(Number.isFinite);
    const minTs = timestamps.length ? Math.min(...timestamps) : (task.createdAt ? new Date(task.createdAt).getTime() : null);
    const maxTs = timestamps.length ? Math.max(...timestamps) : (result?.completedAt ? new Date(result.completedAt).getTime() : null);

    return {
      taskId: id,
      requestedRegion: task.targetRegion,
      verifiedRegion,
      displayRegion: verifiedRegion || task.targetRegion,
      method: task.method || 'GET',
      status: task.status,
      hasResult: evidence.hasResult,
      success: evidence.success === true,
      httpStatus: evidence.httpStatus ?? null,
      successRatePercent: m.successRatePercent ?? null,
      recordedExecutions: m.recordedExecutions || 0,
      averageLatencyMs: m.averageLatencyMs != null ? round1(m.averageLatencyMs) : null,
      medianLatencyMs: m.medianLatencyMs != null ? round1(m.medianLatencyMs) : null,
      minLatencyMs: m.minLatencyMs ?? null,
      maxLatencyMs: m.maxLatencyMs ?? null,
      p95LatencyMs: m.p95LatencyMs ?? null,
      averageDnsLookupMs: m.averageDnsLookupMs != null ? round1(m.averageDnsLookupMs) : null,
      averageTcpConnectMs: m.averageTcpConnectMs != null ? round1(m.averageTcpConnectMs) : null,
      averageTlsHandshakeMs: m.averageTlsHandshakeMs != null ? round1(m.averageTlsHandshakeMs) : null,
      averageTtfbMs: m.averageTtfbMs != null ? round1(m.averageTtfbMs) : null,
      averageContentDownloadMs: m.averageContentDownloadMs != null ? round1(m.averageContentDownloadMs) : null,
      failureBreakdown: m.failureBreakdown || {},
      error: evidence.error || null,
      windowStart: minTs ? new Date(minTs).toISOString() : null,
      windowEnd: maxTs ? new Date(maxTs).toISOString() : null,
      windowStartMs: minTs,
      windowEndMs: maxTs,
    };
  });

  const measuredSuccessful = regions
    .filter((r) => r.success && typeof r.averageLatencyMs === 'number')
    .sort((a, b) => a.averageLatencyMs - b.averageLatencyMs);

  const reachableRegions = regions.filter((r) => r.success).map((r) => r.displayRegion);
  const unreachableRegions = regions
    .filter((r) => r.hasResult && !r.success)
    .map((r) => ({ region: r.displayRegion, reason: r.error || `HTTP ${r.httpStatus || 0}` }));
  const pendingRegions = regions.filter((r) => !r.hasResult && ['pending', 'assigned', 'running'].includes(r.status)).map((r) => r.displayRegion);

  const fastestRegion = measuredSuccessful.length >= 1 ? measuredSuccessful[0] : null;
  const slowestRegion = measuredSuccessful.length >= 2 ? measuredSuccessful[measuredSuccessful.length - 1] : null;
  const latencySpreadMs = fastestRegion && slowestRegion
    ? round1(slowestRegion.averageLatencyMs - fastestRegion.averageLatencyMs)
    : null;
  const latencySpreadPercent = fastestRegion && slowestRegion && fastestRegion.averageLatencyMs > 0
    ? Math.round(((slowestRegion.averageLatencyMs - fastestRegion.averageLatencyMs) / fastestRegion.averageLatencyMs) * 100)
    : null;

  const timedRegions = regions.filter((r) => r.windowStartMs && r.windowEndMs);
  let executionTimingMode = 'insufficient_data';
  if (timedRegions.length >= 2) {
    let overlaps = false;
    for (let i = 0; i < timedRegions.length; i++) {
      for (let j = i + 1; j < timedRegions.length; j++) {
        if (timedRegions[i].windowStartMs <= timedRegions[j].windowEndMs && timedRegions[j].windowStartMs <= timedRegions[i].windowEndMs) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) break;
    }
    executionTimingMode = overlaps ? 'overlapping_or_simultaneous' : 'sequential';
  }

  let conclusion = `Comparing ${regions.length} regional check(s) for ${tasks[0].targetUrl}.`;
  if (fastestRegion && slowestRegion) {
    conclusion = `${fastestRegion.displayRegion} was fastest (${fastestRegion.averageLatencyMs} ms avg) vs ${slowestRegion.displayRegion} (${slowestRegion.averageLatencyMs} ms avg) — a ${latencySpreadMs} ms (${latencySpreadPercent ?? 0}%) spread.`;
  } else if (fastestRegion && unreachableRegions.length > 0) {
    conclusion = `${fastestRegion.displayRegion} succeeded (${fastestRegion.averageLatencyMs} ms avg) while ${unreachableRegions.map((u) => u.region).join(', ')} failed to reach target.`;
  } else if (pendingRegions.length > 0) {
    conclusion = `Waiting on ${pendingRegions.length} regional node execution(s) (${pendingRegions.join(', ')}) to complete comparison.`;
  }

  const methods = [...new Set(regions.map((r) => r.method))];
  const counts = [...new Set(tasks.map((t) => t.executionLimit))];
  const equivalentConditions = methods.length === 1 && counts.length === 1;

  return {
    executionGroupId: tasks[0].executionGroupId ? String(tasks[0].executionGroupId) : null,
    targetUrl: tasks[0].targetUrl,
    equivalentConditions,
    conditionDisclosure: equivalentConditions
      ? `All compared checks used ${methods[0]} with ${counts[0]} request(s) per region (${executionTimingMode === 'sequential' ? 'measured sequentially across separate windows' : executionTimingMode === 'overlapping_or_simultaneous' ? 'overlapping execution windows' : 'timing window incomplete'}).`
      : `Notice: regions used differing request methods (${methods.join(', ')}) or repeat counts (${counts.join(', ')}); direct comparisons may reflect test configuration differences.`,
    executionTimingMode,
    totalRegions: regions.length,
    completedRegions: regions.filter((r) => r.hasResult).length,
    reachableRegions,
    unreachableRegions,
    pendingRegions,
    fastestRegion: fastestRegion ? { region: fastestRegion.displayRegion, averageLatencyMs: fastestRegion.averageLatencyMs, taskId: fastestRegion.taskId } : null,
    slowestRegion: slowestRegion ? { region: slowestRegion.displayRegion, averageLatencyMs: slowestRegion.averageLatencyMs, taskId: slowestRegion.taskId } : null,
    latencySpreadMs,
    latencySpreadPercent,
    conclusion,
    regions: regions.map(({ windowStartMs: _ws, windowEndMs: _we, ...clean }) => clean),
  };
};

const renderPdfBuffer = (buildFn) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    buildFn(doc);
    doc.end();
  });

/**
 * Generates exportable performance intelligence report in pdf, html, csv, or json.
 */
// ── Cloud (PageSpeed Insights / Lighthouse) export sections ───────────────────
// Same order as the report page: grade & metrics → top issues → page size → evidence.
// Only values present in result.cloudPerformance are printed; missing ones read "Not measured".

const NM = 'Not measured';
const fmtMsCell = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v).toLocaleString('en-US')} ms` : NM);
const fmtBytesCell = (v) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return NM;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(2)} MB`;
};

export const buildCloudReportSections = (cloud) => {
  const m = cloud?.metrics || {};
  const issues = [...(cloud?.opportunities || []), ...(cloud?.diagnostics || [])]
    .sort((a, b) => ({ HIGH: 0, MED: 1, LOW: 2 }[a.severity] - { HIGH: 0, MED: 1, LOW: 2 }[b.severity]) || (b.savingsMs || 0) - (a.savingsMs || 0))
    .slice(0, 10);
  const crux = cloud?.crux;
  const cruxText = (k, unit) => (crux?.[k] ? `${unit === 'ms' ? fmtMsCell(crux[k].percentile) : crux[k].percentile} (${crux[k].category || 'n/a'})` : NM);
  return [
    {
      title: 'Performance score and metrics',
      rows: [
        ['Performance score', typeof cloud?.performanceScore === 'number' ? `${cloud.performanceScore} / 100` : NM],
        ['Largest Contentful Paint', fmtMsCell(m.lcpMs)],
        ['Total Blocking Time', fmtMsCell(m.tbtMs)],
        ['Cumulative Layout Shift', typeof m.cls === 'number' ? String(m.cls) : NM],
        ['First Contentful Paint', fmtMsCell(m.fcpMs)],
        ['Speed Index', fmtMsCell(m.speedIndexMs)],
        ['Time to Interactive', fmtMsCell(m.ttiMs)],
        ['Server response time (TTFB)', fmtMsCell(m.ttfbMs)],
      ],
    },
    {
      title: 'Top issues',
      rows: issues.length
        ? issues.map((i) => [
          `[${i.severity}] ${i.title || i.id}`,
          [i.savingsMs > 0 ? `saves ~${fmtMsCell(i.savingsMs)}` : null, i.savingsBytes > 0 ? `${fmtBytesCell(i.savingsBytes)} smaller` : null, i.displayValue || null]
            .filter(Boolean).join(' · ') || '—',
        ])
        : [['No failing performance audits', '—']],
    },
    {
      title: 'Page size',
      rows: [
        ['Total transfer size', fmtBytesCell(cloud?.totalBytes)],
        ['Total requests', typeof cloud?.totalRequests === 'number' ? String(cloud.totalRequests) : NM],
        ...(cloud?.resourceSummary || []).map((r) => [
          `${r.resourceType}`,
          `${typeof r.requestCount === 'number' ? r.requestCount : NM} requests · ${fmtBytesCell(r.transferSize)}`,
        ]),
      ],
    },
    {
      title: 'Evidence',
      rows: [
        ['Source', `PageSpeed Insights / Lighthouse ${cloud?.lighthouseVersion || 'version not reported'}`],
        ['Region', 'Cloud (Google)'],
        ['Device strategy', cloud?.strategy || NM],
        ['Tested at', cloud?.fetchTime || NM],
        ['Final URL', cloud?.finalUrl || NM],
        ['Passed audits', typeof cloud?.passedAuditCount === 'number' ? String(cloud.passedAuditCount) : NM],
        ['Field data (CrUX) LCP p75', cruxText('lcp', 'ms')],
        ['Field data (CrUX) INP p75', cruxText('inp', 'ms')],
        ['Field data (CrUX) CLS p75', cruxText('cls')],
        ['Lab data note', 'Lighthouse lab run on Google servers with simulated throttling; real visitors may differ.'],
      ],
    },
  ];
};

const stripCloudImages = (cloud) => ({
  ...cloud,
  finalScreenshot: cloud.finalScreenshot ? '[omitted from export]' : null,
  filmstrip: (cloud.filmstrip || []).map((f) => ({ timingMs: f.timingMs, data: '[omitted from export]' })),
});

// ── Real-device page load export sections ─────────────────────────────────────
// Values come only from result.pageLoad (validated at settlement) and analysePageLoad.
export const buildPageLoadReportSections = (pageLoad, pageAnalysis) => {
  const m = pageLoad?.metrics || {};
  const estimate = pageAnalysis?.estimatedScore || null;
  const device = pageLoad?.device || {};
  const summary = pageLoad?.resourceSummary || {};
  const severityRank = { high: 0, medium: 1, low: 2 };
  const failing = (pageAnalysis?.checks || []).filter((c) => c.status === 'fail')
    .sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
  return [
    {
      title: 'Estimated score and metrics',
      rows: [
        ['Estimated performance score', estimate ? `${estimate.score} / 100 (estimate, Lighthouse mobile curves without Speed Index)` : `${NM} (FCP or LCP not reported by this WebView)`],
        ['Largest Contentful Paint', fmtMsCell(m.lcpMs)],
        ['First Contentful Paint', fmtMsCell(m.fcpMs)],
        ['Total Blocking Time (approx.)', fmtMsCell(m.tbtApproxMs)],
        ['Cumulative Layout Shift', typeof m.cls === 'number' ? String(m.cls) : NM],
        ['Server response time (TTFB)', fmtMsCell(m.ttfbMs)],
        ['DOMContentLoaded', fmtMsCell(m.domContentLoadedMs)],
        ['Load event', fmtMsCell(m.loadMs)],
        ['DOM elements', typeof m.domElements === 'number' ? m.domElements.toLocaleString('en-US') : NM],
        ['LCP element', m.lcpElement?.tag ? [m.lcpElement.tag, m.lcpElement.id ? `#${m.lcpElement.id}` : null].filter(Boolean).join('') : NM],
      ],
    },
    {
      title: 'Findings',
      rows: failing.length
        ? failing.map((c) => [`[${String(c.severity).toUpperCase()}] ${c.title}`, `${c.observed}. ${c.fix}`])
        : [['No structural issues found', '—']],
    },
    {
      title: 'Page size',
      rows: [
        ['Total transfer size', fmtBytesCell(pageLoad?.totalBytes)],
        ['Total requests', typeof pageLoad?.totalRequests === 'number' ? String(pageLoad.totalRequests) : NM],
        ['Third-party requests', typeof summary.thirdPartyRequests === 'number' ? String(summary.thirdPartyRequests) : NM],
        ['Blocked requests', typeof summary.blockedRequests === 'number' ? String(summary.blockedRequests) : NM],
        ...Object.entries(summary.byType || {}).map(([type, v]) => [type, `${v.count} requests · ${fmtBytesCell(v.bytes)}`]),
        ['Limits reached', (pageLoad?.limitsHit || []).length ? pageLoad.limitsHit.join(', ') : 'None'],
      ],
    },
    {
      title: 'Evidence',
      rows: [
        ['Source', 'Real Android device (NetShare node WebView)'],
        ['Device', device.model || NM],
        ['Android', device.androidVersion ? `${device.androidVersion} (SDK ${device.sdkInt ?? 'n/a'})` : NM],
        ['WebView version', device.webViewVersion || NM],
        ['CPU cores / RAM', `${device.cpuCores ?? NM} / ${device.ramClass || NM}`],
        ['Network', device.networkType || NM],
        ['Viewport', device.widthCssPx ? `${device.widthCssPx}×${device.heightCssPx} CSS px @ ${device.devicePixelRatio}x` : NM],
        ['Metrics script injection', pageLoad?.injectionMethod || NM],
        ['Tested at', pageLoad?.executedAt ? new Date(pageLoad.executedAt).toISOString() : NM],
        ['Final URL', pageLoad?.finalUrl || NM],
        ['Main document status', typeof pageLoad?.httpStatus === 'number' ? String(pageLoad.httpStatus) : NM],
        ['Filmstrip frames', String((pageLoad?.filmstrip || []).length)],
        ['Scoring reference', estimate?.reference || 'https://developer.chrome.com/docs/lighthouse/performance/performance-scoring'],
        ['Method note', 'Cold load on one real device and network; no throttling. TBT is approximated from Long Tasks; Speed Index is not measured.'],
      ],
    },
  ];
};

const buildSectionedPerformanceExport = async ({ task, sections, sourceLabel, regionLabel, analysis, fmt, baseName }) => {
  if (fmt === 'csv') {
    const lines = [['section', 'item', 'value'].map(csvCell).join(',')];
    for (const s of sections) for (const [k, v] of s.rows) lines.push([s.title, k, v].map(csvCell).join(','));
    return { contentType: 'text/csv; charset=utf-8', filename: `${baseName}.csv`, body: `\ufeff${lines.join('\n')}\n` };
  }
  if (fmt === 'html') {
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>NetShare Performance Report</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111; margin: 32px; line-height: 1.5; }
  .meta { color: #555; font-size: 13px; margin-bottom: 18px; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0 22px; font-size: 13px; }
  th, td { border: 1px solid #ddd; padding: 8px; text-align: left; vertical-align: top; }
  th { background: #f3f4f6; width: 40%; }
</style></head><body>
  <h1>NetShare Performance Intelligence Report</h1>
  <div class="meta">Target: ${escapeHtml(task.targetUrl)} | Source: ${escapeHtml(sourceLabel)} | Region: ${escapeHtml(regionLabel)} | Generated: ${escapeHtml(new Date().toISOString())}</div>
  ${sections.map((s) => `<h2>${escapeHtml(s.title)}</h2><table>${s.rows.map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('')}</table>`).join('\n  ')}
  <h2>Methodological Disclosures</h2><ul>${(analysis?.disclosures || []).map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>
</body></html>`;
    return { contentType: 'text/html; charset=utf-8', filename: `${baseName}.html`, body: html };
  }
  const buffer = await renderPdfBuffer((doc) => {
    doc.fontSize(18).text('NetShare Performance Intelligence Report');
    doc.moveDown(0.4);
    doc.fontSize(10).fillColor('#555555').text(`Target: ${task.targetUrl}`);
    doc.text(`Source: ${sourceLabel} | Region: ${regionLabel}`);
    for (const s of sections) {
      doc.moveDown(0.8);
      doc.fillColor('#111111').fontSize(12).text(s.title);
      doc.fontSize(10);
      for (const [k, v] of s.rows) doc.text(`${k}: ${v}`);
    }
    doc.moveDown(0.6);
    doc.fontSize(9).fillColor('#666666').text('Evidence & Disclosures:');
    (analysis?.disclosures || []).forEach((d) => doc.text(`- ${d}`));
  });
  return { contentType: 'application/pdf', filename: `${baseName}.pdf`, body: buffer };
};

const buildCloudPerformanceExport = ({ task, cloud, analysis, fmt, baseName }) => buildSectionedPerformanceExport({
  task, analysis, fmt, baseName,
  sections: buildCloudReportSections(cloud),
  sourceLabel: `PageSpeed Insights / Lighthouse ${cloud.lighthouseVersion || ''}`.trim(),
  regionLabel: 'Cloud (Google)',
});

export const buildPerformanceReportExport = async ({
  task,
  result,
  evidence,
  analysis,
  groupComparison = null,
  format = 'csv',
}) => {
  const fmt = String(format || 'csv').toLowerCase();
  const baseName = `netshare-performance-${task._id}`;
  const metrics = evidence?.metrics || {};
  const executions = evidence?.executions || [];

  const cloud = result?.cloudPerformance?.source === 'pagespeed_insights' ? result.cloudPerformance : null;
  if (cloud && ['html', 'pdf', 'csv'].includes(fmt)) {
    return buildCloudPerformanceExport({ task, cloud, analysis, fmt, baseName });
  }
  const pageLoad = result?.pageLoad || null;
  const pageLoadAnalysis = pageLoad ? analysePageLoad(pageLoad) : null;
  if (pageLoad && ['html', 'pdf', 'csv'].includes(fmt)) {
    return buildSectionedPerformanceExport({
      task, analysis, fmt, baseName,
      sections: buildPageLoadReportSections(pageLoad, pageLoadAnalysis),
      sourceLabel: `Real Android device${pageLoad.device?.model ? ` (${pageLoad.device.model})` : ''}`,
      regionLabel: evidence?.observedExitCountry || task.targetRegion || NM,
    });
  }

  if (fmt === 'json') {
    return {
      contentType: 'application/json; charset=utf-8',
      filename: `${baseName}.json`,
      body: JSON.stringify(
        {
          schemaVersion: 'netshare.performance.report.v1',
          exportedAt: new Date().toISOString(),
          task: {
            id: String(task._id),
            targetUrl: task.targetUrl,
            method: task.method || 'GET',
            targetRegion: task.targetRegion,
            executionLimit: task.executionLimit,
            status: task.status,
            createdAt: task.createdAt,
          },
          region: evidence?.observedExitCountry || task.targetRegion,
          analysis,
          metrics,
          executions,
          groupComparison,
          ...(cloud ? { cloudPerformance: stripCloudImages(cloud) } : {}),
          ...(pageLoad ? { pageLoad, pageLoadAnalysis } : {}),
        },
        null,
        2
      ),
    };
  }

  if (fmt === 'html') {
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>NetShare Performance Report</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111; margin: 32px; line-height: 1.5; }
  h1, h2 { margin-bottom: 8px; }
  .meta { color: #555; font-size: 13px; margin-bottom: 18px; }
  .summary { border: 1px solid #ddd; border-left: 4px solid #059669; padding: 12px 16px; margin-bottom: 20px; background: #fafafa; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
  th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
  th { background: #f3f4f6; }
  ul { padding-left: 20px; }
</style></head><body>
  <h1>NetShare Performance Intelligence Report</h1>
  <div class="meta">Target: ${escapeHtml(task.targetUrl)} | Method: ${escapeHtml(task.method || 'GET')} | Region: ${escapeHtml(evidence?.observedExitCountry || task.targetRegion)} | Generated: ${escapeHtml(new Date().toISOString())}</div>
  <div class="summary"><strong>Conclusion:</strong> ${escapeHtml(analysis?.conclusion || 'N/A')}</div>
  <h2>Key Results</h2>
  <table>
    <tr><th>Metric</th><th>Value</th><th>Metric</th><th>Value</th></tr>
    <tr><td>Success Rate</td><td>${escapeHtml(metrics.successRatePercent != null ? `${metrics.successRatePercent}%` : 'N/A')}</td><td>Average Latency</td><td>${escapeHtml(metrics.averageLatencyMs != null ? `${Math.round(metrics.averageLatencyMs)} ms` : 'N/A')}</td></tr>
    <tr><td>TTFB Avg</td><td>${escapeHtml(metrics.averageTtfbMs != null ? `${Math.round(metrics.averageTtfbMs)} ms` : 'N/A')}</td><td></td><td></td></tr>
  </table>
  <h2>Important Findings</h2><ul>${(analysis?.findings || []).map((f) => `<li>${escapeHtml(f)}</li>`).join('') || '<li>No additional findings recorded.</li>'}</ul>
  <h2>Recommendations</h2><ul>${(analysis?.recommendations || []).map((r) => `<li>${escapeHtml(r)}</li>`).join('') || '<li>None.</li>'}</ul>
  <h2>Measurements</h2>
  <table>
    <tr><th>Metric</th><th>Value</th><th>Metric</th><th>Value</th></tr>
    <tr><td>Median Latency</td><td>${escapeHtml(metrics.medianLatencyMs != null ? `${metrics.medianLatencyMs} ms` : 'N/A (requires >= 2 samples)')}</td><td>p95 Latency</td><td>${escapeHtml(metrics.p95LatencyMs != null ? `${metrics.p95LatencyMs} ms` : 'N/A (requires >= 5 samples)')}</td></tr>
    <tr><td>DNS Lookup Avg</td><td>${escapeHtml(metrics.averageDnsLookupMs != null ? `${Math.round(metrics.averageDnsLookupMs)} ms` : 'Not isolated')}</td><td>TCP Connect Avg</td><td>${escapeHtml(metrics.averageTcpConnectMs != null ? `${Math.round(metrics.averageTcpConnectMs)} ms` : 'Not isolated')}</td></tr>
    <tr><td>TLS Handshake Avg</td><td>${escapeHtml(metrics.averageTlsHandshakeMs != null ? `${Math.round(metrics.averageTlsHandshakeMs)} ms` : 'Not isolated')}</td><td></td><td></td></tr>
  </table>
  ${groupComparison?.regions?.length ? `<h2>Regional Comparison</h2><table><tr><th>Region</th><th>HTTP</th><th>Avg Latency</th><th>Success Rate</th><th>TTFB</th></tr>${groupComparison.regions.map((r) => `<tr><td>${escapeHtml(r.displayRegion)}</td><td>${escapeHtml(r.httpStatus ?? 'N/A')}</td><td>${escapeHtml(r.averageLatencyMs != null ? `${r.averageLatencyMs} ms` : 'Failed')}</td><td>${escapeHtml(r.successRatePercent != null ? `${r.successRatePercent}%` : 'N/A')}</td><td>${escapeHtml(r.averageTtfbMs != null ? `${r.averageTtfbMs} ms` : 'N/A')}</td></tr>`).join('')}</table>` : ''}
  <h2>Methodological Disclosures</h2><ul>${(analysis?.disclosures || []).map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>
</body></html>`;
    return { contentType: 'text/html; charset=utf-8', filename: `${baseName}.html`, body: html };
  }

  if (fmt === 'pdf') {
    const buffer = await renderPdfBuffer((doc) => {
      doc.fontSize(18).text('NetShare Performance Intelligence Report');
      doc.moveDown(0.4);
      doc.fontSize(10).fillColor('#555555').text(`Target: ${task.targetUrl}`);
      doc.text(`Method: ${task.method || 'GET'} | Region: ${evidence?.observedExitCountry || task.targetRegion} | Status: ${task.status}`);
      doc.moveDown(0.8);

      // Section order mirrors the client Report tab: verdict → key results →
      // findings with fixes → measurements → evidence/disclosures. Same data as before.
      doc.fillColor('#111111').fontSize(12).text('Conclusion');
      doc.fontSize(10).text(analysis?.conclusion || 'N/A');
      doc.moveDown(0.8);

      doc.fontSize(12).text('Key Results');
      doc.fontSize(10);
      doc.text(`Success Rate: ${metrics.successRatePercent != null ? `${metrics.successRatePercent}%` : 'N/A'} (${metrics.successfulExecutions || 0}/${metrics.recordedExecutions || 0})`);
      doc.text(`Average Latency: ${metrics.averageLatencyMs != null ? `${Math.round(metrics.averageLatencyMs)} ms` : 'N/A'}`);
      if (metrics.averageTtfbMs != null) doc.text(`TTFB Avg: ${Math.round(metrics.averageTtfbMs)} ms`);

      doc.moveDown(0.8);
      doc.fontSize(12).text('Findings & Recommendations');
      doc.fontSize(10);
      (analysis?.findings || []).forEach((f) => doc.text(`- ${f}`));
      (analysis?.recommendations || []).forEach((r) => doc.text(`* ${r}`));

      doc.moveDown(0.8);
      doc.fontSize(12).text('Measurements');
      doc.fontSize(10);
      doc.text(`Min / Median / Max: ${metrics.minLatencyMs ?? 'N/A'} ms / ${metrics.medianLatencyMs ?? 'N/A'} ms / ${metrics.maxLatencyMs ?? 'N/A'} ms`);
      doc.text(`p95 Latency: ${metrics.p95LatencyMs != null ? `${metrics.p95LatencyMs} ms` : 'N/A (requires >= 5 samples)'}`);
      if (metrics.averageDnsLookupMs != null) doc.text(`DNS Lookup Avg: ${Math.round(metrics.averageDnsLookupMs)} ms`);
      if (metrics.averageTcpConnectMs != null) doc.text(`TCP Connect Avg: ${Math.round(metrics.averageTcpConnectMs)} ms`);
      if (metrics.averageTlsHandshakeMs != null) doc.text(`TLS Handshake Avg: ${Math.round(metrics.averageTlsHandshakeMs)} ms`);
      if (metrics.averageContentDownloadMs != null) doc.text(`Content Download Avg: ${Math.round(metrics.averageContentDownloadMs)} ms`);

      if (groupComparison?.regions?.length > 1) {
        doc.moveDown(0.8);
        doc.fontSize(12).text('Regional Comparison');
        doc.fontSize(10).text(groupComparison.conclusion);
        groupComparison.regions.forEach((r) => {
          doc.text(`- ${r.displayRegion}: HTTP ${r.httpStatus ?? 'N/A'}, Avg ${r.averageLatencyMs != null ? `${r.averageLatencyMs} ms` : 'Failed'}, Success ${r.successRatePercent != null ? `${r.successRatePercent}%` : 'N/A'}`);
        });
      }

      doc.moveDown(0.6);
      doc.fontSize(9).fillColor('#666666').text('Evidence & Disclosures:');
      (analysis?.disclosures || []).forEach((d) => doc.text(`- ${d}`));
    });
    return { contentType: 'application/pdf', filename: `${baseName}.pdf`, body: buffer };
  }

  // Formula-safe CSV fallback (matches execution rows + socket breakdown)
  const headers = [
    'taskId', 'targetUrl', 'method', 'targetRegion', 'verifiedRegion', 'status',
    'executionIndex', 'success', 'httpStatus', 'latencyMs', 'dnsLookupMs',
    'tcpConnectMs', 'tlsHandshakeMs', 'ttfbMs', 'contentDownloadMs',
    'responseSizeBytes', 'redirectCount', 'failureCategory', 'error', 'completedAt',
  ];
  const rows = (executions.length ? executions : [null]).map((ex) => [
    task._id,
    task.targetUrl,
    task.method || 'GET',
    task.targetRegion,
    evidence?.observedExitCountry || '',
    task.status,
    ex?.execution ?? '',
    ex?.success ?? (evidence?.success ?? ''),
    ex?.statusCode ?? (evidence?.httpStatus ?? ''),
    ex?.latencyMs ?? (result?.latencyMs ?? ''),
    ex?.dnsLookupMs ?? '',
    ex?.tcpConnectMs ?? '',
    ex?.tlsHandshakeMs ?? '',
    ex?.ttfbMs ?? '',
    ex?.contentDownloadMs ?? '',
    ex?.responseSizeBytes ?? '',
    ex?.redirectCount ?? '',
    ex?.failureCategory ?? '',
    ex?.error ?? (evidence?.error ?? ''),
    ex?.completedAt ?? (result?.completedAt?.toISOString?.() || ''),
  ]);
  const csv = `${headers.map(csvCell).join(',')}\r\n${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
  return { contentType: 'text/csv; charset=utf-8', filename: `${baseName}.csv`, body: `\uFEFF${csv}` };
};

