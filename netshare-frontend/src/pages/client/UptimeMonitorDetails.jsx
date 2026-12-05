import { useEffect, useState, useCallback } from "react";
import { useParams, Link } from "react-router-dom";
import {
  ArrowLeft,
  Activity,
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
  TrendingUp,
  Download,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import { MonitorEvidence } from "./ResultEvidence";
import { downloadCsv, downloadJson } from "./monitorExport";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import {
  formatUptimePercent,
  formatLatency,
  getMonitorStatusMeta,
  getMonitorLifecycleActions,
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

  const monitor = data?.monitor;
  const summary = data?.summary;
  const runs = data?.runs || [];

  const meta = monitor ? getMonitorStatusMeta(monitor.status) : null;
  const actions = monitor ? getMonitorLifecycleActions(monitor.status) : null;

  return (
    <ClientLayout
      pageTitle="Monitor Details"
      pageSubtitle=""
    >
      <div className="ps-details-page uptime-details-page">
        {/* Top Header Row matching NetShare style */}
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Uptime Monitor Telemetry</h1>
            <p className="ps-page-subtitle">
              Regional synthetic uptime verification, latency distribution, and edge probe history.
            </p>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <Link to="/client/uptime-monitors" className="ps-btn-dark">
              <ArrowLeft size={15} />
              <span>Back to Monitors</span>
            </Link>

            <button
              type="button"
              className="ps-btn-dark"
              onClick={fetchDetails}
              disabled={loading}
              title="Refresh monitor status"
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
                    `uptime-monitor-${monitor._id}.csv`,
                    ["Sequence", "Status", "Available", "HTTP Status", "Expected", "Latency (ms)", "Region", "Node Region", "Timestamp", "Error"],
                    runs.map((r) => [
                      r.sequence,
                      r.status,
                      r.availabilitySuccess === true ? "Yes" : r.availabilitySuccess === false ? "No" : "",
                      r.httpStatus ?? "",
                      r.expectedStatusCode ?? monitor.expectedStatusCode ?? "",
                      r.responseLatencyMs ?? "",
                      r.region || monitor.targetRegion || "",
                      r.nodeRegion || "",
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
                  onClick={() => downloadJson(`uptime-monitor-${monitor._id}.json`, data)}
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
                <strong>Regional Uptime Monitoring is Currently Disabled</strong>
                <p style={{ margin: "4px 0 0", fontSize: 12.5, opacity: 0.9 }}>
                  The backend service is unavailable (<code>REGIONAL_UPTIME_MONITOR_ENABLED=false</code>).
                  Monitors cannot be actively executed or cancelled until enabled.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Loading State */}
        {loading && !monitor && (
          <div className="ps-loading-state">
            <RefreshCw size={22} className="spin" />
            <span>Loading monitor details &amp; metrics...</span>
          </div>
        )}

        {/* Error State */}
        {error && (
          <div className="ps-alert error" role="alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <AlertTriangle size={18} />
              <span>{error}{monitor ? " Showing previously loaded records." : ""}</span>
            </span>
            <button type="button" className="ps-btn-dark" onClick={() => void fetchDetails()}>Retry</button>
          </div>
        )}

        {monitor && (
          <div className="ps-details-content">
            <MonitorEvidence kind="uptime" data={data} />
            {/* Monitor Header Overview Card */}
            <div className="ps-card ps-details-overview-card uptime-overview-card">
              <div className="ps-card-decor" aria-hidden="true">
                <div className="ps-card-decor-outer" />
                <div className="ps-card-decor-inner" />
              </div>

              <div className="uptime-overview-main">
                <div className="uptime-overview-url-row">
                  <Globe size={20} className="uptime-icon-globe" />
                  <a
                    href={monitor.targetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="uptime-overview-url"
                  >
                    {monitor.targetUrl}
                    <ExternalLink size={13} />
                  </a>

                  <span className={`ps-badge ${monitor.status}`}>
                    {meta?.label}
                  </span>
                </div>

                <div className="uptime-meta-tags">
                  <span className="uptime-meta-tag">
                    <strong>Region:</strong> {monitor.targetRegion}
                  </span>
                  <span className="uptime-meta-tag">
                    <Clock size={12} /> Every {monitor.intervalMinutes}m
                  </span>
                  <span className="uptime-meta-tag">
                    Expect HTTP {monitor.expectedStatusCode}
                  </span>
                  <span className="uptime-meta-tag">
                    <Calendar size={12} />
                    Created {new Date(monitor.createdAt).toLocaleDateString()}
                  </span>
                  {monitor.lastRunAt && (
                    <span className="uptime-meta-tag">
                      Last Check {new Date(monitor.lastRunAt).toLocaleString()}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* AI Incident & Reliability Explanation */}
            <ServiceAiInsightCard
              serviceType="REGIONAL_UPTIME_MONITOR"
              targetId={id}
              title="AI Incident & Reliability Explanation"
              placeholder="Ask why downtime happened, how regional latency compares, or what to check next..."
            />

            {/* Visual Downtime & Availability Timeline */}
            <div className="ps-card ps-table-panel-card" style={{ padding: 20 }}>
              <div className="ps-panel-header-row" style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Activity size={17} style={{ color: "var(--ps-accent-teal)" }} />
                  <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                    Downtime &amp; Availability Timeline
                  </h3>
                </div>
                <span className="ps-meta-label">
                  {runs.length ? `LATEST ${Math.min(60, runs.length)} CHECKS` : "NO CHECKS RECORDED"}
                </span>
              </div>
              {(() => {
                const ordered = [...runs].sort((a, b) => a.sequence - b.sequence).slice(-60);
                if (!ordered.length) {
                  return (
                    <div className="ps-empty-state">
                      <p>Availability timeline segments will populate automatically once regional probe checks complete.</p>
                    </div>
                  );
                }
                return (
                  <div>
                    <div style={{ display: "flex", gap: 3, alignItems: "stretch", height: 28 }} role="img" aria-label={`Timeline of ${ordered.length} uptime checks`}>
                      {ordered.map((r) => {
                        const color = r.status === "completed"
                          ? (r.availabilitySuccess === false ? "#f43f5e" : "#10b981")
                          : r.status === "failed"
                            ? "#f59e0b"
                            : "#475569";
                        const stateLabel = r.status === "completed"
                          ? (r.availabilitySuccess === false ? "Unavailable" : "Available")
                          : r.status;
                        return (
                          <div
                            key={r._id || r.sequence}
                            title={`Check #${r.sequence}: ${stateLabel}${r.responseLatencyMs != null ? ` · ${r.responseLatencyMs} ms` : ""}${r.completedAt ? ` · ${new Date(r.completedAt).toLocaleString()}` : ""}${r.errorReason ? ` (${r.errorReason})` : ""}`}
                            style={{
                              flex: 1,
                              minWidth: 4,
                              borderRadius: 4,
                              background: color,
                              opacity: 0.9,
                            }}
                          />
                        );
                      })}
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#94a3b8", marginTop: 8, flexWrap: "wrap", gap: 8 }}>
                      <span>Oldest shown (#{ordered[0]?.sequence})</span>
                      <span>Legend: Green = Available · Red = Outage · Amber = Execution Failure</span>
                      <span>Latest (#{ordered[ordered.length - 1]?.sequence})</span>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Performance Metrics Cards */}
            <div className="uptime-metrics-grid">
              <div className="ps-card ps-card-teal uptime-metric-card">
                <div className="ps-card-decor" aria-hidden="true">
                  <div className="ps-card-decor-outer" />
                </div>
                <div className="ps-card-header-clean">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h2 className="ps-card-title">Uptime Percentage</h2>
                    <Activity size={16} style={{ color: "var(--ps-accent-teal)" }} />
                  </div>
                  <span className="ps-meta-label">SUCCESS RATIO</span>
                </div>
                <div className="ps-numeral" style={{ fontSize: 32, margin: "10px 0 12px" }}>
                  {formatUptimePercent(summary?.uptimePercent)}
                </div>
                <div className="ps-desc-text" style={{ fontSize: 11.5 }}>
                  {summary?.uptimePercent != null
                    ? `${summary.successfulChecks ?? "Not recorded"} of ${summary.measuredChecks} checks passed`
                    : "No executed runs yet"}
                </div>
              </div>

              <div className="ps-card ps-card-emerald uptime-metric-card">
                <div className="ps-card-decor" aria-hidden="true">
                  <div className="ps-card-decor-outer" />
                </div>
                <div className="ps-card-header-clean">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h2 className="ps-card-title">Median Latency (p50)</h2>
                    <Clock size={16} style={{ color: "var(--ps-accent-emerald)" }} />
                  </div>
                  <span className="ps-meta-label">MEDIAN LATENCY</span>
                </div>
                <div className="ps-numeral" style={{ fontSize: 32, margin: "10px 0 12px" }}>
                  {formatLatency(summary?.p50LatencyMs)}
                </div>
                <div className="ps-desc-text" style={{ fontSize: 11.5 }}>
                  50th percentile response time
                </div>
              </div>

              <div className="ps-card ps-card-violet uptime-metric-card">
                <div className="ps-card-decor" aria-hidden="true">
                  <div className="ps-card-decor-outer" />
                </div>
                <div className="ps-card-header-clean">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h2 className="ps-card-title">Tail Latency (p95)</h2>
                    <Clock size={16} style={{ color: "var(--ps-accent-violet)" }} />
                  </div>
                  <span className="ps-meta-label">TAIL LATENCY</span>
                </div>
                <div className="ps-numeral" style={{ fontSize: 32, margin: "10px 0 12px" }}>
                  {formatLatency(summary?.p95LatencyMs)}
                </div>
                <div className="ps-desc-text" style={{ fontSize: 11.5 }}>
                  95th percentile response time
                </div>
              </div>

              <div className="ps-card ps-card-amber uptime-metric-card">
                <div className="ps-card-decor" aria-hidden="true">
                  <div className="ps-card-decor-outer" />
                </div>
                <div className="ps-card-header-clean">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h2 className="ps-card-title">Average Latency</h2>
                    <Clock size={16} style={{ color: "var(--ps-accent-amber)" }} />
                  </div>
                  <span className="ps-meta-label">MEAN DURATION</span>
                </div>
                <div className="ps-numeral" style={{ fontSize: 32, margin: "10px 0 12px" }}>
                  {formatLatency(summary?.averageLatencyMs)}
                </div>
                <div className="ps-desc-text" style={{ fontSize: 11.5 }}>
                  Across {summary?.measuredChecks || 0} measured checks
                </div>
              </div>
            </div>

            {/* Budget & Execution Progress 2-Column Row */}
            <div className="uptime-panels-two-col">
              {/* Financial Budget Panel */}
              <div className="ps-card uptime-panel-card">
                <div className="ps-card-header-clean" style={{ marginBottom: 16 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Wallet size={17} style={{ color: "var(--ps-accent-violet)" }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                      Credit Budget &amp; Settlement
                    </h3>
                  </div>
                  <span className="ps-meta-label">FINANCIAL AUDIT</span>
                </div>

                <div className="uptime-budget-grid">
                  <div className="uptime-budget-item">
                    <span className="uptime-budget-label">Total Reserved</span>
                    <span className="uptime-budget-val">{monitor.creditBudget} credits</span>
                  </div>
                  <div className="uptime-budget-item">
                    <span className="uptime-budget-label">Spent Credits</span>
                    <span className="uptime-budget-val spent">{monitor.spentCredits} credits</span>
                  </div>
                  <div className="uptime-budget-item">
                    <span className="uptime-budget-label">Available</span>
                    <span className="uptime-budget-val available">{monitor.availableCredits} credits</span>
                  </div>
                  <div className="uptime-budget-item">
                    <span className="uptime-budget-label">In-Flight Escrow</span>
                    <span className="uptime-budget-val">{monitor.inFlightCredits} credits</span>
                  </div>
                  {monitor.refundedCredits > 0 && (
                    <div className="uptime-budget-item">
                      <span className="uptime-budget-label">Refunded</span>
                      <span className="uptime-budget-val">{monitor.refundedCredits} credits</span>
                    </div>
                  )}
                </div>

                <div className="uptime-panel-subinfo">
                  <span>Rate: <strong>{monitor.perRunCredits} credits</strong> per probe</span>
                  <span>
                    Runs executed: <strong>{monitor.completedRuns + monitor.failedRuns} / {monitor.maxRuns}</strong>
                  </span>
                </div>
              </div>

              {/* Scheduling & Execution Status Panel */}
              <div className="ps-card uptime-panel-card">
                <div className="ps-card-header-clean" style={{ marginBottom: 16 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Layers size={17} style={{ color: "var(--ps-accent-teal)" }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                      Scheduling &amp; Dispatch Status
                    </h3>
                  </div>
                  <span className="ps-meta-label">LIFECYCLE</span>
                </div>

                <div className="schedule-status-list">
                  <div className="schedule-row">
                    <span className="schedule-label">Lifecycle Status:</span>
                    <span className={`ps-badge ${monitor.status}`}>
                      {meta?.label}
                    </span>
                  </div>
                  <div className="schedule-row">
                    <span className="schedule-label">Next Scheduled Run:</span>
                    <span className="schedule-val">
                      {monitor.nextRunAt
                        ? new Date(monitor.nextRunAt).toLocaleString()
                        : "None (terminal state)"}
                    </span>
                  </div>
                  <div className="schedule-row">
                    <span className="schedule-label">Last Execution:</span>
                    <span className="schedule-val">
                      {monitor.lastRunAt
                        ? new Date(monitor.lastRunAt).toLocaleString()
                        : "Never"}
                    </span>
                  </div>
                  {monitor.terminalAt && (
                    <div className="schedule-row">
                      <span className="schedule-label">Terminated At:</span>
                      <span className="schedule-val">
                        {new Date(monitor.terminalAt).toLocaleString()}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Daily Trends (if available) */}
            {summary?.trends?.length > 0 && (
              <div className="ps-card ps-table-panel-card">
                <div className="ps-panel-header-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <TrendingUp size={17} style={{ color: "var(--ps-accent-teal)" }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                      Daily Availability Trends
                    </h3>
                  </div>
                  <span className="ps-meta-label">DAILY UPTIME</span>
                </div>
                <div className="ps-table-wrapper">
                  <table className="ps-data-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Uptime Ratio</th>
                        <th>Checks Completed</th>
                        <th>Average Latency</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.trends.map((t) => (
                        <tr key={t.date}>
                          <td>{t.date}</td>
                          <td>
                            <span style={{ fontWeight: 700, color: "var(--ps-accent-teal)" }}>
                              {formatUptimePercent(t.uptimePercent)}
                            </span>
                          </td>
                          <td>{t.checks} {t.checks === 1 ? "check" : "checks"}</td>
                          <td>{formatLatency(t.averageLatencyMs)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Outage & Recovery Incident Log */}
            {Array.isArray(summary?.incidents) && (
              <div className="ps-card ps-table-panel-card">
                <div className="ps-panel-header-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <AlertTriangle size={17} style={{ color: "var(--ps-accent-rose)" }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                      Outages &amp; Recovery History
                    </h3>
                  </div>
                  <span className="ps-meta-label">
                    {summary.incidents.length} {summary.incidents.length === 1 ? "INCIDENT" : "INCIDENTS"} DETECTED
                  </span>
                </div>
                {summary.incidents.length === 0 ? (
                  <div className="ps-empty-state">
                    <p>No downtime or status-mismatch incidents recorded across measured checks.</p>
                  </div>
                ) : (
                  <div className="ps-table-wrapper">
                    <table className="ps-data-table">
                      <thead>
                        <tr>
                          <th>State</th>
                          <th>Started</th>
                          <th>Recovered</th>
                          <th>Checks</th>
                          <th>HTTP / Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.incidents.map((inc, idx) => (
                          <tr key={`${inc.startSequence}-${idx}`}>
                            <td>
                              <span className={`ps-badge ${inc.ongoing ? "failed" : "completed"}`}>
                                {inc.ongoing ? "Ongoing outage" : "Recovered"}
                              </span>
                            </td>
                            <td>{new Date(inc.startedAt).toLocaleString()}</td>
                            <td>{inc.resolvedAt ? new Date(inc.resolvedAt).toLocaleString() : "—"}</td>
                            <td>#{inc.startSequence}{inc.endSequence !== inc.startSequence ? `–#${inc.endSequence}` : ""} ({inc.checkCount})</td>
                            <td style={{ color: "#fb7185", fontSize: 12 }}>
                              {inc.lastHttpStatus ? `HTTP ${inc.lastHttpStatus} · ` : ""}
                              {inc.lastErrorReason || "Probe failed"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Run Execution History Table */}
            <div className="ps-card ps-table-panel-card">
              <div className="ps-panel-header-row">
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Activity size={17} style={{ color: "var(--ps-accent-teal)" }} />
                  <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "#fff" }}>
                    Execution Run History
                  </h3>
                </div>
                <span className="ps-meta-label">
                  {runs.length} {runs.length === 1 ? "RUN" : "RUNS"} RECORDED
                </span>
              </div>

              {runs.length === 0 ? (
                <div className="ps-empty-state">
                  <p>No probe executions recorded yet. The first run will dispatch shortly according to schedule.</p>
                </div>
              ) : (
                <div className="ps-table-wrapper">
                  <table className="ps-data-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Status</th>
                        <th>HTTP Status</th>
                        <th>Latency</th>
                        <th>Target Region</th>
                        <th>Node Region</th>
                        <th>Completed At</th>
                        <th>Outcome / Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.slice((runPage - 1) * 25, runPage * 25).map((run) => {
                        const isSuccess = run.availabilitySuccess === true;
                        const hasResponse = run.httpStatus != null;

                        return (
                          <tr key={run._id || run.sequence}>
                            <td style={{ color: "var(--ps-text-dim)", fontWeight: 600 }}>#{run.sequence}</td>
                            <td>
                              <span
                                className={`ps-badge ${
                                  run.status === "completed"
                                    ? isSuccess
                                      ? "success"
                                      : "pending"
                                    : run.status === "failed"
                                    ? "failed"
                                    : "running"
                                }`}
                              >
                                {run.status}
                              </span>
                            </td>
                            <td>
                              {hasResponse ? (
                                <span
                                  className={`http-code ${
                                    run.httpStatus === run.expectedStatusCode
                                      ? "code-2xx"
                                      : "code-err"
                                  }`}
                                >
                                  {run.httpStatus}
                                </span>
                              ) : (
                                <span style={{ color: "var(--ps-text-dim)" }}>--</span>
                              )}
                            </td>
                            <td>{formatLatency(run.responseLatencyMs)}</td>
                            <td>{run.region}</td>
                            <td>{run.nodeRegion || "--"}</td>
                            <td>
                              <span style={{ color: "var(--ps-text-dim)", fontSize: 12 }}>
                                {run.completedAt
                                  ? new Date(run.completedAt).toLocaleString([], {
                                      month: "short",
                                      day: "numeric",
                                      hour: "2-digit",
                                      minute: "2-digit",
                                      second: "2-digit",
                                    })
                                  : run.scheduledAt
                                  ? `Sched ${new Date(run.scheduledAt).toLocaleString([], {
                                      month: "short",
                                      day: "numeric",
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    })}`
                                  : "--"}
                              </span>
                            </td>
                            <td>
                              {run.errorReason ? (
                                <span style={{ color: "#fb7185", fontSize: 11 }} title={run.errorReason}>
                                  {run.errorReason}
                                </span>
                              ) : isSuccess ? (
                                <span style={{ color: "#34d399", fontSize: 11 }}>
                                  Matched HTTP {run.expectedStatusCode}
                                </span>
                              ) : (
                                <span style={{ color: "var(--ps-text-dim)", fontSize: 11 }}>In progress</span>
                              )}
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
              <p className="ec-footnote" style={{ marginTop: 10 }}>Uptime checks execute HTTP/HTTPS GET probes from verified Android residential nodes; status code mismatches count as regional unavailability and do not evaluate headless browser rendering.</p>
            </div>

            {/* Cancel Confirmation Modal */}
            {showCancelModal && (
              <div className="uptime-modal-backdrop" onClick={() => !cancelling && setShowCancelModal(false)}>
                <div className="uptime-modal-box" onClick={(e) => e.stopPropagation()}>
                  <div className="uptime-modal-header">
                    <AlertTriangle size={22} style={{ color: "var(--ps-accent-rose)" }} />
                    <h3 style={{ margin: 0, fontSize: 17, color: "#fff" }}>
                      Cancel Regional Uptime Monitor?
                    </h3>
                  </div>

                  <p className="uptime-modal-desc">
                    Cancelling this monitor will immediately stop future scheduled health checks.
                  </p>

                  <div className="uptime-modal-refund-box">
                    <div className="refund-row">
                      <span>Unexecuted available credits to be refunded:</span>
                      <strong className="refund-val">{monitor?.availableCredits || 0} credits</strong>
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

                  <div className="uptime-modal-actions">
                    <button
                      type="button"
                      className="ps-btn-dark"
                      onClick={() => setShowCancelModal(false)}
                      disabled={cancelling}
                    >
                      Keep Active
                    </button>
                    <button
                      type="button"
                      className="ps-btn-danger"
                      onClick={handleCancelMonitor}
                      disabled={cancelling}
                    >
                      {cancelling ? "Cancelling..." : "Confirm Cancellation"}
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

export default UptimeMonitorDetails;
