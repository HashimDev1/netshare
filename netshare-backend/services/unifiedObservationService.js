/**
 * unifiedObservationService.js
 *
 * Normalizes telemetry, domain findings, timing breakdowns, and provenance across
 * Android residential/mobile nodes, NetShare Cloud executors, authorized External
 * measurement networks (Globalping, PageSpeed Insights, RIPE Atlas), and Hybrid groups.
 *
 * Design invariants:
 * - Never invent missing timings, scores, or exit locations.
 * - Always keep Cloud, Node, and External measurements strictly separated by source & provider.
 */

const finiteNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

const normalizeExecutionSource = (raw) => {
  const s = String(raw || 'node').trim().toLowerCase();
  return ['node', 'cloud', 'external', 'hybrid'].includes(s) ? s : 'node';
};

export const resolveProviderIdentity = (task = {}, result = null) => {
  if (result?.providerIdentity) return String(result.providerIdentity);
  const src = normalizeExecutionSource(result?.executionSource || task?.executionSource);
  if (src === 'cloud') return 'netshare-cloud';
  if (src === 'external') return String(task?.externalProvider || 'globalping');
  if (src === 'hybrid') return 'hybrid-group';
  return 'android-node';
};

export const resolveObservedRegion = (task = {}, result = null, fallbackCountry = null) => {
  const src = normalizeExecutionSource(result?.executionSource || task?.executionSource);
  if (fallbackCountry) return String(fallbackCountry);
  if (result?.observedExitCountry && !['Unknown', 'UNKNOWN'].includes(result.observedExitCountry)) {
    return String(result.observedExitCountry);
  }
  if (src === 'cloud') return 'Cloud';
  if (src === 'external') return String(result?.providerIdentity || task?.externalProvider || 'External');
  return task?.targetRegion ? String(task.targetRegion) : 'Unknown';
};

export const resolveServiceName = (task = {}) => {
  if (task?.regionalUptimeMonitorId) return 'REGIONAL_UPTIME_MONITOR';
  if (task?.contentChangeMonitorId) return 'CONTENT_CHANGE_MONITOR';
  if (task?.ecommerceMonitorId) return 'ECOMMERCE_MONITOR';
  if (task?.sslCertificateMonitorId) return 'SSL_CERTIFICATE_MONITOR';
  return String(task?.serviceType || 'unknown');
};

export const buildSourceProvenance = ({ executionSource, providerIdentity, connectionClass, region }) => {
  const src = normalizeExecutionSource(executionSource);
  if (src === 'node') {
    return {
      sourceLabel: 'Participating Android Node',
      trusted: connectionClass === 'direct',
      isRealResidentialNode: true,
      isExternalNetwork: false,
      isCloudExecutor: false,
      measurementConditions:
        connectionClass === 'direct'
          ? `Executed directly through a participating Android device in ${region || 'verified region'}.`
          : `Executed via participating Android device (${connectionClass || 'unknown'} exit in ${region || 'unknown'}).`,
    };
  }
  if (src === 'external') {
    const isLighthouse = providerIdentity === 'pagespeed' || connectionClass === 'external_lighthouse';
    return {
      sourceLabel: isLighthouse ? 'Google PageSpeed Insights (Lighthouse)' : `External Network (${providerIdentity})`,
      trusted: true,
      isRealResidentialNode: false,
      isExternalNetwork: true,
      isCloudExecutor: false,
      measurementConditions: isLighthouse
        ? 'Executed via Google Cloud PageSpeed Insights v5 Lighthouse runner; not an Android node or user device measurement.'
        : `Executed via authorized external measurement probes (${providerIdentity}); does not represent private residential Android traffic.`,
    };
  }
  return {
    sourceLabel: 'NetShare Cloud Executor',
    trusted: true,
    isRealResidentialNode: false,
    isExternalNetwork: false,
    isCloudExecutor: true,
    measurementConditions:
      'Direct server-side NetShare Cloud measurement; reflects datacenter connectivity rather than regional mobile/residential last-mile networks.',
  };
};

