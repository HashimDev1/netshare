/**
 * Pure helpers for the performance_testing report (no React, no I/O).
 *
 * Inputs are only what GET /tasks/:id returns (evidence.metrics, evidence.executions,
 * performanceAnalysis, groupComparison, billing, result.pageLoad, pageLoadAnalysis,
 * result.cloudPerformance, performanceHistory). Rules:
 *   - Missing values stay null and render as "Not measured"; never 0.
 *   - Browser metrics (LCP/FCP/TBT/CLS/Speed Index) are shown ONLY when measured by
 *     a real-device page-load run or Google Lighthouse / PageSpeed Insights lab run.
 *   - Real-device TBT is always marked as "approx." (estimated from WebView Long Tasks).
 *   - Raw backend codes (e.g. "http_error") are never shown; they map to words here.
 */
import { NOT_MEASURED, formatMs, isMeasured, summarizeSeries } from './resultScoring.js';
import { clientBillingRows } from '../../components/client/results/helpers.js';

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

// ── Google Web Vitals thresholds ───────────────────────────────────────────────

export const GOOGLE_THRESHOLDS = Object.freeze({
  lcpMs: { label: 'Largest Contentful Paint (LCP)', shortLabel: 'LCP', good: 2500, warn: 4000, goodText: '2.5 s', format: 's' },
  fcpMs: { label: 'First Contentful Paint (FCP)', shortLabel: 'FCP', good: 1800, warn: 3000, goodText: '1.8 s', format: 's' },
  tbtMs: { label: 'Total Blocking Time (TBT)', shortLabel: 'TBT', good: 200, warn: 600, goodText: '200 ms', format: 'ms' },
  cls: { label: 'Cumulative Layout Shift (CLS)', shortLabel: 'CLS', good: 0.1, warn: 0.25, goodText: '0.1', format: 'cls' },
  ttfbMs: { label: 'Server wait (TTFB)', shortLabel: 'TTFB', good: 800, warn: 1800, goodText: '800 ms', format: 'ms' },
  speedIndexMs: { label: 'Speed Index', shortLabel: 'Speed Index', good: 3400, warn: 5800, goodText: '3.4 s', format: 's' },
});

export const toneForVital = (key, value) => {
  const v = nonNegative(value);
  const t = GOOGLE_THRESHOLDS[key];
  if (v === null || !t) return 'neutral';
  if (v <= t.good) return 'good';
  if (v <= t.warn) return 'warn';
  return 'bad';
};

export const formatVital = (key, value, { approx = false } = {}) => {
  const v = nonNegative(value);
  if (v === null) return NOT_MEASURED;
  const t = GOOGLE_THRESHOLDS[key];
  const prefix = approx ? '~' : '';
  if (!t || t.format === 'ms') return `${prefix}${Math.round(v).toLocaleString('en-US')} ms`;
  if (t.format === 's') return `${prefix}${(v / 1000).toFixed(1)} s`;
  if (t.format === 'cls') return `${prefix}${Number(v.toFixed(3))}`;
  return `${prefix}${v}`;
};

export const formatBytesCompact = (bytes) => {
  const v = nonNegative(bytes);
  if (v === null) return NOT_MEASURED;
  if (v < 1024) return `${Math.round(v)} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(2)} MB`;
};

export const gradeFromScore = (score) => {
  if (!isMeasured(score) || score < 0 || score > 100) return null;
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 50) return 'C';
  if (score >= 25) return 'D';
  return 'F';
};

export const performanceArtifactPath = (taskId, artifactId) => {
  if (!/^[a-f\d]{24}$/i.test(String(taskId || '')) || !/^[a-f0-9]{32}$/.test(String(artifactId || ''))) {
    return null;
  }
  return `/tasks/${encodeURIComponent(String(taskId))}/browser-artifacts/${encodeURIComponent(String(artifactId))}`;
};

// ── Mode detection (show ONLY modes this task actually has data for) ───────────

