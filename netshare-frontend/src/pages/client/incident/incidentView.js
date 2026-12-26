/**
 * Words for the page of one outage. The server sends facts; every sentence a client reads is written here.
 * Checks happen at intervals, so a start or an end is told as the time between two checks, never as one exact moment.
 */
import { clock, span } from "../live/format.js";
import { describeItem, formatMs, nameOf } from "../needsYou/decisionView.js";

const timeOf = (v) => new Date(v ?? NaN).getTime();
const listOf = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** What one failed check saw, in the past tense: "the server answered with error 503". */
export function failureText({ step, httpStatus }) {
  if (step === "content") return "the page opened without the text you watch for";
  if (httpStatus != null) return `the server answered with ${httpStatus >= 400 ? "error" : "code"} ${httpStatus}`;
  return {
    address: "the domain name didn't lead to a server",
    secure: "the secure connection failed",
    answer: "the server sent no answer in time",
  }[step] || "the server didn't accept a connection";
}

// ── Who is affected ────────────────────────────────────────────────────

const NETWORKS = { wifi: "Wi-Fi", cellular: "Mobile data", mobile: "Mobile data", ethernet: "Cable" };
const CLOUD = "the NetShare cloud";
const inPlace = (place) => (place === "Cloud" ? CLOUD : place);
const listedPlaces = (answers) => listOf([...new Set(answers.map((answer) => inPlace(answer.place)))]);

/**
 * What the places that were asked saw, one tile for each: { id, place, tone, state, detail }. The place that failed comes first.
 * Null when nobody else looked.
 */
export function affectedTiles(alarm) {
  const seen = (alarm?.answers || []).filter((answer) => ["up", "down"].includes(answer.state));
  if (!seen.length) return null;
  const again = seen.filter((answer) => answer.isHome);
  const home = again.some((answer) => answer.state === "up")
    ? { tone: "warn", state: "Failed, then opened" }
    : { tone: "bad", state: "Does not open" };
  const tile = (answer) => ({
    id: `${answer.place}-${answer.at}`, place: inPlace(answer.place), tone: answer.state === "up" ? "good" : "bad",
    state: answer.state === "up" ? `Opens${answer.latencyMs != null ? ` in ${formatMs(answer.latencyMs)}` : ""}` : "Does not open",
    detail: answer.source === "cloud" ? "NetShare server" : NETWORKS[answer.network] || "Phone",
  });
  const network = again.map((answer) => NETWORKS[answer.network]).find(Boolean);
  return [
    { id: "home", place: inPlace(alarm.place), ...home, detail: alarm.source === "cloud" ? "NetShare server" : [again.length ? "2 looks" : null, network].filter(Boolean).join(", ") || "Phone" },
    ...seen.filter((answer) => !answer.isHome).sort((a, b) => (a.state === b.state ? 0 : a.state === "down" ? -1 : 1)).map(tile),
  ];
}

/** What the answers mean, or null when they don't say more than the failed check. @returns {{ title, lead, advice }} */
export function describeAffected({ monitor, incident }) {
  const { alarm } = incident;
  if (!alarm || !["here_only", "some", "everywhere"].includes(alarm.verdict)) return null;
  const name = nameOf(monitor);
  const away = alarm.answers.filter((answer) => !answer.isHome);
  const [up, down] = ["up", "down"].map((state) => away.filter((answer) => answer.state === state));
  const place = inPlace(alarm.place);
  const was = incident.ongoing ? "is" : "was";
  if (alarm.verdict === "everywhere") {
    return { title: `${name} ${was} down everywhere NetShare looked`, lead: `It did not open from ${place}, and not from ${listedPlaces(down)} either.`, advice: "So the problem is at the website itself, not at one network." };
  }
  if (alarm.verdict === "some") {
    return { title: `${name} ${was} down for some of your visitors`, lead: `It did not open from ${place} and ${listedPlaces(down)}.${up.length ? ` It opened from ${listedPlaces(up)}.` : ""}`, advice: "The website answers some visitors, so look at what stands between it and the others: the firewall, the CDN or an overloaded server." };
  }
  if (alarm.source === "cloud") {
    return { title: `${name} ${incident.ongoing ? "works" : "worked"} from phones, but not from the cloud`, lead: `It opened from ${listedPlaces(up)}. Only the NetShare server could not open it.`, advice: "Your visitors may see nothing wrong. A firewall often blocks servers and lets phones through. If it does, watch this page from a country and not from the cloud." };
  }
  return {
    title: `${name} ${was} down in ${place}. It ${incident.ongoing ? "works" : "worked"} elsewhere.`, lead: `It opened from ${listedPlaces(up)}, but not from ${place}.`,
    advice: `The website itself ${incident.ongoing ? "is" : "was"} running, so restarting it does not help. Something between ${place} and your hosting company blocks visitors, for example a firewall rule, a country block or a network problem.`,
  };
}

/** The shape the "Needs you" page already knows how to show. */
export const asItem = ({ monitor, incident, decision }) => ({
  kind: "uptime_down", monitorKind: "uptime", id: incident.itemId, monitorId: monitor.id, name: monitor.name, url: monitor.url,
  since: incident.startedAt, endedAt: incident.endedAt, at: incident.lastFailedAt, failedAgainAt: decision?.failedAgainAt || null, facts: incident.facts,
});

export const durationMs = ({ incident, monitor }, now) => {
  // Without new checks nobody knows how long it went on, so the clock stops at the last failed one.
  const until = incident.ongoing ? (monitor.status === "active" ? now : timeOf(incident.lastFailedAt)) : timeOf(incident.endedAt);
  return Math.max(0, until - timeOf(incident.startedAt));
};

