import { useCallback, useEffect, useState } from "react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import RegionAvailabilityPanel from "../../components/client/RegionAvailabilityPanel";
import { useRegionAvailability } from "../../hooks/useRegionAvailability";
import { downloadCsv, downloadJson } from "./monitorExport";
import "./NetworkAvailability.css";

const statusBadgeClass = (status) => {
  if (status === "available") return "completed";
  if (status === "operational_limited") return "pending";
  return "cancelled";
};

export default function NetworkAvailability() {
  const availability = useRegionAvailability();
  const [serviceStatus, setServiceStatus] = useState(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState("");

  const loadServiceStatus = useCallback(async () => {
    try {
      setStatusLoading(true);
      setStatusError("");
      const res = await axiosInstance.get("/tasks/service-status");
      setServiceStatus(res.data);
    } catch (err) {
      setStatusError(err.response?.data?.message || "Failed to load platform service status.");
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

  return (
    <ClientLayout
      pageTitle="Network & Service Availability"
      pageSubtitle="Live regional capacity and service status"
    >
      <main className="ps-network-availability-page">
        <div className="ps-page-header">
          <div>
            <h2 className="ps-page-title">Network &amp; Service Availability</h2>
            <p className="ps-page-subtitle">
              Live node capacity, GeoIP country coverage, and real backend service readiness.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="ps-btn-dark"
              disabled={!availability.regions?.length}
              onClick={() => downloadCsv(
                "netshare-regional-availability.csv",
                ["Region", "Country Code", "Available", "Online Nodes", "Eligible Nodes", "Open Slots", "Avg Latency (ms)", "Reliability (%)"],
                (availability.regions || []).map(r => [r.countryName || r.region, r.countryCode || "", r.available ? "Yes" : "No", r.onlineNodes ?? 0, r.eligibleNodes ?? 0, r.availableSlots ?? 0, r.averageLatencyMs ?? "", r.averageReliability ?? ""])
              )}
            >
              Export CSV
            </button>
            <button
              type="button"
              className="ps-btn-dark"
              onClick={() => downloadJson("netshare-regional-availability.json", { summary: availability.summary, regions: availability.regions, serviceStatus })}
            >
              Export JSON
            </button>
            <button
              type="button"
              className="ps-btn-dark"
              disabled={statusLoading}
              onClick={() => void loadServiceStatus()}
            >
              {statusLoading ? "Refreshing..." : "Refresh Status"}
            </button>
          </div>
        </div>

        <RegionAvailabilityPanel
          availability={availability.regions}
          summary={availability.summary}
          loading={availability.loading}
          refreshing={availability.refreshing}
          error={availability.error}
          lastUpdated={availability.lastUpdated}
          stale={availability.stale}
          marquee
        />

        <section className="ps-card" style={{ padding: 24, marginTop: 20 }} aria-label="Platform service availability">
          <div className="ps-card-header-clean" style={{ marginBottom: 16 }}>
            <div>
              <h3 className="ps-card-title">Platform Service Status</h3>
              <p style={{ margin: "4px 0 0", fontSize: 13, color: "#94a3b8" }}>
                Reflects live backend feature flags, queue/ML fallback mode, and unconfigured dependencies without exposing credentials.
              </p>
            </div>
            {serviceStatus?.geoIpDatabase?.provider && (
              <span className="ps-meta-label">
                GEOIP: {serviceStatus.geoIpDatabase.provider} {serviceStatus.geoIpDatabase.versionId || ""}
              </span>
            )}
          </div>

          {statusError && (
            <div className="ps-alert error" role="alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <span>{statusError}</span>
              <button type="button" className="ps-btn-dark" onClick={() => void loadServiceStatus()}>Retry</button>
            </div>
          )}

          {statusLoading && !serviceStatus ? (
            <div className="ps-loading-state">Inspecting backend service capabilities...</div>
          ) : serviceStatus ? (
            <div style={{ display: "grid", gap: 20 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(260px, 100%), 1fr))", gap: 14 }}>
                {(serviceStatus.services || []).map((svc) => (
                  <article
                    key={svc.id}
                    style={{
                      background: "#111318",
                      border: "1px solid #262932",
                      borderRadius: 12,
                      padding: 16,
                      display: "grid",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <strong style={{ color: "#ffffff", fontSize: 14 }}>{svc.name}</strong>
                      <span className={`ps-badge ${statusBadgeClass(svc.status)}`}>
                        {svc.statusLabel}
                      </span>
                    </div>
                    <p style={{ margin: 0, fontSize: 12.5, color: "#cbd5e1" }}>{svc.summary}</p>
                    {svc.limitation && (
                      <p style={{ margin: 0, fontSize: 11.5, color: "#fbbf24" }}>
                        {svc.limitation}
                      </p>
                    )}
                  </article>
                ))}
              </div>

              <div>
                <h4 style={{ margin: "0 0 12px", fontSize: 14, color: "#e2e8f0" }}>
                  Infrastructure &amp; Integrations
                </h4>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                  {(serviceStatus.infrastructure || []).map((item) => (
                    <article
                      key={item.id}
                      style={{
                        background: "#0d0f13",
                        border: "1px solid #1f242d",
                        borderRadius: 10,
                        padding: 14,
                        display: "grid",
                        gap: 6,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <strong style={{ color: "#e5e7eb", fontSize: 13 }}>{item.name}</strong>
                        <span className={`ps-badge ${statusBadgeClass(item.status)}`}>
                          {item.statusLabel}
                        </span>
                      </div>
                      <p style={{ margin: 0, fontSize: 12, color: "#9ca3af" }}>{item.detail}</p>
                    </article>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
        </section>
      </main>
    </ClientLayout>
  );
}
