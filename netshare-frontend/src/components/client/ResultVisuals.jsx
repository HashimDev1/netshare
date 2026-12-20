/**
 * Shared commercial-grade visualization primitives for NetShare service reports.
 * Strictly deterministic, zero fabricated data, reuses --ps-* design tokens with
 * full Light and Dark theme support.
 */

const PHASE_COLORS = {
  dns: "#6366f1",
  tcp: "#06b6d4",
  tls: "#8b5cf6",
  ttfb: "#10b981",
  download: "#f59e0b",
  other: "#64748b",
};

/**
 * Pingdom-style area chart for real response latency trends.
 * Never renders a fake trend from fewer than 2 real samples.
 */
export function ResponseAreaChart({
  points = [],
  unit = "ms",
  height = 175,
  label = "Response time trend",
  accentColor = "var(--ps-emerald, #10b981)",
}) {
  const valid = (Array.isArray(points) ? points : []).filter(
    (p) => typeof p?.value === "number" && Number.isFinite(p.value) && p.value >= 0
  );
  if (valid.length < 2) {
    return (
      <div className="ns-vis-empty">
        {valid.length === 1
          ? `1 sample recorded (${Math.round(valid[0].value)} ${unit}). At least 2 observations are required to display a trend chart.`
          : "No response-time observations recorded yet."}
      </div>
    );
  }

  const values = valid.map((p) => p.value);
  const rawMax = Math.max(...values, 1);
  const max = Math.ceil(rawMax * 1.12);
  const min = Math.min(...values);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;

  const padL = 48;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const W = 720;
  const H = height;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const coords = valid.map((p, idx) => ({
    x: padL + (idx * innerW) / Math.max(1, valid.length - 1),
    y: padT + innerH - (p.value / max) * innerH,
    raw: p,
  }));

  const linePath = coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

  return (
    <div className="ns-vis-chart-box">
      <div className="ns-vis-chart-head">
        <span className="ns-vis-chart-title">{label}</span>
        <span className="ns-vis-chart-stats">
          Min <strong>{Math.round(min)} {unit}</strong> · Avg <strong>{Math.round(avg)} {unit}</strong> · Max <strong>{Math.round(rawMax)} {unit}</strong>
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="ns-vis-svg"
        role="img"
        aria-label={`${label}: ${valid.length} real observations ranging from ${Math.round(min)} to ${Math.round(rawMax)} ${unit}`}
      >
        {[0, 0.5, 1].map((ratio) => {
          const y = padT + innerH - ratio * innerH;
          return (
            <g key={ratio}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} className="ns-vis-grid" />
              <text x={padL - 8} y={y + 4} textAnchor="end" className="ns-vis-axis-text">
                {Math.round(ratio * max)}
              </text>
            </g>
          );
        })}
        <path d={areaPath} fill={accentColor} fillOpacity="0.16" />
        <path d={linePath} fill="none" stroke={accentColor} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
        {coords.map((c, idx) => (
          <circle
            key={c.raw.key ?? idx}
            cx={c.x}
            cy={c.y}
            r={c.raw.failed ? 4.5 : 3.2}
            fill={c.raw.failed ? "var(--ps-accent-rose, #f43f5e)" : accentColor}
            className="ns-vis-dot"
          >
            <title>{`${c.raw.label || `Check #${idx + 1}`}: ${Math.round(c.raw.value)} ${unit}${c.raw.detail ? ` · ${c.raw.detail}` : ""}`}</title>
          </circle>
        ))}
        <text x={padL} y={H - 8} className="ns-vis-axis-text">
          {valid[0].shortTime || "Earliest"}
        </text>
        <text x={W - padR} y={H - 8} textAnchor="end" className="ns-vis-axis-text">
          {valid[valid.length - 1].shortTime || "Latest"}
        </text>
      </svg>
    </div>
  );
}

/**
 * Pingdom-style segmented status strip right beneath trend chart.
 */
