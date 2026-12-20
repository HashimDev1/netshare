/**
 * Pure helpers for the performance_testing report (no React, no I/O).
 *
 * Inputs are only what GET /tasks/:id returns (evidence.metrics, evidence.executions,
 * performanceAnalysis, groupComparison, billing). Rules:
 *   - Missing values stay null and render as "Not measured"; never 0.
 *   - NetShare measures HTTP/socket timings, not browser rendering: no LCP/CLS/INP.
 *   - Raw backend codes (e.g. "http_error") are never shown; they map to words here.
 */
import { NOT_MEASURED, formatMs, isMeasured, summarizeSeries } from './resultScoring.js';

const nonNegative = (value) => (isMeasured(value) && value >= 0 ? value : null);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ── HTTP status & failure categories in plain English ──────────────────────────

const HTTP_MEANINGS = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No content',
  301: 'Moved permanently', 302: 'Redirect', 304: 'Not modified', 307: 'Temporary redirect', 308: 'Permanent redirect',
  400: 'Bad request', 401: 'Login required', 403: 'Access blocked', 404: 'Not found', 405: 'Method not allowed',
  408: 'Request timeout', 410: 'Gone', 429: 'Too many requests',
  500: 'Server error', 502: 'Bad gateway', 503: 'Service unavailable', 504: 'Gateway timeout',
};

/** "OK", "Not found", "Server error"…; null for missing/zero codes. */
export const describeHttpStatus = (code) => {
  if (!isMeasured(code) || code <= 0) return null;
  if (HTTP_MEANINGS[code]) return HTTP_MEANINGS[code];
  if (code >= 500) return 'Server error';
  if (code >= 400) return 'Request rejected';
  if (code >= 300) return 'Redirect';
  if (code >= 200) return 'Success';
  return 'Informational';
};

/**
 * evidence.metrics.failureBreakdown keys (node evidence + cloud classification)
 * mapped to words (a sentence title, a short per-request `row` label), a fix, and a
 * de-duplication cause. Unknown keys fall back to a
 * generic phrase: the raw key is never displayed.
 */
export const FAILURE_WORDS = Object.freeze({
  timeout: { cause: 'timeout', row: 'Timed out', title: 'Requests timed out', verb: 'timed out', fix: 'Check how long the server takes under load, and any firewall or rate limit that may drop requests.' },
  dns_failure: { cause: 'dns', row: 'DNS lookup failed', title: 'The domain name could not be resolved', verb: 'failed at the DNS lookup', fix: 'Check the DNS records for this domain and that they have propagated to this region.' },
  dns_error: { cause: 'dns', row: 'DNS lookup failed', title: 'The domain name could not be resolved', verb: 'failed at the DNS lookup', fix: 'Check the DNS records for this domain and that they have propagated to this region.' },
  tls_failure: { cause: 'tls', row: 'Secure connection failed', title: 'The secure connection (TLS) failed', verb: 'failed to set up a secure connection', fix: 'Check that the certificate is valid, not expired, includes the full chain, and supports TLS 1.2 or later.' },
  tls_error: { cause: 'tls', row: 'Secure connection failed', title: 'The secure connection (TLS) failed', verb: 'failed to set up a secure connection', fix: 'Check that the certificate is valid, not expired, includes the full chain, and supports TLS 1.2 or later.' },
  tls_handshake_failure: { cause: 'tls', row: 'Secure connection failed', title: 'The secure connection (TLS) failed', verb: 'failed to set up a secure connection', fix: 'Check that the certificate is valid, not expired, includes the full chain, and supports TLS 1.2 or later.' },
  http_error: { cause: 'http-error', row: 'Error response', title: 'The server answered with an error', verb: 'received an error response', fix: 'Check the server error logs for these requests, and any firewall or bot-protection rule.' },
  network_error: { cause: 'connection', row: 'Connection failed', title: 'The connection failed', verb: 'lost the connection', fix: 'Run the test again from another region to tell a local network problem from a server outage.' },
  redirect_error: { cause: 'redirect', row: 'Redirect failed', title: 'A redirect could not be followed', verb: 'hit a redirect that could not be followed', fix: 'Check the redirect chain for loops or redirects to blocked addresses.' },
  response_too_large: { cause: 'too-large', row: 'Response too large', title: 'The response was too large to measure fully', verb: 'returned more data than the measurement limit', fix: 'Test a lighter page or reduce the response size.' },
  security_rejected: { cause: 'blocked', row: 'Blocked by safety rules', title: 'NetShare blocked this address for safety', verb: 'were not sent because the address is not allowed', fix: 'Use a public web address on a standard port.' },
});
const GENERIC_FAILURE = { cause: 'connection', row: 'Failed', title: 'Requests failed', verb: 'failed', fix: 'Run the test again, or compare regions to see whether the failure is local.' };
export const describeFailureCategory = (key) => FAILURE_WORDS[key] || GENERIC_FAILURE;

