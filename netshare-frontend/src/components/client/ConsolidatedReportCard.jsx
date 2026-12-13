import { Link } from "react-router-dom";
import { Download } from "lucide-react";

const TONE_MAP = {
  positive: "var(--ps-emerald, #10b981)",
  high: "var(--ps-emerald, #10b981)",
  good: "var(--ps-emerald, #10b981)",
  moderate: "var(--ps-cyan, #06b6d4)",
  info: "var(--ps-cyan, #06b6d4)",
  warning: "var(--ps-amber, #f59e0b)",
  warn: "var(--ps-amber, #f59e0b)",
  limited: "var(--ps-amber, #f59e0b)",
  critical: "var(--ps-accent-rose, #f43f5e)",
  bad: "var(--ps-accent-rose, #f43f5e)",
};

const SOURCE_LABELS = {
  node: "Android Node",
  cloud: "NetShare Cloud",
  external: "External Network",
};

/**
 * Renders the executive consolidated customer report and hybrid cross-source breakdown
 * strictly using NetShare shared --ps-* tokens and .ps-card containers.
 */
export default function ConsolidatedReportCard({
  report,
  groupSummary = null,
  currentTaskId = null,
  onDownloadGroupReport = null,
}) {
  if (!report) return null;
  const es = report.executiveSummary || {};
  const conf = report.confidenceAndLimitations || {};
  const comparison = report.sourceComparison || {};
  const bySource = comparison.bySource || {};
  const findings = Array.isArray(report.verifiedFindings) ? report.verifiedFindings : [];
  const methodology = Array.isArray(report.sourceMethodology) ? report.sourceMethodology : [];
  const actions = Array.isArray(report.recommendedActions) ? report.recommendedActions : [];
  const limitations = Array.isArray(conf.limitations) ? conf.limitations : [];
  const groupItems = Array.isArray(groupSummary?.items) ? groupSummary.items : [];

  const accent = TONE_MAP[es.overallStatus === "completed" ? "positive" : es.overallStatus === "failed" ? "critical" : "warning"] || "var(--ps-emerald)";
  const confTone = TONE_MAP[conf.confidenceLevel] || "var(--ps-text-secondary)";

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="ps-card" style={{ padding: 18, borderLeft: `3px solid ${accent}` }} aria-label="Consolidated Intelligence Report">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 10 }}>
          <div>
            <div className="ps-meta-label" style={{ marginBottom: 4 }}>CONSOLIDATED INTELLIGENCE REPORT</div>
            <h2 style={{ margin: 0, fontSize: "1.02rem", fontWeight: 600, color: "var(--ps-text-primary, #f8fafc)" }}>
              {es.headline || "Execution Summary"}
            </h2>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {conf.confidenceLevel && (
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  padding: "3px 10px",
                  borderRadius: 6,
                  border: `1px solid ${confTone}`,
                  color: confTone,
                }}
              >
                Confidence: {String(conf.confidenceLevel).toUpperCase()}
              </span>
            )}
            {es.sourcesUsed?.map((src) => (
              <span
                key={src}
                style={{
                  fontSize: 11.5,
                  padding: "3px 9px",
                  borderRadius: 6,
                  border: "1px solid var(--ps-border-subtle, rgba(255,255,255,0.1))",
                  color: "var(--ps-text-secondary, #cbd5e1)",
                }}
              >
                {SOURCE_LABELS[src] || src}
              </span>
            ))}
          </div>
        </div>

        {Array.isArray(es.highlights) && es.highlights.length > 0 && (
          <ul style={{ margin: "0 0 12px", paddingLeft: 18, display: "grid", gap: 4, fontSize: 13, color: "var(--ps-text-secondary, #cbd5e1)" }}>
            {es.highlights.map((hl, idx) => (
              <li key={idx}>{hl}</li>
            ))}
          </ul>
        )}

        {findings.length > 0 && (
          <div style={{ borderTop: "1px solid var(--ps-border-subtle)", paddingTop: 12, marginTop: 10, display: "grid", gap: 8 }}>
            <div className="ps-meta-label">VERIFIED FINDINGS</div>
            <div style={{ display: "grid", gap: 8 }}>
              {findings.slice(0, 8).map((f, idx) => {
                const fColor = TONE_MAP[f.severity] || "var(--ps-text-secondary)";
                return (
                  <div
                    key={`${f.category}-${idx}`}
                    style={{
                      padding: "10px 12px",
                      borderRadius: 8,
                      border: "1px solid var(--ps-border-subtle)",
                      background: "var(--ps-surface-card, rgba(255,255,255,0.02))",
                      display: "grid",
                      gap: 3,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 13, color: "var(--ps-text-primary)" }}>{f.title}</strong>
                      <span style={{ fontSize: 11, fontWeight: 600, color: fColor }}>
                        {String(f.severity || "info").toUpperCase()}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--ps-text-secondary)" }}>{f.detail}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {actions.length > 0 && (
          <div style={{ borderTop: "1px solid var(--ps-border-subtle)", paddingTop: 12, marginTop: 12, display: "grid", gap: 5 }}>
            <div className="ps-meta-label">RECOMMENDED ACTIONS</div>
            {actions.map((act, idx) => (
              <div key={idx} style={{ fontSize: 13, color: "var(--ps-emerald, #10b981)" }}>
                → {act}
              </div>
            ))}
          </div>
        )}

        {(methodology.length > 0 || limitations.length > 0) && (
          <div style={{ borderTop: "1px solid var(--ps-border-subtle)", paddingTop: 12, marginTop: 12, display: "grid", gap: 6, fontSize: 12, color: "var(--ps-text-muted)" }}>
            <div className="ps-meta-label">METHODOLOGY &amp; LIMITATIONS</div>
            {methodology.map((sm) => (
              <div key={sm.source}>
                <strong style={{ color: "var(--ps-text-secondary)" }}>{sm.title}:</strong> {sm.disclosure}
              </div>
            ))}
            {limitations.map((lim, idx) => (
              <div key={`lim-${idx}`}>• {lim}</div>
            ))}
          </div>
        )}
      </section>

      {groupItems.length > 1 && (
        <section className="ps-card" style={{ padding: 18 }} aria-label="Hybrid and Multi-Node Group Breakdown">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
            <div>
              <div className="ps-meta-label">HYBRID &amp; MULTI-NODE EXECUTION GROUP</div>
              <div style={{ fontSize: 13, color: "var(--ps-text-secondary)", marginTop: 2 }}>
                {groupSummary.completedCount}/{groupSummary.plannedCount} executions completed ·{" "}
                {groupSummary.regionsCovered?.length || 1} region scope(s) · Sources:{" "}
                {(groupSummary.sourcesObserved || []).join(", ")}
              </div>
            </div>
            {onDownloadGroupReport && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="ps-btn-dark" onClick={() => onDownloadGroupReport("pdf")}>
                  <Download size={13} /> Group PDF
                </button>
                <button type="button" className="ps-btn-dark" onClick={() => onDownloadGroupReport("md")}>
                  <Download size={13} /> Group MD
                </button>
                <button type="button" className="ps-btn-dark" onClick={() => onDownloadGroupReport("json")}>
                  <Download size={13} /> Group JSON
                </button>
              </div>
            )}
          </div>

          {comparison.crossSourceDeltaMs != null && (
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginBottom: 12, fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
              {bySource.node?.avgLatencyMs != null && (
                <span>Android Nodes Avg: <strong>{bySource.node.avgLatencyMs} ms</strong></span>
              )}
              {bySource.cloud?.avgLatencyMs != null && (
                <span>NetShare Cloud Avg: <strong>{bySource.cloud.avgLatencyMs} ms</strong></span>
              )}
              {bySource.external?.avgLatencyMs != null && (
                <span>External Probes Avg: <strong>{bySource.external.avgLatencyMs} ms</strong></span>
              )}
              <span>Node vs Cloud Delta: <strong>{comparison.crossSourceDeltaMs} ms</strong></span>
            </div>
          )}

          <div style={{ overflowX: "auto" }}>
            <table className="ev-table">
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Provider</th>
                  <th>Region</th>
                  <th>Target</th>
                  <th>Status</th>
                  <th>HTTP</th>
                  <th>Latency</th>
                </tr>
              </thead>
              <tbody>
                {groupItems.map((item) => (
                  <tr key={item.taskId}>
                    <td>{SOURCE_LABELS[item.executionSource] || item.executionSource}</td>
                    <td>{item.providerIdentity || (item.executionSource === "node" ? item.nodeRef || "android-node" : "netshare-cloud")}</td>
                    <td>{item.verifiedRegion || item.targetRegion}</td>
                    <td style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {String(item.taskId) === String(currentTaskId) ? (
                        <strong>{item.targetUrl} (Current)</strong>
                      ) : (
                        <Link to={`/client/tasks/${item.taskId}`} style={{ color: "var(--ps-cyan)" }}>
                          {item.targetUrl}
                        </Link>
                      )}
                    </td>
                    <td>{item.status}</td>
                    <td>{item.httpStatus ?? "—"}</td>
                    <td>{item.latencyMs != null ? `${item.latencyMs} ms` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
