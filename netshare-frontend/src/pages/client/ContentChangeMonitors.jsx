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
  formatObjectiveLabel,
  getMonitorStatusMeta,
  isContentChangeMonitorCreationEnabled,
} from "./contentChangeMonitorView";

const HELP_SECTIONS = [
  {
    heading: "Content Change Monitoring",
    body: "Automatically detects meaningful text, pricing, policy, and page structure updates on monitored HTTPS URLs.",
  },
  {
    heading: "How checks work",
    bullets: [
      "The first check captures an initial page snapshot.",
      "Scheduled regional checks compare new page content against that snapshot and flag differences.",
      "Credit usage and raw diff snapshots remain available inside each monitor's detail view.",
    ],
  },
];

const formatLatestFinding = (m) => {
  if (!m.baselineContentHash && (m.completedRuns || 0) === 0) {
    return "Waiting for first check";
  }
  if (m.changeStatus === "changed" || Number(m.totalChanges || 0) > 0) {
    if (m.lastDiffSummary?.headline) {
      return m.lastDiffSummary.headline;
    }
    if (m.lastMeaningfulSummary && typeof m.lastMeaningfulSummary === "string") {
      return m.lastMeaningfulSummary;
    }
    const count = Number(m.totalChanges || 0);
    return count > 1 ? `New content detected (${count} updates)` : "New content detected";
  }
  return "No changes detected";
};

