/**
 * Pure helpers for the shared result components (no React, no fetching).
 * Every helper treats null / undefined / non-finite numbers as "not measured":
 * they are skipped or labelled, never turned into 0.
 */

export const NOT_MEASURED = 'Not measured';

export const isNum = (value) => typeof value === 'number' && Number.isFinite(value);

// ── Formatting ────────────────────────────────────────────────────────────────

export const formatNumber = (value, { decimals = 0, unit = '' } = {}) => {
  if (!isNum(value)) return NOT_MEASURED;
  const text = value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return unit ? `${text} ${unit}` : text;
};

export const formatDuration = (ms) => {
  if (!isNum(ms) || ms < 0) return NOT_MEASURED;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
};

export const formatBytes = (bytes) => {
  if (!isNum(bytes) || bytes < 0) return NOT_MEASURED;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export const formatPercent = (value, decimals = 0) =>
  (isNum(value) ? `${value.toFixed(decimals)}%` : NOT_MEASURED);

// ── Tone ──────────────────────────────────────────────────────────────────────

const STATUS_TONE = { pass: 'good', warn: 'warn', fail: 'bad', check_error: 'neutral', unknown: 'neutral' };

export const normalizeStatus = (status) => {
  const s = String(status || '').toLowerCase();
  if (['pass', 'passed', 'ok', 'good', 'success', 'up'].includes(s)) return 'pass';
  if (['warn', 'warning', 'review', 'degraded'].includes(s)) return 'warn';
  if (['fail', 'failed', 'error', 'bad', 'down'].includes(s)) return 'fail';
  // The check itself could not run. It says nothing about the target.
  if (s === 'check_error') return 'check_error';
  return 'unknown';
};

export const toneForStatus = (status) => STATUS_TONE[normalizeStatus(status)];

/** Severity scale shared by IssueList: high/critical first, unknown last. */
export const SEVERITY_ORDER = Object.freeze(['critical', 'high', 'serious', 'medium', 'moderate', 'low', 'minor', 'info']);

export const normalizeSeverity = (severity) => {
  const s = String(severity || '').toLowerCase();
  if (s === 'med') return 'medium';
  return SEVERITY_ORDER.includes(s) ? s : 'unknown';
};

export const toneForSeverity = (severity) => {
  const s = normalizeSeverity(severity);
  if (['critical', 'high', 'serious'].includes(s)) return 'bad';
  if (['medium', 'moderate'].includes(s)) return 'warn';
  return 'neutral';
};

/** Tone for a 0–100 score: 90+ good, 50–89 warn, <50 bad. */
export const toneForScore = (score) => {
  if (!isNum(score) || score < 0 || score > 100) return 'neutral';
  if (score >= 90) return 'good';
  if (score >= 50) return 'warn';
  return 'bad';
};

// ── Sorting ───────────────────────────────────────────────────────────────────

const STATUS_RANK = { fail: 0, warn: 1, unknown: 2, pass: 3 };

/** Checks with failures first, then warnings, not measured, passes; stable within a group. */
export const sortChecksFailedFirst = (checks) =>
  (Array.isArray(checks) ? checks : [])
    .filter((c) => c && typeof c === 'object')
    .map((check, index) => ({ check, index }))
    .sort((a, b) => STATUS_RANK[normalizeStatus(a.check.status)] - STATUS_RANK[normalizeStatus(b.check.status)] || a.index - b.index)
    .map(({ check }) => check);

/** Issues ordered by severity (most severe first); unknown severities last; stable. */
export const sortIssues = (issues) => {
  const rank = (issue) => {
    const s = normalizeSeverity(issue?.severity);
    return s === 'unknown' ? SEVERITY_ORDER.length : SEVERITY_ORDER.indexOf(s);
  };
  return (Array.isArray(issues) ? issues : [])
    .filter((i) => i && typeof i === 'object')
    .map((issue, index) => ({ issue, index }))
    .sort((a, b) => rank(a.issue) - rank(b.issue) || a.index - b.index)
    .map(({ issue }) => issue);
};

// ── Chart geometry ────────────────────────────────────────────────────────────

/** Stacked bar: drops non-numeric / negative segments and returns their share of the measured total. */
export const stackedSegments = (segments) => {
  const list = Array.isArray(segments) ? segments : [];
  const measured = list.filter((s) => s && isNum(s.value) && s.value >= 0);
  const total = measured.reduce((sum, s) => sum + s.value, 0);
  return {
    total: measured.length ? total : null,
    segments: measured.map((s) => ({ ...s, percent: total > 0 ? (s.value / total) * 100 : 0 })),
    skipped: list.filter((s) => s && !(isNum(s.value) && s.value >= 0)).map((s) => s.label),
  };
};

/** Horizontal bars: width relative to the largest measured value; unmeasured rows get width null. */
export const hbarRows = (rows, { max = null } = {}) => {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object');
  const values = list.map((r) => r.value).filter((v) => isNum(v) && v >= 0);
  const scale = isNum(max) && max > 0 ? max : Math.max(0, ...values);
  return list.map((row) => ({
    ...row,
    width: isNum(row.value) && row.value >= 0 && scale > 0 ? Math.min(100, (row.value / scale) * 100) : null,
  }));
};

/**
 * Line chart geometry. Values that are not numbers break the line (a gap), so a
 * missing sample is never drawn as 0. Returns SVG path strings per continuous run.
 */
export const linePaths = (values, { width = 600, height = 160, padding = 8, min = null, max = null } = {}) => {
  const list = Array.isArray(values) ? values : [];
  const measured = list.filter(isNum);
  if (!measured.length) return { paths: [], points: [], min: null, max: null };
  const lo = isNum(min) ? min : Math.min(...measured);
  const hi = isNum(max) ? max : Math.max(...measured);
  const span = hi - lo || 1;
  const step = list.length > 1 ? (width - padding * 2) / (list.length - 1) : 0;
  const points = [];
  const paths = [];
  let current = [];
  list.forEach((value, index) => {
    if (!isNum(value)) {
      if (current.length) paths.push(current);
      current = [];
      return;
    }
    const x = padding + step * index;
    // A price that never moved is a line through the middle, not one stuck to the bottom edge.
    const y = hi === lo ? height / 2 : height - padding - ((value - lo) / span) * (height - padding * 2);
    const point = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, value, index };
    points.push(point);
    current.push(point);
  });
  if (current.length) paths.push(current);
  return {
    paths: paths.map((run) => run.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ')),
    points,
    min: lo,
    max: hi,
  };
};

/**
 * Several lines on one shared y-scale. Each item: { id, label, values, color? }.
 * Missing values stay gaps, and a series without any number keeps an empty path list.
 */
export const multiLinePaths = (series, options = {}) => {
  const list = (Array.isArray(series) ? series : []).filter((s) => s && typeof s === 'object');
  const measured = list.flatMap((s) => (Array.isArray(s.values) ? s.values.filter(isNum) : []));
  if (!measured.length) return { series: [], min: null, max: null, pointCount: 0 };
  const min = Math.min(...measured);
  const max = Math.max(...measured);
  return {
    series: list.map((s, index) => {
      const { paths, points } = linePaths(s.values, { ...options, min, max });
      return { id: s.id ?? index, label: s.label || `Series ${index + 1}`, color: s.color || null, paths, points };
    }),
    min,
    max,
    pointCount: measured.length,
  };
};

// ── Relative time ─────────────────────────────────────────────────────────────

const relativeUnit = (ms) => {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
};

/** "5 min ago", "3 h ago"; null when there is no valid time. */
export const formatTimeAgo = (value, now = Date.now()) => {
  const at = value == null ? NaN : new Date(value).getTime();
  if (!Number.isFinite(at)) return null;
  const text = relativeUnit(Math.max(0, now - at));
  return text ? `${text} ago` : 'just now';
};

/** "in 12 min"; "due now" once the time has passed; null when there is no valid time. */
export const formatTimeUntil = (value, now = Date.now()) => {
  const at = value == null ? NaN : new Date(value).getTime();
  if (!Number.isFinite(at)) return null;
  const text = at > now ? relativeUnit(at - now) : null;
  return text ? `in ${text}` : 'due now';
};

// ── Billing privacy ───────────────────────────────────────────────────────────

/**
 * Only the client's own wallet entries for a task. CreditTransaction.category tells
 * whose ledger line it is: task_charge / refund / reconciliation_adjustment belong
 * to the paying client; node_reward, platform_commission, withdrawal, topup and
 * marketplace rows never do. Legacy 'other' rows are kept only when they don't
 * describe a reward or revenue share. When rows carry userId and clientUserId is
 * given, rows of any other wallet are dropped too.
 */
const CLIENT_BILLING_CATEGORIES = new Set(['task_charge', 'refund', 'reconciliation_adjustment']);
const NON_CLIENT_DESCRIPTION = /reward|payout|commission|revenue share|node share|withdraw|earn|\b70\s*%|\b30\s*%/i;

export const clientBillingRows = (transactions, { clientUserId = null } = {}) =>
  (Array.isArray(transactions) ? transactions : []).filter((tx) => {
    if (!tx || typeof tx !== 'object' || !isNum(tx.amount) || !['debit', 'credit'].includes(tx.type)) return false;
    if (clientUserId && tx.userId != null && String(tx.userId) !== String(clientUserId)) return false;
    const category = tx.category || 'other';
    if (CLIENT_BILLING_CATEGORIES.has(category)) return true;
    if (category === 'other') return !NON_CLIENT_DESCRIPTION.test(String(tx.description || ''));
    return false;
  });
