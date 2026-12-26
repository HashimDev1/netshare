/** Words for the page of uptime alarms: which ones were sent, which were held back, and why. */
import { span } from "../live/format.js";
import { incidentPath, monitorPath, nameOf, shortUrl } from "../needsYou/decisionView.js";

const timeOf = (value) => new Date(value ?? NaN).getTime();
const listOf = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);
const inPlace = (place) => (place === "Cloud" ? "the NetShare cloud" : place);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const namesOf = (answers) => listOf([...new Set(answers.map((answer) => inPlace(answer.place)))]);

/** Why an alarm was held back, or what the client was told. */
function resultOf(alarm) {
  const answers = alarm.answers || [];
  const down = answers.filter((answer) => answer.state === "down" && !answer.isHome);
  const again = answers.find((answer) => answer.isHome && answer.state === "up");
  switch (alarm.verdict) {
    case "other_phone": return `Another phone in ${inPlace(alarm.place)} opened it`;
    case "worked_again": return again?.at ? `It opened there again ${span(timeOf(again.at) - timeOf(alarm.failedAt))} later` : "It opened there again";
    case "here_only": return alarm.source === "cloud" ? "Fails only from the NetShare cloud" : `Down only in ${inPlace(alarm.place)}`;
    case "some": return `Also down in ${namesOf(down)}`;
    case "everywhere": return "Down everywhere";
    default: return "Nobody else could look, so you got it";
  }
}

export function alarmRow(alarm) {
  const answered = (alarm.answers || []).filter((answer) => ["up", "down"].includes(answer.state));
  const up = answered.filter((answer) => answer.state === "up").length;
  return {
    id: alarm.id, at: alarm.failedAt, name: nameOf(alarm), url: shortUrl(alarm.url), place: `Failed from ${inPlace(alarm.place)}`,
    others: alarm.status === "asking" ? "Looking now" : answered.length ? `${up} of ${plural(answered.length, "look")} opened it` : "No answer",
    result: alarm.status === "asking" ? "Waiting for their answers" : resultOf(alarm),
    to: alarm.status === "held" ? monitorPath("uptime", alarm.monitorId) : incidentPath(alarm.monitorId, alarm.sequence),
  };
}

/** @returns {{ title, lead, groups: [{ title, tone, rows }] }} */
export function describeAlarms({ alarms, confirmFirst, watching }) {
  const rows = (status) => alarms.filter((alarm) => alarm.status === status).map(alarmRow);
  const [asking, sent, held] = ["asking", "sent", "held"].map(rows);
  const got = sent.length ? `You got ${plural(sent.length, "alarm")} this week.` : "You got no alarm this week.";
  return {
    title: !watching && !alarms.length ? "No website to watch yet" : `${got}${held.length ? ` NetShare held back ${held.length}.` : ""}`,
    lead: confirmFirst ? "When a check fails, other places open the same page before anyone wakes you up." : "You get every failure at once, also a short hiccup of one phone.",
    groups: [
      { title: "Looking now", tone: "warn", rows: asking },
      { title: "Sent to you", tone: "bad", rows: sent },
      { title: "Held back", tone: "good", rows: held },
    ].filter((group) => group.rows.length),
  };
}
