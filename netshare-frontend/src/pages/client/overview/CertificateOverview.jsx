import { useParams } from "react-router-dom";
import { ArrowUpRight, Check, Minus, X } from "lucide-react";
import { clock } from "../live/format";
import { formatIssuerShort, normalizeSslCert, formatColonFingerprint } from "../sslMonitorView";
import { CopyReport } from "../needsYou/DecisionParts";
import MonitorFrame, { Headline } from "./MonitorFrame";
import useOverview from "./useOverview";
import { browserChecks, canRun, certificateHistory, certificateLife, coveredNames, dateText, daysLeft, describeCertificate, endedNote, plural, renewalLine, renewalReason, renewalReport } from "./overviewView";

const read = async (http, base) => (await http.get(`${base}?limit=500`)).data;
const latestOf = (data) => (data.runs || []).reduce((best, run) => (["completed", "failed"].includes(run.status) ? Math.max(best, run.sequence) : best), 0);
const ICONS = { pass: Check, fail: X, warn: Minus, unknown: Minus };
const TONES = { pass: "good", fail: "bad", warn: "warn", unknown: "muted" };

/** The life of the certificate on one line: used, left, and the time to renew. */
function Life({ life, left }) {
  return (
    <section className="ny-do ov-life" aria-label={`Valid from ${dateText(life.from)} to ${dateText(life.to)}`}>
      <p className="ov-left"><strong>{Math.abs(left)}</strong><span>{left < 0 ? `day${left === -1 ? "" : "s"} past the end` : `day${left === 1 ? "" : "s"} left`}</span></p>
      <div className="ov-band"><i style={{ width: `${life.today}%` }} /><em style={{ left: `${life.renew}%` }} /><b style={{ left: `${life.today}%` }} /></div>
      <ol>
        <li><span>Issued</span>{dateText(life.from)}</li>
        <li className={life.renew > 22 && life.renew < 74 ? "is-placed" : undefined} style={{ "--at": `${life.renew}%` }}><span>Renew from</span>{dateText(life.renewAt)}</li>
        <li><span>Expires</span>{dateText(life.to)}</li>
      </ol>
    </section>
  );
}

/** The rhythm of the renewals and the one that is missing. The space between two stops is real time. */
function Renewals({ renewal }) {
  const stops = renewalLine(renewal);
  return (
    <section className="ny-do ov-renewals" aria-label="Renewals of this certificate">
      <ol>{stops.map((stop, index) => <li key={stop.time} className={`is-${stop.tone}`} style={{ flexGrow: index < stops.length - 1 ? Math.max(8, stops[index + 1].place - stop.place) : 0 }}><i aria-hidden="true" /><time dateTime={new Date(stop.at).toISOString()}>{stop.text}</time><span>{stop.label}</span></li>)}</ol>
    </section>
  );
}

export default function CertificateOverview() {
  const { id } = useParams();
  const page = useOverview({ api: "ssl-monitors", id, read, latestOf });
  const { data, monitor, live } = page;
  const cert = monitor && normalizeSslCert({ monitor });
  const words = monitor && describeCertificate({ monitor, cert, now: live.now });
  const life = monitor && certificateLife(cert, live.now, monitor.warningDays);
  const left = monitor && daysLeft(cert, live.now);
  const names = cert ? coveredNames(cert).filter((entry) => entry.name !== cert.hostname) : [];
  const seen = data ? certificateHistory(data.runs || []) : [];
  return (
    <MonitorFrame page={page} variant="certificate" title="Certificate" section="SSL monitors" backTo="/client/ssl-monitors" serviceType="SSL_CERTIFICATE_MONITOR" historyTo={`/client/ssl-monitors/${id}/history`}
      restartTo={monitor && `/client/ssl-monitors/new?${new URLSearchParams({ targetUrl: monitor.targetUrl })}`} lastAt={monitor?.lastRunAt}
      footer={words?.late != null && canRun(monitor) && <button type="button" className="ps-btn-white" disabled={page.busy || ["running", "queued"].includes(live.state)} onClick={page.actions.check}>I renewed it, check now</button>}>
      {words && (
        <div className="in-page">
          <article className={`in-main is-${words.tone}`}>
            <Headline words={words} note={!canRun(monitor) ? endedNote(monitor) : null}>SSL certificate<a href={monitor.targetUrl} target="_blank" rel="noopener noreferrer">{monitor.hostname}<ArrowUpRight size={13} /></a></Headline>
            {words.late != null && data.renewal ? <Renewals renewal={data.renewal} /> : life && <Life life={life} left={left} />}
            {words.steps && <section className="ny-do"><h2>What to do</h2><ol>{words.steps.map((step) => <li key={step}>{step}</li>)}</ol>{words.late != null && data.renewal && <CopyReport text={renewalReport({ cert, renewal: data.renewal })} />}</section>}
            {words.late != null && data.renewal && <section className="ny-do"><h2>Why you hear it now</h2><p>{renewalReason(data.renewal, monitor.warningDays)}</p></section>}
            {life && (
              <section className="ny-do">
                <h2>What a browser asks before it shows the padlock</h2>
                <ul className="ov-asks">
                  {browserChecks(cert, live.now).map((check) => {
                    const Icon = ICONS[check.state];
                    return <li key={check.id} className={`is-${TONES[check.state]}`}><i aria-hidden="true"><Icon size={14} strokeWidth={3} /></i><span>{check.question}</span><small>{check.note}</small><b>{check.answer}</b></li>;
                  })}
                </ul>
              </section>
            )}
            {seen.length > 0 && (
              <section className="ny-do">
                <h2>Certificates seen on this website</h2>
                <ul className="ov-moves">{seen.map((entry, index) => <li key={`${entry.fingerprint}-${entry.from}`}><b>{index ? "Earlier certificate" : "In use now"}</b><time>first seen {clock(entry.from)}</time><p>From {entry.issuer}, valid until {dateText(entry.validTo)}</p></li>)}</ul>
              </section>
            )}
          </article>
          {life && (
            <aside className="in-side ov-paper" aria-label="Certificate">
              <p>Certificate</p>
              <dl>
                <div><dt>Made for</dt><dd>{cert.hostname}</dd></div>
                <div><dt>Issued by</dt><dd>{cert.issuer ? formatIssuerShort(cert.issuer) : "Not recorded"}</dd></div>
                {names.length > 0 && <div><dt>Also protects</dt><dd><ul>{names.slice(0, 8).map((entry) => <li key={entry.name}>{entry.name}</li>)}{names.length > 8 && <li>and {plural(names.length - 8, "more name")}</li>}</ul></dd></div>}
                {cert.fingerprintSha256 && <div><dt>Fingerprint</dt><dd className="ov-mono">{formatColonFingerprint(cert.fingerprintSha256)}</dd></div>}
              </dl>
              <small>NetShare reads the certificate every {plural(monitor.intervalMinutes, "minute")}. It does not test the encryption settings of the server.</small>
            </aside>
          )}
        </div>
      )}
    </MonitorFrame>
  );
}
