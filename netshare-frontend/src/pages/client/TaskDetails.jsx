import ReviewDataBanner from "./ReviewDataBanner";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowLeft,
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
import { downloadJson } from "./monitorExport.js";
import { ResultEvidence } from "./ResultEvidence";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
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

export default function TaskDetails() {
  const { id } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState(false);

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
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [data?.task?.status, load]);

  const handleCopyId = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    }
  };

  const downloadReport = async () => {
    try {
      const response = await axiosInstance.get(
        `/tasks/${encodeURIComponent(id)}/report.csv`,
        { responseType: "blob" }
      );
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `netshare-task-${id}.csv`;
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
  const rawFetch = result?.publicFetch || result?.intelligenceFetch;
  const publicFetch = isPublicFetch
    ? preparePublicFetchResult(rawFetch, detail, result?.success === true)
    : null;

  return (
    <ClientLayout pageTitle="Task Details" pageSubtitle="">
      <div className="ps-details-page"><ReviewDataBanner />
        {/* Top Header Row */}
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Task Details &amp; Telemetry</h1>
            <p className="ps-page-subtitle">
              Verified execution measurements, HTTP evidence, and node telemetry.
            </p>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
            <Link to="/client/tasks" className="ps-btn-dark">
              <ArrowLeft size={15} />
              <span>Back to Tasks</span>
            </Link>
            <button type="button" onClick={load} className="ps-btn-dark">
              <RefreshCcw size={14} />
              <span>Refresh</span>
            </button>
            {["completed", "settled", "failed"].includes(task?.status) && (
              <>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="ps-btn-dark ps-no-print"
                >
                  <span>Print / PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
                  className="ps-btn-dark ps-no-print"
                >
                  <Download size={15} />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  onClick={downloadReport}
                  className="ps-btn-accent ps-no-print"
                >
                  <Download size={15} />
                  <span>Export CSV</span>
                </button>
              </>
            )}
          </div>
        </div>

        {error && <div className="ps-alert error">{error}</div>}
        {loading && <div className="ps-loading-state">Loading task data...</div>}
        {!loading && !error && !task && (
          <div className="ps-card" style={{ padding: 22 }}>
            <p style={{ margin: "0 0 12px", color: "#94a3b8" }}>Task not found or not available to this account.</p>
            <Link to="/client/tasks" className="ps-btn-dark">Back to Tasks</Link>
          </div>
        )}

        {task && (
          <div className="ps-details-content">
            {/* Row 1: Task Overview Card */}
            <div className="ps-card ps-details-overview-card">
              <div className="ps-card-decor" aria-hidden="true">
                <div className="ps-card-decor-outer" />
              </div>

              <div className="ps-card-header-clean" style={{ marginBottom: 20 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <h2 className="ps-card-title">Task Specification</h2>
                  <span className={`ps-badge ${task.status || ""}`}>
                    {task.status}
                  </span>
                </div>
                <span className="ps-meta-label">DISPATCH CONFIGURATION</span>
              </div>

              <div className="ps-meta-grid">
                <div className="ps-meta-item ps-meta-item-id">
                  <span className="ps-meta-label">TASK ID</span>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      marginTop: 4,
                    }}
                  >
                    <code
                      style={{
                        fontSize: 12.5,
                        color: "#a2a6ab",
                        background: "#16181b",
                        padding: "3px 8px",
                        borderRadius: 6,
                        border: "1px solid #292a2e",
                      }}
                    >
                      {task._id}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyId}
                      title="Copy Task ID"
                      style={{
                        background: "none",
                        border: "none",
                        color: "#777d84",
                        cursor: "pointer",
                      }}
                    >
                      {copiedId ? (
                        <Check size={14} style={{ color: "#10b981" }} />
                      ) : (
                        <Copy size={14} />
                      )}
                    </button>
                  </div>
                </div>

                <div className="ps-meta-item ps-meta-item-url">
                  <span className="ps-meta-label">TARGET URL</span>
                  <div
                    className="ps-meta-url-wrap"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      marginTop: 4,
                    }}
                  >
                    <ExternalLink size={14} style={{ color: "#06b6d4" }} />
                    <a
                      className="ps-meta-url-value"
                      href={task.targetUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {task.targetUrl}
                    </a>
                  </div>
                </div>

                <div className="ps-meta-item">
                  <span className="ps-meta-label">SERVICE TYPE</span>
                  <strong className="ps-meta-value">
                    {formatService(task.serviceType)}
                  </strong>
                </div>

                <div className="ps-meta-item">
                  <span className="ps-meta-label">TARGET REGION</span>
                  <strong className="ps-meta-value">
                    {task.targetRegion}
                  </strong>
                </div>

                <div className="ps-meta-item">
                  <span className="ps-meta-label">OBSERVED EXIT COUNTRY</span>
                  <span className="ps-meta-value">
                    {val(result?.observedExitCountry || 'Unknown')}
                    {result?.observedExitCountryCode && result.observedExitCountryCode !== 'UNKNOWN' ? ` (${result.observedExitCountryCode})` : ''}
                  </span>
                </div>

                <div className="ps-meta-item">
                  <span className="ps-meta-label">ASSIGNED NODE REGION</span>
                  <span className="ps-meta-value is-muted">
                    {val(detail.nodeRegion || task.assignedNodeId?.egressCountryName || task.assignedNodeId?.region)}
                  </span>
                </div>

                <div className="ps-meta-item ps-meta-item-cost">
                  <span className="ps-meta-label">COST / LIMIT</span>
                  <strong className="ps-meta-value">
                    {task.estimatedCost} credits ({task.executionLimit} runs)
                  </strong>
                </div>
              </div>
            </div>

            <div className="ps-details-context-links">
              {task.regionalUptimeMonitorId && <Link className="ps-btn-dark" to={`/client/uptime-monitors/${task.regionalUptimeMonitorId}`}>View parent uptime monitor</Link>}
              {task.contentChangeMonitorId && <Link className="ps-btn-dark" to={`/client/content-monitors/${task.contentChangeMonitorId}`}>View parent content monitor</Link>}
              {task.ecommerceMonitorId && <Link className="ps-btn-dark" to={`/client/ecommerce-monitors/${task.ecommerceMonitorId}`}>View parent e-commerce monitor</Link>}
              {task.sslCertificateMonitorId && <Link className="ps-btn-dark" to={`/client/ssl-monitors/${task.sslCertificateMonitorId}`}>View parent SSL monitor</Link>}
              {task.intelligenceProjectId && <Link className="ps-btn-accent" to={`/client/intelligence/projects/${task.intelligenceProjectId}`}>Open research workspace</Link>}
              {!task.intelligenceProjectId && task.targetUrl && (
                <Link className="ps-btn-accent" to={`/client/intelligence/new?startUrl=${encodeURIComponent(task.targetUrl)}`}>
                  Open in AI Research
                </Link>
              )}
            </div>

            {isPublicFetch && result && (
              <PublicFetchViewer
                task={task}
                taskId={id}
                detail={detail}
                publicFetch={publicFetch}
                onError={setError}
              />
            )}

            {isBrowserInspect && result && (
              <BrowserPageInspectResult
                taskId={id}
                result={result.browserPageInspect}
                success={result.success === true}
                detail={detail}
                task={task}
              />
            )}

            {["SSL_CERTIFICATE_CHECK", "performance_testing", "accessibility_testing", "localization_testing"].includes(task.serviceType) && (
              <>
                <ServiceAiInsightCard
                  serviceType={task.serviceType.toUpperCase()}
                  targetId={id}
                  title={task.serviceType === "SSL_CERTIFICATE_CHECK"
                    ? "AI SSL Check Analysis & Warnings"
                    : `AI ${formatService(task.serviceType)} Analysis & Recommendations`}
                  placeholder={task.serviceType === "SSL_CERTIFICATE_CHECK"
                    ? "Ask about certificate validity, domain matching, or trust errors..."
                    : "Ask about findings, bottlenecks, remediation steps, or limitations..."}
                />
                <ResultEvidence task={task} evidence={data.evidence} />
              </>
            )}

            {(isBrowserInspect || isPublicFetch) ? (
              <details className="ps-card" style={{ padding: 18 }}>
                <summary style={{ cursor: "pointer", fontWeight: 700, fontSize: 14, color: "#94a3b8" }}>
                  Advanced Details — Probe Execution Evidence &amp; Interface Telemetry
                </summary>
                <div style={{ marginTop: 14 }}>
                  <ResultEvidence task={task} evidence={data.evidence} />
                </div>
              </details>
            ) : (
              !["SSL_CERTIFICATE_CHECK", "performance_testing", "accessibility_testing", "localization_testing"].includes(task.serviceType) && <ResultEvidence task={task} evidence={data.evidence} />
            )}

            {/* Execution Timeline & Billing Metadata */}
            <div className="ps-top-cards-row">
              <section className="ps-card" style={{ padding: 22 }} aria-label="Execution timeline">
                <div className="ps-card-header-clean" style={{ marginBottom: 14 }}>
                  <h2 className="ps-card-title">Execution Timeline</h2>
                  <span className="ps-meta-label">LIFECYCLE LOGS</span>
                </div>
                <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ color: "#94a3b8" }}>Submitted</span>
                    <strong>{new Date(task.createdAt).toLocaleString()}</strong>
                  </div>
                  {data.timeline?.routingStartedAt && (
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
                  {data.timeline?.closeReason && (
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                      <span style={{ color: "#94a3b8" }}>Route close reason</span>
                      <code>{data.timeline.closeReason}</code>
                    </div>
                  )}
                  {Array.isArray(data.timeline?.stateHistory) && data.timeline.stateHistory.length > 0 && (
                    <div style={{ borderTop: "1px solid #1f2937", paddingTop: 10, marginTop: 4, display: "grid", gap: 6 }}>
                      {data.timeline.stateHistory.map((step, idx) => (
                        <div key={idx} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                          <span style={{ color: "#cbd5e1" }}>{step.from} → <strong>{step.to}</strong> {step.reason ? `(${step.reason})` : ""}</span>
                          <span style={{ color: "#64748b", whiteSpace: "nowrap" }}>{step.timestamp ? new Date(step.timestamp).toLocaleTimeString() : ""}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {Array.isArray(data.timeline?.sessionLogs) && data.timeline.sessionLogs.length > 0 && (
                    <div style={{ borderTop: "1px solid #1f2937", paddingTop: 10, marginTop: 4, display: "grid", gap: 4 }}>
                      {data.timeline.sessionLogs.map((entry, idx) => (
                        <div key={idx} style={{ fontSize: 12, color: "#9ca3af" }}>
                          {entry.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              <section className="ps-card" style={{ padding: 22 }} aria-label="Task billing information">
                <div className="ps-card-header-clean" style={{ marginBottom: 14 }}>
                  <h2 className="ps-card-title">Billing &amp; Ledger</h2>
                  <Link to="/client/wallet" className="ps-meta-label" style={{ color: "#5eead4" }}>VIEW WALLET</Link>
                </div>
                <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "#94a3b8" }}>Authoritative task cost</span>
                    <strong>{data.billing?.estimatedCost ?? task.estimatedCost} credits</strong>
                  </div>
                  {data.billing?.pricingSnapshot?.version && (
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span style={{ color: "#94a3b8" }}>Pricing engine</span>
                      <code>{data.billing.pricingSnapshot.version}</code>
                    </div>
                  )}
                  {(data.billing?.transactions || []).length === 0 ? (
                    <p style={{ color: "#92979d", fontSize: 12.5, margin: "6px 0 0" }}>
                      No linked credit ledger entries found for this task.
                    </p>
                  ) : (
                    <div style={{ borderTop: "1px solid #1f2937", paddingTop: 10, marginTop: 4, display: "grid", gap: 8 }}>
                      {data.billing.transactions.map((tx) => (
                        <div key={tx._id} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12.5 }}>
                          <span style={{ color: "#d1d5db" }}>{tx.description}</span>
                          <strong style={{ color: tx.type === "credit" ? "#10b981" : "#f43f5e", whiteSpace: "nowrap" }}>
                            {tx.type === "credit" ? "+" : "-"}{tx.amount} credits
                          </strong>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>

          </div>
        )}
      </div>
    </ClientLayout>
  );
}
