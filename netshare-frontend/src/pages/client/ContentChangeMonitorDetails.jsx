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
import { buildLineDiff, buildSideBySideDiff, downloadCsv, downloadJson, triggerBlobDownload } from "./monitorExport";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import ServiceResultShell from "../../components/client/ServiceResultShell";
import {
  buildContentFindingSummary,
  formatLatency,
  formatObjectiveLabel,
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
  const [checkingNow, setCheckingNow] = useState(false);
  const [alertBusy, setAlertBusy] = useState(false);
  const [alertSaved, setAlertSaved] = useState("");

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

  const handleCheckNow = async () => {
    try {
      setCheckingNow(true);
      setCancelError("");
      await axiosInstance.post(`/content-change-monitors/${encodeURIComponent(id)}/check-now`);
      await fetchDetails({ silent: true });
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || "Could not schedule check now.");
    } finally {
      setCheckingNow(false);
    }
  };

  const handleDownloadReport = async (format) => {
    try {
      const res = await axiosInstance.get(`/content-change-monitors/${encodeURIComponent(id)}/report?format=${format}`, {
        responseType: "blob",
      });
      const mimeMap = {
        pdf: "application/pdf",
        html: "text/html;charset=utf-8",
        csv: "text/csv;charset=utf-8",
        json: "application/json;charset=utf-8",
      };
      triggerBlobDownload(`netshare-content-${id}.${format}`, res.data, mimeMap[format] || "application/octet-stream");
    } catch (err) {
      setCancelError(err.response?.data?.message || `Failed to export ${format.toUpperCase()} report.`);
    }
  };

  const handleAlertPrefToggle = async (key, value) => {
    if (!monitor) return;
    try {
      setAlertBusy(true);
      setAlertSaved("");
      const nextPrefs = { ...(monitor.alertPreferences || {}), [key]: value };
      const res = await axiosInstance.put(`/content-change-monitors/${encodeURIComponent(id)}/alerts`, { alertPreferences: nextPrefs });
      if (res.data?.monitor) {
        setData((prev) => ({ ...prev, monitor: res.data.monitor }));
        setAlertSaved("Alert preferences saved.");
      }
    } catch (err) {
      setCancelError(err.response?.data?.message || "Could not update alert preferences.");
    } finally {
      setAlertBusy(false);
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
  const findingSummary = monitor ? buildContentFindingSummary(monitor, runs) : null;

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
              reportTitle={monitor.name || "Content change report"}
              targetTitle={monitor.targetUrl}
              targetUrl={monitor.targetUrl}
              statusLabel={changeMeta?.label || statusMeta?.label}
              statusTone={monitor.changeStatus === "changed" ? "warn" : monitor.baselineContentHash ? "good" : "neutral"}
              executiveHeadline={findingSummary?.headline || changeMeta?.label || "Monitoring active"}
              executiveSummary={findingSummary?.relevance || null}
              sourceSummary={`${monitor.completedRuns || 0} snapshot(s)`}
              costSummary={`${monitor.spentCredits ?? 0} credits spent`}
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
                  {monitor.status === "active" && monitor.inFlightRuns === 0 && featureEnabled && (
                    <button type="button" className="ps-btn-white" disabled={checkingNow} onClick={handleCheckNow}>
                      {checkingNow ? "Checking..." : "Check Now"}
                    </button>
                  )}
                  <button type="button" className="ps-btn-dark" onClick={() => handleDownloadReport("pdf")}>
                    <Download size={14} /> PDF
                  </button>
                  <button type="button" className="ps-btn-dark" onClick={() => handleDownloadReport("html")}>
                    HTML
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
                { label: "Coverage", value: summary?.monitoringCoveragePercent != null ? `${summary.monitoringCoveragePercent}% (${summary.measuredChecks}/${summary.scheduledExpectedChecks})` : `${summary?.measuredChecks || monitor.completedRuns || 0} / ${monitor.maxRuns}` },
                { label: "Objective", value: formatObjectiveLabel(monitor.objectiveCategory) },
              ]}
              actionsBar={
                <ServiceResultActionsBar
                  serviceType="CONTENT_CHANGE_MONITOR"
                  targetId={id}
                  title={`Content Change: ${monitor.targetUrl}`}
                  objective={`Analyze content baseline and meaningful text changes on ${monitor.targetUrl}.`}
                  askAiPrompt={`What changed since the previous check on ${monitor.targetUrl}, and what is the likely business impact?`}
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
                <div>
                  {isBaselineOnly && (
                    <section className="ns-report-section" aria-label="Baseline status">
                      <div className="ns-vis-issue-row">
                        <span className="ns-vis-issue-badge low">Baseline</span>
                        <div className="ns-vis-issue-body">
                          <span className="ns-vis-issue-title">Initial baseline snapshot recorded — no change report yet</span>
                          <span className="ns-vis-issue-detail">
                            Content change comparisons require a valid previous snapshot. Run Check Now or wait for the next scheduled check to detect added, removed, or modified content.
                          </span>
                        </div>
                      </div>
                    </section>
                  )}

                  {findingSummary && !isBaselineOnly && (findingSummary.action || findingSummary.priceDelta?.fromAmount != null || findingSummary.matchedKeywords?.length > 0 || findingSummary.diffHunks?.length > 0) && (
                    <section className="ns-report-section" aria-label="Change summary">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                        <div>
                          {monitor.lastChangeImportance && (
                            <div style={{ marginBottom: 8 }}>
                              <span className={`ns-vis-issue-badge ${monitor.lastChangeImportance === "high" ? "high" : monitor.lastChangeImportance === "low" ? "low" : "med"}`}>
                                {monitor.lastChangeImportance} importance
                              </span>
                              {monitor.lastChangeCategory && (
                                <span style={{ marginLeft: 8, fontSize: 12.5, color: "var(--ps-text-muted)" }}>
                                  Category: {monitor.lastChangeCategory}
                                </span>
                              )}
                            </div>
                          )}
                          {findingSummary.action && (
                            <p style={{ margin: 0, fontSize: 13.5, color: "var(--ps-text-secondary)", lineHeight: 1.55 }}>
                              <strong style={{ color: "var(--ps-text-primary)" }}>Recommended action:</strong> {findingSummary.action}
                            </p>
                          )}
                        </div>
                        {findingSummary.priceDelta?.fromAmount != null && findingSummary.priceDelta?.toAmount != null && (
                          <div style={{ padding: "8px 12px", borderRadius: 8, border: "1px solid var(--ps-border-subtle)", background: "var(--ps-surface-card)" }}>
                            <div style={{ fontSize: 11, color: "var(--ps-text-muted)" }}>Verified Price Change</div>
                            <strong style={{ fontSize: 14, color: "var(--ps-text-primary)" }}>
                              {findingSummary.priceDelta.currency} {findingSummary.priceDelta.fromAmount} → {findingSummary.priceDelta.toAmount}
                              {findingSummary.priceDelta.percentChange != null ? ` (${findingSummary.priceDelta.percentChange >= 0 ? "+" : ""}${findingSummary.priceDelta.percentChange}%)` : ""}
                            </strong>
                          </div>
                        )}
                      </div>

                      {findingSummary.matchedKeywords?.length > 0 && (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
                          {findingSummary.matchedKeywords.map((kw) => (
                            <span key={kw} className="ps-badge pending">Keyword: {kw}</span>
                          ))}
                        </div>
                      )}

                      {findingSummary.diffHunks?.length > 0 && (
                        <div style={{ marginTop: 14 }}>
                          <h2 className="ns-report-h2" style={{ marginBottom: 10 }}>Before vs After</h2>
                          <div style={{ display: "grid", gap: 6, fontSize: 12.5 }}>
                            {findingSummary.diffHunks.slice(0, 8).map((hunk, idx) => (
                              <div key={idx} style={{ display: "grid", gap: 4 }}>
                                {hunk.before && (
                                  <div style={{ padding: "4px 8px", borderRadius: 6, background: "rgba(225, 29, 72, 0.1)", color: "var(--ps-accent-rose, #e11d48)" }}>
                                    - {hunk.before}
                                  </div>
                                )}
                                {hunk.after && (
                                  <div style={{ padding: "4px 8px", borderRadius: 6, background: "rgba(5, 150, 105, 0.1)", color: "var(--ps-emerald, #059669)" }}>
                                    + {hunk.after}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </section>
                  )}

                  {summary?.missedIntervals > 0 && (
                    <div className="ns-report-notice" role="status" style={{ marginBottom: 14 }}>
                      {summary.missedIntervals} scheduled interval(s) missed or delayed ({summary.monitoringCoveragePercent ?? 0}% coverage) due to offline node windows or infrastructure sleep. Failed runs never overwrite your baseline.
                    </div>
                  )}

                  <ServiceAiInsightCard
                    serviceType="CONTENT_CHANGE_MONITOR"
                    targetId={id}
                    targetLabel={monitor.targetUrl}
                  />
                </div>
              )}

              {activeTab === "details" && (
                <div style={{ display: "grid", gap: 16 }}>
                  <div className="ps-card" style={{ padding: 18 }}>
                    {(monitor.baselineNormalizedText || monitor.lastNormalizedText || monitor.baselineContentPreview || monitor.lastContentPreview) ? (() => {
                      const prevSnap = monitor.baselineNormalizedText || monitor.baselineContentPreview || "";
                      const currSnap = monitor.lastNormalizedText || monitor.lastContentPreview || prevSnap;
                      const diff = buildLineDiff(prevSnap, currSnap);
                      const sideBySide = buildSideBySideDiff(prevSnap, currSnap);
                      return (
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                            <span className="ccm-hash-box-label">
                              Normalized Before vs After ({diff.identical ? "No meaningful changes" : `+${sideBySide.addedCount} added · -${sideBySide.removedCount} removed`})
                              {monitor.lastChangeCategory ? ` · ${monitor.lastChangeCategory} (${monitor.lastChangeImportance || "medium"})` : ""}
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
                                    background: row.type === "added" ? "rgba(5, 150, 105, 0.12)" : row.type === "removed" ? "rgba(225, 29, 72, 0.12)" : "transparent",
                                    color: row.type === "added" ? "var(--ps-emerald, #059669)" : row.type === "removed" ? "var(--ps-accent-rose, #e11d48)" : "var(--ps-text-primary, #cbd5e1)",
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
                                    <div key={idx} style={{ padding: "2px 6px", borderRadius: 4, background: row.type === "removed" ? "rgba(225, 29, 72, 0.12)" : "transparent", color: row.type === "removed" ? "var(--ps-accent-rose, #e11d48)" : row.type === "empty" ? "var(--ps-text-muted)" : "var(--ps-text-primary)", whiteSpace: "pre-wrap", wordBreak: "break-word", minHeight: 18 }}>
                                      {row.type === "removed" ? `- ${row.text}` : row.text || " "}
                                    </div>
                                  ))}
                                </div>
                              </div>
                              <div className="ccm-hash-box" style={{ maxHeight: 360, overflow: "auto" }}>
                                <span className="ccm-hash-box-label">Current Version</span>
                                <div style={{ marginTop: 6, fontFamily: "monospace", fontSize: 11.5 }}>
                                  {sideBySide.right.map((row, idx) => (
                                    <div key={idx} style={{ padding: "2px 6px", borderRadius: 4, background: row.type === "added" ? "rgba(5, 150, 105, 0.12)" : "transparent", color: row.type === "added" ? "var(--ps-emerald, #059669)" : row.type === "empty" ? "var(--ps-text-muted)" : "var(--ps-text-primary)", whiteSpace: "pre-wrap", wordBreak: "break-word", minHeight: 18 }}>
                                      {row.type === "added" ? `+ ${row.text}` : row.text || " "}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </div>
                          )}

                          <details style={{ marginTop: 14 }}>
                            <summary style={{ cursor: "pointer", fontSize: 12.5, color: "var(--ps-text-muted)" }}>
                              Advanced: Raw Captured HTML Preview Comparison
                            </summary>
                            <pre style={{ marginTop: 8, maxHeight: 200, overflow: "auto", fontSize: 11.5, color: "var(--ps-text-secondary)", whiteSpace: "pre-wrap" }}>
                              {monitor.lastContentPreview || "No raw snapshot captured."}
                            </pre>
                          </details>
                        </div>
                      );
                    })() : (
                      <div className="ps-empty-state">
                        <p>Text snapshot previews will appear once the first baseline observation completes.</p>
                      </div>
                    )}
                  </div>

                  <div className="ps-card" style={{ padding: 18 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                      <h3 style={{ margin: 0, fontSize: 15, color: "var(--ps-text-primary)" }}>Alert Preferences</h3>
                      {alertSaved && <span style={{ fontSize: 12, color: "var(--ps-emerald)" }}>{alertSaved}</span>}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 14, fontSize: 13 }}>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnMeaningfulChange !== false} onChange={(e) => handleAlertPrefToggle("notifyOnMeaningfulChange", e.target.checked)} />
                        <span>Meaningful changes</span>
                      </label>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnPriceChange !== false} onChange={(e) => handleAlertPrefToggle("notifyOnPriceChange", e.target.checked)} />
                        <span>Pricing changes</span>
                      </label>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnAvailabilityChange !== false} onChange={(e) => handleAlertPrefToggle("notifyOnAvailabilityChange", e.target.checked)} />
                        <span>Availability changes</span>
                      </label>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnKeywords !== false} onChange={(e) => handleAlertPrefToggle("notifyOnKeywords", e.target.checked)} />
                        <span>Watched keyword triggers</span>
                      </label>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.emailEnabled !== false} onChange={(e) => handleAlertPrefToggle("emailEnabled", e.target.checked)} />
                        <span>Brevo email alerts</span>
                      </label>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "history" && (
                <div style={{ display: "grid", gap: 16 }}>
                  {summary?.trends?.length > 0 && (
                    <div className="ps-card ps-table-panel-card">
                      <div className="ps-panel-header-row">
                        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "var(--ps-text-primary)" }}>Observation Trends</h3>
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
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "var(--ps-text-primary)" }}>Snapshot Timeline ({runs.length})</h3>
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
                                  <td><span className={`ps-badge ${r.status}`}>{runMeta.label}</span>{r.errorReason && <div style={{ fontSize: 10.5, color: "var(--ps-accent-rose)" }}>{r.errorReason}</div>}</td>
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
                  <details className="ns-report-advanced">
                    <summary>Technical hashes &amp; credit ledger ({monitor.spentCredits} / {monitor.creditBudget} credits)</summary>
                    <div className="ps-card" style={{ padding: 18, marginTop: 10 }}>
                      <h3 style={{ margin: "0 0 12px", fontSize: 15, color: "var(--ps-text-primary)" }}>Cryptographic Baseline &amp; Budget</h3>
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
                  </details>
                </div>
              )}

              {showCancelModal && (
                <div className="ccm-modal-backdrop" onClick={() => setShowCancelModal(false)}>
                  <div className="ccm-modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
                    <div className="ccm-modal-header">
                      <Ban size={20} style={{ color: "var(--ps-accent-rose)" }} />
                      <h3 style={{ margin: 0, fontSize: 17, color: "var(--ps-text-primary)" }}>Cancel Content Change Monitor?</h3>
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