const topFailure = (breakdown) => {
  const entries = Object.entries(breakdown && typeof breakdown === 'object' ? breakdown : {})
    .filter(([, n]) => isMeasured(n) && n > 0)
    .sort((a, b) => b[1] - a[1]);
  return entries.length ? describeFailureCategory(entries[0][0]) : null;
};

// ── Grade ──────────────────────────────────────────────────────────────────────

/**
 * Response grade rules (shown on the page under "How the grade works"):
 *   null  no request was recorded (or the needed values were not measured)
 *   F     success rate under 50%, or the server returned any 5xx status
 *   D     success rate under 90%, or the server returned a 4xx status
 *   else  by server wait (TTFB): median when 2+ samples, otherwise the single /
 *         average value: A < 200 ms, B < 500 ms, C < 1000 ms, D otherwise.
 */
export const GRADE_RULES = Object.freeze([
  'F: fewer than half of requests succeeded, or the server returned a 5xx error.',
  'D: fewer than 9 in 10 requests succeeded, or the server returned a 4xx error.',
  'Otherwise graded by server wait (TTFB): A under 200 ms · B under 500 ms · C under 1000 ms · D 1000 ms or more.',
]);

/**
 * @param {object} metrics evidence.metrics, optionally with medianTtfbMs (see withMedianTtfb)
 * @param {number|null} httpStatus evidence.httpStatus
 * @returns {{ grade: 'A'|'B'|'C'|'D'|'F'|null, basis: string }}
 */
export const gradePerformance = (metrics = {}, httpStatus = null) => {
  const m = metrics && typeof metrics === 'object' ? metrics : {};
  const recorded = Number.isInteger(m.recordedExecutions) ? m.recordedExecutions : 0;
  if (recorded <= 0) return { grade: null, basis: 'no-requests' };
  const success = isMeasured(m.successRatePercent) ? m.successRatePercent : null;
  const status = isMeasured(httpStatus) ? httpStatus : null;
  if (status !== null && status >= 500) return { grade: 'F', basis: 'server-error' };
  if (success !== null && success < 50) return { grade: 'F', basis: 'success-rate' };
  if (status !== null && status >= 400) return { grade: 'D', basis: 'client-error' };
  if (success === null) return { grade: null, basis: 'success-not-measured' };
  if (success < 90) return { grade: 'D', basis: 'success-rate' };
  const ttfb = nonNegative(m.medianTtfbMs) ?? nonNegative(m.averageTtfbMs);
  if (ttfb === null) return { grade: null, basis: 'ttfb-not-measured' };
  if (ttfb < 200) return { grade: 'A', basis: 'ttfb' };
  if (ttfb < 500) return { grade: 'B', basis: 'ttfb' };
  if (ttfb < 1000) return { grade: 'C', basis: 'ttfb' };
  return { grade: 'D', basis: 'ttfb' };
};

export const GRADE_TONE = Object.freeze({ A: 'good', B: 'good', C: 'warn', D: 'bad', F: 'bad' });

