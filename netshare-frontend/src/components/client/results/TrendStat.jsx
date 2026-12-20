/**
 * TrendStat: typical (median), best and worst values of a series, plus the sample count.
 *
 * Props:
 *   values          array of numbers from the API; null/undefined/non-numeric entries
 *                   are skipped (never treated as 0)
 *   label           caption, e.g. "Response time across runs"
 *   format          (number) => string; defaults to formatMs (milliseconds)
 *   lowerIsBetter   true (default): best = min, worst = max. Set false for metrics
 *                   where higher is better (e.g. throughput).
 *
 * Renders nothing when fewer than 2 numeric samples exist: one sample has no range.
 */
import "./results.css";
import { formatMs, summarizeSeries } from "../../../pages/client/resultScoring";

export default function TrendStat({ values = [], label = null, format = formatMs, lowerIsBetter = true }) {
  const { count, median, min, max } = summarizeSeries(values);
  if (count < 2) return null;
  const best = lowerIsBetter ? min : max;
  const worst = lowerIsBetter ? max : min;
  return (
    <div className="ns-res-trend">
      {label && <span className="ns-res-trend-label">{label}</span>}
      <dl className="ns-res-trend-values">
        <div><dt>Typical</dt><dd>{format(median)}</dd></div>
        <div><dt>Best</dt><dd>{format(best)}</dd></div>
        <div><dt>Worst</dt><dd>{format(worst)}</dd></div>
      </dl>
      <span className="ns-res-trend-samples">Based on {count} samples</span>
    </div>
  );
}
