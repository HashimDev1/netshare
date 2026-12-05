import { useEffect, useState, useCallback } from "react";
import { useParams, Link } from "react-router-dom";
import {
  ArrowLeft,
  FileDiff,
  Globe,
  Clock,
  ExternalLink,
  ShieldAlert,
  AlertTriangle,
  RefreshCw,
  Wallet,
  Ban,
  Calendar,
  Layers,
  Hash,
  Activity,
  Download,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import { MonitorEvidence } from "./ResultEvidence";
import { buildLineDiff, buildSideBySideDiff, downloadCsv, downloadJson } from "./monitorExport";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import {
  formatLatency,
  formatHash,
  getMonitorStatusMeta,
  getMonitorLifecycleActions,
  getChangeStatusMeta,
  getRunStatusMeta,
  isContentChangeMonitorCreationEnabled,
} from "./contentChangeMonitorView";
import "./ContentChangeMonitorDetails.css";

function ContentChangeMonitorDetails() {
  const { id } = useParams();
  const { socket } = useSocket();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [featureEnabled, setFeatureEnabled] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [stateBusy, setStateBusy] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const [diffViewMode, setDiffViewMode] = useState("diff");
  const [runPage, setRunPage] = useState(1);

  const fetchDetails = useCallback(async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);
      setError("");

      const capRes = await axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} }));
      const enabled = isContentChangeMonitorCreationEnabled(capRes.data);
      setFeatureEnabled(enabled);

      const res = await axiosInstance.get(`/content-change-monitors/${id}?limit=500`);
      if (!res.data?.monitor || !res.data?.summary || !Array.isArray(res.data?.runs)) throw new Error('Incomplete stored monitor evidence. Please retry.');
      setData(res.data);
    } catch (err) {
      if (err.response?.status === 404 && /disabled|unavailable/i.test(err.response?.data?.message || "")) {
        setFeatureEnabled(false);
      }
      setError(
        err.response?.data?.message ||
        err.message ||
        "Failed to load content change monitor details."
      );
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) fetchDetails();
    });
    return () => {
      active = false;
    };
  }, [fetchDetails]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = (event) => {
      if (!event?.monitorId || event.monitorId === id) {
        void fetchDetails();
      }
    };
    socket.on("monitor:updated", onMonitorUpdated);
    return () => socket.off("monitor:updated", onMonitorUpdated);
  }, [socket, id, fetchDetails]);

  const handleTogglePause = async (action) => {
    try {
      setStateBusy(true);
      setCancelError("");
      const res = await axiosInstance.put(`/content-change-monitors/${id}/${action}`);
      if (res.data?.monitor) {
        setData((prev) => ({ ...prev, monitor: res.data.monitor }));
      }
      await fetchDetails({ silent: true });
    } catch (err) {
      setCancelError(err.response?.data?.message || `Failed to ${action} monitor.`);
    } finally {
      setStateBusy(false);
    }
  };

  const handleCancelMonitor = async () => {
    try {
      setCancelling(true);
      setCancelError("");
      const res = await axiosInstance.delete(`/content-change-monitors/${id}`);
      if (res.data?.monitor) {
        setData((prev) => ({
          ...prev,
          monitor: res.data.monitor,
        }));
      }
      setShowCancelModal(false);
      await fetchDetails({ silent: true });
    } catch (err) {
      setCancelError(
        err.response?.data?.message ||
        err.message ||
        "Failed to cancel monitor."
      );
    } finally {
      setCancelling(false);
    }
  };

  const monitor = data?.monitor;
  const summary = data?.summary;
  const runs = data?.runs || [];

  const statusMeta = monitor ? getMonitorStatusMeta(monitor.status) : null;
  const actions = monitor ? getMonitorLifecycleActions(monitor.status) : null;
  const changeMeta = monitor
    ? getChangeStatusMeta(monitor.changeStatus, monitor.totalChanges)
    : null;

  return (
    <ClientLayout
      pageTitle="Content Change Telemetry"
      pageSubtitle=""
    >
      <div className="ps-details-page ccm-details-page">
        {/* Top Header Row matching NetShare style */}
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Content Change Telemetry</h1>
            <p className="ps-page-subtitle">
              Cryptographic SHA-256 baselines, change detection history, and node verification.
            </p>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <Link to="/client/content-monitors" className="ps-btn-dark">
              <ArrowLeft size={15} />
              <span>Back to Monitors</span>
            </Link>

            <button
              type="button"
              className="ps-btn-dark"
              onClick={fetchDetails}
              disabled={loading}
              title="Refresh monitor state"
            >
              <RefreshCw size={14} className={loading ? "spin" : ""} />
              <span>Refresh</span>
            </button>

            {monitor && (
              <>
                <button
                  type="button"
                  className="ps-btn-dark"
                  onClick={() => downloadCsv(
                    `content-monitor-${monitor._id}.csv`,
                    ["Sequence", "Status", "HTTP Status", "Latency (ms)", "Bytes", "Content Hash", "Region", "Completed At", "Error"],
                    runs.map((r) => [
                      r.sequence,
                      r.status,
                      r.httpStatus ?? "",
                      r.responseLatencyMs ?? "",
                      r.responseSizeBytes ?? "",
                      r.contentHash || "",
                      r.nodeRegion || r.region || "",
                      r.completedAt || r.scheduledAt || "",
                      r.errorReason || "",
                    ])
                  )}
                >
                  <Download size={14} /> <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  className="ps-btn-dark"
                  onClick={() => downloadJson(`content-monitor-${monitor._id}.json`, data)}
                >
                  <Download size={14} /> <span>Export JSON</span>
                </button>
              </>
            )}

            {actions?.canPause && featureEnabled && (
              <button
                type="button"
                className="ps-btn-dark"
                disabled={stateBusy}
                onClick={() => handleTogglePause("pause")}
              >
                <span>{stateBusy ? "Pausing..." : "Pause"}</span>
              </button>
            )}

            {actions?.canResume && featureEnabled && (
              <button
                type="button"
                className="ps-btn-white"
                disabled={stateBusy}
                onClick={() => handleTogglePause("resume")}
              >
                <span>{stateBusy ? "Resuming..." : "Resume"}</span>
              </button>
            )}

            {actions?.canCancel && (
              <button
                type="button"
                className="ps-btn-danger"
                onClick={() => setShowCancelModal(true)}
              >
                <Ban size={15} />
                <span>Cancel Monitor</span>
              </button>
            )}
          </div>
        </div>

        {/* Feature Gating Alert */}
        {!featureEnabled && (
          <div className="ps-alert error" role="alert">
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Content Change Monitoring is Currently Disabled</strong>
                <p style={{ margin: "4px 0 0", fontSize: 12.5, opacity: 0.9 }}>
                  Platform feature gating is currently off. Scheduled edge probes are paused.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Loading State */}
        {loading && !data && (
          <div className="ps-loading-state">
            <RefreshCw size={22} className="spin" />
            <span>Loading monitor telemetry and SHA-256 history...</span>
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div className="ps-alert error" role="alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <AlertTriangle size={18} />
              <span>{error}</span>
            </span>
            <button type="button" className="ps-btn-dark" onClick={() => void fetchDetails()}>Retry</button>
          </div>
        )}

        {/* Content */}
        {monitor && (
          <div className="ps-details-content">
            <MonitorEvidence kind="content" data={data} />
            {/* Overview Card */}
            <div className="ps-card ps-details-overview-card ccm-overview-card">
              <div className="ps-card-decor" aria-hidden="true">
                <div className="ps-card-decor-outer" />
                <div className="ps-card-decor-inner" />
              </div>

              <div className="ccm-overview-main">
                <div className="ccm-overview-url-row">
                  <Globe size={20} className="ccm-icon-globe" />
                  <a
                    href={monitor.targetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="ccm-overview-url"
                  >
                    {monitor.targetUrl}
                    <ExternalLink size={13} />
                  </a>
                  <span className={`ps-badge ${monitor.status}`}>
                    {statusMeta?.label}
                  </span>
                  <span className={`ccm-badge-change ${changeMeta?.className}`}>
                    <Hash size={11} />
                    {changeMeta?.label}
                  </span>
                </div>

                <div className="ccm-meta-tags">
                  <span className="ccm-meta-tag">
                    <strong>Region:</strong> {monitor.targetRegion}
                  </span>
                  <span className="ccm-meta-tag">
                    <Clock size={12} /> Every {monitor.intervalMinutes}m
                  </span>
                  <span className="ccm-meta-tag">
                    <Calendar size={12} />
                    Created {new Date(monitor.createdAt).toLocaleDateString()}
                  </span>
                  {monitor.lastRunAt && (
                    <span className="ccm-meta-tag">
                      Last Check {new Date(monitor.lastRunAt).toLocaleString()}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* 4 Metrics Row */}
            <div className="ccm-metrics-grid">
              {/* Baseline Status Card */}
              <div className="ps-card ps-card-teal ccm-metric-card">
                <div className="ps-card-decor" aria-hidden="true">
                  <div className="ps-card-decor-outer" />
                </div>
                <div className="ps-card-header-clean">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h2 className="ps-card-title">Baseline Status</h2>
                    <Hash size={16} style={{ color: "var(--ps-accent-teal)" }} />
                  </div>
                  <span className="ps-meta-label">CURRENT OBSERVATION</span>
                </div>
                <div className="ps-numeral" style={{ fontSize: 26, margin: "10px 0 12px" }}>
                  {monitor.changeStatus === "changed" ? (
                    <span className="text-amber">CHANGED</span>
                  ) : monitor.changeStatus === "no_change" ? (
                    <span className="text-green">NO CHANGE</span>
                  ) : (
                    <span style={{ color: "var(--ps-text-dim)" }}>AWAITING BASELINE</span>
                  )}
                </div>
                <div className="ps-desc-text" style={{ fontSize: 11.5 }}>
                  {monitor.baselineContentHash
                    ? `Baseline: ${formatHash(monitor.baselineContentHash, 14)}`
                    : "No baseline observation yet"}
                </div>
              </div>

              {/* Total Changes Card */}
              <div className="ps-card ps-card-amber ccm-metric-card">
                <div className="ps-card-decor" aria-hidden="true">
                  <div className="ps-card-decor-outer" />
                </div>
                <div className="ps-card-header-clean">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h2 className="ps-card-title">Content Changes</h2>
                    <FileDiff size={16} style={{ color: "var(--ps-accent-amber)" }} />
                  </div>
                  <span className="ps-meta-label">DIFF EVENTS</span>
                </div>
                <div className="ps-numeral" style={{ fontSize: 32, margin: "10px 0 12px" }}>
                  {summary?.totalChanges || monitor.totalChanges || 0}
                </div>
                <div className="ps-desc-text" style={{ fontSize: 11.5 }}>
                  Cryptographic SHA-256 diffs
                </div>
              </div>

              {/* Checks & Failures Card */}
              <div className="ps-card ps-card-emerald ccm-metric-card">
                <div className="ps-card-decor" aria-hidden="true">
                  <div className="ps-card-decor-outer" />
                </div>
                <div className="ps-card-header-clean">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h2 className="ps-card-title">Executions</h2>
                    <Activity size={16} style={{ color: "var(--ps-accent-emerald)" }} />
                  </div>
                  <span className="ps-meta-label">RUN PROGRESS</span>
                </div>
                <div className="ps-numeral" style={{ fontSize: 32, margin: "10px 0 12px" }}>
                  {summary?.measuredChecks || monitor.completedRuns || 0}
                  <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ps-text-dim)", marginLeft: 6 }}>
                    / {monitor.maxRuns}
                  </span>
                </div>
                <div className="ps-desc-text" style={{ fontSize: 11.5 }}>
                  {summary?.failedExecutions || monitor.failedRuns || 0} failed (isolated)
                </div>
              </div>

              {/* Latency Card */}
              <div className="ps-card ps-card-violet ccm-metric-card">
                <div className="ps-card-decor" aria-hidden="true">
                  <div className="ps-card-decor-outer" />
                </div>
                <div className="ps-card-header-clean">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h2 className="ps-card-title">Average Latency</h2>
                    <Clock size={16} style={{ color: "var(--ps-accent-violet)" }} />
                  </div>
                  <span className="ps-meta-label">EDGE TIMING</span>
                </div>
                <div className="ps-numeral" style={{ fontSize: 32, margin: "10px 0 12px" }}>
                  {formatLatency(summary?.averageLatencyMs)}
                </div>
                <div className="ps-desc-text" style={{ fontSize: 11.5 }}>
                  p50: {formatLatency(summary?.p50LatencyMs)} · p95: {formatLatency(summary?.p95LatencyMs)}
                </div>
              </div>
            </div>

            {/* Cryptographic Baseline Card */}
            <div className="ps-card ccm-crypto-card">
              <div className="ps-card-decor" aria-hidden="true">
                <div className="ps-card-decor-outer" />
              </div>
              <div className="ccm-crypto-header">
                <div className="ccm-crypto-title-group">
                  <Hash size={18} style={{ color: "var(--ps-accent-teal)" }} />
                  <h3 style={{ margin: 0, fontSize: 16, fontWeight: 650, color: "#fff" }}>
                    Content Change Comparison &amp; AI Explanation
                  </h3>
                </div>
                <span className="ps-submit-form-badge">
                  {monitor.changeStatus === "changed" ? `${monitor.totalChanges || 1} CHANGE(S) DETECTED` : "MONITORING BASELINE"}
                </span>
              </div>

              <div style={{ marginTop: 12 }}>
                <ServiceAiInsightCard
                  serviceType="CONTENT_CHANGE_MONITOR"
                  targetId={id}
                  title="AI Content Change Summary"
                  placeholder="Ask which sections changed, what was added or removed, or why it matters..."
                />
              </div>

              {(monitor.baselineContentPreview || monitor.lastContentPreview) ? (() => {
                const diff = buildLineDiff(monitor.baselineContentPreview || "", monitor.lastContentPreview || monitor.baselineContentPreview || "");
                const sideBySide = buildSideBySideDiff(monitor.baselineContentPreview || "", monitor.lastContentPreview || monitor.baselineContentPreview || "");
                return (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                      <span className="ccm-hash-box-label">
                        Previous vs Current Version ({diff.identical ? "No changes in captured snippet" : `+${sideBySide.addedCount} added · -${sideBySide.removedCount} removed`}{diff.truncated ? " · first 400 lines shown" : ""})
                      </span>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button type="button" className={diffViewMode === "diff" ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setDiffViewMode("diff")}>
                          Highlighted Line Diff
                        </button>
                        <button type="button" className={diffViewMode === "side_by_side" ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setDiffViewMode("side_by_side")}>
                          Side-by-Side Comparison
                        </button>
                      </div>
                    </div>
                    {diffViewMode === "diff" ? (
                      <div className="ccm-hash-box" style={{ maxHeight: 280, overflow: "auto", fontFamily: "monospace", fontSize: 12 }}>
                        {diff.rows.map((row, idx) => (
                          <div
                            key={idx}
                            style={{
                              display: "flex",
                              gap: 8,
                              padding: "2px 6px",
                              borderRadius: 4,
                              background: row.type === "added"
                                ? "rgba(16, 185, 129, 0.16)"
                                : row.type === "removed"
                                ? "rgba(239, 68, 68, 0.16)"
                                : "transparent",
                              color: row.type === "added"
                                ? "#6ee7b7"
                                : row.type === "removed"
                                ? "#fca5a5"
                                : "#cbd5e1",
                              whiteSpace: "pre-wrap",
                              wordBreak: "break-word",
                            }}
                          >
                            <span style={{ opacity: 0.7, minWidth: 22 }}>
                              {row.type === "added" ? "+" : row.type === "removed" ? "-" : " "}
                            </span>
                            <span>{row.text}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="ccm-crypto-hashes-grid">
                        <div className="ccm-hash-box" style={{ maxHeight: 280, overflow: "auto" }}>
                          <span className="ccm-hash-box-label">Previous Version (Removals in Red)</span>
                          <div style={{ marginTop: 6, fontFamily: "monospace", fontSize: 11.5 }}>
                            {sideBySide.left.map((row, idx) => (
                              <div
                                key={idx}
                                style={{
                                  padding: "2px 6px",
                                  borderRadius: 4,
                                  background: row.type === "removed" ? "rgba(239, 68, 68, 0.18)" : "transparent",
                                  color: row.type === "removed" ? "#fca5a5" : row.type === "empty" ? "#475569" : "#cbd5e1",
                                  whiteSpace: "pre-wrap",
                                  wordBreak: "break-word",
                                  minHeight: 18,
                                }}
                              >
                                {row.type === "removed" ? `- ${row.text}` : row.text || " "}
                              </div>
                            ))}
                          </div>
                        </div>
                        <div className="ccm-hash-box" style={{ maxHeight: 280, overflow: "auto" }}>
                          <span className="ccm-hash-box-label">Current Version (Additions in Green)</span>
                          <div style={{ marginTop: 6, fontFamily: "monospace", fontSize: 11.5 }}>
                            {sideBySide.right.map((row, idx) => (
                              <div
                                key={idx}
                                style={{
                                  padding: "2px 6px",
                                  borderRadius: 4,
                                  background: row.type === "added" ? "rgba(16, 185, 129, 0.18)" : "transparent",
                                  color: row.type === "added" ? "#6ee7b7" : row.type === "empty" ? "#475569" : "#cbd5e1",
                                  whiteSpace: "pre-wrap",
                                  wordBreak: "break-word",
                                  minHeight: 18,
                                }}
                              >
                                {row.type === "added" ? `+ ${row.text}` : row.text || " "}
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })() : (
                <div className="ps-empty-state" style={{ marginTop: 12 }}>
                  <p>Text snapshot previews will appear once the first baseline observation completes.</p>
                </div>
              )}

              <details style={{ marginTop: 14 }}>
                <summary style={{ cursor: "pointer", fontSize: 12.5, color: "#94a3b8" }}>
                  Advanced Technical Details (Content Signatures &amp; Raw Previews)
                </summary>
                <div className="ccm-crypto-hashes-grid" style={{ marginTop: 10 }}>
                  <div className="ccm-hash-box">
                    <span className="ccm-hash-box-label">Baseline SHA-256 Digest:</span>
                    <code className="ccm-hash-box-value">
                      {monitor.baselineContentHash || "None (baseline observation pending)"}
                    </code>
                    {monitor.baselineObservedAt && (
                      <span className="ccm-hash-box-time">
                        Captured: {new Date(monitor.baselineObservedAt).toLocaleString()}
                      </span>
                    )}
                  </div>
                  <div className="ccm-hash-box">
                    <span className="ccm-hash-box-label">Latest Observed Digest:</span>
                    <code className="ccm-hash-box-value">
                      {monitor.lastContentHash || "None"}
                    </code>
                    {monitor.lastContentType && (
                      <span className="ccm-hash-box-time">
                        Content-Type: {monitor.lastContentType}
                      </span>
                    )}
                  </div>
                </div>
              </details>
            </div>

            {/* Financial Credit Breakdown */}
            <div className="ps-card ccm-budget-card">
              <div className="ps-card-header-clean" style={{ marginBottom: 16 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Wallet size={17} style={{ color: "var(--ps-accent-violet)" }} />
                  <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                    Financial Credit Accounting
                  </h3>
                </div>
                <span className="ps-meta-label">SETTLEMENT &amp; ESCROW</span>
              </div>
              <div className="ccm-budget-grid">
                <div className="ccm-budget-item">
                  <span className="ccm-budget-label">Reserved Budget</span>
                  <span className="ccm-budget-val">{monitor.creditBudget} credits</span>
                </div>
                <div className="ccm-budget-item">
                  <span className="ccm-budget-label">Spent Credits</span>
                  <span className="ccm-budget-val spent">{monitor.spentCredits} credits</span>
                </div>
                <div className="ccm-budget-item">
                  <span className="ccm-budget-label">In-Flight Escrow</span>
                  <span className="ccm-budget-val">{monitor.inFlightCredits} credits</span>
                </div>
                <div className="ccm-budget-item">
                  <span className="ccm-budget-label">Available / Refundable</span>
                  <span className="ccm-budget-val available">{monitor.availableCredits} credits</span>
                </div>
                <div className="ccm-budget-item">
                  <span className="ccm-budget-label">Refunded</span>
                  <span className="ccm-budget-val">{monitor.refundedCredits} credits</span>
                </div>
              </div>
            </div>

            {/* Daily Trends (if available) */}
            {summary?.trends?.length > 0 && (
              <div className="ps-card ps-table-panel-card">
                <div className="ps-panel-header-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Calendar size={17} style={{ color: "var(--ps-accent-teal)" }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                      Observation Trends
                    </h3>
                  </div>
                  <span className="ps-meta-label">DAILY RUN METRICS</span>
                </div>
                <div className="ps-table-wrapper">
                  <table className="ps-data-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Checks Completed</th>
                        <th>Content Changes</th>
                        <th>Average Latency</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.trends.map((t) => (
                        <tr key={t.date}>
                          <td>{t.date}</td>
                          <td>{t.checks}</td>
                          <td>
                            {t.changes > 0 ? (
                              <span className="trend-change-badge">
                                {t.changes} change{t.changes === 1 ? "" : "s"}
                              </span>
                            ) : (
                              <span style={{ color: "var(--ps-text-dim)" }}>0</span>
                            )}
                          </td>
                          <td>{formatLatency(t.averageLatencyMs)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Execution History Table */}
            <div className="ps-card ps-table-panel-card">
              <div className="ps-panel-header-row">
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Layers size={17} style={{ color: "var(--ps-accent-teal)" }} />
                  <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                    Execution History &amp; SHA-256 Timelines
                  </h3>
                </div>
                <span className="ps-meta-label">
                  {runs.length} {runs.length === 1 ? "RUN" : "RUNS"} RECORDED
                </span>
              </div>

              {runs.length === 0 ? (
                <div className="ps-empty-state">
                  <p>No executions recorded yet. The scheduler will dispatch the first check shortly.</p>
                </div>
              ) : (
                <div className="ps-table-wrapper">
                  <table className="ps-data-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Outcome / Change</th>
                        <th>HTTP</th>
                        <th>Latency</th>
                        <th>Payload</th>
                        <th>Observed SHA-256</th>
                        <th>Node Region</th>
                        <th>Timestamp</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.slice((runPage - 1) * 25, runPage * 25).map((r) => {
                        const runMeta = getRunStatusMeta(r.status);
                        const isFailed = r.status === "failed";
                        return (
                          <tr key={r._id || r.sequence} className={isFailed ? "row-failed" : ""}>
                            <td style={{ color: "var(--ps-text-dim)", fontWeight: 600 }}>#{r.sequence}</td>
                            <td>
                              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                                <span className={`ps-badge ${r.status}`}>
                                  {runMeta.label}
                                </span>
                                {r.errorReason && (
                                  <span style={{ fontSize: 10.5, color: "#fb7185" }} title={r.errorReason}>
                                    {r.errorReason}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td>
                              <span className={`http-code ${r.httpStatus >= 200 && r.httpStatus < 300 ? "code-2xx" : r.httpStatus ? "code-err" : "code-null"}`}>
                                {r.httpStatus || "--"}
                              </span>
                            </td>
                            <td>{formatLatency(r.responseLatencyMs)}</td>
                            <td>
                              {r.responseSizeBytes != null
                                ? `${(r.responseSizeBytes / 1024).toFixed(1)} KiB`
                                : "--"}
                            </td>
                            <td>
                              {r.contentHash ? (
                                <code className="run-hash-code" title={r.contentHash}>
                                  {formatHash(r.contentHash, 14)}
                                </code>
                              ) : (
                                <span style={{ color: "var(--ps-text-dim)" }}>--</span>
                              )}
                            </td>
                            <td>{r.nodeRegion || r.region}</td>
                            <td>
                              <span style={{ color: "var(--ps-text-dim)", fontSize: 12 }}>
                                {new Date(r.completedAt || r.scheduledAt).toLocaleString()}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {runs.length > 25 && (
                <div className="ev-pagination" style={{ marginTop: 12 }}>
                  <button type="button" className="ps-btn-dark" disabled={runPage <= 1} onClick={() => setRunPage(p => p - 1)}>Previous</button>
                  <span>Page {runPage} of {Math.ceil(runs.length / 25)} ({runs.length} runs)</span>
                  <button type="button" className="ps-btn-dark" disabled={runPage >= Math.ceil(runs.length / 25)} onClick={() => setRunPage(p => p + 1)}>Next</button>
                </div>
              )}
            </div>

            {/* Cancel Confirmation Modal */}
            {showCancelModal && (
              <div className="ccm-modal-backdrop" onClick={() => setShowCancelModal(false)}>
                <div
                  className="ccm-modal-card"
                  onClick={(e) => e.stopPropagation()}
                  role="dialog"
                  aria-modal="true"
                >
                  <div className="ccm-modal-header">
                    <Ban size={22} style={{ color: "var(--ps-accent-rose)" }} />
                    <h3 style={{ margin: 0, fontSize: 17, color: "#fff" }}>
                      Cancel Content Change Monitor?
                    </h3>
                  </div>

                  <p className="ccm-modal-desc">
                    Are you sure you want to cancel monitoring for{" "}
                    <strong>{monitor.targetUrl}</strong>? Future scheduled checks will be stopped immediately.
                  </p>

                  <div className="ccm-modal-refund-box">
                    <div className="refund-row">
                      <span>Available unspent credits to refund:</span>
                      <strong className="refund-val">{monitor.availableCredits} credits</strong>
                    </div>
                    <span className="refund-note">
                      These credits will be returned immediately to your platform wallet balance.
                    </span>
                  </div>

                  {cancelError && (
                    <div className="ps-alert error" style={{ margin: "14px 0 0" }}>
                      <span>{cancelError}</span>
                    </div>
                  )}

                  <div className="ccm-modal-actions">
                    <button
                      type="button"
                      className="ps-btn-dark"
                      onClick={() => setShowCancelModal(false)}
                      disabled={cancelling}
                    >
                      Keep Monitor
                    </button>
                    <button
                      type="button"
                      className="ps-btn-danger"
                      onClick={handleCancelMonitor}
                      disabled={cancelling}
                    >
                      {cancelling ? "Refunding & Cancelling..." : "Confirm Cancellation"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </ClientLayout>
  );
}

export default ContentChangeMonitorDetails;