/**
 * Server-wait value used for grading and the TTFB tile: median of per-request
 * TTFB when 2+ were measured, the single value when 1, else the API average.
 */
export const resolveTtfb = (metrics = {}, executions = []) => {
  const series = summarizeSeries(Array.isArray(executions) ? executions.map((r) => r?.ttfbMs) : []);
  if (series.count >= 2) return { value: series.median, basis: 'median', samples: series.count };
  if (series.count === 1) return { value: series.min, basis: 'single', samples: 1 };
  const avg = nonNegative(metrics?.averageTtfbMs);
  return avg === null ? { value: null, basis: null, samples: 0 } : { value: avg, basis: 'average', samples: Number(metrics?.ttfbSamples) || 0 };
};

/** metrics + medianTtfbMs (when 2+ TTFB samples), so gradePerformance can use the median. */
export const withMedianTtfb = (metrics = {}, executions = []) => {
  const t = resolveTtfb(metrics, executions);
  return { ...(metrics || {}), medianTtfbMs: t.basis === 'median' || t.basis === 'single' ? t.value : null };
};

// ── Verdict ────────────────────────────────────────────────────────────────────

/**
 * performanceAnalysis.conclusion is used only if it reads as plain English for a
 * client: no raw snake_case codes, no placeholder words, and no digits (numbers are
 * shown once, in the KPI tiles, so the headline does not repeat them).
 */
export const isPlainEnglishConclusion = (text) =>
  typeof text === 'string'
  && text.trim().length >= 10
  && text.trim().length <= 200
  && !/[a-z]+_[a-z_]+/i.test(text)
  && !/\b(N\/A|undefined|null|NaN)\b/.test(text)
  && !/\d/.test(text);

/**
 * @returns {{ headline: string, explanation: string, tone: string, usedConclusion: boolean }}
 */
export const buildVerdict = ({ metrics = {}, httpStatus = null, grade = null, conclusion = null, region = null, taskStatus = null } = {}) => {
  const m = metrics || {};
  const place = region || 'the tested region';
  const tone = grade ? GRADE_TONE[grade] : 'neutral';
  const recorded = Number.isInteger(m.recordedExecutions) ? m.recordedExecutions : 0;
  const success = isMeasured(m.successRatePercent) ? m.successRatePercent : null;
  const status = isMeasured(httpStatus) && httpStatus > 0 ? httpStatus : null;
  const failure = topFailure(m.failureBreakdown);

  let headline;
  let explanation;
  if (recorded <= 0 && ['pending', 'assigned', 'running'].includes(taskStatus)) {
    return { headline: 'The test is still running', explanation: 'Results will appear here when the device returns its measurements.', tone: 'neutral', usedConclusion: false };
  }
  if (recorded <= 0 && ['failed', 'cancelled'].includes(taskStatus)) {
    return { headline: 'The test did not complete', explanation: 'No request could be made, so there is nothing to grade. See the Evidence tab for what happened.', tone: 'bad', usedConclusion: false };
  }
  if (recorded <= 0) {
    headline = 'No request was recorded for this test';
    explanation = 'The test did not complete a request, so there is nothing to grade yet.';
  } else if (status !== null && status >= 500) {
    headline = `The site returned a server error to visitors in ${place}`;
    explanation = 'The server answered with an error instead of the page, so visitors would see a failure.';
  } else if (status === 404) {
    headline = `The page was not found when visited from ${place}`;
    explanation = 'The address answered with “not found”, so visitors would not see the page.';
  } else if (status !== null && status >= 400) {
    headline = `The site refused the request from ${place}`;
    explanation = 'The server rejected the request, for example because access is blocked or a login is required.';
  } else if (success === 0) {
    headline = `The site could not be reached from ${place}`;
    explanation = failure ? `Every request ${failure.verb} before the server answered.` : 'No request received an answer from the server.';
  } else if (success !== null && success < 90) {
    headline = `The site was unreliable from ${place}`;
    explanation = failure ? `Some requests ${failure.verb}, so visitors would sometimes see errors.` : 'Some requests failed, so visitors would sometimes see errors.';
  } else {
    const all = success === 100 ? 'Every request succeeded' : 'Most requests succeeded';
    if (grade === 'A') { headline = `Fast and reliable from ${place}`; explanation = `${all} and the server started responding quickly.`; }
    else if (grade === 'B') { headline = `Reliable from ${place}`; explanation = `${all}; the server took a moment before it started responding.`; }
    else if (grade === 'C') { headline = `Reliable but slow to respond from ${place}`; explanation = `${all}, but the server was slow to start responding.`; }
    else if (grade === 'D') { headline = `Reliable but very slow to respond from ${place}`; explanation = `${all}, but the server was very slow to start responding.`; }
    else { headline = `Reachable from ${place}`; explanation = `${all}, but server wait time was not measured, so no grade was given.`; }
  }

  if (isPlainEnglishConclusion(conclusion)) {
    return { headline: conclusion.trim(), explanation, tone, usedConclusion: true };
  }
  return { headline, explanation, tone, usedConclusion: false };
};

