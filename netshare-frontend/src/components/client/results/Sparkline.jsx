/**
 * Sparkline: small trend line for a table cell. Null values stay gaps.
 * Renders nothing with fewer than two measured points: one point is not a trend.
 *
 * Props:
 *   values  array of numbers (or null), oldest first
 *   label   description for screen readers
 */
import "./results.css";
import { linePaths } from "./helpers";

const W = 112;
const H = 30;

export default function Sparkline({ values = [], label = "Trend" }) {
  const { paths, points } = linePaths(values, { width: W, height: H, padding: 3 });
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  return (
    <svg className="ns-res-spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {paths.map((d) => <path key={d} d={d} />)}
      <circle cx={last.x} cy={last.y} r="2.25" />
    </svg>
  );
}
