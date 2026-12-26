/**
 * Words for the "Needs you" page. The server sends facts; every sentence a client reads is written here.
 * A fact that was not measured is left out, never guessed.
 */
import { formatMinorUnits } from "../ecommerceMonitorView.js";
import { span } from "../live/format.js";

const HOUR = 3_600_000;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const timeOf = (v) => new Date(v ?? NaN).getTime();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listOf = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

const PATHS = { uptime: "uptime-monitors", content_change: "content-monitors", ecommerce: "ecommerce-monitors" };
const SERVICE = { uptime: "Uptime", content_change: "Content change", ecommerce: "E-commerce" };

export const monitorPath = (kind, id) => `/client/${PATHS[kind]}/${id}`;
export const incidentPath = (monitorId, sequence) => `/client/uptime-monitors/${monitorId}/incidents/${sequence}`;

export function shortUrl(url) {
  try {
    const { hostname, pathname } = new URL(url);
    return `${hostname.replace(/^www\./, "")}${pathname === "/" ? "" : pathname.replace(/\/$/, "")}`;
  } catch { return String(url || ""); }
}

/** "Rs17,900", with decimals only when the price has them. */
export const money = (minor, facts) => {
  const text = formatMinorUnits(minor, facts.currency, facts.fractionDigits);
  return text === "Not recorded" ? null : text.replace(/\.0+$/, "");
};