// ── KPI tiles (exactly four) ───────────────────────────────────────────────────

export const TTFB_HINTS = Object.freeze({ goodBelowMs: 200, slowFromMs: 600 });

export const buildKpiTiles = ({ metrics = {}, httpStatus = null, executions = [] } = {}) => {
  const m = metrics || {};
  const recorded = Number.isInteger(m.recordedExecutions) ? m.recordedExecutions : 0;
  const status = isMeasured(httpStatus) && httpStatus > 0 ? httpStatus : null;
  const failure = topFailure(m.failureBreakdown);

  const result = recorded <= 0
    ? { key: 'result', label: 'Result', value: NOT_MEASURED, sub: 'No request recorded', tone: 'neutral' }
    : status !== null
      ? { key: 'result', label: 'Result', value: `HTTP ${status}`, sub: describeHttpStatus(status), tone: status < 400 ? 'good' : 'bad' }
      : { key: 'result', label: 'Result', value: 'No response', sub: failure ? failure.title : 'No HTTP response was received', tone: 'bad' };

  const success = isMeasured(m.successRatePercent) ? m.successRatePercent : null;
  const successTile = recorded <= 0 || success === null
    ? { key: 'success', label: 'Success rate', value: NOT_MEASURED, sub: 'No request recorded', tone: 'neutral' }
    : {
      key: 'success', label: 'Success rate', value: `${success}%`,
      sub: Number.isInteger(m.successfulExecutions) ? `${m.successfulExecutions} of ${plural(recorded, 'request')}` : plural(recorded, 'request'),
      tone: success === 100 ? 'good' : success >= 90 ? 'warn' : 'bad',
    };

  const samples = Number.isInteger(m.latencySamples) ? m.latencySamples : 0;
  const median = nonNegative(m.medianLatencyMs);
  const single = nonNegative(m.averageLatencyMs);
  const response = samples >= 2 && median !== null
    ? { key: 'response', label: 'Response time', value: formatMs(median), sub: `Median of ${plural(samples, 'request')}`, tone: 'neutral' }
    : samples === 1 && single !== null
      ? { key: 'response', label: 'Response time', value: formatMs(single), sub: 'Single request', tone: 'neutral' }
      : { key: 'response', label: 'Response time', value: NOT_MEASURED, sub: 'No completed request', tone: 'neutral' };

  const ttfb = resolveTtfb(m, executions);
  const hint = ttfb.value === null ? null
    : ttfb.value < TTFB_HINTS.goodBelowMs ? { text: 'Good', tone: 'good' }
      : ttfb.value < TTFB_HINTS.slowFromMs ? { text: 'Fair', tone: 'warn' }
        : { text: 'Slow', tone: 'bad' };
  const ttfbTile = ttfb.value === null
    ? { key: 'ttfb', label: 'Server wait (TTFB)', value: NOT_MEASURED, sub: 'Not recorded on this run', tone: 'neutral' }
    : {
      key: 'ttfb', label: 'Server wait (TTFB)', value: formatMs(ttfb.value),
      sub: `${hint.text} · ${ttfb.basis === 'median' ? `median of ${ttfb.samples}` : ttfb.basis === 'single' ? 'single request' : 'average'}`,
      tone: hint.tone,
    };

  return [result, successTile, response, ttfbTile];
};

