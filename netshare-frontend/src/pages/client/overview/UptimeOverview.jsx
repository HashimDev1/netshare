import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { incidentPath, formatMs, shortUrl } from "../needsYou/decisionView";
import { DAY_MS, reliabilityByHour } from "../live/liveInsights";
import { clock } from "../live/format";
import useWidth from "../live/useWidth";
import MonitorFrame, { Headline } from "./MonitorFrame";
import useOverview from "./useOverview";
import { answerNote, answerPoints, canRun, dayStrip, describeUptime, endedNote, outageRow, percent, plural, shareOfDays } from "./overviewView";

const read = async (http, base) => (await http.get(`${base}?limit=500`)).data;
const finished = (runs) => runs.filter((run) => ["completed", "failed"].includes(run.status)).reduce((best, run) => (!best || run.sequence > best.sequence ? run : best), null);
const latestOf = (data) => finished(data.runs)?.sequence ?? null;

/** One bar per day: the red part is the share of checks that failed. */
function DayStrip({ days }) {
  const [shown, setShown] = useState(null);
  const watched = days.filter((day) => day.state !== "none");
  const bad = watched.filter((day) => day.state === "bad").length;
  return (
    <section className="ny-do ov-days">
      <h2>The last 30 days</h2>
      <div role="img" aria-label={`${watched.length} days watched, ${bad} with failed checks`} onPointerLeave={() => setShown(null)}>
        {days.map((day) => (
          <i key={day.date} className={`is-${day.state}`} title={day.text} onPointerEnter={() => setShown(day)}>
            {day.state === "bad" && <b style={{ height: `${Math.max(14, day.failedShare * 100)}%` }} />}
          </i>
        ))}
      </div>
      <p><span>{days[0].label}</span><strong>{shown ? shown.text : bad ? `${plural(bad, "day")} with failed checks` : watched.length ? "No failed check" : "No checks yet"}</strong><span>Today</span></p>
    </section>
  );
}

const H = 190;
const FLOOR = 158;

function AnswerTimes({ points, limitMs }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const times = points.map((point) => point.ms).filter((ms) => ms != null);
  if (times.length < 2) return <p className="ny-aside" ref={ref}>The line appears after two answered checks.</p>;
  // A single very slow answer must not flatten all others, so the scale ends at the limit or the longest answer.
  const top = Math.max(...times, limitMs && limitMs < Math.max(...times) * 3 ? limitMs : 0) * 1.12;
  const right = width - 62;
  const x = (index) => (points.length > 1 ? (index / (points.length - 1)) * right : right);
  const y = (ms) => FLOOR - (ms / top) * (FLOOR - 12);
  const segments = [];
  points.forEach((point, index) => {
    if (point.ms == null) { segments.push([]); return; }
    if (!segments.length) segments.push([]);
    segments[segments.length - 1].push([x(index), y(point.ms)]);
  });
  const lines = segments.filter((segment) => segment.length);
  const line = (segment) => segment.map(([a, b], i) => `${i ? "L" : "M"}${a.toFixed(1)} ${b.toFixed(1)}`).join("");
  const pick = (clientX, box) => setHover(Math.min(points.length - 1, Math.max(0, Math.round(((clientX - box.left) / right) * (points.length - 1)))));
  const seen = hover == null ? null : points[hover];
  return (
    <div className="ov-plot" ref={ref}>
      <svg width={width} height={H} role="group" tabIndex={0} aria-label={`Answer times of the last ${points.length} checks, from ${formatMs(Math.min(...times))} to ${formatMs(Math.max(...times))}. Use the arrow keys to read one check.`}
        onPointerMove={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
        onKeyDown={(event) => { const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]; if (step) { event.preventDefault(); setHover((was) => Math.min(points.length - 1, Math.max(0, (was ?? points.length) + step))); } }}>
        {points.map((point, index) => point.state === "down" && <rect key={point.id} className="ov-down" x={Math.max(0, x(index) - right / points.length / 2)} width={Math.max(3, right / points.length + 0.5)} y={12} height={FLOOR - 12} />)}
        <line className="ov-axis" x1={0} x2={right} y1={FLOOR} y2={FLOOR} />
        {limitMs > 0 && limitMs <= top && <><line className="ov-limit" x1={0} x2={right} y1={y(limitMs)} y2={y(limitMs)} /><text x={right + 6} y={y(limitMs) + 4}>limit</text></>}
        {lines.map((segment) => <g key={segment[0][0]}><path className="ov-area" d={`${line(segment)}L${segment[segment.length - 1][0]} ${FLOOR}L${segment[0][0]} ${FLOOR}Z`} /><path className="ov-line" d={line(segment)} /></g>)}
        {seen && <line className="ov-cross" x1={x(hover)} x2={x(hover)} y1={8} y2={FLOOR} />}
        {seen?.ms != null && <circle className="ov-dot" cx={x(hover)} cy={y(seen.ms)} r="4.5" />}
        <text x={0} y={H - 10}>{clock(points[0].at)}</text>
        <text x={right} y={H - 10} textAnchor="end">{clock(points[points.length - 1].at)}</text>
      </svg>
      {seen && <p className="ov-tip" style={{ left: Math.min(width - 110, Math.max(80, x(hover))) }}><span>{clock(seen.at)}</span><b>{seen.state === "down" ? `No page${seen.httpStatus ? `, error ${seen.httpStatus}` : ""}` : formatMs(seen.ms)}</b></p>}
    </div>
  );
}

