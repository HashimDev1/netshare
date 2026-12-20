/**
 * StackedBar: one horizontal bar split into segments, with a legend.
 *
 * Props:
 *   segments     array of { key?, label, value, color? }. Null / non-numeric / negative
 *                values are skipped and listed in the legend as "Not measured".
 *   title        optional heading
 *   formatValue  (number) => string for legend values (default: plain number)
 *   totalLabel   caption before the total (default "Total")
 */
import "./results.css";
import { NOT_MEASURED, formatNumber, stackedSegments } from "./helpers";

// Categorical colours from the theme tokens (light and dark), in a fixed order.
const PALETTE = ["var(--ps-purple)", "var(--ps-amber)", "var(--ps-cyan)", "color-mix(in srgb, var(--ps-cyan) 55%, var(--ps-purple))", "var(--ps-emerald)", "var(--ps-text-muted)"];
const shade = (index) => PALETTE[index % PALETTE.length];

export default function StackedBar({ segments = [], title = null, formatValue = (v) => formatNumber(v), totalLabel = "Total" }) {
  const list = (Array.isArray(segments) ? segments : []).filter(Boolean)
    .map((seg, index) => ({ ...seg, id: seg.key ?? seg.label, color: seg.color || shade(index) }));
  const { total, segments: measured } = stackedSegments(list);
  const byId = new Map(measured.map((seg) => [seg.id, seg]));
  return (
    <section aria-label={title || "Breakdown"}>
      {title && (
        <div className="ns-res-section-head">
          <h3 className="ns-res-section-title">{title}</h3>
          <span className="ns-res-section-meta">{total === null ? NOT_MEASURED : `${totalLabel}: ${formatValue(total)}`}</span>
        </div>
      )}
      {measured.length > 0 ? (
        <div className="ns-res-stack-bar" role="img" aria-label={measured.map((s) => `${s.label} ${formatValue(s.value)}`).join(", ")}>
          {measured.map((seg) => (
            <span key={seg.id} className="ns-res-stack-seg" title={`${seg.label}: ${formatValue(seg.value)}`}
              style={{ width: `${seg.percent}%`, background: seg.color }}>
              {seg.percent >= 14 ? `${seg.label} ${formatValue(seg.value)}` : null}
            </span>
          ))}
        </div>
      ) : (
        <p className="ns-res-empty">Nothing was measured.</p>
      )}
      <ul className="ns-res-timing-legend">
        {list.map((seg) => (byId.has(seg.id) ? (
          <li key={seg.id}>
            <i className="ns-res-swatch" style={{ background: seg.color }} aria-hidden="true" />
            {seg.label} <strong>{formatValue(seg.value)}</strong>
          </li>
        ) : (
          <li key={seg.id} className="is-missing-item">
            <i className="ns-res-swatch is-missing" aria-hidden="true" />
            {seg.label}: {NOT_MEASURED}
          </li>
        )))}
      </ul>
    </section>
  );
}
