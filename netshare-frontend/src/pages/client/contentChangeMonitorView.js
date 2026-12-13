import { isAllowedDevLocalhostUrl } from "../../utils/devUrlValidation.js";

export const CONTENT_CHANGE_MONITOR = "CONTENT_CHANGE_MONITOR";

export const CONTENT_CHANGE_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  maxRuns: 500,
  maxBudgetCredits: 50000,
  maxPayloadBytes: 16384,
});

export const CONTENT_OBJECTIVE_CATEGORIES = Object.freeze([
  { value: "general", label: "General Content Changes" },
  { value: "competitor_pricing", label: "Competitor Pricing" },
  { value: "product_launches", label: "Product Launches" },
  { value: "product_availability", label: "Product Availability" },
  { value: "new_articles", label: "New Articles & Blog Posts" },
  { value: "documentation_updates", label: "Documentation Updates" },
  { value: "policy_changes", label: "Policy & Legal Changes" },
  { value: "public_announcements", label: "Public Announcements" },
  { value: "section_monitoring", label: "Selected Section Only" },
]);

export const CONTENT_CHANGE_SENSITIVITIES = Object.freeze([
  { value: "low", label: "Low — Major changes & price shifts" },
  { value: "medium", label: "Medium — Meaningful text updates" },
  { value: "high", label: "High — Include minor wording edits" },
]);

export function formatObjectiveLabel(category) {
  const found = CONTENT_OBJECTIVE_CATEGORIES.find((c) => c.value === category);
  return found ? found.label : "General Content Changes";
}

export function isContentChangeMonitorCreationEnabled(capabilities) {
  return (
    capabilities?.contentChangeMonitorEnabled === true &&
    capabilities?.publicDataFetchEnabled === true
  );
}

export function generateContentChangeIdempotencyKey() {
  const nonce = Math.random().toString(36).substring(2, 10);
  return `ccm-${Date.now()}-${nonce}`;
}

export function validateContentChangeUrl(url) {
  if (typeof url !== "string" || !url.trim()) {
    return { valid: false, error: "Target URL is required." };
  }
  const trimmed = url.trim();
  if (trimmed.length > 2048) {
    return { valid: false, error: "Target URL must not exceed 2048 characters." };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "Target URL is malformed." };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: "Target URL must not contain credentials." };
  }
  if (parsed.hash) {
    return { valid: false, error: "Target URL must not contain URL fragments (#)." };
  }
  if (isAllowedDevLocalhostUrl(parsed)) {
    return { valid: true, url: parsed.toString() };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, error: "Target URL must use https:// protocol." };
  }
  if (parsed.port && parsed.port !== "443") {
    return { valid: false, error: "Target URL must use default HTTPS port 443." };
  }
  return { valid: true, url: parsed.toString() };
}