export const detectAvailableModes = (data) => {
  const pageLoad = data?.result?.pageLoad || null;
  const cloudPerf = data?.result?.cloudPerformance || null;
  const executions = Array.isArray(data?.evidence?.executions) ? data.evidence.executions : [];
  const hasDev = Boolean(pageLoad && typeof pageLoad === 'object');
  const hasLab = Boolean(cloudPerf && typeof cloudPerf === 'object');
  const hasSocketPhases = executions.some(
    (r) => nonNegative(r?.dnsLookupMs) !== null || nonNegative(r?.tcpConnectMs) !== null || nonNegative(r?.tlsHandshakeMs) !== null
  );
  const hasNet = (!hasDev && !hasLab && executions.length > 0) || hasSocketPhases;

  const modes = [];
  if (hasDev && hasLab) modes.push({ id: 'both', label: 'Real device + Lab' });
  if (hasDev) modes.push({ id: 'dev', label: 'Real device' });
  if (hasLab) modes.push({ id: 'lab', label: 'Lab (cloud)' });
  if (hasNet) modes.push({ id: 'net', label: 'Network only' });
  return modes;
};

// ── Grade (network-only runs) ──────────────────────────────────────────────────

export const GRADE_RULES = Object.freeze([
  'F: fewer than half of requests succeeded, or the server returned a 5xx error.',
  'D: fewer than 9 in 10 requests succeeded, or the server returned a 4xx error.',
  'Otherwise graded by server wait (TTFB): A under 200 ms · B under 500 ms · C under 1000 ms · D 1000 ms or more.',
]);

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

export const resolveTtfb = (metrics = {}, executions = []) => {
  const series = summarizeSeries(Array.isArray(executions) ? executions.map((r) => r?.ttfbMs) : []);
  if (series.count >= 2) return { value: series.median, basis: 'median', samples: series.count };
  if (series.count === 1) return { value: series.min, basis: 'single', samples: 1 };
  const avg = nonNegative(metrics?.averageTtfbMs);
  return avg === null ? { value: null, basis: null, samples: 0 } : { value: avg, basis: 'average', samples: Number(metrics?.ttfbSamples) || 0 };
};

export const withMedianTtfb = (metrics = {}, executions = []) => {
  const t = resolveTtfb(metrics, executions);
  return { ...(metrics || {}), medianTtfbMs: t.basis === 'median' || t.basis === 'single' ? t.value : null };
};

// ── Verdict ────────────────────────────────────────────────────────────────────

export const isPlainEnglishConclusion = (text) =>
  typeof text === 'string'
  && text.trim().length >= 10
  && text.trim().length <= 200
  && !/[a-z]+_[a-z_]+/i.test(text)
  && !/\b(N\/A|undefined|null|NaN)\b/.test(text)
  && !/\d/.test(text);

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
    return { headline: 'The test did not complete', explanation: 'No request could be made, so there is nothing to grade. See Execution details for what happened.', tone: 'bad', usedConclusion: false };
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

export const buildBrowserVerdict = ({ mode, pageLoad, pageLoadAnalysis, cloudPerformance, locationLabel }) => {
  const devScore = pageLoadAnalysis?.estimatedScore?.score ?? null;
  const labScore = isMeasured(cloudPerformance?.performanceScore) ? cloudPerformance.performanceScore : null;
  const score = mode === 'lab' ? labScore : (devScore ?? labScore);
  const grade = gradeFromScore(score);
  const tone = grade ? GRADE_TONE[grade] : 'neutral';
  const place = locationLabel || 'the tested region';

  if (mode === 'both') {
    const devLcp = nonNegative(pageLoad?.metrics?.lcpMs);
    const labLcp = nonNegative(cloudPerformance?.metrics?.lcpMs);
    let headline = `Real-device and lab results compared from ${place}`;
    let explanation = 'Compare how the page behaves on an actual phone versus Google’s lab test.';
    if (devLcp !== null && labLcp !== null) {
      const diff = devLcp - labLcp;
      if (diff >= 500) {
        headline = `Slower for real visitors in ${place} than the lab test suggests`;
        explanation = `Main content appeared ${(diff / 1000).toFixed(1)} s later on the real device than in the cloud lab test.`;
      } else if (diff <= -500) {
        headline = `Faster on the real device in ${place} than in the lab test`;
        explanation = `Main content appeared ${(Math.abs(diff) / 1000).toFixed(1)} s sooner on the real device than in the cloud lab test.`;
      } else {
        headline = `Real-device and lab loading times are similar from ${place}`;
        explanation = 'The real phone and the cloud lab test observed closely matched main-content timing.';
      }
    }
    return { grade, score, tone, headline, explanation };
  }

  if (mode === 'dev') {
    const lcpTone = toneForVital('lcpMs', pageLoad?.metrics?.lcpMs);
    const headline = lcpTone === 'good'
      ? `Main content loaded quickly on a real device in ${place}`
      : lcpTone === 'bad'
        ? `Main content loaded slowly on a real device in ${place}`
        : `Page load measured on a real device in ${place}`;
    return {
      grade,
      score,
      tone,
      headline,
      explanation: score !== null
        ? 'Estimated score using Lighthouse’s published mobile formula from on-device timings.'
        : 'On-device browser timings were recorded, but not enough paint metrics were present for a score.',
    };
  }

  // lab
  const lcpTone = toneForVital('lcpMs', cloudPerformance?.metrics?.lcpMs);
  const strategy = cloudPerformance?.strategy ? `${cloudPerformance.strategy} ` : '';
  const headline = lcpTone === 'good'
    ? `Lab ${strategy}test loaded quickly`
    : lcpTone === 'bad'
      ? `Lab ${strategy}test loaded slowly`
      : `Lab ${strategy}test completed`;
  return {
    grade,
    score,
    tone,
    headline,
    explanation: 'Measured by Lighthouse in Google’s cloud environment.',
  };
};

