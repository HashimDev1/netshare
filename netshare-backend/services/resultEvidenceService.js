// Presentation calculations only. Never infer a measurement from a model default.
import { buildAccessibilityReportFromTaskResult } from './accessibilityAnalysisService.js';
import { normalizeTaskObservations } from './unifiedObservationService.js';

export const measured = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
export const taskResultService = task => task.regionalUptimeMonitorId ? 'REGIONAL_UPTIME_MONITOR'
  : task.contentChangeMonitorId ? 'CONTENT_CHANGE_MONITOR'
  : task.ecommerceMonitorId ? 'ECOMMERCE_MONITOR'
  : task.sslCertificateMonitorId ? 'SSL_CERTIFICATE_MONITOR'
  : task.serviceType;
const average = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const samples = (rows, key) => rows.map(row => measured(row[key])).filter(value => value !== null);
// Nearest-rank percentile over actual samples; null when no measurements exist.
export const percentile = (values, fraction) => {
  const sorted = values.filter(value => measured(value) !== null).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] : null;
};
const physicalTasks = new Set(['6acbf45e2312fc6b5e37a1cf', '6acbf47a2312fc6b5e37a2a5']);
export const evidenceOrigin = (task, result = null) =>
  (physicalTasks.has(String(task?._id)) || result?.provenance === 'physical_device')
    ? { kind: 'recorded_physical', label: 'Recorded physical execution · Phase 10B', live: false }
    : { kind: 'persisted', label: 'Persisted execution record', live: false };

const buildAccessibilitySummary = (executions = [], task = null, result = null) => {
  const report = result || executions.some((e) => e?.serviceEvidence)
    ? buildAccessibilityReportFromTaskResult(task || {}, result || { resultData: { executions } })
    : null;
  if (!report && !executions.some((e) => e?.serviceEvidence)) return null;
  const rows = executions.map((r) => r.serviceEvidence).filter(Boolean);
  const last = rows[rows.length - 1] || {};
  const checkByRule = new Map((report?.checks || []).map((c) => [c.ruleId, c]));
  const triState = (ruleId, fallback) => {
    const c = checkByRule.get(ruleId);
    if (c?.outcome === 'passed') return true;
    if (c?.outcome === 'failed') return false;
    return typeof fallback === 'boolean' ? fallback : null;
  };
  const issues = (report?.findings || []).map((f) => f.title || f.explanation).filter(Boolean);
  const counts = report?.overview?.counts || {};
  return {
    httpReachable: last.httpReachable === true || (typeof report?.evidence?.httpStatus === 'number' && report.evidence.httpStatus > 0),
    httpSuccess: last.httpSuccess === true || (typeof report?.evidence?.httpStatus === 'number' && report.evidence.httpStatus >= 200 && report.evidence.httpStatus < 400),
    hasHtmlLang: triState('html-has-lang', last.hasHtmlLang),
    hasDocumentTitle: triState('document-title', last.hasDocumentTitle),
    hasMainLandmark: triState('landmark-one-main', last.hasMainLandmark),
    hasViewportMeta: triState('meta-viewport', last.hasViewportMeta),
    hasH1Heading: triState('page-has-heading-one', last.hasH1Heading),
    hasSkipLink: triState('skip-link', last.hasSkipLink) === true,
    imageCount: counts.inspectedImages ?? (Number.isInteger(last.imageCount) ? last.imageCount : null),
    imagesMissingAlt: counts.missingAltImages ?? (Number.isInteger(last.imagesMissingAlt) ? last.imagesMissingAlt : null),
    imagesEmptyAltCount: counts.emptyAltImages ?? (Number.isInteger(last.imagesEmptyAltCount) ? last.imagesEmptyAltCount : 0),
    navCount: Number.isInteger(last.navCount) ? last.navCount : 0,
    headerCount: Number.isInteger(last.headerCount) ? last.headerCount : 0,
    footerCount: Number.isInteger(last.footerCount) ? last.footerCount : 0,
    unlabeledFormFields: counts.unlabeledControls ?? (Number.isInteger(last.unlabeledFormFields) ? last.unlabeledFormFields : 0),
    positiveTabIndexCount: Number.isInteger(last.positiveTabIndexCount) ? last.positiveTabIndexCount : 0,
    emptyLinkCount: counts.emptyLinks ?? null,
    emptyButtonCount: counts.emptyButtons ?? null,
    issues,
    limitations: [
      report?.coverage?.renderedBrowser?.detail || 'Static HTML response scan — does not execute client-side JavaScript or compute visual CSS color contrast.',
      report?.coverage?.manualAndInteractive?.detail || 'Interactive keyboard navigation and screen-reader testing are not performed.',
    ].filter(Boolean),
    report,
  };
};

