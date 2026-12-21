/**
 * Cloud performance (performance_testing + executionSource "cloud"):
 * a real browser-based Lighthouse run through the Google PageSpeed Insights API v5.
 *
 * - fetchPageSpeed():      the single PSI HTTP client (also used by the external
 *                          "pagespeed" provider adapter) with timeout + one retry
 *                          on 429/5xx with backoff.
 * - runCloudPerformance(): requires PAGESPEED_API_KEY, runs PSI, normalizes.
 * - normalizeLighthouse(): pure; returns ONLY values present in the PSI response.
 * - buildCloudPerformanceOutcome(): the non-node task outcome persisted by
 *                          unifiedExecutionService.persistNonNodeTaskOutcome.
 *
 * Node execution is untouched. Nothing here fabricates data: missing audits stay null.
 */
import config from '../config/env.js';
import logger from '../lib/logger.js';

export const CLOUD_PERFORMANCE_CONTRACT_VERSION = 1;
export const PSI_ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
export const CLOUD_REGION_LABEL = 'Cloud (Google)';
export const CLOUD_PERFORMANCE_LIMITS = Object.freeze({ requests: 300, filmstripFrames: 10, itemsPerAudit: 15 });

const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_BACKOFF_MS = 2_000;
const MAX_RETRY_AFTER_MS = 30_000;

const cloudPerfError = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, digits = 0) => (num(v) === null ? null : Number(v.toFixed(digits)));
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * performance_testing tasks resolved to cloud execution run Lighthouse via PSI. Uptime checks use the
 * same service type but only need an HTTP probe, so a task linked to an uptime monitor never does.
 */
export const isCloudLighthouseRun = ({ serviceType, executionSource, regionalUptimeMonitorId = null, regionalUptimeRunId = null } = {}) =>
  String(serviceType || '') === 'performance_testing' && String(executionSource || '').trim().toLowerCase() === 'cloud'
  && !regionalUptimeMonitorId && !regionalUptimeRunId;

export const normalizeStrategy = (strategy) => (String(strategy || '').toLowerCase() === 'mobile' ? 'mobile' : 'desktop');

// ── HTTP client ────────────────────────────────────────────────────────────────

/**
 * Calls PSI v5 and returns the parsed JSON. One retry (by default) on HTTP 429 or
 * 5xx, waiting Retry-After (capped at 30 s) or backoffMs. Other errors are not
 * retried. The request URL (which contains the API key) is never logged.
 */
export const fetchPageSpeed = async ({
  url,
  strategy = 'desktop',
  categories = ['performance'],
  apiKey = '',
  requireKey = true,
  fetchFn = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retries = 1,
  backoffMs = DEFAULT_BACKOFF_MS,
  sleep = defaultSleep,
  baseUrl = PSI_ENDPOINT,
} = {}) => {
  if (requireKey && !apiKey) {
    throw cloudPerfError(
      'PAGESPEED_KEY_MISSING',
      'Cloud performance testing is not configured on this server (PAGESPEED_API_KEY is missing). No measurement was made and the task was not charged.'
    );
  }
  const params = new URLSearchParams({ url: String(url || ''), strategy: normalizeStrategy(strategy) });
  for (const cat of categories) params.append('category', cat);
  if (apiKey) params.set('key', apiKey);
  const requestUrl = `${baseUrl}?${params.toString()}`;

  for (let attempt = 0; ; attempt += 1) {
    let res;
    try {
      res = await fetchFn(requestUrl, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'NetShare/3.0' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw cloudPerfError(
        timedOut ? 'PAGESPEED_TIMEOUT' : 'PAGESPEED_NETWORK_ERROR',
        timedOut
          ? `PageSpeed Insights did not finish within ${Math.round(timeoutMs / 1000)} s.`
          : `Could not reach PageSpeed Insights: ${err?.message || 'network error'}.`
      );
    }

    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (!json || typeof json !== 'object') throw cloudPerfError('PAGESPEED_BAD_RESPONSE', 'PageSpeed Insights returned an unreadable response.');
      return json;
    }

    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < retries) {
      const retryAfterSec = Number(res.headers?.get?.('retry-after'));
      const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(retryAfterSec * 1000, MAX_RETRY_AFTER_MS)
        : backoffMs * 2 ** attempt;
      logger.warn({ status: res.status, attempt: attempt + 1, waitMs }, 'PageSpeed Insights request failed; retrying');
      await sleep(waitMs);
      continue;
    }

    const body = await res.json().catch(() => ({}));
    const detail = typeof body?.error?.message === 'string' ? body.error.message.slice(0, 300) : '';
    throw cloudPerfError(
      res.status === 429 ? 'PAGESPEED_RATE_LIMITED' : `PAGESPEED_HTTP_${res.status}`,
      res.status === 429
        ? `PageSpeed Insights quota exceeded (HTTP 429)${detail ? `: ${detail}` : ''}.`
        : `PageSpeed Insights returned HTTP ${res.status}${detail ? `: ${detail}` : ''}.`,
      { httpStatus: res.status }
    );
  }
};