// ── Findings: rule-based + backend analysis, merged and de-duplicated ─────────

export const FINDING_RULES = Object.freeze({ slowTtfbMs: 600, verySlowTtfbMs: 1200, slowTlsMs: 300, lowConsistencyPercent: 75 });
const SEVERITY_RANK = { HIGH: 0, MEDIUM: 1, LOW: 2 };

/**
 * Classifies backend performanceAnalysis text into a cause. 'restatement' means the
 * text only repeats measurements already shown on the page; 'next-step' duplicates the
 * Run again / Compare regions / Monitor uptime buttons. Both are dropped.
 */
export const classifyAnalysisText = (text) => {
  const t = String(text || '');
  if (/^(Measured \d|Single execution latency|Measured timing phases|Observed failures)/i.test(t)) return 'restatement';
  if (/5xx|origin server health/i.test(t)) return 'http-error';
  if (/\bDNS\b/i.test(t)) return 'dns';
  if (/\bTLS\b|certificate/i.test(t)) return 'tls';
  if (/TTFB|time to first byte/i.test(t)) return 'slow-server';
  if (/multi-region|uptime monitor|alternate region|re-?test/i.test(t)) return 'next-step';
  return null;
};

/**
 * @returns {Array<{ cause, severity: 'HIGH'|'MEDIUM'|'LOW', title, observed: string|null, fix }>}
 *   sorted HIGH → LOW, at most one item per cause.
 */
