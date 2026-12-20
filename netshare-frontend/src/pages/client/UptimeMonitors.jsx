import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, Eye, Pause, Play, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import {
  CompactMetricsRow,
  MonitorEmptyState,
  MonitorPageHeader,
  MonitorToolbar,
  RowActionMenu,
} from "../../components/client/MonitorPagePrimitives";
import { downloadJson } from "./monitorExport";
import {
  formatLatency,
  getMonitorStatusMeta,
  isRegionalUptimeMonitorEnabled,
} from "./regionalUptimeView";

const HELP_SECTIONS = [
  {
    heading: "Regional Uptime Monitoring",
    body: "Measures real HTTPS endpoint reachability and response latency from residential nodes inside your selected country.",
  },
  {
    heading: "Availability & routing",
    bullets: [
      "Distinguishes website HTTP errors/timeouts from temporary node availability.",
      "Direct and VPN execution classifications are recorded transparently per check.",
      "Detailed latency timelines and run logs open inside each monitor's detail view.",
    ],
  },
];

const classifyEndpointAvailability = (monitor) => {
  const completed = Number(monitor.completedRuns || 0);
  const failed = Number(monitor.failedRuns || 0);
  if (completed === 0 && failed === 0) {
    return { label: "Not yet checked", tone: "", isHealthy: null };
  }
  const errLower = String(monitor.lastErrorReason || "").toLowerCase();
  if (errLower.includes("no eligible") || errLower.includes("node")) {
    return { label: "No regional node available", tone: "pending", isHealthy: null };
  }
  if (monitor.lastStatusCode != null) {
    const matches = Number(monitor.lastStatusCode) === Number(monitor.expectedStatusCode || 200);
    return matches
      ? { label: `Reachable (HTTP ${monitor.lastStatusCode})`, tone: "completed", isHealthy: true }
      : { label: `Target issue (HTTP ${monitor.lastStatusCode})`, tone: "failed", isHealthy: false };
  }
  if (failed > 0 && completed === 0) {
    return { label: "Target unreachable", tone: "failed", isHealthy: false };
  }
  return { label: "Available", tone: "completed", isHealthy: true };
};

