import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, ExternalLink, RefreshCw, Sparkles } from "lucide-react";
import { generateServiceInsight } from "../../api/intelligenceApi";

/**
 * Clean native AI Insights section operating over persisted client evidence.
 * Presents Key findings, What this means, Recommended actions, optional Limitations,
 * and a single "Ask AI about this result" launch into Universal AI Agent.
 */
export default function ServiceAiInsightCard({
  serviceType,
  targetId,
  targetLabel = "",
  title = "AI Insights",
  initialInsight = null,
  onInsightLoaded = null,
  enabled = true,
  disabledMessage = "AI insights will be available after execution completes.",
}) {
  const navigate = useNavigate();
  const [insight, setInsight] = useState(initialInsight);
  const [loading, setLoading] = useState(enabled && !initialInsight && Boolean(targetId));
  const [error, setError] = useState("");
  const [pendingNotice, setPendingNotice] = useState("");

  const loadInsight = useCallback(async (force = false) => {
    if (!enabled || !targetId || !serviceType) return;
    setLoading(true);
    setError("");
    setPendingNotice("");
    try {
      const res = await generateServiceInsight({
        serviceType,
        targetId,
        ...(force ? { force: true } : {}),
      });
      if (res?.ready === false) {
        setInsight(null);
        setPendingNotice(res?.message || disabledMessage);
        return;
      }
      const data = res?.insight || null;
      setInsight(data);
      if (typeof onInsightLoaded === "function" && data) onInsightLoaded(data);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || "Unable to load insights right now.");
    } finally {
      setLoading(false);
    }
  }, [disabledMessage, enabled, onInsightLoaded, serviceType, targetId]);

  useEffect(() => {
    if (!enabled || initialInsight || !targetId || !serviceType) return undefined;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) return loadInsight();
      return undefined;
    });
    return () => {
      active = false;
    };
  }, [enabled, initialInsight, loadInsight, serviceType, targetId]);

  if (!targetId) return null;

  const handleOpenAgent = () => {
    const params = new URLSearchParams();
    params.set("serviceType", String(serviceType));
    params.set("targetId", String(targetId));
    if (targetLabel) params.set("targetLabel", String(targetLabel).slice(0, 120));
    navigate(`/client/agent?${params.toString()}`);
  };

  const limitations = [
    ...(Array.isArray(insight?.knownLimitations) ? insight.knownLimitations : [
      ...(Array.isArray(insight?.warnings) ? insight.warnings : []),
      ...(Array.isArray(insight?.missingElements) ? insight.missingElements : []),
    ]),
  ].filter(Boolean);
  const uniqueLimitations = [...new Set(limitations)];
  const ctx = insight?.executionContext || null;
  const completeness = insight?.dataCompleteness || null;
  const comparisons = Array.isArray(insight?.comparisons) ? insight.comparisons : [];
  const pubStruct = insight?.serviceType === "PUBLIC_DATA_FETCH" ? (insight?.structuredData || null) : null;
  const quickActions = (Array.isArray(insight?.contextualActions) ? insight.contextualActions : [])
    .filter((a) => a && a.kind === "navigate" && a.id !== "ask_ai");

  return (
    <section
      aria-label="AI Insights"
      style={{
        background: "var(--ps-surface-card, rgba(255, 255, 255, 0.02))",
        border: "1px solid var(--ps-border-subtle, rgba(255, 255, 255, 0.08))",
        borderRadius: 12,
        padding: 20,
        display: "grid",
        gap: 14,
        marginBottom: 18,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Sparkles size={16} color="#10b981" />
          <h3 style={{ margin: 0, fontSize: 15.5, fontWeight: 650, color: "var(--ps-text-primary, #f8fafc)" }}>
            {title === "AI Evidence Summary & Analysis" ? "AI Insights" : title}
          </h3>
        </div>
        {enabled && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="ps-btn-dark"
              disabled={loading}
              onClick={() => loadInsight(true)}
              style={{ fontSize: 12.5, padding: "6px 11px" }}
            >
              <RefreshCw size={13} /> {loading ? "Analyzing..." : "Refresh"}
            </button>
            {insight && (
              <button
                type="button"
                className="ps-btn-white"
                onClick={handleOpenAgent}
                style={{ fontSize: 12.5, padding: "6px 12px" }}
              >
                <Sparkles size={13} /> Ask AI about this result
              </button>
            )}
          </div>
        )}
      </div>

      {!enabled ? (
        <div role="status" style={{ fontSize: 13, color: "var(--ps-text-secondary, #94a3b8)", lineHeight: 1.5 }}>
          {disabledMessage}
        </div>
      ) : pendingNotice && !insight ? (
        <div role="status" style={{ fontSize: 13, color: "var(--ps-text-secondary, #94a3b8)", lineHeight: 1.5 }}>
          {pendingNotice}
        </div>
      ) : null}

      {enabled && error && (
        <div role="status" style={{ padding: "9px 12px", borderRadius: 8, background: "rgba(239, 68, 68, 0.1)", border: "1px solid rgba(239, 68, 68, 0.28)", color: "#fecaca", fontSize: 13 }}>
          {error}
        </div>
      )}

      {enabled && loading && !insight ? (
        <div style={{ fontSize: 13.5, color: "var(--ps-text-secondary, #94a3b8)" }}>Generating summary from stored results...</div>
      ) : enabled && insight ? (
        <>
          {(ctx || completeness) && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 14, fontSize: 12, color: "var(--ps-text-muted, #94a3b8)" }}>
              {ctx?.verifiedRegions?.length > 0 && (
                <span><strong>Verified execution:</strong> {ctx.verifiedRegions.join(", ")}{ctx.connectionClasses?.length ? ` (${ctx.connectionClasses.join(", ")})` : ""}</span>
              )}
              {ctx?.isSequentialMultiRegion && (
                <span><strong>Comparison mode:</strong> Sequential observations (distinct timestamps)</span>
              )}
              {completeness?.status && (
                <span><strong>Data completeness:</strong> {completeness.status} ({completeness.scorePct}%)</span>
              )}
            </div>
          )}

          {insight.summary && (
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "var(--ps-text-primary, #e2e8f0)" }}>
              {insight.summary}
            </p>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 18, paddingTop: 12, borderTop: "1px solid var(--ps-border-subtle, rgba(255, 255, 255, 0.08))" }}>
            {Array.isArray(insight.observedFacts) && insight.observedFacts.length > 0 && (
              <div>
                <h4 style={{ margin: "0 0 8px", fontSize: 12.5, fontWeight: 650, color: "#10b981", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                  Key findings
                </h4>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--ps-text-primary, #e2e8f0)", display: "grid", gap: 6, lineHeight: 1.5 }}>
                  {insight.observedFacts.map((fact, idx) => <li key={idx}>{fact}</li>)}
                </ul>
              </div>
            )}

            {Array.isArray(insight.interpretations) && insight.interpretations.length > 0 && (
              <div>
                <h4 style={{ margin: "0 0 8px", fontSize: 12.5, fontWeight: 650, color: "var(--ps-text-secondary, #94a3b8)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                  What this means
                </h4>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--ps-text-primary, #e2e8f0)", display: "grid", gap: 6, lineHeight: 1.5 }}>
                  {insight.interpretations.map((line, idx) => <li key={idx}>{line}</li>)}
                </ul>
              </div>
            )}

            {Array.isArray(insight.recommendations) && insight.recommendations.length > 0 && (
              <div>
                <h4 style={{ margin: "0 0 8px", fontSize: 12.5, fontWeight: 650, color: "#06b6d4", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                  Recommended actions
                </h4>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--ps-text-primary, #e2e8f0)", display: "grid", gap: 6, lineHeight: 1.5 }}>
                  {insight.recommendations.map((rec, idx) => <li key={idx}>{rec}</li>)}
                </ul>
              </div>
            )}
          </div>

          {pubStruct && (pubStruct.productsAndServices?.length > 0 || pubStruct.publishedPricing?.length > 0 || pubStruct.prioritizedLinks?.length > 0) && (
            <div style={{ display: "grid", gap: 12, paddingTop: 12, borderTop: "1px solid var(--ps-border-subtle, rgba(255, 255, 255, 0.08))" }}>
              {(pubStruct.productsAndServices?.length > 0 || pubStruct.publishedPricing?.length > 0) && (
                <div>
                  <h4 style={{ margin: "0 0 8px", fontSize: 12.5, fontWeight: 650, color: "var(--ps-text-secondary, #94a3b8)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                    Extracted Offerings &amp; Pricing ({pubStruct.organizationNames?.[0] || "Page"})
                  </h4>
                  <div className="ps-table-wrapper">
                    <table className="ps-data-table">
                      <thead><tr><th>Item</th><th>Price / Figure</th><th>Availability</th></tr></thead>
                      <tbody>
                        {(pubStruct.productsAndServices?.length ? pubStruct.productsAndServices : pubStruct.publishedPricing).slice(0, 8).map((row, i) => (
                          <tr key={i}>
                            <td>{row.name || row.item}</td>
                            <td>{row.price || row.priceText || "—"}</td>
                            <td>{row.availability || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {pubStruct.prioritizedLinks?.length > 0 && (
                <div>
                  <h4 style={{ margin: "0 0 8px", fontSize: 12.5, fontWeight: 650, color: "var(--ps-text-secondary, #94a3b8)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                    Prioritized Linked Pages for Further Research
                  </h4>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {pubStruct.prioritizedLinks.slice(0, 6).map((lnk, i) => (
                      <Link
                        key={i}
                        to={`/client/submit-task?serviceType=PUBLIC_DATA_FETCH&url=${encodeURIComponent(lnk.url)}`}
                        className="ps-btn-dark"
                        style={{ fontSize: 12, padding: "5px 10px", textDecoration: "none" }}
                      >
                        <ExternalLink size={12} /> {(lnk.label || lnk.url).slice(0, 42)}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {insight?.serviceType === "REGIONAL_UPTIME_MONITOR" && comparisons.length > 1 && (
            <div style={{ paddingTop: 12, borderTop: "1px solid var(--ps-border-subtle, rgba(255, 255, 255, 0.08))" }}>
              <h4 style={{ margin: "0 0 8px", fontSize: 12.5, fontWeight: 650, color: "#06b6d4", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                Cross-Region Performance Comparison (Sequential)
              </h4>
              <div className="ps-table-wrapper">
                <table className="ps-data-table">
                  <thead>
                    <tr><th>Verified Region</th><th>Connection</th><th>Uptime</th><th>Avg Latency</th><th>Delta vs Fastest</th><th>Last Checked</th></tr>
                  </thead>
                  <tbody>
                    {comparisons.map((row, idx) => (
                      <tr key={idx}>
                        <td>{row.region} {row.isFastest ? " (Fastest)" : row.isSlowest ? " (Slowest)" : ""}</td>
                        <td>{row.connectionClass === "vpn" ? "VPN" : row.connectionClass === "direct" ? "Direct" : row.connectionClass}</td>
                        <td>{row.uptimePercent != null ? `${row.uptimePercent}%` : "—"}</td>
                        <td>{row.avgLatencyMs != null ? `${row.avgLatencyMs} ms` : "—"}</td>
                        <td>{row.deltaFromFastestMs != null ? (row.deltaFromFastestMs === 0 ? "Baseline" : `+${row.deltaFromFastestMs} ms`) : "—"}</td>
                        <td>{row.latestCapturedAt ? new Date(row.latestCapturedAt).toLocaleString() : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {quickActions.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, paddingTop: 10, borderTop: "1px solid var(--ps-border-subtle, rgba(255, 255, 255, 0.08))" }}>
              {quickActions.map((act) => (
                <Link
                  key={act.id}
                  to={act.path}
                  className="ps-btn-dark"
                  style={{ fontSize: 12, padding: "5px 11px", textDecoration: "none" }}
                >
                  {act.label}
                </Link>
              ))}
            </div>
          )}

          {uniqueLimitations.length > 0 && (
            <div style={{ display: "flex", alignItems: "flex-start", gap: 8, paddingTop: 10, borderTop: "1px solid var(--ps-border-subtle, rgba(255, 255, 255, 0.08))", fontSize: 12.5, color: "#fcd34d" }}>
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Limitations:</strong> {uniqueLimitations.join(" · ")}
              </div>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
