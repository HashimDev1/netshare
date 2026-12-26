/**
 * Words and sums for the result page of each monitoring service.
 *
 * Every page answers three questions: how is it now, what happened, and what can I do.
 * Only stored checks are used. Something that was not measured is left out, never guessed.
 */
import { DAY_MS, median } from "../live/liveInsights.js";
import { clock, span } from "../live/format.js";
import { failureText } from "../incident/incidentView.js";
import { formatMs, money, nameOf, shortUrl } from "../needsYou/decisionView.js";
import { getRunState } from "../regionalUptimeView.js";
import { formatIssuerShort, hostMatchesSan, isModernTls } from "../sslMonitorView.js";

const RENEWAL_GRACE_DAYS = 3;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const timeOf = (v) => new Date(v ?? NaN).getTime();
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const listOf = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

export const percent = (value) => (value === 100 ? "100%" : `${value.toFixed(value >= 99 ? 2 : 1)}%`);
export const dateText = (value, { year = true } = {}) => {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? "not recorded" : date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
};

/** Why nothing on the page is about "now" any more, or null while the monitor runs. */
export const endedNote = (monitor) => ({
  paused: "This monitor is paused, so this is what the last check saw.",
  completed: "All planned checks are done, so this is what the last check saw.",
  budget_exhausted: "The credit budget is used up, so this is what the last check saw.",
  cancelled: "This monitor was stopped, so this is what the last check saw.",
}[monitor.status] || null);

/** What can still be done with it. A monitor that ended can only be started again as a new one. */
export const canRun = (monitor) => monitor.status === "active";

// ── Uptime ───────────────────────────────────────────────────────────

const incidentFailure = (incident) => failureText({ step: /content/i.test(incident.classification || "") ? "content" : /dns|address/i.test(incident.lastErrorReason || "") ? "address" : /tls|cert/i.test(incident.lastErrorReason || "") ? "secure" : /time/i.test(incident.lastErrorReason || "") ? "answer" : null, httpStatus: incident.lastHttpStatus });

/** @returns {{ tone, label, title, lead, incident }} incident: the outage the main button opens, or null. */
export function describeUptime({ monitor, incidents = [], latest, now }) {
  const name = nameOf({ name: monitor.name, url: monitor.targetUrl });
  const last = incidents[0] || null;
  const state = latest ? getRunState(latest) : null;
  if (!latest) return { tone: "info", label: "Starting", title: `${name} is waiting for its first check`, lead: "The result appears here as soon as the check is done.", incident: null };
  const stopped = !canRun(monitor);
  if (latest.heldBack) return { tone: "good", label: stopped ? "Not watching" : "Working", title: `${name} is working`, lead: "The last check failed, but the page opened when NetShare looked again. So you got no alarm.", incident: null };
  if (last?.ongoing || state === "down") {
    const since = timeOf(last?.startedAt || latest.completedAt);
    const seen = stopped ? timeOf(last?.lastObservedAt || latest.completedAt) : now;
    return { tone: "bad", label: "Down", title: stopped ? `${name} was down at the last check` : `${name} has been down for ${span(seen - since)}`, lead: last ? `${capital(incidentFailure(last))}. It started ${clock(since)}.` : "The last check failed.", incident: last };
  }
  const quiet = last?.resolvedAt ? `It has worked since ${clock(last.resolvedAt)}. The last outage took ${span(last.durationMs)}.` : "No outage was found since you started watching it.";
  if (state === "slow") return { tone: "warn", label: "Slow", title: `${name} works, but it is slow`, lead: `The last answer took ${formatMs(latest.responseLatencyMs)}. You want at most ${formatMs(monitor.latencyThresholdMs)}. ${quiet}`, incident: null };
  if (state === "check_error") return { tone: "warn", label: "Not checked", title: `NetShare could not check ${name}`, lead: "The last check did not run, so it says nothing about your website. The next one tries again.", incident: null };
  return { tone: "good", label: stopped ? "Not watching" : "Working", title: stopped ? `${name} worked at the last check` : `${name} is working`, lead: quiet, incident: null };
}

