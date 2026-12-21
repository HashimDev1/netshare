/**
 * Pure result-scoring helpers shared by components/client/results/*.
 * No React, no I/O: safe to unit test with node:test.
 *
 * Honesty rules enforced here:
 *   - A value is "measured" only when it is a finite number. null / undefined /
 *     NaN / strings are never coerced to 0; formatters return NOT_MEASURED.
 *   - Unknown check statuses stay "unknown" and are excluded from pass rates.
 *   - Nothing is interpolated or estimated: missing timing phases are listed as
 *     not measured instead of being filled.
 */

export const NOT_MEASURED = 'Not measured';

export const isMeasured = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Formats a duration in milliseconds. Negative or non-numeric input is treated as
 * not measured (a negative duration is never a real observation).
 *   0.4 -> "0.4 ms", 12.6 -> "13 ms", 1534 -> "1.53 s"
 */
export const formatMs = (value) => {
  if (!isMeasured(value) || value < 0) return NOT_MEASURED;
  if (value >= 1000) return `${Number((value / 1000).toFixed(2))} s`;
  if (value < 10) return `${Number(value.toFixed(1))} ms`;
  return `${Math.round(value)} ms`;
};

// ── Checks ────────────────────────────────────────────────────────────────────

export const CHECK_STATUSES = Object.freeze(['fail', 'warn', 'pass', 'unknown']);
const CHECK_RANK = { fail: 0, warn: 1, pass: 2, unknown: 3 };

export const normalizeCheckStatus = (status) =>
  (CHECK_STATUSES.includes(status) ? status : 'unknown');

/** Fail first, then warn, then pass, then unknown. Stable; does not mutate input. */
export const sortChecks = (checks) => {
  if (!Array.isArray(checks)) return [];
  return checks
    .map((check, index) => ({ check, index }))
    .sort((a, b) => (CHECK_RANK[normalizeCheckStatus(a.check?.status)]
      - CHECK_RANK[normalizeCheckStatus(b.check?.status)]) || a.index - b.index)
    .map(({ check }) => check);
};

/**
 * Counts checks by status. `evaluated` excludes unknown checks, and passPercent is
 * passed / evaluated (rounded), or null when nothing was evaluated: an unmeasured
 * check is neither a pass nor a failure.
 */
export const summarizeChecks = (checks) => {
  const summary = { total: 0, passed: 0, warned: 0, failed: 0, unknown: 0, evaluated: 0, passPercent: null };
  if (!Array.isArray(checks)) return summary;
  for (const check of checks) {
    const status = normalizeCheckStatus(check?.status);
    summary.total += 1;
    if (status === 'pass') summary.passed += 1;
    else if (status === 'warn') summary.warned += 1;
    else if (status === 'fail') summary.failed += 1;
    else summary.unknown += 1;
  }
  summary.evaluated = summary.total - summary.unknown;
  summary.passPercent = summary.evaluated > 0
    ? Math.round((summary.passed / summary.evaluated) * 100)
    : null;
  return summary;
};

/** bad if any check failed, warn if any warned, good if all evaluated passed, else neutral. */
export const toneFromChecks = (checks) => {
  const s = summarizeChecks(checks);
  if (s.failed > 0) return 'bad';
  if (s.warned > 0) return 'warn';
  if (s.passed > 0) return 'good';
  return 'neutral';
};

// ── Scores & grades ───────────────────────────────────────────────────────────

/** Returns an A–F grade (optionally with +/-, or the typographic minus U+2212) in upper case, or null. */
export const normalizeGrade = (value) => {
  if (typeof value !== 'string') return null;
  const grade = value.trim().toUpperCase().replace(/\u2212/g, '-');
  return /^[ABCDF][+-]?$/.test(grade) ? grade : null;
};

/** A score is valid only as a finite number within 0–100. */
export const normalizeScore = (value) => (isMeasured(value) && value >= 0 && value <= 100 ? value : null);

export const toneFromGrade = (value) => {
  const grade = normalizeGrade(value);
  if (!grade) return 'neutral';
  if (grade[0] === 'A' || grade[0] === 'B') return 'good';
  if (grade[0] === 'C') return 'warn';
  return 'bad';
};

/** 90–100 good, 50–89 warn, 0–49 bad (common audit-score bands); invalid -> neutral. */
export const toneFromScore = (value) => {
  const score = normalizeScore(value);
  if (score === null) return 'neutral';
  if (score >= 90) return 'good';
  if (score >= 50) return 'warn';
  return 'bad';
};

// ── Series ────────────────────────────────────────────────────────────────────

/** median / min / max over finite numbers only; nulls are dropped, never zeroed. */
export const summarizeSeries = (values) => {
  const nums = Array.isArray(values) ? values.filter(isMeasured).sort((a, b) => a - b) : [];
  if (!nums.length) return { count: 0, median: null, min: null, max: null };
  const mid = Math.floor(nums.length / 2);
  const median = nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return { count: nums.length, median, min: nums[0], max: nums[nums.length - 1] };
};

// ── Timing phases ─────────────────────────────────────────────────────────────

export const TIMING_PHASES = Object.freeze([
  { key: 'dns', label: 'DNS lookup' },
  { key: 'tcp', label: 'TCP connect' },
  { key: 'tls', label: 'TLS handshake' },
  { key: 'ttfb', label: 'TTFB / server wait' },
  { key: 'download', label: 'Content download' },
]);

/**
 * Splits phase timings into measured segments (with share of the measured sum)
 * and the labels of phases that were not measured. Gaps are never filled.
 * @param {{dns?, tcp?, tls?, ttfb?, download?}} timings values in ms
 */
export const buildTimingSegments = (timings = {}) => {
  const source = timings && typeof timings === 'object' ? timings : {};
  const measured = [];
  const notMeasured = [];
  for (const phase of TIMING_PHASES) {
    const ms = source[phase.key];
    if (isMeasured(ms) && ms >= 0) measured.push({ ...phase, ms });
    else notMeasured.push(phase.label);
  }
  const totalMs = measured.reduce((sum, seg) => sum + seg.ms, 0);
  return {
    segments: measured.map((seg) => ({ ...seg, percent: totalMs > 0 ? (seg.ms / totalMs) * 100 : 0 })),
    notMeasured,
    totalMs: measured.length ? totalMs : null,
  };
};

// ── Findings ──────────────────────────────────────────────────────────────────

export const SEVERITY_ORDER = Object.freeze(['critical', 'serious', 'moderate', 'minor', 'info']);

/** Known severities pass through (case-insensitive); anything else is 'unclassified', never guessed. */
export const normalizeSeverity = (severity) => {
  const value = typeof severity === 'string' ? severity.trim().toLowerCase() : '';
  return SEVERITY_ORDER.includes(value) ? value : 'unclassified';
};

/** Groups findings by severity in SEVERITY_ORDER (+ 'unclassified' last); empty groups omitted. */
export const groupFindings = (findings) => {
  const groups = new Map([...SEVERITY_ORDER, 'unclassified'].map((s) => [s, []]));
  for (const finding of Array.isArray(findings) ? findings : []) {
    if (finding && typeof finding === 'object') groups.get(normalizeSeverity(finding.severity)).push(finding);
  }
  return [...groups.entries()]
    .filter(([, items]) => items.length > 0)
    .map(([severity, items]) => ({ severity, items }));
};
