/**
 * KpiRow: a row of key numbers.
 *
 * Props:
 *   items  array of { label, value, hint?, tone? }. value is shown as given; null /
 *          undefined render "Not measured" (never 0). tone: 'good'|'warn'|'bad'|'neutral'.
 *   label  accessible name for the row (default "Key figures")
 */
import "./results.css";
import { NOT_MEASURED } from "./helpers";
import { toneStyle } from "./tones";

export default function KpiRow({ items = [], label = "Key figures" }) {
  const list = (Array.isArray(items) ? items : []).filter((item) => item && item.label);
  if (!list.length) return null;
  return (
    <dl className="ns-res-kpis" aria-label={label}>
      {list.map((item, index) => {
        const missing = item.value === null || item.value === undefined || item.value === "";
        return (
          <div key={item.id ?? index} className="ns-res-kpi" style={item.tone ? toneStyle(item.tone) : undefined}>
            <dt>{item.label}</dt>
            <dd className={missing ? "is-missing" : item.tone ? "is-toned" : undefined}>{missing ? NOT_MEASURED : item.value}</dd>
            {item.hint && <span className="ns-res-kpi-hint">{item.hint}</span>}
          </div>
        );
      })}
    </dl>
  );
}