/** One entry per day, oldest first. A day without checks is "none", not a good day. */
export function dayStrip(trends = [], now = Date.now(), days = 30) {
  const byDate = new Map(trends.map((day) => [day.date, day]));
  return Array.from({ length: days }, (_, index) => {
    const at = now - (days - 1 - index) * DAY_MS;
    const date = new Date(at).toISOString().slice(0, 10);
    const day = byDate.get(date);
    const label = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    if (!day?.checks) return { date, label, state: "none", failedShare: 0, text: `${label}: not checked` };
    const failed = Math.round(day.checks * (1 - day.uptimePercent / 100));
    return {
      date, label, state: failed ? "bad" : "good", failedShare: failed / day.checks,
      text: `${label}: ${failed ? `${failed} of ${plural(day.checks, "check")} failed` : `all ${plural(day.checks, "check")} worked`}`,
    };
  });
}

/** Share of checks that worked in the last days, from daily counts. */
export function shareOfDays(trends = [], now = Date.now(), days = 7) {
  const from = new Date(now - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  const inside = trends.filter((day) => day.date >= from && day.checks);
  const checks = inside.reduce((sum, day) => sum + day.checks, 0);
  if (!checks) return null;
  return { percent: inside.reduce((sum, day) => sum + day.uptimePercent * day.checks, 0) / checks, checks };
}

/** Answer times of the last checks, oldest first. A failed check has no time. */
export const answerPoints = (runs, limit = 120) => runs
  .filter((run) => ["up", "slow", "down"].includes(getRunState(run)))
  .sort((a, b) => a.sequence - b.sequence).slice(-limit)
  .map((run) => ({ id: run.sequence, at: timeOf(run.completedAt || run.scheduledAt), state: getRunState(run), ms: getRunState(run) === "down" || !isNum(run.responseLatencyMs) ? null : run.responseLatencyMs, httpStatus: run.httpStatus ?? null }));

export function answerNote(points, limitMs) {
  const times = points.map((point) => point.ms).filter(isNum);
  if (!times.length) return null;
  const usual = median(times);
  const over = limitMs ? times.filter((ms) => ms > limitMs).length : 0;
  return `Usually ${formatMs(usual)}.${limitMs ? ` ${over ? `${plural(over, "answer")} took longer than your limit of ${formatMs(limitMs)}.` : `Every answer was faster than your limit of ${formatMs(limitMs)}.`}` : ""}`;
}

export const outageRow = (incident, now) => ({
  title: incident.ongoing ? `Down for ${span(now - timeOf(incident.startedAt))} so far` : incident.checkCount === 1 ? "Failed one check" : `Down for ${span(incident.durationMs)}`,
  when: clock(incident.startedAt), text: capital(incidentFailure(incident)),
});

// ── Content change ────────────────────────────────────────────────────

/** @returns {{ tone, label, title, lead, waiting }} */
export function describeContent({ monitor, changes, now }) {
  const name = nameOf({ name: monitor.name, url: monitor.targetUrl });
  const waiting = changes.filter((change) => change.state === "review");
  const important = waiting.some((change) => ["high", "critical"].includes(change.importance));
  const newest = changes.reduce((best, change) => (!best || change.sequence > best.sequence ? change : best), null);
  if (!monitor.lastRunAt) return { tone: "info", label: "Starting", title: `NetShare is reading ${name} for the first time`, lead: "Later checks are compared with this first copy.", waiting };
  if (monitor.lastErrorReason && !waiting.length) return { tone: "warn", label: "Can't read", title: `NetShare can't read ${name}`, lead: monitor.lastFailure?.message || "The last check could not read the page.", waiting };
  if (waiting.length) {
    return {
      tone: important ? "warn" : "info", label: important ? "Important" : "Changed", waiting,
      title: waiting.length === 1 ? waiting[0].headline || `${name} changed` : `${name} has ${plural(waiting.length, "new change")}`,
      lead: waiting.length === 1 ? `Found ${span(now - timeOf(waiting[0].at))} ago. You have not reviewed it yet.` : `The newest one: ${waiting[0].headline || "the page text changed"}.`,
    };
  }
  return { tone: "good", label: "Nothing new", waiting, title: newest ? `No new changes on ${name}` : `${name} has not changed yet`, lead: newest ? `The last change was ${span(now - timeOf(newest.at))} ago, and you have seen it.` : "NetShare compares every check with the one before it." };
}

/**
 * The page as a diary, newest first: changes, and the quiet time between them as one line.
 * Rows: { type: "change", change } | { type: "quiet", checks, from, to } | { type: "failed", checks, reason, from, to }.
 */
export function pageDiary(runs, changes) {
  const known = new Map(changes.map((change) => [change.sequence, change]));
  const rows = [];
  for (const run of [...runs].sort((a, b) => b.sequence - a.sequence)) {
    const at = run.completedAt || run.scheduledAt;
    if (known.has(run.sequence)) { rows.push({ type: "change", id: run.sequence, change: known.get(run.sequence) }); continue; }
    const type = run.status === "failed" ? "failed" : run.status === "first_observation" ? "first" : ["no_change", "changed"].includes(run.status) ? "quiet" : null;
    if (!type) continue;
    const last = rows[rows.length - 1];
    if (last?.type === type) { last.checks += 1; last.from = at; } else rows.push({ type, id: `${type}-${run.sequence}`, checks: 1, from: at, to: at, reason: run.failure?.message || null });
  }
  return rows;
}

/** The parts of the page as they read now, with how often each was edited. */
export function pageOutline(text, runs, muted = []) {
  const parts = [];
  for (const line of String(text || "").split("\n").map((value) => value.trim()).filter(Boolean)) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) parts.push({ name: heading[1].slice(0, 120), lines: [], edits: 0 });
    else {
      if (!parts.length) parts.push({ name: "Top of the page", lines: [], edits: 0 });
      parts[parts.length - 1].lines.push(line.replace(/^[-*]\s+/, ""));
    }
  }
  for (const run of runs) for (const section of new Set((run.status === "changed" ? run.diffHunks || [] : []).map((hunk) => hunk.section || "Top of the page"))) {
    const part = parts.find((entry) => entry.name === section);
    if (part) part.edits += 1;
  }
  return parts.map((part) => ({ ...part, muted: muted.includes(part.name) }));
}

