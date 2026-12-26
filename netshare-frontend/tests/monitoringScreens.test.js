import { test } from 'node:test';
import assert from 'node:assert/strict';
import { affectedTiles, asItem, describeAffected, describeIncident, eventWords } from '../src/pages/client/incident/incidentView.js';
import { hostReport } from '../src/pages/client/needsYou/decisionView.js';
import { alarmRow, describeAlarms } from '../src/pages/client/alarms/alarmsView.js';
import { describeCertificate, describeUptime, renewalLine, renewalReason, renewalReport } from '../src/pages/client/overview/overviewView.js';
import { uptimeRow } from '../src/pages/client/watchList/watchListView.js';
import { comeOut, cost, describeBoard, emptyCell } from '../src/pages/client/rivals/rivalsView.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const DAY = 86_400_000;
const iso = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const answer = (place, state, extra = {}) => ({ place, source: place === 'Cloud' ? 'cloud' : 'node', isHome: false, state, network: null, httpStatus: null, latencyMs: null, at: iso(26), ...extra });
const alarm = (extra = {}) => ({
  id: 'a1', sequence: 12, place: 'Pakistan', source: 'node', reason: 'Timed out', failedAt: iso(27), askedAt: iso(27), decidedAt: iso(26), status: 'sent', verdict: 'here_only',
  answers: [answer('Pakistan', 'down', { isHome: true, network: 'cellular' }), answer('Germany', 'up', { network: 'wifi', latencyMs: 420 }), answer('Cloud', 'up'), answer('Japan', 'no_answer')], ...extra,
});
const outage = (extra = {}) => ({
  monitor: { id: 'm1', name: 'Time House', url: 'https://timehouse.example/', status: 'active', intervalMinutes: 5 },
  incident: {
    sequence: 12, itemId: 'uptime:m1:down', ongoing: true, startedAt: iso(27), lastGoodAt: iso(32), lastFailedAt: iso(2), endedAt: null, events: [], alarm: alarm(), ...extra,
    facts: { checksInRow: 6, step: 'connect', httpStatus: null, stepTimes: {}, places: [{ label: 'Pakistan', state: 'down', at: iso(2) }, { label: 'Germany', state: 'up', at: iso(26) }], recent: [], skipped: 0 },
  },
  decision: null, others: { count: 0, outages: [] },
});

test('an outage in one country names it, and does not tell the client to restart the website', () => {
  const words = describeIncident(outage(), NOW);
  assert.equal(words.title, 'Time House is down in Pakistan. It works elsewhere.');
  assert.equal(words.label, 'Down for 27 min');
  assert.equal(words.lead, 'It opened from Germany and the NetShare cloud, but not from Pakistan.');
  assert.match(words.meaning, /restarting it does not help/);
  assert.equal(words.steps, null);
  const tiles = affectedTiles(alarm());
  assert.deepEqual(tiles.map((tile) => [tile.place, tile.state, tile.detail]), [['Pakistan', 'Does not open', '2 looks, Mobile data'], ['Germany', 'Opens in 420 ms', 'Wi-Fi'], ['the NetShare cloud', 'Opens', 'NetShare server']]);
  const message = hostReport(asItem(outage()), NOW);
  assert.match(message, /Opens from: Germany/);
  assert.match(message, /blocks visitors from Pakistan\. Thank you\./);
});

test('the other verdicts say who is affected', () => {
  const words = (extra) => describeAffected(outage({ alarm: alarm(extra) }));
  assert.match(words({ verdict: 'everywhere', answers: [answer('Germany', 'down')] }).title, /down everywhere/);
  assert.equal(words({ verdict: 'some', answers: [answer('Germany', 'down'), answer('Japan', 'up')] }).lead, 'It did not open from Pakistan and Germany. It opened from Japan.');
  assert.match(words({ place: 'Cloud', source: 'cloud' }).title, /works from phones, but not from the cloud/);
  assert.equal(words({ verdict: 'unknown', answers: [] }), null);
  assert.equal(affectedTiles(alarm({ answers: [answer('Germany', 'no_answer')] })), null);
  assert.equal(eventWords({ kind: 'asked', at: iso(1), count: 1 }).title, 'NetShare asked 1 other place to look');
});

test('the alarms page separates what was sent from what was held back', () => {
  const held = alarm({ id: 'a2', status: 'held', verdict: 'worked_again', monitorId: 'm1', url: 'https://timehouse.example/', name: 'Time House', answers: [answer('Pakistan', 'up', { isHome: true, at: iso(26.5) }), answer('Germany', 'up')] });
  const sent = { ...alarm(), monitorId: 'm1', url: 'https://timehouse.example/', name: null };
  const words = describeAlarms({ alarms: [sent, held], confirmFirst: true, watching: 1 });
  assert.equal(words.title, 'You got 1 alarm this week. NetShare held back 1.');
  assert.deepEqual(words.groups.map((group) => group.title), ['Sent to you', 'Held back']);
  assert.deepEqual([alarmRow(held).others, alarmRow(held).result, alarmRow(held).to], ['2 of 2 looks opened it', 'It opened there again 30 s later', '/client/uptime-monitors/m1']);
  assert.deepEqual([alarmRow(sent).result, alarmRow(sent).to], ['Down only in Pakistan', '/client/uptime-monitors/m1/incidents/12']);
  assert.equal(alarmRow({ ...sent, status: 'asking', verdict: null }).others, 'Looking now');
});

