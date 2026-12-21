/**
 * Words for the page of one outage. The server sends facts; every sentence a client reads is written here.
 * Checks happen at intervals, so a start or an end is told as the time between two checks, never as one exact moment.
 */
import { clock, span } from "../live/format.js";
import { describeItem, formatMs, nameOf } from "../needsYou/decisionView.js";

const timeOf = (v) => new Date(v ?? NaN).getTime();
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
  return { ...words, phase: proving ? "proving" : "open" };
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
