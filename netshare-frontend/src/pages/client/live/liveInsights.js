/**
 * Pure calculations behind the live monitor dashboards (uptime, content change, e-commerce).
 *
 * Rules: only stored checks are used. A value that can't be calculated is null, never 0 and never a guess.
 * A check that NetShare could not run ("check error") says nothing about the website and is left out.
 */
import { getRunState } from "../regionalUptimeView.js";

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
const timeOf = (item) => new Date(item?.completedAt || item?.scheduledAt || NaN).getTime();
const bySequence = (a, b) => (a.sequence || 0) - (b.sequence || 0);

export const median = (values) => {
  const sorted = values.filter(isNum).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// ── Shared: is this monitor being watched right now? ─────────────────────────

const ENDED = {
  completed: "All planned checks are done",
  budget_exhausted: "The credit budget is used up",
  cancelled: "This monitor was cancelled",
};

/** "02:09", or "1 h 05 min" from one hour on. */
export function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (total >= 3600) return `${Math.floor(total / 3600)} h ${String(Math.floor((total % 3600) / 60)).padStart(2, "0")} min`;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * State of the live bar.
 * state: 'running' | 'queued' | 'due' | 'waiting' | 'paused' | 'ended'
 * isLive is false when the last result can no longer be read as "now".
 */
export function describeLiveState({ monitor, phase = null, now = Date.now() }) {
  if (!monitor) return { state: "ended", isLive: false, label: "", progress: null };
  if (monitor.status === "paused") return { state: "paused", isLive: false, label: "Paused. No checks run until you resume.", progress: null };
  if (monitor.status !== "active") {
    // The last check of a budget can still be on its way.
    if (monitor.inFlightRuns > 0) return { state: phase || "queued", isLive: true, label: "Running the last check", progress: null };
    return { state: "ended", isLive: false, label: ENDED[monitor.status] || "Monitoring has stopped", progress: null };
  }
  if (phase === "running") return { state: "running", isLive: true, label: "Checking now", progress: null };
  if (phase === "queued" || monitor.inFlightRuns > 0) return { state: "queued", isLive: true, label: "Check started", progress: null };
  const next = new Date(monitor.nextRunAt || NaN).getTime();
  if (!Number.isFinite(next)) return { state: "waiting", isLive: true, label: "Waiting for the next check", progress: null };
  if (next <= now) return { state: "due", isLive: true, label: "Next check is due", progress: 100 };
  const interval = Math.max(1, Number(monitor.intervalMinutes) || 1) * MINUTE_MS;
  return {
    state: "waiting",
    isLive: true,
    label: `Next check in ${formatCountdown(next - now)}`,
    progress: Math.min(100, Math.max(0, 100 - ((next - now) / interval) * 100)),
  };
}

/** How often an open page asks the server again. Socket events do the real work; this is the safety net. */
export function pollDelayMs({ monitor, state, connected }) {
  if (!monitor || state === "ended" || state === "paused") return null;
  if (state === "queued" || state === "running") return 5_000;
  if (state === "due") return 10_000;
  return connected ? 120_000 : 20_000;
}

// ── Uptime ───────────────────────────────────────────────────────────────────

/** The last checks, oldest first, as beats of the heartbeat trace. */
export function buildBeats(runs, limit = 48) {
  return list(runs)
    .filter((r) => getRunState(r) !== "pending")
    .sort(bySequence)
    .slice(-limit)
    .map((r) => ({
      id: r.sequence,
      at: r.completedAt || r.scheduledAt || null,
      state: getRunState(r),
      latencyMs: isNum(r.responseLatencyMs) ? r.responseLatencyMs : null,
      httpStatus: r.httpStatus ?? null,
      reason: r.errorReason || null,
      source: r.nodeRegion || r.region || null,
    }));
}

const PHASES = [
  { key: "dns", label: "Find the server", tech: "DNS", read: (r) => r.dnsLookupMs },
  { key: "tcp", label: "Connect", tech: "TCP", read: (r) => r.tcpConnectMs },
  { key: "tls", label: "Secure the connection", tech: "TLS", read: (r) => r.tlsHandshakeMs },
  {
    key: "server", label: "Server thinks", tech: "First byte",
    read: (r) => {
      if (!isNum(r.ttfbMs)) return null;
      const before = [r.dnsLookupMs, r.tcpConnectMs, r.tlsHandshakeMs].reduce((sum, v) => sum + (isNum(v) ? v : 0), 0);
      return r.ttfbMs > before ? r.ttfbMs - before : r.ttfbMs;
    },
  },
  { key: "download", label: "Download the page", tech: "Body", read: (r) => r.contentDownloadMs },
];

const answered = (r) => ["up", "slow"].includes(getRunState(r));

/** The latest answered check, phase by phase, against the median of the answered checks before it. */
export function comparePhases(runs, historyLimit = 50) {
  const done = list(runs).filter(answered).sort(bySequence);
  const latest = done[done.length - 1];
  if (!latest) return { rows: [], finding: null, basis: 0, at: null };
  const history = done.slice(0, -1).slice(-historyLimit);
  const rows = PHASES.map(({ key, label, tech, read }) => {
    const value = read(latest);
    const usual = median(history.map(read));
    return { key, label, tech, valueMs: isNum(value) ? value : null, usualMs: history.length >= 3 ? usual : null };
  }).filter((row) => row.valueMs != null || row.usualMs != null);
  const slower = rows
    .filter((row) => row.valueMs != null && row.usualMs != null && row.valueMs - row.usualMs >= 50 && row.valueMs >= row.usualMs * 1.5)
    .sort((a, b) => (b.valueMs - b.usualMs) - (a.valueMs - a.usualMs))[0] || null;
  const biggest = rows.filter((row) => row.valueMs != null).sort((a, b) => b.valueMs - a.valueMs)[0] || null;
  let finding = null;
  if (slower) finding = { tone: "warn", key: slower.key, text: `"${slower.label}" took ${Math.round(slower.valueMs - slower.usualMs)} ms longer than usual.` };
  else if (biggest) finding = { tone: "neutral", key: biggest.key, text: `Most of the time goes to "${biggest.label}".` };
  return { rows, finding, basis: history.length, at: latest.completedAt || latest.scheduledAt || null };
}

/**
 * Downtime in the last 30 days against an uptime target. Durations come from check times, so they are estimates.
 * An outage that is still open counts until the last check that saw it, not until now.
 */
export function downtimeBudget(incidents, { targetPercent = 99.9, days = 30, now = Date.now() } = {}) {
  const from = now - days * DAY_MS;
  let usedMs = 0;
  let count = 0;
  for (const incident of list(incidents)) {
    const start = new Date(incident.startedAt).getTime();
    const end = new Date(incident.resolvedAt || incident.lastObservedAt || incident.startedAt).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < from) continue;
    count += 1;
    usedMs += Math.max(0, Math.min(end, now) - Math.max(start, from));
  }
  const allowedMs = days * DAY_MS * (1 - targetPercent / 100);
  return { allowedMs, usedMs, leftMs: allowedMs - usedMs, usedPercent: (usedMs / allowedMs) * 100, incidents: count };
}