// ── Lab vs real device comparison table ────────────────────────────────────────

export const buildComparisonRows = ({ pageLoad = null, cloudPerformance = null } = {}) => {
  const dev = pageLoad?.metrics || {};
  const lab = cloudPerformance?.metrics || {};
  const rows = [
    { key: 'lcpMs', lab: lab.lcpMs, dev: dev.lcpMs },
    { key: 'fcpMs', lab: lab.fcpMs, dev: dev.fcpMs },
    { key: 'tbtMs', lab: lab.tbtMs, dev: dev.tbtApproxMs, devApprox: true },
    { key: 'cls', lab: lab.cls, dev: dev.cls },
    { key: 'ttfbMs', lab: lab.ttfbMs, dev: dev.ttfbMs },
    { key: 'speedIndexMs', lab: lab.speedIndexMs, dev: null, labOnly: true },
  ];
  return rows.map((row) => {
    const meta = GOOGLE_THRESHOLDS[row.key];
    return {
      key: row.key,
      label: meta.label,
      goodText: meta.goodText,
      labDisplay: formatVital(row.key, row.lab),
      labTone: toneForVital(row.key, row.lab),
      devDisplay: row.labOnly ? 'Lab only' : formatVital(row.key, row.dev, { approx: row.devApprox }),
      devTone: row.labOnly ? 'neutral' : toneForVital(row.key, row.dev),
      devApprox: Boolean(row.devApprox && nonNegative(row.dev) !== null),
      labOnly: Boolean(row.labOnly),
    };
  });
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

/** 4 KPI tiles for single-mode Real-device (`dev`) or Lab (`lab`). */
export const buildVitalKpiTiles = ({ mode, pageLoad = null, cloudPerformance = null } = {}) => {
  const isDev = mode === 'dev';
  const m = isDev ? (pageLoad?.metrics || {}) : (cloudPerformance?.metrics || {});
  const tbtRaw = isDev ? m.tbtApproxMs : m.tbtMs;
  return [
    {
      id: 'lcp',
      label: 'LCP',
      value: nonNegative(m.lcpMs) !== null ? formatVital('lcpMs', m.lcpMs) : null,
      hint: `Good under ${GOOGLE_THRESHOLDS.lcpMs.goodText}`,
      tone: toneForVital('lcpMs', m.lcpMs),
    },
    {
      id: 'fcp',
      label: 'FCP',
      value: nonNegative(m.fcpMs) !== null ? formatVital('fcpMs', m.fcpMs) : null,
      hint: `Good under ${GOOGLE_THRESHOLDS.fcpMs.goodText}`,
      tone: toneForVital('fcpMs', m.fcpMs),
    },
    {
      id: 'tbt',
      label: 'TBT',
      value: nonNegative(tbtRaw) !== null ? formatVital('tbtMs', tbtRaw, { approx: isDev }) : null,
      hint: isDev && nonNegative(tbtRaw) !== null ? `approx. · Good under ${GOOGLE_THRESHOLDS.tbtMs.goodText}` : `Good under ${GOOGLE_THRESHOLDS.tbtMs.goodText}`,
      tone: toneForVital('tbtMs', tbtRaw),
    },
    {
      id: 'cls',
      label: 'CLS',
      value: nonNegative(m.cls) !== null ? formatVital('cls', m.cls) : null,
      hint: `Good under ${GOOGLE_THRESHOLDS.cls.goodText}`,
      tone: toneForVital('cls', m.cls),
    },
  ];
};

/** 4 KPI tiles matching the network-only mock-up: Result, TTFB, Response time, Consistency. */
export const buildNetworkOnlyKpiTiles = ({ metrics = {}, httpStatus = null, executions = [], summaryTimingOnly = false } = {}) => {
  const m = metrics || {};
  const recorded = Number.isInteger(m.recordedExecutions) ? m.recordedExecutions : 0;
  const status = isMeasured(httpStatus) && httpStatus > 0 ? httpStatus : null;
  const failure = topFailure(m.failureBreakdown);
  const ttfb = resolveTtfb(m, executions);
  const samples = Number.isInteger(m.latencySamples) ? m.latencySamples : 0;
  const responseMs = samples >= 2 ? nonNegative(m.medianLatencyMs) : nonNegative(m.averageLatencyMs);
  const consistency = isMeasured(m.consistencyScorePercent) ? m.consistencyScorePercent : null;

  const baseTtfbHint = ttfb.value === null
    ? 'Not recorded on this run'
    : ttfb.basis === 'median'
      ? `Median of ${ttfb.samples}`
      : ttfb.basis === 'single'
        ? 'Single request'
        : 'Average';
  const ttfbHint = summaryTimingOnly
    ? `${baseTtfbHint} · summary timing only`
    : baseTtfbHint;

  return [
    {
      id: 'result',
      label: 'Result',
      value: recorded <= 0 ? null : status !== null ? `HTTP ${status}` : 'No response',
      hint: recorded <= 0
        ? 'No request recorded'
        : Number.isInteger(m.successfulExecutions)
          ? `${m.successfulExecutions} of ${plural(recorded, 'request')} succeeded`
          : (failure ? failure.title : describeHttpStatus(status)),
      tone: recorded <= 0 ? 'neutral' : status !== null && status < 400 ? 'good' : 'bad',
    },
    {
      id: 'ttfb',
      label: 'Server wait (TTFB)',
      value: ttfb.value !== null ? formatMs(ttfb.value) : null,
      hint: ttfbHint,
      tone: toneForVital('ttfbMs', ttfb.value),
    },
    {
      id: 'response',
      label: 'Response time',
      value: responseMs !== null ? formatMs(responseMs) : null,
      hint: samples >= 2 ? `Median of ${samples}` : samples === 1 ? 'Single request' : 'No completed request',
      tone: 'neutral',
    },
    {
      id: 'consistency',
      label: 'Consistency',
      value: consistency !== null ? `${consistency}%` : null,
      hint: consistency === null ? 'Needs 2+ requests' : consistency >= 80 ? 'Low variation' : consistency >= 60 ? 'Moderate variation' : 'High variation',
      tone: consistency === null ? 'neutral' : consistency >= 80 ? 'good' : consistency >= 60 ? 'warn' : 'bad',
    },
  ];
};

// ── Resource breakdown StackedBar ──────────────────────────────────────────────

const RESOURCE_META = [
  { key: 'image', label: 'Images', color: 'var(--ps-purple)' },
  { key: 'script', label: 'JS', color: 'var(--ps-amber)' },
  { key: 'stylesheet', label: 'CSS', color: 'var(--ps-cyan)' },
  { key: 'font', label: 'Fonts', color: 'color-mix(in srgb, var(--ps-cyan) 55%, var(--ps-purple))' },
  { key: 'document', label: 'HTML', color: 'var(--ps-emerald)' },
  { key: 'other', label: 'Other', color: 'var(--ps-text-muted)' },
];

const normalizeResourceTypeKey = (raw) => {
  const s = String(raw || '').toLowerCase();
  if (s === 'image') return 'image';
  if (s === 'script') return 'script';
  if (s === 'stylesheet') return 'stylesheet';
  if (s === 'font') return 'font';
  if (s === 'document') return 'document';
  return 'other';
};

export const buildResourceSegments = ({ mode, pageLoad = null, cloudPerformance = null } = {}) => {
  const buckets = new Map();
  let totalBytes = null;
  let totalRequests = null;

  const useDev = (mode === 'dev' || mode === 'both') && pageLoad?.resourceSummary?.byType;
  if (useDev) {
    for (const [rawType, entry] of Object.entries(pageLoad.resourceSummary.byType)) {
      const k = normalizeResourceTypeKey(rawType);
      const b = nonNegative(entry?.bytes);
      if (b !== null) buckets.set(k, (buckets.get(k) || 0) + b);
    }
    totalBytes = nonNegative(pageLoad.totalBytes);
    totalRequests = nonNegative(pageLoad.totalRequests);
  } else if (Array.isArray(cloudPerformance?.resourceSummary) && cloudPerformance.resourceSummary.length > 0) {
    for (const row of cloudPerformance.resourceSummary) {
      const k = normalizeResourceTypeKey(row?.resourceType);
      const b = nonNegative(row?.transferSize);
      if (b !== null) buckets.set(k, (buckets.get(k) || 0) + b);
    }
    totalBytes = nonNegative(cloudPerformance.totalBytes);
    totalRequests = nonNegative(cloudPerformance.totalRequests);
  }

  const segments = RESOURCE_META
    .map((m) => ({ key: m.key, label: m.label, value: buckets.has(m.key) ? buckets.get(m.key) : null, color: m.color }))
    .filter((s) => s.value !== null && s.value > 0);
  return { segments, totalBytes, totalRequests };
};

// ── Filmstrip ──────────────────────────────────────────────────────────────────

const nearestFrameIndex = (frames, targetMs) => {
  if (!isMeasured(targetMs) || !frames.length) return -1;
  let best = -1;
  let bestDist = Infinity;
  frames.forEach((f, idx) => {
    if (!isMeasured(f.timingMs)) return;
    const dist = Math.abs(f.timingMs - targetMs);
    if (dist < bestDist) {
      bestDist = dist;
      best = idx;
    }
  });
  return best;
};

export const buildFilmstripFrames = ({ mode, pageLoad = null, cloudPerformance = null } = {}) => {
  const useDev = (mode === 'dev' || mode === 'both') && Array.isArray(pageLoad?.filmstrip) && pageLoad.filmstrip.length > 0;
  const source = useDev ? 'dev' : (Array.isArray(cloudPerformance?.filmstrip) && cloudPerformance.filmstrip.length > 0 ? 'lab' : null);
  if (!source) return { source: null, sourceLabel: null, frames: [] };

  const raw = source === 'dev' ? pageLoad.filmstrip : cloudPerformance.filmstrip;
  const metrics = source === 'dev' ? (pageLoad.metrics || {}) : (cloudPerformance.metrics || {});
  const frames = raw.map((f, idx) => ({
    key: f.artifactId || `frame-${idx}`,
    timingMs: nonNegative(f.timingMs),
    dataUri: typeof f.data === 'string' ? f.data : null,
    artifactId: typeof f.artifactId === 'string' ? f.artifactId : null,
    contentType: f.contentType || null,
    sizeBytes: nonNegative(f.sizeBytes),
    milestones: [],
  }));

  const fcpIdx = nearestFrameIndex(frames, metrics.fcpMs);
  const lcpIdx = nearestFrameIndex(frames, metrics.lcpMs);
  const loadIdx = nearestFrameIndex(frames, source === 'dev' ? metrics.loadMs : metrics.ttiMs);
  if (fcpIdx >= 0) frames[fcpIdx].milestones.push('FCP');
  if (lcpIdx >= 0) frames[lcpIdx].milestones.push('LCP');
  if (loadIdx >= 0) frames[loadIdx].milestones.push('loaded');

  const annotated = frames.map((f) => {
    const timeText = f.timingMs !== null ? `${(f.timingMs / 1000).toFixed(1)} s` : null;
    const msText = f.milestones.join(' · ');
    return {
      ...f,
      label: [timeText, msText].filter(Boolean).join(' · ') || 'Frame',
    };
  });

  return {
    source,
    sourceLabel: source === 'dev' ? 'Real device' : 'Lab',
    frames: annotated,
  };
};

// ── Findings: rule-based + backend analysis, merged and de-duplicated ─────────

export const FINDING_RULES = Object.freeze({ slowTtfbMs: 600, verySlowTtfbMs: 1200, slowTlsMs: 300, lowConsistencyPercent: 75 });
const SEVERITY_RANK = { HIGH: 0, MEDIUM: 1, LOW: 2 };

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
    if (cause && items.some((i) => i.cause === cause)) continue;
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

const normSev = (s) => {
  const up = String(s || '').toUpperCase();
  if (up === 'HIGH' || up === 'CRITICAL') return 'high';
  if (up === 'MED' || up === 'MEDIUM' || up === 'MODERATE') return 'medium';
  return 'low';
};

/** Unified IssueList items across Lab, Real-device, and Network-only modes. */
export const buildUnifiedIssues = ({
  mode,
  pageLoadAnalysis = null,
  cloudPerformance = null,
  metrics = {},
  httpStatus = null,
  executions = [],
  performanceAnalysis = null,
} = {}) => {
  if (mode === 'net') {
    return buildPerformanceFindings({ metrics, httpStatus, executions, performanceAnalysis }).map((f) => ({
      id: f.cause,
      severity: normSev(f.severity),
      title: f.title,
      tags: f.cause === 'slow-server' ? ['TTFB'] : f.cause === 'slow-tls' ? ['TLS'] : [],
      observed: f.observed,
      fix: f.fix,
    }));
  }

  const issues = [];
  const seen = new Set();

  if (mode === 'both' || mode === 'lab') {
    const labAudits = [
      ...(Array.isArray(cloudPerformance?.opportunities) ? cloudPerformance.opportunities : []),
      ...(Array.isArray(cloudPerformance?.diagnostics) ? cloudPerformance.diagnostics : []),
    ];
    for (const a of labAudits) {
      if (!a?.id || seen.has(`lab:${a.id}`)) continue;
      seen.add(`lab:${a.id}`);
      const tags = [...(Array.isArray(a.metricsAffected) ? a.metricsAffected : [])];
      if (mode === 'both') tags.push('Lab');
      const obsParts = [];
      if (a.displayValue) obsParts.push(a.displayValue);
      if (nonNegative(a.savingsMs) > 0) obsParts.push(`potential savings ~${Math.round(a.savingsMs)} ms`);
      issues.push({
        id: `lab:${a.id}`,
        severity: normSev(a.severity),
        title: a.title || 'Performance opportunity',
        tags,
        observed: obsParts.join(' · ') || null,
        fix: typeof a.description === 'string' ? a.description.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim() : null,
      });
    }
  }

  if (mode === 'both' || mode === 'dev') {
    const checks = Array.isArray(pageLoadAnalysis?.checks) ? pageLoadAnalysis.checks : [];
    for (const c of checks) {
      if (c?.status !== 'fail' || seen.has(`dev:${c.id}`)) continue;
      seen.add(`dev:${c.id}`);
      issues.push({
        id: `dev:${c.id}`,
        severity: normSev(c.severity),
        title: c.title || 'Page check failed',
        tags: ['Structure', ...(mode === 'both' ? ['Real device'] : [])],
        observed: c.observed || null,
        fix: c.fix || null,
      });
    }
  }

  return issues;
};

// ── Waterfall & Details ────────────────────────────────────────────────────────

const shortReqName = (url) => {
  if (!url || typeof url !== 'string') return 'Unknown resource';
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean).pop();
    return seg ? `${seg}${u.search ? '?…' : ''}` : u.hostname;
  } catch {
    return url.slice(0, 48);
  }
};

