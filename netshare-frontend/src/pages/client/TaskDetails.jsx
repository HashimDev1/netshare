import ReviewDataBanner from "./ReviewDataBanner";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Download,
  RefreshCcw,
  ExternalLink,
  Copy,
  Check,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { preparePublicFetchResult } from "./publicDataFetchView.js";
import PublicFetchViewer from "./PublicFetchViewer.jsx";
import BrowserPageInspectResult from "./BrowserPageInspectResult.jsx";
import AccessibilityResultView from "./AccessibilityResultView.jsx";
import { downloadJson } from "./monitorExport.js";
import { ResultEvidence } from "./ResultEvidence";
import {
  certStatusLabel,
  formatIssuerShort,
  formatSslExpiration,
  shortFingerprint,
} from "./sslMonitorView";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import ServiceResultShell from "../../components/client/ServiceResultShell";
import ConsolidatedReportCard from "../../components/client/ConsolidatedReportCard";
import ServiceDomainResultPanels from "../../components/client/ServiceDomainResultPanels";
import {
  ResponseAreaChart,
  TimingBreakdownBar,
  ValidityGaugeBar,
} from "../../components/client/ResultVisuals";
import { useSocket } from "../../context/socketState";
import "./TaskDetails.css";

const terminalStates = new Set(["completed", "settled", "failed", "cancelled"]);

const formatService = (service) =>
  String(service || "Unknown service")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());

const REPORT_TITLES = {
  SSL_CERTIFICATE_CHECK: "SSL & TLS certificate report",
  performance_testing: "Performance & latency report",
  PUBLIC_DATA_FETCH: "Web content extraction report",
  INTELLIGENCE_DOCUMENT_FETCH: "Research document report",
  localization_testing: "Localization & language report",
  BROWSER_PAGE_INSPECT: "Browser page inspection report",
};

const formatBytesShort = (bytes) => {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "Not measured";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
};

const formatRateShort = (bps) => {
  const n = Number(bps);
  if (!Number.isFinite(n) || n <= 0) return "Not measured";
  if (n < 1024) return `${Math.round(n)} B/s`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB/s`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB/s`;
};

const formatContentTypeShort = (ct) => {
  const lower = String(ct || "").toLowerCase();
  if (!lower) return "Not detected";
  if (lower.includes("json")) return "JSON";
  if (lower.includes("html")) return "HTML";
  if (lower.includes("plain")) return "Plain text";
  if (lower.includes("xml")) return "XML";
  return lower.split(";")[0].trim();
};

const formatDateShort = (val) => {
  if (!val) return "Not recorded";
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return "Not recorded";
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
};

