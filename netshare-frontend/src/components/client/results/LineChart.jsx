/**
 * LineChart: a simple SVG line chart. Missing values (null / non-numeric) leave a gap
 * in the line; they are never drawn as 0.
 *
 * Props:
 *   values       array of numbers (or null)
 *   series       optional [{ id, label, values, color? }]: one line per item on a shared
 *                y-scale, with an inline legend. Takes the place of `values`.
 *   labels       optional array of x labels (first and last are shown)
 *   title        optional heading
 *   formatValue  (number) => string for the min/max captions
 *   height       SVG height in px (default 160)
 */
import "./results.css";
import { formatNumber, multiLinePaths } from "./helpers";

const WIDTH = 600;
const SERIES_COLORS = [
  "var(--ps-cyan)",
  "var(--ps-emerald)",
  "var(--ps-amber)",
  "var(--ps-accent-rose, #f43f5e)",
  "var(--ps-purple)",
  "var(--ps-text-secondary)",
];

export default function LineChart({ values = [], series = null, labels = [], title = null, formatValue = (v) => formatNumber(v), height = 160 }) {
  const isMulti = Array.isArray(series) && series.length > 0;
  const chart = multiLinePaths(isMulti ? series : [{ id: "values", label: title || "Trend", values }], { width: WIDTH, height });
  const colorOf = (item, index) => item.color || SERIES_COLORS[index % SERIES_COLORS.length];
  const { min, max, pointCount } = chart;
  return (
    <section aria-label={title || "Trend"}>
      {title && (
        <div className="ns-res-section-head">
          <h3 className="ns-res-section-title">{title}</h3>
          {pointCount > 0 && <span className="ns-res-section-meta">{formatValue(min)} – {formatValue(max)}</span>}
        </div>
      )}
      {isMulti && pointCount > 0 && (
        <ul className="ns-res-line-legend">
          {chart.series.map((item, index) => (
            <li key={item.id}>
              <span className="ns-res-swatch" style={{ background: colorOf(item, index) }} aria-hidden="true" />
              {item.label}{item.points.length === 0 ? " (no measurements)" : ""}
            </li>
          ))}
        </ul>
      )}
      {pointCount < 2 ? (
        <p className="ns-res-empty">At least two measurements are needed to draw a trend.</p>
      ) : (
        <figure className="ns-res-line">
          <svg viewBox={`0 0 ${WIDTH} ${height}`} preserveAspectRatio="none" role="img"
            aria-label={`${title || "Trend"}: ${pointCount} measurements${isMulti ? ` across ${chart.series.length} lines` : ""} from ${formatValue(min)} to ${formatValue(max)}`}>
            {[0.2, 0.5, 0.8].map((f) => (
              <line key={f} className="ns-res-line-grid" x1="0" x2={WIDTH} y1={height * f} y2={height * f} vectorEffect="non-scaling-stroke" />
            ))}
            {chart.series.map((item, index) => {
              const stroke = isMulti ? { stroke: colorOf(item, index) } : undefined;
              return (
                <g key={item.id}>
                  {item.paths.map((d, i) => <path key={i} className="ns-res-line-path" style={stroke} d={d} vectorEffect="non-scaling-stroke" />)}
                  {item.points.map((p) => <circle key={p.index} className="ns-res-line-point" style={stroke} cx={p.x} cy={p.y} r="2.5" vectorEffect="non-scaling-stroke" />)}
                </g>
              );
            })}
          </svg>
          {labels.length > 1 && (
            <figcaption className="ns-res-line-axis"><span>{labels[0]}</span><span>{labels[labels.length - 1]}</span></figcaption>
          )}
        </figure>
      )}
    </section>
  );
}
