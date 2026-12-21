import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, Eye, Pause, Play, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import StatusStrip from "../../components/client/results/StatusStrip";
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
  computeWindowUptime,
} from "./regionalUptimeView";
import "./UptimeMonitors.css";

const HELP_SECTIONS = [
  {
    heading: "Regional Uptime Monitoring",
    body: "Measures real HTTPS endpoint reachability and response latency from participating regional nodes or cloud checks.",
  },
  {
    heading: "Availability & routing",
    bullets: [
      "Distinguishes website HTTP errors/timeouts from temporary node/execution unavailability.",
      "Direct and VPN execution classifications are recorded transparently per check.",
      "Detailed latency timelines and run logs open inside each monitor's detail view.",
    ],
  },
];

const classifyDotState = (monitor, detail) => {
  const runs = Array.isArray(detail?.runs) ? detail.runs : [];
  const latest = runs[0] || null;
  if (monitor.status === "paused") return { cls: "is-warn", label: "Paused" };
  if (latest) {
    const out = String(latest.outcomeCategory || latest.failureCategory || "").toLowerCase();
    if (latest.status === "completed" && (!out || out === "available" || out === "up")) {
      return { cls: "is-up", label: "Up" };
    }
    if (out.includes("node_unavailable") || out.includes("measurement_failed")) {
      return { cls: "is-warn", label: "Check unavailable" };
    }
    if (latest.status === "failed" || Number(latest.statusCode) >= 400) {
      return { cls: "is-down", label: "Down" };
    }
  }
  const completed = Number(monitor.completedRuns || 0);
  const failed = Number(monitor.failedRuns || 0);
  if (completed === 0 && failed === 0) return { cls: "", label: "Not yet checked" };
  if (failed > 0 && completed === 0) return { cls: "is-down", label: "Issues detected" };
  return { cls: "is-up", label: "Up" };
};

const buildStripItems = (detail) => {
  const runs = Array.isArray(detail?.runs) ? [...detail.runs].slice(0, 30).reverse() : [];
  return runs.map((r, i) => {
    const out = String(r.outcomeCategory || r.failureCategory || "").toLowerCase();
    let status = "unknown";
    if (r.status === "completed" && (!out || out === "available" || out === "up")) status = "pass";
    else if (out.includes("node_unavailable") || out.includes("measurement_failed")) status = "warn";
    else if (r.status === "failed" || Number(r.statusCode) >= 400) status = "fail";
    const stamp = r.completedAt || r.scheduledAt ? new Date(r.completedAt || r.scheduledAt).toLocaleString() : `#${r.sequence ?? i + 1}`;
    const lat = r.latencyMs != null ? ` · ${Math.round(r.latencyMs)} ms` : "";
    const code = r.statusCode != null ? ` · HTTP ${r.statusCode}` : "";
    return { id: r._id || i, status, label: `${stamp}${code}${lat}` };
  });
};

const latestIncidentText = (detail) => {
  const runs = Array.isArray(detail?.runs) ? detail.runs : [];
  const bad = runs.find((r) => r.status === "failed" || (r.statusCode != null && Number(r.statusCode) >= 400));
  if (!bad) return null;
  const reason = bad.errorReason || bad.failureCategory || (bad.statusCode ? `HTTP ${bad.statusCode}` : "Probe failed");
  const when = bad.completedAt || bad.scheduledAt
    ? new Date(bad.completedAt || bad.scheduledAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })
    : "";
  const shortReason = String(reason).length > 58 ? `${String(reason).slice(0, 55)}…` : String(reason);
  return `Last issue${when ? ` (${when})` : ""}: ${shortReason}`;
};

const pctTone = (pct) => {
  if (pct == null) return "";
  if (pct >= 99) return "is-good";
  if (pct >= 95) return "is-warn";
  return "is-bad";
};