export const buildWaterfallRows = ({ mode, pageLoad = null, cloudPerformance = null } = {}) => {
  const useDev = (mode === 'dev' || mode === 'both') && Array.isArray(pageLoad?.requests) && pageLoad.requests.length > 0;
  const raw = useDev
    ? pageLoad.requests
    : (Array.isArray(cloudPerformance?.requests) ? cloudPerformance.requests : []);

  if (!raw.length) return { rows: [], maxEndMs: null, source: null };

  const rawStart = raw
    .map((r) => nonNegative(useDev ? r.startMs : r.startTimeMs))
    .filter((v) => v !== null);
  const origin = rawStart.length ? Math.min(...rawStart) : 0;

  let maxEndMs = 0;
  const rows = raw.map((r, idx) => {
    const s = nonNegative(useDev ? r.startMs : r.startTimeMs);
    const e = nonNegative(useDev ? r.endMs : r.endTimeMs);
    const startRel = s !== null ? Math.max(0, s - origin) : null;
    const endRel = e !== null ? Math.max(0, e - origin) : null;
    const durationMs = startRel !== null && endRel !== null && endRel >= startRel ? Math.round(endRel - startRel) : null;
    if (endRel !== null && endRel > maxEndMs) maxEndMs = endRel;
    return {
      id: `${idx}-${r.url || ''}`,
      name: shortReqName(r.url),
      url: r.url || '',
      resourceType: String(r.resourceType || 'other').toLowerCase(),
      statusCode: isMeasured(r.statusCode) ? r.statusCode : null,
      bytes: nonNegative(useDev ? r.encodedBytes : r.transferSize),
      startMs: startRel !== null ? Math.round(startRel) : null,
      durationMs,
      fromCache: r.fromCache === true,
      blocked: r.blocked === true,
      reason: r.reason || null,
    };
  });

  const rawEnd = raw
    .map((r) => nonNegative(useDev ? r.endMs : r.endTimeMs))
    .filter((v) => v !== null);
  const absMaxEnd = rawEnd.length ? Math.max(...rawEnd) : null;

  return { rows, maxEndMs: absMaxEnd !== null && absMaxEnd > 0 ? absMaxEnd : (maxEndMs > 0 ? maxEndMs : null), source: useDev ? 'dev' : 'lab' };
};

