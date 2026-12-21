import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { computePercentile, computeWindowUptime, RUN_STATE_META } from "../regionalUptimeView";
import { CheckLog, Empty, Panel, Segmented, Stats } from "./LiveParts";
import { ago, AXIS_PAIR_PX, clock, span } from "./format";
import { incidentPath } from "../needsYou/decisionView";
import useWidth from "./useWidth";
import { buildBeats, comparePhases, DAY_MS, downtimeBudget, recoveryStats, reliabilityByHour } from "./liveInsights";

const STATE_TONE = { up: "good", slow: "warn", down: "bad", check_error: "neutral" };
const SHOWN_OUTAGES = 3;
const TARGETS = [{ id: "99", label: "99%" }, { id: "99.9", label: "99.9%" }, { id: "99.99", label: "99.99%" }];

/* ── Heartbeat ── */

const H = 236;
const TOP = 26;
const BASE = 188;

/** One beat: the spike is as high as the response time. A failed check is a flat line, like a stopped heart. */
function beatPath(x, w, height) {
  const at = (f) => (x + w * f).toFixed(1);
  const up = (h) => (BASE - h).toFixed(1);
  return `M${at(0)} ${BASE}H${at(0.2)}Q${at(0.27)} ${up(6)} ${at(0.34)} ${BASE}H${at(0.4)}L${at(0.45)} ${up(-6)}L${at(0.52)} ${up(height)}L${at(0.6)} ${up(-12)}L${at(0.66)} ${BASE}H${at(0.72)}Q${at(0.8)} ${up(9)} ${at(0.88)} ${BASE}H${at(1)}`;
}

