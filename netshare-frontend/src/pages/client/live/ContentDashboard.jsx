import { useMemo, useState } from "react";
import { formatBytes } from "../../../components/client/results/helpers";
import { formatImportanceBadge } from "../contentChangeMonitorView";
import { CheckLog, Empty, Panel, Stats } from "./LiveParts";
import { ago, AXIS_PAIR_PX, clock, span } from "./format";
import useWidth from "./useWidth";
import { buildTremors, changeHotspots, changeRhythm, changeStats, keywordHits, redline } from "./liveInsights";

/* ── Seismograph ── */

const H = 210;
const MID = 92;
const REACH = 68;

const KIND_TEXT = { quiet: "No change", first: "First snapshot", failed: "Could not read the page" };

/** Every check is a tick. An edit shakes the needle: added lines go up, removed lines go down. */
export function Seismograph({ runs, live, selected, onSelect }) {
  const [ref, width] = useWidth();
  const [picked, setPicked] = useState(null);
  const tremors = useMemo(() => buildTremors(runs, Math.max(14, Math.floor((width - 70) / 12))), [runs, width]);
  if (!tremors.length) return <div ref={ref}><Empty>The needle starts moving when the first check finishes.</Empty></div>;

  const left = 34;
  const tail = 22;
  const slot = Math.min(30, (width - left - tail) / tremors.length);
  const start = width - tail - slot * tremors.length;
  const max = Math.max(1, ...tremors.flatMap((t) => [t.added, t.removed]));
  const size = (n) => (n ? Math.max(5, (n / max) * REACH) : 0);
  const bar = Math.min(10, slot * 0.6);
  const index = picked == null ? -1 : tremors.findIndex((t) => t.id === picked);
  const active = index >= 0 ? tremors[index] : null;
  const last = tremors[tremors.length - 1];

  const onKeyDown = (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (move) {
      e.preventDefault();
      setPicked(tremors[Math.min(tremors.length - 1, Math.max(0, (index < 0 ? tremors.length : index) + move))].id);
    } else if (e.key === "Enter" && active?.kind === "changed") onSelect(active.id);
  };

  return (
    <div ref={ref} className="lv-plot">
      <svg width={width} height={H} role="group" tabIndex={0} onKeyDown={onKeyDown} onBlur={() => setPicked(null)} onPointerLeave={() => setPicked(null)}
        aria-label={`${tremors.length} checks, ${tremors.filter((t) => t.kind === "changed").length} with a change. Use the arrow keys to read each check and Enter to open a change.`}>
        <text className="lv-axis" x={left - 8} y={MID - REACH + 4} textAnchor="end">+{max}</text>
        <text className="lv-axis" x={left - 8} y={MID + REACH + 4} textAnchor="end">−{max}</text>
        <line className="lv-grid-line" x1={left} x2={width} y1={MID - REACH} y2={MID - REACH} />
        <line className="lv-grid-line" x1={left} x2={width} y1={MID + REACH} y2={MID + REACH} />
        <line className="lv-flat" x1={left} x2={width - tail} y1={MID} y2={MID} />
        {tremors.map((t, i) => {
          const x = start + (i + 0.5) * slot;
          const cls = `lv-tremor is-${t.kind}${t.id === selected ? " is-selected" : ""}${t.id === picked ? " is-picked" : ""}${i === tremors.length - 1 && live.isLive ? " is-new" : ""}`;
          return (
            <g key={t.id} className={cls}>
              {t.id === selected && <rect className="lv-tremor-band" x={x - slot / 2} y={MID - REACH - 12} width={slot} height={REACH * 2 + 24} rx="4" />}
              {t.kind === "changed" ? (
                <>
                  {t.added > 0 && <rect className="is-added" x={x - bar / 2} y={MID - 1 - size(t.added)} width={bar} height={size(t.added)} rx="2" />}
                  {t.removed > 0 && <rect className="is-removed" x={x - bar / 2} y={MID + 1} width={bar} height={size(t.removed)} rx="2" />}
                  {["high", "critical"].includes(t.importance) && <path className="lv-flag" d={`M${x} ${MID - size(t.added) - 14}l5 7h-10z`} />}
                </>
              ) : t.kind === "failed" ? (
                <text className="lv-tremor-x" x={x} y={MID + 4} textAnchor="middle">✕</text>
              ) : (
                <line className="lv-tick" x1={x} x2={x} y1={MID - 4} y2={MID + 4} />
              )}
              <rect className="lv-hit" x={x - slot / 2} y={0} width={slot} height={H - 26} style={t.kind === "changed" ? { cursor: "pointer" } : undefined}
                onPointerEnter={() => setPicked(t.id)} onClick={() => t.kind === "changed" && onSelect(t.id)} />
            </g>
          );
        })}
        <circle className={`lv-head-dot is-neutral${live.isLive ? " is-live" : ""}`} cx={width - tail + 6} cy={MID} r="5" />
        {width - Math.max(left, start) >= AXIS_PAIR_PX && <text className="lv-axis" x={Math.max(left, start)} y={H - 8}>{clock(tremors[0].at)}</text>}
        <text className="lv-axis" x={width - 2} y={H - 8} textAnchor="end">{clock(last.at)}</text>
      </svg>
      {active && (
        <div className="lv-tip" style={{ left: Math.min(width - 120, Math.max(120, start + (index + 0.5) * slot)) }}>
          <b>{active.kind === "changed" ? `+${active.added} / −${active.removed} lines` : KIND_TEXT[active.kind]}</b>
          <span>{clock(active.at)} · check {active.id}</span>
          {active.headline && (active.kind !== "quiet" || active.noise) && <span>{active.headline}</span>}
          {active.kind === "changed" && active.id !== selected && <em>Click to read this change</em>}
        </div>
      )}
      <ul className="lv-key">
        <li><i className="is-good" />Lines added</li>
        <li><i className="is-bad" />Lines removed</li>
        <li><i className="is-tick" />No change</li>
        {tremors.some((t) => ["high", "critical"].includes(t.importance)) && <li><i className="is-flag" />Important</li>}
        {tremors.some((t) => t.kind === "failed") && <li>✕ Could not read the page</li>}
      </ul>
    </div>
  );
}