function ContentChangeMonitors() {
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
  const [creationEnabled, setCreationEnabled] = useState(false);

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
        axiosInstance.get("/content-change-monitors?limit=100"),
        axiosInstance.get("/content-change-monitors/projects").catch(() => ({ data: { projects: [] } })),
      ]);
      setCreationEnabled(isContentChangeMonitorCreationEnabled(capRes.data));
      setMonitors(res.data?.monitors || []);
      setProjects(projRes.data?.projects || []);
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
        const hay = `${m.targetUrl || ""} ${m.name || ""} ${m.targetRegion || ""} ${m.lastMeaningfulSummary || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === "changes") {
      return [...rows].sort((a, b) => Number(b.totalChanges || 0) - Number(a.totalChanges || 0));
    }
    if (sortBy === "url") {
      return [...rows].sort((a, b) =>
        String(a.targetUrl || "").localeCompare(String(b.targetUrl || ""))
      );
    }
    return rows;
  }, [monitors, selectedProjectId, search, statusFilter, regionFilter, sortBy]);

  const handleCheckNow = async (monitor) => {
    try {
      setBusyId(monitor._id);
      setActionError("");
      await axiosInstance.post(`/content-change-monitors/${encodeURIComponent(monitor._id)}/check-now`);
      await loadData();
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not schedule immediate check.");
    } finally {
      setBusyId("");
    }
  };

  const stats = useMemo(() => {
    return {
      total: monitors.length,
      active: monitors.filter((m) => m.status === "active").length,
      totalChanges: monitors.reduce((sum, m) => sum + Number(m.totalChanges || 0), 0),
      completedChecks: monitors.reduce((sum, m) => sum + Number(m.completedRuns || 0), 0),
    };
  }, [monitors]);

  const handleTogglePause = async (monitor) => {
    const action = monitor.status === "paused" ? "resume" : "pause";
    try {
      setBusyId(monitor._id);
      setActionError("");
      await axiosInstance.put(`/content-change-monitors/${encodeURIComponent(monitor._id)}/${action}`);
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
      await axiosInstance.delete(`/content-change-monitors/${encodeURIComponent(confirmCancel._id)}`);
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
    <ClientLayout pageTitle="Content Change Monitoring" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="Content Change Monitoring"
          subtitle="Monitor public web pages and get alerted when meaningful content changes."
          createTo="/client/content-monitors/new"
          createLabel="New Monitor"
          canCreate={creationEnabled}
          onRefresh={loadData}
          refreshing={loading}
          helpTitle="Content Change Monitoring Guide"
          helpSections={HELP_SECTIONS}
        />

        {!loading && !creationEnabled && (
          <div className="ps-alert error" role="status">
            <span>New content monitor creation is currently paused by platform settings. Existing monitors remain readable below.</span>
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
            {
              key: "changes",
              label: "Changes detected",
              value: stats.totalChanges,
              tone: stats.totalChanges > 0 ? "warn" : "",
            },
            { key: "checks", label: "Completed checks", value: stats.completedChecks },
          ]}
        />

        {projects.length > 0 && (
          <section className="ps-card" style={{ padding: 14, marginBottom: 14 }} aria-label="Monitoring projects">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 13.5, color: "var(--ps-text-primary, #fff)" }}>Monitoring Projects ({projects.length})</strong>
              {selectedProjectId !== "all" && (
                <button type="button" className="ps-btn-dark" style={{ height: 28, fontSize: 12 }} onClick={() => setSelectedProjectId("all")}>
                  Show All Monitors
                </button>
              )}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
              {projects.map((p) => {
                const isSelected = selectedProjectId === String(p._id);
                return (
                  <button
                    key={p._id}
                    type="button"
                    onClick={() => setSelectedProjectId(isSelected ? "all" : String(p._id))}
                    style={{
                      textAlign: "left",
                      padding: "10px 12px",
                      borderRadius: 8,
                      border: `1px solid ${isSelected ? "var(--ps-emerald)" : "var(--ps-border-subtle)"}`,
                      background: "var(--ps-surface-card)",
                      color: "var(--ps-text-primary)",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                    <div style={{ fontSize: 12, color: "var(--ps-text-muted)", marginTop: 2 }}>
                      {p.monitorCount} page(s) · {formatObjectiveLabel(p.objectiveCategory)} · {p.totalChanges || 0} changes
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <section className="ps-monitor-panel" aria-label="Content change monitor list">
          <MonitorToolbar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search website or region..."
            filters={[
              {
                label: "Monitoring status",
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
              { value: "changes", label: "Sort: Most changes" },
              { value: "url", label: "Sort: Website A–Z" },
            ]}
          />

          {loading && !monitors.length ? (
            <div className="ps-loading-state">Loading content change monitors...</div>
          ) : !error && !filteredMonitors.length ? (
            <MonitorEmptyState
              hasFilters={hasFilters}
              onClearFilters={() => {
                setSearch("");
                setStatusFilter("all");
                setRegionFilter("all");
              }}
              emptyTitle="No monitors yet."
              emptyDescription="Track any public HTTPS page to receive notifications when content updates."
              createTo="/client/content-monitors/new"
              createLabel="New Monitor"
              canCreate={creationEnabled}
            />
          ) : (
            <div className="ps-table-wrapper">
              <table className="ps-monitor-table">
                <thead>
                  <tr>
                    <th>Website</th>
                    <th>Monitoring status</th>
                    <th>Latest change</th>
                    <th>Last checked</th>
                    <th>Next check</th>
                    <th style={{ textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMonitors.map((m) => {
                    const statusMeta = getMonitorStatusMeta(m.status);
                    const finding = formatLatestFinding(m);
                    const hasChange = m.changeStatus === "changed" || Number(m.totalChanges || 0) > 0;
                    const isPaused = m.status === "paused";

                    const rowActions = [
                      {
                        label: "View details",
                        icon: <Eye size={14} />,
                        onClick: () => navigate(`/client/content-monitors/${m._id}`),
                      },
                      ...(m.status === "active" && m.inFlightRuns === 0
                        ? [
                            {
                              label: "Run check now",
                              icon: <RefreshCw size={14} />,
                              disabled: busyId === m._id,
                              onClick: () => handleCheckNow(m),
                            },
                          ]
                        : []),
                      ...(["active", "paused"].includes(m.status)
                        ? [
                            {
                              label: isPaused ? "Resume monitor" : "Pause monitor",
                              icon: isPaused ? <Play size={14} /> : <Pause size={14} />,
                              disabled: busyId === m._id,
                              onClick: () => handleTogglePause(m),
                            },
                          ]
                        : []),
                      {
                        label: "Ask AI",
                        icon: <Sparkles size={14} />,
                        onClick: () =>
                          navigate(
                            `/client/agent?serviceType=CONTENT_CHANGE_MONITOR&targetId=${encodeURIComponent(
                              m._id
                            )}`
                          ),
                      },
                      {
                        label: "Export JSON",
                        icon: <Download size={14} />,
                        onClick: () => downloadJson(`content-monitor-${m._id}.json`, m),
                      },
                      ...(["active", "paused"].includes(m.status)
                        ? [
                            {
                              label: "Cancel monitor",
                              icon: <Trash2 size={14} />,
                              danger: true,
                              disabled: busyId === m._id,
                              onClick: () => setConfirmCancel(m),
                            },
                          ]
                        : []),
                    ];

                    return (
                      <tr
                        key={m._id}
                        tabIndex={0}
                        onClick={() => navigate(`/client/content-monitors/${m._id}`)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") navigate(`/client/content-monitors/${m._id}`);
                        }}
                      >
                        <td>
                          <span className="ps-cell-primary" title={m.targetUrl}>
                            {m.name || m.targetUrl}
                          </span>
                          <span className="ps-cell-secondary">
                            {formatObjectiveLabel(m.objectiveCategory)} · {m.targetRegion || "Global"} · Every {m.intervalMinutes}m
                          </span>
                        </td>
                        <td>
                          <span className={`ps-badge ${m.status}`}>{statusMeta.label}</span>
                        </td>
                        <td>
                          <span style={{ color: hasChange ? "#fbbf24" : "var(--ps-text-secondary)", fontWeight: hasChange ? 600 : 400 }}>
                            {finding}
                          </span>
                        </td>
                        <td style={{ whiteSpace: "nowrap", color: "var(--ps-text-muted)" }}>
                          {m.lastRunAt ? new Date(m.lastRunAt).toLocaleString() : "Not yet checked"}
                        </td>
                        <td style={{ whiteSpace: "nowrap", color: "var(--ps-text-muted)" }}>
                          {m.nextRunAt && m.status === "active"
                            ? new Date(m.nextRunAt).toLocaleString()
                            : "—"}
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
              <h2 style={{ margin: 0, fontSize: 17, color: "var(--ps-text-primary, #ffffff)" }}>Cancel content monitor?</h2>
              <p style={{ margin: 0, fontSize: 13, color: "var(--ps-text-muted)" }}>
                Stop scheduled change checks on <strong>{confirmCancel.targetUrl}</strong> and refund unused reserved credits to your wallet.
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

export default ContentChangeMonitors;