// ── E-commerce ───────────────────────────────────────────────────────

/** Shops from cheapest to most expensive with their place on one common scale (0 to 100). */
export function priceLadder(board) {
  const priced = board.filter((row) => row.price != null);
  const low = Math.min(...priced.map((row) => row.price));
  const high = Math.max(...priced.map((row) => row.price));
  const best = board.find((row) => row.isBest) || null;
  return board.map((row) => ({
    ...row,
    at: row.price == null ? null : high > low ? ((row.price - low) / (high - low)) * 100 : 0,
    over: best && row.price != null && !row.isBest ? row.price - best.price : null,
    note: row.price == null ? "No price read yet" : row.stock === false ? "Sold out" : row.isStale ? "Old price" : row.stock === true ? "In stock" : "Stock not stated",
    buyable: row.place != null,
  }));
}

/** @returns {{ tone, label, title, lead }} */
export function describeProduct({ monitor, board, range, now }) {
  const facts = { currency: monitor.currency, fractionDigits: monitor.currencyFractionDigits };
  const cash = (value) => money(value, facts);
  const buyable = board.filter((row) => row.place != null);
  const best = buyable[0];
  if (!board.some((row) => row.price != null)) {
    return monitor.lastFailure ? { tone: "warn", label: "Can't read", title: "NetShare could not read a price yet", lead: `${monitor.lastFailure.message} ${monitor.lastFailure.suggestedAction || ""}`.trim() }
      : monitor.listing?.priceMinorUnits != null && monitor.listing.currency
        ? { tone: "info", label: "First check is running", title: `The shop's list says ${money(monitor.listing.priceMinorUnits, { currency: monitor.listing.currency })}`, lead: "NetShare now opens the product's own page to confirm the price and the stock." }
        : { tone: "info", label: "Starting", title: "Waiting for the first price", lead: "The first check reads the price and the stock." };
  }
  if (!best) {
    const soldOut = board.filter((row) => row.stock === false);
    return soldOut.length ? { tone: "warn", label: "Sold out", title: soldOut.length === 1 ? `${soldOut[0].seller} is sold out` : `All ${soldOut.length} shops are sold out`, lead: "NetShare tells you when it can be bought again." }
      : { tone: "warn", label: "Old prices", title: "No shop has a current price", lead: "The last checks could not read a price." };
  }
  const recent = range && range.positionPercent != null && range.checks > 2;
  const history = recent ? range.positionPercent <= 0 ? ` It is the lowest price there in 30 days.` : ` It was as low as ${cash(range.low)} in the last 30 days.` : "";
  if (buyable.length === 1) {
    const others = board.length - 1;
    return { tone: "info", label: others ? "Only one with stock" : "One shop", title: `${best.seller} sells it for ${cash(best.price)}`, lead: `${others ? `The other ${others === 1 ? "shop is" : `${others} shops are`} sold out or could not be read.` : "Add a second shop to see who is cheaper."}${best.isTracked ? history : ""}` };
  }
  const worst = buyable[buyable.length - 1];
  const tied = buyable.filter((row) => row.price === best.price);
  const same = best.price === worst.price;
  return {
    tone: "good", label: same ? "Same price" : "Best price",
    title: same ? `All ${buyable.length} shops ask ${cash(best.price)}` : `${listOf(tied.slice(0, 2).map((row) => row.seller))} ${tied.length > 1 ? "have" : "has"} the best price: ${cash(best.price)}`,
    lead: `${same ? "Compare the delivery cost before you choose." : `That is ${cash(worst.price - best.price)} less than ${worst.seller}, the most expensive of ${buyable.length} shops with stock.`}${best.isTracked ? history : ""}`,
    at: now,
  };
}

