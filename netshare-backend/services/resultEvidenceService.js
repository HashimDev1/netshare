// Presentation calculations only. Never infer a measurement from a model default.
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
export const evidenceOrigin = task => physicalTasks.has(String(task._id))
  ? { kind: 'recorded_physical', label: 'Recorded physical execution · Phase 10B', live: false }
  : { kind: 'persisted', label: 'Persisted execution record', live: false };

export function summarizeResult(task, result, { includeObservedNodeIp = false } = {}) {
  const detail = result?.resultData || {};
  const records = Array.isArray(detail.executions) ? detail.executions : [];
  const executions = records.map(record => ({
    execution: record.execution, success: typeof record.success === 'boolean' ? record.success : null,
    statusCode: measured(record.statusCode), latencyMs: measured(record.latencyMs),
    ttfbMs: measured(record.ttfbMs), responseSizeBytes: measured(record.responseSizeBytes),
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
  return {
    origin: result ? evidenceOrigin(task) : { kind: 'none', label: 'No recorded execution evidence', live: false }, recordedAt: result?.completedAt || null,
    quality: executions.length || typed ? 'structured' : result ? 'legacy_limited' : 'no_result',
    hasResult: Boolean(result), success: typeof result?.success === 'boolean' ? result.success : null,
    error: detail.error || (['failed', 'cancelled'].includes(task.status) ? task.resultSummary?.message : null) || null,
    executions, languages,
    metrics: {
      recordedExecutions: executions.length,
      successfulExecutions: executions.filter(row => row.success === true).length,
      failedExecutions: executions.filter(row => row.success === false).length,
      averageLatencyMs: average(latencies), minLatencyMs: latencies.length ? Math.min(...latencies) : null,
      maxLatencyMs: latencies.length ? Math.max(...latencies) : null,
      averageTtfbMs: average(ttfb), latencySamples: latencies.length, ttfbSamples: ttfb.length,
      transferredBytes: bytes.length ? bytes.reduce((a, b) => a + b, 0) : null,
      byteSamples: bytes.length,
    },
    tun: { ...counters, samples: tunRecords.length },
    targetRegion: task.targetRegion || null,
    observedExitCountry: result?.observedExitCountry || detail.nodeRegion || null,
    observedExitCountryCode: result?.observedExitCountryCode || null,
    observedNodeIp: includeObservedNodeIp ? (result?.observedNodeIp || null) : null,
    httpStatus: executions.length ? executions.at(-1).statusCode : typed?.httpStatus ?? detail.httpStatus ?? (result?.sslCheck ? (result.sslCheck.trusted ? 200 : 0) : null),
    sslCheck: result?.sslCheck || (result?.resultData?.schemaVersion === 1 && result?.resultData?.serviceType === 'SSL_CERTIFICATE_CHECK' ? result.resultData : null),
    responseHeaders: executions.flatMap(row => row.serviceEvidence?.responseHeaders ? [row.serviceEvidence.responseHeaders] : []),
  };
}
