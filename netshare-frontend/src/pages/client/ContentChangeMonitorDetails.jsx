import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import {
  AlertTriangle,
  Ban,
  Download,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import { MonitorEvidence } from "./ResultEvidence";
import { buildLineDiff, buildSideBySideDiff, downloadCsv, downloadJson } from "./monitorExport";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import ServiceResultShell from "../../components/client/ServiceResultShell";
import {
  formatLatency,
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
  const [activeTab, setActiveTab] = useState("overview");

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
    ? getChangeStatusMeta(monitor.changeStatus, monitor.totalChanges, {
        completedRuns: monitor.completedRuns,
        baselineContentHash: monitor.baselineContentHash,
      })
    : null;

  return (
    <ClientLayout pageTitle="Content Change Monitoring" pageSubtitle="Snapshot diff & baseline tracking">
      <div className="ps-details-page ccm-details-page">
        {!featureEnabled && (
          <div className="ps-alert error" role="alert" style={{ marginBottom: 14 }}>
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

        {loading && !data && (
          <div className="ps-loading-state">
            <RefreshCw size={22} className="spin" />
            <span>Loading monitor history and snapshot diffs...</span>
          </div>
        )}

        {error && (
          <div className="ps-alert error" role="alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 14 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <AlertTriangle size={18} />
              <span>{error}</span>
            </span>
            <button type="button" className="ps-btn-dark" onClick={() => void fetchDetails()}>Retry</button>
          </div>
        )}

        {monitor && (() => {
          const isBaselineOnly = Boolean(monitor.baselineContentHash) && (monitor.completedRuns || 0) <= 1 && (monitor.totalChanges || 0) === 0;
          const snapshotMetricLabel = monitor.changeStatus === "changed"
            ? "Changed"
            : isBaselineOnly
              ? "Baseline Created"
              : monitor.changeStatus === "no_change"
                ? "No Change"
                : "Awaiting Baseline";

          return (
            <ServiceResultShell
              backTo="/client/content-monitors"
              backLabel="Content Monitors"
              serviceTitle="Content Change Monitoring"
              targetTitle={monitor.targetUrl}
              statusLabel={changeMeta?.label || statusMeta?.label}
              statusTone={monitor.changeStatus === "changed" ? "warn" : monitor.baselineContentHash ? "good" : "neutral"}
              scheduleNotice={monitor.status === "budget_exhausted" ? "Scheduled checks paused because monitor credit budget is exhausted." : null}
              lastExecutedAt={monitor.lastRunAt ? new Date(monitor.lastRunAt).toLocaleString() : "Pending first snapshot"}
              region={monitor.targetRegion}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              headerActions={
                <>
                  <button type="button" className="ps-btn-dark" onClick={fetchDetails} disabled={loading}>
                    <RefreshCw size={14} className={loading ? "spin" : ""} /> Refresh
                  </button>
                  {actions?.canPause && featureEnabled && (
                    <button type="button" className="ps-btn-dark" disabled={stateBusy} onClick={() => handleTogglePause("pause")}>
                      {stateBusy ? "Pausing..." : "Pause"}
                    </button>
                  )}
                  {actions?.canResume && featureEnabled && (
                    <button type="button" className="ps-btn-white" disabled={stateBusy} onClick={() => handleTogglePause("resume")}>
                      {stateBusy ? "Resuming..." : "Resume"}
                    </button>
                  )}
                  {actions?.canCancel && (
                    <button type="button" className="ps-btn-danger" onClick={() => setShowCancelModal(true)}>
                      <Ban size={14} /> Cancel
                    </button>
                  )}
                </>
              }
              metrics={[
                { label: "Snapshot State", value: snapshotMetricLabel, tone: monitor.changeStatus === "changed" ? "warn" : "good" },
                { label: "Total Changes", value: summary?.totalChanges ?? monitor.totalChanges ?? 0 },
                { label: "Completed Checks", value: `${summary?.measuredChecks || monitor.completedRuns || 0} / ${monitor.maxRuns}` },
                { label: "Avg Latency", value: formatLatency(summary?.averageLatencyMs) },
              ]}
              actionsBar={
                <ServiceResultActionsBar
                  serviceType="CONTENT_CHANGE_MONITOR"
                  targetId={id}
                  title={`Content Change: ${monitor.targetUrl}`}
                  objective={`Analyze content baseline and meaningful text changes on ${monitor.targetUrl}.`}
                  askAiPrompt={`What changed since the previous check on ${monitor.targetUrl}, and what is the likely business impact?`}
                  executedAt={monitor.lastRunAt || monitor.updatedAt}
                  region={monitor.targetRegion}
                  nodeEvidence={`${monitor.completedRuns || 0} completed snapshot(s)`}
                  onExport={() => downloadJson(`content-monitor-${monitor._id}.json`, data)}
                  exportLabel="Export JSON"
                  limitations={
                    !monitor.baselineContentHash
                      ? ["No baseline snapshot captured yet."]
                      : isBaselineOnly
                        ? ["Initial baseline created. A subsequent check is needed to detect changes."]
                        : []
                  }
                />
              }
            >
              {activeTab === "overview" && (
                <div style={{ display: "grid", gap: 16 }}>
                  <ServiceAiInsightCard
                    serviceType="CONTENT_CHANGE_MONITOR"
                    targetId={id}
                    targetLabel={monitor.targetUrl}
                  />
                </div>
              )}

              {activeTab === "details" && (
                <div className="ps-card" style={{ padding: 18 }}>
                  {(monitor.baselineContentPreview || monitor.lastContentPreview) ? (() => {
                    const diff = buildLineDiff(monitor.baselineContentPreview || "", monitor.lastContentPreview || monitor.baselineContentPreview || "");
                    const sideBySide = buildSideBySideDiff(monitor.baselineContentPreview || "", monitor.lastContentPreview || monitor.baselineContentPreview || "");
                    return (
                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                          <span className="ccm-hash-box-label">
                            Previous vs Current Version ({diff.identical ? "No changes in captured snippet" : `+${sideBySide.addedCount} added · -${sideBySide.removedCount} removed`})
                            {monitor.lastChangeCategory ? ` · Category: ${monitor.lastChangeCategory} (${monitor.lastChangeImportance || "medium"} importance)` : ""}
                          </span>
                          <div style={{ display: "flex", gap: 6 }}>
                            <button type="button" className={diffViewMode === "diff" ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setDiffViewMode("diff")}>
                              Line Diff
                            </button>
                            <button type="button" className={diffViewMode === "side_by_side" ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setDiffViewMode("side_by_side")}>
                              Side by Side
                            </button>
                          </div>
                        </div>
                        {diffViewMode === "diff" ? (
                          <div className="ccm-hash-box" style={{ maxHeight: 360, overflow: "auto", fontFamily: "monospace", fontSize: 12 }}>
                            {diff.rows.map((row, idx) => (
                              <div
                                key={idx}
                                style={{
                                  display: "flex",
                                  gap: 8,
                                  padding: "2px 6px",
                                  borderRadius: 4,
                                  background: row.type === "added" ? "rgba(16, 185, 129, 0.16)" : row.type === "removed" ? "rgba(239, 68, 68, 0.16)" : "transparent",
                                  color: row.type === "added" ? "#6ee7b7" : row.type === "removed" ? "#fca5a5" : "#cbd5e1",
                                  whiteSpace: "pre-wrap",
                                  wordBreak: "break-word",
                                }}
                              >
                                <span style={{ opacity: 0.7, minWidth: 22 }}>{row.type === "added" ? "+" : row.type === "removed" ? "-" : " "}</span>
                                <span>{row.text}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="ccm-crypto-hashes-grid">
                            <div className="ccm-hash-box" style={{ maxHeight: 360, overflow: "auto" }}>
                              <span className="ccm-hash-box-label">Previous Version</span>
                              <div style={{ marginTop: 6, fontFamily: "monospace", fontSize: 11.5 }}>
                                {sideBySide.left.map((row, idx) => (
                                  <div key={idx} style={{ padding: "2px 6px", borderRadius: 4, background: row.type === "removed" ? "rgba(239, 68, 68, 0.18)" : "transparent", color: row.type === "removed" ? "#fca5a5" : row.type === "empty" ? "#475569" : "#cbd5e1", whiteSpace: "pre-wrap", wordBreak: "break-word", minHeight: 18 }}>
                                    {row.type === "removed" ? `- ${row.text}` : row.text || " "}
                                  </div>
                                ))}
                              </div>
                            </div>
                            <div className="ccm-hash-box" style={{ maxHeight: 360, overflow: "auto" }}>
                              <span className="ccm-hash-box-label">Current Version</span>
                              <div style={{ marginTop: 6, fontFamily: "monospace", fontSize: 11.5 }}>
                                {sideBySide.right.map((row, idx) => (
                                  <div key={idx} style={{ padding: "2px 6px", borderRadius: 4, background: row.type === "added" ? "rgba(16, 185, 129, 0.18)" : "transparent", color: row.type === "added" ? "#6ee7b7" : row.type === "empty" ? "#475569" : "#cbd5e1", whiteSpace: "pre-wrap", wordBreak: "break-word", minHeight: 18 }}>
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
                    <div className="ps-empty-state">
                      <p>Text snapshot previews will appear once the first baseline observation completes.</p>
                    </div>
                  )}
                </div>
              )}

              {activeTab === "history" && (
                <div style={{ display: "grid", gap: 16 }}>
                  {summary?.trends?.length > 0 && (
                    <div className="ps-card ps-table-panel-card">
                      <div className="ps-panel-header-row">
                        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>Observation Trends</h3>
                      </div>
                      <div className="ps-table-wrapper">
                        <table className="ps-data-table">
                          <thead><tr><th>Date</th><th>Checks</th><th>Changes</th><th>Avg Latency</th></tr></thead>
                          <tbody>
                            {summary.trends.map((t) => (
                              <tr key={t.date}>
                                <td>{t.date}</td>
                                <td>{t.checks}</td>
                                <td>{t.changes > 0 ? <span className="trend-change-badge">{t.changes}</span> : "0"}</td>
                                <td>{formatLatency(t.averageLatencyMs)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="ps-card ps-table-panel-card">
                    <div className="ps-panel-header-row">
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>Snapshot Timeline ({runs.length})</h3>
                      <button
                        type="button"
                        className="ps-btn-dark"
                        onClick={() => downloadCsv(
                          `content-monitor-${monitor._id}.csv`,
                          ["Sequence", "Status", "HTTP Status", "Latency (ms)", "Bytes", "Content Hash", "Region", "Completed At", "Error"],
                          runs.map((r) => [r.sequence, r.status, r.httpStatus ?? "", r.responseLatencyMs ?? "", r.responseSizeBytes ?? "", r.contentHash || "", r.nodeRegion || r.region || "", r.completedAt || r.scheduledAt || "", r.errorReason || ""])
                        )}
                      >
                        <Download size={13} /> Export CSV
                      </button>
                    </div>
                    {runs.length === 0 ? (
                      <div className="ps-empty-state"><p>No executions recorded yet.</p></div>
                    ) : (
                      <div className="ps-table-wrapper">
                        <table className="ps-data-table">
                          <thead><tr><th>#</th><th>Outcome</th><th>HTTP</th><th>Latency</th><th>Size</th><th>Region</th><th>Timestamp</th></tr></thead>
                          <tbody>
                            {runs.slice((runPage - 1) * 25, runPage * 25).map((r) => {
                              const runMeta = getRunStatusMeta(r.status);
                              return (
                                <tr key={r._id || r.sequence}>
                                  <td>#{r.sequence}</td>
                                  <td><span className={`ps-badge ${r.status}`}>{runMeta.label}</span>{r.errorReason && <div style={{ fontSize: 10.5, color: "#fb7185" }}>{r.errorReason}</div>}</td>
                                  <td>{r.httpStatus || "--"}</td>
                                  <td>{formatLatency(r.responseLatencyMs)}</td>
                                  <td>{r.responseSizeBytes != null ? `${(r.responseSizeBytes / 1024).toFixed(1)} KiB` : "--"}</td>
                                  <td>{r.nodeRegion || r.region}</td>
                                  <td>{new Date(r.completedAt || r.scheduledAt).toLocaleString()}</td>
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
                        <span>Page {runPage} of {Math.ceil(runs.length / 25)}</span>
                        <button type="button" className="ps-btn-dark" disabled={runPage >= Math.ceil(runs.length / 25)} onClick={() => setRunPage(p => p + 1)}>Next</button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeTab === "evidence" && (
                <div style={{ display: "grid", gap: 16 }}>
                  <MonitorEvidence kind="content" data={data} />
                  <div className="ps-card" style={{ padding: 18 }}>
                    <h3 style={{ margin: "0 0 12px", fontSize: 15, color: "#fff" }}>Cryptographic Baseline &amp; Budget</h3>
                    <div className="ccm-crypto-hashes-grid">
                      <div className="ccm-hash-box">
                        <span className="ccm-hash-box-label">Baseline SHA-256 Digest</span>
                        <code className="ccm-hash-box-value">{monitor.baselineContentHash || "None"}</code>
                      </div>
                      <div className="ccm-hash-box">
                        <span className="ccm-hash-box-label">Latest Observed Digest</span>
                        <code className="ccm-hash-box-value">{monitor.lastContentHash || "None"}</code>
                      </div>
                    </div>
                    <div className="ccm-budget-grid" style={{ marginTop: 14 }}>
                      <div className="ccm-budget-item"><span className="ccm-budget-label">Reserved</span><span className="ccm-budget-val">{monitor.creditBudget} credits</span></div>
                      <div className="ccm-budget-item"><span className="ccm-budget-label">Spent</span><span className="ccm-budget-val spent">{monitor.spentCredits} credits</span></div>
                      <div className="ccm-budget-item"><span className="ccm-budget-label">Available</span><span className="ccm-budget-val available">{monitor.availableCredits} credits</span></div>
                      <div className="ccm-budget-item"><span className="ccm-budget-label">Refunded</span><span className="ccm-budget-val">{monitor.refundedCredits} credits</span></div>
                    </div>
                  </div>
                </div>
              )}

              {showCancelModal && (
                <div className="ccm-modal-backdrop" onClick={() => setShowCancelModal(false)}>
                  <div className="ccm-modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
                    <div className="ccm-modal-header">
                      <Ban size={20} style={{ color: "var(--ps-accent-rose)" }} />
                      <h3 style={{ margin: 0, fontSize: 17, color: "#fff" }}>Cancel Content Change Monitor?</h3>
                    </div>
                    <p className="ccm-modal-desc">Future scheduled checks for <strong>{monitor.targetUrl}</strong> will be stopped and unspent credits refunded.</p>
                    {cancelError && <div className="ps-alert error">{cancelError}</div>}
                    <div className="ccm-modal-actions">
                      <button type="button" className="ps-btn-dark" onClick={() => setShowCancelModal(false)} disabled={cancelling}>Keep Monitor</button>
                      <button type="button" className="ps-btn-danger" onClick={handleCancelMonitor} disabled={cancelling}>{cancelling ? "Cancelling..." : "Confirm Cancellation"}</button>
                    </div>
                  </div>
                </div>
              )}
            </ServiceResultShell>
          );
        })()}
      </div>
    </ClientLayout>
  );
}

export default ContentChangeMonitorDetails;
