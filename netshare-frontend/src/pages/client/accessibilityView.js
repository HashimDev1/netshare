// Pure view-model helpers for AccessibilityResultView and tests.

export const TESTING_METHOD_LABELS = {
  static_html: 'Static HTML Inspection',
  browser_axe_core: 'Browser DOM + axe-core Audit',
  browser_rendered: 'Android WebView Rendered Inspection',
  legacy_static_summary: 'Legacy Node Summary',
};

export const OUTCOME_META = {
  failed: { label: 'Failed', tone: 'bad' },
  needs_review: { label: 'Needs review', tone: 'warn' },
  passed: { label: 'Passed', tone: 'good' },
  not_tested: { label: 'Not tested', tone: 'muted' },
  not_applicable: { label: 'Not applicable', tone: 'muted' },
};

export const CHECK_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'failed', label: 'Failed' },
  { id: 'needs_review', label: 'Needs review' },
  { id: 'passed', label: 'Passed' },
  { id: 'not_tested', label: 'Not tested' },
  { id: 'not_applicable', label: 'Not applicable' },
];

export const formatTestingMethod = (method) =>
  TESTING_METHOD_LABELS[method] || 'Static HTML Inspection';

export const formatDisplayUrl = (rawUrl) => {
  if (!rawUrl) return 'Unknown URL';
  try {
    const parsed = new URL(rawUrl);
    const cleanedPath = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.host}${cleanedPath}${parsed.search}`;
  } catch {
    return String(rawUrl);
  }
};

export const formatAccessibilityDate = (isoOrDate) => {
  if (!isoOrDate) return 'Pending timestamp';
  const ms = Date.parse(isoOrDate);
  if (!Number.isFinite(ms)) return String(isoOrDate);
  return new Date(ms).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
};

export const filterAccessibilityChecks = (checks = [], filterId = 'all') => {
  const list = Array.isArray(checks) ? checks : [];
  if (!filterId || filterId === 'all') return list;
  return list.filter((item) => item?.outcome === filterId);
};

export const countChecksByOutcome = (checks = []) => {
  const list = Array.isArray(checks) ? checks : [];
  const counts = {
    all: list.length,
    failed: 0,
    needs_review: 0,
    passed: 0,
    not_tested: 0,
    not_applicable: 0,
  };
  for (const item of list) {
    if (item?.outcome && Object.hasOwn(counts, item.outcome)) {
      counts[item.outcome] += 1;
    }
  }
  return counts;
};

/**
 * Normalizes an accessibility report object (from backend API or fallback fixture)
 * so the UI never displays NaN, fabricated % scores, or raw debug JSON.
 */
export const normalizeAccessibilityReport = (report, task, result, evidence) => {
  if (report && typeof report === 'object' && Array.isArray(report.checks)) {
    const findings = Array.isArray(report.findings)
      ? report.findings
      : report.checks.filter((c) => c.outcome === 'failed' || c.outcome === 'needs_review');
    const positiveChecks = report.checks.filter((c) => c.outcome === 'passed');
    return {
      ...report,
      overview: report.overview || {},
      findings,
      positiveChecks,
      checks: report.checks,
      coverage: report.coverage || {},
      evidence: report.evidence || {},
    };
  }

  // Fallback for failed/pending/minimal payloads where backend report isn't attached yet
  const isFailed = task?.status === 'failed' || result?.success === false;
  const errMsg =
    evidence?.error ||
    task?.resultSummary?.message ||
    (isFailed
      ? 'Target execution ended before HTML accessibility checks could run.'
      : 'Waiting for node execution result.');
  const httpStatus = evidence?.httpStatus ?? result?.statusCode ?? null;

  return {
    schemaVersion: 2,
    overview: {
      targetUrl: task?.targetUrl || '',
      finalUrl: task?.targetUrl || '',
      completedAt: result?.completedAt || result?.executedAt || task?.updatedAt || task?.createdAt || null,
      status: task?.status || 'pending',
      testingMethod: 'static_html',
      headline: isFailed
        ? `Scan could not complete accessibility checks${httpStatus ? ` (HTTP ${httpStatus})` : ''}.`
        : 'Accessibility inspection in progress.',
      summaryDescription: errMsg,
      counts: {
        failedChecks: 0,
        needsReviewChecks: 0,
        passedChecks: 0,
        notApplicableChecks: 0,
        notTestedChecks: 0,
        totalViolatingElements: 0,
        inspectedImages: 0,
        missingAltImages: 0,
      },
      htmlTruncated: false,
      capturedBytes: 0,
      totalResponseBytes: evidence?.metrics?.transferredBytes ?? 0,
    },
    findings: [],
    positiveChecks: [],
    checks: [],
    coverage: {
      staticHtml: {
        status: 'not_tested',
        label: 'Static HTML structure',
        detail: errMsg,
      },
      renderedBrowser: {
        status: 'not_tested',
        label: 'Rendered browser DOM & color contrast',
        detail: 'Not tested.',
      },
      manualAndInteractive: {
        status: 'not_tested',
        label: 'Keyboard navigation & screen-reader flows',
        detail: 'Not tested.',
      },
    },
    evidence: {
      sourceHtmlExcerpt: null,
      capturedBytes: 0,
      totalResponseBytes: evidence?.metrics?.transferredBytes ?? 0,
      htmlTruncated: false,
      httpStatus,
      parser: 'none',
    },
  };
};