const extractServicePayload = (serviceName, task = {}, result = null) => {
  const rd = result?.resultData || {};
  if (serviceName === 'ECOMMERCE_MONITOR' || rd.ecommerceProduct) {
    return rd.ecommerceProduct
      ? { kind: 'ecommerce', product: rd.ecommerceProduct }
      : null;
  }
  if (serviceName === 'CONTENT_CHANGE_MONITOR' || rd.contentChangeSnapshot) {
    return rd.contentChangeSnapshot
      ? { kind: 'content_change', snapshot: rd.contentChangeSnapshot }
      : null;
  }
  if (['SSL_CERTIFICATE_CHECK', 'SSL_CERTIFICATE_MONITOR'].includes(serviceName)) {
    const ssl = result?.sslCheck || rd.sslCheck || null;
    const hasSslData = Boolean(
      ssl && (ssl.issuer || ssl.fingerprintSha256 || ssl.validTo || ssl.trustError || ssl.hostname)
    );
    return hasSslData ? { kind: 'ssl', sslCheck: ssl } : null;
  }
  if (serviceName === 'BROWSER_PAGE_INSPECT' || rd.categoryScores) {
    if (rd.categoryScores) {
      return {
        kind: 'browser_lighthouse',
        strategy: rd.strategy || null,
        categoryScores: rd.categoryScores,
        metrics: rd.metrics || null,
      };
    }
    const bi = result?.browserPageInspect;
    const hasBrowserData = Boolean(bi && (bi.finalUrl || bi.pageTitle || bi.httpStatus != null || bi.viewport || bi.screenshotArtifact?.artifactId));
    return hasBrowserData
      ? {
          kind: 'browser_inspect',
          viewport: bi.viewport || null,
          pageLoadTimeMs: finiteNum(bi.pageLoadTimeMs),
          hasScreenshot: Boolean(bi.screenshotArtifact?.artifactId),
        }
      : null;
  }
  if (serviceName === 'accessibility_testing' || result?.accessibilityAudit || rd.categoryScores) {
    if (rd.categoryScores) {
      return {
        kind: 'accessibility_lighthouse',
        categoryScores: rd.categoryScores,
        failingAuditsCount: Array.isArray(rd.failingAudits) ? rd.failingAudits.length : 0,
      };
    }
    const audit = result?.accessibilityAudit;
    return audit
      ? {
          kind: 'accessibility',
          testingMethod: audit.overview?.testingMethod || null,
          counts: audit.overview?.counts || null,
          issuesCount: Array.isArray(audit.findings) ? audit.findings.length : 0,
        }
      : null;
  }
  if (['PUBLIC_DATA_FETCH', 'INTELLIGENCE_DOCUMENT_FETCH'].includes(serviceName)) {
    const pf = result?.publicFetch || rd;
    return {
      kind: 'public_fetch',
      contentType: pf?.contentType || null,
      contentHash: rd?.contentHash || null,
      extractedSummary: rd?.extractedSummary || null,
    };
  }
  if (serviceName === 'localization_testing') {
    const execs = Array.isArray(rd.executions) ? rd.executions : [];
    const lastEv = execs.at(-1)?.serviceEvidence || null;
    return lastEv ? { kind: 'localization', evidence: lastEv } : null;
  }
  if (['performance_testing', 'REGIONAL_UPTIME_MONITOR'].includes(serviceName)) {
    return rd.performanceAnalysis
      ? { kind: 'performance', analysis: rd.performanceAnalysis }
      : null;
  }
  return null;
};

/**
 * Normalizes a single TestingTask + optional TaskResult into one or more
 * source-attributed UnifiedObservation records.
 * External multi-probe measurements (e.g. Globalping) expand cleanly per probe while keeping taskId linked.
 */
