import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, LoaderCircle, MoreHorizontal, RefreshCw } from "lucide-react";
import ClientLayout from "../../../layouts/ClientLayout";
import { ago } from "../live/format";
import "../needsYou/NeedsYou.css";
import "../incident/UptimeIncident.css";
import "./overview.css";

/** When the page was last right, and when it is checked again. */
function LiveLine({ live, lastAt }) {
  const checking = live.state === "running" || live.state === "queued";
  const seen = lastAt ? `Checked ${ago(live.now - new Date(lastAt).getTime())}` : null;
  return (
    <p className={`ov-live is-${live.state}`} role={checking ? "status" : undefined}>
      {checking ? <LoaderCircle className="ny-spin" size={14} aria-hidden="true" /> : <i aria-hidden="true" />}
      {[seen, checking ? "checking now" : live.state === "waiting" ? live.label.toLowerCase() : live.state === "due" ? "next check is due" : live.state === "paused" ? "paused" : "no more checks"].filter(Boolean).join(", ")}
    </p>
  );
}

function Menu({ items }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (event) => { if (!box.current?.contains(event.target)) setOpen(false); };
    const escape = (event) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", escape); };
  }, [open]);
  return (
    <div className="ov-menu" ref={box}>
      <button type="button" className="ps-btn-dark" aria-label="More actions" aria-expanded={open} onClick={() => setOpen((was) => !was)}><MoreHorizontal size={16} /></button>
      {open && (
        <ul>
          {items.map((item) => (
            <li key={item.label}>{item.to ? <Link to={item.to}>{item.label}</Link> : <button type="button" disabled={item.disabled} onClick={() => { setOpen(false); item.onClick(); }}>{item.label}</button>}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The question before a monitor is stopped for good. Escape and a click beside it keep the monitor. */
function ConfirmStop({ busy, onStop, onClose }) {
  const dialog = useRef(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="ov-confirm" aria-labelledby="ov-stop" onClose={onClose} onClick={(event) => { if (event.target === dialog.current) dialog.current.close(); }}>
      <h2 id="ov-stop">Stop watching this page?</h2>
      <p>The results stay here. Unused credits go back to your wallet. To watch it again you create a new monitor.</p>
      <div>
        <button type="button" className="ps-btn-dark" onClick={() => dialog.current.close()}>Keep watching</button>
        <button type="button" className="ps-btn-danger" disabled={busy} onClick={onStop}>Stop</button>
      </div>
    </dialog>
  );
}

/**
 * The frame every service page shares: way back, live line and tools on top, the main action at the bottom.
 * What is inside belongs to the service.
 */
export default function MonitorFrame({ page, title, section, backTo, serviceType, historyTo, restartTo, lastAt, footer, variant, children }) {
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const { monitor, live, error, message, busy, actions, load } = page;
  const active = monitor?.status === "active";
  const paused = monitor?.status === "paused";
  const items = monitor ? [
    ...(active ? [{ label: "Pause checks", disabled: busy, onClick: actions.pause }] : []),
    { label: "All checks and downloads", to: historyTo },
    { label: "Ask the AI agent", onClick: () => navigate(`/client/agent?serviceType=${serviceType}&targetId=${encodeURIComponent(monitor._id)}`) },
    ...(active || paused ? [{ label: "Stop watching", disabled: busy, onClick: () => setAsking(true) }] : []),
  ] : [];
  return (
    <ClientLayout pageTitle={title} pageSubtitle={section} fullBleed>
      <div className={`in ny ov ov-${variant}`}>
        <p className="ny-toast" role="status">{message}</p>
        <div className="in-scroll">
          <div className="ov-top">
            <Link className="in-back" to={backTo}><ArrowLeft size={16} />{section}</Link>
            {monitor && (
              <div className="ov-tools">
                <LiveLine live={live} lastAt={lastAt} />
                {active && <button type="button" className="ps-btn-dark" disabled={busy || ["running", "queued"].includes(live.state)} onClick={actions.check}><RefreshCw size={15} />Check now</button>}
                {paused && <button type="button" className="ps-btn-white" disabled={busy} onClick={actions.resume}>Resume checks</button>}
                {!active && !paused && restartTo && <Link className="ps-btn-white" to={restartTo}>Watch it again</Link>}
                <Menu items={items} />
              </div>
            )}
          </div>
          {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
          {!monitor && !error && <p className="ny-lead" role="status">Loading the results</p>}
          {monitor && children}
        </div>
        {monitor && footer && <footer className="ny-actions">{footer}</footer>}
        {asking && <ConfirmStop busy={busy} onClose={() => setAsking(false)} onStop={async () => { await actions.stop(); setAsking(false); }} />}
      </div>
    </ClientLayout>
  );
}

/** State word, headline and one sentence. */
export function Headline({ words, children, note = null }) {
  return (
    <header>
      <p className="ny-eyebrow"><span className="ny-tag">{words.label}</span>{children}</p>
      <h1>{words.title}</h1>
      <p className="ny-lead">{words.lead}</p>
      {note && <p className="ny-notice">{note}</p>}
    </header>
  );
}
