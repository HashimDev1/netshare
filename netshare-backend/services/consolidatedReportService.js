/**
 * consolidatedReportService.js
 *
 * Produces executive customer intelligence reports and multi-format exports
 * (JSON, Markdown, HTML, CSV, PDF) across all NetShare 3.0 services and
 * execution sources (Android Nodes, NetShare Cloud, External Providers, Hybrid).
 */

import PDFDocument from 'pdfkit';
import {
  buildGroupObservations,
  normalizeTaskObservations,
} from './unifiedObservationService.js';
import { csvSafeCell, escapeHtml } from './intelligenceExportService.js';

export const CONSOLIDATED_REPORT_VERSION = 'netshare.consolidated.report.v1';

const SERVICE_LABELS = Object.freeze({
  performance_testing: 'Performance & Regional Latency Intelligence',
  PUBLIC_DATA_FETCH: 'Public Data Fetch & Extraction',
  INTELLIGENCE_DOCUMENT_FETCH: 'Multi-Page Research Intelligence',
  ECOMMERCE_MONITOR: 'E-commerce Price & Offer Intelligence',
  REGIONAL_UPTIME_MONITOR: 'Regional Uptime & Availability Intelligence',
  CONTENT_CHANGE_MONITOR: 'Website Content Change Intelligence',
  SSL_CERTIFICATE_CHECK: 'SSL/TLS Certificate Inspection',
  SSL_CERTIFICATE_MONITOR: 'SSL/TLS Certificate Monitoring',
  BROWSER_PAGE_INSPECT: 'Rendered Browser Page Inspection',
  accessibility_testing: 'Accessibility Audit Report',
  localization_testing: 'Localization & Regional Content Intelligence',
});

const SOURCE_TITLES = Object.freeze({
  node: 'Participating Android Node Network',
  cloud: 'NetShare Cloud Executor',
  external: 'Authorized External Measurement Network',
});

const buildPdfBuffer = (report) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 44, size: 'A4' });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const es = report.executiveSummary;
    doc.fontSize(18).fillColor('#09090b').text(es.serviceLabel);
    doc.moveDown(0.25);
    doc.fontSize(9).fillColor('#52525b').text(
      `Generated: ${report.generatedAt} | Status: ${es.overallStatus.toUpperCase()} | Success: ${es.completedObservations}/${es.totalObservations}`
    );
    doc.moveDown(0.8);

    doc.fontSize(12).fillColor('#09090b').text('Executive Summary');
    doc.fontSize(10).fillColor('#18181b').text(es.headline);
    for (const hl of es.highlights.slice(0, 6)) {
      doc.fontSize(9).fillColor('#27272a').text(`- ${hl}`);
    }
    doc.moveDown(0.8);

    if (report.verifiedFindings.length > 0) {
      doc.fontSize(12).fillColor('#09090b').text('Verified Findings');
      for (const f of report.verifiedFindings.slice(0, 14)) {
        doc.fontSize(9.5).fillColor('#111827').text(`[${String(f.severity || 'info').toUpperCase()}] ${f.title}: ${f.detail}`);
      }
      doc.moveDown(0.8);
    }

    doc.fontSize(12).fillColor('#09090b').text('Source & Methodology Disclosure');
    for (const sm of report.sourceMethodology) {
      doc.fontSize(9).fillColor('#3f3f46').text(`- ${sm.title} (${sm.observationCount} obs): ${sm.disclosure}`);
    }
    doc.moveDown(0.8);

    if (report.recommendedActions.length > 0) {
      doc.fontSize(12).fillColor('#09090b').text('Recommended Actions');
      for (const act of report.recommendedActions.slice(0, 8)) {
        doc.fontSize(9).fillColor('#18181b').text(`- ${act}`);
      }
      doc.moveDown(0.8);
    }

    doc.fontSize(11).fillColor('#09090b').text('Confidence & Limitations');
    doc.fontSize(9).fillColor('#52525b').text(
      `Confidence: ${report.confidenceAndLimitations.confidenceLevel.toUpperCase()} — ${report.confidenceAndLimitations.reason}`
    );
    for (const lim of report.confidenceAndLimitations.limitations.slice(0, 5)) {
      doc.fontSize(8.5).fillColor('#52525b').text(`- ${lim}`);
    }

    doc.end();
  });

/**
 * Builds a complete, consolidated intelligence report from normalized observations.
 */