// ── Network timing phases ──────────────────────────────────────────────────────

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

export const buildTimingStackSegments = (metrics = {}) => {
  const { timings, measuredCount, rawTtfbMeasured } = derivePerformanceTimings(metrics);
  const segments = [
    { key: 'dns', label: 'DNS', value: timings.dns, color: 'var(--ps-text-muted)' },
    { key: 'tcp', label: 'TCP', value: timings.tcp, color: 'var(--ps-cyan)' },
    { key: 'tls', label: 'TLS', value: timings.tls, color: 'var(--ps-purple)' },
    { key: 'ttfb', label: 'Server wait', value: timings.ttfb, color: 'var(--ps-accent-rose)' },
    { key: 'download', label: 'Download', value: timings.download, color: 'var(--ps-emerald)' },
  ];
  return { segments, measuredCount, rawTtfbMeasured };
};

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

export const buildRealNetworkBars = (groupComparison) => {
  const cmp = buildRegionComparison(groupComparison);
  if (!cmp) return null;
  return cmp.rows.map((r) => ({
    key: r.taskId,
    label: r.displayRegion || 'Unknown',
    value: nonNegative(r.averageLatencyMs),
    display: r.latencyLabel,
    tone: r.isFastest ? 'good' : r.isSlowest ? 'bad' : 'warn',
  }));
};

