import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, Check, LoaderCircle } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import ClientLayout from "../../../layouts/ClientLayout";
import { useSocket } from "../../../context/socketState";
import { formatCountdown } from "../live/liveInsights";
import { Redlined } from "../needsYou/DecisionEvidence";
import { CopyReport } from "../needsYou/DecisionParts";
import { monitorPath, nameOf, shortUrl } from "../needsYou/decisionView";
import PriceMeaning from "./PriceMeaning";
import { changeSummary, closingNote, describeChange, editsBySection, groupChanges, newerPrices, percentText } from "./changeReviewView";
import "../needsYou/NeedsYou.css";
import "./ChangeReview.css";

const timeOf = (value) => new Date(value ?? NaN).getTime();

function Row({ change, now, selected, onPick }) {
  const words = describeChange(change, now);
  const done = change.state === "reviewed";
  return (
    <li>
      <button type="button" className={`ny-row is-${done ? "done" : words.tone}`} aria-current={selected ? "true" : undefined} onClick={onPick}>
        <i aria-hidden="true">{done && <Check size={12} strokeWidth={3} />}</i>
        <span><b>{words.title}</b><small>{words.note}</small></span>
      </button>
    </li>
  );
}

function Prices({ prices }) {
  // One price is already in the title.
  if (prices.length < 2) return null;
  return (
    <table className="ny-table">
      <thead><tr><th scope="col">Price</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
      <tbody>{prices.map((price, index) => <tr key={index}><th scope="row">{price.item || "In a sentence"}</th><td>{price.fromText}</td><td><b>{price.toText}</b><small>{percentText(price)}</small></td></tr>)}</tbody>
    </table>
  );
}

function Edits({ change, mutedSections, busy, onMute }) {
  if (!change.edits.length) return <p className="ny-aside">No line-by-line text was stored for this change.</p>;
  return (
    <div className="ny-edits">
      {editsBySection(change.edits).map(({ section, edits }) => {
        const muted = mutedSections.includes(section);
        return (
          <div key={section || ""}>
            <div className="cr-section">
              <small>{section || "Top of the page"}</small>
              {section && <button type="button" disabled={busy} onClick={() => onMute(section, !muted)} aria-label={`${muted ? "Unmute" : "Mute"} the section ${section}`}>{muted ? "Unmute" : "Mute this section"}</button>}
            </div>
            {edits.map((edit, index) => <Redlined key={index} edit={edit} />)}
          </div>
        );
      })}
      {change.moreEdits > 0 && <small>{change.moreEdits} more {change.moreEdits === 1 ? "edit" : "edits"} in the full history</small>}
    </div>
  );
}

