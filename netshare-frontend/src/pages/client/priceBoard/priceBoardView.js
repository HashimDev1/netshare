/**
 * The e-commerce list by product instead of by monitor: one row holds every shop that sells it.
 * Only stored prices are used. A sold-out shop never counts as the best price.
 */
import { priceLadder } from "../overview/overviewView.js";
import { currencyFractionDigits } from "../ecommerceMonitorView.js";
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

/** The price on the shop's category page, shown until the first check has read the product page. */
const listedPrice = (shops) => shops.map((shop) => shop.listing).filter((listing) => isNum(listing?.priceMinorUnits) && listing.currency)
  .sort((a, b) => Number(a.inStock === false) - Number(b.inStock === false) || a.priceMinorUnits - b.priceMinorUnits)[0] || null;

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
    const waiting = rows.every((row) => row.price == null) && !failing.length;
    return {
      key, name: known.extractedTitle || known.sharedProductName || known.productName, imageUrl: shops.find((shop) => shop.productImageUrl)?.productImageUrl || shops.find((shop) => shop.listing?.imageUrl)?.listing.imageUrl || null,
      currency: known.currency, fractionDigits: known.currencyFractionDigits,
      shops: ladder, best, spread: buyable.length > 1 ? buyable[buyable.length - 1].price - best.price : null,
      soldOut: !best && rows.some((row) => row.stock === false), waiting, listed: waiting ? listedPrice(shops) : null,
      since: Math.min(...shops.map((shop) => timeOf(shop.createdAt)).filter(isNum)),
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

/** What to say when nothing moved. A product added yesterday can't have been "the same for 14 days". */
export function stillText(product, now) {
  if (product.waiting) return "First check is running";
  return now - product.since < 14 * DAY ? "No change yet" : "No change in 14 days";
}

// ── Adding a whole category ───────────────────────────────────────────

export const offerCash = (offer, value = offer.priceMinorUnits) => (value == null || !offer.currency ? null : money(value, { currency: offer.currency }));

/** Percent below the price the shop crossed out, or null when it shows none. */
export const reduction = (offer) => (isNum(offer?.priceMinorUnits) && offer.oldPriceMinorUnits > offer.priceMinorUnits ? Math.round((1 - offer.priceMinorUnits / offer.oldPriceMinorUnits) * 100) || null : null);

/** The offer that speaks for a product: the cheapest one that can be bought, else the cheapest one. */
export const leadOffer = (product) => [...product.offers].sort((a, b) => Number(a.inStock === false) - Number(b.inStock === false) || (a.priceMinorUnits ?? Infinity) - (b.priceMinorUnits ?? Infinity) || 0)[0];
const shopsOf = (product) => product.offers.length + (product.alsoWatchedAt?.length || 0);

export const CATALOG_FILTERS = [
  { id: "all", label: "All", test: () => true },
  { id: "stock", label: "In stock", test: (product) => product.offers.some((offer) => offer.inStock === true) },
  { id: "sold_out", label: "Sold out", test: (product) => product.offers.every((offer) => offer.inStock === false) },
  { id: "reduced", label: "Reduced", test: (product) => product.offers.some((offer) => reduction(offer) != null) },
  { id: "compare", label: "At several shops", test: (product) => shopsOf(product) > 1 },
];
const byPrice = (sign) => (a, b) => {
  const [first, second] = [leadOffer(a).priceMinorUnits, leadOffer(b).priceMinorUnits];
  return Number(first == null) - Number(second == null) || sign * ((first ?? 0) - (second ?? 0));
};
const bestReduction = (product) => Math.max(0, ...product.offers.map((offer) => reduction(offer) || 0));
export const CATALOG_SORTS = [
  { id: "shop", label: "Order of the shop" },
  { id: "cheap", label: "Lowest price first", compare: byPrice(1) },
  { id: "dear", label: "Highest price first", compare: byPrice(-1) },
  { id: "reduced", label: "Biggest reduction first", compare: (a, b) => bestReduction(b) - bestReduction(a) },
];

export function catalogView(products, { filter = "all", sort = "shop", search = "" } = {}) {
  const query = search.trim().toLowerCase();
  const rule = CATALOG_FILTERS.find((entry) => entry.id === filter) || CATALOG_FILTERS[0];
  const shown = products.filter((product) => rule.test(product) && (!query || product.name.toLowerCase().includes(query)));
  const compare = CATALOG_SORTS.find((entry) => entry.id === sort)?.compare;
  return compare ? shown.sort(compare) : shown;
}

// A cell that starts like a formula would run when the file is opened in a spreadsheet.
const cell = (value) => { const text = value == null ? "" : String(value); return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`; };
/** One line per product and shop, ready for a spreadsheet. */
export function catalogCsv(products, shops) {
  const rows = products.flatMap((product) => product.offers.map((offer) => {
    const before = reduction(offer) == null ? null : offer.oldPriceMinorUnits / 10 ** currencyFractionDigits(offer.currency);
    return [product.name, shops[offer.shop]?.name, offer.price, before, offer.currency, offer.inStock == null ? "" : offer.inStock ? "yes" : "no", offer.url, offer.imageUrl];
  }));
  return `\uFEFF${[["Product", "Shop", "Price", "Price before", "Currency", "In stock", "Link", "Picture"], ...rows].map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}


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
