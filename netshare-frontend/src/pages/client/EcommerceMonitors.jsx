import { useCallback, useEffect, useMemo, useState } from "react";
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
  MATCH_STATUS_META,
  displayTimestamp,
  formatMinorUnits,
  formatPriceDelta,
  isEcommerceCreationEnabled,
  summarizeMonitors,
} from "./ecommerceMonitorView";

const HELP_SECTIONS = [
  {
    heading: "E-commerce Monitoring",
    body: "Track public product prices, currency, stock availability, and competitor price shifts over time.",
  },
  {
    heading: "How observations work",
    bullets: [
      "Only validated prices and availability observed from public product pages or feeds are shown.",
      "Click any tracked product to inspect historical price charts, cross-store benchmarks, and AI insights.",
      "Unused reserved credits refund cleanly if a monitor is paused or cancelled.",
    ],
  },
];

export default function EcommerceMonitors() {
  const navigate = useNavigate();
  const { socket } = useSocket();
  const [monitors, setMonitors] = useState([]);
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("all");
  const [projectDetail, setProjectDetail] = useState(null);
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [projectBusy, setProjectBusy] = useState(false);
  const [capabilities, setCapabilities] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(null);
  const [revision, setRevision] = useState(0);

  const [searchQuery, setSearchQuery] = useState("");
  const [stockFilter, setStockFilter] = useState("all");
  const [regionFilter, setRegionFilter] = useState("all");
  const [sortBy, setSortBy] = useState("newest");

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError("");
    try {
      const [capRes, listRes, projRes] = await Promise.all([
        axiosInstance.get("/tasks/capabilities", { signal }),
        axiosInstance.get("/ecommerce-monitors?limit=100", { signal }),
        axiosInstance.get("/ecommerce-monitors/projects?limit=50", { signal }).catch(() => ({ data: { projects: [] } })),
      ]);
      setCapabilities(capRes.data);
      if (
        listRes.data?.serviceType !== "ECOMMERCE_MONITOR" ||
        !Array.isArray(listRes.data?.monitors)
      ) {
        throw new Error("Unable to read stored e-commerce monitors.");
      }
      setMonitors(listRes.data.monitors);
      setProjects(Array.isArray(projRes.data?.projects) ? projRes.data.projects : []);
      if (selectedProjectId !== "all") {
        const pd = await axiosInstance.get(`/ecommerce-monitors/projects/${encodeURIComponent(selectedProjectId)}`, { signal }).catch(() => null);
        setProjectDetail(pd?.data || null);
      } else {
        setProjectDetail(null);
      }
    } catch (err) {
      if (err.code !== "ERR_CANCELED") {
        setError(
          err.response?.data?.message ||
            err.message ||
            "Could not load product monitors."
        );
      }
    } finally {
      setLoading(false);
    }
  }, [selectedProjectId]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return load(controller.signal);
    });
    return () => controller.abort();
  }, [load, revision]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = () => setRevision((v) => v + 1);
    socket.on("monitor:updated", onMonitorUpdated);
    return () => socket.off("monitor:updated", onMonitorUpdated);
  }, [socket]);

  const summary = useMemo(() => summarizeMonitors(monitors), [monitors]);
  const canCreate = isEcommerceCreationEnabled(capabilities);

  const regionOptions = useMemo(() => {
    const regions = [...new Set(monitors.map((m) => m.targetRegion).filter(Boolean))].sort();
    return [
      { value: "all", label: "All regions" },
      ...regions.map((r) => ({ value: r, label: r })),
    ];
  }, [monitors]);

  const filteredMonitors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const rows = monitors.filter((m) => {
      if (selectedProjectId !== "all" && String(m.projectId || "") !== String(selectedProjectId)) return false;
      if (stockFilter === "in" && m.stockAvailable !== true) return false;
      if (stockFilter === "out" && m.stockAvailable !== false) return false;
      if (stockFilter === "active" && m.status !== "active") return false;
      if (regionFilter !== "all" && m.targetRegion !== regionFilter) return false;
      if (q) {
        const hay = `${m.productName || ""} ${m.extractedTitle || ""} ${m.websiteDomain || ""} ${m.productUrl || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === "name") {
      return [...rows].sort((a, b) =>
        String(a.extractedTitle || a.productName || "").localeCompare(
          String(b.extractedTitle || b.productName || "")
        )
      );
    }
    if (sortBy === "changes") {
      return [...rows].sort(
        (a, b) =>
          Math.abs(Number(b.priceChangePercent || 0)) -
          Math.abs(Number(a.priceChangePercent || 0))
      );
    }
    return rows;
  }, [monitors, selectedProjectId, searchQuery, stockFilter, regionFilter, sortBy]);

  const handleCreateProject = async (e) => {
    e.preventDefault();
    if (!newProjectName.trim()) return;
    setProjectBusy(true);
    setActionError("");
    try {
      const res = await axiosInstance.post("/ecommerce-monitors/projects", {
        name: newProjectName.trim(),
      });
      setShowNewProject(false);
      setNewProjectName("");
      if (res.data?.project?._id) setSelectedProjectId(res.data.project._id);
      setRevision((v) => v + 1);
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not create project.");
    } finally {
      setProjectBusy(false);
    }
  };

  const handleCheckProjectNow = async () => {
    if (selectedProjectId === "all") return;
    setProjectBusy(true);
    setActionError("");
    try {
      await axiosInstance.post(`/ecommerce-monitors/projects/${encodeURIComponent(selectedProjectId)}/check-now`);
      setRevision((v) => v + 1);
    } catch (err) {
      setActionError(err.response?.data?.message || "Project check-now failed.");
    } finally {
      setProjectBusy(false);
    }
  };

  const handleExportProject = async (fmt) => {
    if (selectedProjectId === "all") return;
    try {
      const res = await axiosInstance.get(`/ecommerce-monitors/projects/${encodeURIComponent(selectedProjectId)}/export?format=${fmt}`, { responseType: "blob" });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ecommerce-project-${selectedProjectId}.${fmt}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err.response?.data?.message || `Could not export ${fmt.toUpperCase()} report.`);
    }
  };

  const handleTogglePause = async (monitor) => {
    const action = monitor.status === "paused" ? "resume" : "pause";
    try {
      setBusyId(monitor._id);
      setActionError("");
      await axiosInstance.put(`/ecommerce-monitors/${encodeURIComponent(monitor._id)}/${action}`);
      setRevision((v) => v + 1);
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
      await axiosInstance.delete(`/ecommerce-monitors/${encodeURIComponent(confirmCancel._id)}`);
      setConfirmCancel(null);
      setRevision((v) => v + 1);
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not cancel monitor.");
    } finally {
      setBusyId("");
    }
  };

  const hasFilters = Boolean(searchQuery.trim() || stockFilter !== "all" || regionFilter !== "all");

  return (
    <ClientLayout pageTitle="E-commerce Monitoring" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="E-commerce Monitoring"
          subtitle="Track public product prices, currency values, and stock availability across sellers."
          createTo="/client/ecommerce-monitors/new"
          createLabel="New Monitor"
          canCreate={canCreate}
          onRefresh={() => setRevision((v) => v + 1)}
          refreshing={loading}
          helpTitle="E-commerce Monitoring Guide"
          helpSections={HELP_SECTIONS}
        />

        {capabilities && !canCreate && (
          <div className="ps-alert error" role="status">
            <span>New e-commerce monitor creation is currently unavailable. Stored monitors remain readable below.</span>
          </div>
        )}

        {(error || actionError) && (
          <div className="ps-alert error" role="alert">
            <span>{error || actionError}</span>
            <button type="button" className="ps-btn-dark" style={{ height: 32 }} onClick={() => setRevision((v) => v + 1)}>
              Retry
            </button>
          </div>
        )}

        <CompactMetricsRow
          loading={loading && !monitors.length}
          error={Boolean(error && !monitors.length)}
          metrics={[
            { key: "total", label: "Products monitored", value: summary.total },
            { key: "active", label: "Active monitors", value: summary.active },
            { key: "inStock", label: "In stock", value: summary.inStock, tone: "good" },
            {
              key: "changes",
              label: "Price changes",
              value: summary.changes,
              tone: summary.changes > 0 ? "warn" : "",
            },
          ]}
        />

        <section className="ps-monitor-panel" aria-label="Monitoring Projects" style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                className={`ps-filter-pill-btn ${selectedProjectId === "all" ? "active" : ""}`}
                onClick={() => setSelectedProjectId("all")}
              >
                All Monitors ({monitors.length})
              </button>
              {projects.map((p) => (
                <button
                  key={p._id}
                  type="button"
                  className={`ps-filter-pill-btn ${selectedProjectId === p._id ? "active" : ""}`}
                  onClick={() => setSelectedProjectId(p._id)}
                >
                  {p.name} ({p.summary?.monitoredListings || 0})
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {selectedProjectId !== "all" && (
                <>
                  <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} disabled={projectBusy} onClick={handleCheckProjectNow}>
                    <RefreshCw size={13} /> Run Checks
                  </button>
                  {["pdf", "html", "csv"].map((fmt) => (
                    <button key={fmt} type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => handleExportProject(fmt)}>
                      <Download size={13} /> {fmt.toUpperCase()}
                    </button>
                  ))}
                  {canCreate && (
                    <button
                      type="button"
                      className="ps-btn-white"
                      style={{ height: 32, fontSize: 12 }}
                      onClick={() => navigate(`/client/ecommerce-monitors/new?projectId=${encodeURIComponent(selectedProjectId)}`)}
                    >
                      + Add Listing
                    </button>
                  )}
                </>
              )}
              <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => setShowNewProject(true)}>
                + New Project
              </button>
            </div>
          </div>

          {selectedProjectId !== "all" && projectDetail?.comparisons?.length > 0 && (
            <div style={{ marginTop: 14, borderTop: "1px solid var(--ps-border-subtle)", paddingTop: 12, display: "grid", gap: 12 }}>
              {projectDetail.comparisons.map((grp) => (
                <div key={grp.bucketKey} style={{ padding: 12, borderRadius: 10, border: "1px solid var(--ps-card-border)", background: "var(--ps-canvas)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 6 }}>
                    <strong>{grp.productGroupName} ({grp.currency} · {grp.condition} · {grp.variant})</strong>
                    <span style={{ fontSize: 12, color: "var(--ps-text-secondary)" }}>
                      {grp.comparisonBasisLabel}
                    </span>
                  </div>
                  {grp.bestAvailableOffer ? (
                    <div style={{ fontSize: 12.5, color: "#34d399", marginBottom: 8 }}>
                      Lowest observed among monitored comparable sellers: <strong>{grp.bestAvailableOffer.seller}</strong> —{" "}
                      <strong>{formatMinorUnits(grp.bestAvailableOffer.priceMinorUnits, grp.currency, grp.currencyFractionDigits)}</strong>
                      {grp.spreadPercent != null ? ` (spread ${grp.spreadPercent}%)` : ""}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: "var(--ps-text-muted)", marginBottom: 8 }}>Awaiting fresh comparable observations.</div>
                  )}
                  <div className="ps-table-wrapper">
                    <table className="ps-monitor-table">
                      <thead>
                        <tr><th>Seller</th><th>Match</th><th>Listed Price</th><th>Shipping / Delivered</th><th>Stock</th><th>Freshness</th></tr>
                      </thead>
                      <tbody>
                        {grp.listings.map((l) => {
                          const meta = MATCH_STATUS_META[l.matchStatus] || MATCH_STATUS_META.unconfirmed;
                          return (
                            <tr key={l.monitorId} onClick={() => navigate(`/client/ecommerce-monitors/${l.monitorId}`)}>
                              <td>{l.seller} <small style={{ color: "var(--ps-text-muted)" }}>({l.websiteDomain})</small></td>
                              <td><span className={`ps-badge ${meta.tone === "good" ? "completed" : meta.tone === "bad" ? "failed" : ""}`}>{meta.label}</span></td>
                              <td>{l.listedPriceMinorUnits != null ? formatMinorUnits(l.listedPriceMinorUnits, grp.currency, grp.currencyFractionDigits) : "Pending"}</td>
                              <td>{l.deliveredPriceMinorUnits != null ? formatMinorUnits(l.deliveredPriceMinorUnits, grp.currency, grp.currencyFractionDigits) : (l.deliveryInfo || "Listed only")}</td>
                              <td>{l.stockAvailable === true ? "In stock" : l.stockAvailable === false ? "Out of stock" : "Unknown"}</td>
                              <td>{l.isStale ? "Stale" : "Fresh"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="ps-monitor-panel" aria-label="Product monitoring list">
          <MonitorToolbar
            search={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search product name or seller..."
            filters={[
              {
                label: "Filter by stock or status",
                value: stockFilter,
                onChange: setStockFilter,
                options: [
                  { value: "all", label: "All products" },
                  { value: "in", label: "In stock" },
                  { value: "out", label: "Out of stock" },
                  { value: "active", label: "Active monitors" },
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
              { value: "changes", label: "Sort: Price movement" },
              { value: "name", label: "Sort: Product A–Z" },
            ]}
          />

          {loading && !monitors.length ? (
            <div className="ps-loading-state">Loading product monitors...</div>
          ) : !error && !filteredMonitors.length ? (
            <MonitorEmptyState
              hasFilters={hasFilters}
              onClearFilters={() => {
                setSearchQuery("");
                setStockFilter("all");
                setRegionFilter("all");
              }}
              emptyTitle="No monitors yet."
              emptyDescription="Track a public HTTPS product page to record live prices and stock changes."
              createTo="/client/ecommerce-monitors/new"
              createLabel="New Monitor"
              canCreate={canCreate}
            />
          ) : (
            <div className="ps-table-wrapper">
              <table className="ps-monitor-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Seller / website</th>
                    <th>Latest price</th>
                    <th>Price change</th>
                    <th>Stock</th>
                    <th>Status</th>
                    <th style={{ textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMonitors.map((monitor) => {
                    const delta = formatPriceDelta(
                      monitor.currentPriceMinorUnits,
                      monitor.previousPriceMinorUnits,
                      monitor.currency,
                      monitor.currencyFractionDigits
                    );
                    const isPaused = monitor.status === "paused";
                    const title = monitor.extractedTitle || monitor.productName || "Monitored Product";
                    const seller = monitor.websiteDomain || monitor.productUrl || "—";

                    const rowActions = [
                      {
                        label: "View details",
                        icon: <Eye size={14} />,
                        onClick: () => navigate(`/client/ecommerce-monitors/${monitor._id}`),
                      },
                      {
                        label: "Check again",
                        icon: <RefreshCw size={14} />,
                        onClick: () =>
                          navigate(
                            `/client/submit-task?serviceType=PUBLIC_DATA_FETCH&targetUrl=${encodeURIComponent(
                              monitor.productUrl || ""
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
                            `/client/agent?serviceType=ECOMMERCE_MONITOR&targetId=${encodeURIComponent(
                              monitor._id
                            )}`
                          ),
                      },
                      {
                        label: "Export JSON",
                        icon: <Download size={14} />,
                        onClick: () => downloadJson(`ecommerce-monitor-${monitor._id}.json`, monitor),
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
                        onClick={() => navigate(`/client/ecommerce-monitors/${monitor._id}`)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") navigate(`/client/ecommerce-monitors/${monitor._id}`);
                        }}
                      >
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            {monitor.productImageUrl && (
                              <img
                                src={monitor.productImageUrl}
                                alt=""
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  e.currentTarget.style.display = "none";
                                }}
                                style={{
                                  width: 34,
                                  height: 34,
                                  borderRadius: 6,
                                  objectFit: "cover",
                                  border: "1px solid var(--ps-card-border)",
                                  flexShrink: 0,
                                }}
                              />
                            )}
                            <div style={{ minWidth: 0 }}>
                              <span className="ps-cell-primary" title={title}>
                                {title}
                              </span>
                              <span className="ps-cell-secondary">
                                {monitor.targetRegion || "Global"} · {displayTimestamp(monitor.lastObservedAt)}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className="ps-cell-primary" style={{ fontWeight: 400, maxWidth: 200 }} title={monitor.productUrl}>
                            {seller}
                          </span>
                        </td>
                        <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>
                          {monitor.currentPrice == null
                            ? "Not recorded"
                            : formatMinorUnits(
                                monitor.currentPriceMinorUnits,
                                monitor.currency,
                                monitor.currencyFractionDigits
                              )}
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <span
                            style={{
                              color:
                                monitor.priceDirection === "decrease"
                                  ? "#34d399"
                                  : monitor.priceDirection === "increase"
                                    ? "#fb7185"
                                    : "var(--ps-text-muted)",
                              fontWeight:
                                monitor.priceDirection === "decrease" || monitor.priceDirection === "increase"
                                  ? 600
                                  : 400,
                            }}
                          >
                            {delta && monitor.priceDirection !== "initial"
                              ? delta
                              : monitor.priceDirection === "initial"
                                ? "Baseline"
                                : "—"}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`ps-badge ${
                              monitor.stockAvailable === true
                                ? "completed"
                                : monitor.stockAvailable === false
                                  ? "failed"
                                  : ""
                            }`}
                          >
                            {monitor.stockAvailable === true
                              ? "In stock"
                              : monitor.stockAvailable === false
                                ? "Out of stock"
                                : "Unknown"}
                          </span>
                        </td>
                        <td>
                          <span className={`ps-badge ${monitor.status}`}>
                            {monitor.status?.replaceAll("_", " ") || "Unknown"}
                          </span>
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

        {showNewProject && (
          <div className="ps-help-backdrop" role="dialog" aria-modal="true" onClick={() => setShowNewProject(false)}>
            <form className="ps-help-dialog" onSubmit={handleCreateProject} onClick={(e) => e.stopPropagation()}>
              <h2 style={{ margin: 0, fontSize: 17, color: "var(--ps-text-primary, #ffffff)" }}>Create Monitoring Project</h2>
              <p style={{ margin: "6px 0 12px", fontSize: 13, color: "var(--ps-text-muted)" }}>
                Group multiple products and seller listings under one project for side-by-side price comparison.
              </p>
              <input
                type="text"
                className="ps-input"
                placeholder="e.g., Electronics Price Watch"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                required
                style={{ width: "100%", marginBottom: 14 }}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button type="button" className="ps-btn-dark" onClick={() => setShowNewProject(false)}>Cancel</button>
                <button type="submit" className="ps-btn-white" disabled={projectBusy}>
                  {projectBusy ? "Creating..." : "Create Project"}
                </button>
              </div>
            </form>
          </div>
        )}

        {confirmCancel && (
          <div className="ps-help-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirmCancel(null)}>
            <div className="ps-help-dialog" onClick={(e) => e.stopPropagation()}>
              <h2 style={{ margin: 0, fontSize: 17, color: "var(--ps-text-primary, #ffffff)" }}>Cancel product monitor?</h2>
              <p style={{ margin: 0, fontSize: 13, color: "var(--ps-text-muted)" }}>
                Stop tracking <strong>{confirmCancel.productName || confirmCancel.productUrl}</strong> and refund unused reserved credits.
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
