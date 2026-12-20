/**
 * HBarList: label / bar / value rows (e.g. bytes per resource type, latency per region).
 *
 * Props:
 *   rows         array of { key?, label, value, display?, tone? }. Bars scale to the largest
 *                measured value (or `max`); unmeasured rows show "Not measured" and no bar.
 *   title        optional heading
 *   max          optional fixed scale maximum
 *   formatValue  (number) => string (default: plain number); `display` overrides per row
 */
import "./results.css";
import { NOT_MEASURED, formatNumber, hbarRows } from "./helpers";
import { toneStyle } from "./tones";

export default function HBarList({ rows = [], title = null, max = null, formatValue = (v) => formatNumber(v) }) {
  const list = hbarRows(rows, { max });
  return (
    <section aria-label={title || "Comparison"}>
      {title && (
        <div className="ns-res-section-head"><h3 className="ns-res-section-title">{title}</h3></div>
      )}
      {list.length === 0 ? (
        <p className="ns-res-empty">Nothing was measured.</p>
      ) : (
        <ul className="ns-res-hbars">
          {list.map((row, index) => (
            <li key={row.key ?? index} className="ns-res-hbar" style={row.tone ? toneStyle(row.tone, 70) : undefined}>
              <span className="ns-res-hbar-label" title={row.label}>{row.label}</span>
              <span className="ns-res-hbar-track" aria-hidden="true">
                {row.width !== null && <span className={`ns-res-hbar-fill${row.tone ? " is-toned" : ""}`} style={{ width: `${row.width}%` }} />}
              </span>
              <span className={`ns-res-hbar-value${row.width === null ? " is-missing" : ""}`}>
                {row.width === null ? NOT_MEASURED : (row.display ?? formatValue(row.value))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
