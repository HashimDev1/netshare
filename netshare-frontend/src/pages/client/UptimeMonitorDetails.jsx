import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import {
  Activity,
  ShieldAlert,
  AlertTriangle,
  RefreshCw,
  Ban,
  Download,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import { MonitorEvidence } from "./ResultEvidence";
import { downloadCsv, downloadJson } from "./monitorExport";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import ServiceResultShell from "../../components/client/ServiceResultShell";
import {
  formatUptimePercent,
  formatLatency,
  getMonitorStatusMeta,
  getMonitorLifecycleActions,
  formatOutcomeMeta,
  isRegionalUptimeMonitorEnabled,
} from "./regionalUptimeView";
import "./UptimeMonitorDetails.css";

function UptimeMonitorDetails() {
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
  const [runPage, setRunPage] = useState(1);
  const [activeTab, setActiveTab] = useState("overview");
  const [checkNowBusy, setCheckNowBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState("");

  const fetchDetails = useCallback(async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);
      setError("");

      const capRes = await axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} }));
      const enabled = isRegionalUptimeMonitorEnabled(capRes.data);
      setFeatureEnabled(enabled);

      const res = await axiosInstance.get(`/uptime-monitors/${id}?limit=500`);
      if (!res.data?.monitor || !res.data?.summary || !Array.isArray(res.data?.runs)) throw new Error('Incomplete stored monitor evidence. Please retry.');
      setData(res.data);
    } catch (err) {
      if (err.response?.status === 404 && err.response?.data?.message?.includes("unavailable")) {
        setFeatureEnabled(false);
      }
      setError(
        err.response?.data?.message ||
        err.message ||
        "Failed to load uptime monitor details."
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
      const res = await axiosInstance.put(`/uptime-monitors/${id}/${action}`);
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
      const res = await axiosInstance.delete(`/uptime-monitors/${id}`);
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
      setCheckNowBusy(true);
      setActionNotice("");
      setCancelError("");
      await axiosInstance.post(`/uptime-monitors/${id}/check-now`);
      setActionNotice("Immediate regional check scheduled and queued.");
      await fetchDetails({ silent: true });
    } catch (err) {
      setCancelError(err.response?.data?.message || "Could not schedule immediate check.");
    } finally {
      setCheckNowBusy(false);
    }
  };

  const handleExportFormat = async (format) => {
    try {
      const response = await axiosInstance.get(`/uptime-monitors/${id}/report?format=${encodeURIComponent(format)}`, { responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `netshare-uptime-${id}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.message || `Failed to export ${format.toUpperCase()} report.`);
    }
  };

  const monitor = data?.monitor;
  const summary = data?.summary;
  const runs = data?.runs || [];

  const meta = monitor ? getMonitorStatusMeta(monitor.status) : null;
  const actions = monitor ? getMonitorLifecycleActions(monitor.status) : null;

  return (
    <ClientLayout pageTitle="Regional Uptime Intelligence" pageSubtitle="Regional availability & latency checks">
      <div className="ps-details-page uptime-details-page">
        {!featureEnabled && (
          <div className="ps-alert error" role="alert" style={{ marginBottom: 14 }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Regional Uptime Monitoring is Currently Disabled</strong>
                <p style={{ margin: "4px 0 0", fontSize: 12.5, opacity: 0.9 }}>
                  Monitors cannot execute until the regional uptime service is enabled.
                </p>
              </div>
            </div>
          </div>
        )}

        {loading && !monitor && (
          <div className="ps-loading-state">
            <RefreshCw size={22} className="spin" />
            <span>Loading uptime monitor metrics...</span>
          </div>
        )}

        {(error || cancelError) && (
          <div className="ps-alert error" role="alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 14 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <AlertTriangle size={18} />
              <span>{cancelError || error}{monitor && !cancelError ? " Showing previously loaded records." : ""}</span>
            </span>
            <button type="button" className="ps-btn-dark" onClick={() => void fetchDetails()}>Retry</button>
          </div>
        )}
        {actionNotice && (
          <div className="ps-alert success" role="status" style={{ marginBottom: 14 }}>
            <span>{actionNotice}</span>
          </div>
        )}

        {monitor && (
          <ServiceResultShell
            backTo="/client/uptime-monitors"
            backLabel="Uptime Monitors"
            serviceTitle="Regional Website Intelligence"
            targetTitle={monitor.targetUrl}
            statusLabel={meta?.label || monitor.status}
            statusTone={monitor.status === "active" ? "good" : monitor.status === "budget_exhausted" ? "warn" : "neutral"}
            scheduleNotice={monitor.status === "budget_exhausted" ? "Scheduled checks paused because monitor credit budget is exhausted." : null}
            lastExecutedAt={monitor.lastRunAt ? new Date(monitor.lastRunAt).toLocaleString() : "Pending first probe"}
            region={monitor.targetRegion}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            headerActions={
              <>
                <button type="button" className="ps-btn-dark" onClick={fetchDetails} disabled={loading}>
                  <RefreshCw size={14} className={loading ? "spin" : ""} /> Refresh
                </button>
                {monitor.status === "active" && featureEnabled && (
                  <button type="button" className="ps-btn-white" onClick={handleCheckNow} disabled={checkNowBusy || monitor.inFlightRuns > 0}>
                    {checkNowBusy ? "Scheduling..." : monitor.inFlightRuns > 0 ? "Check Running" : "Check Now"}
                  </button>
                )}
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
                <button type="button" className="ps-btn-dark" onClick={() => handleExportFormat("pdf")}>
                  <Download size={14} /> PDF
                </button>
                {actions?.canCancel && (
                  <button type="button" className="ps-btn-danger" onClick={() => setShowCancelModal(true)}>
                    <Ban size={14} /> Cancel
                  </button>
                )}
              </>
            }
            metrics={[
              {
                label: "Observed Availability",
                value: formatUptimePercent(summary?.observedAvailabilityPercent ?? summary?.uptimePercent),
                tone: (summary?.observedAvailabilityPercent ?? summary?.uptimePercent) >= 99 ? "good" : (summary?.observedAvailabilityPercent ?? summary?.uptimePercent) != null ? "warn" : "neutral",
              },
              {
                label: "Monitoring Coverage",
                value: summary?.monitoringCoveragePercent != null
                  ? `${summary.monitoringCoveragePercent}% (${summary.missedIntervals || 0} missed)`
                  : "Pending",
                tone: (summary?.missedIntervals || 0) > 0 ? "warn" : "good",
              },
              {
                label: "Avg / p95 Latency",
                value: summary?.percentilesMeaningful
                  ? `${formatLatency(summary?.averageLatencyMs)} / ${formatLatency(summary?.p95LatencyMs)}`
                  : formatLatency(summary?.averageLatencyMs),
              },
              { label: "Target Checks", value: `${summary?.targetMeasuredChecks ?? summary?.measuredChecks ?? 0} (${monitor.failedRuns || 0} failed)` },
            ]}
            actionsBar={
              <ServiceResultActionsBar
                serviceType="REGIONAL_UPTIME_MONITOR"
                targetId={id}
                title={`Regional Uptime: ${monitor.targetUrl}`}
                objective={`Analyze regional availability, HTTP status, latency, and incidents for ${monitor.targetUrl} from ${monitor.targetRegion}.`}
                askAiPrompt={`Why did any regional uptime probes fail for ${monitor.targetUrl} (${monitor.targetRegion}), and what are the latency and availability findings?`}
                executedAt={monitor.lastRunAt || monitor.updatedAt}
                region={monitor.targetRegion}
                nodeEvidence={`${monitor.completedRuns || 0} completed probe(s), ${monitor.failedRuns || 0} failed`}
                onExport={() => downloadJson(`uptime-monitor-${monitor._id}.json`, data)}
                exportLabel="Export JSON"
                limitations={
                  (monitor.completedRuns || 0) === 0
                    ? ["No completed regional probe measurements yet; awaiting eligible node execution."]
                    : []
                }
              />
            }
          >
            {activeTab === "overview" && (
              <div style={{ display: "grid", gap: 16 }}>
                <ServiceAiInsightCard
                  serviceType="REGIONAL_UPTIME_MONITOR"
                  targetId={id}
                  targetLabel={monitor.targetUrl}
                />

                {summary?.outcomeBreakdown && (
                  <div className="ps-card" style={{ padding: 16 }}>
                    <h3 style={{ margin: "0 0 10px", fontSize: 14.5, fontWeight: 600, color: "#fff" }}>Observation State Breakdown</h3>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {Object.entries(summary.outcomeBreakdown)
                        .filter(([, count]) => count > 0)
                        .map(([key, count]) => {
                          const badge = formatOutcomeMeta(key);
                          return (
                            <span key={key} className={`ps-badge ${badge.tone}`}>
                              {badge.label}: {count}
                            </span>
                          );
                        })}
                    </div>
                  </div>
                )}

                <div className="ps-card ps-table-panel-card" style={{ padding: 18 }}>
                  <div className="ps-panel-header-row" style={{ marginBottom: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <Activity size={16} color="#10b981" />
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                        Availability Timeline
                      </h3>
                    </div>
                    <span className="ps-meta-label">
                      {runs.length ? `LATEST ${Math.min(60, runs.length)} CHECKS` : "NO CHECKS YET"}
                    </span>
                  </div>
                  {(() => {
                    const ordered = [...runs].sort((a, b) => a.sequence - b.sequence).slice(-60);
                    if (!ordered.length) {
                      return <div className="ps-empty-state"><p>Availability segments appear once regional probes complete.</p></div>;
                    }
                    return (
                      <div>
                        <div style={{ display: "flex", gap: 3, alignItems: "stretch", height: 26 }} role="img" aria-label={`Timeline of ${ordered.length} uptime checks`}>
                          {ordered.map((r) => {
                            const color = r.status === "completed" ? (r.availabilitySuccess === false ? "#f43f5e" : "#10b981") : r.status === "failed" ? "#f59e0b" : "#3f3f46";
                            return (
                              <div
                                key={r._id || r.sequence}
                                title={`Check #${r.sequence}: ${r.status}${r.responseLatencyMs != null ? ` · ${r.responseLatencyMs} ms` : ""}`}
                                style={{ flex: 1, minWidth: 4, borderRadius: 4, background: color, opacity: 0.9 }}
                              />
                            );
                          })}
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--ps-text-secondary)", marginTop: 8 }}>
                          <span>Green = Available · Red = Outage · Amber = Node/Execution Failure</span>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            )}

            {activeTab === "details" && (
              <div style={{ display: "grid", gap: 16 }}>
                <div className="ps-card ps-table-panel-card">
                  <div className="ps-panel-header-row">
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                      Regional Measurements &amp; Latency
                    </h3>
                    <span>Expected HTTP {monitor.expectedStatusCode} · Interval {monitor.intervalMinutes}m</span>
                  </div>
                  {runs.length === 0 ? (
                    <div className="ps-empty-state"><p>No probe measurements stored yet.</p></div>
                  ) : (
                    <div className="ps-table-wrapper">
                      <table className="ps-data-table">
                        <thead>
                          <tr>
                            <th>Region</th>
                            <th>HTTP Status</th>
                            <th>Latency</th>
                            <th>Outcome Classification</th>
                            <th>Timestamp</th>
                          </tr>
                        </thead>
                        <tbody>
                          {runs.slice(0, 25).map((run) => {
                            const isNodeFail = run.status === "failed" || /\b(?:node|webrtc|ice|offline|route_expired|no\s+eligible)\b/i.test(run.errorReason || "");
                            return (
                              <tr key={run._id || run.sequence}>
                                <td>
                                  {run.nodeRegion || run.region || monitor.targetRegion}
                                  {run.observedConnectionClass && run.observedConnectionClass !== "unknown"
                                    ? ` (${
                                        run.observedConnectionClass === "vpn"
                                          ? "VPN"
                                          : run.observedConnectionClass === "cloud"
                                            ? "Cloud"
                                            : run.observedConnectionClass === "external_probe"
                                              ? "External Probe"
                                              : run.observedConnectionClass === "external_lighthouse"
                                                ? "Lighthouse"
                                                : "Direct"
                                      })`
                                    : ""}
                                </td>
                                <td>{run.httpStatus ?? "--"}</td>
                                <td>
                                  {formatLatency(run.responseLatencyMs)}
                                  {(run.dnsLookupMs != null || run.tlsHandshakeMs != null) && (
                                    <div style={{ fontSize: 11, color: "#94a3b8" }}>
                                      {[run.dnsLookupMs != null ? `DNS ${run.dnsLookupMs}ms` : null, run.tcpConnectMs != null ? `TCP ${run.tcpConnectMs}ms` : null, run.tlsHandshakeMs != null ? `TLS ${run.tlsHandshakeMs}ms` : null].filter(Boolean).join(" · ")}
                                    </div>
                                  )}
                                </td>
                                <td>
                                  {(() => {
                                    const outcome = formatOutcomeMeta(run.outcomeCategory || (run.availabilitySuccess ? "available" : run.status === "failed" ? (isNodeFail ? "node_unavailable" : "target_unavailable") : "unknown"));
                                    return (
                                      <div style={{ display: "grid", gap: 4 }}>
                                        <div><span className={`ps-badge ${outcome.tone}`}>{outcome.label}</span></div>
                                        {run.errorReason && <span style={{ color: isNodeFail ? "#fbbf24" : "#fb7185", fontSize: 12 }}>{run.errorReason}</span>}
                                        {run.contentMatched === false && <span style={{ color: "#fb7185", fontSize: 11.5 }}>Expected text missing</span>}
                                      </div>
                                    );
                                  })()}
                                </td>
                                <td>{new Date(run.completedAt || run.scheduledAt).toLocaleString()}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === "history" && (
              <div style={{ display: "grid", gap: 16 }}>
                {summary?.trends?.length > 0 && (
                  <div className="ps-card ps-table-panel-card">
                    <div className="ps-panel-header-row">
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>Daily Availability Trends</h3>
                    </div>
                    <div className="ps-table-wrapper">
                      <table className="ps-data-table">
                        <thead><tr><th>Date</th><th>Uptime Ratio</th><th>Checks</th><th>Avg Latency</th></tr></thead>
                        <tbody>
                          {summary.trends.map((t) => (
                            <tr key={t.date}>
                              <td>{t.date}</td>
                              <td>{formatUptimePercent(t.uptimePercent)}</td>
                              <td>{t.checks}</td>
                              <td>{formatLatency(t.averageLatencyMs)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {Array.isArray(summary?.incidents) && (
                  <div className="ps-card ps-table-panel-card">
                    <div className="ps-panel-header-row">
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>Incidents ({summary.incidents.length})</h3>
                    </div>
                    {summary.incidents.length === 0 ? (
                      <div className="ps-empty-state"><p>No downtime incidents recorded.</p></div>
                    ) : (
                      <div className="ps-table-wrapper">
                        <table className="ps-data-table">
                          <thead><tr><th>State</th><th>Started</th><th>Recovered</th><th>Checks</th><th>Details</th></tr></thead>
                          <tbody>
                            {summary.incidents.map((inc, idx) => (
                              <tr key={`${inc.startSequence}-${idx}`}>
                                <td><span className={`ps-badge ${inc.ongoing ? "failed" : "completed"}`}>{inc.ongoing ? "Ongoing" : "Recovered"}</span></td>
                                <td>{new Date(inc.startedAt).toLocaleString()}</td>
                                <td>{inc.resolvedAt ? new Date(inc.resolvedAt).toLocaleString() : "—"}</td>
                                <td>#{inc.startSequence}{inc.endSequence !== inc.startSequence ? `–#${inc.endSequence}` : ""}</td>
                                <td style={{ color: "#fb7185", fontSize: 12 }}>{inc.lastHttpStatus ? `HTTP ${inc.lastHttpStatus} · ` : ""}{inc.lastErrorReason || "Probe failed"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeTab === "evidence" && (
              <div style={{ display: "grid", gap: 16 }}>
                <MonitorEvidence kind="uptime" data={data} />
                <div className="ps-card ps-table-panel-card">
                  <div className="ps-panel-header-row">
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>Execution Run Log ({runs.length})</h3>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button type="button" className="ps-btn-dark" onClick={() => handleExportFormat("html")}>
                        <Download size={13} /> Export HTML
                      </button>
                      <button
                        type="button"
                        className="ps-btn-dark"
                        onClick={() => downloadCsv(
                          `uptime-monitor-${monitor._id}.csv`,
                          ["Sequence", "Status", "Outcome", "Available", "HTTP Status", "Expected", "Latency (ms)", "Region", "Node Region", "Timestamp", "Error"],
                          runs.map((r) => [r.sequence, r.status, r.outcomeCategory || "", r.availabilitySuccess === true ? "Yes" : r.availabilitySuccess === false ? "No" : "", r.httpStatus ?? "", r.expectedStatusCode ?? monitor.expectedStatusCode ?? "", r.responseLatencyMs ?? "", r.region || monitor.targetRegion || "", r.nodeRegion || "", r.completedAt || r.scheduledAt || "", r.errorReason || ""])
                        )}
                      >
                        <Download size={13} /> Export CSV
                      </button>
                    </div>
                  </div>
                  <div className="ps-table-wrapper">
                    <table className="ps-data-table">
                      <thead><tr><th>#</th><th>Status</th><th>HTTP</th><th>Latency</th><th>Node Region</th><th>Completed</th><th>Details</th></tr></thead>
                      <tbody>
                        {runs.slice((runPage - 1) * 25, runPage * 25).map((run) => (
                          <tr key={run._id || run.sequence}>
                            <td>#{run.sequence}</td>
                            <td><span className={`ps-badge ${run.status}`}>{run.status}</span></td>
                            <td>{run.httpStatus ?? "--"}</td>
                            <td>{formatLatency(run.responseLatencyMs)}</td>
                            <td>{run.nodeRegion || "--"}</td>
                            <td>{run.completedAt ? new Date(run.completedAt).toLocaleString() : "--"}</td>
                            <td>{run.errorReason || (run.availabilitySuccess ? "Passed" : "Pending")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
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

            {showCancelModal && (
              <div className="uptime-modal-backdrop" onClick={() => !cancelling && setShowCancelModal(false)}>
                <div className="uptime-modal-box" onClick={(e) => e.stopPropagation()}>
                  <div className="uptime-modal-header">
                    <AlertTriangle size={20} style={{ color: "var(--ps-accent-rose)" }} />
                    <h3 style={{ margin: 0, fontSize: 17, color: "#fff" }}>Cancel Regional Uptime Monitor?</h3>
                  </div>
                  <p className="uptime-modal-desc">Future scheduled health checks will stop and unspent reserved credits will be refunded.</p>
                  {cancelError && <div className="ps-alert error">{cancelError}</div>}
                  <div className="uptime-modal-actions">
                    <button type="button" className="ps-btn-dark" onClick={() => setShowCancelModal(false)} disabled={cancelling}>Keep Active</button>
                    <button type="button" className="ps-btn-danger" onClick={handleCancelMonitor} disabled={cancelling}>{cancelling ? "Cancelling..." : "Confirm Cancellation"}</button>
                  </div>
                </div>
              </div>
            )}
          </ServiceResultShell>
        )}
      </div>
    </ClientLayout>
  );
}

export default UptimeMonitorDetails;
