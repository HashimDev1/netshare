import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { ago, clock } from "../live/format";
import { buildSellerBoard, buildSellerTracks, priceRange, PRICE_WINDOWS } from "../live/liveInsights";
import { PriceRace } from "../live/PriceDashboard";
import { Segmented } from "../live/LiveParts";
import { money } from "../needsYou/decisionView";
import MonitorFrame, { Headline } from "./MonitorFrame";
import useOverview from "./useOverview";
import { canRun, describeProduct, endedNote, plural, priceEvents, priceLadder } from "./overviewView";

const read = async (http, base) => (await http.get(`${base}?limit=100`)).data;
const latestOf = (data) => data.observations.reduce((best, seen) => (["observed", "failed"].includes(seen.status) ? Math.max(best, seen.sequence) : best), 0);

/** Every shop on one price scale: further right costs more. */
function Ladder({ rows, cash, now }) {
  return (
    <ol className="ov-ladder">
      {rows.map((row) => (
        <li key={row.id} className={`${row.isBest ? "is-best" : ""} ${row.buyable ? "" : "is-off"}`}>
          <span className="ov-shop"><Link to={`/client/ecommerce-monitors/${row.id}`} aria-current={row.isTracked ? "page" : undefined}>{row.seller}</Link><small>{row.note}{row.lastAt ? `, ${ago(now - new Date(row.lastAt).getTime())}` : ""}</small></span>
          <span className="ov-rail" aria-hidden="true">{row.at != null && <><em style={{ width: `${row.at}%` }} /><i style={{ left: `${row.at}%` }} /></>}</span>
          <span className="ov-cost"><b>{row.price == null ? "" : cash(row.price)}</b><small>{row.isBest ? "Best price" : row.over > 0 ? `+${cash(row.over)}` : row.over < 0 ? `${cash(-row.over)} less` : ""}</small></span>
          {row.url && <a href={row.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${row.seller} in a new tab`}><ArrowUpRight size={16} /></a>}
        </li>
      ))}
    </ol>
  );
}

export default function ProductOverview() {
  const { id } = useParams();
  const [windowId, setWindowId] = useState("7d");
  const [related, setRelated] = useState([]);
  const page = useOverview({ api: "ecommerce-monitors", id, read, latestOf, relatedIds: related });
  const { data, monitor, live } = page;
  const tracks = useMemo(() => (data ? buildSellerTracks(data.sellerHistory, id) : []), [data, id]);
  // The other shops of this product refresh the page too.
  const ids = tracks.map((track) => track.id).join();
  const [knownIds, setKnownIds] = useState("");
  if (ids !== knownIds) { setKnownIds(ids); setRelated(ids ? ids.split(",") : []); }
  const group = data?.comparisons?.find((entry) => entry.listings.some((listing) => listing.monitorId === id));
  const board = data ? buildSellerBoard(group?.listings || [], tracks, id, live.now) : [];
  const cash = (value) => money(value, { currency: monitor.currency, fractionDigits: monitor.currencyFractionDigits });
  const own = tracks.find((track) => track.isTracked);
  const range = own ? priceRange(own.points, { now: live.now }) : null;
  const words = monitor && describeProduct({ monitor, board, range, now: live.now });
  const events = useMemo(() => priceEvents(data?.sellerHistory), [data]);
  const name = monitor?.extractedTitle || monitor?.productName;
  const addShop = monitor && `/client/ecommerce-monitors/new?${new URLSearchParams({ ...(monitor.projectId ? { projectId: monitor.projectId } : {}), productGroupName: monitor.productGroupName || monitor.productName, targetRegion: monitor.targetRegion })}`;
  const priced = board.some((row) => row.price != null);
  return (
    <MonitorFrame page={page} variant="product" title="Prices" section="E-commerce monitors" backTo="/client/ecommerce-monitors" serviceType="ECOMMERCE_MONITOR" historyTo={`/client/ecommerce-monitors/${id}/history`}
      restartTo={monitor && `/client/ecommerce-monitors/new?${new URLSearchParams({ productUrl: monitor.productUrl, targetRegion: monitor.targetRegion, intervalMinutes: monitor.intervalMinutes })}`}
      lastAt={monitor?.lastObservedAt}
      footer={priced && <><Link className="ps-btn-white" to={`/client/ecommerce-monitors/${id}/decision?as=sell`}>I sell this: find my price</Link><Link className="ps-btn-dark" to={`/client/ecommerce-monitors/${id}/decision?as=buy`}>I want to buy it</Link></>}>
      {words && (
        <article className={`ov-product is-${words.tone}`}>
          <div className="ov-product-head">
            {(monitor.productImageUrl || monitor.listing?.imageUrl) && <img src={monitor.productImageUrl || monitor.listing.imageUrl} alt="" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.style.display = "none"; }} />}
            <Headline words={words} note={!canRun(monitor) ? endedNote(monitor) : null}>{name}</Headline>
          </div>
          {priced && (
            <section className="ny-do">
              <h2>{board.length === 1 ? "The shop" : `${plural(board.length, "shop")}, cheapest first`}</h2>
              <Ladder rows={priceLadder(board)} cash={cash} now={live.now} />
              <p className="ny-aside">{board[0]?.includesDelivery ? "Prices include delivery. " : "Delivery cost is not included, because not every shop states it. "}<Link to={addShop}>Add another shop</Link></p>
            </section>
          )}
          {priced && (
            <div className="ov-pair">
              <section className="ny-do">
                <div className="ov-head"><h2>How the prices moved</h2><Segmented label="Time shown" options={PRICE_WINDOWS} value={windowId} onChange={setWindowId} /></div>
                <PriceRace tracks={tracks} money={cash} live={live} windowId={windowId} now={live.now} />
              </section>
              <section className="ny-do">
                <h2>Latest changes</h2>
                {events.length ? (
                  <ul className="ov-moves">
                    {events.map((event) => (
                      <li key={event.id}><b>{event.seller}</b><time>{clock(event.at)}</time><p>{event.stock === true ? "In stock again" : event.stock === false ? "Sold out" : <>{event.to < event.from ? "Lowered" : "Raised"} the price from {cash(event.from)} to <strong>{cash(event.to)}</strong></>}</p></li>
                    ))}
                  </ul>
                ) : <p className="ny-aside">No price or stock has changed since you started.</p>}
              </section>
            </div>
          )}
        </article>
      )}
    </MonitorFrame>
  );
}