export default function UptimeOverview() {
  const { id } = useParams();
  const page = useOverview({ api: "uptime-monitors", id, read, latestOf });
  const { data, monitor, live } = page;
  const latest = data && finished(data.runs);
  const days = useMemo(() => (data ? dayStrip(data.summary.trends, data.summary.lastAt) : []), [data]);
  const points = useMemo(() => (data ? answerPoints(data.runs) : []), [data]);
  const hours = useMemo(() => (data ? reliabilityByHour(data.runs) : null), [data]);
  const incidents = data?.summary.incidents || [];
  const words = monitor && describeUptime({ monitor, incidents, latest, now: live.now });
  const shares = data ? [["Last 7 days", shareOfDays(data.summary.trends, undefined, 7)], ["Last 30 days", shareOfDays(data.summary.trends, undefined, 30)]].filter(([, share]) => share) : [];
  const dayRuns = data ? data.runs.filter((run) => new Date(run.completedAt || run.scheduledAt).getTime() > live.now - DAY_MS && ["up", "slow", "down"].includes(answerPoints([run])[0]?.state)) : [];
  if (dayRuns.length) shares.unshift(["Last 24 hours", { percent: (dayRuns.filter((run) => run.availabilitySuccess).length / dayRuns.length) * 100, checks: dayRuns.length }]);
  const worst = hours?.worst;
  return (
    <MonitorFrame page={page} variant="uptime" title="Uptime" section="Uptime monitors" backTo="/client/uptime-monitors" serviceType="REGIONAL_UPTIME_MONITOR" historyTo={`/client/uptime-monitors/${id}/history`}
      restartTo={monitor && `/client/uptime-monitors/new?${new URLSearchParams({ targetUrl: monitor.targetUrl, targetRegion: monitor.targetRegion, intervalMinutes: monitor.intervalMinutes })}`}
      lastAt={latest?.completedAt}
      footer={words?.incident && <><Link className="ps-btn-white" to={incidentPath(id, words.incident.startSequence)}>See what is wrong and what to do</Link></>}>
      {words && (
        <div className="in-page">
          <article className={`in-main is-${words.tone}`}>
            <Headline words={words} note={!canRun(monitor) ? endedNote(monitor) : null}>Uptime<a href={monitor.targetUrl} target="_blank" rel="noopener noreferrer">{shortUrl(monitor.targetUrl)}<ArrowUpRight size={13} /></a></Headline>
            {latest && <DayStrip days={days} />}
            {latest && (
              <section className="ny-do">
                <h2>How fast it answers</h2>
                {answerNote(points, monitor.latencyThresholdMs) && <p className="ov-say">{answerNote(points, monitor.latencyThresholdMs)}</p>}
                <AnswerTimes points={points} limitMs={monitor.latencyThresholdMs} />
              </section>
            )}
            {incidents.length > 0 && (
              <section className="ny-do">
                <h2>Outages</h2>
                <ul className="ov-rows">
                  {incidents.slice(0, 6).map((incident) => {
                    const row = outageRow(incident, live.now);
                    return <li key={incident.startSequence}><Link to={incidentPath(id, incident.startSequence)}><b>{row.title}</b><span>{row.text}</span><time>{row.when}</time></Link></li>;
                  })}
                </ul>
                {incidents.length > 6 && <p className="ny-aside"><Link to={`/client/uptime-monitors/${id}/history`}>Show all {incidents.length} outages</Link></p>}
              </section>
            )}
          </article>
          <aside className="in-side" aria-label="Facts">
            {shares.length > 0 && <dl className="ov-shares">{shares.map(([label, share]) => <div key={label}><dt>{label}</dt><dd>{percent(share.percent)}<small>of {plural(share.checks, "check")} worked</small></dd></div>)}</dl>}
            <dl className="ov-facts">
              {worst && <div><dt>Weakest hour</dt><dd>{`${String(worst.hour).padStart(2, "0")}:00 to ${String((worst.hour + 1) % 24).padStart(2, "0")}:00`}<small>{worst.down} of {plural(worst.measured, "check")} failed, in your local time</small></dd></div>}
              <div><dt>Checked from</dt><dd>{monitor.targetRegion === "Cloud" ? "NetShare Cloud" : monitor.targetRegion}<small>every {plural(monitor.intervalMinutes, "minute")}</small></dd></div>
              {canRun(monitor) && <div><dt>Checks left</dt><dd>{Math.min(monitor.maxRuns - monitor.scheduledRuns, Math.floor(monitor.availableCredits / Math.max(1, monitor.perRunCredits))).toLocaleString("en-US")}</dd></div>}
            </dl>
          </aside>
        </div>
      )}
    </MonitorFrame>
  );
}
