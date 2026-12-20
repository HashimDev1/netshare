/**
 * Domain-specific structured panels rendered inside TaskDetails for Cloud,
 * External (Globalping / PageSpeed Insights), E-commerce, and Content Change tasks.
 * Strictly follows NetShare .ps-card and --ps-* tokens.
 */
export default function ServiceDomainResultPanels({ task, result }) {
  if (!task || !result) return null;
  const rd = result.resultData || {};
  const ecom = rd.ecommerceProduct || null;
  const snapshot = rd.contentChangeSnapshot || null;
  const extProbes = Array.isArray(rd.observations) ? rd.observations : null;
  const lighthouseScores = rd.categoryScores || null;
  const lighthouseMetrics = rd.metrics || null;
  const failingAudits = Array.isArray(rd.failingAudits) ? rd.failingAudits : [];

  if (!ecom && !snapshot && !extProbes && !lighthouseScores) {
    return null;
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {ecom && (
        <section className="ps-card" style={{ padding: 18 }} aria-label="E-commerce Product Observation">
          <div className="ps-card-header-clean" style={{ marginBottom: 12 }}>
            <h2 className="ps-card-title">Extracted Product Listing</h2>
            <span className="ps-meta-label">
              {ecom.ok ? "VERIFIED EXTRACTION" : (ecom.failureCategory || "EXTRACTION INCOMPLETE").toUpperCase()}
            </span>
          </div>
          <div className="ps-meta-grid">
            <div className="ps-meta-item">
              <span className="ps-meta-label">PRODUCT TITLE</span>
              <span className="ps-meta-value">{ecom.extractedTitle || task.targetUrl}</span>
            </div>
            <div className="ps-meta-item">
              <span className="ps-meta-label">LISTED PRICE</span>
              <span className="ps-meta-value">
                {ecom.listedPrice != null ? `${ecom.currency || ""} ${ecom.listedPrice}`.trim() : "Not extracted"}
                {ecom.discountPercent ? ` (-${ecom.discountPercent}%)` : ""}
              </span>
            </div>
            <div className="ps-meta-item">
              <span className="ps-meta-label">AVAILABILITY</span>
              <span className="ps-meta-value">
                {ecom.stockAvailable === true ? "In Stock" : ecom.stockAvailable === false ? "Out of Stock" : "Unverified"}
              </span>
            </div>
            <div className="ps-meta-item">
              <span className="ps-meta-label">SELLER</span>
              <span className="ps-meta-value">{ecom.seller || "Unlisted"}</span>
            </div>
            {ecom.brand && (
              <div className="ps-meta-item">
                <span className="ps-meta-label">BRAND / MODEL</span>
                <span className="ps-meta-value">{[ecom.brand, ecom.model].filter(Boolean).join(" · ")}</span>
              </div>
            )}
            {ecom.deliveryInfo && (
              <div className="ps-meta-item">
                <span className="ps-meta-label">SHIPPING / DELIVERY</span>
                <span className="ps-meta-value">{ecom.deliveryInfo}</span>
              </div>
            )}
          </div>
          {!ecom.ok && ecom.error && (
            <div style={{ marginTop: 10, fontSize: 12.5, color: "var(--ps-amber, #f59e0b)" }}>
              {ecom.error}
            </div>
          )}
        </section>
      )}

      {snapshot && (
        <section className="ps-card" style={{ padding: 18 }} aria-label="Normalized Content Snapshot">
          <div className="ps-card-header-clean" style={{ marginBottom: 10 }}>
            <h2 className="ps-card-title">Normalized Content Snapshot</h2>
            <span className="ps-meta-label">{snapshot.normalizedLength ?? 0} NORMALIZED CHARS</span>
          </div>
          <div style={{ fontSize: 12, color: "var(--ps-text-muted)", marginBottom: 10 }}>
            SHA-256: <code>{snapshot.normalizedContentHash || snapshot.contentHash || "N/A"}</code>
          </div>
          {snapshot.normalizedPreview && (
            <pre
              style={{
                margin: 0,
                padding: 12,
                borderRadius: 8,
                border: "1px solid var(--ps-border-subtle)",
                background: "var(--ps-card-bg-elevated, #0d0d0d)",
                color: "var(--ps-text-secondary)",
                fontSize: 12,
                whiteSpace: "pre-wrap",
                maxHeight: 240,
                overflowY: "auto",
              }}
            >
              {snapshot.normalizedPreview}
            </pre>
          )}
        </section>
      )}

      {extProbes && extProbes.length > 0 && (
        <section className="ps-card" style={{ padding: 18 }} aria-label="External Probe Measurements">
          <div className="ps-card-header-clean" style={{ marginBottom: 10 }}>
            <h2 className="ps-card-title">External Probe Breakdown</h2>
            <span className="ps-meta-label">
              {String(result.providerIdentity || "EXTERNAL").toUpperCase()} · {extProbes.length} PROBE(S)
            </span>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="ev-table">
              <thead>
                <tr>
                  <th>Location</th>
                  <th>Network / ASN</th>
                  <th>Status</th>
                  <th>DNS</th>
                  <th>TCP</th>
                  <th>TLS</th>
                  <th>TTFB</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {extProbes.map((p, idx) => {
                  const loc = [p.probe?.city, p.probe?.country].filter(Boolean).join(", ") || "Global";
                  const t = p.timings || {};
                  return (
                    <tr key={idx}>
                      <td>{loc}</td>
                      <td>{[p.probe?.network, p.probe?.asn ? `AS${p.probe.asn}` : null].filter(Boolean).join(" ") || "—"}</td>
                      <td>{p.success ? `HTTP ${p.statusCode || 200}` : (p.error || "Failed")}</td>
                      <td>{t.dnsLookupMs != null ? `${t.dnsLookupMs} ms` : "—"}</td>
                      <td>{t.tcpConnectMs != null ? `${t.tcpConnectMs} ms` : "—"}</td>
                      <td>{t.tlsHandshakeMs != null ? `${t.tlsHandshakeMs} ms` : "—"}</td>
                      <td>{t.ttfbMs != null ? `${t.ttfbMs} ms` : "—"}</td>
                      <td>{p.latencyMs != null ? `${p.latencyMs} ms` : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {lighthouseScores && (
        <section className="ps-card" style={{ padding: 18 }} aria-label="External Google PageSpeed Insights Audit">
          <div className="ps-card-header-clean" style={{ marginBottom: 12 }}>
            <h2 className="ps-card-title">Google PageSpeed Insights (External Lighthouse)</h2>
            <span className="ps-meta-label">{String(rd.strategy || "mobile").toUpperCase()} STRATEGY</span>
          </div>
          <div className="ps-meta-grid" style={{ marginBottom: 12 }}>
            {Object.entries(lighthouseScores).map(([cat, score]) => (
              <div className="ps-meta-item" key={cat}>
                <span className="ps-meta-label">{cat.toUpperCase()}</span>
                <span className="ps-meta-value">{score}/100</span>
              </div>
            ))}
            {lighthouseMetrics?.largestContentfulPaint?.displayValue && (
              <div className="ps-meta-item">
                <span className="ps-meta-label">LCP</span>
                <span className="ps-meta-value">{lighthouseMetrics.largestContentfulPaint.displayValue}</span>
              </div>
            )}
            {lighthouseMetrics?.firstContentfulPaint?.displayValue && (
              <div className="ps-meta-item">
                <span className="ps-meta-label">FCP</span>
                <span className="ps-meta-value">{lighthouseMetrics.firstContentfulPaint.displayValue}</span>
              </div>
            )}
            {lighthouseMetrics?.cumulativeLayoutShift?.displayValue && (
              <div className="ps-meta-item">
                <span className="ps-meta-label">CLS</span>
                <span className="ps-meta-value">{lighthouseMetrics.cumulativeLayoutShift.displayValue}</span>
              </div>
            )}
          </div>
          {failingAudits.length > 0 && (
            <div style={{ display: "grid", gap: 6, borderTop: "1px solid var(--ps-border-subtle)", paddingTop: 10 }}>
              <div className="ps-meta-label">FLAGGED LIGHTHOUSE AUDITS</div>
              {failingAudits.slice(0, 8).map((audit) => (
                <div key={audit.id} style={{ fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                  <strong style={{ color: "var(--ps-text-primary)" }}>{audit.title}</strong>
                  {audit.displayValue ? ` (${audit.displayValue})` : ""}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