export const buildPerformanceFindings = ({ metrics = {}, httpStatus = null, executions = [], performanceAnalysis = null } = {}) => {
  const m = metrics || {};
  const R = FINDING_RULES;
  const items = [];
  const recorded = Number.isInteger(m.recordedExecutions) ? m.recordedExecutions : 0;
  const status = isMeasured(httpStatus) && httpStatus > 0 ? httpStatus : null;

  if (status !== null && status >= 500) {
    items.push({ cause: 'http-error', severity: 'HIGH', title: 'The server returned an error', observed: `HTTP ${status} (${describeHttpStatus(status)}).`, fix: 'Check the server error logs and the health of the application and anything in front of it (proxy, CDN).' });
  } else if (status !== null && status >= 400) {
    items.push({ cause: 'http-error', severity: 'HIGH', title: status === 404 ? 'The page was not found' : 'The server refused the request', observed: `HTTP ${status} (${describeHttpStatus(status)}).`, fix: status === 404 ? 'Check that the address is correct and the page is published.' : 'Check that the page is public and not blocked for this region by a firewall or bot rule.' });
  }

  const breakdown = Object.entries(m.failureBreakdown && typeof m.failureBreakdown === 'object' ? m.failureBreakdown : {})
    .filter(([, n]) => isMeasured(n) && n > 0);
  for (const [key, count] of breakdown) {
    const words = describeFailureCategory(key);
    const share = recorded > 0 ? count / recorded : 1;
    items.push({
      cause: words.cause,
      severity: share >= 0.5 ? 'HIGH' : 'MEDIUM',
      title: words.title,
      observed: recorded > 0 ? `${count} of ${plural(recorded, 'request')} ${words.verb}.` : `${plural(count, 'request')} ${words.verb}.`,
      fix: words.fix,
    });
  }

  const success = isMeasured(m.successRatePercent) ? m.successRatePercent : null;
  const failed = Number.isInteger(m.failedExecutions) ? m.failedExecutions : null;
  if (success !== null && success < 100 && breakdown.length === 0) {
    items.push({
      cause: 'failed-requests',
      severity: success < 50 ? 'HIGH' : success < 90 ? 'MEDIUM' : 'LOW',
      title: 'Some requests failed',
      observed: failed !== null && recorded > 0 ? `${failed} of ${plural(recorded, 'request')} failed (${success}% succeeded).` : `${success}% of requests succeeded.`,
      fix: 'Run the test again and compare regions to see whether the failures repeat.',
    });
  }

  const ttfb = resolveTtfb(m, executions).value;
  if (ttfb !== null && ttfb > R.slowTtfbMs) {
    items.push({ cause: 'slow-server', severity: ttfb > R.verySlowTtfbMs ? 'HIGH' : 'MEDIUM', title: 'The server is slow to start responding', observed: `Server wait (TTFB) was ${formatMs(ttfb)}.`, fix: 'Cache pages at the server or a CDN, and look for slow database queries or backend calls.' });
  }

  const tls = nonNegative(m.averageTlsHandshakeMs);
  if (tls !== null && tls > R.slowTlsMs) {
    items.push({ cause: 'slow-tls', severity: 'MEDIUM', title: 'The secure connection is slow to set up', observed: `The TLS handshake took ${formatMs(tls)}.`, fix: 'Enable TLS 1.3 and session resumption, or serve the site from closer to visitors.' });
  }

  const consistency = isMeasured(m.consistencyScorePercent) ? m.consistencyScorePercent : null;
  const samples = Number.isInteger(m.latencySamples) ? m.latencySamples : 0;
  if (consistency !== null && samples >= 2 && consistency < R.lowConsistencyPercent) {
    const range = nonNegative(m.minLatencyMs) !== null && nonNegative(m.maxLatencyMs) !== null
      ? `between ${formatMs(m.minLatencyMs)} and ${formatMs(m.maxLatencyMs)}` : 'widely';
    items.push({ cause: 'variability', severity: consistency < 50 ? 'MEDIUM' : 'LOW', title: 'Response times vary a lot', observed: `Response times ranged ${range} across ${plural(samples, 'request')}.`, fix: 'Look for cold caches, autoscaling delays or busy periods on the server.' });
  }

  const analysis = performanceAnalysis && typeof performanceAnalysis === 'object' ? performanceAnalysis : {};
  const texts = [
    ...(Array.isArray(analysis.findings) ? analysis.findings : []),
    ...(Array.isArray(analysis.recommendations) ? analysis.recommendations : []),
  ].filter((t) => typeof t === 'string' && t.trim());
  for (const text of texts) {
    const cause = classifyAnalysisText(text);
    if (cause === 'restatement' || cause === 'next-step') continue;
    if (cause && items.some((i) => i.cause === cause)) continue; // same cause already covered
    if (cause === 'slow-server' && ttfb !== null) {
      items.push({ cause, severity: 'MEDIUM', title: 'Most of the response time is server wait', observed: `Server wait (TTFB) was ${formatMs(ttfb)}.`, fix: 'Cache pages at the server or a CDN, and look for slow database queries or backend calls.' });
    } else if (!/[a-z]+_[a-z_]+/i.test(text)) {
      items.push({ cause: cause || `analysis:${text}`, severity: 'LOW', title: 'Suggestion', observed: null, fix: text.trim() });
    }
  }

  const seen = new Set();
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => SEVERITY_RANK[a.item.severity] - SEVERITY_RANK[b.item.severity] || a.index - b.index)
    .map(({ item }) => item)
    .filter((item) => (seen.has(item.cause) ? false : seen.add(item.cause)));
};

// ── Measurements ───────────────────────────────────────────────────────────────

/**
 * Phases for the "Where the time went" bar. The backend's TTFB is measured from the
 * start of the request (it includes DNS/TCP/TLS), so server wait = TTFB − measured
 * connection phases; a negative result is left unmeasured, never clamped.
 */
