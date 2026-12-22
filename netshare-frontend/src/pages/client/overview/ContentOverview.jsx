import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { describeChange, reviewPath } from "../changeReview/changeReviewView";
import { redline } from "../live/liveInsights";
import { clock, span } from "../live/format";
import { shortUrl } from "../needsYou/decisionView";
import MonitorFrame, { Headline } from "./MonitorFrame";
import useOverview from "./useOverview";
import { canRun, dateText, describeContent, endedNote, pageDiary, pageOutline, plural } from "./overviewView";

const read = async (http, base) => {
  const [details, review] = await Promise.all([http.get(`${base}?limit=500`), http.get(`${base}/review`)]);
  return { ...details.data, changes: review.data.changes };
};
const latestOf = (data) => data.runs.reduce((best, run) => (["queued", "assigned", "running"].includes(run.status) ? best : Math.max(best, run.sequence)), 0);
const SHOWN = 8;

function Edit({ edit }) {
  if (!edit) return null;
  return <p className="ov-edit">{redline(edit.before, edit.after).map((part, index) => part.type === "same" ? <span key={index}>{part.text}</span> : part.type === "removed" ? <del key={index}>{part.text}</del> : <ins key={index}>{part.text}</ins>)}</p>;
}

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const quietText = (row) => (row.type === "failed" ? `${plural(row.checks, "check")} could not read the page${row.reason ? `: ${row.reason}` : ""}`
  : row.type === "first" ? "First copy of the page saved" : `${plural(row.checks, "check")}, nothing changed`);

function Diary({ rows, monitorId, now }) {
  const [all, setAll] = useState(false);
  const changes = rows.filter((row) => row.type === "change").length;
  let count = 0;
  const shown = all ? rows : rows.filter((row) => (row.type === "change" ? (count += 1) <= SHOWN : count < SHOWN || (row.type === "first" && changes <= SHOWN)));
  return (
    <section className="ny-do">
      <h2>What happened on the page</h2>
      <ol className="ov-diary">
        {shown.map((row) => {
          if (row.type !== "change") {
            const from = sameDay(row.from, row.to) ? null : dateText(row.from, { year: false });
            return <li key={row.id} className="is-quiet"><time>{from ? `${from} to ${dateText(row.to, { year: false })}` : dateText(row.to, { year: false })}</time><p>{quietText(row)}</p></li>;
          }
          const { change } = row;
          const words = describeChange(change, now);
          const first = change.edits[0];
          return (
            <li key={row.id} className={`is-${words.tone}`}>
              <time dateTime={new Date(change.at).toISOString()}>{clock(change.at)}</time>
              <div>
                <Link to={reviewPath(monitorId, change.sequence)}>{words.title}</Link>
                <small>{[change.state === "review" ? "To review" : change.state === "reviewed" ? "Reviewed" : words.label, first?.section].filter(Boolean).join(" · ")}</small>
                <Edit edit={first} />
                {change.edits.length + change.moreEdits > 1 && <small>and {plural(change.edits.length + change.moreEdits - 1, "more edit")}</small>}
              </div>
            </li>
          );
        })}
      </ol>
      {!all && changes > SHOWN && <button type="button" className="ps-btn-dark" onClick={() => setAll(true)}>Show all {changes} changes</button>}
    </section>
  );
}

function Outline({ parts, observedAt }) {
  return (
    <section>
      <h2>The page now</h2>
      <div className="ov-outline">
        {parts.map((part, index) => (
          <details key={`${part.name}-${index}`}>
            <summary><b>{part.name}</b><span>{part.muted ? "Muted" : part.edits ? `Edited ${part.edits === 1 ? "once" : `${part.edits} times`}` : ""}</span></summary>
            {part.lines.length ? part.lines.slice(0, 12).map((line, row) => <p key={row}>{line}</p>) : <p>No text under this heading.</p>}
            {part.lines.length > 12 && <p><i>And {plural(part.lines.length - 12, "more line")}.</i></p>}
          </details>
        ))}
      </div>
      {observedAt && <small>As read {clock(observedAt)}.</small>}
    </section>
  );
}

export default function ContentOverview() {
  const { id } = useParams();
  const page = useOverview({ api: "content-change-monitors", id, read, latestOf });
  const { data, monitor, live } = page;
  const rows = useMemo(() => (data ? pageDiary(data.runs, data.changes) : []), [data]);
  const parts = useMemo(() => (monitor ? pageOutline(monitor.lastNormalizedText || monitor.baselineNormalizedText, data.runs, monitor.mutedSections) : []), [monitor, data]);
  const words = monitor && describeContent({ monitor, changes: data.changes, now: live.now });
  const query = monitor && new URLSearchParams({ targetUrl: monitor.targetUrl, targetRegion: monitor.targetRegion, intervalMinutes: monitor.intervalMinutes, ...(monitor.name ? { name: monitor.name } : {}), ...(monitor.objectiveCategory ? { objectiveCategory: monitor.objectiveCategory } : {}) });
  const waiting = words?.waiting || [];
  return (
    <MonitorFrame page={page} variant="content" title="Page changes" section="Content monitors" backTo="/client/content-monitors" serviceType="CONTENT_CHANGE_MONITOR" historyTo={`/client/content-monitors/${id}/history`}
      restartTo={query && `/client/content-monitors/new?${query}`} lastAt={monitor?.lastRunAt}
      footer={waiting.length > 0 && <Link className="ps-btn-white" to={reviewPath(id, waiting[0].sequence)}>{waiting.length === 1 ? "Review this change" : `Review ${waiting.length} changes`}</Link>}>
      {words && (
        <div className="in-page">
          <article className={`in-main is-${words.tone}`}>
            <Headline words={words} note={!canRun(monitor) ? endedNote(monitor) : null}>Content change<a href={monitor.targetUrl} target="_blank" rel="noopener noreferrer">{shortUrl(monitor.targetUrl)}<ArrowUpRight size={13} /></a></Headline>
            {rows.length > 0 && <Diary rows={rows} monitorId={id} now={live.now} />}
          </article>
          <aside className="in-side" aria-label="The page and what is watched">
            {parts.length > 0 && <Outline parts={parts} observedAt={monitor.lastRunAt} />}
            <section>
              <h2>What NetShare looks for</h2>
              <dl>
                <div><dt>Words you watch</dt><dd>{monitor.watchKeywords?.length ? monitor.watchKeywords.join(", ") : "None. Every text change counts."}</dd></div>
                <div><dt>Checked</dt><dd>every {span(monitor.intervalMinutes * 60_000)}<small>{plural(data.summary.measuredChecks, "check")} so far, from {monitor.targetRegion === "Cloud" ? "NetShare Cloud" : monitor.targetRegion}</small></dd></div>
              </dl>
            </section>
          </aside>
        </div>
      )}
    </MonitorFrame>
  );
}
