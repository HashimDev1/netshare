/**
 * Shared, pure helpers for the per-service task reports (frozen shared file:
 * see docs/polish/OWNERSHIP.md). Moved unchanged from TaskDetails.jsx.
 */

export const terminalStates = new Set(["completed", "settled", "failed", "cancelled"]);

export const formatService = (service) =>
  String(service || "Unknown service")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());

export const REPORT_TITLES = {
  SSL_CERTIFICATE_CHECK: "SSL & TLS certificate report",
  performance_testing: "Performance & latency report",
  PUBLIC_DATA_FETCH: "Web content extraction report",
  INTELLIGENCE_DOCUMENT_FETCH: "Research document report",
  localization_testing: "Localization & language report",
  BROWSER_PAGE_INSPECT: "Browser page inspection report",
};

export const formatBytesShort = (bytes) => {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "Not measured";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
};

export const formatContentTypeShort = (ct) => {
  const lower = String(ct || "").toLowerCase();
  if (!lower) return "Not detected";
  if (lower.includes("json")) return "JSON";
  if (lower.includes("html")) return "HTML";
  if (lower.includes("plain")) return "Plain text";
  if (lower.includes("xml")) return "XML";
  return lower.split(";")[0].trim();
};

export const formatDateShort = (val) => {
  if (!val) return "Not recorded";
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return "Not recorded";
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
};

export const buildExecutionStages = (task, timeline, result) => {
  const status = String(task?.status || "pending");
  const routingStatus = String(timeline?.routingStatus || "");
  const executionSource = result?.executionSource || task?.executionSource || "node";
  const isFailed = status === "failed" || status === "cancelled";
  const isDone = ["completed", "settled"].includes(status);
  const reachedExec = status === "running" || routingStatus === "active" || isDone || Boolean(result);

  if (executionSource === "cloud") {
    return [
      { key: "queued", label: "Task queued", state: "done" },
      { key: "assigned", label: "Cloud planner ready", state: "done" },
      { key: "connect", label: "Cloud executor", state: isDone || isFailed || status === "running" ? "done" : "current" },
      { key: "execute", label: "Executing request", state: reachedExec ? (isDone || Boolean(result) ? "done" : "current") : "pending" },
      { key: "terminal", label: isFailed ? "Failed" : "Completed", state: isDone ? "done" : isFailed ? "failed" : "pending" },
    ];
  }

  if (executionSource === "external") {
    return [
      { key: "queued", label: "Task queued", state: "done" },
      { key: "assigned", label: "External network ready", state: "done" },
      { key: "connect", label: `Provider (${task?.externalProvider || "external"})`, state: isDone || isFailed || status === "running" ? "done" : "current" },
      { key: "execute", label: "Executing probe", state: reachedExec ? (isDone || Boolean(result) ? "done" : "current") : "pending" },
      { key: "terminal", label: isFailed ? "Failed" : "Completed", state: isDone ? "done" : isFailed ? "failed" : "pending" },
    ];
  }

  const reachedNode = Boolean(task?.assignedNodeId) || status !== "pending";
  const reachedConnect = ["negotiating", "active", "completed"].includes(routingStatus) || status === "running" || isDone || (isFailed && routingStatus !== "");

  return [
    { key: "queued", label: "Task queued", state: "done" },
    { key: "assigned", label: "Node assigned", state: reachedNode ? "done" : "current" },
    { key: "connect", label: "Connecting node", state: reachedConnect ? (status === "assigned" && !isDone && !isFailed ? "current" : "done") : (reachedNode && !isFailed ? "current" : "pending") },
    { key: "execute", label: "Executing request", state: reachedExec ? (isDone || Boolean(result) ? "done" : "current") : "pending" },
    { key: "terminal", label: isFailed ? "Failed" : "Completed", state: isDone ? "done" : isFailed ? "failed" : "pending" },
  ];
};

/** Region, source and status facts every report needs, derived once from GET /tasks/:id. */
export const buildReportContext = ({ data, groupSummary = null }) => {
  const task = data?.task;
  const result = data?.result;
  const detail = result?.resultData || {};
  const regionAttribution = data?.regionAttribution || {};
  const requestedRegion = regionAttribution.requestedRegion || task?.targetRegion || null;
  const assignedNodeRegion =
    regionAttribution.assignedNodeRegion && regionAttribution.assignedNodeRegion !== "Unknown"
      ? regionAttribution.assignedNodeRegion
      : detail?.nodeRegion && detail.nodeRegion !== "Unknown"
        ? detail.nodeRegion
        : null;
  const verifiedExitRegion =
    regionAttribution.verifiedExitRegion ||
    (result?.observedExitCountry && result.observedExitCountry !== "Unknown"
      ? result.observedExitCountry
      : null);
  const isTerminal = terminalStates.has(task?.status);
  const hasCompletedResult = ["completed", "settled"].includes(task?.status) && Boolean(result);
  const executedTimestamp = result?.executedAt || result?.completedAt || null;
  const executionSource = result?.executionSource || task?.executionSource || "node";
  const executionSourceLabel =
    executionSource === "cloud"
      ? (detail?.dataSource || "NetShare Cloud")
      : executionSource === "external"
        ? (detail?.dataSource || `External (${result?.providerIdentity || task?.externalProvider || "network"})`)
        : detail?.dataSource ||
          (task?.assignedNodeId
            ? `Android Node (${task.assignedNodeId.deviceName || "Participant"})`
            : "Pending node");
  return {
    task,
    result,
    detail,
    regionAttribution,
    requestedRegion,
    assignedNodeRegion,
    verifiedExitRegion,
    isTerminal,
    hasCompletedResult,
    executedTimestamp,
    executionSource,
    executionSourceLabel,
    executionStages: buildExecutionStages(task, data?.timeline, result),
    insightDisabledMessage: !isTerminal
      ? "Analysis will be available after execution completes."
      : "Analysis requires completed execution results.",
    canDownload: ["completed", "settled", "failed"].includes(task?.status),
    showConsolidatedGroupReport: Boolean(
      (task?.executionGroupId && (groupSummary?.items?.length || 0) > 1) ||
      (data?.consolidatedReport?.executiveSummary?.sourcesUsed?.length || 0) > 1
    ),
  };
};

/** Status facts each service's presentation builder starts from (moved from buildTaskPresentation). */
export const presentationBasics = ({ ctx, data, publicFetch = null }) => {
  const { task, result, detail, verifiedExitRegion, requestedRegion } = ctx;
  const ev = data?.evidence || {};
  return {
    task,
    result,
    detail,
    ev,
    evMetrics: ev.metrics || {},
    isTerminal: terminalStates.has(task?.status),
    isDone: ["completed", "settled"].includes(task?.status),
    isFailed: task?.status === "failed" || task?.status === "cancelled",
    httpStatus: result?.statusCode || publicFetch?.httpStatus || detail?.httpStatus || ev.httpStatus || null,
    regionDisplay: verifiedExitRegion || requestedRegion || "Pending",
  };
};