export function HeartbeatTrace({ runs, thresholdMs = null, live }) {
  const [ref, width] = useWidth();
  const [picked, setPicked] = useState(null);
  const beats = useMemo(() => buildBeats(runs, Math.max(12, Math.floor((width - 60) / 17))), [runs, width]);
  if (!beats.length) return <div ref={ref}><Empty>The first beat appears here when the first check finishes.</Empty></div>;

  const left = 58;
  const tail = 26;
  const slot = Math.min(44, (width - left - tail) / beats.length);
  const start = width - tail - slot * beats.length;
  const peak = Math.max(...beats.map((b) => b.latencyMs || 0), 100);
  const step = [50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000].find((s) => peak / s <= 3) || 60000;
  const max = Math.max(peak, step);
  const y = (ms) => BASE - (ms / max) * (BASE - TOP);
  const grid = [1, 2, 3].map((n) => n * step).filter((ms) => ms <= max);
  const index = picked == null ? -1 : beats.findIndex((b) => b.id === picked);
  const active = index >= 0 ? beats[index] : null;
  const last = beats[beats.length - 1];

  const onKeyDown = (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    const next = Math.min(beats.length - 1, Math.max(0, (index < 0 ? beats.length : index) + move));
    setPicked(beats[next].id);
  };

  return (
    <div ref={ref} className="lv-plot">
      <svg width={width} height={H} role="group" tabIndex={0} onKeyDown={onKeyDown} onBlur={() => setPicked(null)} onPointerLeave={() => setPicked(null)}
        aria-label={`Response time of the last ${beats.length} checks. ${beats.filter((b) => b.state === "down").length} failed. Use the arrow keys to read each check.`}>
        {grid.map((ms) => (
          <g key={ms}>
            <line className="lv-grid-line" x1={left} x2={width} y1={y(ms)} y2={y(ms)} />
            <text className="lv-axis" x={left - 8} y={y(ms) + 4} textAnchor="end">{ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`}</text>
          </g>
        ))}
        {thresholdMs != null && thresholdMs < max && (
          <g>
            <line className="lv-limit" x1={left} x2={width} y1={y(thresholdMs)} y2={y(thresholdMs)} />
            <text className="lv-axis" x={width - 2} y={y(thresholdMs) - 5} textAnchor="end">Your limit, {thresholdMs} ms</text>
          </g>
        )}
        {start > left + 2 && <line className="lv-flat" x1={left} x2={start} y1={BASE} y2={BASE} />}
        {beats.map((beat, i) => {
          const x = start + i * slot;
          const newest = i === beats.length - 1;
          return (
            <g key={beat.id} className={`lv-beat is-${STATE_TONE[beat.state]}${newest && live.isLive ? " is-new" : ""}${beat.id === picked ? " is-picked" : ""}`}>
              {beat.state === "down" && <rect className="lv-beat-fail" x={x} y={TOP - 8} width={slot} height={BASE - TOP + 8} />}
              {beat.state === "check_error" ? (
                <line className="lv-beat-gap" x1={x + 1} x2={x + slot - 1} y1={BASE} y2={BASE} />
              ) : (
                <path pathLength="1" d={beat.state === "down" || beat.latencyMs == null ? `M${x.toFixed(1)} ${BASE}H${(x + slot).toFixed(1)}` : beatPath(x, slot, Math.max(4, BASE - y(beat.latencyMs)))} />
              )}
              {beat.state === "down" && <text className="lv-beat-cross" x={x + slot / 2} y={BASE - 8} textAnchor="middle">✕</text>}
              <rect className="lv-hit" x={x} y={0} width={slot} height={H - 26} onPointerEnter={() => setPicked(beat.id)} />
            </g>
          );
        })}
        <circle className={`lv-head-dot is-${STATE_TONE[last.state]}${live.isLive ? " is-live" : ""}`} cx={width - tail + 6} cy={BASE} r="5" />
        {width - Math.max(left, start) >= AXIS_PAIR_PX && <text className="lv-axis" x={Math.max(left, start)} y={H - 8}>{clock(beats[0].at)}</text>}
        <text className="lv-axis" x={width - 2} y={H - 8} textAnchor="end">{clock(last.at)}</text>
      </svg>
      {active && (
        <div className="lv-tip" style={{ left: Math.min(width - 110, Math.max(110, start + (index + 0.5) * slot)) }}>
          <b>{RUN_STATE_META[active.state].label}{active.latencyMs != null && active.state !== "check_error" ? ` · ${Math.round(active.latencyMs)} ms` : ""}</b>
          <span>{clock(active.at)}{active.httpStatus ? ` · HTTP ${active.httpStatus}` : ""}</span>
          {active.reason && <span>{active.reason}</span>}
        </div>
      )}
      <ul className="lv-key">
        <li><i className="is-good" />Up, taller is slower</li>
        {beats.some((b) => b.state === "slow") && <li><i className="is-warn" />Over your limit</li>}
        {beats.some((b) => b.state === "down") && <li><i className="is-bad" />Down</li>}
        {beats.some((b) => b.state === "check_error") && <li><i className="is-gap" />NetShare could not check</li>}
      </ul>
    </div>
  );
}

/* ── Reliability clock ── */

const polar = (r, turn) => [120 + r * Math.sin(turn * 2 * Math.PI), 120 - r * Math.cos(turn * 2 * Math.PI)];
const wedge = (hour, inner, outer) => {
  const [a, b] = [(hour + 0.06) / 24, (hour + 0.94) / 24];
  const p = [polar(outer, a), polar(outer, b), polar(inner, b), polar(inner, a)].map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`);
  return `M${p[0]}A${outer} ${outer} 0 0 1 ${p[1]}L${p[2]}A${inner} ${inner} 0 0 0 ${p[3]}Z`;
};
const hourName = (hour) => `${String(hour).padStart(2, "0")}:00`;

export function HourClock({ runs, now }) {
  const data = useMemo(() => reliabilityByHour(runs), [runs]);
  const [picked, setPicked] = useState(null);
  const shown = picked == null ? null : data.hours[picked];
  const date = new Date(now);
  const hand = polar(56, (date.getHours() + date.getMinutes() / 60) / 24);
  const handStart = polar(46, (date.getHours() + date.getMinutes() / 60) / 24);
  return (
    <>
      <div className="lv-clock">
        <svg viewBox="0 0 240 240" role="img" onPointerLeave={() => setPicked(null)}
          aria-label={`Failures by hour of the day: ${data.hours.filter((h) => h.down).map((h) => `${hourName(h.hour)} ${h.down} of ${h.measured}`).join(", ") || "none"}`}>
          {data.hours.map((h) => {
            const failShare = h.measured ? h.down / h.measured : 0;
            const tone = !h.measured ? "none" : h.down ? "bad" : h.slow ? "warn" : "good";
            return (
              <g key={h.hour} onPointerEnter={() => setPicked(h.hour)}>
                <path className={`lv-hour is-${tone}`} d={wedge(h.hour, 64, 96)} style={h.down ? { fillOpacity: 0.6 + 0.4 * failShare } : undefined} />
                <path className="lv-hit" d={wedge(h.hour, 40, 118)} />
              </g>
            );
          })}
          {[0, 6, 12, 18].map((hour) => {
            const [x, y] = polar(108, hour / 24);
            return <text key={hour} className="lv-axis" x={x} y={y + 4} textAnchor="middle">{String(hour).padStart(2, "0")}</text>;
          })}
          <line className="lv-hand" x1={handStart[0]} y1={handStart[1]} x2={hand[0]} y2={hand[1]} />
          <text className="lv-clock-big" x="120" y="118" textAnchor="middle">{shown ? hourName(shown.hour) : `${data.covered}/24`}</text>
          <text className="lv-axis" x="120" y="136" textAnchor="middle">{shown ? (shown.measured ? `${shown.down} of ${shown.measured} failed` : "no checks") : "hours checked"}</text>
        </svg>
      </div>
      {data.measured > 0 && (
        <ul className="lv-key lv-clock-key">
          <li><i className="is-good" />No failures</li>
          {data.hours.some((h) => h.slow && !h.down) && <li><i className="is-warn" />Slow only</li>}
          {data.down > 0 && <li><i className="is-bad" />Failures, stronger is more</li>}
        </ul>
      )}
      <p className="lv-say">
        {!data.measured ? "Each hour fills in as checks finish."
          : data.worst ? <><b>{hourName(data.worst.hour)} to {hourName((data.worst.hour + 1) % 24)}</b> is your weakest hour: {data.worst.down} of {data.worst.measured} checks failed.</>
            : data.down ? "Failures are spread out. No single hour stands out."
              : `No failures in the ${data.covered} hour${data.covered === 1 ? "" : "s"} of the day checked so far.`}
      </p>
    </>
  );
}

/* ── Speed breakdown ── */

export function PhaseCompare({ runs }) {
  const data = useMemo(() => comparePhases(runs), [runs]);
  if (!data.rows.length) return <Empty>The steps of a page load appear after the first answered check.</Empty>;
  const max = Math.max(...data.rows.flatMap((r) => [r.valueMs || 0, r.usualMs || 0]), 1);
  return (
    <>
      <ul className="lv-phases">
        {data.rows.map((row) => (
          <li key={row.key} className={data.finding?.key === row.key && data.finding.tone === "warn" ? "is-warn" : undefined}>
            <span>{row.label}<small>{row.tech}</small></span>
            <span className="lv-phase-track">
              <i style={{ width: `${((row.valueMs || 0) / max) * 100}%` }} />
              {row.usualMs != null && <em style={{ left: `${(row.usualMs / max) * 100}%` }} />}
            </span>
            <b>{row.valueMs == null ? "—" : `${Math.round(row.valueMs)} ms`}</b>
          </li>
        ))}
      </ul>
      <p className="lv-say">{data.finding?.text} {data.basis >= 3 ? `The marker shows the usual time over the ${data.basis} checks before.` : "Usual times appear after four answered checks."}</p>
    </>
  );
}

/* ── Downtime allowance ── */

export function DowntimeAllowance({ incidents, now }) {
  const [target, setTarget] = useState("99.9");
  const budget = downtimeBudget(incidents, { targetPercent: Number(target), now });
  const over = budget.leftMs < 0;
  const open = incidents.some((i) => !i.resolvedAt);
  const tone = over ? "bad" : open || budget.usedPercent > 60 ? "warn" : "good";
  return (
    <>
      <p className={`lv-hero-num is-${tone}`}>{over ? `${span(-budget.leftMs)} over` : `${span(budget.leftMs)} left`}</p>
      <div className={`lv-tank is-${tone}`} role="img" aria-label={`${span(budget.usedMs)} used of ${span(budget.allowedMs)} allowed`}>
        <span style={{ width: `${Math.min(100, budget.usedPercent)}%` }} />
      </div>
      <p className="lv-say">
        A {target}% promise allows <b>{span(budget.allowedMs)}</b> of downtime in 30 days. {budget.usedMs > 0 ? <>About <b>{span(budget.usedMs)}</b> was used in {budget.incidents} outage{budget.incidents === 1 ? "" : "s"}.</>
          : budget.incidents === 0 && "Nothing was used so far."}
        {open && " The outage that is open now is added check by check."}
      </p>
      <Segmented label="Uptime target" options={TARGETS} value={target} onChange={setTarget} />
    </>
  );
}

/* ── Dashboard ── */

export default function UptimeDashboard({ monitor, summary, runs, status, live }) {
  const { now } = live;
  const incidents = useMemo(() => summary?.incidents || [], [summary]);
  const recovery = useMemo(() => recoveryStats(incidents, now), [incidents, now]);
  const windows = [["24 hours", DAY_MS], ["7 days", 7 * DAY_MS], ["30 days", 30 * DAY_MS]].map(([label, ms]) => {
    const w = computeWindowUptime(runs, ms, now);
    return { label, value: w.percent == null ? "—" : `${w.percent}%`, tone: w.percent == null ? null : w.percent >= 99.9 ? "good" : w.percent >= 95 ? "warn" : "bad" };
  });
  const answered = useMemo(() => runs.filter((r) => ["available", "degraded_performance"].includes(r.outcomeCategory)).map((r) => r.responseLatencyMs), [runs]);
  // With few outages the panel has room for the checks themselves.
  const latest = useMemo(() => (incidents.length > 1 ? [] : buildBeats(runs, incidents.length ? 4 : 6).reverse().map((beat) => ({
    id: beat.id, at: beat.at, tone: STATE_TONE[beat.state], title: RUN_STATE_META[beat.state].label,
    value: [beat.httpStatus ? `HTTP ${beat.httpStatus}` : null, beat.latencyMs != null && beat.state !== "check_error" ? `${Math.round(beat.latencyMs)} ms` : null].filter(Boolean).join(" · "),
  }))), [runs, incidents]);
  const p50 = computePercentile(answered, 0.5);
  const p95 = answered.length >= 5 ? computePercentile(answered, 0.95) : null;

  return (
    <>
      <Panel span={8} className="lv-hero" title={status.label} tone={status.tone} meta={status.sub}>
        <HeartbeatTrace runs={runs} thresholdMs={monitor.latencyThresholdMs} live={live} />
      </Panel>

      <Panel span={4} title="Weak hours" meta="your local time">
        <HourClock runs={runs} now={now} />
      </Panel>

      <Panel span={12} className="lv-flush">
        <Stats items={[
          ...windows.map((w) => ({ ...w, label: `Uptime, ${w.label}` })),
          { label: "Usual response", value: p50 == null ? "—" : `${Math.round(p50)} ms`, note: p95 == null ? null : `95% under ${Math.round(p95)} ms` },
          { label: "Usual recovery", value: recovery.averageMs == null ? "—" : span(recovery.averageMs), note: recovery.longestMs == null ? null : `longest ${span(recovery.longestMs)}` },
          recovery.open
            ? { label: "Outage open for", value: span(now - new Date(recovery.open.startedAt).getTime()), tone: "bad" }
            : { label: "Since last outage", value: recovery.count ? span(recovery.quietMs) : "No outages", tone: recovery.count ? null : "good" },
        ]} />
      </Panel>

      <Panel span={5} title="Where the time goes" meta="latest answered check">
        <PhaseCompare runs={runs} />
      </Panel>

      <Panel span={3} title="Downtime allowance">
        <DowntimeAllowance incidents={incidents} now={now} />
      </Panel>

      <Panel span={4} title="Outages" meta={recovery.count > SHOWN_OUTAGES ? `latest ${SHOWN_OUTAGES} of ${recovery.count}` : recovery.count ? `${recovery.count} recorded` : null}>
        {incidents.length === 0 ? <Empty>{latest.length ? "No outage has been recorded." : "Outages are listed here with their cause and length."}</Empty> : (
          <ol className="lv-feed">
            {incidents.slice(0, SHOWN_OUTAGES).map((incident) => (
              <li key={`${incident.startSequence}`} className="is-bad">
                <b><Link to={incidentPath(monitor._id, incident.startSequence)}>{incident.resolvedAt ? `Down ${span(incident.durationMs)}` : "Still down"}</Link></b>
                <span>{incident.lastErrorReason || (incident.lastHttpStatus ? `HTTP ${incident.lastHttpStatus}` : "No answer")}</span>
                <time>{clock(incident.startedAt)} · {incident.resolvedAt ? `back ${ago(now - new Date(incident.resolvedAt).getTime())}` : `${incident.checkCount} failed check${incident.checkCount === 1 ? "" : "s"}`}</time>
              </li>
            ))}
          </ol>
        )}
        {latest.length > 0 && <><p className="lv-log-title">Latest checks</p><CheckLog rows={latest} /></>}
      </Panel>
    </>
  );
}