// ── Severity ───────────────────────────────────────────────────────────────────

/**
 * Issue severity for opportunities and failed diagnostics:
 *   HIGH  savingsMs >= 1000, or score < 0.5 on an audit that affects LCP or TBT
 *   MED   savingsMs >= 300, or score < 0.9
 *   LOW   otherwise
 * savingsMs <= 0 (Lighthouse can report negative estimates) counts as no savings.
 * `metricsAffected` comes from the audit's own metricSavings keys.
 */
export const classifyAuditSeverity = ({ savingsMs = null, score = null, metricsAffected = [] } = {}) => {
  const savings = num(savingsMs) !== null && savingsMs > 0 ? savingsMs : 0;
  const s = num(score);
  const affectsLcpOrTbt = (metricsAffected || []).some((m) => m === 'LCP' || m === 'TBT');
  if (savings >= 1000 || (s !== null && s < 0.5 && affectsLcpOrTbt)) return 'HIGH';
  if (savings >= 300 || (s !== null && s < 0.9)) return 'MED';
  return 'LOW';
};

// ── Normalizer ─────────────────────────────────────────────────────────────────

const NUMERIC_VALUE_TYPES = new Set(['bytes', 'ms', 'timespanMs', 'numeric']);
const TEXT_VALUE_TYPES = new Set(['text', 'code', 'source-location']);

/** First N table rows reduced to url (or a text label) + numeric columns. */
const reduceItems = (details) => {
  const headings = Array.isArray(details?.headings) ? details.headings : [];
  const items = Array.isArray(details?.items) ? details.items : [];
  const numericKeys = headings.filter((h) => NUMERIC_VALUE_TYPES.has(h.valueType)).map((h) => h.key).filter(Boolean);
  const textKey = headings.find((h) => TEXT_VALUE_TYPES.has(h.valueType))?.key;
  return items.slice(0, CLOUD_PERFORMANCE_LIMITS.itemsPerAudit).map((item) => {
    const row = {};
    if (typeof item.url === 'string') row.url = item.url;
    else if (textKey && typeof item[textKey] === 'string') row.label = item[textKey];
    else if (typeof item.groupLabel === 'string') row.label = item.groupLabel;
    for (const key of numericKeys) if (num(item[key]) !== null) row[key] = item[key];
    return row;
  });
};

const metricsAffectedOf = (audit) =>
  Object.entries(audit?.metricSavings && typeof audit.metricSavings === 'object' ? audit.metricSavings : {})
    .filter(([, v]) => num(v) !== null && v > 0)
    .map(([k]) => k);

const auditToIssue = (audit) => {
  const details = audit?.details || {};
  const metricsAffected = metricsAffectedOf(audit);
  const savingsMs = num(details.overallSavingsMs);
  const savingsBytes = num(details.overallSavingsBytes);
  return {
    id: audit.id,
    title: audit.title ?? null,
    description: audit.description ?? null,
    displayValue: audit.displayValue ?? null,
    score: num(audit.score),
    savingsMs: savingsMs === null ? null : round(savingsMs),
    savingsBytes: savingsBytes === null ? null : Math.round(savingsBytes),
    metricsAffected,
    severity: classifyAuditSeverity({ savingsMs, score: audit.score, metricsAffected }),
    items: reduceItems(details),
  };
};

const severityRank = { HIGH: 0, MED: 1, LOW: 2 };
const sortIssues = (list) => list.sort((a, b) =>
  severityRank[a.severity] - severityRank[b.severity] || (b.savingsMs || 0) - (a.savingsMs || 0));

const CRUX_KEYS = {
  lcp: 'LARGEST_CONTENTFUL_PAINT_MS',
  inp: 'INTERACTION_TO_NEXT_PAINT',
  cls: 'CUMULATIVE_LAYOUT_SHIFT_SCORE',
  fcp: 'FIRST_CONTENTFUL_PAINT_MS',
  ttfb: 'EXPERIMENTAL_TIME_TO_FIRST_BYTE',
};

/** CrUX field data (75th percentile + category) from loadingExperience; null if absent. */
export const normalizeCrux = (loadingExperience) => {
  const metrics = loadingExperience?.metrics;
  if (!metrics || typeof metrics !== 'object' || !Object.keys(metrics).length) return null;
  const out = { id: loadingExperience.id ?? null, originFallback: loadingExperience.origin_fallback === true };
  for (const [key, cruxKey] of Object.entries(CRUX_KEYS)) {
    const m = metrics[cruxKey];
    if (!m || num(m.percentile) === null) { out[key] = null; continue; }
    // CrUX reports CLS ×100 as an integer percentile.
    out[key] = { percentile: key === 'cls' ? m.percentile / 100 : m.percentile, category: m.category ?? null };
  }
  out.overall = loadingExperience.overall_category ?? null;
  return out;
};

