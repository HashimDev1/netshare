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

const CHECK_ERROR_OUTCOMES = new Set(["check_error", "node_unavailable", "measurement_failed"]);

/**
 * True when NetShare could not run the check, so the run says nothing about the website.
 * Such runs are shown in grey and never count as uptime, downtime or an incident.
 */
export function isCheckError(run) {
  if (!run || run.httpStatus != null) return false;
  return CHECK_ERROR_OUTCOMES.has(run.outcomeCategory) || CHECK_ERROR_OUTCOMES.has(run.verificationStatus);
}

/** Reason in plain English. A reason that still contains a setting name is never shown to the client. */
export function checkErrorReason(run) {
  const text = String(run?.errorReason || "");
  return text.startsWith("NetShare couldn't run this check") ? text : "NetShare couldn't run this check: an internal error stopped it.";
}

/** One state per check for the dot, the strip and the tables: up | slow | down | check_error | pending. */
export function getRunState(run) {
  if (!run || !["completed", "failed"].includes(run.status)) return "pending";
  if (isCheckError(run)) return "check_error";
  if (run.outcomeCategory === "degraded_performance") return "slow";
  if (run.availabilitySuccess === true) return "up";
  return "down";
}

export const RUN_STATE_META = Object.freeze({
  up: { label: "Up", badge: "completed", strip: "pass" },
  slow: { label: "Slow", badge: "pending", strip: "warn" },
  down: { label: "Down", badge: "failed", strip: "fail" },
  check_error: { label: "Check error", badge: "neutral", strip: "check_error" },
  pending: { label: "Pending", badge: "neutral", strip: "unknown" },
});

export const OUTCOME_CATEGORY_MAP = Object.freeze({
  check_error: { label: "Check error", plainCause: "NetShare could not run this check. It says nothing about your website.", tone: "neutral" },
  available: { label: "Available", plainCause: "Target responded with the expected HTTP status.", tone: "good" },
  degraded_performance: { label: "Degraded performance", plainCause: "Target responded successfully, but latency exceeded your threshold.", tone: "warn" },
  target_unavailable: { label: "Target unavailable", plainCause: "Target could not be reached or returned a server error (5xx).", tone: "bad" },
  unexpected_response: { label: "Unexpected response", plainCause: "Target responded, but HTTP status or expected keyword did not match.", tone: "bad" },
  node_unavailable: { label: "Node Unavailable", plainCause: "No eligible participant node was available — this is not target downtime.", tone: "neutral" },
  measurement_failed: { label: "Measurement failed", plainCause: "The probe failed before a target response could be recorded.", tone: "bad" },
  unknown: { label: "Unknown", plainCause: "Outcome has not been classified yet.", tone: "neutral" },
});

export const FAILURE_CATEGORY_MAP = Object.freeze({
  dns_failure: { label: "Domain didn't resolve", likelyCause: "DNS lookup failed before the server was contacted. Likely cause: DNS provider or record, not the app." },
  tls_failure: { label: "TLS handshake failed", likelyCause: "TCP connected, then TLS negotiation failed. Likely cause: expired/invalid certificate or protocol mismatch." },
  timeout: { label: "Request timed out", likelyCause: "Connection or response exceeded the timeout limit. Likely cause: overloaded origin, firewall drop, or network stall." },
  http_error: { label: "Unexpected HTTP status", likelyCause: "DNS, TCP, and TLS succeeded, then the server returned an unexpected HTTP status. Likely cause: application error, proxy 502/503, or rate limit." },
  content_mismatch: { label: "Expected keyword missing", likelyCause: "The HTTP response succeeded, but the configured expected text was not found in the body." },
  target_unreachable: { label: "Target unreachable", likelyCause: "Network connection to the target could not be established. Check DNS, firewall rules, and origin uptime." },
  node_unavailable: { label: "Node unavailable", likelyCause: "No eligible participant node completed the check; this reflects node availability, not target downtime." },
  unverified_region: { label: "Unverified region", likelyCause: "The executing node's egress country could not be verified for this regional check." },
  measurement_failed: { label: "Measurement failed", likelyCause: "The check did not produce a valid target observation." },
  unknown: { label: "Unclassified failure", likelyCause: "Inspect the recorded error reason for details." },
});

