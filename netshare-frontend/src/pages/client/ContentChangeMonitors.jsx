import { useEffect, useState, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import {
  isContentChangeMonitorCreationEnabled,
  getMonitorStatusMeta,
  getChangeStatusMeta,
  formatHash,
} from "./contentChangeMonitorView";
import "./ContentChangeMonitors.css";

function ContentChangeMonitors() {
  const navigate = useNavigate();
  const { socket } = useSocket();
  const [monitors, setMonitors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creationEnabled, setCreationEnabled] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const loadData = async () => {
    try {
      setLoading(true);
      setError("");
      // Check capabilities
      const capRes = await axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} }));
      const enabled = isContentChangeMonitorCreationEnabled(capRes.data);
      setCreationEnabled(enabled);

      const res = await axiosInstance.get("/content-change-monitors?limit=100");
      setMonitors(res.data?.monitors || []);
    } catch (err) {
      setError(
        err.response?.data?.message ||
        err.message ||
        "Failed to load content change monitors."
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
    return monitors.filter((m) => {
      const matchesSearch =
        search === "" ||
        m.targetUrl?.toLowerCase().includes(search.toLowerCase()) ||
        m.targetRegion?.toLowerCase().includes(search.toLowerCase());
      const matchesStatus = statusFilter === "all" || m.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [monitors, search, statusFilter]);

  const stats = useMemo(() => {
    const total = monitors.length;
    const active = monitors.filter((m) => m.status === "active").length;
    const totalChanges = monitors.reduce((sum, m) => sum + (m.totalChanges || 0), 0);
    const completedChecks = monitors.reduce((sum, m) => sum + (m.completedRuns || 0), 0);
    const spentCredits = monitors.reduce((sum, m) => sum + (m.spentCredits || 0), 0);
    return { total, active, totalChanges, completedChecks, spentCredits };
  }, [monitors]);

  return (
    <ClientLayout
      pageTitle="Content Change Monitoring"
      pageSubtitle=""
    >
      <div className="ps-overview-page ccm-monitors-page">
        {/* Top Header Row matching NetShare design system */}
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Content Change Monitoring</h1>
            <p className="ps-page-subtitle">
              Automated cryptographic SHA-256 change detection for public web resources.
            </p>
          </div>

          <div className="ccm-header-actions">
            <button
              type="button"
              className="ps-btn-dark"
              onClick={loadData}
              disabled={loading}
              title="Refresh monitors"
            >
              <span>{loading ? "Refreshing…" : "Refresh"}</span>
            </button>

            <Link
              to="/client/content-monitors/new"
              className={`ps-btn-white ${!creationEnabled ? "disabled" : ""}`}
              aria-disabled={!creationEnabled}
              style={!creationEnabled ? { opacity: 0.45, pointerEvents: "none" } : undefined}
              onClick={(e) => {
                if (!creationEnabled) e.preventDefault();
              }}
            >
              <span>Create Monitor</span>
            </Link>
          </div>
        </div>

        {/* Capability Feature Gating Alert */}
        {!loading && !creationEnabled && (
          <div className="ccm-disabled-notice" role="status">
            <span className="ccm-notice-label">Service unavailable</span>
            <div>
              <strong>Content change monitoring is turned off</strong>
              <p>
                Scheduled checks and monitor creation are paused. Enable <code>CONTENT_CHANGE_MONITOR_ENABLED</code> and{" "}
                <code>PUBLIC_DATA_FETCH_ENABLED</code> in platform capabilities to restore the service.
              </p>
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
              Retry
            </button>
          </div>
        )}

        {/* Dashboard 5-Card Metrics Grid */}
        <section className="ccm-stats-grid" aria-label="Content Change Monitor Metrics">
          <div className="ps-card ccm-stat-card">
            <div className="ps-card-header-clean">
              <h2 className="ps-card-title">Total monitors</h2>
              <span className="ps-meta-label">CONFIGURED TARGETS</span>
            </div>
            <div className="ps-numeral">{loading ? "--" : stats.total}</div>
            <span className="ps-desc-text">Registered monitoring jobs</span>
          </div>

          <div className="ps-card ccm-stat-card">
            <div className="ps-card-header-clean">
              <h2 className="ps-card-title">Active monitors</h2>
              <span className="ps-meta-label">ACTIVELY SCHEDULED</span>
            </div>
            <div className="ps-numeral">{loading ? "--" : stats.active}</div>
            <span className="ps-desc-text">Polling nodes in edge regions</span>
          </div>

          <div className="ps-card ccm-stat-card">
            <div className="ps-card-header-clean">
              <h2 className="ps-card-title">Changes detected</h2>
              <span className="ps-meta-label">SHA-256 DIFF EVENTS</span>
            </div>
            <div className="ps-numeral">{loading ? "--" : stats.totalChanges}</div>
            <span className="ps-desc-text">Cryptographic content updates</span>
          </div>

          <div className="ps-card ccm-stat-card">
            <div className="ps-card-header-clean">
              <h2 className="ps-card-title">Completed checks</h2>
              <span className="ps-meta-label">BASELINE RUNS</span>
            </div>
            <div className="ps-numeral">{loading ? "--" : stats.completedChecks}</div>
            <span className="ps-desc-text">Successful edge executions</span>
          </div>

          <div className="ps-card ccm-stat-card">
            <div className="ps-card-header-clean">
              <h2 className="ps-card-title">Credit usage</h2>
              <span className="ps-meta-label">SPENT RUN CREDITS</span>
            </div>
            <div className="ps-numeral">{loading ? "--" : `${stats.spentCredits} credits`}</div>
            <span className="ps-desc-text">Total settlement across checks</span>
          </div>
        </section>

        {/* Filter and Search Bar using NetShare ps-table-filter-bar */}
        <div className="ps-table-filter-bar">
          <div className="ps-search-input-wrap">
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
                Clear
              </button>
            )}
          </div>

          <div className="ps-filter-pills">
            {["all", "active", "paused", "completed", "budget_exhausted", "cancelled"].map(
              (st) => (
                <button
                  key={st}
                  type="button"
                  className={`ps-filter-pill-btn ${statusFilter === st ? "active" : ""}`}
                  onClick={() => setStatusFilter(st)}
                >
                  {st === "all" ? `All (${monitors.length})` : st.replace("_", " ")}
                </button>
              )
            )}
          </div>
        </div>

        {/* Loading State */}
        {loading && (
          <div className="ps-loading-state">
            <span>Loading content change monitors…</span>
          </div>
        )}

        {/* Empty State */}
        {!loading && !error && filteredMonitors.length === 0 && (
          <div className="ps-card ps-empty-state ccm-empty-state">
            <span className="ccm-empty-kicker">MONITOR LIST</span>
            <h3>
              {search || statusFilter !== "all" ? "No matching monitors" : "No monitors yet"}
            </h3>
            <p>
              {search || statusFilter !== "all"
                ? "No monitors match your current search query or filter criteria."
                : "Schedule automated cryptographic change detection on any public HTTPS resource."}
            </p>
            {creationEnabled && (
              <Link to="/client/content-monitors/new" className="ps-btn-white">
                <span>Create your first monitor</span>
              </Link>
            )}
          </div>
        )}

        {/* Monitors Cards Grid */}
        {!loading && !error && filteredMonitors.length > 0 && (
          <div className="ccm-cards-grid">
            {filteredMonitors.map((m) => {
              const statusMeta = getMonitorStatusMeta(m.status);
              const changeMeta = getChangeStatusMeta(m.changeStatus, m.totalChanges);
              const progressPct =
                m.maxRuns > 0
                  ? Math.min(100, Math.round((((m.completedRuns || 0) + (m.failedRuns || 0)) / m.maxRuns) * 100))
                  : 0;

              return (
                <div
                  key={m._id}
                  className="ps-card ccm-card"
                  onClick={() => navigate(`/client/content-monitors/${m._id}`)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      navigate(`/client/content-monitors/${m._id}`);
                    }
                  }}
                >
                  {/* Card Header */}
                  <div className="ccm-card-header">
                    <div className="ccm-card-title-group">
                      <span className="ccm-url-text" title={m.targetUrl}>
                        {m.targetUrl}
                      </span>
                    </div>
                    <span className={`ps-badge ${m.status}`}>
                      {statusMeta.label}
                    </span>
                  </div>

                  {/* Badges Bar */}
                  <div className="ccm-card-badges">
                    <span className="ccm-badge-region">{m.targetRegion}</span>
                    <span className="ccm-badge-interval">
                      Every {m.intervalMinutes}m
                    </span>
                    <span className={`ccm-badge-change ${changeMeta.className}`}>
                      {changeMeta.label}
                    </span>
                  </div>

                  {/* Baseline Hash preview */}
                  <div className="ccm-card-hash-row">
                    <span className="ccm-hash-label">Baseline SHA-256:</span>
                    <code className="ccm-hash-code">
                      {m.baselineContentHash
                        ? formatHash(m.baselineContentHash, 14)
                        : "Awaiting baseline run"}
                    </code>
                  </div>

                  {/* Progress Bar */}
                  <div className="ccm-progress-container">
                    <div className="ccm-progress-labels">
                      <span>Executions</span>
                      <span>
                        {m.completedRuns} / {m.maxRuns} runs ({progressPct}%)
                      </span>
                    </div>
                    <div className="ccm-progress-track">
                      <div
                        className="ccm-progress-fill"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  </div>

                  {/* Card Footer */}
                  <div className="ccm-card-footer">
                    <div className="ccm-footer-item">
                      <span className="ccm-footer-label">Budget</span>
                      <span className="ccm-footer-val">
                        {m.spentCredits} / {m.creditBudget} credits
                      </span>
                    </div>

                    <div className="ccm-footer-item">
                      <span className="ccm-footer-label">Changes</span>
                      <span className="ccm-footer-val change-count">
                        {m.totalChanges || 0}
                      </span>
                    </div>

                    <div className="ccm-footer-item text-right">
                      <span className="ccm-details-link">
                        View details
                      </span>
                    </div>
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

export default ContentChangeMonitors;