export function StatusStripBar({ segments = [], legendItems = [] }) {
  if (!Array.isArray(segments) || segments.length === 0) return null;
  return (
    <div className="ns-vis-strip-wrap">
      <div className="ns-vis-strip" role="img" aria-label={`Status strip across ${segments.length} recorded checks`}>
        {segments.map((seg, idx) => (
          <span
            key={seg.key ?? idx}
            className={`ns-vis-seg tone-${seg.tone || "neutral"}`}
            title={seg.title || ""}
          />
        ))}
      </div>
      {legendItems.length > 0 && (
        <div className="ns-vis-legend">
          {legendItems.map((item) => (
            <span key={item.label} className="ns-vis-legend-item">
              <i className={`ns-vis-swatch tone-${item.tone}`} />
              <span>{item.label}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * GTmetrix-style stacked timing breakdown bar from strictly measured phases.
 */
export function TimingBreakdownBar({ phases = [], totalMs = null, note = null }) {
  const valid = (Array.isArray(phases) ? phases : []).filter(
    (p) => typeof p?.ms === "number" && Number.isFinite(p.ms) && p.ms > 0
  );
  if (valid.length === 0) {
    return (
      <div className="ns-vis-empty">
        Detailed request phase timings were not reported for this measurement.
      </div>
    );
  }
  const sumMs = valid.reduce((acc, p) => acc + p.ms, 0);
  const denom = Number.isFinite(totalMs) && totalMs > sumMs ? totalMs : sumMs;

  return (
    <div className="ns-vis-timing-wrap">
      <div className="ns-vis-timing-head">
        <span>Measured Request Timing Breakdown</span>
        <strong>{Math.round(denom)} ms total</strong>
      </div>
      <div className="ns-vis-timing-bar" role="img" aria-label={`Request timing breakdown totaling ${Math.round(denom)} ms`}>
        {valid.map((p) => {
          const pct = Math.max(2, (p.ms / Math.max(1, denom)) * 100);
          return (
            <span
              key={p.key}
              className="ns-vis-timing-slice"
              style={{
                width: `${pct}%`,
                background: PHASE_COLORS[p.key] || PHASE_COLORS.other,
              }}
              title={`${p.label}: ${Math.round(p.ms)} ms (${Math.round((p.ms / Math.max(1, denom)) * 100)}%)`}
            >
              {pct >= 12 ? `${Math.round(p.ms)}ms` : ""}
            </span>
          );
        })}
      </div>
      <div className="ns-vis-legend">
        {valid.map((p) => (
          <span key={p.key} className="ns-vis-legend-item">
            <i
              className="ns-vis-swatch"
              style={{ background: PHASE_COLORS[p.key] || PHASE_COLORS.other }}
            />
            <span>
              {p.label}: <strong>{Math.round(p.ms)} ms</strong> ({Math.round((p.ms / Math.max(1, denom)) * 100)}%)
            </span>
          </span>
        ))}
      </div>
      {note && <p className="ns-vis-note">{note}</p>}
    </div>
  );
}

/**
 * Prisync-style seller price position range indicator (only for same-currency, comparable listings).
 */
export function PricePositionTrack({ value, min, max, excluded = false, label = "" }) {
  if (excluded) {
    return <span className="ns-vis-pos-excluded">Excluded</span>;
  }
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) {
    return <span className="ns-vis-pos-excluded">—</span>;
  }
  if (max <= min) {
    return (
      <div className="ns-vis-pos-wrap" title={label || "Single comparable price"}>
        <div className="ns-vis-pos-track">
          <span className="ns-vis-pos-dot is-mid" style={{ left: "50%" }} />
        </div>
        <span className="ns-vis-pos-label">{label || "Only price"}</span>
      </div>
    );
  }
  const ratio = Math.min(1, Math.max(0, (value - min) / (max - min)));
  const tone = ratio <= 0.2 ? "is-low" : ratio >= 0.8 ? "is-high" : "is-mid";
  const text = label || (ratio === 0 ? "Lowest" : ratio === 1 ? "Highest" : ratio < 0.5 ? "Below avg" : "Above avg");
  return (
    <div className="ns-vis-pos-wrap" title={`${text} (${Math.round(ratio * 100)}% of comparable range)`}>
      <div className="ns-vis-pos-track">
        <span className={`ns-vis-pos-dot ${tone}`} style={{ left: `${Math.round(ratio * 100)}%` }} />
      </div>
      <span className={`ns-vis-pos-label ${tone}`}>{text}</span>
    </div>
  );
}

/**
 * Deque axe / BrowserStack-style severity count strip.
 */
export function SeverityPillStrip({ counts = [], activeKey = null, onSelect = null }) {
  const items = (Array.isArray(counts) ? counts : []).filter((item) => item && item.label);
  if (!items.length) return null;
  return (
    <div className="ns-vis-severity-strip">
      {items.map((item) => {
        const clickable = typeof onSelect === "function";
        const active = activeKey && activeKey === item.key;
        const Tag = clickable ? "button" : "span";
        return (
          <Tag
            key={item.key || item.label}
            type={clickable ? "button" : undefined}
            className={`ns-vis-sev-pill tone-${item.tone || "neutral"} ${active ? "is-active" : ""}`}
            onClick={clickable ? () => onSelect(item.key) : undefined}
          >
            <strong>{item.count ?? 0}</strong>
            <span>{item.label}</span>
          </Tag>
        );
      })}
    </div>
  );
}

/**
 * SSL expiration validity timeline gauge.
 */
export function ValidityGaugeBar({
  daysRemaining,
  totalDays = 90,
  warningDays = 14,
  validFromLabel = "",
  validToLabel = "",
  statusLabel = "",
}) {
  if (typeof daysRemaining !== "number" || !Number.isFinite(daysRemaining)) return null;
  const safeTotal = Math.max(1, Number(totalDays) || 90);
  const pctRemaining = Math.max(0, Math.min(100, (daysRemaining / safeTotal) * 100));
  const tone = daysRemaining <= 0 ? "bad" : daysRemaining <= warningDays ? "warn" : "good";
  return (
    <div className="ns-vis-validity">
      <div className="ns-vis-timing-head">
        <span>Remaining Validity Window</span>
        <strong className={`ns-vis-validity-text tone-${tone}`}>
          {statusLabel || (daysRemaining < 0 ? `Expired ${Math.abs(daysRemaining)}d ago` : `${daysRemaining} day(s) remaining`)}
        </strong>
      </div>
      <div className="ns-vis-validity-track" role="img" aria-label={`${daysRemaining} days remaining out of ${safeTotal} day validity window`}>
        <span className={`ns-vis-validity-fill tone-${tone}`} style={{ width: `${pctRemaining}%` }} />
      </div>
      <div className="ns-vis-validity-dates">
        <span>Issued: {validFromLabel || "Not recorded"}</span>
        <span>Expires: {validToLabel || "Not recorded"}</span>
      </div>
    </div>
  );
}
