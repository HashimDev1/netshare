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
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { MonitorEvidence } from "./ResultEvidence";
import {
  formatUptimePercent,
  formatLatency,
  getMonitorStatusMeta,
  isRegionalUptimeMonitorEnabled,
} from "./regionalUptimeView";
import "./UptimeMonitorDetails.css";

function UptimeMonitorDetails() {
  const { id } = useParams();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [featureEnabled, setFeatureEnabled] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelError, setCancelError] = useState("");

  const fetchDetails = useCallback(async () => {
    try {
      setLoading(true);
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

            {meta?.canCancel && featureEnabled && (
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
        {error && !monitor && (
          <div className="ps-alert error" role="alert">
            <AlertTriangle size={18} />
            <span>{error}</span>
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
                      Last Check {new Date(monitor.lastRunAt).toLocaleTimeString()}
                    </span>
                  )}
                </div>
              </div>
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
                    <h2 className="ps-card-title">p50 Latency</h2>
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
                    <h2 className="ps-card-title">p95 Latency</h2>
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
                    <span className="uptime-budget-val">{monitor.creditBudget} cr</span>
                  </div>
                  <div className="uptime-budget-item">
                    <span className="uptime-budget-label">Spent Credits</span>
                    <span className="uptime-budget-val spent">{monitor.spentCredits} cr</span>
                  </div>
                  <div className="uptime-budget-item">
                    <span className="uptime-budget-label">Available</span>
                    <span className="uptime-budget-val available">{monitor.availableCredits} cr</span>
                  </div>
                  <div className="uptime-budget-item">
                    <span className="uptime-budget-label">In-Flight Escrow</span>
                    <span className="uptime-budget-val">{monitor.inFlightCredits} cr</span>
                  </div>
                  {monitor.refundedCredits > 0 && (
                    <div className="uptime-budget-item">
                      <span className="uptime-budget-label">Refunded</span>
                      <span className="uptime-budget-val">{monitor.refundedCredits} cr</span>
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
                      {runs.map((run) => {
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
                                  ? new Date(run.completedAt).toLocaleTimeString([], {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                      second: "2-digit",
                                    })
                                  : run.scheduledAt
                                  ? `Sched ${new Date(run.scheduledAt).toLocaleTimeString([], {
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
