import { Link } from "react-router-dom";
import { clock } from "../live/format";
import { formatMs } from "../needsYou/decisionView";
import { plural } from "../overview/overviewView";
import WatchList, { RowName, RowState } from "./WatchList";
import { uptimeRows, uptimeSummary } from "./watchListView";

const WORDS = { up: "worked", slow: "slow", down: "failed", held: "failed once, then opened", check_error: "not checked" };

/** The last checks as a pulse: the height is the answer time, a red block is a failed check. */
function Pulse({ row }) {
  if (!row.checks.length) return <span />;
  const most = Math.max(row.usual * 2 || 1, ...row.checks.map((check) => (check.state === "down" ? 0 : check.ms || 0)));
  return (
    <span className="wl-pulse">
      <span role="img" aria-label={`${row.failed} of the last ${plural(row.checks.length, "check")} failed`}>
        {row.checks.map((check) => <i key={check.id} className={`is-${check.state}`} style={{ height: check.state === "down" ? "100%" : `${Math.max(14, ((check.ms || 0) / most) * 100)}%` }} title={`${clock(check.at)}: ${WORDS[check.state]}${check.ms && check.state !== "down" ? `, ${formatMs(check.ms)}` : ""}`} />)}
      </span>
      <small>{row.failed ? `${row.failed} of ${plural(row.checks.length, "check")} failed` : row.held ? `${row.checks.length - row.held} of ${plural(row.checks.length, "check")} worked` : row.checks.length === 1 ? "The first check worked" : `Last ${row.checks.length} checks worked`}</small>
    </span>
  );
}

const render = (row) => <><RowName row={row} /><RowState row={row} /><Pulse row={row} /><span className="wl-number"><b>{row.usual == null ? "" : formatMs(row.usual)}</b><small>{row.usual == null ? "" : "usual answer"}</small></span></>;

export default function UptimeList() {
  return <WatchList variant="uptime" title="Your websites" section="Uptime monitoring" api="uptime-monitors" base="/client/uptime-monitors" capability="regionalUptimeMonitorEnabled" addLabel="Watch a website"
    more={<Link className="ps-btn-dark" to="/client/uptime-monitors/alarms">Alarms this week</Link>}
    empty="NetShare opens your website every few minutes and tells you when it stops working." build={uptimeRows} summary={uptimeSummary} heads={["Website", "Now", "Last checks", "Speed"]} renderRow={render} />;
}