export const buildConsolidatedReport = ({
  task = null,
  result = null,
  tasks = [],
  resultsByTaskId = new Map(),
  executionGroupId = null,
  billing = null,
} = {}) => {
  const effectiveTasks = tasks.length > 0 ? tasks : (task ? [task] : []);
  const resMap = resultsByTaskId instanceof Map ? resultsByTaskId : new Map();
  if (task && result && !resMap.has(String(task._id))) {
    resMap.set(String(task._id), result);
  }

  const groupObs = effectiveTasks.length > 1
    ? buildGroupObservations(effectiveTasks, resMap)
    : (() => {
        const obs = task ? normalizeTaskObservations(task, result) : [];
        const singleMap = new Map(task ? [[String(task._id), result]] : []);
        const summary = buildGroupObservations(task ? [task] : [], singleMap);
        return { ...summary, observations: obs.length ? obs : summary.observations };
      })();

  const observations = groupObs.observations || [];
  const primaryService = observations[0]?.displayServiceType || task?.serviceType || 'performance_testing';
  const serviceLabel = SERVICE_LABELS[primaryService] || primaryService;
  const targetUrls = [...new Set(observations.map((o) => o.targetUrl).filter(Boolean))];
  const regionsCovered = [...new Set(observations.map((o) => o.observedRegion).filter(Boolean))];
  const sourcesUsed = groupObs.sourcesPresent || [];

  const completedObservations = observations.filter((o) => o.status === 'completed').length;
  const failedObservations = observations.filter((o) => o.status === 'failed' || o.status === 'cancelled').length;
  const pendingObservations = observations.length - completedObservations - failedObservations;
  const successRatePercent = observations.length
    ? Math.round((completedObservations / observations.length) * 100)
    : 0;

  let overallStatus = 'pending';
  if (observations.length > 0 && pendingObservations === 0) {
    overallStatus = completedObservations === observations.length
      ? 'completed'
      : completedObservations > 0
        ? 'partial_success'
        : 'failed';
  } else if (observations.length > 0) {
    overallStatus = 'in_progress';
  }

  // Regional comparison strictly using measured successful observations
  const regionLatMap = new Map();
  for (const obs of observations) {
    if (obs.status !== 'completed' || obs.timings?.totalTimeMs == null || !obs.observedRegion) continue;
    const key = `${obs.observedRegion} (${obs.executionSource})`;
    if (!regionLatMap.has(key)) {
      regionLatMap.set(key, {
        region: obs.observedRegion,
        executionSource: obs.executionSource,
        providerIdentity: obs.providerIdentity,
        latencies: [],
      });
    }
    regionLatMap.get(key).latencies.push(obs.timings.totalTimeMs);
  }
  const regionalComparison = [...regionLatMap.values()]
    .map((entry) => {
      const avgMs = Math.round(entry.latencies.reduce((s, n) => s + n, 0) / entry.latencies.length);
      return {
        region: entry.region,
        executionSource: entry.executionSource,
        providerIdentity: entry.providerIdentity,
        samples: entry.latencies.length,
        avgLatencyMs: avgMs,
        minLatencyMs: Math.min(...entry.latencies),
        maxLatencyMs: Math.max(...entry.latencies),
      };
    })
    .sort((a, b) => a.avgLatencyMs - b.avgLatencyMs);

  const crossSourceDeltaMs =
    groupObs.bySource.node.avgLatencyMs != null && groupObs.bySource.cloud.avgLatencyMs != null
      ? Math.abs(groupObs.bySource.node.avgLatencyMs - groupObs.bySource.cloud.avgLatencyMs)
      : null;

  // Deterministic Verified Findings strictly from observed evidence
  const verifiedFindings = [];
  const highlights = [];
  const recommendedActions = [];

  for (const obs of observations) {
    const sp = obs.servicePayload;
    if (!sp) continue;

    if (sp.kind === 'ecommerce' && sp.product) {
      const p = sp.product;
      if (p.ok) {
        const stockText = p.stockAvailable === true ? 'In Stock' : p.stockAvailable === false ? 'Out of Stock' : 'Stock Unlisted';
        const priceText = p.listedPrice != null ? `${p.currency} ${p.listedPrice}` : 'Price unlisted';
        verifiedFindings.push({
          category: 'ecommerce_offer',
          severity: p.stockAvailable === false ? 'warning' : 'positive',
          title: p.extractedTitle || p.seller || obs.targetUrl,
          detail: `${priceText} · ${stockText} · Source: ${obs.observedRegion} (${obs.executionSource})`,
          evidenceRef: obs.observationId,
        });
      } else {
        verifiedFindings.push({
          category: 'ecommerce_extraction',
          severity: 'warning',
          title: `Product extraction incomplete (${obs.targetUrl})`,
          detail: p.error || p.failureCategory || 'Price or stock selector could not verify listing.',
          evidenceRef: obs.observationId,
        });
        recommendedActions.push(`Inspect selector or JSON-LD structure for ${obs.targetUrl} (${p.failureCategory || 'extraction_issue'}).`);
      }
    } else if (sp.kind === 'ssl' && sp.sslCheck) {
      const s = sp.sslCheck;
      const daysText = s.daysRemaining != null ? `${s.daysRemaining} days remaining` : 'expiry unmeasured';
      const severity = s.trusted && s.hostnameMatch !== false && (s.daysRemaining == null || s.daysRemaining > 14) ? 'positive' : 'warning';
      verifiedFindings.push({
        category: 'ssl_certificate',
        severity,
        title: `TLS inspection for ${s.host || obs.targetUrl}`,
        detail: `Trusted: ${Boolean(s.trusted)} · Issuer: ${s.issuer || 'Unknown'} · Protocol: ${s.tlsProtocol || 'Unknown'} · ${daysText}`,
        evidenceRef: obs.observationId,
      });
      if (!s.trusted || s.hostnameMatch === false) {
        recommendedActions.push(`Verify TLS certificate chain and SAN hostname configuration on ${s.host || obs.targetUrl}.`);
      } else if (s.daysRemaining != null && s.daysRemaining <= 14) {
        recommendedActions.push(`Renew TLS certificate for ${s.host || obs.targetUrl} (${s.daysRemaining} days remaining).`);
      }
    } else if (sp.kind === 'accessibility') {
      const c = sp.counts || {};
      verifiedFindings.push({
        category: 'accessibility',
        severity: (c.failedChecks || 0) > 0 ? 'warning' : 'positive',
        title: `Accessibility audit (${sp.testingMethod || 'static_html'})`,
        detail: `Failed: ${c.failedChecks ?? 0} · Needs review: ${c.needsReviewChecks ?? 0} · Passed: ${c.passedChecks ?? 0}`,
        evidenceRef: obs.observationId,
      });
      if ((c.failedChecks || 0) > 0) {
        recommendedActions.push(`Remediate ${c.failedChecks} failed accessibility check(s) identified in ${obs.targetUrl}.`);
      }
    } else if (sp.kind === 'accessibility_lighthouse' || sp.kind === 'browser_lighthouse') {
      const scores = sp.categoryScores || {};
      verifiedFindings.push({
        category: 'external_lighthouse',
        severity: 'info',
        title: 'Google PageSpeed Insights Lighthouse Scores',
        detail: Object.entries(scores).map(([k, v]) => `${k}: ${v}/100`).join(' · ') || 'No category scores returned',
        evidenceRef: obs.observationId,
      });
    } else if (sp.kind === 'browser_inspect') {
      verifiedFindings.push({
        category: 'browser_inspect',
        severity: obs.success ? 'positive' : 'warning',
        title: `Rendered WebView Inspection (${obs.observedRegion})`,
        detail: `Viewport: ${sp.viewport?.width || '?'}x${sp.viewport?.height || '?'} · Page load: ${sp.pageLoadTimeMs != null ? `${sp.pageLoadTimeMs}ms` : 'unmeasured'} · Screenshot: ${sp.hasScreenshot ? 'Captured' : 'None'}`,
        evidenceRef: obs.observationId,
      });
    } else if (sp.kind === 'content_change' && sp.snapshot) {
      verifiedFindings.push({
        category: 'content_change',
        severity: 'info',
        title: `Normalized Content Snapshot (${obs.observedRegion})`,
        detail: `SHA-256: ${String(sp.snapshot.normalizedContentHash || '').slice(0, 12)}… · Normalized length: ${sp.snapshot.normalizedLength ?? 0} chars`,
        evidenceRef: obs.observationId,
      });
    } else if (sp.kind === 'public_fetch') {
      verifiedFindings.push({
        category: 'public_fetch',
        severity: obs.success ? 'positive' : 'warning',
        title: sp.extractedSummary?.title || obs.finalUrl || obs.targetUrl,
        detail: `Content-Type: ${sp.contentType || 'unknown'} · Words: ${sp.extractedSummary?.wordCount ?? 'N/A'} · Headings: ${sp.extractedSummary?.headingsCount ?? 0} · Links: ${sp.extractedSummary?.linksCount ?? 0}`,
        evidenceRef: obs.observationId,
      });
    } else if (sp.kind === 'localization' && sp.evidence) {
      const ev = sp.evidence;
      verifiedFindings.push({
        category: 'localization',
        severity: Array.isArray(ev.warnings) && ev.warnings.length > 0 ? 'warning' : 'positive',
        title: `Localization inspection (${obs.observedRegion})`,
        detail: `HTML lang: ${ev.htmlLanguage || 'none'} · Content-Language: ${ev.contentLanguage || 'none'} · hreflang tags: ${ev.hreflangCount ?? 0}`,
        evidenceRef: obs.observationId,
      });
    }
  }

  for (const obs of observations) {
    if (obs.status === 'failed') {
      verifiedFindings.push({
        category: 'execution_failure',
        severity: 'critical',
        title: `${obs.observedRegion} (${obs.executionSource}) execution failed`,
        detail: obs.error || obs.failureCategory || 'Target check failed before completing.',
        evidenceRef: obs.observationId,
      });
      if (obs.failureCategory === 'timeout') {
        recommendedActions.push(`Investigate response timeout on ${obs.targetUrl} from ${obs.observedRegion}.`);
      }
    }
  }

  if (regionalComparison.length >= 2) {
    const fastest = regionalComparison[0];
    const slowest = regionalComparison[regionalComparison.length - 1];
    highlights.push(
      `Fastest observed endpoint: ${fastest.region} (${fastest.executionSource}, avg ${fastest.avgLatencyMs}ms); slowest: ${slowest.region} (${slowest.executionSource}, avg ${slowest.avgLatencyMs}ms).`
    );
  } else if (regionalComparison.length === 1) {
    const only = regionalComparison[0];
    highlights.push(`Measured average latency: ${only.avgLatencyMs}ms in ${only.region} (${only.executionSource}).`);
  }
  if (crossSourceDeltaMs != null) {
    highlights.push(
      `Cross-source variance: Participating Android Nodes averaged ${groupObs.bySource.node.avgLatencyMs}ms vs NetShare Cloud ${groupObs.bySource.cloud.avgLatencyMs}ms (delta ${crossSourceDeltaMs}ms).`
    );
  }
  if (completedObservations > 0) {
    highlights.push(`${completedObservations} of ${observations.length} observation(s) completed across ${regionsCovered.length || 1} location scope(s).`);
  }
  if (failedObservations > 0) {
    highlights.push(`${failedObservations} observation(s) failed and eligible unused task reservations were refunded.`);
  }

  const headline =
    observations.length === 0
      ? `No observations have completed yet for ${serviceLabel}.`
      : failedObservations === 0 && completedObservations > 0
        ? `${serviceLabel} completed cleanly across ${observations.length} observation(s) (${sourcesUsed.join(' + ')}).`
        : completedObservations > 0
          ? `${serviceLabel} produced ${completedObservations} successful and ${failedObservations} failed observation(s).`
          : `${serviceLabel} did not complete any valid observation (${failedObservations} failed).`;

  const sourceMethodology = sourcesUsed.map((src) => {
    const obsForSource = observations.filter((o) => o.executionSource === src);
    const providers = [...new Set(obsForSource.map((o) => o.providerIdentity).filter(Boolean))];
    return {
      source: src,
      title: SOURCE_TITLES[src] || src,
      providers,
      observationCount: obsForSource.length,
      disclosure: obsForSource[0]?.provenance?.measurementConditions || 'Measured observation source.',
    };
  });

  const limitations = [];
  if (sourcesUsed.includes('cloud')) {
    limitations.push('NetShare Cloud observations reflect server-side datacenter connectivity rather than regional residential/mobile ISP last-mile routing.');
  }
  if (sourcesUsed.includes('external')) {
    limitations.push('External measurements reflect third-party Globalping / Google PageSpeed infrastructure and remain separate from Android node metrics.');
  }
  if (observations.length < 5 && primaryService === 'performance_testing') {
    limitations.push('Latency percentiles (P95/P99) require at least 5 completed samples; single/low-count probes report observed values without inferred percentiles.');
  }
  if (recommendedActions.length === 0 && completedObservations > 0 && failedObservations === 0) {
    recommendedActions.push('No immediate remediation required based on currently observed evidence; schedule recurring checks if continuous monitoring is needed.');
  }

  let confidenceLevel = 'limited';
  let confidenceReason = 'Limited completed samples or execution errors prevent high-confidence conclusions.';
  if (completedObservations >= 3 && failedObservations === 0) {
    confidenceLevel = 'high';
    confidenceReason = `Multiple independent verified observations (${completedObservations}) succeeded consistently.`;
  } else if (completedObservations >= 1) {
    confidenceLevel = 'moderate';
    confidenceReason = `${completedObservations} verified observation(s) succeeded${failedObservations > 0 ? ` with ${failedObservations} failure(s)` : ''}.`;
  }

  return {
    schemaVersion: CONSOLIDATED_REPORT_VERSION,
    generatedAt: new Date().toISOString(),
    executionGroupId: executionGroupId || task?.executionGroupId || null,
    taskId: task?._id ? String(task._id) : null,
    executiveSummary: {
      serviceType: primaryService,
      serviceLabel,
      overallStatus,
      headline,
      targetUrls,
      totalObservations: observations.length,
      completedObservations,
      failedObservations,
      pendingObservations,
      successRatePercent,
      sourcesUsed,
      regionsCovered,
      highlights,
    },
    sourceMethodology,
    sourceComparison: {
      bySource: groupObs.bySource,
      crossSourceDeltaMs,
      regionalComparison,
    },
    verifiedFindings,
    recommendedActions: [...new Set(recommendedActions)],
    confidenceAndLimitations: {
      confidenceLevel,
      reason: confidenceReason,
      partialCoverage: failedObservations > 0 || pendingObservations > 0,
      limitations,
    },
    billing: billing || null,
    appendixObservations: observations.map((o) => ({
      observationId: o.observationId,
      taskId: o.taskId,
      targetUrl: o.targetUrl,
      observedRegion: o.observedRegion,
      executionSource: o.executionSource,
      providerIdentity: o.providerIdentity,
      connectionClass: o.connectionClass,
      networkType: o.networkType,
      nodeRef: o.nodeRef,
      status: o.status,
      httpStatus: o.httpStatus,
      totalTimeMs: o.timings?.totalTimeMs ?? null,
      ttfbMs: o.timings?.ttfbMs ?? null,
      responseSizeBytes: o.responseSizeBytes ?? null,
      failureCategory: o.failureCategory,
      error: o.error,
      observedAt: o.observedAt,
    })),
  };
};