export const RUN_STATUS_MAP = Object.freeze({
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
});

export const CONNECTION_CLASS_MAP = Object.freeze({
  direct: "Direct",
  vpn: "VPN",
  proxy: "Proxy",
  hosting: "Hosting",
  cloud: "NetShare Cloud",
  external_probe: "External Probe",
  external_lighthouse: "External Lighthouse",
  unknown: "Unknown",
});

export const EXECUTION_SOURCE_MAP = Object.freeze({
  node: "Android Node",
  cloud: "NetShare Cloud",
  external: "External Probe",
  hybrid: "Hybrid",
});

export function formatDurationHuman(ms) {
  const value = ms == null ? NaN : Number(ms);
  if (!Number.isFinite(value) || value < 0) return null;
  const totalSec = Math.floor(value / 1000);
  if (totalSec < 60) return `${totalSec} sec`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const totalHrs = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHrs < 24) return remMin > 0 ? `${totalHrs} h ${remMin} min` : `${totalHrs} h`;
  const days = Math.floor(totalHrs / 24);
  const remHrs = totalHrs % 24;
  return remHrs > 0 ? `${days} day${days === 1 ? "" : "s"} ${remHrs} hour${remHrs === 1 ? "" : "s"}` : `${days} day${days === 1 ? "" : "s"}`;
}

export function formatRelativeTime(value, now = Date.now()) {
  if (!value) return null;
  const ts = new Date(value).getTime();
  const nowMs = typeof now === "number" ? now : new Date(now).getTime();
  if (!Number.isFinite(ts) || !Number.isFinite(nowMs)) return null;
  const diff = Math.max(0, nowMs - ts);
  if (diff < 60_000) return "just now";
  return `${formatDurationHuman(diff)} ago`;
}

