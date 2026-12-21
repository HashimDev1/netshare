import { Link } from "react-router-dom";
import { Check, X } from "lucide-react";
import { redline } from "../live/liveInsights";
import { clock } from "../live/format";
import { coverageRow, formatMs, monitorPath, money, restartPath, visitSteps } from "./decisionView";

const STEP_WORD = { done: "OK", failed: "Fails here", failed_before: "Failed here", not_reached: "Not reached" };
const STATE_WORD = { up: "Works", slow: "Slow", down: "Fails" };

export function Visit({ item }) {
  return (
    <ol className="ny-visit" aria-label="Steps of the last visit">
      {visitSteps(item).map((step) => (
        <li key={step.key} className={`is-${step.state}`}>
          <i aria-hidden="true">{step.state === "done" ? <Check size={13} strokeWidth={3} /> : step.state === "failed" ? <X size={13} strokeWidth={3} /> : null}</i>
          <b>{step.label}</b>
          <span>{step.ms != null ? formatMs(step.ms) : STEP_WORD[step.state === "failed" && item.endedAt ? "failed_before" : step.state]}</span>
        </li>
      ))}
    </ol>
  );
}

export function Recent({ runs, intro = "Last " }) {
  if (runs.length < 2) return null;
  const bad = runs.filter((run) => run.state === "down").length;
  const slow = runs.filter((run) => run.state === "slow").length;
  const summary = [`${intro}${runs.length} checks`, bad && `${bad} failed`, slow && `${slow} slow`].filter(Boolean).join(", ");
  return (
    <figure className="ny-recent">
      <div role="img" aria-label={summary}>{runs.map((run, index) => <i key={index} className={`is-${run.state}`} title={`${clock(run.at)}: ${STATE_WORD[run.state]}`} />)}</div>
      <figcaption><span>{clock(runs[0].at)}</span><b>{summary}</b><span>{clock(runs[runs.length - 1].at)}</span></figcaption>
    </figure>
  );
}

/** One edited line: what was removed and what is new. */
export function Redlined({ edit }) {
  return <p>{redline(edit.before, edit.after).map((part, i) => (part.type === "same" ? <span key={i}>{part.text}</span> : part.type === "removed" ? <del key={i}>{part.text}</del> : <ins key={i}>{part.text}</ins>))}</p>;
}

function Edits({ facts }) {
  if (!facts.edits.length) return null;
  return (
    <div className="ny-edits">
      {facts.edits.map((edit, index) => (
        <div key={index}>
          {edit.section && <small>{edit.section}</small>}
          <Redlined edit={edit} />
        </div>
      ))}
      {facts.moreEdits > 0 && <small>{facts.moreEdits} more {facts.moreEdits === 1 ? "edit" : "edits"} in the full review</small>}
    </div>
  );
}

function Price({ item }) {
  const { facts } = item;
  const moved = ["target", "price_down", "price_up"].includes(facts.move) && facts.before != null && facts.after != null && facts.before !== facts.after;
  const percent = moved && facts.before > 0 ? ((facts.after - facts.before) / facts.before) * 100 : null;
  const best = facts.shops.find((shop) => shop.stock !== false);
  return (
    <>
      {moved && (
        <p className="ny-price">
          <del>{money(facts.before, facts)}</del><strong>{money(facts.after, facts)}</strong>
          {percent != null && <span>{percent < 0 ? "Down" : "Up"} {Math.abs(percent).toFixed(1)}%</span>}
        </p>
      )}
      {facts.shops.length > 1 && (
        <table className="ny-table">
          <thead><tr><th scope="col">Shop</th><th scope="col">{facts.delivered ? "With delivery" : "Price"}</th><th scope="col">Stock</th></tr></thead>
          <tbody>
            {facts.shops.slice(0, 6).map((shop) => (
              <tr key={shop.monitorId} className={shop.isThis ? "is-this" : undefined}>
                <th scope="row"><Link to={monitorPath("ecommerce", shop.monitorId)}>{shop.seller}</Link>{shop.isMine && <small>Your shop</small>}</th>
                <td><b>{money(shop.price, facts)}</b>{best && shop.stock !== false && shop.price > best.price && <small>+{money(shop.price - best.price, facts)}</small>}</td>
                <td>{shop.stock === true ? "In stock" : shop.stock === false ? "Sold out" : "Not stated"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {facts.shops.length > 1 && !facts.shops.some((shop) => shop.isThis) && <p className="ny-aside">{item.seller || "This shop"} isn't in this table because NetShare has no recent price from it.</p>}
    </>
  );
}

function Coverage({ monitors, now }) {
  return (
    <ul className="ny-stops">
      {monitors.slice(0, 8).map((row) => {
        const words = coverageRow(row, now);
        return (
          <li key={`${row.kind}-${row.monitorId}`}>
            <div><Link to={monitorPath(row.kind, row.monitorId)}>{words.title}</Link><small>{words.service}. {words.note}</small></div>
            <Link className="ps-btn-dark" to={restartPath(row)} aria-label={`${words.action}: ${words.title}`}>{words.action}</Link>
          </li>
        );
      })}
      {monitors.length > 8 && <li><small>And {monitors.length - 8} more</small></li>}
    </ul>
  );
}

/** One picture of the facts behind an item. */
export default function DecisionEvidence({ item, now }) {
  const { facts } = item;
  if (item.provenAt) return null;
  switch (item.kind) {
    case "uptime_down": return <><Visit item={item} /><Recent runs={facts.recent} /></>;
    case "uptime_slow": return (
      <>
        <p className="ny-price"><strong>{formatMs(facts.latencyMs)}</strong><span>Your limit is {formatMs(facts.limitMs)}</span></p>
        <Recent runs={facts.recent} />
      </>
    );
    case "content_change": return <Edits facts={facts} />;
    case "price_target": case "price_move": return <Price item={item} />;
    case "coverage": return <Coverage monitors={facts.monitors} now={now} />;
    default: return null;
  }
}