/** The name the client gave the monitor, or its address. */
export const nameOf = (item) => (item.name && !/^https?:\/\//i.test(item.name) ? item.name : shortUrl(item.url));

// ── Uptime ───────────────────────────────────────────────────────────

export const VISIT_STEPS = [
  { key: "address", label: "Find the address" },
  { key: "connect", label: "Connect" },
  { key: "secure", label: "Secure connection" },
  { key: "answer", label: "Server answers" },
  { key: "content", label: "Right page" },
];

/** Every step of one visit: done | failed | not_reached, with its time when it was measured. */
export function visitSteps(item) {
  const failed = VISIT_STEPS.findIndex((step) => step.key === item.facts.step);
  const secure = /^https:/i.test(item.url || "");
  return VISIT_STEPS.map((step, index) => ({ ...step, state: index < failed ? "done" : index === failed ? "failed" : "not_reached", ms: index < failed ? item.facts.stepTimes?.[step.key] ?? null : null }))
    .filter((step) => step.key !== "secure" || secure);
}

const HTTP_HELP = [
  [(s) => s === 401 || s === 403, "The server refuses the visit.", ["Check whether a firewall or login rule blocks visitors.", "Open the page in a private browser window to see what a new visitor sees."]],
  [(s) => s === 404 || s === 410, "The server says this page doesn't exist.", ["Restore the page, or redirect the old address to the new one.", "If the page moved on purpose, create a monitor for its new address."]],
  [(s) => s === 429, "The server says it gets too many visits.", ["Raise the request limit, or check less often."]],
  [(s) => s >= 500, "The server is reachable, but the software behind the page isn't working.", ["Restart the website or its app in your hosting panel.", "If the problem began right after an update, undo that update."]],
];

const STEP_HELP = {
  address: ["The domain name doesn't lead to a server.", ["Check that the domain hasn't expired.", "Check the DNS records at your domain provider."]],
  connect: ["The address is found, but the server doesn't accept connections.", ["Check in your hosting panel that the server is running.", "Check that a firewall doesn't block web traffic."]],
  secure: ["The server is running, but a secure connection fails.", ["Check that the SSL certificate is valid and hasn't expired.", "Install the full certificate chain."]],
  answer: ["The connection opens, but the server sends no answer in time.", ["Check whether the server is overloaded.", "Restart the website or its app in your hosting panel."]],
  content: ["The page opens, but the text you watch for isn't on it.", ["Open the page and check that it shows the right content.", "If the text changed on purpose, create a monitor with the new text."]],
};

export function outageHelp({ step, httpStatus, expectedStatusCode }) {
  if (step === "answer" && httpStatus != null) {
    const known = HTTP_HELP.find(([test]) => test(httpStatus));
    if (known) return { cause: known[1], steps: known[2] };
    return { cause: `The server answers, but not with the code ${expectedStatusCode ?? 200} you expect.`, steps: ["Open the page and check where it leads.", "If this answer is right, create a monitor that expects it."] };
  }
  const [cause, steps] = STEP_HELP[step] || STEP_HELP.connect;
  return { cause, steps };
}

const placesText = (places) => {
  const down = places.filter((p) => p.state === "down").map((p) => p.label);
  const up = places.filter((p) => p.state !== "down").map((p) => p.label);
  if (places.length < 2) return null;
  if (!down.length) return null;
  if (!up.length) return `It fails from ${listOf(down)}, so it isn't one network.`;
  return `It fails from ${listOf(down)} but works from ${listOf(up)}, so the problem may be one network or region.`;
};

/** A message the client can send to their hosting company. Only measured facts. */
export function hostReport(item, now = Date.now()) {
  const { facts } = item;
  const times = [["DNS", facts.stepTimes?.address], ["connect", facts.stepTimes?.connect], ["TLS", /^https:/i.test(item.url) ? facts.stepTimes?.secure : null]].filter(([, ms]) => isNum(ms)).map(([label, ms]) => `${label} ${Math.round(ms)} ms`);
  const failed = facts.httpStatus != null ? `The server ${item.endedAt ? "answered" : "answers"} with HTTP ${facts.httpStatus}${facts.expectedStatusCode ? ` instead of ${facts.expectedStatusCode}` : ""}.` : `No answer from the server. ${outageHelp(facts).cause}`;
  const placesOf = (down) => [...new Set(facts.places.filter((p) => (p.state === "down") === down && p.label !== "Cloud").map((p) => p.label))];
  const [failing, working] = [placesOf(true), placesOf(false)];
  const blocked = failing.length && working.length ? `Please check whether your firewall or network ${item.endedAt ? "blocked" : "blocks"} visitors from ${listOf(failing)}.` : null;
  return [
    "Hello,", "", `Our page ${item.endedAt ? "had" : "has"} a problem: ${item.url}`, "", failed,
    `First seen: ${new Date(item.since).toUTCString()} (${span(now - timeOf(item.since))} ago)`,
    ...(item.endedAt ? [`Working again: ${new Date(item.endedAt).toUTCString()} (after ${span(timeOf(item.endedAt) - timeOf(item.since))})`] : []),
    `Failed checks in a row: ${facts.checksInRow}`,
    `Checked from: ${[...new Set(facts.places.filter((p) => p.state === "down").map((p) => p.label))].join(", ")}`,
    ...(working.length ? [`Opens from: ${working.join(", ")}`] : []),
    ...(times.length ? [`Measured times: ${times.join(", ")}`] : []), "", blocked ? `${blocked} Thank you.` : item.endedAt ? "Please tell us what caused this. Thank you." : "Please check the server. Thank you.",
  ].join("\n");
}

// ── Prices ────────────────────────────────────────────────────────────

function priceWords(item) {
  const { facts, seller } = item;
  const after = money(facts.after, facts);
  const before = money(facts.before, facts);
  const shop = seller || "This shop";
  const inStock = facts.shops.filter((s) => s.stock !== false);
  const own = facts.shops.find((s) => s.isMine && !s.isThis);
  const mine = inStock.findIndex((s) => s.isThis);
  const best = inStock[0];
  const place = mine < 0 || inStock.length < 2 ? null
    : inStock[mine].price === best.price ? `It is now the cheapest of ${inStock.length} shops with stock.`
      : `${best.seller} is still cheaper at ${money(best.price, facts)}.`;
  const changedAgain = facts.now != null && facts.after != null && facts.now !== facts.after ? `The price is ${money(facts.now, facts)} now.` : null;
  // With the client's own shop among them, only the distance to their price matters.
  const other = own && facts.shops.find((s) => s.isThis);
  const gap = other ? own.price - other.price : 0;
  const toOwn = !other || other.stock === false ? null : gap > 0 ? `That is ${money(gap, facts)} below your price.` : gap < 0 ? `You are still ${money(-gap, facts)} cheaper.` : "That is the same as your price.";
  const tail = [changedAgain, toOwn || place].filter(Boolean).join(" ");
  const choose = "Choose a new price, or keep yours. The price decision shows what each one earns you.";
  switch (facts.move) {
    case "target": return { title: `${item.name} reached your target price`, lead: `${shop} sells it for ${after}. You asked for ${money(facts.target, facts)} or less. ${tail}`, advice: "If you want to buy, check the stock and delivery cost on the shop page first." };
    case "price_down": return { title: `${shop} dropped its price to ${after}`, lead: `${item.name} was ${before} before. ${tail}`, advice: own ? (gap > 0 ? choose : "You don't need to change your price.") : "If you sell this product, compare it with your own price. If you buy it, this is a better price than before." };
    case "price_up": return { title: `${shop} raised its price to ${after}`, lead: `${item.name} was ${before} before. ${tail}`, advice: own ? "You may have room to raise your price. The price decision shows what each one earns you." : "If you sell this product, you may have room to raise your price. If you buy it, look at the other shops." };
    case "sold_out": return { title: `${shop} is sold out`, lead: `${item.name} can't be bought there right now. ${best && !best.isThis ? `The cheapest shop with stock is ${best.seller} at ${money(best.price, facts)}.` : ""}`, advice: own ? "Buyers may come to you now, so you may not need the lowest price." : "If you sell this product, buyers may look for it elsewhere now." };
    default: return { title: `${shop} has stock again`, lead: `${item.name} is available${after ? ` for ${after}` : ""}. ${tail}`, advice: "If you were waiting to buy, open the shop page and check it." };
  }
}

// ── Monitors that stop ──────────────────────────────────────────────────

export function restartPath(row) {
  const common = { targetRegion: row.restart.targetRegion, intervalMinutes: row.restart.intervalMinutes };
  const params = row.kind === "ecommerce" ? { productUrl: row.url, ...common }
    : { targetUrl: row.url, ...common, ...(row.kind === "content_change" ? { ...(row.restart.objectiveCategory ? { objectiveCategory: row.restart.objectiveCategory } : {}), ...(row.name ? { name: row.name } : {}) } : {}) };
  return `/client/${PATHS[row.kind]}/new?${new URLSearchParams(params)}`;
}

export const coverageRow = (row, now) => ({
  title: [nameOf(row), row.seller].filter(Boolean).join(" at "),
  action: row.state === "ended" ? "Watch again" : "Keep watching",
  service: SERVICE[row.kind],
  note: row.state === "ended"
    ? `Stopped ${span(now - timeOf(row.at))} ago. ${row.reason === "budget" ? "The credit budget is used up." : "All planned checks are done."}`
    : `${plural(row.checksLeft, "check")} left, the last one in ${span(Math.max(0, timeOf(row.at) - now))}.`,
});

// ── One item in words ─────────────────────────────────────────────────

const importanceTone = (importance) => (["high", "critical"].includes(importance) ? "warn" : "info");

/**
 * @returns {{ tone, label, context, title, lead, advice, steps, primary, notice, canReport }}
 * tone: bad | warn | good | info. `label` always says the state in a word, so colour is never the only sign.
 * `context` is what the list shows under the title: the part that the title leaves out.
 */
export function describeItem(item, now = Date.now()) {
  const { facts } = item;
  const base = {
    service: SERVICE[item.monitorKind] || "Your monitors", context: SERVICE[item.monitorKind] || null,
    primary: "Got it", advice: null, steps: null, lead: "",
    notice: item.failedAgainAt ? "You marked this as fixed, but the check after that still failed." : null,
  };
  switch (item.kind) {
    case "uptime_down": {
      if (item.provenAt) return { ...base, tone: "good", label: "Works again", title: `${nameOf(item)} works again`, lead: `It was down for about ${span(timeOf(item.provenAt) - timeOf(item.since))}. A check after your fix confirmed that the page opens.` };
      const help = outageHelp(facts);
      const once = facts.checksInRow === 1;
      const code = facts.httpStatus != null && facts.step === "answer" ? ` It answers with error ${facts.httpStatus}.` : "";
      return {
        ...base, tone: "bad", label: once ? "Failed once" : "Down", title: once ? `${nameOf(item)} failed its last check` : `${nameOf(item)} has been down for ${span(now - timeOf(item.since))}`,
        lead: [`${help.cause}${code}`, placesText(facts.places)].filter(Boolean).join(" "),
        advice: once ? "One failed check can be a short hiccup. Check again before you change anything." : null,
        steps: once ? null : help.steps, primary: once ? "Check again now" : "I've fixed it", canReport: !once,
      };
    }
    case "uptime_slow": return item.provenAt ? { ...base, tone: "good", label: "Works again", title: `${nameOf(item)} is fast enough again`, lead: "A check after your fix confirmed it." } : {
      ...base, tone: "warn", label: "Slow", title: `${nameOf(item)} is slower than your limit`,
      lead: `The last ${facts.checksInRow} checks took longer than ${span2(facts.limitMs)}.`,
      steps: ["Check whether the server is busy or short of memory.", "Look for large images or scripts that were added recently."], primary: "I've fixed it",
    };
    case "content_change": return {
      ...base, tone: importanceTone(facts.importance), label: ["high", "critical"].includes(facts.importance) ? "Important" : "Changed",
      title: facts.headline || `${nameOf(item)} changed`,
      lead: [item.name && facts.headline ? `Found on ${nameOf(item)}.` : null, facts.keywords.length ? `It mentions ${listOf(facts.keywords.slice(0, 3))}, which you watch for.` : null,
        facts.olderChanges > 0 ? `${plural(facts.olderChanges, "earlier change")} on this page ${facts.olderChanges === 1 ? "is" : "are"} also waiting.` : null].filter(Boolean).join(" "),
      advice: facts.suggestion, primary: "Mark as reviewed", context: facts.headline ? nameOf(item) : SERVICE.content_change,
    };
    case "price_target": case "price_move": {
      const words = priceWords(item);
      return { ...base, tone: item.kind === "price_target" ? "good" : ["price_down", "sold_out"].includes(facts.move) ? "warn" : "info", label: { target: "Target reached", price_down: "Price down", price_up: "Price up", sold_out: "Sold out", back_in_stock: "Back in stock" }[facts.move], ...words, context: facts.move === "target" ? item.seller || SERVICE.ecommerce : item.name, lead: words.lead.trim() };
    }
    case "unreadable": return {
      ...base, tone: "warn", label: "Can't read", title: `NetShare can't read ${item.seller ? `${nameOf(item)} at ${item.seller}` : nameOf(item)}`,
      lead: `${facts.reason} ${facts.lastGoodAt ? `The last good check was ${span(now - timeOf(facts.lastGoodAt))} ago.` : "No check has worked yet."}`,
      advice: facts.suggestion,
    };
    default: {
      const ended = facts.monitors.filter((m) => m.state === "ended").length;
      const ending = facts.monitors.length - ended;
      const title = !ending ? `${plural(ended, "monitor")} ${ended === 1 ? "has" : "have"} stopped` : !ended ? `${plural(ending, "monitor")} ${ending === 1 ? "is" : "are"} about to stop` : `${plural(facts.monitors.length, "monitor")} stopped or about to stop`;
      return { ...base, tone: ended ? "warn" : "info", label: ended ? "Not watching" : "Ending soon", title,
        lead: `NetShare can't warn you about a page that it no longer checks. ${ended ? "Start again" : "Continue"} the ones you still need.` };
    }
  }
}

function span2(ms) { return isNum(ms) ? (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1).replace(/\.0$/, "")} s`) : "your limit"; }
export const formatMs = span2;

/** What the finished item says in the "Done" list. */
export const doneNote = (item, now = Date.now()) => {
  if (item.provenAt) return `Works again. Confirmed by a check ${span(now - timeOf(item.provenAt))} ago.`;
  if (item.needsProof) return "No check has finished since then.";
  return `Done ${span(now - timeOf(item.decidedAt))} ago.`;
};

/** Times offered by "Remind me". */
export function laterOptions(now = Date.now()) {
  const morning = new Date(now);
  morning.setDate(morning.getDate() + 1);
  morning.setHours(9, 0, 0, 0);
  return [
    { id: "1h", label: "In 1 hour", until: new Date(now + HOUR) },
    { id: "4h", label: "In 4 hours", until: new Date(now + 4 * HOUR) },
    { id: "tomorrow", label: "Tomorrow at 9 AM", until: morning },
  ];
}
