/**
 * The e-commerce list by product instead of by monitor: one row holds every shop that sells it.
 * Only stored prices are used. A sold-out shop never counts as the best price.
 */
import { priceLadder } from "../overview/overviewView.js";
import { money } from "../needsYou/decisionView.js";

const DAY = 86_400_000;
const timeOf = (v) => new Date(v ?? NaN).getTime();
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const running = (monitor) => ["active", "paused"].includes(monitor.status);
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export const shopName = (monitor) => monitor.seller || String(monitor.websiteDomain || "").replace(/^www\./, "") || "Shop";
export const cashOf = (product) => (value) => money(value, { currency: product.currency, fractionDigits: product.fractionDigits });

/** A page can be watched twice, for example after a monitor has ended. The newest reading speaks for it. */
const onePerPage = (monitors) => {
  const pages = new Map();
  for (const monitor of monitors) {
    const key = monitor.page || monitor.productUrl;
    const known = pages.get(key);
    if (!known || (timeOf(monitor.lastObservedAt) || 0) > (timeOf(known.lastObservedAt) || 0)) pages.set(key, { ...monitor, watched: running(monitor) || known?.watched === true });
    else if (running(monitor)) known.watched = true;
  }
  return [...pages.values()];
};

const lastMove = (shops) => shops.filter((shop) => shop.activity?.lastChange)
  .map((shop) => ({ ...shop.activity.lastChange, at: timeOf(shop.activity.lastChange.at), shop: shopName(shop) }))
  .sort((a, b) => b.at - a.at)[0] || null;

/** @returns one entry per product, the ones that need a look first. */
export function productBoard(monitors, now = Date.now()) {
  const groups = new Map();
  for (const monitor of monitors) {
    const key = `${String(monitor.sharedProductName || monitor.productName).toLowerCase()}|${monitor.currencyPending ? "" : monitor.currency}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(monitor);
  }
  // A shop without a price yet has no currency, and belongs to the product with the same name.
  for (const [key, list] of groups) {
    if (!key.endsWith("|")) continue;
    const home = [...groups.keys()].find((other) => other !== key && other.startsWith(key));
    if (home) { groups.get(home).push(...list); groups.delete(key); }
  }
  return [...groups.entries()].map(([key, list]) => {
    const shops = onePerPage(list);
    const known = shops.find((shop) => !shop.currencyPending) || shops[0];
    const rows = shops.map((shop) => ({ id: String(shop._id), seller: shopName(shop), price: isNum(shop.currentPriceMinorUnits) ? shop.currentPriceMinorUnits : null, stock: shop.stockAvailable ?? null, isStale: shop.isStale === true, at: shop.lastObservedAt }));
    const buyable = rows.filter((row) => row.price != null && row.stock !== false && !row.isStale).sort((a, b) => a.price - b.price);
    const rank = (row) => (buyable.includes(row) ? 0 : row.price != null ? 1 : 2);
    const best = buyable[0] || null;
    const ladder = priceLadder([...rows].sort((a, b) => rank(a) - rank(b) || (a.price ?? 0) - (b.price ?? 0)).map((row) => ({ ...row, isBest: best != null && buyable.includes(row) && row.price === best.price, place: buyable.includes(row) ? 1 : null })));
    const move = lastMove(shops);
    const watched = shops.some((shop) => shop.watched);
    const failing = shops.filter((shop) => shop.watched && shop.lastFailure);
    return {
      key, name: known.extractedTitle || known.sharedProductName || known.productName, imageUrl: shops.find((shop) => shop.productImageUrl)?.productImageUrl || null,
      currency: known.currency, fractionDigits: known.currencyFractionDigits,
      shops: ladder, best, spread: buyable.length > 1 ? buyable[buyable.length - 1].price - best.price : null,
      soldOut: !best && rows.some((row) => row.stock === false), waiting: rows.every((row) => row.price == null) && !failing.length,
      failing: failing.length, move, movedToday: move != null && now - move.at < DAY, watched,
      projectIds: [...new Set(list.map((monitor) => String(monitor.projectId || "")).filter(Boolean))],
      // The page of the product opens on a shop that is still watched when there is one.
      openId: String((shops.find((shop) => shop.watched && best && String(shop._id) === best.id) || shops.find((shop) => shop.watched) || shops[0])._id),
      // Sellers without a readable name share one site address, so shops are counted by name.
      sellers: rows.map((row) => row.seller),
    };
  }).sort((a, b) => Number(b.watched) - Number(a.watched) || Number(b.movedToday) - Number(a.movedToday) || b.shops.length - a.shops.length || a.name.localeCompare(b.name));
}

export const FILTERS = [
  { id: "all", label: "All", test: () => true },
  { id: "moved", label: "Changed today", test: (product) => product.movedToday },
  { id: "compare", label: "Several shops", test: (product) => product.shops.length > 1 },
  { id: "sold_out", label: "Sold out", test: (product) => product.shops.some((shop) => shop.stock === false) },
  { id: "failing", label: "Can't read", test: (product) => product.failing > 0 },
];

/** The page in one sentence. */
export function boardSummary(products) {
  const watched = products.filter((product) => product.watched);
  if (!watched.length) return products.length ? "None of these products is watched any more." : "";
  const shops = new Set(watched.flatMap((product) => product.sellers)).size;
  const moved = watched.filter((product) => product.movedToday).length;
  const soldOut = watched.filter((product) => product.soldOut).length;
  return [`You watch ${plural(watched.length, "product")} at ${plural(shops, "shop")}.`,
    moved ? `${plural(moved, "product")} changed in the last 24 hours.` : "Nothing changed in the last 24 hours.",
    soldOut ? `${plural(soldOut, "product")} can't be bought anywhere now.` : null].filter(Boolean).join(" ");
}

export function moveText(move) {
  if (!move) return null;
  const percent = move.percent == null ? "" : ` by ${Math.abs(Number(move.percent)).toFixed(1).replace(/\.0$/, "")}%`;
  return {
    price_down: `${move.shop} went down${percent}`, price_up: `${move.shop} went up${percent}`, restocked: `${move.shop} has stock again`, out_of_stock: `${move.shop} sold out`,
    promotion_started: `${move.shop} started an offer`, promotion_ended: `${move.shop} ended an offer`,
  }[move.kind] || null;
}

// ── Adding a whole category ───────────────────────────────────────────

export const RHYTHMS = [
  { id: "6h", label: "Every 6 hours", minutes: 360, perDay: 4 },
  { id: "1h", label: "Every hour", minutes: 60, perDay: 24 },
  { id: "12h", label: "Every 12 hours", minutes: 720, perDay: 2 },
  { id: "24h", label: "Once a day", minutes: 1440, perDay: 1 },
];
export const DAYS = [1, 3, 7, 14, 30];

export const offerKey = (offer) => offer.url;
export const freeOffers = (products) => products.flatMap((product) => product.offers.filter((offer) => !offer.watched).map((offer) => ({ ...offer, name: product.name })));

export function planCost({ pages, rhythm, days, creditsPerCheck }) {
  const checks = Math.max(1, rhythm.perDay * days);
  return { checks, credits: pages * checks * creditsPerCheck };
}