function UptimeMonitors() {
  const navigate = useNavigate();
  const { socket } = useSocket();
  const [monitors, setMonitors] = useState([]);
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(null);
  const [featureEnabled, setFeatureEnabled] = useState(false);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [regionFilter, setRegionFilter] = useState("all");
  const [sortBy, setSortBy] = useState("newest");

  const loadData = async () => {
    try {
      setLoading(true);
      setError("");
      const [capRes, res, projRes] = await Promise.all([
        axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} })),
        axiosInstance.get("/uptime-monitors"),
        axiosInstance.get("/uptime-monitors/projects").catch(() => ({ data: { projects: [] } })),
      ]);
      setFeatureEnabled(isRegionalUptimeMonitorEnabled(capRes.data));
      setMonitors(res.data?.monitors || []);
      setProjects(projRes.data?.projects || []);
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
      if (active) return loadData();
      return undefined;
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = () => void loadData();
    socket.on("monitor:updated", onMonitorUpdated);
    return () => socket.off("monitor:updated", onMonitorUpdated);
  }, [socket]);

  const regionOptions = useMemo(() => {
    const regions = [...new Set(monitors.map((m) => m.targetRegion).filter(Boolean))].sort();
    return [
      { value: "all", label: "All regions" },
      ...regions.map((r) => ({ value: r, label: r })),
    ];
  }, [monitors]);

  const filteredMonitors = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = monitors.filter((m) => {
      if (selectedProjectId !== "all" && String(m.projectId || "") !== selectedProjectId) return false;
      if (statusFilter !== "all" && m.status !== statusFilter) return false;
      if (regionFilter !== "all" && m.targetRegion !== regionFilter) return false;
      if (q) {
        const hay = `${m.targetUrl || ""} ${m.name || ""} ${m.targetRegion || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === "latency") {
      return [...rows].sort(
        (a, b) =>
          Number(a.lastLatencyMs ?? 999999) - Number(b.lastLatencyMs ?? 999999)
      );
    }
    if (sortBy === "url") {
      return [...rows].sort((a, b) =>
        String(a.targetUrl || "").localeCompare(String(b.targetUrl || ""))
      );
    }
    return rows;
  }, [monitors, selectedProjectId, search, statusFilter, regionFilter, sortBy]);

  const stats = useMemo(() => {
    let availableEndpoints = 0;
    let attention = 0;
    for (const m of monitors) {
      const avail = classifyEndpointAvailability(m);
      if (avail.isHealthy === true) availableEndpoints += 1;
      else if (avail.isHealthy === false) attention += 1;
    }
    return {
      total: monitors.length,
      active: monitors.filter((m) => m.status === "active").length,
      availableEndpoints,
      attention,
    };
  }, [monitors]);

  const handleTogglePause = async (monitor) => {
    const action = monitor.status === "paused" ? "resume" : "pause";
    try {
      setBusyId(monitor._id);
      setActionError("");
      await axiosInstance.put(`/uptime-monitors/${encodeURIComponent(monitor._id)}/${action}`);
      await loadData();
    } catch (err) {
      setActionError(err.response?.data?.message || `Could not ${action} monitor.`);
    } finally {
      setBusyId("");
    }
  };

  const handleConfirmCancel = async () => {
    if (!confirmCancel) return;
    try {
      setBusyId(confirmCancel._id);
      setActionError("");
      await axiosInstance.delete(`/uptime-monitors/${encodeURIComponent(confirmCancel._id)}`);
      setConfirmCancel(null);
      await loadData();
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not cancel monitor.");
    } finally {
      setBusyId("");
    }
  };

  const hasFilters = Boolean(search.trim() || statusFilter !== "all" || regionFilter !== "all");

  return (
    <ClientLayout pageTitle="Regional Uptime Monitoring" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="Regional Uptime Monitoring"
          subtitle="Verify endpoint availability and response latency from regional residential nodes."
          createTo="/client/uptime-monitors/new"
          createLabel="New Monitor"
          canCreate={featureEnabled}
          onRefresh={loadData}
          refreshing={loading}
          helpTitle="Regional Uptime Monitoring Guide"
          helpSections={HELP_SECTIONS}
        />

        {!loading && !featureEnabled && (
          <div className="ps-alert error" role="status">
            <span>New regional uptime monitor creation is currently paused by platform settings. Stored monitors remain readable below.</span>
          </div>
        )}

        {(error || actionError) && (
          <div className="ps-alert error" role="alert">
            <span>{error || actionError}</span>
            <button type="button" onClick={loadData} className="ps-btn-dark" style={{ height: 32 }}>
              Retry
            </button>
          </div>
        )}

        <CompactMetricsRow
          loading={loading && !monitors.length}
          error={Boolean(error && !monitors.length)}
          metrics={[
            { key: "total", label: "Total monitors", value: stats.total },
            { key: "active", label: "Active monitors", value: stats.active },
            { key: "avail", label: "Available endpoints", value: stats.availableEndpoints, tone: "good" },
            {
              key: "attention",
              label: "Requiring attention",
              value: stats.attention,
              tone: stats.attention > 0 ? "bad" : "",
            },
          ]}
        />

        {projects.length > 0 && (
          <section className="ps-monitor-panel" aria-label="Monitoring projects" style={{ marginBottom: 14 }}>
            <div className="ps-panel-header-row" style={{ marginBottom: 10 }}>
              <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: "var(--ps-text-primary, #fff)" }}>
                Monitoring Projects ({projects.length})
              </h2>
              {selectedProjectId !== "all" && (
                <button type="button" className="ps-btn-dark" style={{ height: 28, fontSize: 12 }} onClick={() => setSelectedProjectId("all")}>
                  Show all monitors
                </button>
              )}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
              {projects.map((proj) => {
                const isSelected = selectedProjectId === String(proj._id);
                return (
                  <div
                    key={proj._id}
                    className="ps-card"
                    style={{
                      padding: 14,
                      cursor: "pointer",
                      borderColor: isSelected ? "var(--ps-emerald)" : "var(--ps-border-subtle)",
                    }}
                    onClick={() => setSelectedProjectId(isSelected ? "all" : String(proj._id))}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <strong style={{ color: "var(--ps-text-primary, #fff)", fontSize: 13.5 }}>{proj.name}</strong>
                      <span className="ps-badge completed">{proj.activeMonitorCount}/{proj.monitorCount} active</span>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--ps-text-muted)", marginTop: 6 }}>
                      {proj.targetUrls?.length || 0} website(s) · {proj.targetRegions?.join(", ")}
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginTop: 8 }}>
                      <span>Avail: <strong>{proj.observedAvailabilityPercent != null ? `${proj.observedAvailabilityPercent}%` : "N/A"}</strong></span>
                      <span>Coverage: <strong>{proj.monitoringCoveragePercent != null ? `${proj.monitoringCoveragePercent}%` : "N/A"}</strong></span>
                      {proj.ongoingIncidentsCount > 0 && <span style={{ color: "#fb7185" }}>{proj.ongoingIncidentsCount} active incident</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section className="ps-monitor-panel" aria-label="Regional uptime monitors">
          <MonitorToolbar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search website or region..."
            filters={[
              {
                label: "Monitor status",
                value: statusFilter,
                onChange: setStatusFilter,
                options: [
                  { value: "all", label: "All statuses" },
                  { value: "active", label: "Active" },
                  { value: "paused", label: "Paused" },
                  { value: "completed", label: "Completed" },
                  { value: "budget_exhausted", label: "Budget reached" },
                  { value: "cancelled", label: "Cancelled" },
                ],
              },
              {
                label: "Region",
                value: regionFilter,
                onChange: setRegionFilter,
                options: regionOptions,
              },
            ]}
            sortValue={sortBy}
            onSortChange={setSortBy}
            sortOptions={[
              { value: "newest", label: "Sort: Newest" },
              { value: "latency", label: "Sort: Fastest latency" },
              { value: "url", label: "Sort: Website A–Z" },
            ]}
          />

          {loading && !monitors.length ? (
            <div className="ps-loading-state">Loading uptime monitors...</div>
          ) : !error && !filteredMonitors.length ? (
            <MonitorEmptyState
              hasFilters={hasFilters}
              onClearFilters={() => {
                setSearch("");
                setStatusFilter("all");
                setRegionFilter("all");
              }}
              emptyTitle="No monitors yet."
              emptyDescription="Set up a regional uptime monitor to verify website availability and latency."
              createTo="/client/uptime-monitors/new"
              createLabel="New Monitor"
              canCreate={featureEnabled}
            />
          ) : (
            <div className="ps-table-wrapper">
              <table className="ps-monitor-table">
                <thead>
                  <tr>
                    <th>Website</th>
                    <th>Region</th>
                    <th>Last observed availability</th>
                    <th>Response latency</th>
                    <th>Last checked</th>
                    <th style={{ textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMonitors.map((monitor) => {
                    const avail = classifyEndpointAvailability(monitor);
                    const statusMeta = getMonitorStatusMeta(monitor.status);
                    const isPaused = monitor.status === "paused";
                    const routeMode = monitor.lastExecutionMode || monitor.executionClass || "";

                    const rowActions = [
                      {
                        label: "View details",
                        icon: <Eye size={14} />,
                        onClick: () => navigate(`/client/uptime-monitors/${monitor._id}`),
                      },
                      {
                        label: "Check again",
                        icon: <RefreshCw size={14} />,
                        onClick: () =>
                          navigate(
                            `/client/submit-task?serviceType=performance_testing&targetUrl=${encodeURIComponent(
                              monitor.targetUrl || ""
                            )}&targetRegion=${encodeURIComponent(monitor.targetRegion || "")}`
                          ),
                      },
                      ...(["active", "paused"].includes(monitor.status)
                        ? [
                            {
                              label: isPaused ? "Resume monitor" : "Pause monitor",
                              icon: isPaused ? <Play size={14} /> : <Pause size={14} />,
                              disabled: busyId === monitor._id,
                              onClick: () => handleTogglePause(monitor),
                            },
                          ]
                        : []),
                      {
                        label: "Ask AI",
                        icon: <Sparkles size={14} />,
                        onClick: () =>
                          navigate(
                            `/client/agent?serviceType=REGIONAL_UPTIME_MONITOR&targetId=${encodeURIComponent(
                              monitor._id
                            )}`
                          ),
                      },
                      {
                        label: "Export JSON",
                        icon: <Download size={14} />,
                        onClick: () => downloadJson(`uptime-monitor-${monitor._id}.json`, monitor),
                      },
                      ...(["active", "paused"].includes(monitor.status)
                        ? [
                            {
                              label: "Cancel monitor",
                              icon: <Trash2 size={14} />,
                              danger: true,
                              disabled: busyId === monitor._id,
                              onClick: () => setConfirmCancel(monitor),
                            },
                          ]
                        : []),
                    ];

                    return (
                      <tr
                        key={monitor._id}
                        tabIndex={0}
                        onClick={() => navigate(`/client/uptime-monitors/${monitor._id}`)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") navigate(`/client/uptime-monitors/${monitor._id}`);
                        }}
                      >
                        <td>
                          <span className="ps-cell-primary" title={monitor.targetUrl}>
                            {monitor.targetUrl}
                          </span>
                          <span className="ps-cell-secondary">
                            {statusMeta.label} · Every {monitor.intervalMinutes}m
                            {routeMode ? ` · ${routeMode}` : ""}
                          </span>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>{monitor.targetRegion || "—"}</td>
                        <td>
                          <span className={`ps-badge ${avail.tone}`}>{avail.label}</span>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          {monitor.lastLatencyMs != null ? formatLatency(monitor.lastLatencyMs) : "—"}
                        </td>
                        <td style={{ whiteSpace: "nowrap", color: "var(--ps-text-muted)" }}>
                          {monitor.lastRunAt ? new Date(monitor.lastRunAt).toLocaleString() : "Not yet checked"}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <RowActionMenu actions={rowActions} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {confirmCancel && (
          <div className="ps-help-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirmCancel(null)}>
            <div className="ps-help-dialog" onClick={(e) => e.stopPropagation()}>
              <h2 style={{ margin: 0, fontSize: 17, color: "var(--ps-text-primary, #ffffff)" }}>Cancel uptime monitor?</h2>
              <p style={{ margin: 0, fontSize: 13, color: "var(--ps-text-muted)" }}>
                Stop scheduled uptime checks on <strong>{confirmCancel.targetUrl}</strong> and refund unused reserved credits.
              </p>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button type="button" className="ps-btn-dark" onClick={() => setConfirmCancel(null)}>
                  Keep running
                </button>
                <button type="button" className="ps-btn-danger" disabled={busyId === confirmCancel._id} onClick={handleConfirmCancel}>
                  {busyId === confirmCancel._id ? "Cancelling..." : "Confirm cancel"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </ClientLayout>
  );
}

export default UptimeMonitors;