/**
 * @param {object} json full PSI v5 response ({ lighthouseResult, loadingExperience, ... })
 * @param {{ strategy?: string }} [options]
 */
export const normalizeLighthouse = (json, { strategy } = {}) => {
  const lhr = json?.lighthouseResult;
  if (!lhr || typeof lhr !== 'object') throw cloudPerfError('PAGESPEED_BAD_RESPONSE', 'PageSpeed Insights response has no Lighthouse result.');
  const audits = lhr.audits || {};
  const metric = (id) => num(audits[id]?.numericValue);
  const perf = lhr.categories?.performance;

  const finalShot = audits['final-screenshot']?.details;
  const thumbs = Array.isArray(audits['screenshot-thumbnails']?.details?.items) ? audits['screenshot-thumbnails'].details.items : [];
  const network = Array.isArray(audits['network-requests']?.details?.items) ? audits['network-requests'].details.items : [];
  const summaryItems = Array.isArray(audits['resource-summary']?.details?.items) ? audits['resource-summary'].details.items : [];
  const totalRow = summaryItems.find((r) => r.resourceType === 'total');

  // LCP element: Lighthouse 12 nests a table inside a list; older versions use a table.
  const lcpDetails = audits['largest-contentful-paint-element']?.details;
  const lcpNode = lcpDetails?.items?.[0]?.node || lcpDetails?.items?.[0]?.items?.[0]?.node || null;

  const refs = Array.isArray(perf?.auditRefs) ? perf.auditRefs : [];
  const opportunities = [];
  const diagnostics = [];
  let passedAuditCount = 0;
  for (const ref of refs) {
    if (ref.group === 'metrics' || ref.group === 'hidden') continue;
    const audit = audits[ref.id];
    if (!audit || ['notApplicable', 'manual', 'informative', 'error'].includes(audit.scoreDisplayMode)) continue;
    const score = num(audit.score);
    if (score === null) continue;
    if (score >= 0.9) { passedAuditCount += 1; continue; }
    if (audit.id === 'largest-contentful-paint-element') continue; // reported as lcpElement
    (audit.details?.type === 'opportunity' ? opportunities : diagnostics).push(auditToIssue(audit));
  }

  const runWarnings = Array.isArray(lhr.runWarnings) ? lhr.runWarnings.filter((w) => typeof w === 'string') : [];
  return {
    contractVersion: CLOUD_PERFORMANCE_CONTRACT_VERSION,
    source: 'pagespeed_insights',
    lighthouseVersion: lhr.lighthouseVersion ?? null,
    fetchTime: lhr.fetchTime ?? null,
    requestedUrl: lhr.requestedUrl ?? null,
    finalUrl: lhr.finalDisplayedUrl ?? lhr.finalUrl ?? null,
    strategy: strategy ? normalizeStrategy(strategy) : (lhr.configSettings?.formFactor === 'mobile' ? 'mobile' : lhr.configSettings?.formFactor === 'desktop' ? 'desktop' : null),
    runtimeError: lhr.runtimeError?.code ? { code: lhr.runtimeError.code, message: lhr.runtimeError.message ?? null } : null,
    runWarnings,
    performanceScore: num(perf?.score) === null ? null : Math.round(perf.score * 100),
    metrics: {
      fcpMs: round(metric('first-contentful-paint')),
      lcpMs: round(metric('largest-contentful-paint')),
      tbtMs: round(metric('total-blocking-time')),
      cls: round(metric('cumulative-layout-shift'), 3),
      speedIndexMs: round(metric('speed-index')),
      ttiMs: round(metric('interactive')),
      ttfbMs: round(metric('server-response-time')),
    },
    lcpElement: lcpNode
      ? { selector: lcpNode.selector ?? null, snippet: lcpNode.snippet ?? null, nodeLabel: lcpNode.nodeLabel ?? null }
      : null,
    finalScreenshot: typeof finalShot?.data === 'string' ? finalShot.data : null,
    filmstrip: thumbs
      .filter((t) => typeof t?.data === 'string')
      .slice(0, CLOUD_PERFORMANCE_LIMITS.filmstripFrames)
      .map((t) => ({ timingMs: round(num(t.timing)), data: t.data })),
    resourceSummary: summaryItems
      .filter((r) => r.resourceType && r.resourceType !== 'total')
      .map((r) => ({ resourceType: r.resourceType, requestCount: num(r.requestCount), transferSize: num(r.transferSize) })),
    totalBytes: num(totalRow?.transferSize),
    totalRequests: num(totalRow?.requestCount),
    requests: network.slice(0, CLOUD_PERFORMANCE_LIMITS.requests).map((r) => ({
      url: r.url ?? null,
      resourceType: r.resourceType ?? null,
      mimeType: r.mimeType ?? null,
      statusCode: num(r.statusCode),
      transferSize: num(r.transferSize),
      // Lighthouse >= 10 uses networkRequestTime/networkEndTime (ms); older runs startTime/endTime.
      startTimeMs: round(num(r.networkRequestTime) ?? num(r.startTime)),
      endTimeMs: round(num(r.networkEndTime) ?? num(r.endTime)),
    })),
    requestsTruncated: network.length > CLOUD_PERFORMANCE_LIMITS.requests,
    opportunities: sortIssues(opportunities),
    diagnostics: sortIssues(diagnostics),
    passedAuditCount,
    crux: normalizeCrux(json.loadingExperience),
  };
};

