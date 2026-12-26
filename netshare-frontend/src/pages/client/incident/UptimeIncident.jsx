import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, Check, LoaderCircle, RefreshCw } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import ClientLayout from "../../../layouts/ClientLayout";
import { useSocket } from "../../../context/socketState";
import { clock, span } from "../live/format";
import { formatCountdown } from "../live/liveInsights";
import { Recent, Visit } from "../needsYou/DecisionEvidence";
import { CopyReport, RemindMenu } from "../needsYou/DecisionParts";
import { incidentPath, monitorPath, restartPath, shortUrl } from "../needsYou/decisionView";
import { affectedTiles, asItem, describeIncident, durationMs, eventWords, incidentFacts, missedSales, otherOutage, placeRows, placesNote } from "./incidentView";
import "../needsYou/NeedsYou.css";
import "./UptimeIncident.css";

const timeOf = (value) => new Date(value ?? NaN).getTime();
const SALES_KEY = "netshare_sales_per_hour";
const readSales = () => { try { return localStorage.getItem(SALES_KEY) || ""; } catch { return ""; } };

function Story({ events }) {
  return (
    <section className="ny-do">
      <h2>What happened</h2>
      <ol className="in-story">
        {[...events].reverse().map((event) => {
          const words = eventWords(event);
          return (
            <li key={`${event.kind}-${event.at}-${event.place || ""}`} className={`is-${words.tone}`}>
              <time dateTime={new Date(event.at).toISOString()}>{clock(event.at)}</time>
              <p><b>{words.title}</b>{words.text}</p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The same page, opened from each place at the time of the alarm. */
function Affected({ tiles, at }) {
  return (
    <section className="in-affected" aria-label="Where the page opened">
      <ul>{tiles.map((tile) => <li key={tile.id} className={`is-${tile.tone}`}><b>{tile.place}</b><small>{tile.detail}</small><span><i aria-hidden="true" />{tile.state}</span></li>)}</ul>
      <p className="ny-aside">Seen {clock(at)}, when the alarm began.</p>
    </section>
  );
}

function MissedSales({ ms }) {
  const [perHour, setPerHour] = useState(readSales);
  const missed = missedSales(perHour, ms);
  const change = (event) => {
    setPerHour(event.target.value);
    try { localStorage.setItem(SALES_KEY, event.target.value); } catch { /* The number then lasts until the page is closed. */ }
  };
  return (
    <section>
      <h2>What it costs</h2>
      {missed != null && <p className="in-cost">About <strong>{missed.toLocaleString("en-US")}</strong> in missed sales</p>}
      <label>Your usual sales per hour<input type="text" inputMode="numeric" placeholder="For example 12,000" value={perHour} onChange={change} /></label>
      <small>{missed != null ? `Your number times ${span(ms)}. It stays in this browser.` : "NetShare then shows what this outage costs. The number stays in this browser."}</small>
    </section>
  );
}

export default function UptimeIncident() {
  const { id, sequence } = useParams();
  const { socket, isConnected: connected } = useSocket() || {};
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const res = await axiosInstance.get(`/uptime-monitors/${id}/incidents/${sequence}`);
      if (mine !== request.current) return;
      setData(res.data);
      setNow(Date.now());
      setError("");
    } catch (err) {
      if (mine === request.current) setError(err.response?.status === 404 ? "This outage doesn't exist, or its monitor was deleted." : err.response?.data?.message || "The outage could not be loaded. Check your connection.");
    }
  }, [id, sequence]);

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

  const words = data && describeIncident(data, now);
  const moving = words && ["open", "proving"].includes(words.phase);
  useEffect(() => {
    if (!moving) return undefined;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => { if (!document.hidden) void load(); }, words.phase === "proving" ? 10_000 : connected ? 120_000 : 20_000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [moving, words?.phase, connected, load]);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  const act = async (work, done) => {
    setBusy(true);
    setMessage("");
    try {
      const res = await work();
      setMessage(done(res.data));
    } catch (err) {
      setMessage(err.response?.data?.message || "That didn't work. Try again.");
    } finally {
      await load();
      setBusy(false);
    }
  };
  const decide = (action, until) => act(
    () => axiosInstance.post("/monitor-decisions", { itemId: data.incident.itemId, action, ...(until ? { until } : {}) }),
    (res) => (action === "later" ? `It is back on your list ${clock(until)}.` : res.checksStarted ? "Checking the website now." : "The next check shows whether it works."),
  );
  const checkNow = () => act(() => axiosInstance.post(`/uptime-monitors/${id}/check-now`), () => "Checking the website now.");

  const monitor = data?.monitor;
  const item = data && asItem(data);
  const next = monitor?.nextRunAt && (timeOf(monitor.nextRunAt) > now ? `Next check in ${formatCountdown(timeOf(monitor.nextRunAt) - now)}` : "Next check is due");
  const note = data && placesNote(data);
  const tiles = data && affectedTiles(data.incident.alarm);
  return (
    <ClientLayout pageTitle="Incident" pageSubtitle="Uptime monitors" fullBleed>
      <div className="in ny">
        <p className="ny-toast" role="status">{message}</p>
        <div className="in-scroll">
          <Link className="in-back" to={monitorPath("uptime", id)}><ArrowLeft size={16} />{monitor?.name || "Monitor"}</Link>
          {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
          {!data && !error && <p className="ny-lead" role="status">Loading the outage</p>}
          {data && (
            <div className="in-page">
              <article className={`in-main is-${words.tone}`} aria-labelledby="in-title">
                <p className="ny-eyebrow"><span className="ny-tag">{words.label}</span>Uptime<a href={monitor.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${shortUrl(monitor.url)} in a new tab`}>{shortUrl(monitor.url)}<ArrowUpRight size={13} /></a></p>
                <h1 id="in-title">{words.title}</h1>
                <p className="ny-lead">{words.lead}</p>
                {words.notice && words.phase === "open" && <p className="ny-notice">{words.notice}</p>}
                {tiles && <Affected tiles={tiles} at={data.incident.alarm.decidedAt || data.incident.alarm.failedAt} />}
                {words.meaning && <section className="ny-do"><h2>What this means</h2><p>{words.meaning}</p></section>}
                <Visit item={item} />
                <Recent runs={data.incident.facts.recent} intro="" />
                {data.incident.facts.skipped > 0 && <p className="ny-aside">{data.incident.facts.skipped} checks in the middle are left out.</p>}
                {(words.steps || words.advice) && (
                  <section className="ny-do">
                    <h2>What to do</h2>
                    {words.advice && <p>{words.advice}</p>}
                    {words.steps && <ol>{words.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
                  </section>
                )}
                {data.incident.facts.checksInRow > 1 && <CopyReport key={data.incident.sequence} item={item} title={words.phase === "over" ? "Ask your hosting company for the cause" : undefined} />}
                <Story events={data.incident.events} />
              </article>
              <aside className="in-side" aria-label="Facts">
                <dl>{incidentFacts(data).map((fact) => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}{fact.note && <small>{fact.note}</small>}</dd></div>)}</dl>
                {!tiles && <section>
                  <h2>Checked from</h2>
                  <ul className="in-places">{placeRows(data).map((place) => <li key={place.label} className={`is-${place.tone}`}><i aria-hidden="true" /><b>{place.label}</b><span>{place.state}<small>{place.detail}</small></span></li>)}</ul>
                  {note && <small>{note}</small>}
                </section>}
                <MissedSales ms={durationMs(data, now)} />
                {data.others.count > 0 && (
                  <section>
                    <h2>Other outages of this page ({data.others.count})</h2>
                    <ul className="in-others">{data.others.outages.map((outage) => { const other = otherOutage(outage); return <li key={outage.sequence}><Link to={incidentPath(id, outage.sequence)}>{other.title}</Link><small>{other.text}</small></li>; })}</ul>
                  </section>
                )}
              </aside>
            </div>
          )}
        </div>
        {data && (
          <footer className="ny-actions">
            {words.phase === "open" && (
              <>
                <button type="button" className="ps-btn-white" disabled={busy} onClick={() => decide("done")}>{busy ? <LoaderCircle className="ny-spin" size={15} /> : <Check size={15} />}{words.primary}</button>
                {data.decision?.state === "later" && timeOf(data.decision.until) > now ? <p>Back on your list {clock(data.decision.until)}</p> : <RemindMenu disabled={busy} onChoose={(until) => decide("later", until)} />}
              </>
            )}
            {words.phase === "proving" && <p role="status">{monitor.checking ? <><LoaderCircle className="ny-spin" size={15} />Checking now to see if it works</> : <>{next}. It shows whether the fix worked.</>}</p>}
            {words.phase === "proving" && !monitor.checking && <button type="button" className="ps-btn-dark" disabled={busy} onClick={checkNow}><RefreshCw size={15} />Check now</button>}
            {words.phase === "unwatched" && <Link className="ps-btn-white" to={restartPath({ kind: "uptime", url: monitor.url, name: monitor.name, restart: monitor.restart })}>Watch this page again</Link>}
            {words.phase === "over" && <p><Check size={16} />Closed when a check worked on {clock(data.incident.endedAt)}</p>}
            {words.phase === "open" && <p className="in-next">{monitor.checking ? "Checking now" : next}</p>}
          </footer>
        )}
      </div>
    </ClientLayout>
  );
}