/** Price moves of every shop, newest first: { seller, at, from, to } or { seller, at, stock }. */
export function priceEvents(sellerHistory = [], limit = 8) {
  const events = [];
  for (const { monitorId, seller, observations } of sellerHistory) {
    let price = null;
    let stock = null;
    for (const seen of [...observations].filter((entry) => entry.status === "observed").sort((a, b) => a.sequence - b.sequence)) {
      const at = timeOf(seen.completedAt);
      const key = `${monitorId}-${seen.sequence}`;
      if (price != null && isNum(seen.priceMinorUnits) && seen.priceMinorUnits !== price) events.push({ id: `${key}-p`, seller, at, from: price, to: seen.priceMinorUnits });
      if (stock != null && typeof seen.stockAvailable === "boolean" && seen.stockAvailable !== stock) events.push({ id: `${key}-s`, seller, at, stock: seen.stockAvailable });
      if (isNum(seen.priceMinorUnits)) price = seen.priceMinorUnits;
      if (typeof seen.stockAvailable === "boolean") stock = seen.stockAvailable;
    }
  }
  return events.sort((a, b) => b.at - a.at).slice(0, limit);
}

// ── Certificate ───────────────────────────────────────────────────────

/** Days are counted from the expiry date, so the page stays right between two checks. */
export const daysLeft = (cert, now) => (Number.isFinite(timeOf(cert.validTo)) ? Math.floor((timeOf(cert.validTo) - now) / DAY_MS) : null);

const CERT_PROBLEMS = {
  hostname: { label: "Wrong address", title: (host) => `The certificate is not made for ${host}`, lead: "Browsers show a full-page warning instead of your website.", steps: ["Ask for a new certificate that names this address.", "Install it on the server, then check again."] },
  self: { label: "Not trusted", title: (host) => `Browsers don't trust the certificate of ${host}`, lead: "The website signed the certificate itself, so nobody else vouches for it.", steps: ["Get a certificate from a public issuer. Let's Encrypt is free.", "Install it on the server, then check again."] },
  chain: { label: "Not trusted", title: (host) => `Browsers can't confirm the certificate of ${host}`, lead: "A link between this certificate and a trusted issuer is missing or wrong.", steps: ["Install the full chain that your issuer sent you, not only the certificate.", "Restart the web server, then check again."] },
};

/** Days since the certificate should have renewed itself, or null when it is on time or its rhythm is unknown. */
export function renewalDelay({ monitor, cert, now }) {
  const expected = timeOf(monitor.renewalExpectedAt);
  const days = Math.floor((now - expected) / DAY_MS);
  return Number.isFinite(expected) && days >= RENEWAL_GRACE_DAYS && timeOf(cert.validTo) > now ? days : null;
}