const buildLocalizationSummary = (executions = []) => {
  const rows = executions.map(r => r.serviceEvidence).filter(Boolean);
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  const contentLanguages = [...new Set(rows.map(r => r.contentLanguage).filter(Boolean))];
  const htmlLanguages = [...new Set(rows.map(r => r.htmlLanguage).filter(Boolean))];
  const metaLanguages = [...new Set(rows.map(r => r.metaLanguage).filter(Boolean))];
  const hreflangLocales = [...new Set(rows.flatMap(r => Array.isArray(r.hreflangLocales) ? r.hreflangLocales : []).filter(Boolean))];
  const warnings = [];
  if (contentLanguages.length && htmlLanguages.length && contentLanguages[0].toLowerCase() !== htmlLanguages[0].toLowerCase()) {
    warnings.push(`Content-Language header (${contentLanguages[0]}) differs from <html lang="${htmlLanguages[0]}">.`);
  }
  if (!contentLanguages.length && !htmlLanguages.length && !metaLanguages.length) {
    warnings.push('No HTTP Content-Language, <html lang>, or <meta> language declaration was detected.');
  }
  return {
    contentLanguages,
    htmlLanguages,
    metaLanguages,
    textDirection: last.textDirection || null,
    hreflangCount: Number.isInteger(last.hreflangCount) ? last.hreflangCount : 0,
    hreflangLocales,
    warnings,
    limitations: ['Static HTTP header and HTML inspection — does not execute client-side i18n bundles or evaluate translation accuracy.'],
  };
};