function UptimeMonitors() {
  const navigate = useNavigate();
  const { socket } = useSocket();
  const [monitors, setMonitors] = useState([]);
  const [detailsMap, setDetailsMap] = useState({});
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

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const [capRes, res, projRes] = await Promise.all([
        axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} })),
        axiosInstance.get("/uptime-monitors"),
        axiosInstance.get("/uptime-monitors/projects").catch(() => ({ data: { projects: [] } })),
      ]);
      setFeatureEnabled(isRegionalUptimeMonitorEnabled(capRes.data));
      const list = res.data?.monitors || [];
      setMonitors(list);
      setProjects(projRes.data?.projects || []);

      // Fetch real recent run history for up to 12 monitors so StatusStrip and 24h/7d % use genuine API data
      const slice = list.slice(0, 12);
      const settled = await Promise.allSettled(
        slice.map((m) => axiosInstance.get(`/uptime-monitors/${encodeURIComponent(m._id)}`))
      );
      const map = {};
      settled.forEach((entry, idx) => {
        if (entry.status === "fulfilled" && entry.value?.data) {
          map[String(slice[idx]._id)] = entry.value.data;
        }
      });
      setDetailsMap(map);
    } catch (err) {
      setError(
        err.response?.data?.message ||
          err.message ||
          "Failed to load uptime monitors."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) return loadData();
      return undefined;
    });
    return () => { active = false; };
  }, [loadData]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = () => void loadData();
    socket.on("monitor:updated", onMonitorUpdated);
    return () => socket.off("monitor:updated", onMonitorUpdated);
  }, [socket, loadData]);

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
      return [...rows].sort((a, b) => {
        const la = detailsMap[a._id]?.runs?.[0]?.latencyMs ?? 999999;
        const lb = detailsMap[b._id]?.runs?.[0]?.latencyMs ?? 999999;
        return Number(la) - Number(lb);
      });
    }
    if (sortBy === "url") {
      return [...rows].sort((a, b) => String(a.targetUrl || "").localeCompare(String(b.targetUrl || "")));
    }
    return rows;
  }, [monitors, detailsMap, selectedProjectId, search, statusFilter, regionFilter, sortBy]);

  const stats = useMemo(() => {
    let up = 0;
    let attention = 0;
    for (const m of monitors) {
      const dot = classifyDotState(m, detailsMap[String(m._id)]);
      if (dot.cls === "is-up") up += 1;
      else if (dot.cls === "is-down" || dot.cls === "is-warn") attention += 1;
    }
    return {
      total: monitors.length,
      active: monitors.filter((m) => m.status === "active").length,
      up,
      attention,
    };
  }, [monitors, detailsMap]);

  const handleCheckNow = async (monitor) => {
    try {
      setBusyId(monitor._id);
      setActionError("");
      await axiosInstance.post(`/uptime-monitors/${encodeURIComponent(monitor._id)}/check-now`);
      await loadData();
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not trigger check.");
    } finally {
      setBusyId("");
    }
  };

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
          subtitle="Live endpoint health, uptime percentages, and response times across your configured monitors."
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
            { key: "avail", label: "Up now", value: stats.up, tone: "good" },
            {
              key: "attention",
              label: "Needs attention",
              value: stats.attention,
              tone: stats.attention > 0 ? "bad" : "",
            },
          ]}
        />

        {projects.length > 0 && (
          <section className="ps-monitor-panel" aria-label="Monitoring projects" style={{ marginBottom: 14 }}>
            <div className="ps-panel-header-row" style={{ marginBottom: 10 }}>
              <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: "var(--ps-text-primary)" }}>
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
                      <strong style={{ color: "var(--ps-text-primary)", fontSize: 13.5 }}>{proj.name}</strong>
                      <span className="ps-badge completed">{proj.activeMonitorCount}/{proj.monitorCount} active</span>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--ps-text-muted)", marginTop: 6 }}>
                      {proj.targetUrls?.length || 0} website(s) · {proj.targetRegions?.join(", ")}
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
            searchPlaceholder="Search monitor name, URL, or region..."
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
              { value: "latency", label: "Sort: Fastest response" },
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
            <div>
              <div className="up-dash-head" aria-hidden="true">
                <span>Monitor</span>
                <span>Uptime (24h / 7d)</span>
                <span>Recent checks</span>
                <span style={{ textAlign: "right" }}>Response</span>
                <span style={{ textAlign: "right" }}>Actions</span>
              </div>
              <div className="up-dash-list">
                {filteredMonitors.map((monitor) => {
                  const detail = detailsMap[String(monitor._id)];
                  const runs = Array.isArray(detail?.runs) ? detail.runs : [];
                  const dot = classifyDotState(monitor, detail);
                  const statusMeta = getMonitorStatusMeta(monitor.status);
                  const isPaused = monitor.status === "paused";
                  const measuredRuns = runs.filter(
                    (r) => !["node_unavailable", "measurement_failed"].includes(String(r?.outcomeCategory || r?.failureCategory || "").toLowerCase())
                  );
                  const w24 = computeWindowUptime(measuredRuns, 24 * 3600_000);
                  const w7d = computeWindowUptime(measuredRuns, 7 * 24 * 3600_000);
                  const stripItems = buildStripItems(detail);
                  const latestRun = runs[0] || null;
                  const lastLat = latestRun?.latencyMs ?? null;
                  const incident = latestIncidentText(detail);

                  const rowActions = [
                    { label: "View details", icon: <Eye size={14} />, onClick: () => navigate(`/client/uptime-monitors/${monitor._id}`) },
                    ...(monitor.status === "active"
                      ? [{ label: "Check now", icon: <RefreshCw size={14} />, disabled: busyId === monitor._id, onClick: () => handleCheckNow(monitor) }]
                      : []),
                    ...(["active", "paused"].includes(monitor.status)
                      ? [{ label: isPaused ? "Resume monitor" : "Pause monitor", icon: isPaused ? <Play size={14} /> : <Pause size={14} />, disabled: busyId === monitor._id, onClick: () => handleTogglePause(monitor) }]
                      : []),
                    { label: "Ask AI", icon: <Sparkles size={14} />, onClick: () => navigate(`/client/agent?serviceType=REGIONAL_UPTIME_MONITOR&targetId=${encodeURIComponent(monitor._id)}`) },
                    { label: "Export JSON", icon: <Download size={14} />, onClick: () => downloadJson(`uptime-monitor-${monitor._id}.json`, monitor) },
                    ...(["active", "paused"].includes(monitor.status)
                      ? [{ label: "Cancel monitor", icon: <Trash2 size={14} />, danger: true, disabled: busyId === monitor._id, onClick: () => setConfirmCancel(monitor) }]
                      : []),
                  ];

                  return (
                    <div
                      key={monitor._id}
                      className="up-dash-row"
                      role="button"
                      tabIndex={0}
                      onClick={() => navigate(`/client/uptime-monitors/${monitor._id}`)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          navigate(`/client/uptime-monitors/${monitor._id}`);
                        }
                      }}
                    >
                      <div className="up-dash-identity">
                        <span className={`up-dash-dot ${dot.cls}`} title={dot.label} aria-label={dot.label} />
                        <div className="up-dash-name-wrap">
                          <span className="up-dash-name" title={monitor.name || monitor.targetUrl}>
                            {monitor.name || monitor.targetUrl}
                          </span>
                          <span className="up-dash-sub" title={monitor.targetUrl}>
                            {monitor.targetUrl} · {monitor.targetRegion || "—"} · Every {monitor.intervalMinutes}m · {statusMeta.label}
                          </span>
                          {incident && <span className="up-dash-incident" title={incident}>{incident}</span>}
                        </div>
                      </div>

                      <div className="up-dash-pcts">
                        <div className="up-dash-pct">
                          <span>24h</span>
                          <strong className={pctTone(w24.percent)}>
                            {w24.sufficient ? `${w24.percent}%` : "—"}
                          </strong>
                        </div>
                        <div className="up-dash-pct">
                          <span>7d</span>
                          <strong className={pctTone(w7d.percent)}>
                            {w7d.sufficient ? `${w7d.percent}%` : "—"}
                          </strong>
                        </div>
                      </div>

                      <div className="up-dash-strip">
                        {stripItems.length > 0 ? (
                          <>
                            <StatusStrip items={stripItems} legend={false} />
                            <div className="up-dash-strip-meta">
                              <span>{stripItems.length} check{stripItems.length === 1 ? "" : "s"}</span>
                              <span>{dot.label}</span>
                            </div>
                          </>
                        ) : (
                          <span className="up-dash-sub">No checks recorded yet</span>
                        )}
                      </div>

                      <div className="up-dash-latency">
                        <strong>{lastLat != null ? formatLatency(lastLat) : "—"}</strong>
                        <span>{monitor.lastRunAt ? new Date(monitor.lastRunAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Never"}</span>
                      </div>

                      <div className="up-dash-actions" onClick={(e) => e.stopPropagation()}>
                        {monitor.status === "active" && (
                          <button
                            type="button"
                            className="up-dash-icon-btn"
                            title="Check now"
                            aria-label={`Check ${monitor.name || monitor.targetUrl} now`}
                            disabled={busyId === monitor._id}
                            onClick={() => handleCheckNow(monitor)}
                          >
                            <RefreshCw size={14} />
                          </button>
                        )}
                        {["active", "paused"].includes(monitor.status) && (
                          <button
                            type="button"
                            className="up-dash-icon-btn"
                            title={isPaused ? "Resume monitor" : "Pause monitor"}
                            aria-label={`${isPaused ? "Resume" : "Pause"} ${monitor.name || monitor.targetUrl}`}
                            disabled={busyId === monitor._id}
                            onClick={() => handleTogglePause(monitor)}
                          >
                            {isPaused ? <Play size={14} /> : <Pause size={14} />}
                          </button>
                        )}
                        <RowActionMenu actions={rowActions} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {confirmCancel && (
          <div className="ps-help-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirmCancel(null)}>
            <div className="ps-help-dialog" onClick={(e) => e.stopPropagation()}>
              <h2 style={{ margin: 0, fontSize: 17, color: "var(--ps-text-primary)" }}>Cancel uptime monitor?</h2>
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
