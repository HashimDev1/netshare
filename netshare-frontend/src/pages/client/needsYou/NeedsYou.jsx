import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, Check, ChevronDown, Clock, Copy, LoaderCircle } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import ClientLayout from "../../../layouts/ClientLayout";
import { useSocket } from "../../../context/socketState";
import { ago, clock } from "../live/format";
import { formatCountdown } from "../live/liveInsights";
import DecisionEvidence from "./DecisionEvidence";
import { describeItem, doneNote, hostReport, laterOptions, monitorPath, nameOf, shortUrl } from "./decisionView";
import { setDecisionCount } from "./useDecisionCount";
import "./NeedsYou.css";

const EMPTY = { open: [], waiting: [], later: [], done: [], watching: { monitors: 0, nextCheckAt: null } };
const timeOf = (value) => new Date(value ?? NaN).getTime();

const nextText = (at, now) => (timeOf(at) > now ? `Next check in ${formatCountdown(timeOf(at) - now)}` : "Next check is due");

function Row({ item, group, now, selected, onPick }) {
  const words = describeItem(item, now);
  const note = group === "waiting" ? (item.checking ? "Checking now" : nextText(item.nextCheckAt, now))
    : group === "later" ? `Back ${clock(item.until)}`
      : group === "done" ? doneNote(item, now)
        : words.context ? `${words.context} · ${ago(now - timeOf(item.at))}` : words.label;
  return (
    <li>
      <button type="button" className={`ny-row is-${group === "done" ? "done" : words.tone}`} aria-current={selected ? "true" : undefined} onClick={onPick}>
        <i aria-hidden="true">{group === "done" && <Check size={12} strokeWidth={3} />}</i>
        <span><b>{words.title}</b><small>{note}</small></span>
      </button>
    </li>
  );
}