export function summarizeResult(task, result, { includeObservedNodeIp = false } = {}) {
  const detail = result?.resultData || {};
  const records = Array.isArray(detail.executions) ? detail.executions : [];
  const executions = records.map(record => ({
    execution: record.execution, success: typeof record.success === 'boolean' ? record.success : null,
    statusCode: measured(record.statusCode), latencyMs: measured(record.latencyMs),
    ttfbMs: measured(record.ttfbMs),
    dnsLookupMs: measured(record.dnsLookupMs ?? record.serviceEvidence?.dnsLookupMs),
    tcpConnectMs: measured(record.tcpConnectMs ?? record.serviceEvidence?.tcpConnectMs),
    tlsHandshakeMs: measured(record.tlsHandshakeMs ?? record.serviceEvidence?.tlsHandshakeMs),
    contentDownloadMs: measured(record.contentDownloadMs ?? record.serviceEvidence?.contentDownloadMs),
    redirectCount: Number.isInteger(record.redirectCount ?? record.serviceEvidence?.redirectCount)
      ? (record.redirectCount ?? record.serviceEvidence?.redirectCount)
      : null,
    failureCategory: record.failureCategory || null,
    responseSizeBytes: measured(record.responseSizeBytes),
    startedAt: record.startedAt || null, completedAt: record.completedAt || null,
    finalUrl: record.finalUrl || null, contentType: record.contentType || null,
    serviceEvidence: record.serviceEvidence || null, tunForwarding: record.tunForwarding || null,
    error: record.error || null,
  }));
  const typed = result?.publicFetch?.contractVersion ? result.publicFetch
    : result?.browserPageInspect?.contractVersion ? result.browserPageInspect
    : result?.sslCheck?.contractVersion ? result.sslCheck
    : result?.intelligenceFetch?.contractVersion ? result.intelligenceFetch : null;
  const latencies = samples(executions, 'latencyMs');
  if (!latencies.length && typed && (result.success === true || typed.totalTimeMs > 0)) {
    const time = measured(typed.totalTimeMs);
    if (time !== null) latencies.push(time);
  }
  const dnsSamples = samples(executions, 'dnsLookupMs');
  if (!dnsSamples.length && measured(detail.dnsLookupMs) !== null) dnsSamples.push(detail.dnsLookupMs);
  const tcpSamples = samples(executions, 'tcpConnectMs');
  if (!tcpSamples.length && measured(detail.tcpConnectMs) !== null) tcpSamples.push(detail.tcpConnectMs);
  const tlsSamples = samples(executions, 'tlsHandshakeMs');
  if (!tlsSamples.length && measured(detail.tlsHandshakeMs) !== null) tlsSamples.push(detail.tlsHandshakeMs);
  const contentDownloadSamples = samples(executions, 'contentDownloadMs');
  if (!contentDownloadSamples.length && measured(detail.contentDownloadMs) !== null) contentDownloadSamples.push(detail.contentDownloadMs);
  const redirectSamples = executions
    .map(row => row?.redirectCount ?? row?.serviceEvidence?.redirectCount)
    .filter(v => Number.isInteger(v) && v >= 0);
  const ttfb = samples(executions, 'ttfbMs');
  const ttfbValue = typed ? (result.success === true || (typed.ttfbMs ?? typed.tlsHandshakeMs) > 0 ? (typed.ttfbMs ?? typed.tlsHandshakeMs) : null) : detail.ttfbMs;
  if (!ttfb.length && measured(ttfbValue) !== null) ttfb.push(ttfbValue);
  const bytes = samples(executions, 'responseSizeBytes');
  const byteValue = typed ? result.success === true ? typed.responseSizeBytes ?? typed.transferredBytes : null : detail.responseSizeBytes;
  if (!bytes.length && measured(byteValue) !== null) {
    bytes.push(byteValue);
  }
  const tunRecords = result?.resultData?.tunForwarding
    ? [result.resultData.tunForwarding, ...executions.map(row => row.tunForwarding).filter(Boolean)]
    : executions.map(row => row.tunForwarding).filter(Boolean);
  const counters = {};
  for (const key of ['bytesInDelta', 'bytesOutDelta', 'packetsInDelta', 'packetsOutDelta']) {
    const values = samples(tunRecords, key);
    counters[key] = values.length ? values.reduce((a, b) => a + b, 0) : null;
  }
  const languages = [...new Set(executions.flatMap(row => [row.serviceEvidence?.contentLanguage, row.serviceEvidence?.htmlLanguage]).filter(Boolean))];
  const serviceName = taskResultService(task);
  const avgLatencyMs = average(latencies);
  const sortedLatencies = [...latencies].sort((a, b) => a - b);
  const medianLatencyMs = sortedLatencies.length >= 2
    ? (sortedLatencies.length % 2 === 1
      ? sortedLatencies[Math.floor(sortedLatencies.length / 2)]
      : Math.round(((sortedLatencies[sortedLatencies.length / 2 - 1] + sortedLatencies[sortedLatencies.length / 2]) / 2) * 10) / 10)
    : null;
  const stdDevLatencyMs = sortedLatencies.length >= 2 && avgLatencyMs !== null
    ? Math.round(Math.sqrt(sortedLatencies.reduce((acc, v) => acc + ((v - avgLatencyMs) ** 2), 0) / sortedLatencies.length) * 10) / 10
    : null;
  const consistencyScorePercent = stdDevLatencyMs !== null && avgLatencyMs > 0
    ? Math.max(0, Math.min(100, Math.round((1 - stdDevLatencyMs / avgLatencyMs) * 100)))
    : null;
  const failureBreakdown = {};
  for (const row of executions) {
    if (row?.success === false) {
      const errMsg = String(row.error || '').toLowerCase();
      const cat = row.failureCategory
        || (row.statusCode >= 400 ? 'http_error'
          : errMsg.includes('timed out') || errMsg.includes('timeout') ? 'timeout'
            : errMsg.includes('dns') || errMsg.includes('host lookup') ? 'dns_failure'
              : errMsg.includes('tls') || errMsg.includes('handshake') || errMsg.includes('certificate') ? 'tls_failure'
                : 'network_error');
      failureBreakdown[cat] = (failureBreakdown[cat] || 0) + 1;
    }
  }
  const totalBytes = bytes.length ? bytes.reduce((a, b) => a + b, 0) : null;
  const totalLatMs = latencies.reduce((a, b) => a + b, 0);
  const throughputBytesPerSec = totalBytes !== null && totalLatMs > 0
    ? Math.round((totalBytes * 1000) / totalLatMs)
    : null;
  const successfulExecutions = executions.filter(row => row.success === true).length;
  const failedExecutions = executions.filter(row => row.success === false).length;
  const successRatePercent = executions.length
    ? Math.round((successfulExecutions / executions.length) * 100)
    : (result?.success === true ? 100 : result ? 0 : null);
  const hasSocketBreakdown = dnsSamples.length > 0 || tcpSamples.length > 0 || tlsSamples.length > 0;
  const metrics = {
    recordedExecutions: executions.length,
    successfulExecutions,
    failedExecutions,
    successRatePercent,
    averageLatencyMs: avgLatencyMs,
    medianLatencyMs,
    minLatencyMs: latencies.length ? Math.min(...latencies) : null,
    maxLatencyMs: latencies.length ? Math.max(...latencies) : null,
    stdDevLatencyMs,
    consistencyScorePercent,
    p50LatencyMs: latencies.length >= 2 ? percentile(latencies, 0.5) : null,
    p95LatencyMs: latencies.length >= 5 ? percentile(latencies, 0.95) : null,
    p99LatencyMs: latencies.length >= 5 ? percentile(latencies, 0.99) : null,
    percentilesMeaningful: latencies.length >= 5,
    averageTtfbMs: average(ttfb),
    averageDnsLookupMs: average(dnsSamples),
    averageTcpConnectMs: average(tcpSamples),
    averageTlsHandshakeMs: average(tlsSamples),
    averageContentDownloadMs: average(contentDownloadSamples),
    redirectCount: redirectSamples.length ? Math.max(...redirectSamples) : null,
    failureBreakdown,
    latencySamples: latencies.length,
    ttfbSamples: ttfb.length,
    dnsSamples: dnsSamples.length,
    tcpSamples: tcpSamples.length,
    tlsSamples: tlsSamples.length,
    downloadSamples: contentDownloadSamples.length,
    transferredBytes: totalBytes,
    byteSamples: bytes.length,
    throughputBytesPerSec,
  };
  const accessibilitySummary = (serviceName === 'accessibility_testing' || result?.accessibilityAudit)
    ? buildAccessibilitySummary(executions, task, result)
    : null;
  const accessibilityReport = accessibilitySummary?.report || null;
  const localizationSummary = serviceName === 'localization_testing' ? buildLocalizationSummary(executions) : null;
  const errorText = detail.error || (['failed', 'cancelled'].includes(task.status) ? task.resultSummary?.message : null) || null;
  const executionSource = result?.executionSource || task?.executionSource || 'node';
  const sourceRuntimeLabel = executionSource === 'cloud'
    ? 'NetShare Cloud'
    : (executionSource === 'external' ? 'external probe' : 'Android');
  const warnings = [
    ...(accessibilitySummary?.issues || []),
    ...(localizationSummary?.warnings || []),
    ...(accessibilitySummary?.limitations || []),
    ...(localizationSummary?.limitations || []),
    ...(serviceName === 'performance_testing' && latencies.length > 0
      ? [hasSocketBreakdown
        ? `Measures ${sourceRuntimeLabel} HTTP/socket timings (DNS, TCP, TLS, TTFB, download) — does not represent full browser page load or Web Vitals.`
        : `Measures ${sourceRuntimeLabel} HTTP request timings — DNS/TCP/TLS socket isolation not recorded on this run, and does not represent browser Web Vitals.`]
      : []),
  ];
  const status = !result
    ? (['failed', 'cancelled'].includes(task.status) ? task.status : 'pending')
    : (result.success === true ? 'completed' : 'failed');
  const httpStatus = executions.length ? executions.at(-1).statusCode : typed?.httpStatus ?? detail.httpStatus ?? (result?.sslCheck ? (result.sslCheck.trusted ? 200 : 0) : null);

  const observations = normalizeTaskObservations(task, result);
  const providerIdentity = result?.providerIdentity || task?.externalProvider || (executionSource === 'cloud' ? 'netshare-cloud' : 'android-node');

  return {
    origin: result ? evidenceOrigin(task, result) : { kind: 'none', label: 'No recorded execution evidence', live: false },
    recordedAt: result?.completedAt || null,
    quality: executions.length || typed ? 'structured' : result ? 'legacy_limited' : 'no_result',
    hasResult: Boolean(result),
    success: typeof result?.success === 'boolean' ? result.success : null,
    executionSource,
    providerIdentity,
    observations,
    error: errorText,
    executions,
    languages,
    metrics,
    tun: { ...counters, samples: tunRecords.length },
    targetRegion: task.targetRegion || null,
    observedExitCountry: result?.observedExitCountry || detail.nodeRegion || null,
    observedExitCountryCode: result?.observedExitCountryCode || null,
    observedNetworkType: result?.observedNetworkType || 'unknown',
    observedConnectionClass: result?.observedConnectionClass || detail.observedConnectionClass || 'unknown',
    observedExternalVpn: Boolean(result?.observedExternalVpn),
    observedNodeIp: includeObservedNodeIp ? (result?.observedNodeIp || null) : null,
    httpStatus,
    sslCheck: result?.sslCheck || (result?.resultData?.schemaVersion === 1 && result?.resultData?.serviceType === 'SSL_CERTIFICATE_CHECK' ? result.resultData : null),
    responseHeaders: executions.flatMap(row => row.serviceEvidence?.responseHeaders ? [row.serviceEvidence.responseHeaders] : []),
    accessibilitySummary,
    accessibilityReport,
    localizationSummary,
    standardContract: {
      status,
      taskId: task?._id ? String(task._id) : null,
      projectId: task?.intelligenceProjectId ? String(task.intelligenceProjectId) : null,
      executionSource,
      providerIdentity,
      observationsCount: observations.length,
      sourceUrl: typed?.finalUrl || executions.at(-1)?.finalUrl || task?.targetUrl || null,
      collectedAt: result?.completedAt || typed?.executedAt || null,
      region: result?.observedExitCountry && result.observedExitCountry !== 'Unknown'
        ? result.observedExitCountry
        : (task?.targetRegion || null),
      serviceName,
      findings: accessibilitySummary?.issues?.length
        ? accessibilitySummary.issues
        : (localizationSummary?.warnings?.length ? localizationSummary.warnings : []),
      evidence: result?._id ? [{ type: 'TaskResult', id: String(result._id), taskId: String(task._id) }] : [],
      metrics,
      warnings,
      failureReason: errorText,
      durationMs: measured(detail.totalDurationMs) ?? measured(typed?.totalTimeMs) ?? (avgLatencyMs !== null ? Math.round(avgLatencyMs) : null),
    },
  };
}
