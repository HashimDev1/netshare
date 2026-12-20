/**
 * TimingBreakdownBar: horizontal stacked bar of request phases with a legend.
 *
 * Props:
 *   timings  { dns, tcp, tls, ttfb, download } in milliseconds, taken directly from
 *            the API response. Phases that are null/undefined/non-numeric are left
 *            out of the bar and listed in the legend as "Not measured"; gaps are
 *            never filled or estimated.
 *            Note: pass `ttfb` as server wait only when the API reports it that way.
 *            If the API's TTFB already includes DNS/TCP/TLS, pass only that value
 *            (or omit the connection phases) so time is not counted twice.
 *   title    optional heading (default "Request timing")
 *
 * Segment widths are each phase's share of the sum of measured phases. The total
 * is labelled "Measured phases total", which is not the full request duration
 * unless every phase was measured.
 */
import "./results.css";
import { buildTimingSegments, formatMs, TIMING_PHASES } from "../../../pages/client/resultScoring";

// Phases are categorical, not good/bad, so they share one neutral accent at
// decreasing strength instead of borrowing the semantic tone colours.
const PHASE_SHADE = { dns: 100, tcp: 80, tls: 62, ttfb: 45, download: 30 };
const phaseColor = (key) => `color-mix(in srgb, var(--ps-cyan) ${PHASE_SHADE[key]}%, transparent)`;

export default function TimingBreakdownBar({ timings = {}, title = "Request timing" }) {
  const { segments, notMeasured, totalMs } = buildTimingSegments(timings);
  const ariaSummary = segments.length
    ? `${title}: ${segments.map((s) => `${s.label} ${formatMs(s.ms)}`).join(", ")}${notMeasured.length ? `. Not measured: ${notMeasured.join(", ")}` : ""}`
    : `${title}: no phases measured`;

  return (
    <section aria-label={title}>
      <div className="ns-res-section-head">
        <h3 className="ns-res-section-title">{title}</h3>
        <span className="ns-res-section-meta">
          {totalMs === null ? "Not measured" : `Measured phases total: ${formatMs(totalMs)}`}
        </span>
      </div>
      {segments.length > 0 ? (
        <div className="ns-res-timing-bar" role="img" aria-label={ariaSummary}>
          {segments.map((seg) => (
            <span
              key={seg.key}
              className="ns-res-timing-seg"
              style={{ width: `${seg.percent}%`, background: phaseColor(seg.key) }}
              title={`${seg.label}: ${formatMs(seg.ms)}`}
            />
          ))}
        </div>
      ) : (
        <p className="ns-res-empty">No request phases were measured for this result.</p>
      )}
      <ul className="ns-res-timing-legend">
        {TIMING_PHASES.map((phase) => {
          const seg = segments.find((s) => s.key === phase.key);
          return seg ? (
            <li key={phase.key}>
              <i className="ns-res-swatch" style={{ background: phaseColor(phase.key) }} aria-hidden="true" />
              {phase.label} <strong>{formatMs(seg.ms)}</strong>
            </li>
          ) : (
            <li key={phase.key} className="is-missing-item">
              <i className="ns-res-swatch is-missing" aria-hidden="true" />
              {phase.label}: Not measured
            </li>
          );
        })}
      </ul>
    </section>
  );
}
