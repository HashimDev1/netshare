/**
 * What the lists of watched websites, pages and certificates say about each row.
 * A row: { id, name, url, watched, paused, tone, state, note, look, order }. look: the client should open it. Lower order comes first.
 */
import { span } from "../live/format.js";
import { median } from "../live/liveInsights.js";
import { formatMs, nameOf, shortUrl } from "../needsYou/decisionView.js";
import { daysLeft, describeCertificate, plural } from "../overview/overviewView.js";
import { getRunState } from "../regionalUptimeView.js";
import { normalizeSslCert } from "../sslMonitorView.js";

const timeOf = (value) => new Date(value ?? NaN).getTime();
const doneAt = (run) => timeOf(run.completedAt || run.scheduledAt);
const base = (monitor) => ({
  id: String(monitor._id), projectId: String(monitor.projectId || ""), name: nameOf({ name: monitor.name, url: monitor.targetUrl }), url: shortUrl(monitor.targetUrl),
  watched: ["active", "paused"].includes(monitor.status), paused: monitor.status === "paused",
});
const sorted = (rows) => rows.sort((a, b) => Number(b.watched) - Number(a.watched) || a.order - b.order || a.name.localeCompare(b.name));

// ── Uptime ────────────────────────────────────────────────────────────

export function uptimeRow(monitor, now) {
  const runs = (monitor.recentRuns || []).filter((run) => getRunState(run) !== "pending").sort((a, b) => b.sequence - a.sequence);
  // The page opened when NetShare looked again, so a held back alarm is not an outage.
  const states = runs.map((run) => (run.heldBack ? "held" : getRunState(run)));
  const times = runs.filter((run, index) => ["up", "slow"].includes(states[index])).map((run) => run.responseLatencyMs).filter((ms) => typeof ms === "number");
  const row = {
    ...base(monitor), usual: times.length ? median(times) : null, limit: monitor.latencyThresholdMs || null,
    checks: runs.map((run, index) => ({ id: run.sequence, state: states[index], ms: run.responseLatencyMs ?? null, at: doneAt(run) })).reverse(),
    failed: states.filter((state) => state === "down").length, held: states.filter((state) => state === "held").length,
  };
  const words = (tone, state, note, order) => ({ ...row, tone, state, note, order, look: row.watched && !row.paused && ["bad", "warn"].includes(tone) });
  if (!runs.length) return words("muted", "Waiting", "for the first check", 2);
  // A check that NetShare could not run says nothing about the website, so the one before it counts.
  const current = states.findIndex((state) => state !== "check_error");
  if (current < 0) return words("warn", "Not checked", "NetShare could not check it", 1);
  if (states[current] === "down") {
    let first = current;
    while (["down", "check_error"].includes(states[first + 1])) first += 1;
    while (states[first] === "check_error") first -= 1;
    const whole = first === runs.length - 1 && runs.length > 1;
    return words("bad", row.watched ? "Down" : "Was down", row.watched ? `for ${whole ? "more than " : ""}${span(now - doneAt(runs[first]))}` : "at the last check", row.paused ? 2 : 0);
  }
  if (states[current] === "slow") return words("warn", "Slow", `answered in ${formatMs(runs[current].responseLatencyMs)}`, 1);
  const outage = states.indexOf("down");
  return words("good", "Working", outage < 0 ? (row.held ? `${plural(row.held, "false alarm")} held back` : "no failed check") : `failed ${span(now - doneAt(runs[outage]))} ago`, 3);
}
export const uptimeRows = (monitors, now) => sorted(monitors.map((monitor) => uptimeRow(monitor, now)));

export function uptimeSummary(rows) {
  const watched = rows.filter((row) => row.watched);
  const running = watched.filter((row) => !row.paused);
  const down = running.filter((row) => row.state === "Down").length;
  const slow = running.filter((row) => row.state === "Slow").length;
  if (!watched.length) return "None of these websites is watched any more.";
  const pausedCount = watched.length - running.length;
  const pausedText = pausedCount && running.length ? ` ${pausedCount} ${pausedCount === 1 ? "is" : "are"} paused.` : "";
  const rest = [down && `${down} ${down === 1 ? "is" : "are"} down`, slow && `${slow} ${slow === 1 ? "is" : "are"} slow`].filter(Boolean).join(" and ");
  return `You watch ${plural(watched.length, "website")}. ${rest ? `${rest} now.` : !running.length ? "All checks are paused." : running.every((row) => row.state === "Working") ? (watched.length === 1 ? "It works now." : pausedCount ? `${running.length} ${running.length === 1 ? "works" : "work"} now.` : "All of them work now.") : "None of them is down."}${pausedText}`;
}