// ── Task execution ─────────────────────────────────────────────────────────────

export const runCloudPerformance = async ({
  url,
  strategy = 'desktop',
  apiKey = config.hybrid?.pagespeed?.apiKey || '',
  enabled = config.hybrid?.pagespeed?.enabled !== false,
  fetchFn = globalThis.fetch,
  timeoutMs = config.hybrid?.pagespeed?.timeoutMs || DEFAULT_TIMEOUT_MS,
  sleep,
} = {}) => {
  if (!enabled) {
    throw cloudPerfError('PAGESPEED_DISABLED', 'Cloud performance testing is disabled on this server (PAGESPEED_ENABLED=false). No measurement was made.');
  }
  const json = await fetchPageSpeed({ url, strategy, apiKey, requireKey: true, fetchFn, timeoutMs, ...(sleep ? { sleep } : {}) });
  return normalizeLighthouse(json, { strategy });
};

/** Picks the main document request (final URL, else first document) from normalized requests. */
const mainDocument = (normalized) => {
  const docs = normalized.requests.filter((r) => r.resourceType === 'Document');
  return docs.find((r) => r.url === normalized.finalUrl) || docs[0] || null;
};

/**
 * Outcome for persistNonNodeTaskOutcome. The result is a single Lighthouse run;
 * the "execution" row only carries values Lighthouse observed for the main document.
 */
export const buildCloudPerformanceOutcome = async (task, options = {}) => {
  const strategy = normalizeStrategy(task?.cloudStrategy || options.strategy || 'desktop');
  const normalized = await runCloudPerformance({ url: task.targetUrl, strategy, ...options });
  const doc = mainDocument(normalized);
  const statusCode = doc?.statusCode ?? 0;
  const failed = Boolean(normalized.runtimeError) || !(statusCode >= 200 && statusCode < 400);
  const dataSource = `Cloud (PageSpeed Insights / Lighthouse ${normalized.lighthouseVersion || 'unknown version'})`;
  const docLatency = doc && doc.startTimeMs !== null && doc.endTimeMs !== null ? round(doc.endTimeMs - doc.startTimeMs) : null;
  const error = normalized.runtimeError
    ? `Lighthouse could not load the page: ${normalized.runtimeError.message || normalized.runtimeError.code}`
    : (failed ? `The page returned HTTP ${statusCode || 'no response'}` : null);

  return {
    success: !failed,
    statusCode,
    latencyMs: docLatency,
    successRate: failed ? 0 : 100,
    executionSource: 'cloud',
    providerIdentity: 'pagespeed-insights',
    providerMetadata: { lighthouseVersion: normalized.lighthouseVersion, strategy: normalized.strategy, fetchTime: normalized.fetchTime },
    observedExitCountry: CLOUD_REGION_LABEL,
    observedExitCountryCode: 'CLOUD',
    observedConnectionClass: 'cloud',
    error,
    cloudPerformance: normalized,
    resultData: {
      dataSource,
      region: CLOUD_REGION_LABEL,
      executionSource: 'cloud',
      attemptedExecutions: 1,
      executions: [{
        execution: 1,
        success: !failed,
        statusCode,
        latencyMs: docLatency,
        ttfbMs: normalized.metrics.ttfbMs,
        responseSizeBytes: doc?.transferSize ?? null,
        completedAt: normalized.fetchTime,
        finalUrl: normalized.finalUrl,
        error,
      }],
      ...(error ? { error } : {}),
    },
  };
};

export default {
  fetchPageSpeed,
  runCloudPerformance,
  normalizeLighthouse,
  normalizeCrux,
  classifyAuditSeverity,
  buildCloudPerformanceOutcome,
  isCloudLighthouseRun,
};
