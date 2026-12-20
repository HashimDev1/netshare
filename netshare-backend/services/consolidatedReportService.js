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

const SOURCE_LABELS = Object.freeze({
  node: 'Android Node',
  cloud: 'NetShare Cloud',
  external: 'External Probe',
});

const STATUS_LABELS = Object.freeze({
  completed: 'Completed',
  settled: 'Completed',
  partial: 'Partial',
  failed: 'Failed',
  pending: 'Pending',
  cancelled: 'Cancelled',
});

const formatSourceLabel = (src) => SOURCE_LABELS[String(src || '').toLowerCase()] || (src ? String(src) : 'Unknown');
const formatStatusLabel = (s) => STATUS_LABELS[String(s || '').toLowerCase()] || (s ? String(s) : 'Pending');

const pluralize = (count, singular, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

const formatReportDate = (iso) => {
  if (!iso) return 'Unknown date';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  })} UTC`;
};

const formatBytesShort = (bytes) => {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
};

const statusColors = (status) => {
  const s = String(status || '').toLowerCase();
  if (s === 'completed' || s === 'settled') return { accent: '#059669', bg: '#ecfdf5', text: '#065f46', border: '#a7f3d0' };
  if (s === 'failed' || s === 'cancelled') return { accent: '#e11d48', bg: '#fff1f2', text: '#9f1239', border: '#fecdd3' };
  return { accent: '#d97706', bg: '#fffbeb', text: '#92400e', border: '#fde68a' };
};

const severityMeta = (sev) => {
  const s = String(sev || 'info').toLowerCase();
  if (s === 'positive') return { label: 'Passed', bg: '#ecfdf5', text: '#065f46', border: '#a7f3d0' };
  if (s === 'critical') return { label: 'Issue', bg: '#fff1f2', text: '#9f1239', border: '#fecdd3' };
  if (s === 'warning') return { label: 'Warning', bg: '#fffbeb', text: '#92400e', border: '#fde68a' };
  return { label: 'Info', bg: '#f1f5f9', text: '#334155', border: '#cbd5e1' };
};

const buildSummaryKpis = (report) => {
  const es = report.executiveSummary;
  const obs = report.appendixObservations || [];
  const firstHttp = obs.find((o) => o.httpStatus != null)?.httpStatus ?? null;
  const latencyVals = obs.map((o) => Number(o.totalTimeMs)).filter((n) => Number.isFinite(n) && n >= 0);
  const avgLatency = latencyVals.length
    ? Math.round(latencyVals.reduce((sum, n) => sum + n, 0) / latencyVals.length)
    : null;
  const totalBytes = obs.map((o) => Number(o.responseSizeBytes)).find((n) => Number.isFinite(n) && n > 0) ?? null;

  return [
    {
      label: 'HTTP Response',
      value: firstHttp != null ? (firstHttp === 0 ? 'No response' : `HTTP ${firstHttp}`) : formatStatusLabel(es.overallStatus),
    },
    {
      label: 'Avg Response Time',
      value: avgLatency != null ? `${avgLatency.toLocaleString()} ms` : 'Not measured',
    },
    {
      label: 'Checks Passed',
      value: `${es.completedObservations} / ${es.totalObservations} (${es.successRatePercent}%)`,
    },
    {
      label: totalBytes != null ? 'Response Size' : 'Regions Checked',
      value: totalBytes != null ? formatBytesShort(totalBytes) : `${es.regionsCovered.length || 1}`,
    },
  ];
};

const buildPdfBuffer = (report) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4', bufferPages: true });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const es = report.executiveSummary;
    const tone = statusColors(es.overallStatus);
    const left = 40;
    const width = doc.page.width - left * 2;
    const kpis = buildSummaryKpis(report);

    const ensureSpace = (needed = 60) => {
      if (doc.y + needed > doc.page.height - 54) {
        doc.addPage();
      }
    };

    // Top brand header strip
    doc.rect(left, 34, width, 3).fill(tone.accent);
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text('NetShare', left, 48, { continued: true });
    doc.font('Helvetica').fontSize(9).fillColor('#64748b').text('   ·   SERVICE INTELLIGENCE REPORT');

    // Status pill top right
    const statusText = formatStatusLabel(es.overallStatus).toUpperCase();
    const pillW = Math.max(76, doc.widthOfString(statusText) + 20);
    doc.roundedRect(left + width - pillW, 44, pillW, 20, 10).fill(tone.bg);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(tone.text).text(statusText, left + width - pillW, 50, { width: pillW, align: 'center' });

    // Report title & metadata
    doc.y = 76;
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#0f172a').text(es.serviceLabel, left, doc.y, { width });
    doc.moveDown(0.2);
    if (es.targetUrls?.length) {
      doc.font('Helvetica').fontSize(10).fillColor('#0891b2').text(es.targetUrls.join(', '), left, doc.y, { width });
      doc.moveDown(0.15);
    }
    doc.font('Helvetica').fontSize(8.5).fillColor('#64748b').text(
      `Generated ${formatReportDate(report.generatedAt)}  ·  Source: ${(es.sourcesUsed || []).map(formatSourceLabel).join(', ') || 'Not recorded'}  ·  ${pluralize(es.regionsCovered.length || 1, 'region')}`,
      left,
      doc.y,
      { width }
    );
    doc.moveDown(0.9);

    // Executive Summary card with left accent bar
    const sumY = doc.y;
    const sumText = es.headline;
    doc.font('Helvetica').fontSize(10);
    const sumH = Math.max(54, doc.heightOfString(sumText, { width: width - 32 }) + (es.highlights.length ? 30 : 22));
    doc.roundedRect(left, sumY, width, sumH, 8).fillAndStroke('#f8fafc', '#e2e8f0');
    doc.rect(left, sumY, 4, sumH).fill(tone.accent);
    doc.font('Helvetica-Bold').fontSize(8).fillColor(tone.text).text('EXECUTIVE SUMMARY', left + 16, sumY + 12);
    doc.font('Helvetica').fontSize(10).fillColor('#0f172a').text(sumText, left + 16, sumY + 26, { width: width - 32 });
    if (es.highlights.length) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#475569').text(es.highlights.slice(0, 2).join('  ·  '), left + 16, doc.y + 4, { width: width - 32 });
    }
    doc.y = sumY + sumH + 16;

    // 4-Column KPI Grid
    const gap = 10;
    const cardW = (width - gap * 3) / 4;
    const kpiY = doc.y;
    kpis.forEach((kpi, idx) => {
      const x = left + idx * (cardW + gap);
      doc.roundedRect(x, kpiY, cardW, 52, 7).fillAndStroke('#ffffff', '#e2e8f0');
      doc.font('Helvetica-Bold').fontSize(7).fillColor('#64748b').text(kpi.label.toUpperCase(), x + 10, kpiY + 11, { width: cardW - 20 });
      doc.font('Helvetica-Bold').fontSize(13).fillColor('#0f172a').text(String(kpi.value), x + 10, kpiY + 25, { width: cardW - 20 });
    });
    doc.y = kpiY + 68;

    // Key Findings
    if (report.verifiedFindings.length > 0) {
      ensureSpace(70);
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text('Key Findings', left, doc.y);
      doc.moveDown(0.35);
      for (const f of report.verifiedFindings.slice(0, 12)) {
        ensureSpace(46);
        const sm = severityMeta(f.severity);
        const fy = doc.y;
        const bodyText = `${f.title}: ${f.detail}`;
        doc.font('Helvetica').fontSize(9);
        const rowH = Math.max(30, doc.heightOfString(bodyText, { width: width - 86 }) + 16);
        doc.roundedRect(left, fy, width, rowH, 6).fillAndStroke('#ffffff', '#e2e8f0');
        doc.roundedRect(left + 8, fy + 8, 56, 15, 7).fill(sm.bg);
        doc.font('Helvetica-Bold').fontSize(7).fillColor(sm.text).text(sm.label.toUpperCase(), left + 8, fy + 12, { width: 56, align: 'center' });
        doc.font('Helvetica-Bold').fontSize(9).fillColor('#0f172a').text(f.title, left + 74, fy + 8, { width: width - 86, continued: false });
        doc.font('Helvetica').fontSize(8.5).fillColor('#475569').text(f.detail, left + 74, doc.y + 1, { width: width - 86 });
        doc.y = fy + rowH + 6;
      }
      doc.moveDown(0.6);
    }

    // Recommended Next Steps
    if (report.recommendedActions.length > 0) {
      ensureSpace(60);
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text('Recommended Next Steps', left, doc.y);
      doc.moveDown(0.35);
      for (const act of report.recommendedActions.slice(0, 6)) {
        ensureSpace(24);
        doc.font('Helvetica').fontSize(9).fillColor('#1e293b').text(`•  ${act}`, left + 6, doc.y, { width: width - 12 });
        doc.moveDown(0.2);
      }
      doc.moveDown(0.5);
    }

    // Measurements Table
    if (report.appendixObservations.length > 0) {
      ensureSpace(70);
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text('Measurements', left, doc.y);
      doc.moveDown(0.35);
      const cols = [
        { label: 'Target', w: width * 0.34, get: (o) => o.targetUrl },
        { label: 'Region', w: width * 0.14, get: (o) => o.observedRegion },
        { label: 'Source', w: width * 0.16, get: (o) => formatSourceLabel(o.executionSource) },
        { label: 'Status', w: width * 0.12, get: (o) => formatStatusLabel(o.status) },
        { label: 'HTTP', w: width * 0.1, get: (o) => (o.httpStatus != null ? String(o.httpStatus) : '—') },
        { label: 'Latency', w: width * 0.14, get: (o) => (o.totalTimeMs != null ? `${o.totalTimeMs} ms` : '—') },
      ];
      const thY = doc.y;
      doc.rect(left, thY, width, 22).fill('#f1f5f9');
      let cx = left;
      for (const c of cols) {
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#475569').text(c.label.toUpperCase(), cx + 6, thY + 7, { width: c.w - 10 });
        cx += c.w;
      }
      doc.y = thY + 22;

      for (const o of report.appendixObservations.slice(0, 20)) {
        ensureSpace(26);
        const ry = doc.y;
        doc.moveTo(left, ry + 22).lineTo(left + width, ry + 22).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
        let rx = left;
        for (const c of cols) {
          doc.font('Helvetica').fontSize(8).fillColor('#0f172a').text(String(c.get(o) || '—'), rx + 6, ry + 7, {
            width: c.w - 10,
            lineBreak: false,
            ellipsis: true,
          });
          rx += c.w;
        }
        doc.y = ry + 22;
      }
      doc.moveDown(0.8);
    }

    // Methodology & Limitations
    ensureSpace(70);
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor('#e2e8f0').lineWidth(0.75).stroke();
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#334155').text('Methodology & Limitations', left, doc.y);
    doc.moveDown(0.2);
    for (const sm of report.sourceMethodology) {
      doc.font('Helvetica').fontSize(8).fillColor('#64748b').text(`${sm.title}: ${sm.disclosure}`, left, doc.y, { width });
      doc.moveDown(0.15);
    }
    doc.font('Helvetica').fontSize(8).fillColor('#64748b').text(
      `Confidence: ${report.confidenceAndLimitations.confidenceLevel.toUpperCase()} — ${report.confidenceAndLimitations.reason}`,
      left,
      doc.y,
      { width }
    );
    for (const lim of report.confidenceAndLimitations.limitations.slice(0, 3)) {
      doc.font('Helvetica').fontSize(7.8).fillColor('#64748b').text(`• ${lim}`, left + 4, doc.y + 1, { width: width - 8 });
    }

    // Footer across pages
    const pageCount = doc.bufferedPageRange().count;
    for (let i = 0; i < pageCount; i += 1) {
      doc.switchToPage(i);
      doc.font('Helvetica').fontSize(7.5).fillColor('#94a3b8').text(
        `NetShare Distributed Web Intelligence   ·   Page ${i + 1} of ${pageCount}`,
        left,
        doc.page.height - 30,
        { width, align: 'center' }
      );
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
    if (!sp) {
      if (obs.serviceType === 'performance_testing' && obs.status !== 'failed') {
        const lat = obs.timings?.totalTimeMs;
        const speedLabel = lat == null ? 'not measured' : lat < 500 ? 'fast response' : lat <= 1500 ? 'moderate response' : 'slow response';
        const parts = [
          obs.httpStatus != null ? `HTTP ${obs.httpStatus}` : null,
          lat != null ? `${Math.round(lat).toLocaleString()} ms (${speedLabel})` : null,
          obs.timings?.ttfbMs != null ? `TTFB ${Math.round(obs.timings.ttfbMs)} ms` : null,
          obs.responseSizeBytes > 0 ? formatBytesShort(obs.responseSizeBytes) : null,
        ].filter(Boolean);
        verifiedFindings.push({
          category: 'performance',
          severity: obs.httpStatus >= 400 || lat > 2500 ? 'warning' : 'positive',
          title: `Response from ${obs.observedRegion} (${formatSourceLabel(obs.executionSource)})`,
          detail: parts.join(' · ') || 'Performance measurement completed.',
          evidenceRef: obs.observationId,
        });
        if (lat != null && lat > 1500) {
          recommendedActions.push(`Check server response time and caching headers for ${obs.targetUrl} (observed ${Math.round(lat)} ms).`);
        }
      }
      continue;
    }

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
      const daysText = s.daysRemaining != null
        ? (s.daysRemaining < 0 ? `expired ${Math.abs(s.daysRemaining).toLocaleString()} day(s) ago` : `${s.daysRemaining} day(s) remaining`)
        : 'expiry unmeasured';
      const severity = s.trusted && s.hostnameMatch !== false && (s.daysRemaining == null || s.daysRemaining > 14) ? 'positive' : 'warning';
      const trustPhrase = s.trusted ? 'Trusted certificate' : 'Untrusted or expired certificate';
      const issuerClean = s.issuer && s.issuer !== 'Unknown' ? `Issuer: ${s.issuer}` : null;
      const protoClean = s.tlsProtocol && s.tlsProtocol !== 'Unknown' ? s.tlsProtocol : null;
      verifiedFindings.push({
        category: 'ssl_certificate',
        severity,
        title: `TLS inspection for ${s.host || obs.targetUrl}`,
        detail: [trustPhrase, issuerClean, protoClean, daysText].filter(Boolean).join(' · '),
        evidenceRef: obs.observationId,
      });
      if (!s.trusted || s.hostnameMatch === false) {
        recommendedActions.push(`Verify TLS certificate chain and SAN hostname configuration on ${s.host || obs.targetUrl}.`);
      } else if (s.daysRemaining != null && s.daysRemaining <= 14) {
        recommendedActions.push(`Renew TLS certificate for ${s.host || obs.targetUrl} (${s.daysRemaining} days remaining).`);
      }
    } else if (sp.kind === 'performance' || obs.serviceType === 'performance_testing') {
      const lat = obs.timings?.totalTimeMs;
      const speedLabel = lat == null ? 'not measured' : lat < 500 ? 'fast response' : lat <= 1500 ? 'moderate response' : 'slow response';
      const parts = [
        obs.httpStatus != null ? `HTTP ${obs.httpStatus}` : null,
        lat != null ? `${Math.round(lat).toLocaleString()} ms (${speedLabel})` : null,
        obs.timings?.ttfbMs != null ? `TTFB ${Math.round(obs.timings.ttfbMs)} ms` : null,
        obs.responseSizeBytes > 0 ? formatBytesShort(obs.responseSizeBytes) : null,
      ].filter(Boolean);
      verifiedFindings.push({
        category: 'performance',
        severity: obs.httpStatus >= 400 || lat > 2500 ? 'warning' : 'positive',
        title: `Response from ${obs.observedRegion} (${formatSourceLabel(obs.executionSource)})`,
        detail: parts.join(' · ') || 'Performance measurement completed.',
        evidenceRef: obs.observationId,
      });
      if (lat != null && lat > 1500) {
        recommendedActions.push(`Check server response time and caching headers for ${obs.targetUrl} (observed ${Math.round(lat)} ms).`);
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
      `Fastest endpoint: ${fastest.region} (${formatSourceLabel(fastest.executionSource)}, avg ${fastest.avgLatencyMs} ms); slowest: ${slowest.region} (${formatSourceLabel(slowest.executionSource)}, avg ${slowest.avgLatencyMs} ms).`
    );
  } else if (regionalComparison.length === 1) {
    const only = regionalComparison[0];
    highlights.push(`Measured average latency: ${only.avgLatencyMs.toLocaleString()} ms via ${formatSourceLabel(only.executionSource)} (${only.region}).`);
  }
  if (crossSourceDeltaMs != null) {
    highlights.push(
      `Cross-source difference: Android Nodes averaged ${groupObs.bySource.node.avgLatencyMs} ms vs NetShare Cloud ${groupObs.bySource.cloud.avgLatencyMs} ms (${crossSourceDeltaMs} ms delta).`
    );
  }
  if (completedObservations > 0) {
    highlights.push(`${completedObservations} of ${observations.length} ${observations.length === 1 ? 'check' : 'checks'} completed across ${pluralize(regionsCovered.length || 1, 'region')}.`);
  }
  if (failedObservations > 0) {
    highlights.push(`${pluralize(failedObservations, 'check')} failed; eligible unused credit reservations were refunded.`);
  }

  const friendlySources = sourcesUsed.map(formatSourceLabel).join(' & ');
  const headline =
    observations.length === 0
      ? `No measurements have completed yet for ${serviceLabel}.`
      : failedObservations === 0 && completedObservations > 0
        ? `${serviceLabel} completed successfully across ${pluralize(observations.length, 'measurement')} via ${friendlySources || 'NetShare'}.`
        : completedObservations > 0
          ? `${serviceLabel} produced ${completedObservations} successful and ${failedObservations} failed ${failedObservations === 1 ? 'measurement' : 'measurements'}.`
          : `${serviceLabel} could not complete a valid measurement (${pluralize(failedObservations, 'failure')}).`;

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
    const tone = statusColors(es.overallStatus);
    const kpis = buildSummaryKpis(report);
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(es.serviceLabel)} — NetShare Report</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px 20px; background: #f8fafc; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; line-height: 1.55; }
  .sheet { max-width: 860px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; box-shadow: 0 8px 30px rgba(15, 23, 42, 0.06); }
  .top-accent { height: 4px; background: ${tone.accent}; }
  .inner { padding: 32px 36px; }
  .brand-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 20px; flex-wrap: wrap; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 15px; color: #0f172a; }
  .brand-tag { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: #64748b; padding: 2px 8px; border-radius: 999px; background: #f1f5f9; }
  .status-pill { font-size: 11.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; padding: 5px 12px; border-radius: 999px; background: ${tone.bg}; color: ${tone.text}; border: 1px solid ${tone.border}; }
  .print-btn { font-size: 12px; font-weight: 600; padding: 5px 12px; border-radius: 8px; border: 1px solid #cbd5e1; background: #ffffff; color: #0f172a; cursor: pointer; }
  .print-btn:hover { background: #f1f5f9; }
  h1 { margin: 0 0 6px; font-size: 26px; letter-spacing: -0.025em; line-height: 1.2; color: #0f172a; }
  .target-url { color: #0891b2; font-size: 14px; text-decoration: none; word-break: break-all; }
  .meta { color: #64748b; font-size: 12.5px; margin-top: 6px; }
  .summary-box { margin: 24px 0 20px; padding: 16px 20px; border-radius: 10px; background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid ${tone.accent}; }
  .summary-label { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: ${tone.text}; margin-bottom: 4px; }
  .summary-headline { font-size: 15px; font-weight: 600; color: #0f172a; margin: 0; }
  .summary-sub { margin: 8px 0 0; font-size: 13px; color: #475569; }
  .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 28px; }
  .kpi { border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; background: #ffffff; }
  .kpi-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: #64748b; }
  .kpi-value { font-size: 18px; font-weight: 700; color: #0f172a; margin-top: 4px; letter-spacing: -0.02em; }
  h2 { margin: 28px 0 12px; font-size: 15px; font-weight: 700; color: #0f172a; letter-spacing: -0.01em; }
  .findings { display: grid; gap: 10px; }
  .finding { display: grid; grid-template-columns: 74px 1fr; gap: 12px; align-items: start; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; background: #ffffff; }
  .sev { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; text-align: center; padding: 3px 8px; border-radius: 999px; }
  .finding-title { font-size: 13.5px; font-weight: 650; color: #0f172a; margin: 0 0 2px; }
  .finding-detail { font-size: 12.8px; color: #475569; margin: 0; }
  .actions { margin: 0; padding-left: 18px; display: grid; gap: 6px; font-size: 13.5px; color: #1e293b; }
  .table-wrap { overflow-x: auto; border: 1px solid #e2e8f0; border-radius: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { background: #f8fafc; color: #475569; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; padding: 10px 12px; text-align: left; border-bottom: 1px solid #e2e8f0; }
  td { padding: 10px 12px; border-bottom: 1px solid #f1f5f9; color: #1e293b; vertical-align: top; }
  tr:last-child td { border-bottom: none; }
  .mono { font-variant-numeric: tabular-nums; font-weight: 600; }
  .footer-box { margin-top: 28px; padding-top: 18px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; }
  .footer-box ul { margin: 6px 0 0; padding-left: 18px; display: grid; gap: 3px; }
  .watermark { text-align: center; margin-top: 16px; font-size: 11.5px; color: #94a3b8; }
  @media (max-width: 680px) {
    .inner { padding: 22px 18px; }
    .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .finding { grid-template-columns: 1fr; }
  }
  @media print {
    body { padding: 0; background: #ffffff; }
    .sheet { border: none; border-radius: 0; box-shadow: none; max-width: 100%; }
    .print-btn { display: none; }
  }
</style>
</head>
<body>
  <div class="sheet">
    <div class="top-accent"></div>
    <div class="inner">
      <div class="brand-row">
        <div class="brand">NetShare <span class="brand-tag">Service Report</span></div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="status-pill">${escapeHtml(formatStatusLabel(es.overallStatus))}</span>
          <button type="button" class="print-btn" onclick="window.print()">Print / Save PDF</button>
        </div>
      </div>

      <h1>${escapeHtml(es.serviceLabel)}</h1>
      ${es.targetUrls?.length ? `<div>${es.targetUrls.map((u) => `<a class="target-url" href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">${escapeHtml(u)}</a>`).join(' · ')}</div>` : ''}
      <div class="meta">Generated ${escapeHtml(formatReportDate(report.generatedAt))} · Source: ${escapeHtml((es.sourcesUsed || []).map(formatSourceLabel).join(', ') || 'Not recorded')} · ${escapeHtml(pluralize(es.regionsCovered.length || 1, 'region'))}</div>

      <div class="summary-box">
        <div class="summary-label">Executive Summary</div>
        <p class="summary-headline">${escapeHtml(es.headline)}</p>
        ${es.highlights.length ? `<p class="summary-sub">${escapeHtml(es.highlights.join(' · '))}</p>` : ''}
      </div>

      <div class="kpis">
        ${kpis.map((k) => `<div class="kpi"><div class="kpi-label">${escapeHtml(k.label)}</div><div class="kpi-value">${escapeHtml(String(k.value))}</div></div>`).join('')}
      </div>

      ${report.verifiedFindings.length ? `
      <h2>Key Findings</h2>
      <div class="findings">
        ${report.verifiedFindings.map((f) => {
          const sm = severityMeta(f.severity);
          return `<div class="finding">
            <span class="sev" style="background:${sm.bg};color:${sm.text};border:1px solid ${sm.border};">${escapeHtml(sm.label)}</span>
            <div>
              <p class="finding-title">${escapeHtml(f.title)}</p>
              <p class="finding-detail">${escapeHtml(f.detail)}</p>
            </div>
          </div>`;
        }).join('')}
      </div>` : ''}

      ${report.recommendedActions.length ? `
      <h2>Recommended Next Steps</h2>
      <ul class="actions">
        ${report.recommendedActions.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}
      </ul>` : ''}

      <h2>Measurements</h2>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Target</th><th>Region</th><th>Source</th><th>Status</th><th>HTTP</th><th>Response Time</th><th>Size</th></tr></thead>
          <tbody>
            ${report.appendixObservations.map((o) => `<tr>
              <td style="word-break:break-all;">${escapeHtml(o.targetUrl)}</td>
              <td>${escapeHtml(o.observedRegion)}</td>
              <td>${escapeHtml(formatSourceLabel(o.executionSource))}</td>
              <td>${escapeHtml(formatStatusLabel(o.status))}</td>
              <td class="mono">${o.httpStatus ?? '—'}</td>
              <td class="mono">${o.totalTimeMs != null ? `${o.totalTimeMs.toLocaleString()} ms` : '—'}</td>
              <td>${escapeHtml(formatBytesShort(o.responseSizeBytes))}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>

      <div class="footer-box">
        <div><strong>Confidence: ${escapeHtml(report.confidenceAndLimitations.confidenceLevel.toUpperCase())}</strong> — ${escapeHtml(report.confidenceAndLimitations.reason)}</div>
        <ul>
          ${report.sourceMethodology.map((sm) => `<li><strong>${escapeHtml(sm.title)}:</strong> ${escapeHtml(sm.disclosure)}</li>`).join('')}
          ${report.confidenceAndLimitations.limitations.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}
        </ul>
      </div>
    </div>
  </div>
  <div class="watermark">NetShare Distributed Web Intelligence · ${escapeHtml(formatReportDate(report.generatedAt))}</div>
</body>
</html>`;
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
