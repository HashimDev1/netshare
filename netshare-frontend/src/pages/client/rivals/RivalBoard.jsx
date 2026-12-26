import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, Plus, X } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import { useSocket } from "../../../context/socketState";
import ClientLayout from "../../../layouts/ClientLayout";
import { ago } from "../live/format";
import { shortUrl } from "../needsYou/decisionView";
import AddShop from "./AddShop";
import { comeOut, describeBoard, emptyCell, lower, questionLabel } from "./rivalsView";
import "../needsYou/NeedsYou.css";
import "../incident/UptimeIncident.css";
import "../priceBoard/priceBoard.css";
import "../pasteLink/pasteLink.css";
import "./rivals.css";

const API = "/content-change-monitors/rival-board";

function Answer({ answer, site, open, onOpen }) {
  if (!answer) return <span className="rb-none">{emptyCell(site)}</span>;
  return (
    <button type="button" className={answer.before ? "is-changed" : undefined} aria-expanded={open} onClick={onOpen}>
      <b>{answer.text}</b>{answer.before && <small>was {lower(answer.before)}</small>}
    </button>
  );
}

/** One question the client types: the words that would stand on the page. */
function Ask({ busy, onAsk }) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  if (!open) return <button type="button" className="rb-link" onClick={() => setOpen(true)}><Plus size={15} />Ask another question</button>;
  return (
    <form className="rb-ask" onSubmit={async (event) => { event.preventDefault(); if (await onAsk(words)) { setWords(""); setOpen(false); } }}>
      <label>Words that would stand on the page<input className="ps-input" autoFocus maxLength={60} placeholder="gift wrapping" value={words} onChange={(event) => setWords(event.target.value)} /></label>
      <button type="submit" className="ps-btn-white" disabled={busy || words.trim().length < 3}>Look for it</button>
      <button type="button" className="ps-btn-dark" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}

