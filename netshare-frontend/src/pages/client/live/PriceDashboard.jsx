import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, Package } from "lucide-react";
import { formatMinorUnits } from "../ecommerceMonitorView";
import { CheckLog, Empty, Panel, Segmented, Stats } from "./LiveParts";
import { ago, clock, span } from "./format";
import useWidth from "./useWidth";
import { buildSellerBoard, buildSellerTracks, checkHealth, priceMove, priceRange, PRICE_WINDOWS, stepSegments } from "./liveInsights";

/* ── Price race ── */

const H = 262;
const TOP = 16;
const BOTTOM = 214;

/** Step lines on a real time axis: a price holds until a check sees another one. */
export function PriceRace({ tracks, money, live, windowId, now }) {
  const [ref, width] = useWidth();
  const [hoverX, setHoverX] = useState(null);
  const withPrice = tracks.filter((t) => t.points.some((p) => p.price != null));
  if (!withPrice.length) return <div ref={ref}><Empty>The first price draws the start of this line.</Empty></div>;

  const allTimes = tracks.flatMap((t) => t.points.map((p) => p.at));
  const newest = Math.max(...allTimes);
  // A stopped monitor ends at its last check. Drawing on to "now" would claim prices nobody measured.
  const end = live.isLive ? Math.max(now, newest) : newest;
  const ms = PRICE_WINDOWS.find((w) => w.id === windowId)?.ms;
  const oldest = Math.min(...allTimes);
  const start = Math.min(ms ? Math.max(end - ms, oldest) : oldest, end - 60_000);

  const lines = withPrice.map((t) => ({ ...t, segments: stepSegments(t.points, { start, end }) }))
    .sort((a, b) => Number(a.isTracked) - Number(b.isTracked));
  const prices = lines.flatMap((l) => l.segments.flatMap((s) => s.map((p) => p.price)));
  const left = 8;
  const right = width - Math.min(150, width * 0.28);
  if (!prices.length) return <div ref={ref}><Empty>No price was recorded in this window.</Empty></div>;
  const [lo, hi] = [Math.min(...prices), Math.max(...prices)];
  const pad = Math.max((hi - lo) * 0.12, hi * 0.01, 1);
  const y = (v) => BOTTOM - ((v - (lo - pad)) / (hi - lo + pad * 2)) * (BOTTOM - TOP);
  const x = (t) => left + ((t - start) / (end - start)) * (right - left);

  const pathOf = (segment, isLast, soldOut) => {
    let d = `M${x(segment[0].at).toFixed(1)} ${y(segment[0].price).toFixed(1)}`;
    for (const p of segment.slice(1)) d += `H${x(p.at).toFixed(1)}V${y(p.price).toFixed(1)}`;
    return isLast && !soldOut ? `${d}H${x(end).toFixed(1)}` : d;
  };
  const lastKnown = (line) => [...line.points].reverse().find((p) => p.ok) || null;

  // Labels at the line ends, pushed apart so they never overlap.
  const labels = lines.filter((l) => l.segments.length).map((l) => {
    const seg = l.segments[l.segments.length - 1];
    return { id: l.id, text: l.seller, isTracked: l.isTracked, soldOut: lastKnown(l)?.stock === false, price: seg[seg.length - 1].price, y: y(seg[seg.length - 1].price) };
  }).sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i += 1) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 30);
  const spill = labels.length ? labels[labels.length - 1].y - (BOTTOM + 4) : 0;
  if (spill > 0) {
    labels[labels.length - 1].y -= spill;
    for (let i = labels.length - 2; i >= 0; i -= 1) labels[i].y = Math.min(labels[i].y, labels[i + 1].y - 30);
  }

  const at = hoverX == null ? null : start + ((hoverX - left) / (right - left)) * (end - start);
  const readings = at == null ? [] : lines.map((l) => {
    const before = l.points.filter((p) => p.ok && p.at <= at);
    const p = before[before.length - 1];
    return { id: l.id, seller: l.seller, isTracked: l.isTracked, text: !p ? "no price yet" : p.stock === false ? "sold out" : p.price != null ? money(p.price) : "no price", sort: p?.price ?? Infinity };
  }).sort((a, b) => a.sort - b.sort);
  const move = (clientX, box) => setHoverX(Math.min(right, Math.max(left, clientX - box.left)));
  const sameDay = new Date(start).toDateString() === new Date(end).toDateString();

  return (
    <div ref={ref} className="lv-plot">
      <svg width={width} height={H} role="group" tabIndex={0} aria-label={`Prices of ${lines.map((l) => l.seller).join(", ")} from ${money(lo)} to ${money(hi)}. Use the arrow keys to read a moment.`}
        onPointerMove={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())} onPointerLeave={() => setHoverX(null)} onBlur={() => setHoverX(null)}
        onKeyDown={(e) => {
          const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!step) return;
          e.preventDefault();
          setHoverX((v) => Math.min(right, Math.max(left, (v ?? right) + step * ((right - left) / 40))));
        }}>
        <line className="lv-grid-line" x1={left} x2={right} y1={BOTTOM + 8} y2={BOTTOM + 8} />
        {(hi > lo ? [hi, lo] : [hi]).map((v) => <line key={v} className="lv-grid-line" x1={left} x2={right} y1={y(v)} y2={y(v)} />)}
        {lines.map((l) => (
          <g key={l.id} className={`lv-race${l.isTracked ? " is-tracked" : ""}`}>
            {l.segments.map((s, i) => <path key={i} d={pathOf(s, i === l.segments.length - 1, lastKnown(l)?.stock === false)} />)}
          </g>
        ))}
        {labels.map((l) => (
          <g key={l.id} className={`lv-race-label${l.isTracked ? " is-tracked" : ""}`}>
            <circle cx={right + 8} cy={l.y - 4} r="4" />
            <text x={right + 18} y={l.y - 3}>{l.text.length > 17 ? `${l.text.slice(0, 16)}…` : l.text}</text>
            <text className="lv-axis" x={right + 18} y={l.y + 11}>{l.soldOut ? "sold out" : money(l.price)}</text>
          </g>
        ))}
        {hoverX != null && <line className="lv-cross" x1={hoverX} x2={hoverX} y1={TOP - 8} y2={BOTTOM + 8} />}
        <text className="lv-axis" x={left} y={H - 14}>{clock(start, { day: !sameDay })}</text>
        <text className="lv-axis" x={right} y={H - 14} textAnchor="end">{live.isLive ? "now" : clock(end)}</text>
      </svg>
      {at != null && (
        <div className="lv-tip" style={{ left: Math.min(width - 120, Math.max(120, hoverX)) }}>
          <span>{clock(at)}</span>
          {readings.map((r) => <div key={r.id} className={r.isTracked ? "is-tracked" : undefined}>{r.seller}<b>{r.text}</b></div>)}
        </div>
      )}
    </div>
  );
}