const buildExecutionStages = (task, timeline, result) => {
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

const resolveSslStatusKey = (ssl) => {
  if (!ssl) return "pending";
  if (ssl.trusted) {
    return ssl.daysRemaining != null && Number(ssl.daysRemaining) <= 14 ? "expiring_soon" : "valid";
  }
  const err = String(ssl.trustError || ssl.error || "");
  if (/expired/i.test(err) || (ssl.daysRemaining != null && Number(ssl.daysRemaining) < 0)) return "expired";
  if (ssl.hostnameMatch === false || /hostname|mismatch|san/i.test(err)) return "hostname_mismatch";
  if (ssl.isSelfSigned) return "self_signed";
  if (/handshake|timeout|connect|unreachable/i.test(err)) return "tls_handshake_failure";
  return "untrusted";
};

const buildTaskPresentation = ({
  task,
  result,
  data,
  publicFetch,
  detail,
  verifiedExitRegion,
  requestedRegion,
}) => {
  const serviceType = task?.serviceType;
  const isTerminal = terminalStates.has(task?.status);
  const isDone = ["completed", "settled"].includes(task?.status);
  const isFailed = task?.status === "failed" || task?.status === "cancelled";
  const ev = data?.evidence || {};
  const evMetrics = ev.metrics || {};
  const httpStatus = result?.statusCode || publicFetch?.httpStatus || detail?.httpStatus || ev.httpStatus || null;
  const regionDisplay = verifiedExitRegion || requestedRegion || "Pending";

  if (serviceType === "SSL_CERTIFICATE_CHECK") {
    const ssl = result?.sslCheck || ev.sslCheck || null;
    const sslKey = resolveSslStatusKey(ssl);
    const tone = !isDone ? (isFailed ? "bad" : "warn") : sslKey === "valid" ? "good" : sslKey === "expiring_soon" ? "warn" : "bad";
    const statusLabel = !isTerminal
      ? "Checking TLS..."
      : isFailed && !ssl
        ? "TLS check failed"
        : certStatusLabel(sslKey);
    const expiryText = ssl
      ? formatSslExpiration({
          lastCertificateStatus: sslKey,
          lastDaysRemaining: ssl.daysRemaining,
          lastValidTo: ssl.validTo,
        })
      : "Not measured";

    let headline = "SSL & TLS verification queued";
    let summary = "Waiting for regional probe to complete TLS handshake.";
    if (ssl) {
      if (sslKey === "valid") {
        headline = "TLS certificate is valid and trusted";
        summary = `Verified certificate chain on ${ssl.hostname || task.targetUrl}${ssl.issuer ? ` issued by ${formatIssuerShort(ssl.issuer)}` : ""}. ${expiryText}.`;
      } else if (sslKey === "expired") {
        headline = `Certificate expired${ssl.daysRemaining != null && ssl.daysRemaining < 0 ? ` ${Math.abs(ssl.daysRemaining).toLocaleString()} day(s) ago` : ""} — connection untrusted`;
        summary = ssl.trustError || "Browsers will block visitors with a certificate expiration warning until the TLS certificate is renewed.";
      } else if (sslKey === "hostname_mismatch") {
        headline = "Certificate hostname mismatch detected";
        summary = ssl.trustError || "The certificate Subject Alternative Names do not match the requested domain.";
      } else if (sslKey === "self_signed") {
        headline = "Self-signed certificate detected (untrusted by browsers)";
        summary = ssl.trustError || "The server presented a self-signed certificate not issued by a publicly trusted Certificate Authority.";
      } else if (sslKey === "expiring_soon") {
        headline = `Certificate expiring soon (${ssl.daysRemaining ?? "soon"} day(s) left)`;
        summary = "Certificate chain is currently trusted, but renewal should be scheduled promptly to avoid downtime.";
      } else {
        headline = "TLS trust verification failed";
        summary = ssl.trustError || ssl.error || "Could not verify a trusted certificate chain on port 443.";
      }
    } else if (isFailed) {
      headline = "TLS verification did not complete";
      summary = task?.resultSummary?.message || "The probe could not finish the TLS handshake.";
    }

    return {
      reportTitle: REPORT_TITLES.SSL_CERTIFICATE_CHECK,
      statusLabel,
      statusTone: tone,
      executiveHeadline: headline,
      executiveSummary: summary,
      sslKey,
      ssl,
      metrics: [
        { label: "Certificate status", value: ssl ? certStatusLabel(sslKey) : statusLabel, tone },
        { label: "Expiration", value: expiryText, tone: sslKey === "valid" ? "good" : sslKey === "expiring_soon" ? "warn" : ssl ? "bad" : "neutral" },
        {
          label: "Trust verification",
          value: ssl ? (ssl.trusted ? "CA trusted" : ssl.isSelfSigned ? "Self-signed" : "Untrusted") : "Pending",
          tone: ssl?.trusted ? "good" : ssl ? "bad" : "neutral",
        },
        {
          label: "TLS handshake",
          value: ssl?.tlsHandshakeMs != null
            ? `${ssl.tlsHandshakeMs} ms${ssl.tlsProtocol ? ` · ${ssl.tlsProtocol}` : ""}`
            : (result?.latencyMs != null ? `${result.latencyMs} ms` : "Not measured"),
        },
      ],
    };
  }

  if (serviceType === "performance_testing") {
    const perf = data?.performanceAnalysis || null;
    const avgMs = evMetrics.averageLatencyMs != null ? Math.round(evMetrics.averageLatencyMs) : result?.latencyMs;
    const successRate = evMetrics.successRatePercent ?? (result?.success === true ? 100 : result?.success === false ? 0 : null);
    const tone = !isDone ? (isFailed ? "bad" : "warn") : (httpStatus >= 400 || successRate === 0) ? "bad" : (avgMs > 2000 || (successRate != null && successRate < 100)) ? "warn" : "good";
    return {
      reportTitle: REPORT_TITLES.performance_testing,
      statusLabel: isDone ? (tone === "bad" ? "Degraded / Failed" : "Completed") : isFailed ? "Failed" : "Running",
      statusTone: tone,
      executiveHeadline: perf?.conclusion || (isDone ? `HTTP ${httpStatus ?? "OK"} measured from ${regionDisplay}` : "Performance test in progress"),
      executiveSummary: evMetrics.recordedExecutions >= 2
        ? `Sampled ${evMetrics.recordedExecutions} request(s) from ${regionDisplay} (min ${evMetrics.minLatencyMs ?? "—"} ms, max ${evMetrics.maxLatencyMs ?? "—"} ms).`
        : isDone
          ? `Single-sample network response measured from ${regionDisplay}.`
          : "Awaiting response timings.",
      metrics: [
        { label: "HTTP response", value: httpStatus ? `HTTP ${httpStatus}` : isTerminal ? "No response" : "Pending", tone: httpStatus >= 200 && httpStatus < 400 ? "good" : httpStatus ? "bad" : "neutral" },
        { label: "Avg latency", value: avgMs != null ? `${avgMs} ms` : "Not measured" },
        { label: "Success rate", value: successRate != null ? `${successRate}%` : "Not measured", tone: successRate === 100 ? "good" : successRate === 0 ? "bad" : "warn" },
        { label: evMetrics.averageTtfbMs != null ? "TTFB (avg)" : "Exit region", value: evMetrics.averageTtfbMs != null ? `${Math.round(evMetrics.averageTtfbMs)} ms` : regionDisplay },
      ],
    };
  }

  if (serviceType === "PUBLIC_DATA_FETCH" || serviceType === "INTELLIGENCE_DOCUMENT_FETCH") {
    const rawFetch = result?.publicFetch || result?.intelligenceFetch || {};
    const sizeBytes = rawFetch.responseSizeBytes ?? evMetrics.transferredBytes ?? null;
    const cType = formatContentTypeShort(rawFetch.contentType || publicFetch?.contentType);
    const tone = !isDone ? (isFailed ? "bad" : "warn") : (httpStatus >= 400 ? "bad" : "good");
    const pageTitle = publicFetch?.extracted?.title || detail?.title || task?.targetUrl;
    return {
      reportTitle: REPORT_TITLES[serviceType],
      statusLabel: isDone ? "Collected" : isFailed ? "Failed" : "Collecting",
      statusTone: tone,
      executiveHeadline: isDone ? (pageTitle && pageTitle !== task?.targetUrl ? pageTitle : "Public page content collected") : isFailed ? "Content retrieval failed" : "Collection in progress",
      executiveSummary: isDone
        ? `Retrieved ${formatBytesShort(sizeBytes)} (${cType}) from ${regionDisplay} in ${result?.latencyMs ?? "—"} ms.`
        : (task?.resultSummary?.message || "Waiting for public document payload."),
      metrics: [
        { label: "HTTP response", value: httpStatus ? `HTTP ${httpStatus}` : isTerminal ? "No response" : "Pending", tone: httpStatus >= 200 && httpStatus < 400 ? "good" : httpStatus ? "bad" : "neutral" },
        { label: "Response time", value: result?.latencyMs != null ? `${result.latencyMs} ms` : "Not measured" },
        { label: "Payload size", value: formatBytesShort(sizeBytes) },
        { label: "Format", value: cType },
      ],
    };
  }

  if (serviceType === "localization_testing") {
    const l10n = ev.localizationSummary || {};
    const rows = ev.executions || [];
    const latestL10n = [...rows].reverse().find((r) => r.serviceEvidence)?.serviceEvidence || {};
    const htmlLang = latestL10n?.htmlLanguage || l10n.htmlLanguages?.[0] || "Not declared";
    const contentLang = latestL10n?.contentLanguage || l10n.contentLanguages?.[0] || "Not set";
    const textDir = (latestL10n?.textDirection || l10n.textDirection || "Unspecified").toUpperCase();
    const hreflangCount = l10n.hreflangCount ?? latestL10n?.hreflangCount ?? 0;
    const warnings = l10n.warnings || [];
    const tone = !isDone ? (isFailed ? "bad" : "warn") : warnings.length > 0 ? "warn" : "good";
    return {
      reportTitle: REPORT_TITLES.localization_testing,
      statusLabel: isDone ? (warnings.length > 0 ? "Needs review" : "Verified") : isFailed ? "Failed" : "Running",
      statusTone: tone,
      executiveHeadline: warnings.length > 0
        ? "Locale signal discrepancy or missing language metadata detected"
        : isDone
          ? `Locale signals inspected from ${regionDisplay}`
          : "Localization verification in progress",
      executiveSummary: warnings[0] || `HTML declares "${htmlLang}" while HTTP Content-Language is "${contentLang}".`,
      metrics: [
        { label: "HTML lang", value: htmlLang, tone: htmlLang === "Not declared" ? "warn" : "good" },
        { label: "Content-Language", value: contentLang },
        { label: "Text direction", value: textDir },
        { label: "Hreflang alternates", value: String(hreflangCount) },
      ],
    };
  }

  const bpi = result?.browserPageInspect || {};
  const tone = !isDone ? (isFailed ? "bad" : "warn") : (httpStatus >= 400 ? "bad" : "good");
  return {
    reportTitle: REPORT_TITLES[serviceType] || `${formatService(serviceType)} report`,
    statusLabel: isDone ? "Completed" : isFailed ? "Failed" : "Running",
    statusTone: tone,
    executiveHeadline: bpi.pageTitle || (isDone ? "Execution completed" : isFailed ? "Execution failed" : "Execution in progress"),
    executiveSummary: task?.resultSummary?.message && isFailed
      ? task.resultSummary.message
      : `Inspected from ${regionDisplay}.`,
    metrics: [
      { label: "HTTP response", value: httpStatus ? `HTTP ${httpStatus}` : isTerminal ? "Not measured" : "Pending" },
      { label: "Load / Latency", value: (bpi.pageLoadTimeMs ?? result?.latencyMs) != null ? `${bpi.pageLoadTimeMs ?? result.latencyMs} ms` : "Not measured" },
      { label: "Viewport", value: bpi.viewport ? `${bpi.viewport.width}×${bpi.viewport.height}` : regionDisplay },
      { label: "Screenshot", value: bpi.screenshotArtifact?.artifactId ? "Captured" : "Not captured" },
    ],
  };
};

export default function TaskDetails() {
  const { id } = useParams();
  const { socket } = useSocket() || {};
  const [data, setData] = useState(null);
  const [groupSummary, setGroupSummary] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");

  const load = useCallback(async () => {
    try {
      const response = await axiosInstance.get(`/tasks/${encodeURIComponent(id)}`);
      setData(response.data);
      setError("");
    } catch (failure) {
      setError(failure.response?.data?.message || "Could not load task details");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const timer = setTimeout(load, 0);
    return () => clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (terminalStates.has(data?.task?.status)) return undefined;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [data?.task?.status, load]);

  useEffect(() => {
    if (!socket || !id) return undefined;
    const handleTaskEvent = (event) => {
      const eventTaskId = String(event?.taskId || event?.task?.taskId || event?.task?._id || "");
      if (eventTaskId && eventTaskId === String(id)) {
        void load();
      }
    };
    socket.on("task:status", handleTaskEvent);
    socket.on("task_assigned_event", handleTaskEvent);
    socket.on("task_completed_event", handleTaskEvent);
    return () => {
      socket.off("task:status", handleTaskEvent);
      socket.off("task_assigned_event", handleTaskEvent);
      socket.off("task_completed_event", handleTaskEvent);
    };
  }, [id, load, socket]);

  useEffect(() => {
    const groupId = data?.task?.executionGroupId;
    if (!groupId) return undefined;
    let cancelled = false;
    axiosInstance
      .get(`/tasks/groups/${encodeURIComponent(groupId)}`)
      .then((res) => {
        if (!cancelled && res.data?.group) {
          setGroupSummary(res.data.group);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [data?.task?.executionGroupId, data?.task?.status]);

  const downloadGroupReport = async (format = "pdf") => {
    const groupId = data?.task?.executionGroupId;
    if (!groupId) return;
    try {
      const response = await axiosInstance.get(
        `/tasks/groups/${encodeURIComponent(groupId)}/report?format=${encodeURIComponent(format)}`,
        { responseType: "blob" }
      );
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `netshare-group-${groupId}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (failure) {
      setError(failure.response?.data?.message || "Group report download failed");
    }
  };

  const handleCopyId = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    }
  };

  const downloadReport = async (format = "csv") => {
    try {
      const response = await axiosInstance.get(
        `/tasks/${encodeURIComponent(id)}/report?format=${encodeURIComponent(format)}`,
        { responseType: "blob" }
      );
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `netshare-task-${id}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (failure) {
      setError(failure.response?.data?.message || "Report download failed");
    }
  };

  const task = data?.task;
  const result = data?.result;
  const detail = result?.resultData || {};
  const isPublicFetch = ["PUBLIC_DATA_FETCH", "INTELLIGENCE_DOCUMENT_FETCH"].includes(task?.serviceType);
  const isBrowserInspect = task?.serviceType === "BROWSER_PAGE_INSPECT";
  const isAccessibility = task?.serviceType === "accessibility_testing";
  const rawFetch = result?.publicFetch || result?.intelligenceFetch;
  const publicFetch = isPublicFetch
    ? preparePublicFetchResult(rawFetch, detail, result?.success === true)
    : null;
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

  const presentation = task
    ? buildTaskPresentation({
        task,
        result,
        data,
        publicFetch,
        detail,
        verifiedExitRegion,
        requestedRegion,
      })
    : null;

  const executionStages = buildExecutionStages(task, data?.timeline, result);
  const insightDisabledMessage = !isTerminal
    ? "Analysis will be available after execution completes."
    : "Analysis requires completed execution results.";

  const showConsolidatedGroupReport = Boolean(
    (task?.executionGroupId && (groupSummary?.items?.length || 0) > 1) ||
    (data?.consolidatedReport?.executiveSummary?.sourcesUsed?.length || 0) > 1
  );

  const sslData = presentation?.ssl || null;
  const sslLimitations =
    task?.serviceType === "SSL_CERTIFICATE_CHECK"
      ? (presentation?.sslKey === "valid" || presentation?.sslKey === "expiring_soon"
          ? ["A valid TLS certificate confirms transport encryption and domain identity only—it does not assess overall application security."]
          : ["Certificate inspection checks leaf validity, expiry, issuer, SANs, and chain trust on port 443."])
      : [];

  return (
    <ClientLayout pageTitle="Service Report" pageSubtitle="">
      <div className="ps-details-page">
        <ReviewDataBanner />
        {error && <div className="ps-alert error">{error}</div>}
        {loading && <div className="ps-loading-state">Loading report...</div>}
        {!loading && !error && !task && (
          <div className="ps-card" style={{ padding: 22 }}>
            <p style={{ margin: "0 0 12px", color: "#94a3b8" }}>Report not found or not available to this account.</p>
            <Link to="/client/tasks" className="ps-btn-dark">Back to Tasks</Link>
          </div>
        )}

        {task && isAccessibility && (
          <AccessibilityResultView
            task={task}
            result={result}
            evidence={data?.evidence}
            report={data?.accessibilityReport}
            history={data?.accessibilityHistory || null}
            cachedInsight={data?.accessibilityInsight || null}
            regionAttribution={regionAttribution}
            timeline={data?.timeline || null}
            billing={data?.billing || null}
            onDownloadReport={downloadReport}
            onReload={load}
          />
        )}

        {task && !isAccessibility && presentation && (
          <ServiceResultShell
            backTo="/client/tasks"
            backLabel="My Tasks"
            serviceTitle={formatService(task.serviceType)}
            reportTitle={presentation.reportTitle}
            targetTitle={task.targetUrl}
            targetUrl={task.targetUrl}
            statusLabel={presentation.statusLabel}
            statusTone={presentation.statusTone}
            executiveHeadline={presentation.executiveHeadline}
            executiveSummary={presentation.executiveSummary}
            lastExecutedLabel={executedTimestamp ? "Executed" : "Submitted"}
            lastExecutedAt={executedTimestamp ? new Date(executedTimestamp).toLocaleString() : new Date(task.createdAt).toLocaleString()}
            region={verifiedExitRegion || requestedRegion}
            regionLabel={verifiedExitRegion ? "Verified exit" : "Target region"}
            sourceSummary={executionSourceLabel}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            headerActions={
              <>
                {!isTerminal && (
                  <button type="button" onClick={load} className="ps-btn-dark" style={{ height: 32, fontSize: 12 }}>
                    <RefreshCcw size={13} /> Refresh
                  </button>
                )}
                {["completed", "settled", "failed"].includes(task?.status) && (
                  <>
                    <button type="button" onClick={() => downloadReport("pdf")} className="ps-btn-white ps-no-print" style={{ height: 32, fontSize: 12 }}>
                      <Download size={13} /> PDF Report
                    </button>
                    <button type="button" onClick={() => downloadReport("html")} className="ps-btn-dark ps-no-print" style={{ height: 32, fontSize: 12 }}>
                      HTML
                    </button>
                    <button type="button" onClick={() => downloadReport("md")} className="ps-btn-dark ps-no-print" style={{ height: 32, fontSize: 12 }}>
                      MD
                    </button>
                    <button type="button" onClick={() => downloadReport("csv")} className="ps-btn-dark ps-no-print" style={{ height: 32, fontSize: 12 }}>
                      CSV
                    </button>
                  </>
                )}
              </>
            }
            metrics={presentation.metrics}
            actionsBar={
              hasCompletedResult ? (
                <ServiceResultActionsBar
                  serviceType={String(task.serviceType || "").toUpperCase()}
                  targetId={id}
                  title={`${formatService(task.serviceType)}: ${task.targetUrl}`}
                  objective={`Analyze ${formatService(task.serviceType)} findings for ${task.targetUrl} from ${verifiedExitRegion || requestedRegion || "verified exit"}.`}
                  askAiPrompt={`Explain the ${formatService(task.serviceType)} findings for ${task.targetUrl} (${verifiedExitRegion || requestedRegion || "verified exit"}) and recommend next steps.`}
                  existingProjectId={task.intelligenceProjectId || null}
                  onExport={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
                  exportLabel="Export JSON"
                  limitations={sslLimitations}
                />
              ) : null
            }
          >
            {activeTab === "overview" && (
              <div>
                {/* Execution Progress — shown prominently only while active or failed */}
                {(!isTerminal || task.status === "failed") && (
                  <section className="ns-report-section" aria-label="Execution status">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: "var(--ps-text-secondary)" }}>
                        Execution Progress
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        {executionStages.map((stage) => {
                          const color =
                            stage.state === "done"
                              ? "var(--ps-emerald, #10b981)"
                              : stage.state === "failed"
                                ? "var(--ps-accent-rose, #f43f5e)"
                                : stage.state === "current"
                                  ? "var(--ps-cyan, #06b6d4)"
                                  : "var(--ps-text-muted, #64748b)";
                          return (
                            <span
                              key={stage.key}
                              style={{
                                fontSize: 12,
                                padding: "3px 10px",
                                borderRadius: 999,
                                border: `1px solid ${stage.state === "pending" ? "var(--ps-border-subtle)" : color}`,
                                color,
                              }}
                            >
                              {stage.label}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                    {task.status === "failed" && (task.resultSummary?.message || data?.timeline?.failureDetail) && (
                      <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--ps-accent-rose, #e11d48)" }}>
                        {task.resultSummary?.message || data?.timeline?.failureDetail}
                      </p>
                    )}
                  </section>
                )}

                {/* SSL Certificate Verification Details directly on Overview */}
                {task.serviceType === "SSL_CERTIFICATE_CHECK" && sslData && (
                  <section className="ns-report-section" aria-label="Certificate details">
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
                      {sslData.trusted
                        ? <ShieldCheck size={16} style={{ color: "var(--ps-emerald)" }} />
                        : <ShieldAlert size={16} style={{ color: "var(--ps-accent-rose)" }} />}
                      <h2 className="ns-report-h2" style={{ margin: 0 }}>Certificate Details</h2>
                    </div>

                    <div className="ns-report-kv-grid">
                      <div>
                        <span className="ns-report-kv-label">Hostname</span>
                        <span className="ns-report-kv-val">{sslData.hostname || task.targetUrl}</span>
                      </div>
                      <div>
                        <span className="ns-report-kv-label">Issued To (Subject)</span>
                        <span className="ns-report-kv-val">{sslData.subject || "Not extracted"}</span>
                      </div>
                      <div>
                        <span className="ns-report-kv-label">Issued By (CA)</span>
                        <span className="ns-report-kv-val">{sslData.issuer ? formatIssuerShort(sslData.issuer) : "Not extracted"}</span>
                      </div>
                      <div>
                        <span className="ns-report-kv-label">Validity Period</span>
                        <span className="ns-report-kv-val">
                          {sslData.validFrom || sslData.validTo
                            ? `${formatDateShort(sslData.validFrom)} → ${formatDateShort(sslData.validTo)}`
                            : "Not recorded"}
                        </span>
                      </div>
                      {Array.isArray(sslData.subjectAltNames) && sslData.subjectAltNames.length > 0 && (
                        <div>
                          <span className="ns-report-kv-label">Subject Alt Names ({sslData.subjectAltNames.length})</span>
                          <span className="ns-report-kv-val">
                            {sslData.subjectAltNames.slice(0, 4).join(", ")}
                            {sslData.subjectAltNames.length > 4 ? ` (+${sslData.subjectAltNames.length - 4} more)` : ""}
                          </span>
                        </div>
                      )}
                      {sslData.fingerprintSha256 && (
                        <div>
                          <span className="ns-report-kv-label">SHA-256 Fingerprint</span>
                          <span className="ns-report-kv-val" style={{ fontFamily: "monospace", fontSize: 12 }}>
                            {shortFingerprint(sslData.fingerprintSha256)}
                          </span>
                        </div>
                      )}
                    </div>

                    {sslData.daysRemaining != null && (
                      <div style={{ marginTop: 16 }}>
                        <ValidityGaugeBar
                          daysRemaining={Number(sslData.daysRemaining)}
                          totalDays={
                            sslData.validFrom && sslData.validTo
                              ? Math.max(1, Math.round((new Date(sslData.validTo).getTime() - new Date(sslData.validFrom).getTime()) / 86400000))
                              : Math.max(90, Math.abs(Number(sslData.daysRemaining)) || 90)
                          }
                          warningDays={14}
                          validFromLabel={formatDateShort(sslData.validFrom)}
                          validToLabel={formatDateShort(sslData.validTo)}
                          statusLabel={formatSslExpiration({
                            lastCertificateStatus: presentation?.sslKey,
                            lastDaysRemaining: sslData.daysRemaining,
                            lastValidTo: sslData.validTo,
                          })}
                        />
                      </div>
                    )}

                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 16 }}>
                      <Link
                        className="ps-btn-dark"
                        to={`/client/ssl-monitors/new?url=${encodeURIComponent(task.targetUrl)}${requestedRegion ? `&region=${encodeURIComponent(requestedRegion)}` : ""}`}
                      >
                        Start Continuous SSL Monitoring
                      </Link>
                      <button type="button" className="ps-btn-dark" onClick={() => setActiveTab("evidence")}>
                        Inspect Raw Certificate Record
                      </button>
                    </div>
                  </section>
                )}

                {/* Performance GTmetrix-style timing breakdown, top issues & latency trend */}
                {task.serviceType === "performance_testing" && hasCompletedResult && (() => {
                  const evMetrics = data?.evidence?.metrics || {};
                  const evRows = data?.evidence?.executions || [];
                  const totalMs = evMetrics.averageLatencyMs ?? result?.latencyMs ?? null;
                  const dns = evMetrics.averageDnsLookupMs;
                  const tcp = evMetrics.averageTcpConnectMs;
                  const tls = evMetrics.averageTlsHandshakeMs;
                  const ttfb = evMetrics.averageTtfbMs;
                  const dl = evMetrics.averageContentDownloadMs;
                  const phases = [];
                  if (Number.isFinite(dns) && dns > 0) phases.push({ key: "dns", label: "DNS Lookup", ms: dns });
                  if (Number.isFinite(tcp) && tcp > 0) phases.push({ key: "tcp", label: "TCP Connect", ms: tcp });
                  if (Number.isFinite(tls) && tls > 0) phases.push({ key: "tls", label: "TLS Handshake", ms: tls });
                  if (Number.isFinite(ttfb) && ttfb > 0) {
                    const pre = (dns || 0) + (tcp || 0) + (tls || 0);
                    const waitMs = pre > 0 && ttfb > pre ? ttfb - pre : ttfb;
                    phases.push({ key: "ttfb", label: pre > 0 ? "Server Wait" : "TTFB", ms: waitMs });
                  }
                  if (Number.isFinite(dl) && dl > 0) {
                    phases.push({ key: "download", label: "Content Download", ms: dl });
                  } else if (phases.length > 0 && Number.isFinite(totalMs) && totalMs > phases.reduce((s, p) => s + p.ms, 0)) {
                    phases.push({ key: "download", label: "Transfer / Remaining", ms: totalMs - phases.reduce((s, p) => s + p.ms, 0) });
                  }

                  const issues = [];
                  const httpCode = result?.statusCode ?? data?.evidence?.httpStatus;
                  if (httpCode >= 400) {
                    issues.push({ severity: "high", tag: "HTTP", title: `Target returned HTTP ${httpCode}`, detail: "Server returned an error response; inspect application logs or firewall/rate-limit rules." });
                  }
                  if (evMetrics.successRatePercent != null && evMetrics.successRatePercent < 100) {
                    issues.push({ severity: evMetrics.successRatePercent < 80 ? "high" : "med", tag: "RELIABILITY", title: `${100 - evMetrics.successRatePercent}% of requests failed`, detail: "Repeat checks or compare across regions to separate transient blips from server errors." });
                  }
                  if (Number.isFinite(ttfb) && ttfb > 600) {
                    issues.push({ severity: ttfb > 1200 ? "high" : "med", tag: "TTFB", title: `Slow initial server response (${Math.round(ttfb)} ms TTFB)`, detail: "Reduce backend processing time, enable HTTP caching/CDN edge caching, or optimize database queries." });
                  } else if (Number.isFinite(totalMs) && totalMs > 1500) {
                    issues.push({ severity: totalMs > 3000 ? "high" : "med", tag: "LATENCY", title: `High total response time (${Math.round(totalMs)} ms)`, detail: "Investigate server latency, payload size, or network distance from the tested region." });
                  }
                  if (Number.isFinite(evMetrics.transferredBytes) && evMetrics.transferredBytes > 1024 * 1024) {
                    issues.push({ severity: "med", tag: "PAYLOAD", title: `Large response payload (${formatBytesShort(evMetrics.transferredBytes)})`, detail: "Enable gzip/Brotli compression and trim unnecessary HTML or JSON fields." });
                  }
                  if (evMetrics.consistencyScorePercent != null && evMetrics.consistencyScorePercent < 75 && evRows.length >= 2) {
                    issues.push({ severity: "low", tag: "VARIANCE", title: `Variable response times (${evMetrics.consistencyScorePercent}% consistency)`, detail: `Latency ranged from ${evMetrics.minLatencyMs ?? "—"} ms to ${evMetrics.maxLatencyMs ?? "—"} ms across ${evRows.length} requests.` });
                  }
                  if (issues.length === 0) {
                    issues.push({ severity: "low", tag: "OK", title: "No major HTTP timing bottlenecks detected", detail: `Measured ${totalMs != null ? `${Math.round(totalMs)} ms` : "response"} with HTTP ${httpCode ?? "OK"} from ${verifiedExitRegion || requestedRegion || "selected source"}.` });
                  }

                  const trendPoints = evRows
                    .filter((r) => typeof r.latencyMs === "number" && Number.isFinite(r.latencyMs))
                    .map((r, i) => ({
                      key: r.execution ?? i,
                      value: r.latencyMs,
                      label: `Run #${r.execution ?? i + 1}`,
                      shortTime: r.completedAt ? new Date(r.completedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : `#${r.execution ?? i + 1}`,
                      failed: r.success === false,
                    }));

                  return (
                    <>
                      <section className="ns-report-section" aria-label="Timing phase breakdown">
                        <TimingBreakdownBar
                          phases={phases}
                          totalMs={totalMs}
                          note={
                            phases.length > 0
                              ? "Network HTTP/socket timings measured by NetShare — does not represent browser Core Web Vitals (FCP/LCP/CLS) unless an external Lighthouse/PageSpeed audit is run."
                              : "Only total HTTP latency was reported by this probe; DNS/TCP/TLS sub-phases were not measured separately."
                          }
                        />
                        {trendPoints.length >= 2 && (
                          <div style={{ marginTop: 18 }}>
                            <ResponseAreaChart points={trendPoints} label="Request latency across repeated runs" />
                          </div>
                        )}
                      </section>

                      <section className="ns-report-section" aria-label="Top performance issues and response details">
                        <div className="ns-vis-perf-split">
                          <div>
                            <h2 className="ns-report-h2">Top issues &amp; bottlenecks</h2>
                            <div className="ns-vis-issue-list">
                              {issues.map((item, idx) => (
                                <div className="ns-vis-issue-row" key={idx}>
                                  <span className={`ns-vis-issue-badge ${item.severity}`}>
                                    {item.severity === "high" ? "High" : item.severity === "med" ? "Med" : "Low"}
                                  </span>
                                  <div className="ns-vis-issue-body">
                                    <span className="ns-vis-issue-title">
                                      {item.title}
                                      <span className="ns-vis-issue-tag">{item.tag}</span>
                                    </span>
                                    <span className="ns-vis-issue-detail">{item.detail}</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                            <div className="ns-vis-perf-actions">
                              <Link
                                className="ps-btn-dark"
                                to={`/client/submit-task?targetUrl=${encodeURIComponent(task.targetUrl)}&serviceType=performance_testing&targetRegion=${encodeURIComponent(requestedRegion || "")}`}
                              >
                                Repeat test
                              </Link>
                              <Link
                                className="ps-btn-dark"
                                to={`/client/submit-task?targetUrl=${encodeURIComponent(task.targetUrl)}&serviceType=performance_testing&multiRegion=1`}
                              >
                                Compare regions
                              </Link>
                              <Link
                                className="ps-btn-dark"
                                to={`/client/uptime-monitors/new?targetUrl=${encodeURIComponent(task.targetUrl)}&targetRegion=${encodeURIComponent(requestedRegion || "")}`}
                              >
                                Monitor uptime
                              </Link>
                            </div>
                          </div>

                          <aside className="ns-vis-perf-details" aria-label="Response details">
                            <div className="ns-vis-perf-details-head">
                              <h3>Response Details</h3>
                              <span>{evRows.length || 1} request{(evRows.length || 1) === 1 ? "" : "s"}</span>
                            </div>

                            {Number.isFinite(totalMs) && Number.isFinite(ttfb) && totalMs > 0 && (() => {
                              const ttfbPct = Math.min(100, Math.max(0, Math.round((ttfb / totalMs) * 100)));
                              const dlPct = Math.max(0, 100 - ttfbPct);
                              return (
                                <div className="ns-vis-perf-metric">
                                  <div className="ns-vis-perf-metric-row">
                                    <span>Time to First Byte vs Transfer</span>
                                    <strong>{ttfbPct}% / {dlPct}%</strong>
                                  </div>
                                  <div className="ns-vis-perf-bar" role="img" aria-label={`TTFB ${ttfbPct} percent, transfer ${dlPct} percent`}>
                                    <span className="ns-vis-perf-bar-fill is-ttfb" style={{ width: `${ttfbPct}%` }} />
                                    <span className="ns-vis-perf-bar-fill is-download" style={{ width: `${dlPct}%` }} />
                                  </div>
                                </div>
                              );
                            })()}

                            {Number.isFinite(evMetrics.transferredBytes) && (
                              <div className="ns-vis-perf-metric">
                                <div className="ns-vis-perf-metric-row">
                                  <span>Total Response Size</span>
                                  <strong>{formatBytesShort(evMetrics.transferredBytes)}</strong>
                                </div>
                                <div className="ns-vis-perf-bar">
                                  <span
                                    className="ns-vis-perf-bar-fill is-rate"
                                    style={{ width: `${Math.min(100, Math.max(6, Math.round((evMetrics.transferredBytes / (1024 * 1024)) * 100)))}%` }}
                                  />
                                </div>
                              </div>
                            )}

                            <div className="ns-vis-perf-meta">
                              <div>
                                <span>Throughput</span>
                                <strong>{formatRateShort(evMetrics.throughputBytesPerSec)}</strong>
                              </div>
                              <div>
                                <span>Total Latency</span>
                                <strong>{totalMs != null ? `${Math.round(totalMs)} ms` : "Not measured"}</strong>
                              </div>
                              <div>
                                <span>Consistency</span>
                                <strong>
                                  {evMetrics.consistencyScorePercent != null && evRows.length >= 2
                                    ? `${evMetrics.consistencyScorePercent}%`
                                    : "Single sample"}
                                </strong>
                              </div>
                              <div>
                                <span>Origin Source</span>
                                <strong>{executionSource === "cloud" ? "NetShare Cloud" : executionSource === "external" ? "External Probe" : "Android Node"}</strong>
                              </div>
                            </div>
                          </aside>
                        </div>
                      </section>
                    </>
                  );
                })()}

                {/* Localization Testing comparison table directly on Overview */}
                {task.serviceType === "localization_testing" && hasCompletedResult && (() => {
                  const l10n = data?.evidence?.localizationSummary || {};
                  const evRows = data?.evidence?.executions || [];
                  const warnings = Array.isArray(l10n.warnings) ? l10n.warnings : [];
                  return (
                    <section className="ns-report-section" aria-label="Language and locale comparison">
                      <h2 className="ns-report-h2">Language &amp; locale comparison</h2>
                      {warnings.length > 0 && (
                        <div className="ns-vis-issue-list" style={{ marginBottom: 14 }}>
                          {warnings.map((w, i) => (
                            <div className="ns-vis-issue-row" key={i}>
                              <span className="ns-vis-issue-badge med">Review</span>
                              <div className="ns-vis-issue-body">
                                <span className="ns-vis-issue-title">Locale signal issue</span>
                                <span className="ns-vis-issue-detail">{w}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {evRows.length > 0 && (
                        <div style={{ overflowX: "auto" }}>
                          <table className="ev-table">
                            <thead>
                              <tr>
                                <th>Run</th>
                                <th>Region</th>
                                <th>HTML lang</th>
                                <th>Content-Language</th>
                                <th>Meta lang</th>
                                <th>Direction</th>
                                <th>Hreflang alternates</th>
                              </tr>
                            </thead>
                            <tbody>
                              {evRows.map((row, idx) => (
                                <tr key={idx}>
                                  <td>#{row.execution ?? idx + 1}</td>
                                  <td>{verifiedExitRegion || requestedRegion || "—"}</td>
                                  <td>{row.serviceEvidence?.htmlLanguage || "Not declared"}</td>
                                  <td>{row.serviceEvidence?.contentLanguage || "Not set"}</td>
                                  <td>{row.serviceEvidence?.metaLanguage || "Not set"}</td>
                                  <td>{(row.serviceEvidence?.textDirection || "Not declared").toUpperCase()}</td>
                                  <td>
                                    {row.serviceEvidence?.hreflangCount ?? 0}
                                    {Array.isArray(row.serviceEvidence?.hreflangLocales) && row.serviceEvidence.hreflangLocales.length > 0
                                      ? ` (${row.serviceEvidence.hreflangLocales.slice(0, 6).join(", ")})`
                                      : ""}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      <p className="ns-vis-note" style={{ marginTop: 10 }}>
                        Static HTTP header and HTML inspection only — does not verify client-side i18n translation bundles, currency formatting, or untranslated UI strings rendered by JavaScript.
                      </p>
                    </section>
                  );
                })()}

                {task.serviceType === "performance_testing" && data?.groupComparison?.regions?.length > 1 && (
                  <section className="ns-report-section" aria-label="Regional Latency Comparison">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 8 }}>
                      <h2 className="ns-report-h2" style={{ margin: 0 }}>Regional Latency Comparison</h2>
                      <span style={{ fontSize: 12, color: "var(--ps-text-muted)" }}>
                        {data.groupComparison.completedRegions}/{data.groupComparison.totalRegions} regions completed
                      </span>
                    </div>
                    <p className="ns-report-lead" style={{ marginBottom: 8 }}>{data.groupComparison.conclusion}</p>
                    <p style={{ margin: "0 0 12px", fontSize: 12.5, color: "var(--ps-text-muted)" }}>
                      {data.groupComparison.conditionDisclosure}
                    </p>
                    <div style={{ overflowX: "auto" }}>
                      <table className="ev-table">
                        <thead>
                          <tr>
                            <th>Region</th>
                            <th>Status</th>
                            <th>HTTP</th>
                            <th>Avg Latency</th>
                            <th>Success</th>
                            <th>TTFB</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.groupComparison.regions.map((r) => (
                            <tr key={r.taskId}>
                              <td>
                                {r.taskId === id ? (
                                  <strong>{r.displayRegion} (Current)</strong>
                                ) : (
                                  <Link to={`/client/tasks/${r.taskId}`} style={{ color: "var(--ps-cyan)" }}>{r.displayRegion}</Link>
                                )}
                              </td>
                              <td>{r.status}</td>
                              <td>{r.httpStatus ?? "—"}</td>
                              <td>{r.averageLatencyMs != null ? `${r.averageLatencyMs} ms` : "—"}</td>
                              <td>{r.successRatePercent != null ? `${r.successRatePercent}%` : "—"}</td>
                              <td>{r.averageTtfbMs != null ? `${r.averageTtfbMs} ms` : "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {isPublicFetch && hasCompletedResult && (
                  <section className="ns-report-section" aria-label="Content summary">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 10 }}>
                      <h2 className="ns-report-h2" style={{ margin: 0 }}>Extracted Document Snapshot</h2>
                      <button type="button" className="ps-btn-dark" onClick={() => setActiveTab("details")}>
                        Open Full Reader &amp; Structured Tables
                      </button>
                    </div>
                    <p className="ns-report-lead" style={{ marginBottom: 0 }}>
                      {(publicFetch?.extracted?.plainText || publicFetch?.textContent || "Document retrieved. Open Detailed Results to inspect formatted text, links, and tables.").slice(0, 380)}
                      {((publicFetch?.extracted?.plainText || publicFetch?.textContent || "").length > 380) ? "…" : ""}
                    </p>
                  </section>
                )}

                {showConsolidatedGroupReport && (groupSummary?.consolidatedReport || data?.consolidatedReport) && (
                  <section className="ns-report-section">
                    <ConsolidatedReportCard
                      report={
                        (task?.executionGroupId ? groupSummary?.consolidatedReport : null) ||
                        data.consolidatedReport
                      }
                      groupSummary={task?.executionGroupId ? groupSummary : null}
                      currentTaskId={id}
                      onDownloadGroupReport={downloadGroupReport}
                    />
                  </section>
                )}

                <ServiceAiInsightCard
                  serviceType={String(task.serviceType || "").toUpperCase()}
                  targetId={id}
                  targetLabel={task.targetUrl}
                  enabled={hasCompletedResult}
                  disabledMessage={insightDisabledMessage}
                />

                {/* Clean Collapsible Technical Execution Provenance */}
                <details className="ns-report-advanced">
                  <summary>
                    Advanced execution details · {task.estimatedCost ?? 0} credits · {executionSourceLabel}
                  </summary>
                  <div className="ns-report-kv-grid">
                    <div>
                      <span className="ns-report-kv-label">Target URL</span>
                      <span className="ns-report-kv-val">
                        <a href={task.targetUrl} target="_blank" rel="noreferrer" style={{ color: "var(--ps-cyan, #06b6d4)" }}>
                          {task.targetUrl} <ExternalLink size={11} style={{ verticalAlign: "middle" }} />
                        </a>
                      </span>
                    </div>
                    <div>
                      <span className="ns-report-kv-label">Requested Region</span>
                      <span className="ns-report-kv-val">{requestedRegion || "Automatic"}</span>
                    </div>
                    <div>
                      <span className="ns-report-kv-label">Verified Exit Region</span>
                      <span className="ns-report-kv-val">
                        {verifiedExitRegion || (executionSource === "cloud" ? "NetShare Cloud" : !isTerminal ? "Pending verification" : "Not measured")}
                      </span>
                    </div>
                    {assignedNodeRegion && executionSource === "node" && (
                      <div>
                        <span className="ns-report-kv-label">Assigned Node Region</span>
                        <span className="ns-report-kv-val">{assignedNodeRegion}</span>
                      </div>
                    )}
                    <div>
                      <span className="ns-report-kv-label">Execution Source</span>
                      <span className="ns-report-kv-val">{executionSourceLabel}</span>
                    </div>
                    <div>
                      <span className="ns-report-kv-label">Report / Task ID</span>
                      <span className="ns-report-kv-val">
                        <code style={{ fontSize: 12 }}>{task._id}</code>{" "}
                        <button
                          type="button"
                          onClick={handleCopyId}
                          title="Copy Task ID"
                          style={{ background: "none", border: "none", color: "var(--ps-text-muted)", cursor: "pointer", verticalAlign: "middle" }}
                        >
                          {copiedId ? <Check size={13} style={{ color: "#10b981" }} /> : <Copy size={13} />}
                        </button>
                      </span>
                    </div>
                  </div>

                  {(task.regionalUptimeMonitorId || task.contentChangeMonitorId || task.ecommerceMonitorId || task.sslCertificateMonitorId || task.intelligenceProjectId) && (
                    <div className="ns-details-context-links" style={{ marginTop: 14 }}>
                      {task.regionalUptimeMonitorId && <Link className="ps-btn-dark" to={`/client/uptime-monitors/${task.regionalUptimeMonitorId}`}>View uptime monitor</Link>}
                      {task.contentChangeMonitorId && <Link className="ps-btn-dark" to={`/client/content-monitors/${task.contentChangeMonitorId}`}>View content monitor</Link>}
                      {task.ecommerceMonitorId && <Link className="ps-btn-dark" to={`/client/ecommerce-monitors/${task.ecommerceMonitorId}`}>View e-commerce monitor</Link>}
                      {task.sslCertificateMonitorId && <Link className="ps-btn-dark" to={`/client/ssl-monitors/${task.sslCertificateMonitorId}`}>View SSL monitor</Link>}
                      {task.intelligenceProjectId && <Link className="ps-btn-white" to={`/client/intelligence/projects/${task.intelligenceProjectId}`}>Open project</Link>}
                    </div>
                  )}
                </details>
              </div>
            )}

            {activeTab === "details" && (
              <div style={{ display: "grid", gap: 16, paddingTop: 16 }}>
                <ServiceDomainResultPanels task={task} result={result} />
                {isPublicFetch && result && (
                  <PublicFetchViewer
                    task={task}
                    taskId={id}
                    detail={detail}
                    publicFetch={publicFetch}
                    onError={setError}
                  />
                )}
                {isBrowserInspect && result && !detail?.categoryScores && (
                  <BrowserPageInspectResult
                    taskId={id}
                    result={result.browserPageInspect}
                    success={result.success === true}
                    detail={detail}
                    task={task}
                    accessibilityReport={data?.accessibilityReport || null}
                  />
                )}
                {!isPublicFetch && (!isBrowserInspect || Boolean(detail?.categoryScores)) && (
                  <ResultEvidence task={task} evidence={data?.evidence} hideSummaryStrip />
                )}
              </div>
            )}

            {activeTab === "history" && (
              <div className="ns-report-cols" style={{ paddingTop: 18 }}>
                <section aria-label="Execution timeline">
                  <h2 className="ns-report-h2">Execution Timeline</h2>
                  <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                      <span style={{ color: "var(--ps-text-muted)" }}>Submitted</span>
                      <strong>{new Date(task.createdAt).toLocaleString()}</strong>
                    </div>
                    {data?.timeline?.routingStartedAt && (
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <span style={{ color: "var(--ps-text-muted)" }}>Routing started</span>
                        <strong>{new Date(data.timeline.routingStartedAt).toLocaleString()}</strong>
                      </div>
                    )}
                    {result?.completedAt && (
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <span style={{ color: "var(--ps-text-muted)" }}>Completed</span>
                        <strong>{new Date(result.completedAt).toLocaleString()}</strong>
                      </div>
                    )}
                    {Array.isArray(data?.timeline?.stateHistory) && data.timeline.stateHistory.length > 0 && (
                      <details className="ns-report-advanced" style={{ marginTop: 6 }}>
                        <summary>Technical state transitions ({data.timeline.stateHistory.length})</summary>
                        <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
                          {data.timeline.stateHistory.map((step, idx) => (
                            <div key={idx} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                              <span style={{ color: "var(--ps-text-secondary)" }}>{step.from} → <strong>{step.to}</strong> {step.reason ? `(${step.reason})` : ""}</span>
                              <span style={{ color: "var(--ps-text-muted)", whiteSpace: "nowrap" }}>{step.timestamp ? new Date(step.timestamp).toLocaleTimeString() : ""}</span>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                </section>

                <section aria-label="Billing information">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                    <h2 className="ns-report-h2" style={{ margin: 0 }}>Billing &amp; Ledger</h2>
                    <Link to="/client/wallet" style={{ fontSize: 12, fontWeight: 600, color: "var(--ps-emerald)" }}>View wallet</Link>
                  </div>
                  <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span style={{ color: "var(--ps-text-muted)" }}>Task Cost</span>
                      <strong>{data?.billing?.estimatedCost ?? task.estimatedCost} credits</strong>
                    </div>
                    {(data?.billing?.transactions || []).map((tx) => (
                      <div key={tx._id} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12.5 }}>
                        <span style={{ color: "var(--ps-text-secondary)" }}>{tx.description}</span>
                        <strong style={{ color: tx.type === "credit" ? "#10b981" : "#f43f5e", whiteSpace: "nowrap" }}>
                          {tx.type === "credit" ? "+" : "-"}{tx.amount} credits
                        </strong>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}

            {activeTab === "evidence" && (
              <div style={{ display: "grid", gap: 16, paddingTop: 16 }}>
                <ResultEvidence task={task} evidence={data?.evidence} />
              </div>
            )}
          </ServiceResultShell>
        )}
      </div>
    </ClientLayout>
  );
}