function Detail({ change, changes, monitor, now, busy, onReview, onMute, onBack }) {
  const words = describeChange(change, now);
  const waiting = change.state === "review";
  const newer = newerPrices(change, changes);
  const history = <Link className="ny-link" to={monitorPath("content_change", monitor.id)}>Full history<ArrowUpRight size={14} /></Link>;
  return (
    <article className={`ny-detail is-${words.tone}`} aria-labelledby="cr-title">
      <div className="ny-scroll">
        <button type="button" className="ny-back" onClick={onBack}><ArrowLeft size={16} />All changes</button>
        <p className="ny-eyebrow"><span className="ny-tag">{words.label}</span><a href={monitor.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${shortUrl(monitor.url)} in a new tab`}>{shortUrl(monitor.url)}<ArrowUpRight size={13} /></a></p>
        <h1 id="cr-title">{words.title}</h1>
        <p className="ny-lead">{words.lead}</p>
        {newer.length > 0 && <p className="ny-notice">{newer.join(" ")}</p>}
        <Prices prices={change.prices} />
        <Edits change={change} mutedSections={monitor.mutedSections} busy={busy} onMute={onMute} />
        {change.prices.length > 0 && <PriceMeaning prices={change.prices} monitorId={monitor.id} goal={monitor.goal} />}
        {change.suggestion && <section className="ny-do"><h2>What to do</h2><p>{change.suggestion}</p></section>}
        <CopyReport title="Share with a colleague" text={changeSummary(change, monitor)} />
        {history}
      </div>
      <footer className="ny-actions">
        {waiting ? <button type="button" className="ps-btn-white" disabled={busy} onClick={() => onReview({ sequence: change.sequence })}>{busy ? <LoaderCircle className="ny-spin" size={15} /> : <Check size={15} />}Mark as reviewed</button>
          : <p>{closingNote(change)}</p>}
        {change.state === "reviewed" && <button type="button" className="ps-btn-dark" disabled={busy} onClick={() => onReview({ sequence: change.sequence, reviewed: false })}>Move back to review</button>}
        {history}
      </footer>
    </article>
  );
}

export default function ChangeReview() {
  const { id } = useParams();
  const { socket, isConnected: connected } = useSocket() || {};
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const res = await axiosInstance.get(`/content-change-monitors/${id}/review`);
      if (mine !== request.current) return;
      setData(res.data);
      setNow(Date.now());
      setError("");
    } catch (err) {
      if (mine === request.current) setError(err.response?.status === 404 ? "This monitor doesn't exist, or it was deleted." : err.response?.data?.message || "The changes could not be loaded. Check your connection.");
    }
  }, [id]);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);
  useEffect(() => {
    if (!socket) return undefined;
    let timer = null;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(load, 400); };
    const events = ["monitor:updated", "decisions:updated", "connect"];
    events.forEach((name) => socket.on(name, refresh));
    return () => { clearTimeout(timer); events.forEach((name) => socket.off(name, refresh)); };
  }, [socket, load]);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => { if (!document.hidden) void load(); }, connected ? 120_000 : 20_000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [connected, load]);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  const monitor = data?.monitor;
  const changes = data?.changes || [];
  const waiting = changes.filter((change) => change.state === "review");
  const asked = Number(params.get("change")) || null;
  const picked = changes.find((change) => change.sequence === asked);
  // On a wide screen one change is always ready to read; a phone starts with the list.
  const shown = picked || waiting[0] || changes[0] || null;
  const show = (sequence, options) => setParams(sequence ? { change: sequence } : {}, options);
  const pick = (sequence) => { setMessage(""); show(sequence, { replace: Boolean(asked && sequence) }); };

  const act = async (work, done) => {
    setBusy(true);
    setMessage("");
    try {
      const { data: next } = await work();
      // An answer that is still on its way is older than this one.
      request.current += 1;
      setData(next);
      done(next);
    } catch (err) {
      setMessage(err.response?.data?.message || "That didn't work. Try again.");
      void load();
    } finally { setBusy(false); }
  };
  const review = (body) => act(() => axiosInstance.post(`/content-change-monitors/${id}/review`, body), (next) => {
    const left = next.changes.filter((change) => change.state === "review");
    setMessage(body.reviewed === false ? (left.some((change) => change.sequence === body.sequence) ? "It is back in your list." : "It is no longer marked as reviewed.") : left.length ? `Reviewed. ${left.length} left.` : "All changes are reviewed.");
    if (body.reviewed !== false) show(picked && window.matchMedia("(min-width: 900px)").matches ? (left[0] || shown).sequence : null, { replace: true });
  });
  const mute = (section, muted) => act(() => axiosInstance.put(`/content-change-monitors/${id}/muted-sections`, { section, muted }),
    () => setMessage(muted ? `You won't be told about changes that are only in "${section}".` : `"${section}" is watched again.`));

  const next = monitor?.nextRunAt ? (timeOf(monitor.nextRunAt) > now ? `Next check in ${formatCountdown(timeOf(monitor.nextRunAt) - now)}.` : "Next check is due.") : "This monitor is not checking now.";
  const { checks = 0, quietChecks = 0 } = data?.counts || {};
  return (
    <ClientLayout pageTitle="Review changes" pageSubtitle="Content monitors" fullBleed>
      <div className={`cr ny ${picked ? "has-item" : ""}`}>
        <p className="ny-toast" role="status">{message}</p>
        <div className="ny-list">
          <header>
            <Link className="cr-back" to={monitorPath("content_change", id)}><ArrowLeft size={15} />{monitor ? nameOf(monitor) : "Monitor"}</Link>
            {data && <h2>{waiting.length ? `${waiting.length} ${waiting.length === 1 ? "change" : "changes"} to review` : "Nothing to review"}</h2>}
            {data && <p>{next}</p>}
            {!data && !error && <h2>Loading the changes</h2>}
          </header>
          {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
          {data && asked && !picked && <p className="ny-error">The change you opened is too old for this list. You find it in the <Link to={monitorPath("content_change", id)}>full history</Link>.</p>}
          {groupChanges(changes).map((group) => (
            <section key={group.id} aria-label={group.label}>
              <h3>{group.label}{group.id === "review" && waiting.length > 1 && <button type="button" disabled={busy} onClick={() => review({ sequence: Math.max(...waiting.map((change) => change.sequence)), older: true })}>Mark all as reviewed</button>}</h3>
              <ul>{group.changes.map((change) => <Row key={change.sequence} change={change} now={now} selected={shown === change} onPick={() => pick(change.sequence)} />)}</ul>
            </section>
          ))}
          {monitor?.mutedSections.length > 0 && (
            <section aria-label="Muted sections">
              <h3>Muted sections</h3>
              <ul className="cr-muted">{monitor.mutedSections.map((section) => <li key={section}><span>{section}</span><button type="button" disabled={busy} onClick={() => mute(section, false)} aria-label={`Unmute the section ${section}`}>Unmute</button></li>)}</ul>
            </section>
          )}
          {quietChecks > 0 && <p className="cr-quiet">In {quietChecks} of {checks} checks only dates, counters or spacing moved. NetShare doesn't count that as a change.</p>}
        </div>
        <div className="ny-main">
          {shown ? <Detail key={shown.sequence} change={shown} changes={changes} monitor={monitor} now={now} busy={busy} onReview={review} onMute={mute} onBack={() => pick(null)} />
            : data && (
              <div className="ny-clear">
                <i aria-hidden="true"><Check size={22} /></i>
                <h1>No change found yet</h1>
                <p>{checks ? `NetShare read this page ${checks} ${checks === 1 ? "time" : "times"} and the text stayed the same.` : "The first check saves the page. Later checks are compared with it."}</p>
              </div>
            )}
        </div>
      </div>
    </ClientLayout>
  );
}