export const normalizeTaskObservations = (task = {}, result = null) => {
  const taskId = task?._id ? String(task._id) : 'unknown-task';
  const executionGroupId = task?.executionGroupId ? String(task.executionGroupId) : null;
  const serviceName = resolveServiceName(task);
  const executionSource = normalizeExecutionSource(result?.executionSource || task?.executionSource);
  const providerIdentity = resolveProviderIdentity(task, result);
  const connectionClass = String(result?.observedConnectionClass || (executionSource === 'cloud' ? 'cloud' : executionSource === 'external' ? 'external_probe' : 'unknown'));
  const rd = result?.resultData || {};
  const externalProbes = executionSource === 'external' && Array.isArray(rd.observations) && rd.observations.length > 0
    ? rd.observations
    : null;

  if (externalProbes) {
    return externalProbes.map((probeObs, idx) => {
      const p = probeObs.probe || {};
      const regionLabel = [p.city, p.country].filter(Boolean).join(', ') || resolveObservedRegion(task, result);
      const t = probeObs.timings || {};
      return {
        observationId: `${taskId}:ext:${idx + 1}`,
        observationIndex: idx + 1,
        taskId,
        executionGroupId,
        serviceType: String(task?.serviceType || serviceName),
        displayServiceType: serviceName,
        targetUrl: String(task?.targetUrl || ''),
        finalUrl: String(task?.targetUrl || ''),
        requestedRegion: task?.targetRegion ? String(task.targetRegion) : null,
        observedRegion: regionLabel,
        observedCountryCode: p.country || result?.observedExitCountryCode || 'GLOBAL',
        executionSource: 'external',
        providerIdentity,
        connectionClass,
        networkType: p.network || 'external',
        asn: p.asn || null,
        nodeRef: null,
        status: probeObs.success ? 'completed' : 'failed',
        success: Boolean(probeObs.success),
        httpStatus: finiteNum(probeObs.statusCode),
        timings: {
          dnsLookupMs: finiteNum(t.dnsLookupMs),
          tcpConnectMs: finiteNum(t.tcpConnectMs),
          tlsHandshakeMs: finiteNum(t.tlsHandshakeMs),
          ttfbMs: finiteNum(t.ttfbMs),
          contentDownloadMs: finiteNum(t.contentDownloadMs),
          totalTimeMs: finiteNum(probeObs.latencyMs ?? t.totalTimeMs),
        },
        responseSizeBytes: null,
        failureCategory: probeObs.success ? null : 'probe_error',
        error: probeObs.error || null,
        observedAt: result?.completedAt ? new Date(result.completedAt).toISOString() : null,
        provenance: buildSourceProvenance({
          executionSource: 'external',
          providerIdentity,
          connectionClass,
          region: regionLabel,
        }),
        servicePayload: extractServicePayload(serviceName, task, result),
      };
    });
  }

  const execs = Array.isArray(rd.executions) ? rd.executions : [];
  const lastExec = execs.at(-1) || {};
  const latencies = execs.map((e) => finiteNum(e?.latencyMs)).filter((v) => v !== null);
  const avg = (arr) => (arr.length ? Math.round(arr.reduce((s, n) => s + n, 0) / arr.length) : null);
  const dnsArr = execs.map((e) => finiteNum(e?.dnsLookupMs ?? e?.serviceEvidence?.dnsLookupMs)).filter((v) => v !== null);
  const tcpArr = execs.map((e) => finiteNum(e?.tcpConnectMs ?? e?.serviceEvidence?.tcpConnectMs)).filter((v) => v !== null);
  const tlsArr = execs.map((e) => finiteNum(e?.tlsHandshakeMs ?? e?.serviceEvidence?.tlsHandshakeMs)).filter((v) => v !== null);
  const ttfbArr = execs.map((e) => finiteNum(e?.ttfbMs ?? e?.serviceEvidence?.ttfbMs)).filter((v) => v !== null);
  const dlArr = execs.map((e) => finiteNum(e?.contentDownloadMs ?? e?.serviceEvidence?.contentDownloadMs)).filter((v) => v !== null);
  const bytesArr = execs.map((e) => finiteNum(e?.responseSizeBytes ?? e?.serviceEvidence?.responseSizeBytes)).filter((v) => v !== null);

  const pf = result?.publicFetch || null;
  const bi = result?.browserPageInspect || null;
  const ssl = result?.sslCheck || null;
  const observedRegion = resolveObservedRegion(task, result);
  const status = !result
    ? (['failed', 'cancelled'].includes(task?.status) ? task.status : 'pending')
    : (result.success === true ? 'completed' : 'failed');

  return [{
    observationId: `${taskId}:obs:1`,
    observationIndex: 1,
    taskId,
    executionGroupId,
    serviceType: String(task?.serviceType || serviceName),
    displayServiceType: serviceName,
    targetUrl: String(task?.targetUrl || ''),
    finalUrl: String(lastExec.finalUrl || pf?.finalUrl || bi?.finalUrl || task?.targetUrl || ''),
    requestedRegion: task?.targetRegion ? String(task.targetRegion) : null,
    observedRegion,
    observedCountryCode: result?.observedExitCountryCode || (executionSource === 'cloud' ? 'CLOUD' : 'UNKNOWN'),
    executionSource,
    providerIdentity,
    connectionClass,
    networkType: executionSource === 'cloud'
      ? 'cloud'
      : executionSource === 'external'
        ? 'external'
        : String(result?.observedNetworkType || 'unknown'),
    nodeRef: executionSource === 'node' && (result?.nodeId || task?.assignedNodeId)
      ? `node…${String(result?.nodeId?._id || result?.nodeId || task?.assignedNodeId?._id || task?.assignedNodeId).slice(-6)}`
      : null,
    status,
    success: typeof result?.success === 'boolean' ? result.success : null,
    httpStatus: finiteNum(lastExec.statusCode ?? result?.statusCode ?? pf?.httpStatus ?? bi?.httpStatus),
    timings: {
      dnsLookupMs: avg(dnsArr) ?? finiteNum(rd.dnsLookupMs),
      tcpConnectMs: avg(tcpArr) ?? finiteNum(rd.tcpConnectMs),
      tlsHandshakeMs: avg(tlsArr) ?? finiteNum(ssl?.tlsHandshakeMs ?? rd.tlsHandshakeMs),
      ttfbMs: avg(ttfbArr) ?? finiteNum(pf?.ttfbMs ?? bi?.ttfbMs ?? rd.ttfbMs),
      contentDownloadMs: avg(dlArr) ?? finiteNum(rd.contentDownloadMs),
      totalTimeMs: finiteNum(result?.latencyMs) ?? avg(latencies) ?? finiteNum(pf?.totalTimeMs ?? bi?.pageLoadTimeMs),
    },
    responseSizeBytes: bytesArr.length
      ? bytesArr.reduce((s, n) => s + n, 0)
      : finiteNum(pf?.responseSizeBytes ?? rd.totalResponseSizeBytes ?? rd.responseSizeBytes),
    failureCategory: lastExec.failureCategory || rd.failureCategory || null,
    error: status === 'failed' ? (rd.error || lastExec.error || task?.resultSummary?.message || null) : null,
    observedAt: result?.completedAt ? new Date(result.completedAt).toISOString() : null,
    provenance: buildSourceProvenance({
      executionSource,
      providerIdentity,
      connectionClass,
      region: observedRegion,
    }),
    servicePayload: extractServicePayload(serviceName, task, result),
  }];
};

