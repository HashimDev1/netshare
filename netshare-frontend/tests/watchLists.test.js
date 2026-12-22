import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { calendarMarks, certificateRows, certificateSummary, contentRow, contentSummary, uptimeRow, uptimeRows, uptimeSummary } from "../src/pages/client/watchList/watchListView.js";

const now = Date.parse("2026-12-21T12:00:00Z");
const DAY = 86_400_000;
const at = (minutes) => new Date(now - minutes * 60_000).toISOString();
const run = (sequence, minutes, state, ms = 100) => ({ sequence, completedAt: at(minutes), status: "completed", availabilitySuccess: state !== "down", outcomeCategory: { up: "available", down: "target_unavailable", slow: "degraded_performance", skipped: "check_error" }[state], responseLatencyMs: ms });
const site = (recentRuns, extra = {}) => ({ _id: "1", name: "Shop", targetUrl: "https://shop.example/", status: "active", latencyThresholdMs: 800, recentRuns, ...extra });

describe("uptime list", () => {
  it("counts the time from the first failed check in a row", () => {
    const row = uptimeRow(site([run(4, 5, "down"), run(3, 10, "skipped"), run(2, 15, "down"), run(1, 20, "up")]), now);
    assert.deepEqual([row.state, row.note, row.look, row.failed], ["Down", "for 15 min", true, 2]);
    assert.deepEqual(row.checks.map((check) => check.state), ["up", "down", "check_error", "down"]);
    assert.equal(uptimeRow(site([run(2, 5, "down"), run(1, 15, "down")]), now).note, "for more than 15 min");
  });
  it("does not blame the website for a check that did not run", () => {
    assert.equal(uptimeRow(site([run(2, 5, "skipped"), run(1, 10, "up")]), now).state, "Working");
    assert.equal(uptimeRow(site([run(1, 5, "skipped")]), now).state, "Not checked");
    assert.equal(uptimeRow(site([]), now).state, "Waiting");
  });
  it("puts what is down first and keeps paused ones out of the count", () => {
    const rows = uptimeRows([site([run(1, 5, "up")], { _id: "a", name: "A" }), site([run(1, 5, "down")], { _id: "b", name: "B", status: "paused" }), site([run(1, 5, "down")], { _id: "c", name: "C" })], now);
    assert.deepEqual(rows.map((row) => row.id), ["c", "b", "a"]);
    assert.equal(uptimeSummary(rows), "You watch 3 websites. 1 is down now. 1 is paused.");
    assert.equal(uptimeSummary(rows.slice(2)), "You watch 1 website. It works now.");
  });
});

describe("content list", () => {
  const page = { _id: "1", name: "Pricing", targetUrl: "https://rival.example/", status: "active", lastRunAt: at(5), totalChanges: 2, lastChangeImportance: "high", lastDiffSummary: { headline: "Pro is cheaper" }, activity: { changes24h: 1, days: [{ date: "2026-12-20", changes: 1, checks: 3 }, { date: "2026-12-21", changes: 2, checks: 3 }] } };
  it("shows the latest change and the days it happened", () => {
    const row = contentRow(page, now);
    assert.deepEqual([row.state, row.headline, row.changes, row.days.map((day) => day.height)], ["Important", "Pro is cheaper", 3, [50, 100]]);
    assert.equal(contentSummary([row]), "You watch 1 page. 1 page changed in the last 24 hours.");
  });
  it("tells a page that can't be read from a quiet one", () => {
    assert.equal(contentRow({ ...page, lastErrorReason: "HTTP 503" }, now).state, "Can't read");
    assert.equal(contentRow({ ...page, activity: { changes24h: 0, days: [] } }, now).state, "Quiet");
    assert.equal(contentRow({ ...page, lastRunAt: null }, now).state, "Waiting");
  });
});

describe("certificate list", () => {
  const cert = (id, days, extra = {}) => ({ _id: id, hostname: `${id}.example`, targetUrl: `https://${id}.example/`, status: "active", warningDays: 30, lastValidFrom: new Date(now - 60 * DAY).toISOString(), lastValidTo: new Date(now + days * DAY + 1000).toISOString(), lastHostnameMatch: true, lastChainTrusted: true, lastTrusted: true, lastIsSelfSigned: false, ...extra });
  it("puts all of them on one calendar, the most urgent first", () => {
    const rows = certificateRows([cert("late", 200), cert("soon", 10), cert("wrong", 100, { lastHostnameMatch: false })], now);
    assert.deepEqual(rows.map((row) => [row.id, row.share, row.look]), [["wrong", 50, true], ["soon", 5, true], ["late", 100, false]]);
    assert.equal(certificateSummary(rows), "You watch 3 certificates. 2 need work.");
    assert.equal(certificateSummary([rows[2]]), "You watch 1 certificate. The next one expires in 200 days.");
  });
  it("does not call a website secure when the last check got no answer", () => {
    assert.equal(certificateRows([cert("gone", 200, { lastErrorReason: "ENOTFOUND" })], now)[0].state, "Can't connect");
  });
  it("marks at most six months", () => {
    const marks = calendarMarks(398, now);
    assert.ok(marks.length <= 6 && marks.every((mark) => mark.at > 0 && mark.at <= 97));
    assert.equal(marks[0].label, "Jan");
  });
});