export function validateContentChangeInput(input, perRunCredits = null) {
  const errors = {};
  const urlCheck = validateContentChangeUrl(input?.targetUrl);
  if (!urlCheck.valid) {
    errors.targetUrl = urlCheck.error;
  }

  if (!input?.targetRegion || typeof input.targetRegion !== "string" || !input.targetRegion.trim()) {
    errors.targetRegion = "Target region is required.";
  }

  const interval = Number(input?.intervalMinutes);
  if (
    !Number.isInteger(interval) ||
    interval < CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes ||
    interval > CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes
  ) {
    errors.intervalMinutes = `Interval must be between ${CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes} and ${CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes} minutes.`;
  }

  const runs = Number(input?.maxRuns);
  if (!Number.isInteger(runs) || runs < 1 || runs > CONTENT_CHANGE_MONITOR_LIMITS.maxRuns) {
    errors.maxRuns = `Maximum runs must be between 1 and ${CONTENT_CHANGE_MONITOR_LIMITS.maxRuns}.`;
  }

  const budget = Number(input?.creditBudget);
  if (!Number.isInteger(budget) || budget < 1 || budget > CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits) {
    errors.creditBudget = `Credit budget must be an integer between 1 and ${CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits}.`;
  } else if (perRunCredits != null && Number.isInteger(perRunCredits) && perRunCredits > 0) {
    if (budget < perRunCredits) {
      errors.creditBudget = `Credit budget must cover at least 1 run (${perRunCredits} credits).`;
    } else if (Number.isInteger(runs) && runs > 0 && budget > perRunCredits * runs) {
      errors.creditBudget = `Credit budget cannot exceed ${perRunCredits * runs} credits (${runs} runs × ${perRunCredits} credits).`;
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export function formatLatency(value) {
  if (value == null || !Number.isFinite(Number(value))) {
    return "--";
  }
  return `${Math.round(Number(value))} ms`;
}

export function formatHash(hash, length = 12) {
  if (!hash || typeof hash !== "string") return "--";
  if (hash.length <= length) return hash;
  return `${hash.substring(0, length)}...`;
}

export function getRunStatusMeta(status) {
  switch (status) {
    case "first_observation":
      return {
        label: "FIRST OBSERVATION",
        className: "badge-first-obs",
        description: "Baseline content established",
      };
    case "no_change":
      return {
        label: "NO CHANGE",
        className: "badge-no-change",
        description: "Content matches baseline",
      };
    case "changed":
      return {
        label: "CONTENT CHANGED",
        className: "badge-changed",
        description: "SHA-256 differs from baseline",
      };
    case "failed":
      return {
        label: "FETCH FAILED",
        className: "badge-failed",
        description: "Transport or HTTP failure",
      };
    case "queued":
      return {
        label: "QUEUED",
        className: "badge-queued",
        description: "Pending node dispatch",
      };
    case "running":
      return {
        label: "RUNNING",
        className: "badge-running",
        description: "In-flight execution",
      };
    case "cancelled":
      return {
        label: "CANCELLED",
        className: "badge-cancelled",
        description: "Cancelled before dispatch",
      };
    default:
      return {
        label: (status || "UNKNOWN").toUpperCase(),
        className: "badge-default",
        description: "Unknown execution status",
      };
  }
}

export function getMonitorLifecycleActions(status) {
  return {
    canPause: status === "active",
    canResume: status === "paused",
    canCancel: status === "active" || status === "paused",
  };
}

export function getMonitorStatusMeta(status) {
  switch (status) {
    case "active":
      return { label: "Active", className: "badge-active", canCancel: true };
    case "paused":
      return { label: "Paused", className: "badge-pending", canCancel: true };
    case "completed":
      return { label: "Completed", className: "badge-completed", canCancel: false };
    case "budget_exhausted":
      return { label: "Budget Exhausted", className: "badge-exhausted", canCancel: false };
    case "cancelled":
      return { label: "Cancelled", className: "badge-cancelled", canCancel: false };
    default:
      return { label: status || "Unknown", className: "badge-default", canCancel: false };
  }
}

export function getChangeStatusMeta(changeStatus, totalChanges = 0, { completedRuns = null, baselineContentHash = null } = {}) {
  if (!changeStatus && !baselineContentHash) {
    return {
      label: "Awaiting Baseline",
      className: "change-pending",
      detail: "No valid observations yet",
    };
  }
  if ((baselineContentHash && (completedRuns === 1 || (!changeStatus && completedRuns === 0))) || (changeStatus === "no_change" && completedRuns === 1 && totalChanges === 0)) {
    return {
      label: "Baseline Created",
      className: "change-intact",
      detail: "Initial baseline snapshot captured; waiting for next comparison check",
    };
  }
  if (changeStatus === "no_change") {
    return {
      label: "Baseline Intact",
      className: "change-intact",
      detail: "Content matches baseline",
    };
  }
  if (changeStatus === "changed") {
    return {
      label: `Changed (${totalChanges})`,
      className: "change-detected",
      detail: `${totalChanges} change event${totalChanges === 1 ? "" : "s"} detected`,
    };
  }
  return {
    label: changeStatus || "Awaiting Baseline",
    className: "change-default",
    detail: "",
  };
}

export function buildContentFindingSummary(monitor, runs = []) {
  if (!monitor) return null;
  const isBaselineOnly =
    Boolean(monitor.baselineContentHash) &&
    (monitor.completedRuns || 0) <= 1 &&
    (monitor.totalChanges || 0) === 0;
  const latestChanged = runs.find((r) => r.status === "changed") || null;
  const latestDiff = monitor.lastDiffSummary || latestChanged || null;
  const latestRun = runs[0] || null;

  if (!monitor.baselineContentHash) {
    return {
      tone: "neutral",
      headline: "Awaiting first baseline snapshot",
      relevance: "No valid snapshot has been collected yet.",
      action: "Wait for the first check or click Check Now to establish the baseline.",
      observedAt: monitor.lastRunAt || null,
      diffHunks: [],
      priceDelta: null,
      matchedKeywords: [],
    };
  }
  if (isBaselineOnly) {
    return {
      tone: "good",
      headline: "Baseline created — ready for change detection",
      relevance: "The first successful check captures a clean normalized baseline without flagging an initial change.",
      action: "Subsequent checks will report meaningful additions, removals, or price updates against this baseline.",
      observedAt: monitor.baselineObservedAt || monitor.lastRunAt || null,
      diffHunks: [],
      priceDelta: null,
      matchedKeywords: [],
    };
  }
  if (monitor.changeStatus === "changed" || latestDiff?.headline) {
    return {
      tone: "warn",
      headline: latestDiff?.headline || monitor.lastMeaningfulSummary || `${monitor.lastChangeCategory || "Content"} update detected`,
      relevance: latestDiff?.relevanceReason || `Matches ${formatObjectiveLabel(monitor.objectiveCategory)} monitoring criteria.`,
      action: latestDiff?.recommendedAction || "Inspect the Before vs After comparison below to review exact text changes.",
      observedAt: latestDiff?.observedAt || latestRun?.completedAt || monitor.lastRunAt || null,
      diffHunks: Array.isArray(latestDiff?.diffHunks) ? latestDiff.diffHunks : [],
      priceDelta: latestDiff?.priceDelta || null,
      matchedKeywords: Array.isArray(latestDiff?.matchedKeywords) ? latestDiff.matchedKeywords : [],
    };
  }
  return {
    tone: "good",
    headline: "No meaningful change detected",
    relevance: latestRun?.visualOrNoiseOnly
      ? "Page layout or dynamic tracking attributes changed slightly, but normalized content matches baseline."
      : "Monitored content matches the stored baseline.",
    action: "No action needed; monitoring continues automatically on schedule.",
    observedAt: monitor.lastRunAt || null,
    diffHunks: [],
    priceDelta: null,
    matchedKeywords: [],
  };
}
