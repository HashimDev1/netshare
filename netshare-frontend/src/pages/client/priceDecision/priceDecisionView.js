/**
 * Words and sums for the price decision of one product. Prices are whole minor units, as the server stores them.
 * A shop without stock or without a recent price is never used to suggest a price.
 */
import { clock, span } from "../live/format.js";
import { money } from "../needsYou/decisionView.js";

const DAY_MS = 86_400_000;
const timeOf = (v) => new Date(v ?? NaN).getTime();

export const decisionPath = (monitorId, as) => `/client/ecommerce-monitors/${monitorId}/decision${as ? `?as=${as}` : ""}`;

/** "17,900.50" typed by a client becomes 1790050, or null when it is not a price. */
export function toMinor(text, digits) {
  const clean = String(text ?? "").replace(/[,\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  const minor = Math.round(Number(clean) * 10 ** digits);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}
export const toInput = (minor, digits) => (minor == null ? "" : String(minor / 10 ** digits));

/** An empty field means that no profit is asked for. */
export function toPercent(text) {
  const clean = String(text ?? "").trim();
  const value = Number(clean);
  return clean && Number.isFinite(value) && value >= 0 && value <= 90 ? value : null;
}

/** A small, round step below another price: 50 below 17,900 and 0.05 below 29. */
export function stepBelow(price, digits) {
  const units = price / 10 ** digits;
  return Math.max(1, Math.round(5 * 10 ** (Math.floor(Math.log10(units)) - 3 + digits)));
}

/** The lowest price that still leaves the profit the client asks for. */
export function lowestPrice(cost, marginPercent, digits) {
  if (cost == null) return null;
  const exact = (cost * 100) / (100 - (marginPercent || 0));
  const round = exact >= 100 * 10 ** digits ? 10 ** digits : 1;
  // Without this, 1.1 / 1 style leftovers would push an exact price one step up.
  return Math.ceil(Number((exact / round).toFixed(6))) * round;
}

const canSell = (shop) => shop.recent && shop.stock !== false;

/**
 * Everything the selling side needs to know.
 * state: pick | unread | sold_out | alone | above | tied | cheapest
 */
export function sellAdvice(data, { cost = null, marginPercent = null, strategy = null } = {}) {
  const digits = data.product.fractionDigits;
  const own = data.shops.find((shop) => shop.isMine) || null;
  const rivals = data.shops.filter((shop) => !shop.isMine && canSell(shop));
  const rival = rivals[0] || null;
  const floor = lowestPrice(cost, marginPercent, digits);
  if (!own || !own.recent) return { state: own ? "unread" : "pick", own, rival, rivals, floor, options: [], chosen: null };
  const now = own.price - own.fee;
  const state = own.stock === false ? "sold_out" : !rival ? "alone" : own.price > rival.price ? "above" : own.price === rival.price ? "tied" : "cheapest";
  const options = [];
  const add = (id, name, wanted) => {
    const price = floor != null && wanted < floor ? floor : wanted;
    if (price > 0 && !options.some((option) => option.price === price)) options.push({ id, name, price, held: price !== wanted });
  };
  options.push({ id: "keep", name: "Keep my price", price: now, held: false });
  if (rival) {
    const step = stepBelow(rival.price, digits);
    add("match", `Match ${rival.seller}`, rival.price - own.fee);
    add("beat", `Go ${money(step, data.product)} below ${rival.seller}`, rival.price - own.fee - step);
  }
  options.push(options.shift());
  const chosen = options.find((option) => option.id === strategy) || (state === "above" && options.find((option) => option.id === "match")) || options[options.length - 1];
  return { state, own, now, rival, rivals, floor, options, chosen };
}

const cheaperSoldOut = (data, own) => data.shops.find((shop) => !shop.isMine && shop.recent && shop.stock === false && shop.price < own.price);

/** @returns {{ tone, label, title, lead }} */
export function describeSelling(data, advice) {
  const { state, own, rival, rivals } = advice;
  const say = (minor) => money(minor, data.product);
  const move = rival?.lastMove;
  const moved = move && move.to < move.from ? ` They lowered it from ${say(move.from)} on ${clock(move.at)}.` : move && move.to > move.from ? ` They raised it from ${say(move.from)} on ${clock(move.at)}.` : "";
  switch (state) {
    case "pick": return { tone: "info", label: "Set up", title: "Which shop is yours?", lead: "NetShare then compares your price with the other shops and suggests a new one." };
    case "unread": return { tone: "warn", label: "Can't compare", title: "NetShare has no recent price from your shop", lead: "A suggestion comes back with the next good check of your page." };
    case "sold_out": return { tone: "warn", label: "Sold out", title: "You are sold out", lead: rival ? `Buyers can still get it from ${rival.seller} for ${say(rival.price)}.` : "No other watched shop has stock either." };
    case "alone": return data.shops.length > 1
      ? { tone: "good", label: "Only you", title: "You are the only shop with stock", lead: "Nobody else can sell it now, so you don't have to lower your price." }
      : { tone: "info", label: "One shop", title: "Only your shop is watched", lead: "Add the same product at another shop to compare prices." };
    case "above": {
      const gone = cheaperSoldOut(data, own);
      return {
        tone: "warn", label: "Above the cheapest", title: `${rival.seller} is ${say(own.price - rival.price)} cheaper than you`,
        lead: `You ask ${say(own.price)} and they ask ${say(rival.price)}.${moved}${gone && gone.price < rival.price ? ` ${gone.seller} asks even less but is sold out, so you don't need to match it.` : ""}`,
      };
    }
    case "tied": return { tone: "info", label: "Lowest price, shared", title: `You and ${rival.seller} have the lowest price`, lead: `Both ask ${say(own.price)}.${rivals[1] ? ` The next shop with stock is ${rivals[1].seller} at ${say(rivals[1].price)}.` : ""}` };
    default: return {
      tone: "good", label: "Lowest price", title: `You are ${say(rival.price - own.price)} cheaper than the next shop`,
      lead: `That is ${rival.seller} at ${say(rival.price)}. You can ask more and still not be the more expensive one.`,
    };
  }
}

/** Where the chosen price stands among the shops that can sell. */
export function placeText(price, { own, rivals }) {
  if (!rivals.length) return "No other shop has stock";
  const total = price + own.fee;
  const cheaper = rivals.filter((shop) => shop.price < total).length;
  const same = rivals.find((shop) => shop.price === total);
  if (cheaper) return `${cheaper} ${cheaper === 1 ? "shop" : "shops"} with stock ${cheaper === 1 ? "is" : "are"} cheaper`;
  return same ? `Same price as ${same.seller}, the lowest now` : `The lowest price of ${rivals.length + 1} shops with stock`;
}

/** What one sale earns at this price, and how much more or less has to be sold to earn the same as today. */
export function earnings(price, now, cost, product) {
  if (cost == null) return null;
  const each = price - cost;
  const today = now - cost;
  const each100 = Math.abs((each / price) * 100).toFixed(1).replace(/\.0$/, "");
  const text = each > 0 ? `You earn ${money(each, product)} on each one (${each100}%).` : each === 0 ? "You earn nothing on each one." : `You lose ${money(-each, product)} on each one.`;
  let volume = null;
  if (each > 0 && today > 0 && each !== today) {
    const change = (today / each - 1) * 100;
    // Rounded so that the promise always holds.
    const percent = change > 0 ? Math.ceil(change) : Math.floor(-change);
    if (percent >= 1) volume = change > 0 ? `To earn the same as today, you need to sell ${percent}% more.` : `You earn the same as today even if you sell ${percent}% less.`;
  }
  return { text, volume };
}

/** The state of a price the client says they set. */
export function proofNotice(proof, product, now) {
  if (proof?.state === "different") return { tone: "warn", text: `You set ${money(proof.price, product)}, but the check on ${clock(proof.seen.at)} found ${money(proof.seen.price, product)}. Buyers may not see your new price.` };
  if (proof?.state === "confirmed" && now - timeOf(proof.setAt) < DAY_MS) return { tone: "good", text: `Confirmed: buyers see your new price of ${money(proof.price, product)}.` };
  return null;
}

// ── Buying ──────────────────────────────────────────────────────────

const period = (range, now) => {
  const age = now - timeOf(range.since);
  return age >= (range.days - 1) * DAY_MS ? `in the last ${range.days} days` : age >= DAY_MS ? `in the last ${span(Math.floor(age / DAY_MS) * DAY_MS)}` : "since NetShare started watching";
};

export function buyAdvice(data, now = Date.now()) {
  const say = (minor) => money(minor, data.product);
  const { range } = data;
  const best = data.shops.find((shop) => !shop.isMine && canSell(shop)) || null;
  if (!best) return { best, tone: "warn", label: "No stock", title: "No watched shop can sell it now", lead: "NetShare tells you when a shop has stock again.", position: null };
  const today = `The best price you can get now is ${say(best.price)} at ${best.seller}${data.product.delivered ? ", with delivery" : ""}.`;
  const listed = best.price - best.fee;
  if (!range) return { best, tone: "info", label: "Best price now", title: `${best.seller} has the best price now`, lead: today, position: null };
  const when = period(range, now);
  const spread = Math.max(range.high.price, listed) - Math.min(range.low.price, listed);
  const position = spread > 0 ? Math.min(100, Math.max(0, ((listed - range.low.price) / spread) * 100)) : null;
  if (position == null) return { best, tone: "info", label: "No change", title: `The price hasn't moved ${when}`, lead: today, position, when };
  if (listed <= range.low.price) return { best, tone: "good", label: "Good time", title: `${best.seller} has the lowest price ${when}`, lead: `${today} The highest was ${say(range.high.price)}.`, position, when };
  return {
    best, tone: "info", label: "It was cheaper", title: `${say(listed - range.low.price)} above the lowest price ${when}`,
    lead: `${today} It was ${say(range.low.price)} at ${range.low.seller} on ${clock(range.low.at)}.`, position, when,
  };
}

/** What a target price means, from prices that were really seen. */
export function targetNote(target, data, advice) {
  if (target == null) return "NetShare then tells you as soon as one of these shops asks this price or less.";
  const { best, when } = advice;
  if (best && best.price - best.fee <= target) return `${best.seller} already sells it at this price or less.`;
  if (!data.range) return "NetShare has not seen enough prices to say how likely this is.";
  return data.range.low.price <= target ? `It was this cheap at least once ${when || "before"}.` : `No watched shop was this cheap ${when || "before"}.`;
}

// ── Table ────────────────────────────────────────────────────────────

/** One line per shop. `base` is the price the others are compared with. */
export function shopRows(data, base, now = Date.now(), baseText = null) {
  return data.shops.map((shop) => {
    const isBase = shop.monitorId === base?.monitorId;
    const gap = shop.price != null && base != null && !isBase ? shop.price - base.price : null;
    return {
      ...shop,
      gapText: isBase ? baseText : gap == null ? null : gap === 0 ? "Same price" : `${money(Math.abs(gap), data.product)} ${gap < 0 ? "less" : "more"}`,
      stockText: shop.price == null ? "Not read yet" : !shop.recent ? `Old price, seen ${span(now - timeOf(shop.at))} ago` : shop.stock === false ? "Sold out" : shop.stock === true ? "In stock" : "Stock not stated",
    };
  });
}