export default function RivalBoard() {
  const { socket } = useSocket() || {};
  const [board, setBoard] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(null);
  const [open, setOpen] = useState(null);
  const [now, setNow] = useState(() => Date.now());

  const show = useCallback((data) => { setBoard(data); setNow(Date.now()); setError(""); }, []);
  const load = useCallback(async () => {
    try { show((await axiosInstance.get(API)).data); } catch (err) { setError(err.response?.data?.message || "The board could not be loaded. Check your connection."); }
  }, [show]);
  useEffect(() => { const first = setTimeout(load, 0); return () => clearTimeout(first); }, [load]);
  const waiting = board?.sites.some((site) => site.waiting);
  useEffect(() => {
    const poll = setInterval(() => { if (!document.hidden) void load(); }, waiting ? 8000 : 120_000);
    return () => clearInterval(poll);
  }, [load, waiting]);
  useEffect(() => {
    if (!socket) return undefined;
    let timer = null;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(load, 1000); };
    socket.on("monitor:updated", refresh);
    return () => { clearTimeout(timer); socket.off("monitor:updated", refresh); };
  }, [socket, load]);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 5000);
    return () => clearTimeout(timer);
  }, [message]);

  const change = async (body) => {
    setBusy(true);
    try { show((await axiosInstance.put(API, body)).data); setOpen(null); return true; } catch (err) { setMessage(err.response?.data?.message || "That didn't work. Try again."); return false; } finally { setBusy(false); }
  };
  const added = (data) => { show(data); setAdding(null); setMessage("Added. The first answers appear in a minute or two."); };

  const words = board && describeBoard(board);
  const result = board && comeOut(board);
  const rivals = board ? board.sites.filter((site) => !site.isOwn).length : 0;
  const full = board && board.sites.length >= board.limits.sites;
  const asked = open && board?.questions.find((question) => question.id === open.question)?.answers[open.site];
  const form = adding || (board && !board.ownSite && !board.sites.length ? "own" : board && !rivals ? "rival" : null);
  return (
    <ClientLayout pageTitle="Rival board" pageSubtitle="Content change" fullBleed>
      <div className="pb ny rb">
        <p className="ny-toast" role="status">{message}</p>
        <Link className="in-back" to="/client/content-monitors"><ArrowLeft size={16} />Content change</Link>
        {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
        {!board && !error && <p className="pb-empty" role="status">Loading</p>}
        {board && (
          <>
            <header className="pb-top">
              <div><h1>{board.sites.length ? words.title : "See what your rivals offer, next to you"}</h1><p>{board.sites.length ? words.lead : "NetShare reads delivery, returns, warranty and payment from every shop and shows you where you lose."}</p></div>
              {board.sites.length > 0 && !full && !form && <button type="button" className="ps-btn-white" onClick={() => setAdding("rival")}><Plus size={16} />Add a rival</button>}
            </header>
            {form && <AddShop key={form} own={form === "own"} onAdded={added} onCancel={adding ? () => setAdding(null) : null} />}
            {!full && (form || !board.ownSite) && board.more.length > 0 && (
              <div className="rb-more"><p>{form === "own" || !board.ownSite ? "Or choose your shop from the websites you watch" : "Or choose from the websites you watch"}</p>{board.more.map((site) => <button key={site} type="button" className="ps-btn-dark" disabled={busy} onClick={async () => { if (await change(!board.ownSite && form !== "rival" ? { own: site } : { show: site })) setAdding(null); }}>{site}</button>)}</div>
            )}
            {board.sites.length > 0 && !board.ownSite && !form && (
              <div className="rb-more"><p>Which one is yours?</p>{board.sites.map((site) => <button key={site.site} type="button" className="ps-btn-dark" disabled={busy} onClick={() => change({ own: site.site })}>{site.site}</button>)}<button type="button" className="ps-btn-dark" onClick={() => setAdding("own")}>Another shop</button></div>
            )}
            {board.sites.length > 0 && (
              <>
                <div className="rb-scroll">
                  <table className="rb-table" style={{ "--shops": board.sites.length }}>
                    <thead>
                      <tr>
                        <th scope="col">Question</th>
                        {board.sites.map((site) => (
                          <th key={site.site} scope="col" className={site.isOwn ? "is-own" : undefined}>
                            <b>{site.isOwn ? "Your shop" : site.site}</b>
                            <small>{site.isOwn ? site.site : `${site.pages.length} ${site.pages.length === 1 ? "page" : "pages"} watched`}</small>
                            <button type="button" className="rb-off" aria-label={`Take ${site.site} off the board`} disabled={busy} onClick={() => change({ hide: site.site })}><X size={14} /></button>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {board.questions.map((question) => (
                        <tr key={question.id}>
                          <th scope="row">{questionLabel(question)}{question.words && <button type="button" className="rb-off" aria-label={`Remove the question ${question.words}`} disabled={busy} onClick={() => change({ drop: question.id })}><X size={14} /></button>}</th>
                          {question.answers.map((answer, index) => {
                            const site = board.sites[index];
                            const isOpen = open?.question === question.id && open?.site === index;
                            return <td key={site.site} data-shop={site.isOwn ? "Your shop" : site.site} className={[site.isOwn && "is-own", isOpen && "is-open", answer?.versus && `is-${answer.versus}`].filter(Boolean).join(" ") || undefined}><Answer answer={answer} site={site} open={isOpen} onOpen={() => setOpen(isOpen ? null : { question: question.id, site: index })} /></td>;
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {asked && <p className="rb-source" role="status"><q>{asked.line}</q><a href={asked.url} target="_blank" rel="noopener noreferrer">{shortUrl(asked.url)}<ArrowUpRight size={13} /></a></p>}
                <div className="rb-foot">
                  <Ask busy={busy} onAsk={(text) => change({ ask: text })} />
                  <p>{board.sites.some((site) => site.readAt) ? `Last read ${ago(now - Math.max(...board.sites.map((site) => new Date(site.readAt || 0).getTime())))}. ` : ""}A coloured answer changed this week. Click an answer to see the sentence it came from.</p>
                </div>
                {(result.loses.length > 0 || result.wins.length > 0) && (
                  <div className="rb-result">
                    {result.loses.length > 0 && <section><h2>Where you lose</h2><ul>{result.loses.map((entry) => <li key={entry.id}>{entry.text}</li>)}</ul></section>}
                    {result.wins.length > 0 && <section><h2>Where you win</h2><ul>{result.wins.map((entry) => <li key={entry.id}>{entry.text}</li>)}</ul></section>}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </ClientLayout>
  );
}
