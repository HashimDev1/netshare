/**
 * LineChart: a simple SVG line chart. Missing values (null / non-numeric) leave a gap
 * in the line; they are never drawn as 0.
 *
 * Props:
 *   values       array of numbers (or null)
 *   labels       optional array of x labels (first and last are shown)
 *   title        optional heading
 *   formatValue  (number) => string for the min/max captions
 *   height       SVG height in px (default 160)
 */
import "./results.css";
import { formatNumber, linePaths } from "./helpers";

const WIDTH = 600;

export default function LineChart({ values = [], labels = [], title = null, formatValue = (v) => formatNumber(v), height = 160 }) {
  const { paths, points, min, max } = linePaths(values, { width: WIDTH, height });
  return (
    <section aria-label={title || "Trend"}>
      {title && (
        <div className="ns-res-section-head">
          <h3 className="ns-res-section-title">{title}</h3>
          {points.length > 0 && <span className="ns-res-section-meta">{formatValue(min)} – {formatValue(max)}</span>}
        </div>
      )}
      {points.length < 2 ? (
        <p className="ns-res-empty">At least two measurements are needed to draw a trend.</p>
      ) : (
        <figure className="ns-res-line">
          <svg viewBox={`0 0 ${WIDTH} ${height}`} preserveAspectRatio="none" role="img"
            aria-label={`${title || "Trend"}: ${points.length} measurements from ${formatValue(min)} to ${formatValue(max)}`}>
            {[0.2, 0.5, 0.8].map((f) => (
              <line key={f} className="ns-res-line-grid" x1="0" x2={WIDTH} y1={height * f} y2={height * f} vectorEffect="non-scaling-stroke" />
            ))}
            {paths.map((d, index) => <path key={index} className="ns-res-line-path" d={d} vectorEffect="non-scaling-stroke" />)}
            {points.map((p) => <circle key={p.index} className="ns-res-line-point" cx={p.x} cy={p.y} r="2.5" vectorEffect="non-scaling-stroke" />)}
          </svg>
          {labels.length > 1 && (
            <figcaption className="ns-res-line-axis"><span>{labels[0]}</span><span>{labels[labels.length - 1]}</span></figcaption>
          )}
        </figure>
      )}
    </section>
  );
}
