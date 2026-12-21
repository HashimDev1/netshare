/**
 * MiniBars: small bar chart for a table cell, one bar per day. Days with 0 show a low grey stub.
 *
 * Props:
 *   items   [{ label, value }] oldest first
 *   label   what is counted, for screen readers ("Changes per day, last 14 days")
 */
import "./results.css";

const W = 112;
const H = 28;

export default function MiniBars({ items = [], label = "Values per day" }) {
  if (!items.length) return null;
  const max = Math.max(1, ...items.map((item) => item.value));
  const total = items.reduce((sum, item) => sum + item.value, 0);
  const step = W / items.length;
  return (
    <svg className="ns-res-minibars" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: ${total} in total`}>
      {items.map((item, index) => {
        const height = item.value > 0 ? Math.max(5, (item.value / max) * H) : 2;
        return (
          <rect key={item.label} className={item.value > 0 ? "has-value" : undefined} x={index * step + 1} y={H - height} width={Math.max(1, step - 2)} height={height} rx="1">
            <title>{`${item.label}: ${item.value}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
