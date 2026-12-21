/**
 * StatusStrip: a row of small coloured blocks, one per check (e.g. uptime history).
 *
 * Props:
 *   items  array of { id?, status, label? } — status pass|warn|fail|check_error|unknown (or synonyms
 *          such as up/down); label is the tooltip / accessible text for that block.
 *   title  optional heading
 *   legend show the pass/warn/fail/unknown legend (default true)
 */
import "./results.css";
import { normalizeStatus, toneForStatus } from "./helpers";
import { toneStyle } from "./tones";

const LEGEND = [["pass", "Up / pass"], ["warn", "Degraded"], ["fail", "Down / fail"], ["check_error", "Check error"], ["unknown", "No data"]];

export default function StatusStrip({ items = [], title = null, legend = true }) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  const counts = list.reduce((acc, item) => ({ ...acc, [normalizeStatus(item.status)]: (acc[normalizeStatus(item.status)] || 0) + 1 }), {});
  return (
    <section aria-label={title || "Status history"}>
      {title && <div className="ns-res-section-head"><h3 className="ns-res-section-title">{title}</h3></div>}
      {list.length === 0 ? (
        <p className="ns-res-empty">No checks were recorded.</p>
      ) : (
        <div className="ns-res-strip" role="img"
          aria-label={LEGEND.filter(([key]) => counts[key]).map(([key, text]) => `${counts[key]} ${text}`).join(", ")}>
          {list.map((item, index) => (
            <span key={item.id ?? index} className="ns-res-strip-block" title={item.label || normalizeStatus(item.status)}
              style={toneStyle(toneForStatus(item.status), 70)} />
          ))}
        </div>
      )}
      {legend && list.length > 0 && (
        <ul className="ns-res-timing-legend">
          {LEGEND.filter(([key]) => counts[key]).map(([key, text]) => (
            <li key={key}>
              <i className="ns-res-swatch" style={{ background: toneStyle(toneForStatus(key))["--ns-res-tone"] }} aria-hidden="true" />
              {text} <strong>{counts[key]}</strong>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