export function computePercentile(values = [], p = 0.95) {
  const sorted = (Array.isArray(values) ? values : [])
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

export function computeResponseStats(runs = []) {
  const safeRuns = Array.isArray(runs) ? runs : [];
  const asc = [...safeRuns].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
  const latencies = asc
    .map((r) => r.responseLatencyMs)
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (!latencies.length) {
    return { current: null, p95: null, typical: null, best: null, worst: null, count: 0 };
  }
  const sorted = [...latencies].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const typical = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return {
    current: latencies[latencies.length - 1],
    p95: sorted.length >= 2 ? computePercentile(sorted, 0.95) : null,
    typical,
    best: sorted[0],
    worst: sorted[sorted.length - 1],
    count: sorted.length,
  };
}

export function computeWindowUptime(runs = [], windowMs, now = Date.now()) {
  const nowMs = typeof now === "number" ? now : new Date(now).getTime();
  const cutoff = nowMs - windowMs;
  const samples = (Array.isArray(runs) ? runs : []).filter((r) => {
    if (!["completed", "failed"].includes(r?.status)) return false;
    if (isCheckError(r)) return false;
    const t = new Date(r.completedAt || r.scheduledAt).getTime();
    return Number.isFinite(t) && t >= cutoff && t <= nowMs + 60_000;
  });
  if (samples.length < 2) {
    return { sufficient: false, percent: null, display: "Not enough checks", passed: samples.filter((s) => s.availabilitySuccess === true).length, total: samples.length, failed: samples.filter((s) => s.availabilitySuccess === false).length };
  }
  const passed = samples.filter((s) => s.availabilitySuccess === true).length;
  const failed = samples.length - passed;
  const percent = Number(((passed / samples.length) * 100).toFixed(2));
  return { sufficient: true, percent, display: `${percent.toFixed(2)}%`, passed, total: samples.length, failed };
}

export function inferLikelyPhaseCause(item = {}) {
  const fc = String(item?.failureCategory || item?.classification || "").toLowerCase();
  const err = String(item?.lastErrorReason || item?.errorReason || "").toLowerCase();
  if (fc === "dns_failure" || /\b(?:dns|nxdomain|unknownhost|enotfound)\b/.test(err)) {
    return FAILURE_CATEGORY_MAP.dns_failure.likelyCause;
  }
  if (fc === "tls_failure" || /\b(?:tls|ssl|cert|handshake|pkix)\b/.test(err)) {
    return FAILURE_CATEGORY_MAP.tls_failure.likelyCause;
  }
  if (fc === "timeout" || /\b(?:timeout|timed out|etimedout)\b/.test(err)) {
    return FAILURE_CATEGORY_MAP.timeout.likelyCause;
  }
  if (fc === "content_mismatch" || /expected content|keyword/i.test(err)) {
    return FAILURE_CATEGORY_MAP.content_mismatch.likelyCause;
  }
  if (fc === "node_unavailable" || fc === "unverified_region") {
    return FAILURE_CATEGORY_MAP[fc].likelyCause;
  }
  if (fc === "http_error" || Number.isInteger(item?.lastHttpStatus) || Number.isInteger(item?.httpStatus)) {
    const code = item?.lastHttpStatus ?? item?.httpStatus;
    if (code >= 500) {
      return `Connection and TLS succeeded, then the server answered HTTP ${code}. Likely cause: application or upstream proxy error.`;
    }
    if (code >= 400) {
      return `Server responded with HTTP ${code}. Likely cause: access rule, missing route, or unexpected client error.`;
    }
    return FAILURE_CATEGORY_MAP.http_error.likelyCause;
  }
  if (item?.outcomeCategory && OUTCOME_CATEGORY_MAP[item.outcomeCategory]) {
    return OUTCOME_CATEGORY_MAP[item.outcomeCategory].plainCause;
  }
  if (fc && FAILURE_CATEGORY_MAP[fc]) {
    return FAILURE_CATEGORY_MAP[fc].likelyCause;
  }
  return FAILURE_CATEGORY_MAP.unknown.likelyCause;
}

export function buildUptimeStatusStrip(runs = [], p95Ms = null, limit = 90) {
  const asc = [...(Array.isArray(runs) ? runs : [])]
    .sort((a, b) => (a.sequence || 0) - (b.sequence || 0))
    .slice(-limit);
  return asc.map((run) => {
    const timeStr = run.completedAt || run.scheduledAt ? new Date(run.completedAt || run.scheduledAt).toLocaleString() : "Time not recorded";
    const httpStr = run.httpStatus != null ? `HTTP ${run.httpStatus}` : "No HTTP";
    const latStr = typeof run.responseLatencyMs === "number" && Number.isFinite(run.responseLatencyMs) ? `${Math.round(run.responseLatencyMs)} ms` : "Latency not measured";
    const regStr = run.nodeRegion || run.region || "Region unknown";
    const state = getRunState(run);
    if (state === "check_error") {
      return { id: run._id || run.sequence, status: "check_error", label: `Check #${run.sequence ?? "?"} · ${timeStr} · ${checkErrorReason(run)}` };
    }
    let { strip: status } = RUN_STATE_META[state];
    if (state === "up" && typeof p95Ms === "number" && p95Ms > 0 && typeof run.responseLatencyMs === "number" && run.responseLatencyMs > p95Ms) status = "warn";
    return {
      id: run._id || run.sequence,
      status,
      label: `Check #${run.sequence ?? "?"} · ${timeStr} · ${httpStr} · ${latStr} · ${regStr}`,
    };
  });
}

export function buildUptimeLatestPhases(latestRun) {
  if (!latestRun) return [];
  const toNum = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  const dns = toNum(latestRun.dnsLookupMs);
  const tcp = toNum(latestRun.tcpConnectMs);
  const tls = toNum(latestRun.tlsHandshakeMs);
  const ttfb = toNum(latestRun.ttfbMs);
  const dl = toNum(latestRun.contentDownloadMs);
  const total = toNum(latestRun.responseLatencyMs);
  const pre = (dns || 0) + (tcp || 0) + (tls || 0);
  const server = ttfb != null ? (pre > 0 && ttfb > pre ? ttfb - pre : (pre === 0 ? ttfb : null)) : null;
  const download = dl != null ? dl : (total != null && ttfb != null && total > ttfb ? total - ttfb : null);
  return [
    { key: "dns", label: "DNS", value: dns },
    { key: "tcp", label: "TCP", value: tcp },
    { key: "tls", label: "TLS", value: tls },
    { key: "server", label: "Server", value: server },
    { key: "download", label: "Download", value: download },
  ];
}

export function buildIncidentTimelineItems(incidents = [], runs = []) {
  const safeIncidents = Array.isArray(incidents) ? incidents : [];
  const runsBySeq = new Map((Array.isArray(runs) ? runs : []).map((r) => [r.sequence, r]));
  return safeIncidents.map((inc, idx) => {
    const startRun = runsBySeq.get(inc.startSequence);
    const durText = inc.ongoing
      ? "Ongoing"
      : formatDurationHuman(inc.durationMs) || `${inc.checkCount || 1} check(s)`;
    const failureCat = inc.failureCategory || startRun?.failureCategory || null;
    const labelMeta = failureCat && FAILURE_CATEGORY_MAP[failureCat]
      ? FAILURE_CATEGORY_MAP[failureCat].label
      : (OUTCOME_CATEGORY_MAP[inc.classification]?.label || inc.verificationLabel || "Incident");
    const statusVerb = inc.classification === "degraded_performance" ? "Degraded" : "Down";
    const cause = inferLikelyPhaseCause({
      failureCategory: failureCat,
      outcomeCategory: inc.classification,
      lastHttpStatus: inc.lastHttpStatus,
      lastErrorReason: inc.lastErrorReason || startRun?.errorReason,
    });
    const detailPrefix = `${inc.checkCount || 1} check${(inc.checkCount || 1) === 1 ? "" : "s"} in ${(inc.affectedRegions || []).join(", ") || "tested region"}.`;
    return {
      id: `${inc.startSequence}-${idx}`,
      tone: inc.classification === "degraded_performance" ? "warn" : "bad",
      title: `${statusVerb} ${durText} · ${labelMeta.toLowerCase()}`,
      sub: `${detailPrefix} ${cause}`,
      time: inc.startedAt ? new Date(inc.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : null,
    };
  });
}

export function computeUptimeVerdict(monitor, summary, runs = [], now = Date.now()) {
  const nowMs = typeof now === "number" ? now : new Date(now).getTime();
  const safeRuns = [...(Array.isArray(runs) ? runs : [])].sort((a, b) => (b.sequence || 0) - (a.sequence || 0));
  const latest = safeRuns[0] || null;
  if (!latest) {
    return {
      badge: "PENDING",
      tone: "neutral",
      headline: `Awaiting first check from ${monitor?.targetRegion || "selected region"}`,
      explanation: `Configured every ${monitor?.intervalMinutes ?? "?"} min expecting HTTP ${monitor?.expectedStatusCode ?? 200}.`,
    };
  }
  const lastCheckRel = formatRelativeTime(latest.completedAt || latest.scheduledAt, nowMs);
  const lastIncident = Array.isArray(summary?.incidents) && summary.incidents.length > 0 ? summary.incidents[0] : null;
  const incidentSentence = lastIncident
    ? `Last incident ${lastIncident.ongoing ? "is ongoing" : `ended ${new Date(lastIncident.resolvedAt || lastIncident.lastObservedAt).toLocaleDateString([], { month: "short", day: "numeric" })}`} (${formatDurationHuman(lastIncident.durationMs) || `${lastIncident.checkCount || 1} check(s)`}).`
    : "No target incidents recorded.";
  const latPart = typeof latest.responseLatencyMs === "number" && Number.isFinite(latest.responseLatencyMs)
    ? `Responding in ${Math.round(latest.responseLatencyMs)} ms from ${latest.nodeRegion || latest.region || monitor?.targetRegion || "tested region"}.`
    : `Latest check completed from ${latest.nodeRegion || latest.region || monitor?.targetRegion || "tested region"}.`;

  if (isCheckError(latest)) {
    const lastReal = safeRuns.find((r) => ["up", "slow", "down"].includes(getRunState(r)));
    const lastRealText = lastReal
      ? ` The last completed check, ${formatRelativeTime(lastReal.completedAt || lastReal.scheduledAt, nowMs)}, was ${RUN_STATE_META[getRunState(lastReal)].label.toLowerCase()}.`
      : "";
    return {
      badge: "CHECK ERROR",
      tone: "neutral",
      headline: `The latest check could not run${lastCheckRel ? ` · ${lastCheckRel}` : ""}`,
      explanation: `${checkErrorReason(latest)} This does not count against your uptime.${lastRealText}`,
    };
  }
  if (latest.availabilitySuccess === false) {
    const downSince = lastIncident?.startedAt ? formatDurationHuman(Math.max(0, nowMs - new Date(lastIncident.startedAt).getTime())) : null;
    return {
      badge: "DOWN",
      tone: "bad",
      headline: `${downSince ? `Down for ${downSince}` : (latest.verificationLabel || "Probe failure")}${lastCheckRel ? ` · last check ${lastCheckRel}` : ""}`,
      explanation: `${latest.errorReason || "Latest check failed."} ${incidentSentence}`,
    };
  }
  if (latest.outcomeCategory === "degraded_performance") {
    return {
      badge: "DEGRADED",
      tone: "warn",
      headline: `Degraded response time${lastCheckRel ? ` · last check ${lastCheckRel}` : ""}`,
      explanation: `${latPart} ${incidentSentence}`,
    };
  }
  // Calculate continuous up streak duration from real completed runs
  let upSince = latest.completedAt || latest.scheduledAt;
  for (const r of safeRuns) {
    if (isCheckError(r)) continue;
    if (r.availabilitySuccess === true) {
      upSince = r.completedAt || r.scheduledAt;
    } else if (r.availabilitySuccess === false) {
      break;
    }
  }
  const upDuration = upSince ? formatDurationHuman(Math.max(0, nowMs - new Date(upSince).getTime())) : null;
  return {
    badge: "UP",
    tone: "good",
    headline: `${upDuration ? `Up for ${upDuration}` : "Operational"}${lastCheckRel ? ` · last check ${lastCheckRel}` : ""}`,
    explanation: `${latPart} ${incidentSentence}`,
  };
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
    case "check_error":
      return { label: "Check error", tone: "neutral" };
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
    case "check_error":
      return { label: "Check error", tone: "neutral" };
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
      isCheckError(latestRun) ? "check_error" :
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
  } else if (latestVer.status === "check_error") {
    headline = "The latest check could not run. This is not downtime.";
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
      const isNodeFail = isCheckError(run);
      const vStatus = run.verificationStatus || (
        isNodeFail ? "check_error" :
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
        statusOrReason: isNodeFail
          ? checkErrorReason(run)
          : run.httpStatus != null
          ? `HTTP ${run.httpStatus}${run.errorReason ? ` · ${run.errorReason}` : ""}`
          : (run.errorReason || "No response"),
        timestamp: new Date(run.completedAt || run.scheduledAt).toLocaleString(),
        consecutiveFailures: run.consecutiveFailures ?? 0,
        verification: formatVerificationMeta(vStatus, run.verificationLabel),
        isNodeFail,
      };
    }),
  };
}
