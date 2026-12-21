/**
 * Words and small sums for the review of changes on one watched page.
 * The server sends stored checks; every sentence a client reads is written here.
 */
import { ago, clock } from "../live/format.js";
import { money, nameOf } from "../needsYou/decisionView.js";

const timeOf = (v) => new Date(v ?? NaN).getTime();
const listOf = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

export const reviewPath = (monitorId, change) => `/client/content-monitors/${monitorId}/review${change ? `?change=${change}` : ""}`;

/** The list, in the order a client works through it. */
export const GROUPS = [
  { id: "review", label: "To review", states: ["review"] },
  { id: "reviewed", label: "Reviewed", states: ["reviewed"] },
  { id: "quiet", label: "Small or muted", states: ["small", "muted"] },
];
export const groupChanges = (changes) => GROUPS.map((group) => ({ ...group, changes: changes.filter((change) => group.states.includes(change.state)) })).filter((group) => group.changes.length);

/** tone: warn | info | muted. `label` always says the state in a word. */
export function describeChange(change, now = Date.now()) {
  const important = ["high", "critical"].includes(change.importance);
  const [tone, label] = change.state === "muted" ? ["muted", "Muted"] : change.state === "small" && !important ? ["muted", "Small"] : important ? ["warn", "Important"] : ["info", "Changed"];
  const words = change.keywords.slice(0, 3);
  return {
    tone, label, title: change.headline || "The page text changed",
    note: `${label} · ${ago(now - timeOf(change.at))}`,
    lead: `Found ${clock(change.at)}.${words.length ? ` It mentions ${listOf(words)}, which you watch for.` : ""}`,
  };
}

/** Edits of one section belong together, because a section is what a client can mute. */
export function editsBySection(edits) {
  const groups = [];
  for (const edit of edits) {
    const known = groups.find((group) => group.section === edit.section);
    if (known) known.edits.push(edit);
    else groups.push({ section: edit.section, edits: [edit] });
  }
  return groups;
}

export const closingNote = (change) => ({ reviewed: "You reviewed this change.", muted: "You muted this part of the page.", small: "Too small or too old to ask you about." }[change.state] || null);

// ── What a new price means ──────────────────────────────────────────────

const amountOf = (value) => {
  const amount = Number(String(value ?? "").replace(/[,\s]/g, ""));
  return String(value ?? "").trim() && Number.isFinite(amount) && amount > 0 ? amount : null;
};
const inMoney = (amount, price) => money(Math.round(amount * 100), { currency: price.currency, fractionDigits: 2 });

export const percentText = (price) => `${price.percentChange > 0 ? "+" : "−"}${Math.abs(price.percentChange).toFixed(1).replace(/\.0$/, "")}%`;

const against = (amount, own, price) => {
  const gap = Math.round((amount - own) * 100) / 100;
  return gap === 0 ? "the same price as you" : `${inMoney(Math.abs(gap), price)} ${gap < 0 ? "cheaper" : "more expensive"} than you`;
};

/** Their price next to the client's own, after and before the change. */
export function compareWithOwn(price, value) {
  const own = amountOf(value);
  if (own == null) return null;
  const text = against(price.toAmount, own, price);
  return { result: text.charAt(0).toUpperCase() + text.slice(1), note: `Before this change: ${against(price.fromAmount, own, price)}.` };
}

/** What the change costs or saves someone who pays this price `value` times a month. */
export function monthlyDifference(price, value) {
  const times = amountOf(value);
  const step = Math.round((price.toAmount - price.fromAmount) * 100) / 100;
  if (times == null || !step) return null;
  return { result: `${inMoney(Math.abs(step) * times, price)} ${step > 0 ? "more" : "less"} a month`, note: `${times.toLocaleString("en-US")} × ${inMoney(Math.abs(step), price)}.` };
}

/** Prices of this change that moved again later, so nobody acts on an old number. */
export const newerPrices = (change, changes) => change.prices.flatMap((price) => {
  if (!price.item) return [];
  const later = changes.filter((entry) => entry.sequence > change.sequence).sort((a, b) => b.sequence - a.sequence)
    .flatMap((entry) => entry.prices).find((entry) => entry.item === price.item && entry.currency === price.currency);
  return later ? [`${price.item} changed again later. The last price found is ${later.toText}.`] : [];
});

// ── A message for a colleague ───────────────────────────────────────────

export function changeSummary(change, monitor) {
  const lines = change.edits.map((edit) => [
    edit.section ? `[${edit.section}]` : null,
    edit.before ? `Before: ${edit.before}` : null,
    edit.before && !edit.after ? "After: removed" : edit.after ? `${edit.before ? "After" : "New"}: ${edit.after}` : null,
  ].filter(Boolean).join("\n"));
  return [
    describeChange(change).title, `${nameOf(monitor)}: ${monitor.url}`, `Found: ${new Date(change.at).toUTCString()}`, "", lines.join("\n\n"),
    ...(change.moreEdits ? ["", `And ${change.moreEdits} more ${change.moreEdits === 1 ? "edit" : "edits"}.`] : []), ...(change.suggestion ? ["", `Next step: ${change.suggestion}`] : []),
  ].join("\n");
}