export const derivePerformanceTimings = (metrics = {}) => {
  const m = metrics || {};
  const dns = nonNegative(m.averageDnsLookupMs);
  const tcp = nonNegative(m.averageTcpConnectMs);
  const tls = nonNegative(m.averageTlsHandshakeMs);
  const rawTtfb = nonNegative(m.averageTtfbMs);
  const download = nonNegative(m.averageContentDownloadMs);
  const connection = [dns, tcp, tls].filter((v) => v !== null);
  let ttfb = rawTtfb;
  if (rawTtfb !== null && connection.length > 0) {
    const wait = rawTtfb - connection.reduce((a, b) => a + b, 0);
    ttfb = wait >= 0 ? Math.round(wait * 10) / 10 : null;
  }
  const timings = { dns, tcp, tls, ttfb, download };
  const measuredCount = Object.values(timings).filter((v) => v !== null).length;
  return { timings, measuredCount, rawTtfbMeasured: rawTtfb !== null };
};

/** Latency statistics block: hidden below 2 samples; p95/p99 need 5+ (percentilesMeaningful). */
export const buildLatencyStats = (metrics = {}) => {
  const m = metrics || {};
  const samples = Number.isInteger(m.latencySamples) ? m.latencySamples : 0;
  if (samples < 2) return { show: false, samples, reason: samples === 1 ? 'Only one request was made, so there is no trend yet.' : 'No completed requests were recorded.' };
  const pct = m.percentilesMeaningful === true;
  return {
    show: true,
    samples,
    stats: [
      { key: 'p50', label: 'p50', value: formatMs(nonNegative(m.p50LatencyMs)) },
      { key: 'p95', label: 'p95', value: pct ? formatMs(nonNegative(m.p95LatencyMs)) : NOT_MEASURED, sub: pct ? null : 'Needs 5+ requests' },
      { key: 'p99', label: 'p99', value: pct ? formatMs(nonNegative(m.p99LatencyMs)) : NOT_MEASURED, sub: pct ? null : 'Needs 5+ requests' },
      { key: 'consistency', label: 'Consistency', value: isMeasured(m.consistencyScorePercent) ? `${m.consistencyScorePercent}%` : NOT_MEASURED },
    ],
  };
};

/** Regions sorted fastest → slowest (unmeasured last); fastest/slowest from the backend. */
export const buildRegionComparison = (groupComparison) => {
  const regions = Array.isArray(groupComparison?.regions) ? groupComparison.regions : [];
  if (regions.length < 2) return null;
  const fastestId = groupComparison.fastestRegion?.taskId ? String(groupComparison.fastestRegion.taskId) : null;
  const slowestId = groupComparison.slowestRegion?.taskId ? String(groupComparison.slowestRegion.taskId) : null;
  const measured = regions.filter((r) => nonNegative(r?.averageLatencyMs) !== null);
  const max = measured.length ? Math.max(...measured.map((r) => r.averageLatencyMs)) : null;
  const rows = regions
    .map((r, index) => ({ r, index }))
    .sort((a, b) => {
      const la = nonNegative(a.r?.averageLatencyMs);
      const lb = nonNegative(b.r?.averageLatencyMs);
      if (la === null && lb === null) return a.index - b.index;
      if (la === null) return 1;
      if (lb === null) return -1;
      return la - lb || a.index - b.index;
    })
    .map(({ r }) => {
      const latency = nonNegative(r?.averageLatencyMs);
      const id = String(r?.taskId ?? '');
      return {
        ...r,
        latencyLabel: formatMs(latency),
        barPercent: latency !== null && max > 0 ? (latency / max) * 100 : null,
        isFastest: Boolean(fastestId) && id === fastestId,
        isSlowest: Boolean(slowestId) && id === slowestId,
      };
    });
  return { rows, measuredCount: measured.length };
};

// ── Evidence: device label & client billing ────────────────────────────────────

export const describeDevice = ({ executionSource = 'node', providerIdentity = null } = {}) => {
  if (executionSource === 'cloud') return 'NetShare Cloud server';
  if (executionSource === 'external') return providerIdentity ? `External probe (${providerIdentity})` : 'External probe';
  return 'Android device';
};