/** Checks per hour of the viewer's day. The worst hour is only named when it is clearly worse than the rest. */
export function reliabilityByHour(runs) {
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, measured: 0, down: 0, slow: 0 }));
  for (const run of list(runs)) {
    const state = getRunState(run);
    const at = timeOf(run);
    if (!["up", "slow", "down"].includes(state) || !Number.isFinite(at)) continue;
    const slot = hours[new Date(at).getHours()];
    slot.measured += 1;
    if (state === "down") slot.down += 1;
    if (state === "slow") slot.slow += 1;
  }
  const measured = hours.reduce((sum, h) => sum + h.measured, 0);
  const down = hours.reduce((sum, h) => sum + h.down, 0);
  const share = (h) => h.down / h.measured;
  const worst = hours.filter((h) => h.measured >= 3 && h.down >= 2).sort((a, b) => share(b) - share(a) || b.down - a.down)[0] || null;
  const stands = worst && share(worst) >= 1.5 * (down / measured);
  return { hours, measured, down, covered: hours.filter((h) => h.measured > 0).length, worst: stands ? worst : null };
}

export function recoveryStats(incidents, now = Date.now()) {
  const all = list(incidents);
  const closed = all.filter((i) => i.resolvedAt && isNum(i.durationMs));
  const lastEnd = closed.map((i) => new Date(i.resolvedAt).getTime()).filter(Number.isFinite).sort((a, b) => b - a)[0] ?? null;
  return {
    count: all.length,
    open: all.find((i) => !i.resolvedAt) || null,
    averageMs: closed.length ? closed.reduce((sum, i) => sum + i.durationMs, 0) / closed.length : null,
    longestMs: closed.length ? Math.max(...closed.map((i) => i.durationMs)) : null,
    quietMs: lastEnd == null ? null : Math.max(0, now - lastEnd),
  };
}

