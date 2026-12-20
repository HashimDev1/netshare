import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, ExternalLink, RefreshCw, Sparkles } from "lucide-react";
import { generateServiceInsight } from "../../api/intelligenceApi";
import { compactInsightParagraphs } from "./aiInsightCompact";

/**
 * Editorial Analysis section operating over persisted client evidence.
 * Presents executive summary, Key Findings, What This Means, Recommended Actions,
 * and clean scope limitations without dashboard-box clutter or raw JSON echoes.
 *
 * compact (default false): render at most two short paragraphs (key takeaway +
 * what to do next) with no fact lists, tables, actions or limitations, for report
 * pages that already show the measurements. Other services keep the full layout.
 */
export default function ServiceAiInsightCard({
  serviceType,
  targetId,
  targetLabel = "",
  title = "Analysis & Recommendations",
  initialInsight = null,
  onInsightLoaded = null,
  enabled = true,
  disabledMessage = "Analysis will be available after execution completes.",
  compact = false,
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
      setError(err?.response?.data?.message || err?.message || "Unable to load analysis right now.");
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
  const comparisons = Array.isArray(insight?.comparisons) ? insight.comparisons : [];
  const pubStruct = insight?.serviceType === "PUBLIC_DATA_FETCH" ? (insight?.structuredData || null) : null;
  const quickActions = (Array.isArray(insight?.contextualActions) ? insight.contextualActions : [])
    .filter((a) => a && a.kind === "navigate" && a.id !== "ask_ai");

  const resolvedHeading =
    title === "AI Evidence Summary & Analysis" || title === "AI Insights"
      ? "Analysis & Recommendations"
      : title;

  if (compact) {
    const { takeaway, nextStep } = compactInsightParagraphs(insight);
    const muted = { margin: 0, fontSize: 13.5, lineHeight: 1.6, color: "var(--ps-text-secondary, #94a3b8)" };
    return (
      <section aria-label={resolvedHeading} className="ns-ai-compact" style={{ display: "grid", gap: 10, minWidth: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <Sparkles size={14} color="var(--ps-emerald, #10b981)" />
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "var(--ps-text-primary)" }}>{resolvedHeading}</h3>
          </div>
          {enabled && insight && (
            <button
              type="button"
              className="ps-btn-dark"
              disabled={loading}
              onClick={() => loadInsight(true)}
              aria-label="Refresh AI summary"
              style={{ fontSize: 11.5, padding: "3px 8px", height: 26 }}
            >
              <RefreshCw size={11} /> {loading ? "…" : "Refresh"}
            </button>
          )}
        </div>
        {!enabled ? (
          <p role="status" style={muted}>{disabledMessage}</p>
        ) : error ? (
          <p role="status" style={muted}>{error}</p>
        ) : loading && !insight ? (
          <p style={muted}>Preparing a short summary…</p>
        ) : pendingNotice && !insight ? (
          <p role="status" style={muted}>{pendingNotice}</p>
        ) : takeaway || nextStep ? (
          <>
            {takeaway && <p style={{ ...muted, color: "var(--ps-text-primary, #e2e8f0)" }}>{takeaway}</p>}
            {nextStep && <p style={muted}><strong style={{ color: "var(--ps-text-primary)" }}>What to do next: </strong>{nextStep}</p>}
          </>
        ) : (
          <p style={muted}>No AI summary is available for this result yet.</p>
        )}
      </section>
    );
  }

  return (
    <section aria-label={resolvedHeading} className="ns-report-section" style={{ display: "grid", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Sparkles size={15} color="#10b981" />
          <h2 className="ns-report-h2" style={{ margin: 0 }}>{resolvedHeading}</h2>
        </div>
        {enabled && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="ps-btn-dark"
              disabled={loading}
              onClick={() => loadInsight(true)}
              style={{ fontSize: 12, padding: "5px 10px", height: 30 }}
            >
              <RefreshCw size={12} /> {loading ? "Refreshing..." : "Refresh"}
            </button>
            {insight && (
              <button
                type="button"
                className="ps-btn-dark"
                onClick={handleOpenAgent}
                style={{ fontSize: 12, padding: "5px 11px", height: 30 }}
              >
                <Sparkles size={12} /> Ask AI
              </button>
            )}
          </div>
        )}
      </div>

      {!enabled ? (
        <div role="status" style={{ fontSize: 13.5, color: "var(--ps-text-secondary, #94a3b8)", lineHeight: 1.55 }}>
          {disabledMessage}
        </div>
      ) : pendingNotice && !insight ? (
        <div role="status" style={{ fontSize: 13.5, color: "var(--ps-text-secondary, #94a3b8)", lineHeight: 1.55 }}>
          {pendingNotice}
        </div>
      ) : null}

      {enabled && error && (
        <div role="status" style={{ padding: "9px 12px", borderRadius: 8, background: "rgba(239, 68, 68, 0.1)", border: "1px solid rgba(239, 68, 68, 0.28)", color: "#fecaca", fontSize: 13 }}>
          {error}
        </div>
      )}

      {enabled && loading && !insight ? (
        <div style={{ fontSize: 13.5, color: "var(--ps-text-secondary, #94a3b8)" }}>Preparing analysis from captured results...</div>
      ) : enabled && insight ? (
        <>
          {insight.summary && (
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.65, color: "var(--ps-text-primary, #e2e8f0)" }}>
              {insight.summary}
            </p>
          )}

          <div className="ns-report-cols" style={{ paddingTop: 6 }}>
            {Array.isArray(insight.observedFacts) && insight.observedFacts.length > 0 && (
              <div>
                <h3 className="ns-report-col-title findings">Key findings</h3>
                <ul className="ns-report-list">
                  {insight.observedFacts.slice(0, 5).map((fact, idx) => <li key={idx}>{fact}</li>)}
                </ul>
              </div>
            )}

            {Array.isArray(insight.interpretations) && insight.interpretations.length > 0 && (
              <div>
                <h3 className="ns-report-col-title">What this means</h3>
                <ul className="ns-report-list">
                  {insight.interpretations.slice(0, 4).map((line, idx) => <li key={idx}>{line}</li>)}
                </ul>
              </div>
            )}

            {Array.isArray(insight.recommendations) && insight.recommendations.length > 0 && (
              <div>
                <h3 className="ns-report-col-title actions">Recommended actions</h3>
                <ul className="ns-report-list">
                  {insight.recommendations.slice(0, 5).map((rec, idx) => <li key={idx}>{rec}</li>)}
                </ul>
              </div>
            )}
          </div>

          {pubStruct && (pubStruct.productsAndServices?.length > 0 || pubStruct.publishedPricing?.length > 0 || pubStruct.prioritizedLinks?.length > 0) && (
            <div style={{ display: "grid", gap: 14, paddingTop: 12, borderTop: "1px solid var(--ps-border-subtle, rgba(255, 255, 255, 0.08))" }}>
              {(pubStruct.productsAndServices?.length > 0 || pubStruct.publishedPricing?.length > 0) && (
                <div>
                  <h3 className="ns-report-col-title" style={{ marginBottom: 8 }}>
                    Extracted Offerings &amp; Pricing ({pubStruct.organizationNames?.[0] || "Page"})
                  </h3>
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
                  <h3 className="ns-report-col-title" style={{ marginBottom: 8 }}>
                    Related Links for Follow-Up Research
                  </h3>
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
              <h3 className="ns-report-col-title actions" style={{ marginBottom: 8 }}>
                Cross-Region Latency Comparison (Sequential)
              </h3>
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
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, paddingTop: 4 }}>
              {quickActions.slice(0, 4).map((act) => (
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
            <div className="ns-report-footnote" style={{ paddingTop: 6 }}>
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2, color: "var(--ps-amber, #f59e0b)" }} />
              <div>
                <strong>Scope &amp; limitations:</strong> {uniqueLimitations.slice(0, 2).join(" · ")}
              </div>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