// ── Content change ────────────────────────────────────────────────────

export function contentRow(monitor, now) {
  const days = monitor.activity?.days || [];
  const changes = days.reduce((sum, day) => sum + day.changes, 0);
  const most = Math.max(1, ...days.map((day) => day.changes));
  const important = ["high", "critical"].includes(monitor.lastChangeImportance);
  const today = monitor.activity?.changes24h || 0;
  const row = { ...base(monitor), changes, days: days.map((day) => ({ ...day, height: (day.changes / most) * 100 })), headline: monitor.totalChanges ? monitor.lastDiffSummary?.headline || monitor.lastMeaningfulSummary : null };
  const words = (tone, state, note, order) => ({ ...row, tone, state, note, order, look: row.watched && !row.paused && ["bad", "warn"].includes(tone) });
  if (!monitor.lastRunAt) return words("muted", "Waiting", "for the first check", 2);
  if (monitor.lastErrorReason) return words("warn", "Can't read", `tried ${span(now - timeOf(monitor.lastRunAt))} ago`, 0);
  if (today) return words(important ? "warn" : "info", important ? "Important" : "Changed", `${plural(today, "change")} in 24 hours`, important ? 0 : 1);
  return words("good", "Quiet", changes ? "no change in 24 hours" : "no change in 14 days", 3);
}
export const contentRows = (monitors, now) => sorted(monitors.map((monitor) => contentRow(monitor, now)));

export function contentSummary(rows) {
  const watched = rows.filter((row) => row.watched);
  if (!watched.length) return "None of these pages is watched any more.";
  const changed = watched.filter((row) => ["Important", "Changed"].includes(row.state)).length;
  return `You watch ${plural(watched.length, "page")}. ${changed ? `${plural(changed, "page")} changed in the last 24 hours.` : "Nothing changed in the last 24 hours."}`;
}

// ── Certificates ──────────────────────────────────────────────────────

export function certificateRow(monitor, now) {
  const cert = normalizeSslCert({ monitor });
  const words = describeCertificate({ monitor, cert, now });
  const left = daysLeft(cert, now);
  const row = base(monitor);
  return {
    ...row, name: cert.hostname || row.name, tone: words.tone === "info" ? "muted" : words.tone, state: words.label, left, expires: cert.validTo, issuer: cert.issuer,
    look: row.watched && !row.paused && ["bad", "warn"].includes(words.tone), order: words.tone === "bad" ? -1 : left ?? 9999,
  };
}
/** All certificates on one calendar: the line starts today and ends with the one that lasts longest. */
export function certificateRows(monitors, now) {
  const rows = sorted(monitors.map((monitor) => certificateRow(monitor, now)));
  const longest = Math.max(90, ...rows.map((row) => row.left ?? 0));
  return rows.map((row) => ({ ...row, longest, share: row.left == null ? null : Math.max(0, Math.min(100, (row.left / longest) * 100)) }));
}

/** Month names for the calendar, at most six of them. */
export function calendarMarks(longest, now) {
  const marks = [];
  const date = new Date(now);
  date.setDate(1);
  date.setHours(12, 0, 0, 0);
  for (;;) {
    date.setMonth(date.getMonth() + 1);
    const at = ((date.getTime() - now) / 86_400_000 / longest) * 100;
    if (at > 97) break;
    marks.push({ at, label: date.toLocaleDateString("en-US", { month: "short" }) });
  }
  const step = Math.ceil(marks.length / 6);
  return marks.filter((_, index) => index % step === 0);
}

export function certificateSummary(rows) {
  const watched = rows.filter((row) => row.watched);
  if (!watched.length) return "None of these certificates is watched any more.";
  const look = watched.filter((row) => row.look).length;
  const next = watched.filter((row) => row.left != null && row.left >= 0).sort((a, b) => a.left - b.left)[0];
  return `You watch ${plural(watched.length, "certificate")}. ${look ? `${look} ${look === 1 ? "needs" : "need"} work.` : next ? `The next one expires in ${plural(next.left, "day")}.` : "The first results are on their way."}`;
}
