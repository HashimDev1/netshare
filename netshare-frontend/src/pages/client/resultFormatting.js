export const displayMetric = (value, unit = '') => typeof value === 'number' && Number.isFinite(value)
  ? `${Number(value.toFixed(2)).toLocaleString()}${unit ? ` ${unit}` : ''}` : 'Not recorded';
export const displayDate = value => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString() : 'Not recorded';
export const serviceLabel = value => ({ accessibility_testing: 'Accessibility', performance_testing: 'Performance',
  REGIONAL_UPTIME_MONITOR: 'Regional uptime', CONTENT_CHANGE_MONITOR: 'Content change',
  ECOMMERCE_MONITOR: 'E-commerce monitoring', SSL_CERTIFICATE_MONITOR: 'SSL certificate monitoring',
  SSL_CERTIFICATE_CHECK: 'SSL certificate check',
  localization_testing: 'Localization', ad_verification: 'Legacy verification', PUBLIC_DATA_FETCH: 'Public data fetch',
  INTELLIGENCE_DOCUMENT_FETCH: 'Intelligence document fetch',
  BROWSER_PAGE_INSPECT: 'Browser page inspection' }[value] || value || 'Unknown service');

const UNSET_REGION_RE = /^(unknown|n\/a|none|null|undefined|unspecified|-|—)$/i;
const EXECUTED_STATUSES = new Set(['completed', 'settled']);

const normalizeRegionText = (value) => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || UNSET_REGION_RE.test(trimmed)) return '';
  return trimmed;
};

const normalizeCountryCode = (value) => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toUpperCase();
  if (!trimmed || UNSET_REGION_RE.test(trimmed)) return '';
  return trimmed;
};

const hasFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

export function hasExecutionEvidence(task, evidence) {
  if (evidence?.hasResult === true) return true;
  if (evidence?.recordedAt || task?.completedAt) return true;
  if (hasFiniteNumber(evidence?.httpStatus)) return true;

  const metrics = evidence?.metrics || {};
  if (
    hasFiniteNumber(metrics.averageLatencyMs) ||
    hasFiniteNumber(metrics.minLatencyMs) ||
    hasFiniteNumber(metrics.maxLatencyMs) ||
    hasFiniteNumber(metrics.averageTtfbMs) ||
    (hasFiniteNumber(metrics.latencySamples) && metrics.latencySamples > 0) ||
    (hasFiniteNumber(metrics.recordedExecutions) && metrics.recordedExecutions > 0) ||
    (hasFiniteNumber(metrics.transferredBytes) && metrics.transferredBytes > 0)
  ) {
    return true;
  }

  if (Array.isArray(evidence?.executions) && evidence.executions.length > 0) return true;
  if (['recorded_physical', 'persisted', 'demo'].includes(evidence?.origin?.kind)) return true;
  if (evidence?.sslCheck) return true;
  if (EXECUTED_STATUSES.has(task?.status)) return true;

  return false;
}

/**
 * Resolves the execution region state for a task + evidence pair without fabricating regions.
 * Distinguishes:
 * - verified execution region present -> verified country (+ optional ISO code)
 * - execution region reported but unverified -> 'Unverified: <region>'
 * - execution evidence/measurements recorded without execution-region metadata -> 'Region not recorded'
 * - genuinely not executed -> 'Not executed'
 */
export function resolveExecutionRegion(task, evidence) {
  const executed = hasExecutionEvidence(task, evidence);

  const observedCountry = normalizeRegionText(evidence?.observedExitCountry);
  const rawObservedCode = evidence?.observedExitCountryCode;
  const observedCode = normalizeCountryCode(rawObservedCode);
  const observedExplicitlyUnverified =
    evidence?.observedExitCountryVerified === false ||
    evidence?.exitCountryVerified === false ||
    evidence?.egressVerified === false ||
    (typeof rawObservedCode === 'string' && rawObservedCode.trim() !== '' && !observedCode);

  if (observedCountry && !observedExplicitlyUnverified) {
    return {
      state: 'verified',
      label: observedCode ? `${observedCountry} (${observedCode})` : observedCountry,
      region: observedCountry,
      code: observedCode || null,
    };
  }

  const node = task?.assignedNodeId && typeof task.assignedNodeId === 'object' ? task.assignedNodeId : null;
  const nodeEgressCountry = normalizeRegionText(node?.egressCountryName);
  const rawNodeEgressCode = node?.egressCountryCode;
  const nodeEgressCode = normalizeCountryCode(rawNodeEgressCode);
  const nodeEgressExplicitlyUnverified =
    node?.egressVerified === false ||
    (typeof rawNodeEgressCode === 'string' && rawNodeEgressCode.trim() !== '' && !nodeEgressCode);

  if (executed && nodeEgressCountry && !nodeEgressExplicitlyUnverified) {
    return {
      state: 'verified',
      label: nodeEgressCode ? `${nodeEgressCountry} (${nodeEgressCode})` : nodeEgressCountry,
      region: nodeEgressCountry,
      code: nodeEgressCode || null,
    };
  }

  if (!executed) {
    return {
      state: 'not_executed',
      label: 'Not executed',
      region: null,
      code: null,
    };
  }

  const unverifiedRegion =
    (observedExplicitlyUnverified ? observedCountry : '') ||
    normalizeRegionText(evidence?.unverifiedRegion) ||
    normalizeRegionText(evidence?.reportedRegion) ||
    normalizeRegionText(evidence?.nodeRegion) ||
    (nodeEgressExplicitlyUnverified ? nodeEgressCountry : '') ||
    normalizeRegionText(node?.deviceObservedCountryName) ||
    normalizeRegionText(node?.region);

  if (unverifiedRegion) {
    return {
      state: 'unverified',
      label: `Unverified: ${unverifiedRegion}`,
      region: unverifiedRegion,
      code: null,
    };
  }

  return {
    state: 'unrecorded',
    label: 'Region not recorded',
    region: null,
    code: null,
  };
}

export function validateResultsPage(data) {
  if (!data || !Array.isArray(data.tasks) || !Array.isArray(data.services) || !Array.isArray(data.regions) ||
      !data.summary || !['total', 'completed', 'failed', 'pending'].every(key => Number.isInteger(data.summary[key]) && data.summary[key] >= 0) ||
      !Number.isInteger(data.total) || !Number.isInteger(data.pages) || !Number.isInteger(data.page) ||
      !data.tasks.every(row => row?.task?._id && row.evidence?.metrics && typeof row.evidence.hasResult === 'boolean')) {
    throw new Error('The API returned incomplete result evidence. Please retry.');
  }
  return data;
}
