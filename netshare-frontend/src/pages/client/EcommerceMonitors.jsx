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
      const capRes = await axiosInstance.get("/tasks/capabilities", { signal });
      setCapabilities(capRes.data);
      const listRes = await axiosInstance.get("/ecommerce-monitors?limit=100", { signal });
      if (
        listRes.data?.serviceType !== "ECOMMERCE_MONITOR" ||
        !Array.isArray(listRes.data?.monitors)
      ) {
        throw new Error("Unable to read stored e-commerce monitors.");
      }
      setMonitors(listRes.data.monitors);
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
  }, []);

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
  }, [monitors, searchQuery, stockFilter, regionFilter, sortBy]);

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

        {confirmCancel && (
          <div className="ps-help-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirmCancel(null)}>
            <div className="ps-help-dialog" onClick={(e) => e.stopPropagation()}>
              <h2 style={{ margin: 0, fontSize: 17, color: "#ffffff" }}>Cancel product monitor?</h2>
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