/* ── Range ── */

export function RangeBar({ range, money }) {
  if (!range) return null;
  if (range.positionPercent == null) return <p className="lv-say">The price has been {money(range.current)} in all {range.checks} check{range.checks === 1 ? "" : "s"} of the last 30 days.</p>;
  const place = range.positionPercent <= 0 ? "This is the lowest price in 30 days." : range.positionPercent >= 100 ? "This is the highest price in 30 days."
    : `${money(range.current - range.low)} above the 30-day low.`;
  const avg = ((range.average - range.low) / (range.high - range.low)) * 100;
  return (
    <>
      <div className="lv-range" role="img" aria-label={`30-day range ${money(range.low)} to ${money(range.high)}, now ${money(range.current)}`}>
        <em style={{ left: `${avg}%` }} title={`Average of all checks: ${money(range.average)}`} />
        <i style={{ left: `${range.positionPercent}%` }} />
      </div>
      <div className="lv-range-ends"><span>Low {money(range.low)}</span><span>High {money(range.high)}</span></div>
      <p className="lv-say">{place} The average check saw {money(range.average)}.</p>
    </>
  );
}

/* ── Next move ── */

function NextMove({ move, money, addSellerTo }) {
  if (!move) return <Empty>A suggestion appears once this listing has a price.</Empty>;
  const add = <Link className="ps-btn-dark" to={addSellerTo}>Add another seller</Link>;
  switch (move.kind) {
    case "above": return (
      <>
        <p className="lv-hero-num is-warn">{money(move.amount)} above the cheapest</p>
        <p className="lv-say"><b>{move.seller}</b> sells it for {money(move.price)}. A {move.percent.toFixed(1)}% lower price would match it.</p>
      </>
    );
    case "tied": return (
      <>
        <p className="lv-hero-num">Tied for cheapest</p>
        <p className="lv-say"><b>{move.seller}</b> asks the same {money(move.price)}. Delivery, stock or service decides who gets the sale.</p>
      </>
    );
    case "room": return (
      <>
        <p className="lv-hero-num is-good">{money(move.amount)} of room</p>
        <p className="lv-say">This listing is the cheapest in stock. The next seller, <b>{move.seller}</b>, asks {money(move.price)}, so the price could rise by almost that much and stay lowest.</p>
      </>
    );
    case "stale": return <p className="lv-say">The last check could not confirm this price, so it is not compared. A suggestion returns with the next good check.</p>;
    case "own_out_of_stock": return (
      <>
        <p className="lv-hero-num is-bad">Sold out here</p>
        <p className="lv-say">Buyers can still get it from <b>{move.seller}</b> for {money(move.price)}.</p>
      </>
    );
    case "no_rival_in_stock": return (
      <>
        <p className="lv-hero-num is-good">No rival can sell it now</p>
        <p className="lv-say">The other sellers are sold out or have no current price.</p>
      </>
    );
    default: return (
      <>
        <p className="lv-say">Only one seller is tracked. Add the same product at a competitor to see your rank, the price gap and who is sold out.</p>
        {add}
      </>
    );
  }
}