/**
 * Merges and summarizes observations across an entire Hybrid / Multi-Node / Multi-Region group,
 * preserving strict separation between Cloud, Android Node, and External provider metrics.
 */
export const buildGroupObservations = (tasks = [], resultsByTaskId = new Map()) => {
  const seenIds = new Set();
  const observations = [];

  for (const task of tasks) {
    const result = resultsByTaskId instanceof Map
      ? resultsByTaskId.get(String(task._id)) || null
      : (resultsByTaskId?.[String(task._id)] || null);
    for (const obs of normalizeTaskObservations(task, result)) {
      if (seenIds.has(obs.observationId)) continue;
      seenIds.add(obs.observationId);
      observations.push(obs);
    }
  }

  const bySource = {
    node: { count: 0, completed: 0, failed: 0, pending: 0, avgLatencyMs: null, regions: [], networkTypes: [] },
    cloud: { count: 0, completed: 0, failed: 0, pending: 0, avgLatencyMs: null, regions: [] },
    external: { count: 0, completed: 0, failed: 0, pending: 0, avgLatencyMs: null, providers: [], countries: [] },
  };
  const latBuckets = { node: [], cloud: [], external: [] };
  const sets = {
    nodeRegions: new Set(),
    nodeNetTypes: new Set(),
    cloudRegions: new Set(),
    extProviders: new Set(),
    extCountries: new Set(),
  };

  for (const obs of observations) {
    const bucket = bySource[obs.executionSource] || bySource.node;
    bucket.count += 1;
    if (obs.status === 'completed') bucket.completed += 1;
    else if (obs.status === 'failed' || obs.status === 'cancelled') bucket.failed += 1;
    else bucket.pending += 1;

    if (obs.timings?.totalTimeMs != null && obs.status === 'completed') {
      (latBuckets[obs.executionSource] || latBuckets.node).push(obs.timings.totalTimeMs);
    }

    if (obs.executionSource === 'node') {
      if (obs.observedRegion && obs.observedRegion !== 'Unknown') sets.nodeRegions.add(obs.observedRegion);
      if (obs.networkType && obs.networkType !== 'unknown') sets.nodeNetTypes.add(obs.networkType);
    } else if (obs.executionSource === 'cloud') {
      if (obs.observedRegion) sets.cloudRegions.add(obs.observedRegion);
    } else if (obs.executionSource === 'external') {
      if (obs.providerIdentity) sets.extProviders.add(obs.providerIdentity);
      if (obs.observedCountryCode) sets.extCountries.add(obs.observedCountryCode);
    }
  }

  for (const key of ['node', 'cloud', 'external']) {
    const vals = latBuckets[key];
    bySource[key].avgLatencyMs = vals.length ? Math.round(vals.reduce((s, n) => s + n, 0) / vals.length) : null;
  }
  bySource.node.regions = [...sets.nodeRegions];
  bySource.node.networkTypes = [...sets.nodeNetTypes];
  bySource.cloud.regions = [...sets.cloudRegions];
  bySource.external.providers = [...sets.extProviders];
  bySource.external.countries = [...sets.extCountries];

  return {
    totalObservations: observations.length,
    sourcesPresent: Object.entries(bySource).filter(([, v]) => v.count > 0).map(([k]) => k),
    bySource,
    observations,
  };
};

export default {
  normalizeTaskObservations,
  buildGroupObservations,
  buildSourceProvenance,
  resolveProviderIdentity,
  resolveObservedRegion,
  resolveServiceName,
};