/**
 * Client-side billing filter. GET /tasks/:id queries CreditTransaction by the
 * client's userId, but does not return userId, so ownership is enforced here by
 * category: only the client's own task charges, refunds and adjustments are kept.
 * Node rewards, platform commission, payouts/withdrawals, top-ups and marketplace
 * rows are always dropped; legacy 'other' rows are kept only when their description
 * is not about rewards, payouts or revenue shares.
 */
const CLIENT_CATEGORIES = new Set(['task_charge', 'refund', 'reconciliation_adjustment']);
const NON_CLIENT_TEXT = /reward|payout|commission|revenue share|node share|withdraw|earn|\b70\s*%|\b30\s*%/i;

export const filterClientBillingTransactions = (transactions) =>
  (Array.isArray(transactions) ? transactions : []).filter((tx) => {
    if (!tx || typeof tx !== 'object' || !isMeasured(tx.amount) || !['debit', 'credit'].includes(tx.type)) return false;
    const category = tx.category || 'other';
    if (CLIENT_CATEGORIES.has(category)) return true;
    if (category === 'other') return !NON_CLIENT_TEXT.test(String(tx.description || ''));
    return false;
  });

/** Net client charge in credits (charges − refunds), computed in hundredths to avoid float drift. */
export const summarizeClientCharge = (transactions, estimatedCost = null) => {
  const own = filterClientBillingTransactions(transactions);
  const cents = (v) => Math.round(v * 100);
  let charged = 0;
  let refunded = 0;
  for (const tx of own) {
    if (tx.type === 'debit') charged += cents(tx.amount);
    else refunded += cents(tx.amount);
  }
  if (!own.length) {
    return { source: 'estimate', charged: null, refunded: null, net: nonNegative(estimatedCost), transactions: [] };
  }
  return { source: 'ledger', charged: charged / 100, refunded: refunded / 100, net: (charged - refunded) / 100, transactions: own };
};

// ── Page context & tabs ───────────────────────────────────────────────────────

/** Shared context derived once from the API response. */
export function derivePerformanceContext(data) {
  const task = data?.task || {};
  const evidence = data?.evidence || {};
  const metrics = evidence.metrics || {};
  const executions = Array.isArray(evidence.executions) ? evidence.executions : [];
  const httpStatus = isMeasured(evidence.httpStatus) ? evidence.httpStatus : null;
  const attribution = data?.regionAttribution || {};
  const requestedRegion = attribution.requestedRegion || task.targetRegion || null;
  const exitCountry = evidence.observedExitCountry && evidence.observedExitCountry !== "Unknown"
    ? evidence.observedExitCountry
    : attribution.verifiedExitRegion || null;
  const executionSource = evidence.executionSource || data?.result?.executionSource || task.executionSource || "node";
  const device = describeDevice({ executionSource, providerIdentity: data?.result?.providerIdentity || task.externalProvider || null });
  // Where the request came from, in words. Cloud/external runs have no country: the
  // requested "region" is a mode keyword (e.g. "Cloud"), so it is never shown as a place.
  const isNode = executionSource === "node";
  const locationLabel = executionSource === "cloud"
    ? "NetShare Cloud"
    : executionSource === "external"
      ? "an external probe"
      : exitCountry || requestedRegion || null;
  return {
    task, evidence, metrics, executions, httpStatus, requestedRegion, exitCountry: isNode ? exitCountry : null,
    exitCountryCode: isNode ? evidence.observedExitCountryCode || null : null,
    device, executionSource, locationLabel,
    // Chip text: "Pakistan · Android device" for nodes; the source alone otherwise.
    testedFrom: isNode ? `${locationLabel || "an unverified location"} · ${device}` : device,
  };
}

export const PERFORMANCE_TABS = [
  { id: "report", label: "Report" },
  { id: "measurements", label: "Measurements" },
  { id: "evidence", label: "Evidence" },
];
