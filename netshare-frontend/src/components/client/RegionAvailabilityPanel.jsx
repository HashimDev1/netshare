import { useMemo } from "react";
import { Activity, RefreshCw } from "lucide-react";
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
}) {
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

  const renderRegionCard = (region, duplicate = false) => (
    <article className="region-availability-card" key={`${region.countryCode || region.region}-${duplicate ? "copy" : "main"}`}>
      <div className="region-availability-card-heading">
        <h3>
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
        <div><strong>{region.availableSlots ?? 0}</strong><span>Open slots</span></div>
        <div><strong>{formatMetric(region.averageLatencyMs, " ms")}</strong><span>Average latency</span></div>
        <div><strong>{formatMetric(region.averageReliability, "%")}</strong><span>Reliability</span></div>
      </div>
    </article>
  );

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
        <div style={{ display: 'flex', gap: 16, marginBottom: 16, padding: '10px 14px', background: '#121418', borderRadius: 8, border: '1px solid #23272e', fontSize: 13, flexWrap: 'wrap' }}>
          <div><span style={{ color: '#888' }}>Online nodes: </span><strong>{totalOnlineNodes}</strong></div>
          <div><span style={{ color: '#888' }}>Eligible nodes: </span><strong style={{ color: '#10b981' }}>{totalEligibleNodes}</strong></div>
          <div><span style={{ color: '#888' }}>Busy nodes: </span><strong style={{ color: '#f59e0b' }}>{totalBusyNodes}</strong></div>
          <div><span style={{ color: '#888' }}>Available countries: </span><strong>{countriesWithAvailableNodes}</strong></div>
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

      {selectedRegion && displayedRegions.length === 0 && !loading && (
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