// ── Chips & limits line ────────────────────────────────────────────────────────

export const formatDeviceChip = (pageLoad, exitCountry) => {
  const d = pageLoad?.device || {};
  const parts = [
    d.model || null,
    d.androidVersion ? `Android ${d.androidVersion}` : null,
    d.networkType ? (d.networkType === 'wifi' ? 'Wi-Fi' : d.networkType) : null,
    exitCountry || null,
  ].filter(Boolean);
  return parts.length ? `Real device: ${parts.join(' · ')}` : null;
};

export const formatLabChip = (cloudPerformance) => {
  if (!cloudPerformance) return null;
  const parts = [
    cloudPerformance.lighthouseVersion ? `Lighthouse ${cloudPerformance.lighthouseVersion}` : 'Lighthouse',
    'Google cloud',
    cloudPerformance.strategy || null,
  ].filter(Boolean);
  return `Lab: ${parts.join(' · ')}`;
};

export const buildPerformanceLimitsLine = ({ mode, executionSource = 'node' } = {}) => {
  if (mode === 'both' || mode === 'dev') {
    return "Real-device numbers are measured in the phone's browser over the node's own connection. TBT is approximate, and Speed Index needs the lab test. The score is estimated with Lighthouse's published formula.";
  }
  if (mode === 'lab') {
    return "Lab numbers come from Lighthouse in Google's cloud environment and may differ from real visitor devices and mobile networks.";
  }
  return executionSource === 'node'
    ? "Measures HTTP/socket timings from a real Android node — does not measure browser rendering or Core Web Vitals (LCP/CLS/INP)."
    : "Measures server and network HTTP/socket timings — does not measure browser rendering or Core Web Vitals (LCP/CLS/INP).";
};