function RemindMenu({ onChoose, disabled }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (event.type === "keydown" ? event.key === "Escape" : !box.current?.contains(event.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  return (
    <div className="ny-remind" ref={box}>
      <button type="button" className="ps-btn-dark" aria-expanded={open} disabled={disabled} onClick={() => setOpen((was) => !was)}><Clock size={15} />Remind me<ChevronDown size={14} /></button>
      {open && (
        <ul>
          {laterOptions().map((option) => <li key={option.id}><button type="button" onClick={() => { setOpen(false); onChoose(option.until); }}>{option.label}</button></li>)}
        </ul>
      )}
    </div>
  );
}

function CopyReport({ item }) {
  const [state, setState] = useState("idle");
  const text = hostReport(item);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setState("copied"); }
    catch { setState("failed"); }
  };
  return (
    <details className="ny-report">
      <summary>Message for your hosting company</summary>
      <pre>{text}</pre>
      <button type="button" className="ps-btn-dark" onClick={copy}><Copy size={14} />{state === "copied" ? "Copied" : "Copy message"}</button>
      {state === "failed" && <small role="status">Your browser didn't allow copying. Select the text instead.</small>}
    </details>
  );
}

function Detail({ item, group, now, busy, onDecide, onBack }) {
  const words = describeItem(item, now);
  const history = item.monitorId && <Link className="ny-link" to={monitorPath(item.monitorKind, item.monitorId)}>Full history<ArrowUpRight size={14} /></Link>;
  return (
    <article className={`ny-detail is-${words.tone}`} aria-labelledby="ny-title">
      <div className="ny-scroll">
        <button type="button" className="ny-back" onClick={onBack}><ArrowLeft size={16} />All items</button>
        <p className="ny-eyebrow"><span className="ny-tag">{words.label}</span>{words.service}{item.url && <a href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${shortUrl(item.url)} in a new tab`}>{shortUrl(item.url)}<ArrowUpRight size={13} /></a>}</p>
        <h1 id="ny-title">{words.title}</h1>
        {words.lead && <p className="ny-lead">{words.lead}</p>}
        {words.notice && group === "open" && <p className="ny-notice">{words.notice}</p>}
        <DecisionEvidence item={item} now={now} />
        {(words.steps || words.advice) && (
          <section className="ny-do" aria-label="What to do">
            <h2>What to do</h2>
            {words.advice && <p>{words.advice}</p>}
            {words.steps && <ol>{words.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
          </section>
        )}
        {words.canReport && <CopyReport key={item.id} item={item} />}
        {history}
      </div>
      <footer className="ny-actions">
        {group === "open" && (
          <>
            <button type="button" className="ps-btn-white" disabled={busy} onClick={() => onDecide(item, "done")}>{busy ? <LoaderCircle className="ny-spin" size={15} /> : <Check size={15} />}{words.primary}</button>
            <RemindMenu disabled={busy} onChoose={(until) => onDecide(item, "later", until)} />
          </>
        )}
        {group === "waiting" && <p role="status">{item.checking ? <><LoaderCircle className="ny-spin" size={15} />Checking now to see if it works</> : <>{nextText(item.nextCheckAt, now)}. It shows whether the fix worked.</>}</p>}
        {group === "later" && <p>You see this again {clock(item.until)}.</p>}
        {group === "done" && <p>{doneNote(item, now)}</p>}
        {group !== "open" && <button type="button" className="ps-btn-dark" disabled={busy} onClick={() => onDecide(item, "reopen")}>Move back to my list</button>}
        {history}
      </footer>
    </article>
  );
}

const GROUPS = [["open", "To decide"], ["waiting", "Waiting for a check"], ["later", "Later"], ["done", "Done in the last 24 hours"]];

export default function NeedsYou() {
  const { socket, connected } = useSocket() || {};
  const [params, setParams] = useSearchParams();
  const [board, setBoard] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    try {
      const { data } = await axiosInstance.get("/monitor-decisions");
      if (id !== request.current) return null;
      const next = { ...EMPTY, ...data };
      setBoard(next);
      setNow(Date.now());
      setError("");
      setDecisionCount(next.open.length);
      return next;
    } catch (err) {
      if (id === request.current) setError(err.response?.data?.message || "Your list could not be loaded. Check your connection.");
      return null;
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);

  useEffect(() => {
    if (!socket) return undefined;
    // One check sends several events, so they share one request.
    let timer = null;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(load, 400); };
    const events = ["monitor:updated", "decisions:updated", "connect"];
    events.forEach((name) => socket.on(name, refresh));
    return () => { clearTimeout(timer); events.forEach((name) => socket.off(name, refresh)); };
  }, [socket, load]);

  const waiting = board?.waiting.length || 0;
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) void load(); }, waiting ? 10_000 : connected ? 120_000 : 20_000);
    return () => clearInterval(timer);
  }, [waiting, connected, load]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  const entries = useMemo(() => GROUPS.flatMap(([group]) => (board?.[group] || []).map((item) => ({ item, group }))), [board]);
  const asked = params.get("item");
  const picked = entries.find((entry) => entry.item.id === asked);
  // On a wide screen the first open item is always ready to read; a phone starts with the list.
  const shown = picked || entries.find((entry) => entry.group === "open") || null;
  const pick = (id) => { setMessage(""); setParams(id ? { item: id } : {}, { replace: Boolean(asked && id) }); };

  const decide = async (item, action, until) => {
    setBusy(true);
    setMessage("");
    try {
      const { data } = await axiosInstance.post("/monitor-decisions", { itemId: item.id, action, ...(until ? { until } : {}) });
      const next = await load();
      const proof = ["uptime_down", "uptime_slow"].includes(item.kind);
      setMessage(action === "reopen" ? `${nameOfItem(item)} is back on your list.`
        : action === "later" ? `You see it again ${clock(until)}.`
          : proof ? (data.checksStarted ? "Checking the website now." : "The next check shows whether it works.") : "Done.");
      // Stay with an item that is being proven or was brought back; otherwise move on to the next decision.
      const follow = action === "reopen" || (action === "done" && proof);
      setParams(follow ? { item: item.id } : asked && window.matchMedia("(min-width: 900px)").matches && next?.open[0] ? { item: next.open[0].id } : {}, { replace: true });
    } catch (err) {
      setMessage(err.response?.data?.message || "That didn't work. Try again.");
      void load();
    } finally { setBusy(false); }
  };

  const open = board?.open.length || 0;
  const watching = board?.watching || EMPTY.watching;
  return (
    <ClientLayout pageTitle="Needs you" pageSubtitle="Overview" fullBleed>
      <div className={`ny ${picked ? "has-item" : ""}`}>
        <p className="ny-toast" role="status">{message}</p>
        <div className="ny-list">
          <header>
            <h2>{!board ? "Loading your list" : open ? `${open} ${open === 1 ? "result needs" : "results need"} a decision` : "Nothing needs you"}</h2>
            {board && <p>{watching.monitors ? `${watching.monitors} ${watching.monitors === 1 ? "monitor is" : "monitors are"} running. ${nextText(watching.nextCheckAt, now)}.` : "No monitor is running."}</p>}
          </header>
          {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
          {GROUPS.map(([group, label]) => (board?.[group]?.length ? (
            <section key={group} aria-label={label}>
              <h3>{label}</h3>
              <ul>{board[group].map((item) => <Row key={item.id} item={item} group={group} now={now} selected={shown?.item === item} onPick={() => pick(item.id)} />)}</ul>
            </section>
          ) : null))}
        </div>
        <div className="ny-main">
          {shown ? <Detail key={shown.item.id} item={shown.item} group={shown.group} now={now} busy={busy} onDecide={decide} onBack={() => pick(null)} />
            : board && (
              <div className="ny-clear">
                <i aria-hidden="true"><Check size={22} /></i>
                <h1>{watching.monitors ? "You're all caught up" : "Start your first monitor"}</h1>
                <p>{watching.monitors ? "NetShare keeps checking. Outages, price moves and important page changes show up here." : "NetShare then tells you here when a website goes down, a price moves or a page changes."}</p>
                {!watching.monitors && <div><Link className="ps-btn-white" to="/client/uptime-monitors/new">Watch a website</Link><Link className="ps-btn-dark" to="/client/ecommerce-monitors/new">Watch a price</Link></div>}
              </div>
            )}
        </div>
      </div>
    </ClientLayout>
  );
}

function nameOfItem(item) { return item.url ? nameOf(item) : "This"; }