/* ── Redline ── */

const readable = (text) => String(text || "").replace(/^# /gm, "");

export function Redline({ run, isLatest, now }) {
  const [all, setAll] = useState(false);
  const hunks = Array.isArray(run.diffHunks) ? run.diffHunks : [];
  const badge = formatImportanceBadge(run.changeImportance);
  const at = run.completedAt || run.scheduledAt;
  const shown = all ? hunks : hunks.slice(0, 4);
  return (
    <>
      <p className="lv-redline-lead">{run.headline || run.meaningfulSummary || "The page text changed"}</p>
      <p className="lv-redline-meta">
        {badge && <span className={`lv-tag is-${badge.tone}`}>{badge.label}</span>}
        {isLatest ? "Latest change" : `Check ${run.sequence}`} · {ago(now - new Date(at).getTime())}
      </p>
      {hunks.length === 0 ? <Empty>No line-by-line text was stored for this change.</Empty> : (
        <ol className="lv-redline">
          {shown.map((hunk, i) => (
            <li key={i}>
              <small>{hunk.section || "Top of the page"}</small>
              <p>
                {redline(hunk.before, hunk.after).map((part, k) => part.type === "removed" ? <del key={k}>{part.text}</del>
                  : part.type === "added" ? <ins key={k}>{part.text}</ins> : <span key={k}>{part.text}</span>)}
              </p>
            </li>
          ))}
        </ol>
      )}
      {hunks.length > 4 && <button type="button" className="lv-link" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${hunks.length} edits`}</button>}
      {run.recommendedAction && <p className="lv-next"><b>Do next</b>{run.recommendedAction}</p>}
    </>
  );
}

/* ── Rhythm ── */

export function RhythmGrid({ runs }) {
  const data = useMemo(() => changeRhythm(runs), [runs]);
  return (
    <>
      <table className="lv-rhythm">
        <caption className="ns-sig-sr">Changes by weekday and time of day</caption>
        <thead><tr><td />{data.rows[0].cells.map((c) => <th key={c.block} scope="col">{String(c.block * 4).padStart(2, "0")}</th>)}</tr></thead>
        <tbody>
          {data.rows.map((row) => (
            <tr key={row.day}>
              <th scope="row">{row.day}</th>
              {row.cells.map((c) => {
                const text = c.checks ? `${c.label}: ${c.changes} change${c.changes === 1 ? "" : "s"} in ${c.checks} check${c.checks === 1 ? "" : "s"}` : `${c.label}: not checked yet`;
                return (
                  <td key={c.block} title={text} className={c.checks ? undefined : "is-unseen"}>
                    <span style={c.changes ? { "--lv-heat": `${25 + (c.changes / data.max) * 75}%` } : undefined} className={c.changes ? "is-hot" : undefined}>
                      <span className="ns-sig-sr">{text}</span>
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="lv-say">
        {data.peak ? <>This page is edited most on <b>{data.peak.label}</b>.</>
          : data.total ? `${data.total} change${data.total === 1 ? "" : "s"} so far, not enough to name a pattern.`
            : "Darker means more changes. Dashed means not checked yet."}
      </p>
    </>
  );
}

/* ── Dashboard ── */

export default function ContentDashboard({ monitor, runs, live }) {
  const { now } = live;
  const [chosen, setChosen] = useState(null);
  const changed = useMemo(() => runs.filter((r) => r.status === "changed").sort((a, b) => b.sequence - a.sequence), [runs]);
  const latest = changed[0] || null;
  const shown = changed.find((r) => r.sequence === chosen) || latest;
  const stats = useMemo(() => changeStats(runs, now), [runs, now]);
  const hotspots = useMemo(() => changeHotspots(runs), [runs]);
  const words = useMemo(() => keywordHits(monitor.watchKeywords, runs), [monitor.watchKeywords, runs]);
  const snapshot = useMemo(() => {
    const run = [...runs].sort((a, b) => b.sequence - a.sequence).find((r) => String(r.normalizedPreview || r.contentPreview || "").trim());
    return run ? { at: run.completedAt, lines: readable(run.normalizedPreview || run.contentPreview).split(/\r?\n/).filter((l) => l.trim()).slice(0, 9) } : null;
  }, [runs]);
  const failure = [...runs].sort((a, b) => b.sequence - a.sequence).find((r) => !["queued", "running"].includes(r.status));
  const log = useMemo(() => buildTremors(runs, 6).reverse().map((t) => ({
    id: t.id, at: t.at, tone: t.kind === "failed" ? "bad" : t.kind === "quiet" ? null : "good",
    title: t.kind === "changed" ? `+${t.added} / −${t.removed} lines` : KIND_TEXT[t.kind],
    value: t.sizeBytes == null ? "" : formatBytes(t.sizeBytes),
    note: t.kind === "failed" || t.noise ? t.headline : null,
  })), [runs]);
  const noisy = useMemo(() => buildTremors(runs, 500).filter((t) => t.noise).length, [runs]);
  const maxHits = Math.max(1, ...hotspots.map((h) => h.changes));

  const title = !stats.checks ? "Waiting for the first snapshot"
    : stats.quietChecks > 0 ? `Quiet for ${stats.quietChecks} check${stats.quietChecks === 1 ? "" : "s"}`
      : latest ? "The page just changed" : "First snapshot saved";

  return (
    <>
      <Panel span={12} className="lv-hero" title={title} meta="each tick is one check">
        {failure?.status === "failed" && <p className="lv-alert">The last check could not read the page. {failure.failure ? `${failure.failure.message} ${failure.failure.suggestedAction || ""}` : ""}</p>}
        <Seismograph runs={runs} live={live} selected={shown?.sequence ?? null} onSelect={setChosen} />
        {noisy > 0 && <p className="lv-say">In {noisy} check{noisy === 1 ? "" : "s"} only dates, counters, spacing or the order of lines moved. That is not counted as a change.</p>}
      </Panel>

      <Panel span={7} title="What changed" meta={changed.length > 1 ? "pick another change on the trace" : null}>
        {shown ? <Redline key={shown.sequence} run={shown} isLatest={shown === latest} now={now} /> : snapshot ? (
          <>
            <p className="lv-say">No edit has been found yet. This is the text NetShare compares against, saved {clock(snapshot.at)}.</p>
            <div className="lv-paper">{snapshot.lines.map((line, i) => <p key={i}>{line}</p>)}</div>
          </>
        ) : <Empty>Edits appear here word by word after the second check.</Empty>}
      </Panel>

      <Panel span={5} title="When it changes" meta="your local time">
        <RhythmGrid runs={runs} />
      </Panel>

      <Panel span={12} className="lv-flush">
        <Stats items={[
          { label: "Changes found", value: stats.changes, note: `in ${stats.checks} check${stats.checks === 1 ? "" : "s"}` },
          { label: "Checks with a change", value: stats.ratePercent == null ? "—" : `${Math.round(stats.ratePercent)}%` },
          { label: "Usual gap between changes", value: stats.averageGapMs == null ? "—" : span(stats.averageGapMs) },
          { label: "Last change", value: stats.lastChangeAgoMs == null ? "None yet" : ago(stats.lastChangeAgoMs) },
          { label: "Page size", value: stats.sizeNow == null ? "—" : formatBytes(stats.sizeNow), note: stats.sizeDelta ? `${stats.sizeDelta > 0 ? "+" : "−"}${formatBytes(Math.abs(stats.sizeDelta))} since the first check` : null },
        ]} />
      </Panel>

      <Panel span={7} title={hotspots.length ? "Sections that change most" : "Latest checks"} meta={hotspots.length ? "checks with an edit" : null}>
        {hotspots.length === 0 ? (log.length ? <CheckLog rows={log} /> : <Empty>Each check is listed here with what it found.</Empty>) : (
          <ul className="lv-spots">
            {hotspots.map((spot) => (
              <li key={spot.name}>
                <span>{spot.name}<small>last edit {ago(now - new Date(spot.lastAt).getTime())}</small></span>
                <span className="lv-phase-track"><i style={{ width: `${(spot.changes / maxHits) * 100}%` }} /></span>
                <b>{spot.changes}</b>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel span={5} title="Words you watch" meta={words.length ? "exact word inside an edit" : null}>
        {words.length === 0 ? <Empty>No words were set for this monitor. Add words such as &quot;price&quot; or &quot;sold out&quot; when you create one, and each hit is counted here.</Empty> : (
          <ul className="lv-words">
            {words.map((w) => (
              <li key={w.word} className={w.hits ? "is-hit" : undefined}>
                <b>{w.word}</b><span>{w.hits ? `${w.hits} time${w.hits === 1 ? "" : "s"} · ${ago(now - new Date(w.lastAt).getTime())}` : "not seen yet"}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