// ── Evidence: device label & client billing ────────────────────────────────────

export const describeDevice = ({ executionSource = 'node', providerIdentity = null } = {}) => {
  if (executionSource === 'cloud') return 'NetShare Cloud server';
  if (executionSource === 'external') return providerIdentity ? `External probe (${providerIdentity})` : 'External probe';
  return 'Android device';
};

export const filterClientBillingTransactions = (transactions) => clientBillingRows(transactions);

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

export function derivePerformanceContext(data) {
  const task = data?.task || {};
  const evidence = data?.evidence || {};
  const metrics = evidence.metrics || {};
  const executions = Array.isArray(evidence.executions) ? evidence.executions : [];
  const httpStatus = isMeasured(evidence.httpStatus) ? evidence.httpStatus : null;
  const attribution = data?.regionAttribution || {};
  const requestedRegion = attribution.requestedRegion || task.targetRegion || null;
  const exitCountry = evidence.observedExitCountry && evidence.observedExitCountry !== 'Unknown'
    ? evidence.observedExitCountry
    : attribution.verifiedExitRegion || null;
  const executionSource = evidence.executionSource || data?.result?.executionSource || task.executionSource || 'node';
  const device = describeDevice({ executionSource, providerIdentity: data?.result?.providerIdentity || task.externalProvider || null });
  const isNode = executionSource === 'node';
  const locationLabel = executionSource === 'cloud'
    ? 'NetShare Cloud'
    : executionSource === 'external'
      ? 'an external probe'
      : exitCountry || requestedRegion || null;
  return {
    task,
    evidence,
    metrics,
    executions,
    httpStatus,
    requestedRegion,
    exitCountry: isNode ? exitCountry : null,
    exitCountryCode: isNode ? evidence.observedExitCountryCode || null : null,
    device,
    executionSource,
    locationLabel,
    testedFrom: isNode ? `${locationLabel || 'an unverified location'} · ${device}` : device,
    pageLoad: data?.result?.pageLoad || null,
    cloudPerformance: data?.result?.cloudPerformance || null,
    pageLoadAnalysis: data?.pageLoadAnalysis || null,
    performanceHistory: Array.isArray(data?.performanceHistory) ? data.performanceHistory : [],
  };
}