/** Earlier renewals, the missed one and the end, as stops on one line. `at` is the position from 0 to 100. */
export function renewalLine(renewal) {
  const stops = [...renewal.renewals.slice(-3).map((at) => ({ at, label: "Renewed", tone: "good" })), { at: renewal.expectedAt, label: "Should have renewed", tone: "warn" }, { at: renewal.validTo, label: "Stops working", tone: "bad" }];
  const [from, to] = [timeOf(stops[0].at), timeOf(stops[stops.length - 1].at)];
  return stops.map((stop) => ({ ...stop, time: timeOf(stop.at), text: dateText(stop.at, { year: false }), place: ((timeOf(stop.at) - from) / (to - from)) * 100 }));
}

/** Why the client hears it now and not in the last days. */
export function renewalReason(renewal, warningDays = 30) {
  const usual = `NetShare saw this certificate renew ${renewal.renewals.length === 1 ? "once" : `${renewal.renewals.length} times`}, about ${plural(renewal.usualDaysBefore, "day")} before the end.`;
  const reminder = timeOf(renewal.validTo) - Math.min(14, warningDays) * DAY_MS;
  return `${usual} ${reminder > timeOf(renewal.expectedAt) + RENEWAL_GRACE_DAYS * DAY_MS ? `A usual reminder 14 days before the end would come on ${dateText(reminder, { year: false })}. ` : ""}So it told you as soon as one renewal was missed.`;
}

export const renewalReport = ({ cert, renewal }) => [
  "Hello,", "", `The SSL certificate of ${cert.hostname} did not renew itself.`, "",
  `Issued by: ${cert.issuer ? formatIssuerShort(cert.issuer) : "not recorded"}`,
  `Usual renewal: about ${plural(renewal.usualDaysBefore, "day")} before the end`, `Expected this time: ${new Date(renewal.expectedAt).toUTCString()}`, `It stops working: ${new Date(renewal.validTo).toUTCString()}`,
  "", "Please check why the automatic renewal failed, and renew the certificate. Thank you.",
].join("\n");

/** @returns {{ tone, label, title, lead, steps }} */
export function describeCertificate({ monitor, cert, now }) {
  const host = cert.hostname;
  const left = daysLeft(cert, now);
  if (left == null) {
    if (monitor.lastErrorReason || monitor.lastCertificateStatus === "failed") return { tone: "bad", label: "Can't connect", title: `No secure connection to ${host}`, lead: "The last check could not read a certificate.", steps: ["Open the website and see whether it loads.", "Check that the server accepts connections on port 443."] };
    return { tone: "info", label: "Starting", title: `Waiting for the first check of ${host}`, lead: "The first check reads the certificate that visitors get.", steps: null };
  }
  if (left < 0) return { tone: "bad", label: "Expired", title: `The certificate of ${host} expired ${left === -1 ? "yesterday" : `${-left} days ago`}`, lead: "Visitors see a security warning and most of them leave.", steps: ["Renew the certificate with your hosting company or issuer today.", "Find out why the automatic renewal did not run."] };
  const problem = cert.hostnameMatch === false ? CERT_PROBLEMS.hostname : cert.isSelfSigned === true ? CERT_PROBLEMS.self : cert.chainTrusted === false || cert.trusted === false ? CERT_PROBLEMS.chain : null;
  if (problem) return { tone: "bad", label: problem.label, title: problem.title(host), lead: problem.lead, steps: problem.steps };
  // The dates are still right, but nobody knows what visitors get now.
  if (monitor.lastErrorReason) return { tone: "warn", label: "Can't connect", title: `NetShare can't reach ${host}`, lead: "The last check got no answer. Below is the certificate that was read before.", steps: ["Open the website and see whether it loads.", "Check that the server accepts connections on port 443."] };
  const warnDays = monitor.warningDays || 30;
  const late = renewalDelay({ monitor, cert, now });
  if (late != null) {
    return {
      tone: "warn", label: `${plural(late, "day")} late`, title: "Your certificate did not renew itself", late,
      lead: `The certificate of ${host} still works ${left ? `for ${plural(left, "day")}` : "today"}, so visitors see nothing yet. But it usually renews earlier, and this time it did not.`,
      steps: ["Open your hosting panel and look for a failed SSL renewal.", `Check that ${host} still points to this hosting company. A moved address often stops the renewal.`, "Start the renewal by hand, then check it here."],
    };
  }
  const days = left === 0 ? "today" : `in ${plural(left, "day")}`;
  // It renews itself, and its usual day has not passed.
  if (left <= warnDays && left > 2 && monitor.renewalExpectedAt) return { tone: "good", label: "Secure", title: `${host} is secure`, lead: `The certificate expires ${days}, but it usually renews itself on about ${dateText(monitor.renewalExpectedAt, { year: false })}. NetShare tells you when it does not.`, steps: null };
  if (left <= warnDays) return { tone: "warn", label: "Renew soon", title: `Renew the certificate of ${host} soon`, lead: `It expires ${days}. After that visitors see a security warning.`, steps: ["Check with your hosting company that automatic renewal is switched on.", "If it is not, renew the certificate now."] };
  return { tone: "good", label: "Secure", title: `${host} is secure`, lead: `Browsers accept the certificate. NetShare warns you ${warnDays} days before it expires.`, steps: null };
}