// ── Content change ───────────────────────────────────────────────────────────

const READ_OK = new Set(["first_observation", "no_change", "changed"]);

const lineCounts = (run) => {
  const hunks = list(run.diffHunks);
  return {
    added: isNum(run.addedLinesCount) ? run.addedLinesCount : hunks.filter((h) => h.after).length,
    removed: isNum(run.removedLinesCount) ? run.removedLinesCount : hunks.filter((h) => h.before).length,
  };
};

/** The last checks, oldest first. Added and removed lines are only set for a real change. */
export function buildTremors(runs, limit = 60) {
  return list(runs)
    .filter((r) => READ_OK.has(r.status) || r.status === "failed")
    .sort(bySequence)
    .slice(-limit)
    .map((r) => {
      const counts = r.status === "changed" ? lineCounts(r) : { added: 0, removed: 0 };
      return {
        id: r.sequence,
        at: r.completedAt || r.scheduledAt || null,
        kind: r.status === "failed" ? "failed" : r.status === "changed" ? "changed" : r.status === "first_observation" ? "first" : "quiet",
        ...counts,
        importance: r.changeImportance || null,
        // The page moved, but only in ways that are not an edit (dates, counters, line order).
        noise: r.status === "no_change" && r.visualOrNoiseOnly === true,
        sizeBytes: isNum(r.responseSizeBytes) ? r.responseSizeBytes : null,
        headline: r.status === "failed" ? (r.failure?.message || "The page could not be read") : r.headline || null,
      };
    });
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const RHYTHM_BLOCKS = 6;
const blockLabel = (block) => `${String(block * 4).padStart(2, "0")}:00–${String(block * 4 + 4).padStart(2, "0")}:00`;

/** Changes per weekday and four-hour block in the viewer's time. */
export function changeRhythm(runs) {
  const rows = WEEKDAYS.map((day) => ({ day, cells: Array.from({ length: RHYTHM_BLOCKS }, (_, block) => ({ block, label: `${day} ${blockLabel(block)}`, checks: 0, changes: 0 })) }));
  for (const run of list(runs)) {
    const at = timeOf(run);
    if (!READ_OK.has(run.status) || !Number.isFinite(at)) continue;
    const date = new Date(at);
    const cell = rows[(date.getDay() + 6) % 7].cells[Math.floor(date.getHours() / 4)];
    cell.checks += 1;
    if (run.status === "changed") cell.changes += 1;
  }
  const cells = rows.flatMap((row) => row.cells);
  const total = cells.reduce((sum, c) => sum + c.changes, 0);
  const top = [...cells].sort((a, b) => b.changes - a.changes)[0];
  // One busy block out of a handful of changes is chance, not a pattern.
  const peak = total >= 5 && top.changes >= 3 && top.changes / total >= 0.3 ? top : null;
  return { rows, total, max: top.changes, peak };
}

export function changeStats(runs, now = Date.now()) {
  const read = list(runs).filter((r) => READ_OK.has(r.status)).sort(bySequence);
  const times = read.filter((r) => r.status === "changed").map(timeOf).filter(Number.isFinite);
  const comparable = read.filter((r) => r.status !== "first_observation").length;
  let quietChecks = 0;
  for (let i = read.length - 1; i >= 0 && read[i].status === "no_change"; i -= 1) quietChecks += 1;
  const sizes = read.map((r) => r.responseSizeBytes).filter(isNum);
  return {
    checks: read.length,
    changes: times.length,
    ratePercent: comparable ? (times.length / comparable) * 100 : null,
    averageGapMs: times.length >= 2 ? (times[times.length - 1] - times[0]) / (times.length - 1) : null,
    lastChangeAgoMs: times.length ? Math.max(0, now - times[times.length - 1]) : null,
    quietChecks,
    sizeNow: sizes.length ? sizes[sizes.length - 1] : null,
    sizeDelta: sizes.length >= 2 ? sizes[sizes.length - 1] - sizes[0] : null,
  };
}

/** Page sections by the number of checks that found an edit in them. */
export function changeHotspots(runs, limit = 5) {
  const sections = new Map();
  for (const run of list(runs).filter((r) => r.status === "changed").sort(bySequence)) {
    for (const name of new Set(list(run.diffHunks).map((h) => h.section || "Top of the page"))) {
      const entry = sections.get(name) || { name, changes: 0, lastAt: null };
      entry.changes += 1;
      entry.lastAt = run.completedAt || run.scheduledAt || entry.lastAt;
      sections.set(name, entry);
    }
  }
  return [...sections.values()].sort((a, b) => b.changes - a.changes || new Date(b.lastAt) - new Date(a.lastAt)).slice(0, limit);
}

export function keywordHits(watchKeywords, runs) {
  const changed = list(runs).filter((r) => r.status === "changed").sort(bySequence);
  return list(watchKeywords).map((word) => {
    const hits = changed.filter((r) => list(r.matchedKeywords).some((k) => String(k).toLowerCase() === String(word).toLowerCase()));
    const last = hits[hits.length - 1];
    return { word, hits: hits.length, lastAt: last ? last.completedAt || last.scheduledAt : null };
  });
}

const MAX_WORDS = 160;

/** Word-by-word comparison of one edited line. Returns [{ type: 'same' | 'removed' | 'added', text }]. */
export function redline(before, after) {
  const a = String(before || "").split(/(\s+)/).filter(Boolean);
  const b = String(after || "").split(/(\s+)/).filter(Boolean);
  if (!a.length || !b.length || a.length > MAX_WORDS * 2 || b.length > MAX_WORDS * 2) {
    return [before && { type: "removed", text: String(before) }, after && { type: "added", text: String(after) }].filter(Boolean);
  }
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const parts = [];
  const push = (type, text) => {
    const last = parts[parts.length - 1];
    if (last?.type === type) last.text += text;
    else parts.push({ type, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { push("same", a[i]); i += 1; j += 1; }
    else if (i < a.length && (j >= b.length || table[i + 1][j] >= table[i][j + 1])) { push("removed", a[i]); i += 1; }
    else { push("added", b[j]); j += 1; }
  }
  return joinCloseEdits(parts);
}

/** One or two equal words between two edits make a rewritten sentence unreadable, so they join the edit around them. */
function joinCloseEdits(parts) {
  const isEdit = (part) => part && part.type !== "same";
  const wordsIn = (part) => part.text.split(/\s+/).filter(Boolean).length;
  const edits = parts.filter(isEdit).length;
  if (edits < 4) return parts;
  const joined = [];
  let open = null;
  const close = () => {
    if (!open) return;
    if (open.removed) joined.push({ type: "removed", text: open.removed });
    if (open.added) joined.push({ type: "added", text: open.added });
    open = null;
  };
  parts.forEach((part, index) => {
    if (part.type !== "same") {
      open ||= { removed: "", added: "" };
      open[part.type] += part.text;
    } else if (open && isEdit(parts[index + 1]) && wordsIn(part) <= 2) {
      open.removed += part.text;
      open.added += part.text;
    } else {
      close();
      joined.push(part);
    }
  });
  close();
  return joined;
}

// ── E-commerce ───────────────────────────────────────────────────────────────

const isPrice = (v) => Number.isSafeInteger(v) && v >= 0;

/** One entry per seller with its checks in time order. Price is null while failed or out of stock. */
export function buildSellerTracks(sellerHistory, trackedId) {
  return list(sellerHistory).map((entry) => {
    const points = list(entry.observations)
      .filter((o) => ["observed", "failed"].includes(o.status) && Number.isFinite(timeOf(o)))
      .map((o) => ({
        at: timeOf(o),
        ok: o.status === "observed",
        stock: o.status === "observed" && typeof o.stockAvailable === "boolean" ? o.stockAvailable : null,
        listed: o.status === "observed" && isPrice(o.priceMinorUnits) ? o.priceMinorUnits : null,
        price: o.status === "observed" && o.stockAvailable !== false && isPrice(o.priceMinorUnits) ? o.priceMinorUnits : null,
      }))
      .sort((a, b) => a.at - b.at);
    return { id: String(entry.monitorId), seller: entry.seller || "Seller", isTracked: String(entry.monitorId) === String(trackedId), points };
  });
}

/** Last known listed price at a moment, or null when nothing was measured before it. */
const priceAt = (points, at) => {
  let found = null;
  for (const p of points) {
    if (p.at > at) break;
    if (p.listed != null) found = p.listed;
  }
  return found;
};

/** Where the current price sits between the lowest and highest price of the last days. */
export function priceRange(points, { days = 30, now = Date.now() } = {}) {
  const prices = list(points).filter((p) => p.listed != null && p.at >= now - days * DAY_MS);
  if (!prices.length) return null;
  const values = prices.map((p) => p.listed);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const current = values[values.length - 1];
  let since = prices[prices.length - 1].at;
  for (let i = prices.length - 1; i >= 0 && prices[i].listed === current; i -= 1) since = prices[i].at;
  return {
    low, high, current, checks: values.length,
    average: Math.round(values.reduce((sum, v) => sum + v, 0) / values.length),
    positionPercent: high > low ? ((current - low) / (high - low)) * 100 : null,
    unchangedSince: since,
  };
}

/** Sellers from cheapest to most expensive. Sellers that can't be bought from come last. */
export function buildSellerBoard(listings, tracks, trackedId, now = Date.now()) {
  const trackOf = new Map(list(tracks).map((t) => [t.id, t]));
  const same = list(listings).filter((l) => l.matchStatus !== "different");
  // Delivered totals are only comparable when every seller states one.
  const priced = same.filter((l) => isPrice(l.listedPriceMinorUnits));
  const includesDelivery = priced.length > 0 && priced.every((l) => isPrice(l.deliveredPriceMinorUnits));
  const rows = same.map((l) => {
    const id = String(l.monitorId);
    const points = trackOf.get(id)?.points || [];
    const listed = isPrice(l.listedPriceMinorUnits) ? l.listedPriceMinorUnits : null;
    const price = listed != null && includesDelivery ? l.deliveredPriceMinorUnits : listed;
    const dayAgo = priceAt(points, now - DAY_MS);
    return {
      id,
      seller: l.seller || l.websiteDomain || "Seller",
      url: l.productUrl || null,
      isTracked: id === String(trackedId),
      price,
      includesDelivery,
      stock: typeof l.stockAvailable === "boolean" ? l.stockAvailable : null,
      isStale: l.isStale === true && listed != null,
      neverRead: listed == null && !points.some((p) => p.ok),
      move24h: listed != null && dayAgo != null ? listed - dayAgo : null,
      history: points.slice(-24),
      lastAt: l.lastObservedAt || null,
    };
  });
  const buyable = (row) => row.price != null && row.stock !== false && !row.isStale;
  const rank = (row) => (buyable(row) ? 0 : row.price != null ? 1 : 2);
  rows.sort((a, b) => rank(a) - rank(b) || (a.price ?? 0) - (b.price ?? 0));
  const tracked = rows.find((r) => r.isTracked) || null;
  const best = rows.find(buyable) || null;
  let place = 0;
  return rows.map((row) => ({
    ...row,
    place: buyable(row) ? (place += 1) : null,
    isBest: best != null && buyable(row) && row.price === best.price,
    gap: tracked?.price != null && row.price != null && !row.isTracked ? row.price - tracked.price : null,
  }));
}

/** The one thing to do next, worked out from the board. `values` are minor units for the page to format. */
export function priceMove(board) {
  const rows = list(board);
  const own = rows.find((r) => r.isTracked);
  if (!own || own.price == null) return null;
  // The last check failed, so this price can't be weighed against today's prices.
  if (own.isStale) return { kind: "stale" };
  const rivals = rows.filter((r) => !r.isTracked && r.place != null);
  if (!rivals.length) return { kind: rows.length > 1 ? "no_rival_in_stock" : "alone" };
  const cheapest = rivals[0];
  if (own.stock === false) return { kind: "own_out_of_stock", seller: cheapest.seller, price: cheapest.price };
  if (own.place == null) return null;
  if (own.price > cheapest.price) return { kind: "above", seller: cheapest.seller, price: cheapest.price, amount: own.price - cheapest.price, percent: ((own.price - cheapest.price) / own.price) * 100 };
  if (own.price === cheapest.price) return { kind: "tied", seller: cheapest.seller, price: cheapest.price };
  return { kind: "room", seller: cheapest.seller, price: cheapest.price, amount: cheapest.price - own.price };
}

/** Step-line segments on a real time axis; a gap wherever there is no price. The last price holds until `end`. */
export function stepSegments(points, { start, end }) {
  const segments = [];
  let open = null;
  let carried = null;
  for (const p of list(points)) {
    if (p.at < start) { if (p.ok) carried = p.price; continue; }
    if (p.at > end) break;
    if (!open && carried != null) { open = [{ at: start, price: carried }]; segments.push(open); }
    carried = null;
    if (p.price == null) {
      // A failed check says nothing about the price, so only a sold-out check ends the line.
      if (p.ok && open) { open.push({ at: p.at, price: open[open.length - 1].price }); open = null; }
      continue;
    }
    if (!open) { open = [{ at: p.at, price: p.price }]; segments.push(open); }
    else open.push({ at: p.at, price: p.price });
  }
  if (carried != null) { open = [{ at: start, price: carried }]; segments.push(open); }
  return segments;
}

export const PRICE_WINDOWS = Object.freeze([
  { id: "24h", label: "24 hours", ms: DAY_MS },
  { id: "7d", label: "7 days", ms: 7 * DAY_MS },
  { id: "30d", label: "30 days", ms: 30 * DAY_MS },
  { id: "all", label: "All", ms: null },
]);

/** Share of product checks that returned a price, and how old the last good price is. */
export function checkHealth(observations, now = Date.now()) {
  const done = list(observations).filter((o) => ["observed", "failed"].includes(o.status)).sort(bySequence);
  const good = done.filter((o) => o.status === "observed");
  let failedInRow = 0;
  for (let i = done.length - 1; i >= 0 && done[i].status === "failed"; i -= 1) failedInRow += 1;
  const lastGood = good[good.length - 1] || null;
  return {
    total: done.length,
    good: good.length,
    percent: done.length ? (good.length / done.length) * 100 : null,
    failedInRow,
    lastFailure: failedInRow ? done[done.length - 1] : null,
    lastGoodAgoMs: lastGood ? Math.max(0, now - timeOf(lastGood)) : null,
  };
}
