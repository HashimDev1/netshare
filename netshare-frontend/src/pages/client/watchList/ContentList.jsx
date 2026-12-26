import { Link } from "react-router-dom";
import { plural } from "../overview/overviewView";
import WatchList, { RowName, RowState } from "./WatchList";
import { contentRows, contentSummary } from "./watchListView";

const render = (row) => (
  <>
    <RowName row={row} />
    <RowState row={row} />
    <span className="wl-change">{row.headline ? <b>{row.headline}</b> : <small>No change found so far</small>}</span>
    <span className="wl-days">
      <span role="img" aria-label={`${plural(row.changes, "change")} in 14 days`}>{row.days.map((day) => <i key={day.date} className={day.changes ? "is-on" : day.checks ? "is-quiet" : undefined} style={day.changes ? { height: `${Math.max(22, day.height)}%` } : undefined} title={`${day.date}: ${day.checks ? plural(day.changes, "change") : "not checked"}`} />)}</span>
      <small>{plural(row.changes, "change")}</small>
    </span>
  </>
);

export default function ContentList() {
  return <WatchList variant="content" title="Your pages" section="Content change" api="content-change-monitors" base="/client/content-monitors" capability="contentChangeMonitorEnabled" addLabel="Watch a page"
    more={<><Link className="ps-btn-dark" to="/client/content-monitors/morning">Morning email</Link><Link className="ps-btn-dark" to="/client/content-monitors/rivals">Rival board</Link></>}
    empty="NetShare reads a page again and again, and shows you which words changed." build={contentRows} summary={contentSummary} heads={["Page", "Now", "Latest change", "14 days"]} renderRow={render} />;
}