/** The life of the certificate as positions from 0 to 100 on one line. */
export function certificateLife(cert, now, warningDays = 30) {
  const from = timeOf(cert.validFrom);
  const to = timeOf(cert.validTo);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  const place = (at) => Math.min(100, Math.max(0, ((at - from) / (to - from)) * 100));
  const renewAt = Math.max(from, to - warningDays * DAY_MS);
  return { from, to, renewAt, today: place(now), renew: place(renewAt), totalDays: Math.round((to - from) / DAY_MS), usedDays: Math.max(0, Math.floor((Math.min(now, to) - from) / DAY_MS)) };
}

/** What a browser checks before it shows the padlock. state: pass | fail | warn | unknown. */
export function browserChecks(cert, now) {
  const left = daysLeft(cert, now);
  const modern = isModernTls(cert.tlsProtocol);
  const from = (value) => (value === true ? "pass" : value === false ? "fail" : "unknown");
  const word = { pass: "Yes", fail: "No", warn: "Old", unknown: "Not checked" };
  const trusted = cert.isSelfSigned === true ? "fail" : cert.chainTrusted === false || cert.trusted === false ? "fail" : from(cert.chainTrusted ?? cert.trusted);
  return [
    { id: "name", question: "Is it made for this address?", state: from(cert.hostnameMatch), note: cert.hostname },
    { id: "trust", question: "Does a trusted issuer vouch for it?", state: trusted, note: cert.issuer ? formatIssuerShort(cert.issuer) : null },
    { id: "date", question: "Is it still in date?", state: left == null ? "unknown" : left >= 0 ? "pass" : "fail", note: cert.validTo ? `Until ${dateText(cert.validTo)}` : null },
    { id: "protocol", question: "Is the connection modern?", state: modern === true ? "pass" : modern === false ? "warn" : "unknown", note: cert.tlsProtocol?.replace(/^TLSv/, "TLS ") || null },
  ].map((check) => ({ ...check, answer: word[check.state] }));
}

export const coveredNames = (cert) => [...new Set(cert.subjectAltNames)].map((name) => ({ name, isThis: hostMatchesSan(cert.hostname, name) }))
  .sort((a, b) => Number(b.isThis) - Number(a.isThis));

/** The certificates seen so far, newest first. A renewal starts a new entry. */
export function certificateHistory(runs) {
  const entries = [];
  for (const run of [...runs].filter((entry) => entry.fingerprintSha256).sort((a, b) => a.sequence - b.sequence)) {
    const last = entries[entries.length - 1];
    const at = timeOf(run.completedAt || run.scheduledAt);
    if (last?.fingerprint === run.fingerprintSha256) { last.to = at; last.checks += 1; } else entries.push({ fingerprint: run.fingerprintSha256, issuer: formatIssuerShort(run.issuer), validTo: run.validTo, from: at, to: at, checks: 1 });
  }
  return entries.reverse();
}

export { shortUrl };