/** @returns {{ phase, tone, label, title, lead, steps, advice, notice, primary }} phase: open | proving | unwatched | over */
export function describeIncident(data, now) {
  const { monitor, incident, decision } = data;
  const item = asItem(data);
  const name = nameOf(item);
  const { facts } = incident;
  const lasted = span(durationMs(data, now));
  const once = facts.checksInRow === 1;
  if (!incident.ongoing) {
    return {
      phase: "over", tone: "good", label: "Works again", title: once ? `${name} failed one check` : `${name} was down for ${lasted}`,
      lead: once ? `${capital(failureText(facts))}. The next check found the page working.` : `${capital(failureText(facts))} at the last failed check. A check on ${clock(incident.endedAt)} found the page working again.`,
      steps: null, advice: null, notice: null, primary: null,
    };
  }
  const words = describeItem(item, now);
  if (monitor.status !== "active") {
    return {
      ...words, phase: "unwatched", label: "Not watching", tone: "warn", title: `${name} was down when the checks stopped`, primary: null,
      lead: `${capital(failureText(facts))}. NetShare no longer checks this page, so it can't tell whether it works now.`, notice: null,
    };
  }
  const proving = decision?.state === "done" && !decision.failedAgainAt;
  const affected = describeAffected(data);
  return {
    ...words, phase: proving ? "proving" : "open",
    // How long it has been going on moves to the small line above the headline.
    ...(affected ? { title: affected.title, lead: affected.lead, label: `Down for ${lasted}`, meaning: affected.advice, ...(incident.alarm.verdict === "here_only" ? { steps: null, advice: null } : {}) } : {}),
  };
}

/** When it started and ended, as the gap between the checks on both sides. */
export function incidentFacts({ monitor, incident }) {
  const { facts } = incident;
  const between = (from, to) => (from && clock(from) === clock(to) ? clock(to) : from ? `${clock(from)} to ${clock(to, { day: new Date(from).toDateString() !== new Date(to).toDateString() })}` : `Before ${clock(to)}`);
  return [
    { label: "It broke", value: between(incident.lastGoodAt, incident.startedAt), note: incident.lastGoodAt ? "Between the last good check and the first failed one" : "The first check already failed" },
    !incident.ongoing && { label: "It came back", value: between(incident.lastFailedAt, incident.endedAt), note: "Between the last failed check and the first good one" },
    { label: "Checks", value: `${facts.checksInRow} failed`, note: `One check every ${span(monitor.intervalMinutes * 60_000)}` },
  ].filter(Boolean);
}

/** One line of the story: { tone, title, text }. */
export function eventWords(event) {
  const from = event.place ? ` from ${event.place}` : "";
  switch (event.kind) {
    case "last_good": return { tone: "good", title: "Last good check", text: `The page still worked${from}.` };
    case "first_failed": return { tone: "bad", title: "First failed check", text: `Checked${from}: ${failureText(event)}.` };
    case "failed_again": return { tone: "bad", title: "Failed again", text: "So it isn't a short hiccup." };
    case "error_changed": return { tone: "bad", title: "The error changed", text: `From then on, ${failureText(event)}.` };
    case "other_place": return event.state === "down"
      ? { tone: "bad", title: `Fails from ${event.place} too`, text: `There, ${failureText(event)}.` }
      : { tone: "good", title: `Works from ${event.place}`, text: "The page opened there at that time." };
    case "asked": return { tone: "info", title: `NetShare asked ${plural(event.count, "other place")} to look`, text: "Before it woke you up, they opened the same page." };
    case "told": return { tone: "info", title: "You were told", text: event.email ? "By email and in the app." : "In the app." };
    case "marked_fixed": return { tone: "info", title: "You marked it as fixed", text: "The next check had to prove it." };
    case "reminder": return { tone: "info", title: "You asked for a reminder", text: `For ${clock(event.until)}.` };
    case "still_failing": return { tone: "bad", title: "Still failing after that", text: `${capital(failureText(event))}.` };
    case "latest_failed": return { tone: "bad", title: "Still down", text: `${plural(event.checks, "failed check")} in a row.` };
    default: return { tone: "good", title: "Works again", text: `The page opened${from}${event.latencyMs != null ? ` in ${formatMs(event.latencyMs)}` : ""}.` };
  }
}

/** Every place that checked the page during the outage. */
export const placeRows = ({ incident }) => incident.facts.places.map((place) => ({
  label: place.label, tone: place.state === "down" ? "bad" : place.state === "slow" ? "warn" : "good",
  state: place.state === "down" ? (incident.ongoing ? "Fails" : "Failed") : place.state === "slow" ? "Slow" : incident.ongoing ? "Works" : "Worked",
  detail: place.state === "down" ? (place.httpStatus != null ? `HTTP ${place.httpStatus}` : capital(failureText(place))) : clock(place.at),
}));
export const placesNote = ({ incident }) => (incident.facts.places.length < 2 ? "Only one place checked this page. A second monitor from another region shows whether everyone is affected." : null);

/** Sales missed, from the client's own number. null until there is one. */
export function missedSales(perHour, ms) {
  const amount = Number(String(perHour ?? "").replace(/[,\s]/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Math.round((amount * ms) / 3_600_000);
}

export const otherOutage = (outage) => ({
  title: outage.endedAt ? (outage.checks === 1 ? "One failed check" : `Down for ${span(timeOf(outage.endedAt) - timeOf(outage.startedAt))}`) : "Still down",
  text: `${clock(outage.startedAt)}. ${capital(failureText(outage))}.`,
});
