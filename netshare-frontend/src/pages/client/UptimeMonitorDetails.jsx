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
import { ResponseAreaChart, StatusStripBar } from "../../components/client/ResultVisuals";
import {
  formatUptimePercent,
  formatLatency,
  getMonitorStatusMeta,
  getMonitorLifecycleActions,
  formatOutcomeMeta,
  formatVerificationMeta,
  buildUptimeExecutiveReport,
  deriveProbeSourceLabel,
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

        {monitor && (() => {
          const report = buildUptimeExecutiveReport(monitor, summary, runs);
          const headline = report.headline;
          const summaryLead =
            (monitor.completedRuns || 0) > 0 || (monitor.failedRuns || 0) > 0
              ? `Expecting HTTP ${monitor.expectedStatusCode} every ${monitor.intervalMinutes} min from ${monitor.targetRegion}${summary?.averageLatencyMs != null ? ` (average latency ${formatLatency(summary.averageLatencyMs)})` : ""}.`
              : `Configured for HTTP ${monitor.expectedStatusCode} checks every ${monitor.intervalMinutes} min from ${monitor.targetRegion}.`;
          const shellStatusTone = report.verificationMeta.tone === "completed"
            ? "good"
            : report.verificationMeta.tone === "failed"
              ? "bad"
              : report.verificationMeta.tone === "pending"
                ? "warn"
                : "neutral";

          return (
          <ServiceResultShell
            backTo="/client/uptime-monitors"
            backLabel="Uptime Monitors"
            serviceTitle="Regional Uptime Monitoring"
            reportTitle={monitor.name || `Regional uptime report`}
            targetTitle={monitor.targetUrl}
            targetUrl={monitor.targetUrl}
            statusLabel={runs.length > 0 ? report.verificationMeta.label : (meta?.label || monitor.status)}
            statusTone={runs.length > 0 ? shellStatusTone : (monitor.status === "active" ? "good" : monitor.status === "budget_exhausted" ? "warn" : "neutral")}
            executiveHeadline={headline}
            executiveSummary={summaryLead}
            sourceSummary={`${monitor.completedRuns || 0} probe(s)`}
            costSummary={`${monitor.spentCredits ?? 0} credits spent`}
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
                onExport={() => downloadJson(`uptime-monitor-${monitor._id}.json`, data)}
                exportLabel="Export JSON"
                limitations={
                  (monitor.completedRuns || 0) === 0
                    ? [
                        monitor.targetRegion === "Cloud"
                          ? "No completed Cloud probe measurements yet."
                          : "No completed regional probe measurements yet.",
                      ]
                    : []
                }
              />
            }
          >
            {activeTab === "overview" && (
              <div>
                {/* 2. Key findings */}
                <section className="ns-report-section" aria-label="Key findings">
                  <h2 className="ns-report-h2">Key findings</h2>
                  <ul className="ns-report-list">
                    {report.keyFindings.map((line, i) => <li key={i}>{line}</li>)}
                  </ul>
                </section>

                {/* 3. Pingdom-style Response Time Trend + Status Strip + Summary Aside */}
                <section className="ns-report-section" aria-label="Response time and availability visualization">
                  <div className="ns-vis-uptime-grid">
                    <div>
                      {(() => {
                        const ordered = [...runs].sort((a, b) => (a.sequence || 0) - (b.sequence || 0)).slice(-60);
                        const chartPoints = ordered
                          .filter((r) => typeof r.responseLatencyMs === "number" && Number.isFinite(r.responseLatencyMs))
                          .map((r) => ({
                            key: r._id || r.sequence,
                            value: r.responseLatencyMs,
                            label: `Check #${r.sequence}`,
                            shortTime: new Date(r.completedAt || r.scheduledAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                            detail: r.verificationLabel || r.outcomeCategory || r.status,
                            failed: r.availabilitySuccess === false && r.outcomeCategory !== "node_unavailable",
                          }));
                        const segments = ordered.map((r) => {
                          const isNodeDown = r.verificationStatus === "node_unavailable" || r.outcomeCategory === "node_unavailable";
                          const tone = isNodeDown
                            ? "neutral"
                            : r.availabilitySuccess === false
                              ? "bad"
                              : r.outcomeCategory === "degraded_performance"
                                ? "warn"
                                : "good";
                          return {
                            key: r._id || r.sequence,
                            tone,
                            title: `Check #${r.sequence}: ${r.verificationLabel || r.status}${r.responseLatencyMs != null ? ` · ${r.responseLatencyMs} ms` : ""}`,
                          };
                        });
                        return (
                          <>
                            <ResponseAreaChart points={chartPoints} label="Response time trend (measured probes)" />
                            <StatusStripBar
                              segments={segments}
                              legendItems={[
                                { tone: "good", label: "Operational" },
                                { tone: "warn", label: "Degraded" },
                                { tone: "bad", label: "Target Failure" },
                                { tone: "neutral", label: "Node Unavailable" },
                              ]}
                            />
                          </>
                        );
                      })()}
                    </div>
                    <div className="ns-vis-uptime-aside">
                      <div className="ns-vis-aside-stat">
                        <span>Avg Response Time</span>
                        <strong>{formatLatency(summary?.averageLatencyMs)}</strong>
                        <small>{formatUptimePercent(summary?.observedAvailabilityPercent ?? summary?.uptimePercent)} availability</small>
                      </div>
                      <div className="ns-vis-aside-stat">
                        <span>Tested From</span>
                        <strong style={{ fontSize: 16 }}>
                          {summary?.testedRegions?.length ? summary.testedRegions.join(", ") : monitor.targetRegion}
                        </strong>
                        <small>
                          {summary?.testedRegionsCount > 1
                            ? `${summary.testedRegionsCount} regions verified`
                            : "Single region tested"}
                        </small>
                      </div>
                    </div>
                  </div>
                </section>

                {/* 4. Regional evidence */}
                <section className="ns-report-section" aria-label="Regional evidence">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
                    <h2 className="ns-report-h2" style={{ margin: 0 }}>Regional evidence</h2>
                    <span style={{ fontSize: 12.5, color: "var(--ps-text-muted)" }}>
                      {summary?.testedRegionsCount === 1
                        ? `Single region tested (${summary.testedRegions[0]})`
                        : summary?.testedRegionsCount > 1
                          ? `${summary.testedRegionsCount} regions tested`
                          : "Awaiting probes"}
                    </span>
                  </div>
                  {report.evidenceRows.length === 0 ? (
                    <div className="ps-empty-state"><p>Probe measurements appear here once checks execute.</p></div>
                  ) : (
                    <div className="ps-table-wrapper">
                      <table className="ps-data-table">
                        <thead>
                          <tr>
                            <th>Region</th>
                            <th>Probe Source</th>
                            <th>Response Time</th>
                            <th>HTTP Status / Failure Reason</th>
                            <th>Timestamp</th>
                            <th>Consecutive Failures</th>
                            <th>Verification Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {report.evidenceRows.map((row) => (
                            <tr key={row.key}>
                              <td><strong>{row.region}</strong></td>
                              <td>{row.probeSource}</td>
                              <td>{row.responseTime}</td>
                              <td style={{ maxWidth: 260, fontSize: 12.5, color: row.isNodeFail ? "var(--ps-amber)" : "var(--ps-text-secondary)" }}>
                                {row.statusOrReason}
                              </td>
                              <td>{row.timestamp}</td>
                              <td>{row.consecutiveFailures}</td>
                              <td>
                                <span className={`ps-badge ${row.verification.tone}`}>
                                  {row.verification.label}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* 4. Recommended next action */}
                <section className="ns-report-section" aria-label="Recommended next action">
                  <h2 className="ns-report-h2">Recommended next action</h2>
                  <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: "var(--ps-text-primary)" }}>
                    {report.recommendedAction}
                  </p>
                </section>

                {/* 5. Technical evidence (expandable) */}
                <details className="ns-report-advanced" style={{ marginTop: 14 }}>
                  <summary>Technical evidence &amp; availability timeline</summary>
                  <div style={{ marginTop: 12 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <Activity size={15} color="#10b981" />
                        <strong style={{ fontSize: 13.5, color: "var(--ps-text-primary)" }}>Availability Timeline</strong>
                      </div>
                      <span style={{ fontSize: 12, color: "var(--ps-text-muted)" }}>
                        {runs.length ? `Latest ${Math.min(60, runs.length)} checks` : "No checks yet"}
                      </span>
                    </div>
                    {(() => {
                      const ordered = [...runs].sort((a, b) => a.sequence - b.sequence).slice(-60);
                      if (!ordered.length) {
                        return <div className="ps-empty-state"><p>Availability segments appear once probes complete.</p></div>;
                      }
                      return (
                        <div>
                          <div style={{ display: "flex", gap: 3, alignItems: "stretch", height: 24 }} role="img" aria-label={`Timeline of ${ordered.length} uptime checks`}>
                            {ordered.map((r) => {
                              const color = r.outcomeCategory === "node_unavailable" || r.verificationStatus === "node_unavailable"
                                ? "#94a3b8"
                                : r.status === "completed"
                                  ? (r.availabilitySuccess === false ? "#f43f5e" : "#10b981")
                                  : r.status === "failed"
                                    ? "#f59e0b"
                                    : "#3f3f46";
                              return (
                                <div
                                  key={r._id || r.sequence}
                                  title={`Check #${r.sequence}: ${r.verificationLabel || r.status}${r.responseLatencyMs != null ? ` · ${r.responseLatencyMs} ms` : ""}`}
                                  style={{ flex: 1, minWidth: 4, borderRadius: 4, background: color, opacity: 0.9 }}
                                />
                              );
                            })}
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--ps-text-muted)", marginTop: 8 }}>
                            <span>Green = Operational · Red = Target Failure · Grey = Node Unavailable (not target down)</span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                </details>

                {/* 6. Export report */}
                <section className="ns-report-section" aria-label="Export report" style={{ marginTop: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    <h2 className="ns-report-h2" style={{ margin: 0 }}>Export report</h2>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {["pdf", "html", "csv", "json"].map((fmt) => (
                        <button key={fmt} type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => (fmt === "json" ? downloadJson(`uptime-monitor-${monitor._id}.json`, data) : handleExportFormat(fmt))}>
                          Export {fmt.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <ServiceAiInsightCard
                  serviceType="REGIONAL_UPTIME_MONITOR"
                  targetId={id}
                  targetLabel={monitor.targetUrl}
                />
              </div>
            )}

            {activeTab === "details" && (
              <div style={{ display: "grid", gap: 16 }}>
                <div className="ps-card ps-table-panel-card">
                  <div className="ps-panel-header-row">
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "var(--ps-text-primary)" }}>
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
                            <th>Probe Source</th>
                            <th>HTTP Status</th>
                            <th>Latency</th>
                            <th>Consecutive Failures</th>
                            <th>Verification Status</th>
                            <th>Timestamp</th>
                          </tr>
                        </thead>
                        <tbody>
                          {runs.slice(0, 25).map((run) => {
                            const isNodeFail = run.verificationStatus === "node_unavailable" || run.outcomeCategory === "node_unavailable" || (run.status === "failed" && /\b(?:node|webrtc|ice|offline|route_expired|no\s+eligible)\b/i.test(run.errorReason || ""));
                            const vMeta = formatVerificationMeta(run.verificationStatus || (isNodeFail ? "node_unavailable" : run.availabilitySuccess ? "operational" : "probe_failure"), run.verificationLabel);
                            return (
                              <tr key={run._id || run.sequence}>
                                <td>{run.nodeRegion || run.region || monitor.targetRegion}</td>
                                <td>{deriveProbeSourceLabel(run)}</td>
                                <td>{run.httpStatus ?? "--"}</td>
                                <td>
                                  {formatLatency(run.responseLatencyMs)}
                                  {(run.dnsLookupMs != null || run.tlsHandshakeMs != null) && (
                                    <div style={{ fontSize: 11, color: "var(--ps-text-muted)" }}>
                                      {[run.dnsLookupMs != null ? `DNS ${run.dnsLookupMs}ms` : null, run.tcpConnectMs != null ? `TCP ${run.tcpConnectMs}ms` : null, run.tlsHandshakeMs != null ? `TLS ${run.tlsHandshakeMs}ms` : null].filter(Boolean).join(" · ")}
                                    </div>
                                  )}
                                </td>
                                <td>{run.consecutiveFailures ?? 0}</td>
                                <td>
                                  {(() => {
                                    const outcome = formatOutcomeMeta(run.outcomeCategory || (run.availabilitySuccess ? "available" : run.status === "failed" ? (isNodeFail ? "node_unavailable" : "target_unavailable") : "unknown"));
                                    return (
                                      <div style={{ display: "grid", gap: 4 }}>
                                        <div><span className={`ps-badge ${vMeta.tone}`}>{vMeta.label}</span></div>
                                        {run.errorReason && <span style={{ color: isNodeFail ? "var(--ps-amber)" : "var(--ps-accent-rose)", fontSize: 12 }}>{run.errorReason}</span>}
                                        {!run.errorReason && outcome.label !== vMeta.label && <span style={{ color: "var(--ps-text-muted)", fontSize: 11.5 }}>{outcome.label}</span>}
                                        {run.contentMatched === false && <span style={{ color: "var(--ps-accent-rose)", fontSize: 11.5 }}>Expected text missing</span>}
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
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "var(--ps-text-primary)" }}>Daily Availability Trends</h3>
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
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "var(--ps-text-primary)" }}>Incidents ({summary.incidents.length})</h3>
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
                                <td style={{ color: "var(--ps-accent-rose)", fontSize: 12 }}>{inc.lastHttpStatus ? `HTTP ${inc.lastHttpStatus} · ` : ""}{inc.lastErrorReason || "Probe failed"}</td>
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
                <div className="ps-card ps-table-panel-card">
                  <div className="ps-panel-header-row">
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "var(--ps-text-primary)" }}>Execution Run Log ({runs.length})</h3>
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
                <details className="ns-report-advanced">
                  <summary>Latency trend chart &amp; chronological probe timeline</summary>
                  <div style={{ marginTop: 12 }}>
                    <MonitorEvidence kind="uptime" data={data} />
                  </div>
                </details>
              </div>
            )}

            {showCancelModal && (
              <div className="uptime-modal-backdrop" onClick={() => !cancelling && setShowCancelModal(false)}>
                <div className="uptime-modal-box" onClick={(e) => e.stopPropagation()}>
                  <div className="uptime-modal-header">
                    <AlertTriangle size={20} style={{ color: "var(--ps-accent-rose)" }} />
                    <h3 style={{ margin: 0, fontSize: 17, color: "var(--ps-text-primary)" }}>Cancel Regional Uptime Monitor?</h3>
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
          );
        })()}
      </div>
    </ClientLayout>
  );
}

export default UptimeMonitorDetails;
