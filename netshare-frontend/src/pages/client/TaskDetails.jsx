import ReviewDataBanner from "./ReviewDataBanner";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Download,
  RefreshCcw,
  ExternalLink,
  Copy,
  Check,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { preparePublicFetchResult } from "./publicDataFetchView.js";
import PublicFetchViewer from "./PublicFetchViewer.jsx";
import BrowserPageInspectResult from "./BrowserPageInspectResult.jsx";
import AccessibilityResultView from "./AccessibilityResultView.jsx";
import { downloadJson } from "./monitorExport.js";
import { ResultEvidence } from "./ResultEvidence";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import ServiceResultShell from "../../components/client/ServiceResultShell";
import ConsolidatedReportCard from "../../components/client/ConsolidatedReportCard";
import ServiceDomainResultPanels from "../../components/client/ServiceDomainResultPanels";
import { useSocket } from "../../context/socketState";
import "./TaskDetails.css";

const terminalStates = new Set(["completed", "settled", "failed", "cancelled"]);
const val = (item) =>
  item === null || item === undefined || item === ""
    ? "Not measured"
    : String(item);
const formatService = (service) =>
  String(service || "Unknown service")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());

const buildExecutionStages = (task, timeline, result) => {
  const status = String(task?.status || "pending");
  const routingStatus = String(timeline?.routingStatus || "");
  const isFailed = status === "failed" || status === "cancelled";
  const isDone = ["completed", "settled"].includes(status);
  const reachedNode = Boolean(task?.assignedNodeId) || status !== "pending";
  const reachedConnect = ["negotiating", "active", "completed"].includes(routingStatus) || status === "running" || isDone || (isFailed && routingStatus !== "");
  const reachedExec = status === "running" || routingStatus === "active" || isDone || Boolean(result);

  return [
    { key: "queued", label: "Task queued", state: "done" },
    { key: "assigned", label: "Node assigned", state: reachedNode ? "done" : "current" },
    { key: "connect", label: "Connecting node", state: reachedConnect ? (status === "assigned" && !isDone && !isFailed ? "current" : "done") : (reachedNode && !isFailed ? "current" : "pending") },
    { key: "execute", label: "Executing request", state: reachedExec ? (isDone || Boolean(result) ? "done" : "current") : "pending" },
    {
      key: "terminal",
      label: isFailed ? "Failed" : "Completed",
      state: isDone ? "done" : isFailed ? "failed" : "pending",
    },
  ];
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
      const response = await axiosInstance.get(
        `/tasks/${encodeURIComponent(id)}`
      );
      setData(response.data);
      setError("");
    } catch (failure) {
      setError(
        failure.response?.data?.message || "Could not load task details"
      );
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
    regionAttribution.assignedNodeRegion ||
    detail?.nodeRegion ||
    (task?.assignedNodeId?.egressVerified && task?.assignedNodeId?.egressCountryName && task?.assignedNodeId?.egressCountryName !== "Unknown"
      ? task.assignedNodeId.egressCountryName
      : task?.assignedNodeId?.deviceObservedCountryName && task?.assignedNodeId?.deviceObservedCountryName !== "Unknown"
        ? task.assignedNodeId.deviceObservedCountryName
        : task?.assignedNodeId?.region && task.assignedNodeId.region !== "Unknown"
          ? task.assignedNodeId.region
          : null);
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
      ? (detail?.dataSource || "NetShare Cloud Executor")
      : executionSource === "external"
        ? (detail?.dataSource || `External Provider (${result?.providerIdentity || task?.externalProvider || "globalping"})`)
        : detail?.dataSource ||
          (result?.observedExitCountry && result?.observedExitCountry !== "Unknown"
            ? `Android Node (${task?.assignedNodeId?.deviceName || "Device"})`
            : task?.assignedNodeId
              ? `Android Node (${task.assignedNodeId.deviceName || "Assigned"})`
              : "Pending assignment");
  const executionStages = buildExecutionStages(task, data?.timeline, result);
  const insightDisabledMessage = !isTerminal
    ? "AI insights will be available after execution completes."
    : "AI analysis requires completed execution results. This task failed before returning a payload.";

  return (
    <ClientLayout pageTitle="Service Result" pageSubtitle="">
      <div className="ps-details-page"><ReviewDataBanner />
        {error && <div className="ps-alert error">{error}</div>}
        {loading && <div className="ps-loading-state">Loading task data...</div>}
        {!loading && !error && !task && (
          <div className="ps-card" style={{ padding: 22 }}>
            <p style={{ margin: "0 0 12px", color: "#94a3b8" }}>Task not found or not available to this account.</p>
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

        {task && !isAccessibility && (
          <ServiceResultShell
            backTo="/client/tasks"
            backLabel="Tasks"
            serviceTitle={formatService(task.serviceType)}
            targetTitle={task.targetUrl}
            statusLabel={task.status}
            statusTone={["completed", "settled"].includes(task.status) ? "good" : task.status === "failed" ? "bad" : "warn"}
            lastExecutedLabel={executedTimestamp ? "Last executed" : "Submitted"}
            lastExecutedAt={executedTimestamp ? new Date(executedTimestamp).toLocaleString() : new Date(task.createdAt).toLocaleString()}
            region={verifiedExitRegion || null}
            regionLabel="Verified exit region"
            activeTab={activeTab}
            onTabChange={setActiveTab}
            headerActions={
              <>
                <button type="button" onClick={load} className="ps-btn-dark">
                  <RefreshCcw size={14} /> Refresh
                </button>
                {["completed", "settled", "failed"].includes(task?.status) && (
                  <>
                    <button
                      type="button"
                      onClick={() => downloadReport("csv")}
                      className="ps-btn-dark ps-no-print"
                    >
                      <Download size={14} /> CSV
                    </button>
                    <button type="button" onClick={() => downloadReport("pdf")} className="ps-btn-dark ps-no-print">
                      <Download size={14} /> PDF
                    </button>
                    <button type="button" onClick={() => downloadReport("html")} className="ps-btn-dark ps-no-print">
                      <Download size={14} /> HTML
                    </button>
                    <button type="button" onClick={() => downloadReport("md")} className="ps-btn-dark ps-no-print">
                      <Download size={14} /> MD
                    </button>
                  </>
                )}
              </>
            }
            metrics={[
              { label: "HTTP Status", value: val(result?.statusCode || publicFetch?.httpStatus || detail?.httpStatus) },
              { label: "Latency", value: result?.latencyMs != null ? `${result.latencyMs} ms` : "Not measured" },
              {
                label: "Execution Region",
                value: verifiedExitRegion || (!isTerminal ? "Pending verification" : "Not measured"),
              },
              { label: "Cost", value: `${task.estimatedCost ?? 0} credits` },
            ]}
            actionsBar={
              hasCompletedResult ? (
                <ServiceResultActionsBar
                  serviceType={String(task.serviceType || "").toUpperCase()}
                  targetId={id}
                  title={`${formatService(task.serviceType)}: ${task.targetUrl}`}
                  objective={`Analyze ${formatService(task.serviceType)} findings for ${task.targetUrl} from ${verifiedExitRegion || requestedRegion || "Unknown"}.`}
                  askAiPrompt={`Explain the ${formatService(task.serviceType)} result for ${task.targetUrl} (${verifiedExitRegion || requestedRegion || "Unknown"}) and highlight key findings and limitations.`}
                  executedAt={executedTimestamp}
                  region={verifiedExitRegion || assignedNodeRegion || requestedRegion}
                  nodeEvidence={executionSourceLabel}
                  existingProjectId={task.intelligenceProjectId || null}
                  onExport={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
                  exportLabel="Export JSON"
                  limitations={
                    task.serviceType === "SSL_CERTIFICATE_CHECK"
                      ? ["A valid TLS certificate secures transport encryption and domain identity only—it does not establish overall site security."]
                      : []
                  }
                />
              ) : null
            }
          >
            {activeTab === "overview" && (
              <div style={{ display: "grid", gap: 16 }}>
                <div
                  className="ps-card"
                  style={{
                    padding: "14px 18px",
                    display: "grid",
                    gap: 10,
                  }}
                  aria-label="Execution progress"
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ps-text-secondary, #cbd5e1)" }}>
                      Execution Stage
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
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                              fontSize: 12,
                              padding: "4px 10px",
                              borderRadius: 6,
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
                    <div style={{ fontSize: 12.5, color: "#fda4af" }}>
                      {task.resultSummary?.message || data?.timeline?.failureDetail}
                    </div>
                  )}
                </div>

                {task.serviceType === "performance_testing" && data?.performanceAnalysis?.conclusion && (
                  <div className="ps-card" style={{ padding: "14px 18px", borderLeft: "3px solid var(--ps-emerald)" }}>
                    <div className="ps-meta-label" style={{ marginBottom: 4 }}>PERFORMANCE CONCLUSION</div>
                    <p style={{ margin: 0, fontSize: 14, color: "var(--ps-text-primary)", fontWeight: 500 }}>
                      {data.performanceAnalysis.conclusion}
                    </p>
                    {(data.performanceAnalysis.findings?.length > 0 || data.performanceAnalysis.recommendations?.length > 0) && (
                      <div style={{ display: "grid", gap: 6, marginTop: 10, fontSize: 13, color: "var(--ps-text-secondary)" }}>
                        {data.performanceAnalysis.findings?.map((f, i) => <div key={`f-${i}`}>• {f}</div>)}
                        {data.performanceAnalysis.recommendations?.map((r, i) => <div key={`r-${i}`} style={{ color: "var(--ps-emerald)" }}>→ {r}</div>)}
                      </div>
                    )}
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
                      <Link
                        className="ps-btn-white"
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
                        Create uptime monitor
                      </Link>
                    </div>
                  </div>
                )}

                {task.serviceType === "performance_testing" && data?.groupComparison?.regions?.length > 1 && (
                  <div className="ps-card" style={{ padding: 18 }}>
                    <div className="ps-card-header-clean" style={{ marginBottom: 10 }}>
                      <h2 className="ps-card-title">Regional Latency Comparison</h2>
                      <span className="ps-meta-label">{data.groupComparison.completedRegions}/{data.groupComparison.totalRegions} completed</span>
                    </div>
                    <p style={{ margin: "0 0 10px", fontSize: 13.5, color: "var(--ps-text-primary)" }}>{data.groupComparison.conclusion}</p>
                    <p style={{ margin: "0 0 12px", fontSize: 12, color: "var(--ps-text-muted)" }}>{data.groupComparison.conditionDisclosure}</p>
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
                  </div>
                )}

                {(groupSummary?.consolidatedReport || data?.consolidatedReport) && (
                  <ConsolidatedReportCard
                    report={
                      (task?.executionGroupId ? groupSummary?.consolidatedReport : null) ||
                      data.consolidatedReport
                    }
                    groupSummary={task?.executionGroupId ? groupSummary : null}
                    currentTaskId={id}
                    onDownloadGroupReport={downloadGroupReport}
                  />
                )}

                <ServiceAiInsightCard
                  serviceType={String(task.serviceType || "").toUpperCase()}
                  targetId={id}
                  targetLabel={task.targetUrl}
                  enabled={hasCompletedResult}
                  disabledMessage={insightDisabledMessage}
                />

                <div className="ps-card" style={{ padding: 18 }}>
                  <div className="ps-meta-grid">
                    <div className="ps-meta-item">
                      <span className="ps-meta-label">TARGET URL</span>
                      <div className="ps-meta-url-wrap" style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                        <ExternalLink size={14} style={{ color: "#06b6d4" }} />
                        <a className="ps-meta-url-value" href={task.targetUrl} target="_blank" rel="noreferrer">{task.targetUrl}</a>
                      </div>
                    </div>
                    <div className="ps-meta-item">
                      <span className="ps-meta-label">REQUESTED REGION</span>
                      <span className="ps-meta-value">{val(requestedRegion)}</span>
                    </div>
                    <div className="ps-meta-item">
                      <span className="ps-meta-label">ASSIGNED NODE REGION</span>
                      <span className="ps-meta-value">
                        {assignedNodeRegion || (task.assignedNodeId ? "Unverified" : "Unassigned")}
                      </span>
                    </div>
                    <div className="ps-meta-item">
                      <span className="ps-meta-label">VERIFIED EXIT REGION</span>
                      <span className="ps-meta-value">
                        {verifiedExitRegion || (!isTerminal ? "Pending verification" : "Not measured")}
                      </span>
                    </div>
                    <div className="ps-meta-item">
                      <span className="ps-meta-label">EXECUTION SOURCE</span>
                      <span className="ps-meta-value">{executionSourceLabel}</span>
                    </div>
                    <div className="ps-meta-item ps-meta-item-id">
                      <span className="ps-meta-label">TASK ID</span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                        <code style={{ fontSize: 12, color: "#a2a6ab" }}>{task._id}</code>
                        <button type="button" onClick={handleCopyId} title="Copy Task ID" style={{ background: "none", border: "none", color: "#777d84", cursor: "pointer" }}>
                          {copiedId ? <Check size={14} style={{ color: "#10b981" }} /> : <Copy size={14} />}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="ps-details-context-links" style={{ marginTop: 14 }}>
                    {task.regionalUptimeMonitorId && <Link className="ps-btn-dark" to={`/client/uptime-monitors/${task.regionalUptimeMonitorId}`}>View uptime monitor</Link>}
                    {task.contentChangeMonitorId && <Link className="ps-btn-dark" to={`/client/content-monitors/${task.contentChangeMonitorId}`}>View content monitor</Link>}
                    {task.ecommerceMonitorId && <Link className="ps-btn-dark" to={`/client/ecommerce-monitors/${task.ecommerceMonitorId}`}>View e-commerce monitor</Link>}
                    {task.sslCertificateMonitorId && <Link className="ps-btn-dark" to={`/client/ssl-monitors/${task.sslCertificateMonitorId}`}>View SSL monitor</Link>}
                    {task.intelligenceProjectId && <Link className="ps-btn-white" to={`/client/intelligence/projects/${task.intelligenceProjectId}`}>Open project</Link>}
                  </div>
                </div>
              </div>
            )}

            {activeTab === "details" && (
              <div style={{ display: "grid", gap: 16 }}>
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
                  <ResultEvidence task={task} evidence={data?.evidence} />
                )}
              </div>
            )}

            {activeTab === "history" && (
              <div className="ps-top-cards-row">
                <section className="ps-card" style={{ padding: 20 }} aria-label="Execution timeline">
                  <h2 className="ps-card-title" style={{ marginBottom: 12 }}>Execution Timeline</h2>
                  <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                      <span style={{ color: "#94a3b8" }}>Submitted</span>
                      <strong>{new Date(task.createdAt).toLocaleString()}</strong>
                    </div>
                    {data?.timeline?.routingStartedAt && (
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <span style={{ color: "#94a3b8" }}>Routing started</span>
                        <strong>{new Date(data.timeline.routingStartedAt).toLocaleString()}</strong>
                      </div>
                    )}
                    {result?.completedAt && (
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <span style={{ color: "#94a3b8" }}>Completed</span>
                        <strong>{new Date(result.completedAt).toLocaleString()}</strong>
                      </div>
                    )}
                    {Array.isArray(data?.timeline?.stateHistory) && data.timeline.stateHistory.length > 0 && (
                      <div style={{ borderTop: "1px solid var(--ps-border-subtle)", paddingTop: 10, marginTop: 4, display: "grid", gap: 6 }}>
                        {data.timeline.stateHistory.map((step, idx) => (
                          <div key={idx} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                            <span style={{ color: "var(--ps-text-secondary)" }}>{step.from} → <strong>{step.to}</strong> {step.reason ? `(${step.reason})` : ""}</span>
                            <span style={{ color: "var(--ps-text-muted)", whiteSpace: "nowrap" }}>{step.timestamp ? new Date(step.timestamp).toLocaleTimeString() : ""}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>

                <section className="ps-card" style={{ padding: 20 }} aria-label="Billing information">
                  <div className="ps-card-header-clean" style={{ marginBottom: 12 }}>
                    <h2 className="ps-card-title">Billing &amp; Ledger</h2>
                    <Link to="/client/wallet" className="ps-meta-label" style={{ color: "var(--ps-emerald)" }}>VIEW WALLET</Link>
                  </div>
                  <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span style={{ color: "var(--ps-text-secondary)" }}>Task Cost</span>
                      <strong>{data?.billing?.estimatedCost ?? task.estimatedCost} credits</strong>
                    </div>
                    {(data?.billing?.transactions || []).map((tx) => (
                      <div key={tx._id} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12.5 }}>
                        <span style={{ color: "#d1d5db" }}>{tx.description}</span>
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
              <div style={{ display: "grid", gap: 16 }}>
                <ResultEvidence task={task} evidence={data?.evidence} />
              </div>
            )}
          </ServiceResultShell>
        )}
      </div>
    </ClientLayout>
  );
}