/* ── Seller board ── */

function StockTrail({ points }) {
  const known = points.filter((p) => p.ok || p.stock != null);
  const text = known.length ? `${known.filter((p) => p.stock === true).length} of the last ${known.length} checks in stock` : "No stock history";
  return (
    <span className="lv-trail" role="img" aria-label={text} title={text}>
      {points.map((p) => <i key={p.at} className={!p.ok ? "is-failed" : p.stock === true ? "is-in" : p.stock === false ? "is-out" : undefined} />)}
    </span>
  );
}

function SellerBoard({ board, money, now }) {
  const own = board.find((r) => r.isTracked);
  return (
    <div className="lv-board-wrap">
      <table className="lv-board">
        <thead><tr><th>#</th><th>Seller</th><th>Price</th><th>Gap to this listing</th><th>24 h</th><th>Stock, last checks</th><th>Seen</th></tr></thead>
        <tbody>
          {board.map((row) => (
            <tr key={row.id} className={row.isTracked ? "is-tracked" : undefined}>
              <td>{row.place ?? "—"}</td>
              <td>
                {row.isTracked ? <b>{row.seller}</b> : <Link to={`/client/ecommerce-monitors/${row.id}`}>{row.seller}</Link>}
                {row.isTracked && <span className="lv-tag">This listing</span>}
                {row.isBest && <span className="lv-tag is-good">Cheapest</span>}
              </td>
              {/* Keyed by price, so a new price flashes once. */}
              <td key={row.price ?? "none"} className="lv-flash"><b>{row.price == null ? "—" : money(row.price)}</b></td>
              <td>{row.isTracked || row.gap == null || own?.price == null ? "—" : row.gap === 0 ? "same" : `${money(Math.abs(row.gap))} ${row.gap > 0 ? "more" : "less"}`}</td>
              <td>{row.move24h == null ? "—" : row.move24h === 0 ? "no move" : (
                <span className="lv-move">{row.move24h < 0 ? <ArrowDown size={13} aria-label="down" /> : <ArrowUp size={13} aria-label="up" />}{money(Math.abs(row.move24h))}</span>
              )}</td>
              <td><StockTrail points={row.history} /> {row.neverRead ? "Not read yet" : row.stock === false ? "Sold out" : row.stock === true ? "In stock" : "Not stated"}</td>
              <td>{row.lastAt ? ago(now - new Date(row.lastAt).getTime()) : "not yet"}{row.isStale && <small> · old price</small>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Dashboard ── */

export default function PriceDashboard({ monitor, listings, sellerHistory, observations, changes, image, live, addSellerTo }) {
  const { now } = live;
  const id = String(monitor._id);
  const [windowId, setWindowId] = useState("7d");
  const [brokenImage, setBrokenImage] = useState(null);
  const money = (minor) => formatMinorUnits(minor, monitor.currency, monitor.currencyFractionDigits);
  const tracks = useMemo(() => buildSellerTracks(sellerHistory, id), [sellerHistory, id]);
  const own = tracks.find((t) => t.isTracked);
  const range = useMemo(() => priceRange(own?.points, { now }), [own, now]);
  const board = useMemo(() => buildSellerBoard(listings, tracks, id, now), [listings, tracks, id, now]);
  const health = useMemo(() => checkHealth(observations, now), [observations, now]);
  const price = monitor.currentPriceMinorUnits;
  const ownRow = board.find((r) => r.isTracked);
  const failure = health.lastFailure?.failure || (health.lastFailure ? monitor.lastFailure : null);
  const delivered = ownRow?.includesDelivery && ownRow.price !== price ? ownRow.price : null;
  // Nothing was ever read, so charts would be empty. The page explains the problem instead.
  const neverRead = health.total > 0 && health.good === 0;
  const log = useMemo(() => [...observations].filter((o) => ["observed", "failed"].includes(o.status))
    .sort((a, b) => b.sequence - a.sequence).slice(0, 6).map((o) => ({
      id: o.sequence, at: o.completedAt || o.scheduledAt,
      tone: o.status === "failed" ? "bad" : "good",
      title: o.status === "failed" ? "No price read" : formatMinorUnits(o.priceMinorUnits, monitor.currency, monitor.currencyFractionDigits),
      value: o.status === "failed" ? (o.httpStatus ? `HTTP ${o.httpStatus}` : "") : o.stockAvailable === true ? "In stock" : o.stockAvailable === false ? "Sold out" : "Stock not stated",
      note: o.status === "failed" ? o.failure?.message : null,
    })), [observations, monitor.currency, monitor.currencyFractionDigits]);
  const outNow = board.filter((r) => r.stock === false).length;

  return (
    <>
      <Panel span={4} className="lv-ticket">
        <div className="lv-ticket-top">
          {image && image !== brokenImage ? <img src={image} alt="" onError={() => setBrokenImage(image)} /> : <span className="lv-ticket-ph"><Package size={26} aria-hidden="true" /></span>}
          <div>
            <p className="lv-ticket-seller">{monitor.seller || monitor.websiteDomain}</p>
            <p key={price ?? "none"} className="lv-price lv-flash">{price == null ? "No price yet" : money(price)}</p>
            <p className="lv-ticket-meta">
              {price == null ? (health.total ? `${health.total} check${health.total === 1 ? "" : "s"} tried` : "The first check has not finished")
                : [monitor.stockAvailable === true ? "In stock" : monitor.stockAvailable === false ? "Sold out" : "Stock not stated",
                  delivered != null ? `${money(delivered)} with delivery` : null,
                  range ? `same price for ${span(now - range.unchangedSince)}` : null].filter(Boolean).join(" · ")}
            </p>
          </div>
        </div>
        {health.failedInRow > 0 && (
          <p className="lv-alert">
            <b>{health.failedInRow === 1 ? "The last check failed." : `The last ${health.failedInRow} checks failed.`}</b>{" "}
            {failure ? `${failure.message} ${failure.suggestedAction || ""}` : "No price could be read."}
            {health.lastGoodAgoMs != null && ` The price above is from ${ago(health.lastGoodAgoMs)}.`}
          </p>
        )}
        <RangeBar range={range} money={money} />
        {!neverRead && (
          <div className="lv-ticket-move">
            <h3>Your next move</h3>
            <NextMove move={priceMove(board)} money={money} addSellerTo={addSellerTo} />
          </div>
        )}
      </Panel>

      {neverRead && tracks.length < 2 ? (
        <Panel span={8} className="lv-hero" title="This page can't be read yet" meta={`${health.total} check${health.total === 1 ? "" : "s"} tried`}>
          <ol className="lv-steps">
            <li><b>Open the page yourself:</b> <a href={monitor.productUrl} target="_blank" rel="noreferrer">{monitor.websiteDomain || monitor.productUrl}</a>. If it doesn&apos;t show the product, the address is wrong or old.</li>
            <li><b>It opens for you?</b> Then the shop is probably blocking automatic checks. Try another shop that sells the same product.</li>
            <li><b>Stop the checks</b> with Cancel, and <Link to={addSellerTo}>add another shop</Link>.</li>
          </ol>
        </Panel>
      ) : <Panel span={8} className="lv-hero" title={tracks.length > 1 ? "Price race" : "Price line"}
        actions={<Segmented label="Time window" options={PRICE_WINDOWS} value={windowId} onChange={setWindowId} />}>
        <PriceRace tracks={tracks} money={money} live={live} windowId={windowId} now={now} />
      </Panel>}

      {!(neverRead && board.length < 2) && <Panel span={12} title="Sellers right now" meta={board[0]?.includesDelivery ? "price with delivery" : "item price, delivery not included"}>
        <SellerBoard board={board} money={money} now={now} />
      </Panel>}

      <Panel span={12} title={changes.length || !log.length ? "Market tape" : "Latest checks"} meta={changes.length || log.length ? "newest first" : null}>
        {changes.length === 0 ? (log.length ? <CheckLog rows={log} /> : <Empty>Price moves, restocks, sell-outs and promotions of every seller are listed here as they happen.</Empty>) : (
          <ol className="lv-feed lv-tape">
            {/* A price move is good or bad depending on who sells, so it carries no state colour. */}
            {changes.slice(0, 6).map((item) => (
              <li key={item.id} className={`is-${/price-/.test(item.id) ? "neutral" : item.tone}`}>
                <b>{item.title}</b>{item.sub && <span>{item.sub}</span>}<time>{ago(now - new Date(item.at).getTime())}</time>
              </li>
            ))}
          </ol>
        )}
      </Panel>

      <Panel span={12} className="lv-flush">
        <Stats items={[
          { label: "Rank among sellers in stock", value: ownRow?.place ? `${ownRow.place} of ${board.filter((r) => r.place).length}` : "—" },
          { label: "Price moves seen", value: changes.filter((c) => String(c.id).includes("price-")).length, note: "all sellers" },
          { label: "Sold out now", value: board.every((r) => r.neverRead) ? "—" : `${outNow} of ${board.length}`, tone: outNow ? "warn" : null },
          { label: "Checks that found a price", value: health.percent == null ? "—" : `${Math.round(health.percent)}%`, note: `${health.good} of ${health.total}` },
          { label: "Last good price", value: health.lastGoodAgoMs == null ? "—" : ago(health.lastGoodAgoMs) },
        ]} />
      </Panel>
    </>
  );
}
