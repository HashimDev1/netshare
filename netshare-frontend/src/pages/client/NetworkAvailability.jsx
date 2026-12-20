import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Download, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import RegionAvailabilityPanel from "../../components/client/RegionAvailabilityPanel";
import { useRegionAvailability } from "../../hooks/useRegionAvailability";
import { downloadCsv, downloadJson } from "./monitorExport";
import "./NetworkAvailability.css";

const statusBadgeClass = (status) => {
  if (status === "available") return "completed";
  if (status === "stored_analysis") return "active";
  if (status === "awaiting_node" || status === "configuration_required" || status === "offline" || status === "not_configured") return "pending";
  return "cancelled";
};

const formatExecutionModeLabel = (mode) => {
  const m = String(mode || "").toLowerCase();
  if (m === "auto") return "Automatic";
  if (m === "cloud") return "Cloud";
  if (m === "node") return "Android Node";
  if (m === "external") return "External";
  if (m === "hybrid") return "Hybrid";
  if (m === "stored_analysis") return "Stored Analysis";
  return mode || "—";
};

export default function NetworkAvailability() {
  const availability = useRegionAvailability();
  const [serviceStatus, setServiceStatus] = useState(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [exportOpen, setExportOpen] = useState(false);
  const [expandedServiceId, setExpandedServiceId] = useState("");
  const exportMenuRef = useRef(null);

  const loadServiceStatus = useCallback(async () => {
    try {
      setStatusLoading(true);
      setStatusError("");
      const res = await axiosInstance.get("/tasks/service-status");
      setServiceStatus(res.data);
    } catch (err) {
      setStatusError(err.response?.data?.message || "Failed to load service availability.");
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadServiceStatus();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadServiceStatus]);

  useEffect(() => {
    const onOutsideClick = (e) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target)) {
        setExportOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutsideClick);
    return () => document.removeEventListener("mousedown", onOutsideClick);
  }, []);

  const handleRefresh = () => {
    void availability.refresh?.();
    void loadServiceStatus();
  };

  const summary = availability.summary || {};
  const regions = availability.regions || [];
  const totalOnline = Number(summary.totalOnlineNodes ?? 0);
  const totalAvailable = Number(summary.totalEligibleNodes ?? 0);
  const activeRegions = Number(summary.countriesWithAvailableNodes ?? 0);
  const totalBusy = Number(summary.totalBusyNodes ?? 0);

  const handleExportCsv = () => {
    setExportOpen(false);
    downloadCsv(
      "netshare-network-availability.csv",
      ["Region", "Country Code", "Available", "Available Nodes", "Busy Nodes", "Direct", "VPN", "Last Updated"],
      regions.map((r) => {
        const online = Number(r.onlineNodes ?? r.eligibleNodes ?? 0);
        const avail = Number(r.eligibleNodes ?? 0);
        const busy = Math.max(0, online - avail);
        return [
          r.countryName || r.region,
          r.countryCode || "",
          r.available ? "Yes" : "No",
          avail,
          busy,
          r.directNodes ?? 0,
          r.vpnNodes ?? 0,
          r.lastUpdated ?? "",
        ];
      })
    );
  };

  const handleExportJson = () => {
    setExportOpen(false);
    downloadJson("netshare-network-availability.json", {
      summary: {
        onlineNodes: totalOnline,
        availableNodes: totalAvailable,
        activeRegions,
        busyNodes: totalBusy,
      },
      regions: regions.map((r) => ({
        countryName: r.countryName || r.region,
        countryCode: r.countryCode || null,
        available: Boolean(r.available),
        availableNodes: Number(r.eligibleNodes ?? 0),
        busyNodes: Math.max(0, Number(r.onlineNodes ?? 0) - Number(r.eligibleNodes ?? 0)),
        directNodes: Number(r.directNodes ?? 0),
        vpnNodes: Number(r.vpnNodes ?? 0),
        lastUpdated: r.lastUpdated || null,
      })),
      services: (serviceStatus?.services || []).map((s) => ({
        name: s.name,
        status: s.statusLabel,
      })),
    });
  };

  return (
    <ClientLayout pageTitle="Network Availability" pageSubtitle="">
      <main className="ps-network-availability-page">
        {/* 1. Page Header */}
        <header className="ps-page-header" style={{ marginBottom: 0 }}>
          <div>
            <h1 className="ps-page-title">Network Availability</h1>
          </div>
          <div className="ns-avail-header-actions">
            <div className="ns-export-menu-wrap" ref={exportMenuRef}>
              <button
                type="button"
                className="ps-btn-dark"
                onClick={() => setExportOpen((v) => !v)}
                aria-expanded={exportOpen}
              >
                <Download size={14} />
                <span>Export</span>
                <ChevronDown size={13} />
              </button>
              {exportOpen && (
                <div className="ns-export-menu" role="menu">
                  <button
                    type="button"
                    className="ns-export-item"
                    disabled={!regions.length}
                    onClick={handleExportCsv}
                  >
                    Export CSV
                  </button>
                  <button
                    type="button"
                    className="ns-export-item"
                    onClick={handleExportJson}
                  >
                    Export JSON
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className="ps-btn-dark"
              disabled={statusLoading || availability.refreshing}
              onClick={handleRefresh}
            >
              <RefreshCw size={14} className={statusLoading || availability.refreshing ? "availability-spinner" : ""} />
              <span>{statusLoading || availability.refreshing ? "Refreshing..." : "Refresh"}</span>
            </button>
          </div>
        </header>

        {/* 2. Compact Network Statistics Row */}
        <section className="ns-avail-stats-row" aria-label="Network statistics">
          <div className="ns-avail-stat">
            <span className="ns-avail-stat-label">Online nodes</span>
            <strong className="ns-avail-stat-val">{availability.loading ? "--" : totalOnline}</strong>
          </div>
          <div className="ns-avail-stat">
            <span className="ns-avail-stat-label">Available nodes</span>
            <strong className="ns-avail-stat-val" style={{ color: "var(--ps-emerald, #10b981)" }}>
              {availability.loading ? "--" : totalAvailable}
            </strong>
          </div>
          <div className="ns-avail-stat">
            <span className="ns-avail-stat-label">Active regions</span>
            <strong className="ns-avail-stat-val">{availability.loading ? "--" : activeRegions}</strong>
          </div>
          <div className="ns-avail-stat">
            <span className="ns-avail-stat-label">Busy nodes</span>
            <strong className="ns-avail-stat-val" style={{ color: "var(--ps-amber, #f59e0b)" }}>
              {availability.loading ? "--" : totalBusy}
            </strong>
          </div>
        </section>

        {/* 3. Available Regions */}
        <RegionAvailabilityPanel
          availability={availability.regions}
          summary={availability.summary}
          loading={availability.loading}
          refreshing={availability.refreshing}
          error={availability.error}
          lastUpdated={availability.lastUpdated}
          stale={availability.stale}
          simplified
        />

        {/* 4. Compact Service Availability Table */}
        <section className="ps-card ns-avail-section" aria-label="Service availability">
          <div className="ns-avail-section-head">
            <h2 className="ns-avail-section-title">Service Availability</h2>
          </div>

          {statusError && (
            <div className="ps-alert error" role="alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <span>{statusError}</span>
              <button type="button" className="ps-btn-dark" onClick={() => void loadServiceStatus()}>Retry</button>
            </div>
          )}

          {statusLoading && !serviceStatus ? (
            <div className="ps-loading-state">Checking service availability...</div>
          ) : serviceStatus ? (
            <div className="ns-service-table-wrap">
              <table className="ns-service-table">
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>Cloud</th>
                    <th>Node</th>
                    <th>External</th>
                    <th>Status</th>
                    <th className="ns-col-action">Open</th>
                  </tr>
                </thead>
                <tbody>
                  {(serviceStatus.services || []).map((svc) => {
                    const isOpen = expandedServiceId === svc.id;
                    const rowDetail = svc.detail || svc.limitation || svc.summary;
                    const cloudInfo = svc.cloud || {};
                    const nodeInfo = svc.node || {};
                    const externalInfo = svc.external || {};
                    const supportedModesText = Array.isArray(svc.supportedModes) && svc.supportedModes.length > 0
                      ? svc.supportedModes.map(formatExecutionModeLabel).join(", ")
                      : "Node";
                    const regionsText = Array.isArray(svc.availableRegions) && svc.availableRegions.length > 0
                      ? svc.availableRegions.join(", ")
                      : "None active";
                    const hasDetails = Boolean(rowDetail || svc.supportedModes?.length || svc.unavailableReasons?.length);
                    return (
                      <tr key={svc.id}>
                        <td>
                          <div className="ns-service-name-cell">
                            <span className="ns-service-name">{svc.name}</span>
                            {isOpen && (
                              <div className="ns-service-details-box">
                                {rowDetail && <p className="ns-service-detail-text">{rowDetail}</p>}
                                <div className="ns-service-detail-meta">
                                  <span><strong>Recommended:</strong> {formatExecutionModeLabel(svc.recommendedMode)}</span>
                                  <span><strong>Supported modes:</strong> {supportedModesText}</span>
                                  <span><strong>Available regions:</strong> {regionsText}</span>
                                </div>
                                {Array.isArray(svc.unavailableReasons) && svc.unavailableReasons.length > 0 && (
                                  <div className="ns-service-limitations">
                                    <strong>Limitations:</strong> {svc.unavailableReasons.join(" · ")}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </td>
                        <td>
                          <span className={`ps-badge ${statusBadgeClass(cloudInfo.status)}`}>
                            {cloudInfo.statusLabel || "Unknown"}
                          </span>
                        </td>
                        <td>
                          <span className={`ps-badge ${statusBadgeClass(nodeInfo.status)}`}>
                            {nodeInfo.statusLabel || "Offline"}
                          </span>
                        </td>
                        <td>
                          <span className={`ps-badge ${statusBadgeClass(externalInfo.status)}`}>
                            {externalInfo.statusLabel || "Disabled"}
                          </span>
                        </td>
                        <td>
                          <span className={`ps-badge ${statusBadgeClass(svc.status)}`}>
                            {svc.statusLabel}
                          </span>
                        </td>
                        <td className="ns-col-action">
                          <div className="ns-service-row-actions">
                            {hasDetails && (
                              <button
                                type="button"
                                className="ns-region-expand-btn"
                                aria-expanded={isOpen}
                                onClick={() => setExpandedServiceId(isOpen ? "" : svc.id)}
                              >
                                <span>{isOpen ? "Hide" : "Details"}</span>
                                {isOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                              </button>
                            )}
                            {svc.actionRoute && (
                              <Link to={svc.actionRoute} className="ns-service-open-link">
                                Open
                              </Link>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      </main>
    </ClientLayout>
  );
}
