import { useMemo, useState } from "react";
import { Activity, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import "./RegionAvailabilityPanel.css";

const formatMetric = (value, suffix = "") =>
  Number.isFinite(value) ? `${value}${suffix}` : "Not measured";

function RegionAvailabilityPanel({
  availability,
  summary,
  loading,
  refreshing,
  error,
  lastUpdated,
  stale,
  selectedRegion,
  compact = false,
  marquee = false,
  simplified = false,
}) {
  const [expandedRegionKey, setExpandedRegionKey] = useState("");
  const displayedRegions = useMemo(() => {
    if (!selectedRegion) return availability;
    return availability.filter(
      (region) => (region.countryName || region.region).toLowerCase() === selectedRegion.toLowerCase() ||
                  (region.countryCode && region.countryCode.toLowerCase() === selectedRegion.toLowerCase())
    );
  }, [availability, selectedRegion]);

  const updatedLabel = lastUpdated
    ? `Updated ${new Date(lastUpdated).toLocaleTimeString()}`
    : "Waiting for first update";
  const shouldMarquee = marquee && displayedRegions.length > 1;

  const renderRegionCard = (region, duplicate = false) => {
    const directCount = Number(region.directNodes ?? region.connectionTypes?.direct ?? 0);
    const vpnCount = Number(region.vpnNodes ?? region.connectionTypes?.vpn ?? 0);
    const services = Array.isArray(region.supportedServices) ? region.supportedServices : [];
    const regionUpdated = region.lastUpdated
      ? new Date(region.lastUpdated).toLocaleTimeString()
      : null;

    return (
      <article className="region-availability-card" key={`${region.countryCode || region.region}-${duplicate ? "copy" : "main"}`}>
        <div className="region-availability-card-heading">
          <h3>
            {region.flag ? <span style={{ marginRight: 6 }}>{region.flag}</span> : null}
            {region.countryName || region.region}
            {region.countryCode && region.countryCode !== 'UNKNOWN' && (
              <span style={{ fontSize: '0.8em', color: '#777d84', marginLeft: 6, fontWeight: 500 }}>
                {region.countryCode}
              </span>
            )}
          </h3>
          <span className={`region-state ${region.available ? "online" : region.onlineNodes > 0 ? "busy" : "offline"}`}>
            {region.available ? "Available" : region.onlineNodes > 0 ? "Busy" : "Unavailable"}
          </span>
        </div>
        <div className="region-metrics">
          <div><strong>{region.onlineNodes ?? region.eligibleNodes ?? 0}</strong><span>Online nodes</span></div>
          <div><strong>{region.eligibleNodes ?? 0}</strong><span>Available nodes</span></div>
          <div><strong>{directCount} direct / {vpnCount} VPN</strong><span>Connection mix</span></div>
          <div><strong>{region.availableSlots ?? 0}</strong><span>Open slots</span></div>
          <div><strong>{formatMetric(region.averageLatencyMs, " ms")}</strong><span>Average latency</span></div>
          <div><strong>{formatMetric(region.averageReliability, "%")}</strong><span>Reliability</span></div>
        </div>
        {(regionUpdated || services.length > 0) && (
          <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--ps-border-subtle, #23272e)', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--ps-text-muted, #94a3b8)' }}>
            <span>
              Services: {services.length > 0 ? `${services.length} active` : 'None'}
            </span>
            {regionUpdated && <span>Node check: {regionUpdated}</span>}
          </div>
        )}
      </article>
    );
  };

  const totalOnlineNodes = Number(summary?.totalOnlineNodes ?? 0);
  const totalEligibleNodes = Number(summary?.totalEligibleNodes ?? 0);
  const totalBusyNodes = Number(summary?.totalBusyNodes ?? 0);
  const countriesWithAvailableNodes = Number(summary?.countriesWithAvailableNodes ?? 0);

  let emptyAvailabilityMessage = "";
  if (!loading && !error && availability.length === 0) {
    if (totalOnlineNodes > 0 && totalEligibleNodes === 0) {
      emptyAvailabilityMessage =
        `${totalOnlineNodes} ${totalOnlineNodes === 1 ? "node is" : "nodes are"} online, ` +
        "but none are eligible yet because public-IP egress verification has not passed " +
        "(nodes connected via localhost or ADB reverse remain unverified).";
    } else if (totalOnlineNodes > 0) {
      emptyAvailabilityMessage =
        `${totalOnlineNodes} ${totalOnlineNodes === 1 ? "node is" : "nodes are"} online, ` +
        "but no available country capacity is currently open.";
    } else {
      emptyAvailabilityMessage = "No nodes are currently online.";
    }
  }

  if (simplified) {
    return (
      <section className="ps-card ns-avail-section" aria-labelledby="availability-title">
        <div className="ns-avail-section-head">
          <h2 id="availability-title" className="ns-avail-section-title">
            Available Regions
          </h2>
          <div className="region-availability-updated" aria-live="polite">
            {refreshing && <RefreshCw size={14} className="availability-spinner" />}
            <span>{updatedLabel}</span>
          </div>
        </div>

        {error && (
          <div className="availability-message warning" role="status">
            {availability.length ? `${error} Showing last available snapshot.` : error}
          </div>
        )}
        {stale && availability.length > 0 && (
          <div className="availability-message warning" role="status">
            Snapshot updating...
          </div>
        )}
        {loading && availability.length === 0 ? (
          <div className="availability-message" role="status">Loading regional availability...</div>
        ) : displayedRegions.length === 0 && !error ? (
          <div className="ns-avail-empty" role="status">No regions currently available.</div>
        ) : displayedRegions.length > 0 ? (
          <div className="ns-regions-grid">
            {displayedRegions.map((region) => {
              const regionKey = region.countryCode || region.region;
              const online = Number(region.onlineNodes ?? region.eligibleNodes ?? 0);
              const availableCount = Number(region.eligibleNodes ?? 0);
              const busyCount = Math.max(0, online - availableCount);
              const directCount = Number(region.directNodes ?? region.connectionTypes?.direct ?? 0);
              const vpnCount = Number(region.vpnNodes ?? region.connectionTypes?.vpn ?? 0);
              const isExpanded = expandedRegionKey === regionKey;
              const connectionLabel =
                directCount > 0 && vpnCount > 0
                  ? `${directCount} Direct · ${vpnCount} VPN`
                  : vpnCount > 0
                    ? `${vpnCount} VPN`
                    : directCount > 0
                      ? `${directCount} Direct`
                      : null;

              return (
                <article className="ns-region-card" key={regionKey}>
                  <div className="ns-region-card-top">
                    <div className="ns-region-name">
                      {region.flag ? <span aria-hidden="true">{region.flag}</span> : null}
                      <span>{region.countryName || region.region}</span>
                    </div>
                    <span className={`region-state ${region.available ? "online" : online > 0 ? "busy" : "offline"}`}>
                      {region.available ? "Available" : online > 0 ? "Busy" : "Unavailable"}
                    </span>
                  </div>

                  <div className="ns-region-metrics-row">
                    <span><strong>{availableCount}</strong> available</span>
                    <span><strong>{busyCount}</strong> busy</span>
                    {connectionLabel && <span>{connectionLabel}</span>}
                  </div>

                  <div className="ns-region-card-foot">
                    <button
                      type="button"
                      className="ns-region-expand-btn"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedRegionKey(isExpanded ? "" : regionKey)}
                    >
                      <span>{isExpanded ? "Hide details" : "Details"}</span>
                      {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="ns-region-details">
                      <div><span>Open slots</span><strong>{region.availableSlots ?? 0}</strong></div>
                      <div><span>Avg latency</span><strong>{formatMetric(region.averageLatencyMs, " ms")}</strong></div>
                      <div><span>Reliability</span><strong>{formatMetric(region.averageReliability, "%")}</strong></div>
                      {region.lastUpdated && (
                        <div><span>Updated</span><strong>{new Date(region.lastUpdated).toLocaleTimeString()}</strong></div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <section className={`region-availability ${compact ? "compact" : ""}`} aria-labelledby="availability-title">
      <div className="region-availability-header">
        <div>
          <div className="region-availability-title-row">
            {compact ? <Activity size={18} /> : <Activity size={22} />}
            <h2 id="availability-title">{compact ? "Country capacity" : "Live Global Network Availability"}</h2>
          </div>
          {!compact && <p>Observed country network capacity and eligible node availability.</p>}
        </div>
        <div className="region-availability-updated" aria-live="polite">
          {refreshing && <RefreshCw size={14} className="availability-spinner" />}
          <span>{updatedLabel}</span>
        </div>
      </div>

      {summary && !compact && !loading && (
        <div style={{ display: 'flex', gap: 16, marginBottom: 16, padding: '10px 14px', background: 'var(--ps-card-bg-elevated, #121418)', borderRadius: 8, border: '1px solid var(--ps-card-border, #23272e)', fontSize: 13, flexWrap: 'wrap', color: 'var(--ps-text-primary, #f8fafc)' }}>
          <div><span style={{ color: 'var(--ps-text-muted, #888)' }}>Online nodes: </span><strong>{totalOnlineNodes}</strong></div>
          <div><span style={{ color: 'var(--ps-text-muted, #888)' }}>Eligible nodes: </span><strong style={{ color: 'var(--ps-emerald, #10b981)' }}>{totalEligibleNodes}</strong></div>
          <div><span style={{ color: 'var(--ps-text-muted, #888)' }}>Busy nodes: </span><strong style={{ color: 'var(--ps-amber, #f59e0b)' }}>{totalBusyNodes}</strong></div>
          <div><span style={{ color: 'var(--ps-text-muted, #888)' }}>Available countries: </span><strong>{countriesWithAvailableNodes}</strong></div>
          {summary?.devLocalhostTestingActive && (
            <div style={{ marginLeft: 'auto', color: 'var(--ps-cyan, #38bdf8)', fontWeight: 600 }}>
              Dev Mode: Localhost / ADB-reverse devices eligible
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="availability-message warning" role="status">
          {availability.length ? `${error} Showing the last successful snapshot. Reconnecting automatically.` : `${error} Reconnecting automatically.`}
        </div>
      )}
      {stale && availability.length > 0 && (
        <div className="availability-message warning" role="status">
          This availability snapshot is stale. Waiting for a fresh response.
        </div>
      )}
      {loading && availability.length === 0 && (
        <div className="availability-message" role="status">Loading regional availability…</div>
      )}
      {emptyAvailabilityMessage && (
        <div className="availability-message" role="status">{emptyAvailabilityMessage}</div>
      )}

      {displayedRegions.length > 0 && !compact && (
        <div style={{ background: 'var(--ps-card-bg-elevated, #121418)', border: '1px solid var(--ps-card-border, #23272e)', borderRadius: 10, padding: 14, marginBottom: 16 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ps-text-secondary, #cbd5e1)', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Regional Node Capacity Comparison ({displayedRegions.length} region{displayedRegions.length === 1 ? '' : 's'})
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            {(() => {
              const maxCap = Math.max(1, ...displayedRegions.map(r => Number(r.onlineNodes ?? r.eligibleNodes ?? 0)));
              return displayedRegions.slice(0, 12).map((r) => {
                const online = Number(r.onlineNodes ?? r.eligibleNodes ?? 0);
                const eligible = Number(r.eligibleNodes ?? 0);
                const pctOnline = Math.max(4, Math.round((online / maxCap) * 100));
                const pctEligible = Math.round((eligible / maxCap) * 100);
                return (
                  <div key={r.countryCode || r.region} style={{ display: 'grid', gap: 3, fontSize: 12.5 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--ps-text-primary, #e2e8f0)' }}>
                      <span>{r.countryName || r.region} {r.countryCode && r.countryCode !== 'UNKNOWN' ? `(${r.countryCode})` : ''}</span>
                      <span>{eligible} available / {online} online{Number.isFinite(r.averageLatencyMs) ? ` · ${r.averageLatencyMs}ms` : ''}</span>
                    </div>
                    <div style={{ height: 8, background: 'var(--ps-border-subtle, #1e293b)', borderRadius: 99, overflow: 'hidden', position: 'relative' }}>
                      <div style={{ width: `${pctOnline}%`, height: '100%', background: '#64748b', position: 'absolute', inset: 0 }} />
                      <div style={{ width: `${pctEligible}%`, height: '100%', background: 'var(--ps-emerald, #10b981)', position: 'absolute', inset: 0 }} />
                    </div>
                  </div>
                );
              });
            })()}
          </div>
        </div>
      )}

      {displayedRegions.length > 0 && (
        <div
          className={`region-availability-grid${shouldMarquee ? " is-marquee" : ""}`}
          tabIndex={shouldMarquee ? 0 : undefined}
          aria-label={shouldMarquee ? "Regional availability cards. Focus or hover to pause." : undefined}
        >
          {shouldMarquee ? (
            <div className="region-availability-track">
              <div className="region-availability-group">
                {displayedRegions.map((region) => renderRegionCard(region))}
              </div>
              <div className="region-availability-group" aria-hidden="true">
                {displayedRegions.map((region) => renderRegionCard(region, true))}
              </div>
            </div>
          ) : displayedRegions.map((region) => renderRegionCard(region))}
        </div>
      )}

      {selectedRegion && displayedRegions.length === 0 && !loading && !emptyAvailabilityMessage && (
        <div className="availability-message" role="status">
          Availability for {selectedRegion} is not included in the latest response.
        </div>
      )}
      {!compact && (
        <p className="availability-footnote">
          Node identities and IP addresses are private. Allocation and pricing remain controlled by the platform.{" "}
          <a href="https://db-ip.com" target="_blank" rel="noopener noreferrer" style={{ color: "inherit", textDecoration: "underline" }}>
            IP Geolocation by DB-IP
          </a>
          .
        </p>
      )}
    </section>
  );
}

export default RegionAvailabilityPanel;