/**
 * Exports a ConsolidatedReport into JSON, Markdown, HTML, CSV, or PDF.
 */
export const buildConsolidatedReportExport = async ({
  report,
  format = 'json',
  filenameBase = 'netshare-consolidated-report',
} = {}) => {
  const fmt = String(format || 'json').trim().toLowerCase();
  const safeBase = String(filenameBase || 'netshare-report').replace(/[^a-z0-9._-]+/gi, '-');

  if (fmt === 'json') {
    return {
      contentType: 'application/json; charset=utf-8',
      filename: `${safeBase}.json`,
      body: JSON.stringify(report, null, 2),
    };
  }

  if (fmt === 'md' || fmt === 'markdown') {
    const es = report.executiveSummary;
    const lines = [
      `# ${es.serviceLabel}`,
      '',
      `- **Status:** ${es.overallStatus}`,
      `- **Generated:** ${report.generatedAt}`,
      `- **Observations:** ${es.completedObservations}/${es.totalObservations} completed (${es.successRatePercent}%)`,
      `- **Sources:** ${es.sourcesUsed.join(', ') || 'none'}`,
      `- **Regions:** ${es.regionsCovered.join(', ') || 'none'}`,
      '',
      '## Executive Summary',
      es.headline,
      '',
      ...es.highlights.map((h) => `- ${h}`),
      '',
      '## Verified Findings',
      ...(report.verifiedFindings.length
        ? report.verifiedFindings.map((f) => `- **[${String(f.severity || 'info').toUpperCase()}] ${f.title}:** ${f.detail}`)
        : ['- No verified findings recorded.']),
      '',
      '## Source & Methodology Disclosure',
      ...report.sourceMethodology.map((sm) => `- **${sm.title}** (${sm.observationCount} obs): ${sm.disclosure}`),
      '',
      '## Recommended Actions',
      ...report.recommendedActions.map((a) => `- ${a}`),
      '',
      '## Confidence & Limitations',
      `- **Confidence:** ${report.confidenceAndLimitations.confidenceLevel} — ${report.confidenceAndLimitations.reason}`,
      ...report.confidenceAndLimitations.limitations.map((l) => `- ${l}`),
    ];
    return {
      contentType: 'text/markdown; charset=utf-8',
      filename: `${safeBase}.md`,
      body: lines.join('\n'),
    };
  }

  if (fmt === 'csv') {
    const headers = [
      'observationId',
      'taskId',
      'targetUrl',
      'observedRegion',
      'executionSource',
      'providerIdentity',
      'connectionClass',
      'networkType',
      'status',
      'httpStatus',
      'totalTimeMs',
      'ttfbMs',
      'responseSizeBytes',
      'failureCategory',
      'error',
      'observedAt',
    ];
    const rows = [
      headers.map(csvSafeCell).join(','),
      ...report.appendixObservations.map((o) =>
        headers.map((h) => csvSafeCell(o[h])).join(',')
      ),
    ];
    return {
      contentType: 'text/csv; charset=utf-8',
      filename: `${safeBase}.csv`,
      body: rows.join('\r\n'),
    };
  }

  if (fmt === 'html') {
    const es = report.executiveSummary;
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(es.serviceLabel)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; margin: 32px; line-height: 1.5; }
  h1, h2 { margin: 0 0 8px; }
  .meta { color: #52525b; font-size: 13px; margin-bottom: 18px; }
  .summary { border: 1px solid #e4e4e7; border-left: 4px solid #059669; padding: 12px 16px; margin-bottom: 20px; background: #fafafa; }
  table { width: 100%; border-collapse: collapse; margin: 14px 0 22px; font-size: 13px; }
  th, td { border: 1px solid #e4e4e7; padding: 8px; text-align: left; }
  th { background: #f4f4f5; }
  ul { padding-left: 20px; margin: 8px 0 18px; }
</style></head><body>
  <h1>${escapeHtml(es.serviceLabel)}</h1>
  <div class="meta">Generated: ${escapeHtml(report.generatedAt)} | Status: ${escapeHtml(es.overallStatus)} | Completed: ${es.completedObservations}/${es.totalObservations} | Sources: ${escapeHtml(es.sourcesUsed.join(', ') || 'none')}</div>
  <div class="summary"><strong>Executive Summary:</strong> ${escapeHtml(es.headline)}</div>
  <ul>${es.highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>
  <h2>Verified Findings</h2>
  <ul>${(report.verifiedFindings.length ? report.verifiedFindings.map((f) => `<li><strong>[${escapeHtml(String(f.severity || 'info').toUpperCase())}] ${escapeHtml(f.title)}:</strong> ${escapeHtml(f.detail)}</li>`).join('') : '<li>No verified findings recorded.</li>')}</ul>
  <h2>Observation Ledger</h2>
  <table><thead><tr><th>Target</th><th>Region</th><th>Source</th><th>Provider</th><th>Status</th><th>HTTP</th><th>Latency (ms)</th></tr></thead><tbody>
  ${report.appendixObservations.map((o) => `<tr><td>${escapeHtml(o.targetUrl)}</td><td>${escapeHtml(o.observedRegion)}</td><td>${escapeHtml(o.executionSource)}</td><td>${escapeHtml(o.providerIdentity)}</td><td>${escapeHtml(o.status)}</td><td>${o.httpStatus ?? '-'}</td><td>${o.totalTimeMs ?? '-'}</td></tr>`).join('')}
  </tbody></table>
  <h2>Source &amp; Methodology Disclosure</h2>
  <ul>${report.sourceMethodology.map((sm) => `<li><strong>${escapeHtml(sm.title)}:</strong> ${escapeHtml(sm.disclosure)}</li>`).join('')}</ul>
  <h2>Confidence &amp; Limitations</h2>
  <p><strong>${escapeHtml(report.confidenceAndLimitations.confidenceLevel.toUpperCase())}:</strong> ${escapeHtml(report.confidenceAndLimitations.reason)}</p>
  <ul>${report.confidenceAndLimitations.limitations.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
</body></html>`;
    return {
      contentType: 'text/html; charset=utf-8',
      filename: `${safeBase}.html`,
      body: html,
    };
  }

  if (fmt === 'pdf') {
    const pdfBuf = await buildPdfBuffer(report);
    return {
      contentType: 'application/pdf',
      filename: `${safeBase}.pdf`,
      body: pdfBuf,
    };
  }

  throw Object.assign(new Error(`Unsupported consolidated export format '${format}'`), { status: 400 });
};

export default {
  CONSOLIDATED_REPORT_VERSION,
  buildConsolidatedReport,
  buildConsolidatedReportExport,
};
