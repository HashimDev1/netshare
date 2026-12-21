import { Link } from "react-router-dom";
import { toneStyle } from "../../../components/client/results/tones";
import { ago, clock } from "./format";
import "../../../components/client/results/signature/signature.css";
import "./live.css";

/** Page frame of a live dashboard: title row, live bar, panels. */
export function LiveShell({ eyebrow = [], title, actions, bar, children, footnote = null }) {
  return (
    <article className="lv-shell">
      <header className="ns-sig-head lv-head">
        <div className="ns-sig-head-text">
          <p className="ns-sig-eyebrow">{eyebrow.filter(Boolean).join(" · ")}</p>
          <h1 className="ns-sig-title" title={typeof title === "string" ? title : undefined}>{title}</h1>
        </div>
        <div className="ns-sig-actions">{actions}</div>
      </header>
      {bar}
      <div className="lv-grid">{children}</div>
      {footnote && <p className="ns-sig-footnote">{footnote}</p>}
    </article>
  );
}

const PILL = {
  running: "Checking", queued: "Checking", due: "Live", waiting: "Live", paused: "Paused", ended: "Stopped",
};

/**
 * The live bar: is this page current, when is the next check, and what is happening right now.
 * `restartTo` is offered when monitoring has ended, because the numbers below no longer describe today.
 */
export function LiveBar({ live, lastCheckedAt, lastLabel = "Last check", restartTo = null }) {
  const busy = live.state === "running" || live.state === "queued";
  const where = live.source === "cloud" ? "from NetShare Cloud" : live.source === "node" ? "on a phone in your region" : "";
  const label = busy && where ? `${live.label} ${where}` : live.label;
  return (
    <section className={`lv-bar is-${live.state}`} aria-label="Live status">
      <span className="lv-bar-pill"><i aria-hidden="true" />{PILL[live.state]}</span>
      {/* The countdown changes every second, so only the check itself is announced. */}
      <strong className="lv-bar-label" role={busy ? "status" : undefined}>{label}</strong>
      <span className="lv-bar-track" aria-hidden="true">
        <span className={busy ? "is-busy" : undefined} style={busy ? undefined : { width: `${live.progress ?? 0}%` }} />
      </span>
      <span className="lv-bar-last">
        {lastCheckedAt ? <>{lastLabel} <b>{ago(live.now - new Date(lastCheckedAt).getTime())}</b></> : "No check has finished yet"}
        {live.isLive && !live.connected && <em> · reconnecting, updates every 20 s</em>}
      </span>
      {live.state === "ended" && restartTo && <Link className="ps-btn-white lv-bar-restart" to={restartTo}>Watch it again</Link>}
    </section>
  );
}

/** The latest checks in words. Rows: { id, at, tone, title, value, note }. */
export function CheckLog({ rows }) {
  return (
    <ol className="lv-log">
      {rows.map((row) => (
        <li key={row.id} className={row.tone ? `is-${row.tone}` : undefined}>
          <time>{clock(row.at)}</time><b>{row.title}</b><span>{row.value}</span>
          {row.note && <small>{row.note}</small>}
        </li>
      ))}
    </ol>
  );
}

export function Panel({ title, meta = null, span = 4, tone = null, className = "", children, actions = null }) {
  return (
    <section className={`lv-panel lv-span-${span} ${className}`} style={tone ? toneStyle(tone) : undefined} aria-label={title}>
      {(title || meta || actions) && (
        <div className="lv-panel-head">
          <h2>{title}</h2>
          {meta && <span>{meta}</span>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stats({ items }) {
  return (
    <dl className="lv-stats">
      {items.map(({ label, value, note, tone }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className={tone ? `is-${tone}` : undefined}>{value ?? "—"}</dd>
          {note && <small>{note}</small>}
        </div>
      ))}
    </dl>
  );
}

export function Empty({ children }) {
  return <p className="lv-empty">{children}</p>;
}

/** Choice of a few views, e.g. a time window. */
export function Segmented({ label, options, value, onChange }) {
  return (
    <div className="lv-seg" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" aria-pressed={option.id === value} onClick={() => onChange(option.id)}>{option.label}</button>
      ))}
    </div>
  );
}