test('a held back alarm is not shown as an outage', () => {
  const run = (sequence, extra = {}) => ({ sequence, status: 'completed', availabilitySuccess: true, outcomeCategory: 'available', responseLatencyMs: 300, completedAt: iso(100 - sequence), ...extra });
  const failed = { availabilitySuccess: false, outcomeCategory: 'target_unavailable', heldBack: true };
  const monitor = { _id: 'm1', name: 'Time House', targetUrl: 'https://timehouse.example/', status: 'active' };
  const row = uptimeRow({ ...monitor, recentRuns: [run(1), run(2, failed)] }, NOW);
  assert.deepEqual([row.state, row.note, row.failed, row.usual], ['Working', '1 false alarm held back', 0, 300]);
  assert.equal(describeUptime({ monitor, incidents: [{ ongoing: true, startedAt: iso(1) }], latest: run(2, failed), now: NOW }).label, 'Working');
});

test('a missed renewal is told with its rhythm', () => {
  const cert = { hostname: 'timehouse.example', issuer: "Let's Encrypt", validTo: new Date(NOW + 24 * DAY).toISOString(), chainTrusted: true, hostnameMatch: true };
  const monitor = { warningDays: 30, renewalExpectedAt: new Date(NOW - 6 * DAY).toISOString() };
  const words = describeCertificate({ monitor, cert, now: NOW });
  assert.deepEqual([words.label, words.title, words.late], ['6 days late', 'Your certificate did not renew itself', 6]);
  assert.match(words.lead, /still works for 24 days/);
  // On its usual day, and with nothing learned yet.
  assert.equal(describeCertificate({ monitor: { ...monitor, renewalExpectedAt: new Date(NOW - DAY).toISOString() }, cert, now: NOW }).label, 'Secure');
  assert.equal(describeCertificate({ monitor: { warningDays: 30 }, cert, now: NOW }).label, 'Renew soon');
  assert.equal(describeCertificate({ monitor, cert: { ...cert, validTo: new Date(NOW - DAY).toISOString() }, now: NOW }).label, 'Expired');
  const renewal = { renewals: [new Date(NOW - 126 * DAY), new Date(NOW - 66 * DAY)], expectedAt: monitor.renewalExpectedAt, validTo: cert.validTo, usualDaysBefore: 30 };
  const line = renewalLine(renewal);
  assert.deepEqual(line.map((stop) => stop.label), ['Renewed', 'Renewed', 'Should have renewed', 'Stops working']);
  assert.deepEqual([line[0].place, line[3].place], [0, 100]);
  assert.match(renewalReason(renewal), /renew 2 times, about 30 days before the end\. A usual reminder 14 days before the end would come on Dec 30\./);
  assert.match(renewalReport({ cert, renewal }), /did not renew itself/);
});

const cell = (text, versus = null, before = null) => ({ text, versus, before, line: text, url: 'https://x.example/' });
const site = (name, isOwn = false) => ({ site: name, isOwn, pages: [{ read: true }], waiting: false });
const board = (questions, sites = [site('mine.example', true), site('a.example'), site('b.example')]) => ({ ownSite: sites.find((entry) => entry.isOwn)?.site || null, sites, questions });

test('the rival board says where the shop loses and wins', () => {
  const data = board([
    { id: 'free_delivery', answers: [cell('From Rs 4,000'), cell('From Rs 3,000', 'better', 'From Rs 5,000'), cell('Every order', 'better')] },
    { id: 'returns', answers: [cell('14 days'), cell('7 days', 'worse'), null] },
    { id: 'own_1', words: 'gift wrapping', answers: [null, cell('Gift wrapping is free'), null] },
  ]);
  assert.equal(describeBoard(data).title, 'a.example and b.example beat your free delivery offer');
  assert.match(describeBoard(data).lead, /1 answer changed this week/);
  const result = comeOut(data);
  assert.equal(result.loses[0].text, 'Free delivery: a.example has "from Rs 3,000" and b.example has "every order". You have "from Rs 4,000".');
  assert.match(result.wins[0].text, /longest time for returns/);
});

test('the rival board claims nothing without answers', () => {
  const nothing = board([{ id: 'returns', answers: [cell('14 days'), null, null] }]);
  assert.deepEqual(comeOut(nothing), { loses: [], wins: [] });
  assert.equal(describeBoard(nothing).title, 'Not enough answers to compare yet');
  assert.equal(describeBoard(board([], [site('a.example')])).title, 'Add your own shop to see where you stand');
  assert.equal(emptyCell(site('a')), 'Not on these pages');
  assert.equal(emptyCell({ ...site('a'), pages: [] }), 'No page watched');
  assert.equal(emptyCell({ ...site('a'), pages: [{ read: false }], waiting: true }), 'Reading now');
  assert.equal(cost({ pages: 3, creditsPerCheck: 2, checks: 90 }), 540);
});
