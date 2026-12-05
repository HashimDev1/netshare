import { useEffect, useState, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  Plus,
  Search,
  RefreshCw,
  Globe,
  Clock,
  ExternalLink,
  ShieldAlert,
  Radio,
  CheckCircle,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import {
  isRegionalUptimeMonitorEnabled,
  getMonitorStatusMeta,
} from "./regionalUptimeView";
import "./UptimeMonitors.css";

function UptimeMonitors() {
  const navigate = useNavigate();
  const { socket } = useSocket();
  const [monitors, setMonitors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [featureEnabled, setFeatureEnabled] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const loadData = async () => {
    try {
      setLoading(true);
      setError("");

      const capRes = await axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} }));
      const enabled = isRegionalUptimeMonitorEnabled(capRes.data);
      setFeatureEnabled(enabled);

      const res = await axiosInstance.get("/uptime-monitors");
      setMonitors(res.data?.monitors || []);
    } catch (err) {
      setError(
        err.response?.data?.message ||
        err.message ||
        "Failed to load uptime monitors."
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) loadData();
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = () => {
      void loadData();
    };
    socket.on("monitor:updated", onMonitorUpdated);
    return () => socket.off("monitor:updated", onMonitorUpdated);
  }, [socket]);

  const filteredMonitors = useMemo(() => {
    return monitors.filter((monitor) => {
      const matchesSearch =
        search === "" ||
        monitor.targetUrl?.toLowerCase().includes(search.toLowerCase()) ||
        monitor.targetRegion?.toLowerCase().includes(search.toLowerCase());

      const matchesStatus =
        statusFilter === "all" || monitor.status === statusFilter;

      return matchesSearch && matchesStatus;
    });
  }, [monitors, search, statusFilter]);

  const stats = useMemo(() => {
    const total = monitors.length;
    const active = monitors.filter((m) => m.status === "active").length;
    const completed = monitors.filter((m) => m.status === "completed").length;
    const totalRuns = monitors.reduce((sum, m) => sum + (m.completedRuns || 0) + (m.failedRuns || 0), 0);
    return { total, active, completed, totalRuns };
  }, [monitors]);

  return (
    <ClientLayout
      pageTitle="Regional Uptime Monitoring"
      pageSubtitle=""
    >
      <div className="ps-overview-page uptime-monitors-page">
        {/* Top Header Row matching NetShare style */}
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Regional Uptime Monitoring</h1>
            <p className="ps-page-subtitle">
              Decentralized synthetic uptime checks from geographic edge nodes.
            </p>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <button
              type="button"
              className="ps-btn-dark"
              onClick={loadData}
              disabled={loading}
              title="Refresh monitors"
            >
              <RefreshCw size={14} className={loading ? "spin" : ""} />
              <span>Refresh</span>
            </button>

            <Link
              to="/client/uptime-monitors/new"
              className={`ps-btn-white ${!featureEnabled ? "disabled" : ""}`}
              aria-disabled={!featureEnabled}
              style={!featureEnabled ? { opacity: 0.45, pointerEvents: "none" } : undefined}
              onClick={(e) => {
                if (!featureEnabled) e.preventDefault();
              }}
            >
              <Plus size={15} />
              <span>Create Monitor</span>
            </Link>
          </div>
        </div>

        {/* Feature Gating Alert */}
        {!loading && !featureEnabled && (
          <div className="ps-alert error" role="alert">
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Regional Uptime Monitoring is Currently Disabled</strong>
                <p style={{ margin: "4px 0 0", fontSize: 12.5, opacity: 0.9 }}>
                  This service is governed by backend feature gating (<code>REGIONAL_UPTIME_MONITOR_ENABLED</code>).
                  Synthetic regional polling and automated health check dispatch are currently unavailable.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div className="ps-alert error" role="alert">
            <span>{error}</span>
            <button
              type="button"
              onClick={loadData}
              className="ps-btn-dark"
              style={{ height: 30, padding: "0 12px", fontSize: 12 }}
            >
              <RefreshCw size={12} /> Retry
            </button>
          </div>
        )}

        {/* Summary Metric Counters */}
        {featureEnabled && (
          <section className="uptime-metrics-grid" aria-label="Uptime Monitor Metrics">
            <div className="ps-card ps-card-teal uptime-metric-card">
              <div className="ps-card-decor" aria-hidden="true">
                <div className="ps-card-decor-outer" />
                <div className="ps-card-decor-inner" />
              </div>
              <div className="ps-card-header-clean">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h2 className="ps-card-title">Total Monitors</h2>
                  <Activity size={17} style={{ color: "var(--ps-accent-teal)" }} />
                </div>
                <span className="ps-meta-label">CONFIGURED TARGETS</span>
              </div>
              <div className="ps-numeral">{loading ? "--" : stats.total}</div>
              <span className="ps-desc-text">Registered health checks</span>
            </div>

            <div className="ps-card ps-card-emerald uptime-metric-card">
              <div className="ps-card-decor" aria-hidden="true">
                <div className="ps-card-decor-outer" />
                <div className="ps-card-decor-inner" />
              </div>
              <div className="ps-card-header-clean">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h2 className="ps-card-title">Active Monitoring</h2>
                  <Radio size={17} style={{ color: "var(--ps-accent-emerald)" }} />
                </div>
                <span className="ps-meta-label">CURRENTLY EXECUTING</span>
              </div>
              <div className="ps-numeral">{loading ? "--" : stats.active}</div>
              <span className="ps-desc-text">Continuous polling active</span>
            </div>

            <div className="ps-card ps-card-amber uptime-metric-card">
              <div className="ps-card-decor" aria-hidden="true">
                <div className="ps-card-decor-outer" />
                <div className="ps-card-decor-inner" />
              </div>
              <div className="ps-card-header-clean">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h2 className="ps-card-title">Completed</h2>
                  <CheckCircle size={17} style={{ color: "var(--ps-accent-amber)" }} />
                </div>
                <span className="ps-meta-label">BUDGETS FULFILLED</span>
              </div>
              <div className="ps-numeral">{loading ? "--" : stats.completed}</div>
              <span className="ps-desc-text">Finished all run cycles</span>
            </div>

            <div className="ps-card ps-card-violet uptime-metric-card">
              <div className="ps-card-decor" aria-hidden="true">
                <div className="ps-card-decor-outer" />
                <div className="ps-card-decor-inner" />
              </div>
              <div className="ps-card-header-clean">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h2 className="ps-card-title">Checks Dispatched</h2>
                  <Globe size={17} style={{ color: "var(--ps-accent-violet)" }} />
                </div>
                <span className="ps-meta-label">EDGE EXECUTIONS</span>
              </div>
              <div className="ps-numeral">{loading ? "--" : stats.totalRuns}</div>
              <span className="ps-desc-text">Synthetic runs across nodes</span>
            </div>
          </section>
        )}

        {/* Controls Toolbar: Search & Filter */}
        {featureEnabled && (
          <div className="ps-table-filter-bar">
            <div className="ps-search-input-wrap">
              <Search size={14} />
              <input
                type="text"
                placeholder="Search by URL or region..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="ps-search-field"
              />
              {search && (
                <button
                  type="button"
                  className="ccm-search-clear"
                  onClick={() => setSearch("")}
                  title="Clear search"
                >
                  ×
                </button>
              )}
            </div>

            <div className="ps-filter-pills">
              {["all", "active", "paused", "completed", "budget_exhausted", "cancelled"].map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`ps-filter-pill-btn ${statusFilter === st ? "active" : ""}`}
                  onClick={() => setStatusFilter(st)}
                >
                  {st === "all" ? `All (${monitors.length})` : st.replace("_", " ")}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Loading State */}
        {loading && (
          <div className="ps-loading-state">
            <RefreshCw size={20} className="spin" />
            <span>Loading regional uptime monitors...</span>
          </div>
        )}

        {/* Empty State */}
        {!loading && !error && featureEnabled && filteredMonitors.length === 0 && (
          <div className="ps-card ps-empty-state">
            <Activity size={42} style={{ margin: "0 auto 14px", opacity: 0.35, color: "var(--ps-accent-teal)" }} />
            <h3 style={{ color: "#ffffff", fontSize: 16, fontWeight: 650, margin: "0 0 6px" }}>
              No Uptime Monitors Found
            </h3>
            <p style={{ margin: "0 auto 18px", color: "var(--ps-text-dim)", fontSize: 13, maxWidth: 440 }}>
              {search || statusFilter !== "all"
                ? "No monitors match your current filter criteria."
                : "Continuous synthetic monitoring has not been scheduled yet. Create your first monitor to start measuring availability from regional nodes."}
            </p>
            {search || statusFilter !== "all" ? (
              <button
                type="button"
                className="ps-btn-dark"
                onClick={() => {
                  setSearch("");
                  setStatusFilter("all");
                }}
              >
                Clear Filters
              </button>
            ) : (
              <Link to="/client/uptime-monitors/new" className="ps-btn-white">
                <Plus size={15} />
                <span>Create Monitor</span>
              </Link>
            )}
          </div>
        )}

        {/* Monitors Cards Grid */}
        {!loading && !error && featureEnabled && filteredMonitors.length > 0 && (
          <div className="uptime-cards-grid">
            {filteredMonitors.map((monitor) => {
              const meta = getMonitorStatusMeta(monitor.status);
              const progressPct = monitor.maxRuns > 0
                ? Math.min(100, Math.round(((monitor.completedRuns + monitor.failedRuns) / monitor.maxRuns) * 100))
                : 0;

              return (
                <div
                  key={monitor._id}
                  className="ps-card uptime-card"
                  onClick={() => navigate(`/client/uptime-monitors/${monitor._id}`)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      navigate(`/client/uptime-monitors/${monitor._id}`);
                    }
                  }}
                >
                  <div className="ps-card-decor" aria-hidden="true">
                    <div className="ps-card-decor-outer" />
                  </div>

                  {/* Card Header */}
                  <div className="uptime-card-header">
                    <div className="uptime-card-title-group">
                      <Globe size={16} className="uptime-url-icon" />
                      <span className="uptime-url-text" title={monitor.targetUrl}>
                        {monitor.targetUrl}
                      </span>
                      <a
                        href={monitor.targetUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="uptime-external-link"
                        title="Open URL in new tab"
                      >
                        <ExternalLink size={13} />
                      </a>
                    </div>

                    <span className={`ps-badge ${monitor.status}`}>
                      {meta.label}
                    </span>
                  </div>

                  {/* Badges Bar */}
                  <div className="uptime-card-badges">
                    <span className="uptime-badge-region">{monitor.targetRegion}</span>
                    <span className="uptime-badge-interval">
                      <Clock size={11} />
                      Every {monitor.intervalMinutes}m
                    </span>
                    <span className="uptime-badge-status-code">
                      Expect HTTP {monitor.expectedStatusCode}
                    </span>
                  </div>

                  {/* Progress section */}
                  <div className="uptime-progress-container">
                    <div className="uptime-progress-labels">
                      <span>Executions</span>
                      <span>
                        {monitor.completedRuns + monitor.failedRuns} / {monitor.maxRuns} runs ({progressPct}%)
                      </span>
                    </div>
                    <div className="uptime-progress-track">
                      <div
                        className="uptime-progress-fill"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  </div>

                  {/* Stats Grid */}
                  <div className="uptime-stats-grid">
                    <div className="uptime-stat-item">
                      <span className="uptime-stat-label">Budget</span>
                      <span className="uptime-stat-val">
                        {monitor.spentCredits} / {monitor.creditBudget} credits
                      </span>
                    </div>
                    <div className="uptime-stat-item">
                      <span className="uptime-stat-label">Price / Run</span>
                      <span className="uptime-stat-val">{monitor.perRunCredits} credits</span>
                    </div>
                    <div className="uptime-stat-item">
                      <span className="uptime-stat-label">Next Run</span>
                      <span className="uptime-stat-val">
                        {monitor.nextRunAt
                          ? new Date(monitor.nextRunAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                          : "--"}
                      </span>
                    </div>
                    <div className="uptime-stat-item">
                      <span className="uptime-stat-label">Last Checked</span>
                      <span className="uptime-stat-val">
                        {monitor.lastRunAt
                          ? new Date(monitor.lastRunAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                          : "Never"}
                      </span>
                    </div>
                  </div>

                  {/* Footer */}
                  <div className="uptime-card-footer">
                    <span className="uptime-id-text">
                      ID: {monitor._id.slice(-8)}
                    </span>
                    <span className="uptime-details-link">
                      Telemetry &amp; History →
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </ClientLayout>
  );
}

export default UptimeMonitors;
