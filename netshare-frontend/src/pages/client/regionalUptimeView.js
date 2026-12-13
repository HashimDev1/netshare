import { isAllowedDevLocalhostUrl } from "../../utils/devUrlValidation.js";

export const REGIONAL_UPTIME_MONITOR = "REGIONAL_UPTIME_MONITOR";

export const UPTIME_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  maxRuns: 500,
  maxBudgetCredits: 50000,
});

export function isRegionalUptimeMonitorEnabled(capabilities) {
  return capabilities?.regionalUptimeMonitorEnabled === true;
}

export function generateUptimeIdempotencyKey() {
  const nonce = Math.random().toString(36).substring(2, 10);
  return `uptime-${Date.now()}-${nonce}`;
}

export function validateUptimeUrl(url) {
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

export function validateRegionalUptimeInput(input, perRunCredits = null) {
  const errors = {};
  const urlCheck = validateUptimeUrl(input?.targetUrl);
  if (!urlCheck.valid) {
    errors.targetUrl = urlCheck.error;
  }

  if (!input?.targetRegion || typeof input.targetRegion !== "string" || !input.targetRegion.trim()) {
    errors.targetRegion = "Target region is required.";
  }

  const statusCode = Number(input?.expectedStatusCode);
  if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) {
    errors.expectedStatusCode = "Expected HTTP status must be an integer between 100 and 599.";
  }

  const interval = Number(input?.intervalMinutes);
  if (
    !Number.isInteger(interval) ||
    interval < UPTIME_MONITOR_LIMITS.minIntervalMinutes ||
    interval > UPTIME_MONITOR_LIMITS.maxIntervalMinutes
  ) {
    errors.intervalMinutes = `Interval must be between ${UPTIME_MONITOR_LIMITS.minIntervalMinutes} and ${UPTIME_MONITOR_LIMITS.maxIntervalMinutes} minutes.`;
  }

  const runs = Number(input?.maxRuns);
  if (!Number.isInteger(runs) || runs < 1 || runs > UPTIME_MONITOR_LIMITS.maxRuns) {
    errors.maxRuns = `Maximum runs must be between 1 and ${UPTIME_MONITOR_LIMITS.maxRuns}.`;
  }

  const budget = Number(input?.creditBudget);
  if (!Number.isInteger(budget) || budget < 1 || budget > UPTIME_MONITOR_LIMITS.maxBudgetCredits) {
    errors.creditBudget = `Credit budget must be an integer between 1 and ${UPTIME_MONITOR_LIMITS.maxBudgetCredits}.`;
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

export function formatUptimePercent(value) {
  if (value == null || !Number.isFinite(Number(value))) {
    return "N/A";
  }
  return `${Number(value).toFixed(2)}%`;
}

export function formatLatency(value) {
  if (value == null || !Number.isFinite(Number(value))) {
    return "--";
  }
  return `${Math.round(Number(value))} ms`;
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

export function formatOutcomeMeta(outcome) {
  switch (outcome) {
    case "available":
      return { label: "Available", tone: "completed" };
    case "degraded_performance":
      return { label: "Degraded performance", tone: "pending" };
    case "target_unavailable":
      return { label: "Target unavailable", tone: "failed" };
    case "unexpected_response":
      return { label: "Unexpected response", tone: "failed" };
    case "node_unavailable":
      return { label: "Node unavailable", tone: "pending" };
    case "measurement_failed":
      return { label: "Measurement failed", tone: "failed" };
    case "scheduled_missed":
      return { label: "Scheduled missed", tone: "neutral" };
    default:
      return { label: "Unknown", tone: "neutral" };
  }
}