export const PERFORMANCE_TABS = [
  { id: 'report', label: 'Report' },
  { id: 'details', label: 'Details' },
  { id: 'history', label: 'History' },
  { id: 'evidence', label: 'Evidence' },
];

// ── Compatibility aliases & unified helpers for PerformanceTaskReport.jsx ────

const VITAL_KEY_MAP = { lcp: 'lcpMs', fcp: 'fcpMs', tbt: 'tbtMs', cls: 'cls', ttfb: 'ttfbMs', speedIndex: 'speedIndexMs' };

export const toneForWebVital = (key, value) => toneForVital(VITAL_KEY_MAP[key] || key, value);

export const formatWebVital = (key, value, options) => formatVital(VITAL_KEY_MAP[key] || key, value, options);

export const availablePerformanceModes = (data) => {
  const pageLoad = data?.result?.pageLoad || null;
  const cloudPerf = data?.result?.cloudPerformance || null;
  const executions = Array.isArray(data?.evidence?.executions) ? data.evidence.executions : [];
  const hasDev = Boolean(pageLoad && typeof pageLoad === 'object');
  const hasLab = Boolean(cloudPerf && typeof cloudPerf === 'object');
  const hasNet = executions.length > 0;
  const modes = [];
  if (hasDev && hasLab) modes.push({ id: 'both', label: 'Real device + Lab' });
  if (hasDev) modes.push({ id: 'dev', label: 'Real device' });
  if (hasLab) modes.push({ id: 'lab', label: 'Lab (cloud)' });
  if (hasNet) modes.push({ id: 'net', label: 'Network only' });
  return modes;
};

export const buildLabVsDeviceRows = ({ pageLoad = null, cloudPerformance = null } = {}) =>
  buildComparisonRows({ pageLoad, cloudPerformance }).map((row) => ({
    ...row,
    id: row.key.replace(/Ms$/, ''),
  }));

export const buildVitalKpiItems = (args) => buildVitalKpiTiles(args);

export const buildNetworkKpiItems = (args) => buildNetworkOnlyKpiTiles(args);

export const buildPerformanceIssues = (args) => buildUnifiedIssues(args);

export const buildDeviceChip = (pageLoad, exitCountry) => formatDeviceChip(pageLoad, exitCountry);

export const buildLabChip = (cloudPerformance) => formatLabChip(cloudPerformance);

export const buildPerformanceScopeNote = ({ mode, executionSource = 'node' } = {}) => {
  if (mode === 'net') {
    return executionSource === 'node'
      ? 'Network-only measurement from a real Android node — does not measure browser rendering or Core Web Vitals.'
      : 'Network-only HTTP/socket measurement — does not measure browser rendering or Core Web Vitals.';
  }
  return buildPerformanceLimitsLine({ mode, executionSource });
};
