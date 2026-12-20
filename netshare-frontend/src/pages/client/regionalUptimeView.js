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
      return { label: "Node Unavailable", tone: "pending" };
    case "measurement_failed":
      return { label: "Measurement failed", tone: "failed" };
    case "scheduled_missed":
      return { label: "Scheduled missed", tone: "neutral" };
    default:
      return { label: "Unknown", tone: "neutral" };
  }
}

export function formatVerificationMeta(status, fallbackLabel = null) {
  switch (status) {
    case "operational":
      return { label: fallbackLabel || "Operational", tone: "completed" };
    case "degraded":
      return { label: fallbackLabel || "Degraded Performance", tone: "pending" };
    case "confirmed_outage":
      return { label: fallbackLabel || "Confirmed Outage", tone: "failed" };
    case "repeated_probe_failure":
      return { label: fallbackLabel || "Repeated Probe Failure", tone: "failed" };
    case "probe_failure":
      return { label: fallbackLabel || "Probe Failure", tone: "pending" };
    case "node_unavailable":
      return { label: fallbackLabel || "Node Unavailable", tone: "neutral" };
    case "measurement_failed":
      return { label: fallbackLabel || "Measurement Failed", tone: "pending" };
    case "pending":
      return { label: fallbackLabel || "Pending", tone: "neutral" };
    default:
      return { label: fallbackLabel || "Unverified", tone: "neutral" };
  }
}

export function deriveProbeSourceLabel(run) {
  if (run?.probeSource) return run.probeSource;
  const cls = String(run?.observedConnectionClass || "").toLowerCase();
  const reg = String(run?.nodeRegion || run?.region || "").trim();
  if (cls === "cloud" || reg.toLowerCase() === "cloud") return "NetShare Cloud";
  if (cls === "external_probe") return "External Probe";
  if (cls === "external_lighthouse") return "External Lighthouse";
  if (cls === "vpn") return "Android Node (VPN)";
  if (cls === "direct") return "Android Node (Direct)";
  if (reg && reg.toLowerCase() !== "unknown") return "Android Node";
  return "Unknown";
}

export function buildUptimeExecutiveReport(monitor, summary, runs = []) {
  const safeRuns = Array.isArray(runs) ? runs : [];
  const latestRun = [...safeRuns].sort((a, b) => (b.sequence || 0) - (a.sequence || 0))[0] || null;
  const latestVer = summary?.latestVerification || (latestRun ? {
    status: latestRun.verificationStatus || (
      latestRun.outcomeCategory === "node_unavailable" ? "node_unavailable" :
      latestRun.availabilitySuccess === true ? (latestRun.outcomeCategory === "degraded_performance" ? "degraded" : "operational") :
      latestRun.availabilitySuccess === false ? ((latestRun.consecutiveFailures || 0) >= 2 ? "repeated_probe_failure" : "probe_failure") :
      "pending"
    ),
    label: latestRun.verificationLabel || null,
    consecutiveFailures: latestRun.consecutiveFailures || 0,
    corroborationCount: latestRun.corroborationCount || 0,
  } : { status: "pending", label: "Pending", consecutiveFailures: 0, corroborationCount: 0 });

  const verMeta = formatVerificationMeta(latestVer.status, latestVer.label);
  const obsAvail = summary?.observedAvailabilityPercent ?? summary?.uptimePercent;
  const targetChecks = summary?.targetMeasuredChecks ?? summary?.measuredChecks ?? 0;

  let headline;
  if (!safeRuns.length) {
    headline = `Uptime monitor active — awaiting first probe from ${monitor?.targetRegion || "selected region"}`;
  } else if (latestVer.status === "confirmed_outage") {
    headline = `Confirmed Outage — corroborated by ${latestVer.corroborationCount || 1} independent source(s)`;
  } else if (latestVer.status === "repeated_probe_failure") {
    headline = `Repeated Probe Failure — ${latestVer.consecutiveFailures} consecutive failure(s) from one monitor`;
  } else if (latestVer.status === "probe_failure") {
    headline = `Probe Failure — single uncorroborated failed check from ${monitor?.targetRegion || "selected region"}`;
  } else if (latestVer.status === "node_unavailable") {
    headline = "Node Unavailable — participant or execution unavailable (not Target Down)";
  } else if (obsAvail != null) {
    headline = `${formatUptimePercent(obsAvail)} observed availability across ${targetChecks} target check(s)`;
  } else {
    headline = "Awaiting valid target response measurements";
  }

  const keyFindings = Array.isArray(summary?.keyFindings) && summary.keyFindings.length > 0
    ? summary.keyFindings
    : (safeRuns.length === 0
      ? ["No probe measurements have completed yet."]
      : [
          obsAvail != null
            ? `Observed availability is ${formatUptimePercent(obsAvail)} across ${targetChecks} target check(s).`
            : "No valid target response has been recorded yet.",
        ]);

  const recommendedAction = summary?.recommendedAction || (
    latestVer.status === "confirmed_outage"
      ? "Investigate target server, DNS, TLS, and upstream provider immediately."
      : latestVer.status === "repeated_probe_failure"
        ? "Corroborate from a second region or probe source before declaring a confirmed outage."
        : latestVer.status === "probe_failure"
          ? "Wait for the next scheduled check or run Check Now before escalating."
          : latestVer.status === "node_unavailable"
            ? "Do not treat this as target downtime; check node availability or use Automatic/Cloud mode."
            : "Continue scheduled monitoring for availability or latency changes."
  );

  return {
    headline,
    verificationMeta: verMeta,
    latestVerification: latestVer,
    keyFindings,
    recommendedAction,
    evidenceRows: safeRuns.slice(0, 25).map((run) => {
      const isNodeFail = run.verificationStatus === "node_unavailable" || run.outcomeCategory === "node_unavailable";
      const vStatus = run.verificationStatus || (
        isNodeFail ? "node_unavailable" :
        run.availabilitySuccess === true ? (run.outcomeCategory === "degraded_performance" ? "degraded" : "operational") :
        run.availabilitySuccess === false ? ((run.consecutiveFailures || 0) >= 2 ? "repeated_probe_failure" : "probe_failure") :
        "pending"
      );
      return {
        key: run._id || run.sequence,
        sequence: run.sequence,
        region: run.nodeRegion || run.region || monitor?.targetRegion || "Unknown",
        probeSource: deriveProbeSourceLabel(run),
        responseTime: formatLatency(run.responseLatencyMs),
        statusOrReason: run.httpStatus != null
          ? `HTTP ${run.httpStatus}${run.errorReason ? ` · ${run.errorReason}` : ""}`
          : (run.errorReason || (isNodeFail ? "Node unavailable" : "No response")),
        timestamp: new Date(run.completedAt || run.scheduledAt).toLocaleString(),
        consecutiveFailures: run.consecutiveFailures ?? 0,
        verification: formatVerificationMeta(vStatus, run.verificationLabel),
        isNodeFail,
      };
    }),
  };
}
