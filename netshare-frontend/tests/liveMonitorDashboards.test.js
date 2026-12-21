import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter } from 'react-router-dom';
import {
  buildSellerBoard, buildSellerTracks, buildTremors, changeRhythm, changeStats, checkHealth, comparePhases,
  describeLiveState, downtimeBudget, formatCountdown, keywordHits, pollDelayMs, priceMove, priceRange,
  recoveryStats, redline, reliabilityByHour, stepSegments,
} from '../src/pages/client/live/liveInsights.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ago) => new Date(NOW - ago).toISOString();

let server;
let pages;
before(async () => {
  server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  pages = Object.fromEntries(await Promise.all(['UptimeDashboard', 'ContentDashboard', 'PriceDashboard', 'LiveParts']
    .map(async (name) => [name, await server.ssrLoadModule(`/src/pages/client/live/${name}.jsx`)])));
});
after(async () => { await server?.close(); });
const render = (component, props) => renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(component, props)));

const LIVE = { state: 'waiting', isLive: true, now: NOW, connected: true, label: 'Next check in 02:00', progress: 60 };

/* ── Live state ── */

test('the live bar state follows the monitor and never calls a stopped monitor live', () => {
  const active = { status: 'active', intervalMinutes: 5, nextRunAt: iso(-2 * MIN) };
  assert.deepEqual(describeLiveState({ monitor: active, now: NOW }), { state: 'waiting', isLive: true, label: 'Next check in 02:00', progress: 60 });
  assert.equal(describeLiveState({ monitor: active, now: NOW, phase: 'running' }).state, 'running');
  assert.equal(describeLiveState({ monitor: { ...active, nextRunAt: iso(MIN) }, now: NOW }).state, 'due');
  assert.equal(describeLiveState({ monitor: { status: 'budget_exhausted', inFlightRuns: 1 }, now: NOW }).label, 'Running the last check');
  for (const status of ['paused', 'completed', 'budget_exhausted', 'cancelled']) assert.equal(describeLiveState({ monitor: { status }, now: NOW }).isLive, false, status);
  assert.equal(formatCountdown(65 * MIN), '1 h 05 min');
});

test('polling stops with the monitor and speeds up without a socket or during a check', () => {
  const monitor = { status: 'active' };
  assert.equal(pollDelayMs({ monitor, state: 'ended' }), null);
  assert.equal(pollDelayMs({ monitor, state: 'running', connected: true }), 5_000);
  assert.ok(pollDelayMs({ monitor, state: 'waiting', connected: false }) < pollDelayMs({ monitor, state: 'waiting', connected: true }));
});

/* ── Uptime ── */

const upRun = (sequence, ago, extra = {}) => ({ sequence, status: 'completed', outcomeCategory: 'available', availabilitySuccess: true, httpStatus: 200, responseLatencyMs: 300, completedAt: iso(ago), ...extra });
const downRun = (sequence, ago) => ({ sequence, status: 'completed', outcomeCategory: 'target_unavailable', availabilitySuccess: false, httpStatus: 503, completedAt: iso(ago) });

test('downtime is counted only inside the window and against the chosen target', () => {
  const incidents = [
    { startedAt: iso(HOUR), resolvedAt: iso(30 * MIN), durationMs: 30 * MIN },
    { startedAt: iso(30 * DAY + HOUR), resolvedAt: iso(30 * DAY - 10 * MIN), durationMs: 70 * MIN },
    { startedAt: iso(50 * DAY), resolvedAt: iso(49 * DAY), durationMs: DAY },
  ];
  const budget = downtimeBudget(incidents, { targetPercent: 99.9, now: NOW });
  assert.equal(budget.usedMs, 40 * MIN);
  assert.equal(budget.incidents, 2);
  assert.equal(Math.round(budget.allowedMs / 1000), 2592);
  assert.ok(downtimeBudget(incidents, { targetPercent: 99.99, now: NOW }).leftMs < 0);
  // An open outage counts to the last check that saw it, not to now.
  assert.equal(downtimeBudget([{ startedAt: iso(5 * HOUR), resolvedAt: null, lastObservedAt: iso(4 * HOUR) }], { now: NOW }).usedMs, HOUR);
});

test('phases are compared with the usual time only when there is enough history', () => {
  const phases = (tls) => ({ dnsLookupMs: 10, tcpConnectMs: 20, tlsHandshakeMs: tls, ttfbMs: 100 + tls });
  const runs = [upRun(1, 4 * HOUR, phases(40)), upRun(2, 3 * HOUR, phases(40)), upRun(3, 2 * HOUR, phases(40)), upRun(4, HOUR, phases(240))];
  const { finding, rows } = comparePhases(runs);
  assert.equal(finding.key, 'tls');
  assert.match(finding.text, /200 ms longer than usual/);
  assert.equal(rows.find((r) => r.key === 'server').valueMs, 70);
  assert.ok(comparePhases(runs.slice(2)).rows.every((r) => r.usualMs == null));
});

test('a weak hour is named only when it stands out', () => {
  const base = new Date(NOW); base.setHours(3, 10, 0, 0);
  const at = (day, hour) => new Date(base.getTime() - day * DAY + (hour - 3) * HOUR).toISOString();
  const runs = [1, 2, 3, 4].flatMap((d) => [{ ...downRun(d, 0), completedAt: at(d, 3) }, { ...upRun(d + 10, 0), completedAt: at(d, 9) }]);
  assert.equal(reliabilityByHour(runs).worst.hour, 3);
  assert.equal(reliabilityByHour(runs.slice(0, 2)).worst, null);
  assert.equal(recoveryStats([]).averageMs, null);
});

/* ── Content change ── */

const edit = (sequence, ago, extra = {}) => ({
  sequence, status: 'changed', completedAt: iso(ago), changeImportance: 'high', headline: 'Pro price raised',
  diffHunks: [{ section: 'Plans', before: 'Pro $24 per month', after: 'Pro $29 per month' }], matchedKeywords: ['Pro'], ...extra,
});
const PAGE_RUNS = [
  { sequence: 1, status: 'first_observation', completedAt: iso(4 * DAY), responseSizeBytes: 1000 },
  edit(2, 3 * DAY), { sequence: 3, status: 'failed', completedAt: iso(2.5 * DAY) }, edit(4, DAY), { sequence: 5, status: 'no_change', completedAt: iso(HOUR), responseSizeBytes: 1200 },
];

test('content numbers count real checks and leave failed ones out', () => {
  const stats = changeStats(PAGE_RUNS, NOW);
  assert.deepEqual([stats.checks, stats.changes, stats.quietChecks, stats.sizeDelta], [4, 2, 1, 200]);
  assert.equal(stats.averageGapMs, 2 * DAY);
  assert.deepEqual(buildTremors(PAGE_RUNS).map((t) => t.kind), ['first', 'changed', 'failed', 'changed', 'quiet']);
  assert.equal(changeRhythm(PAGE_RUNS).peak, null);
  assert.deepEqual(keywordHits(['pro', 'sale'], PAGE_RUNS).map((w) => w.hits), [2, 0]);
});

test('the redline marks only the words that changed and can rebuild both versions', () => {
  const parts = redline('Pro $24 per month', 'Pro $29 per month');
  assert.deepEqual(parts.filter((p) => p.type !== 'same').map((p) => [p.type, p.text]), [['removed', '$24'], ['added', '$29']]);
  assert.equal(parts.filter((p) => p.type !== 'added').map((p) => p.text).join(''), 'Pro $24 per month');
  assert.deepEqual(redline('', 'New line'), [{ type: 'added', text: 'New line' }]);
});

/* ── E-commerce ── */

const seen = (sequence, ago, priceMinorUnits, stockAvailable = true) => ({ sequence, status: 'observed', completedAt: iso(ago), priceMinorUnits, stockAvailable });
const HISTORY = [
  { monitorId: 'a', seller: 'Audio Hub', observations: [seen(1, 3 * DAY, 1800), seen(2, 2 * DAY, 2000), { sequence: 3, status: 'failed', completedAt: iso(HOUR) }] },
  { monitorId: 'b', seller: 'Gadget Lane', observations: [seen(1, 3 * DAY, 1900), seen(2, DAY / 2, 1700)] },
];
const listing = (monitorId, seller, listedPriceMinorUnits, extra = {}) => ({ monitorId, seller, listedPriceMinorUnits, stockAvailable: true, lastObservedAt: iso(HOUR), ...extra });
const LISTINGS = [listing('a', 'Audio Hub', 2000), listing('b', 'Gadget Lane', 1700)];

test('the seller board ranks who can sell now and the next move follows from it', () => {
  const tracks = buildSellerTracks(HISTORY, 'a');
  const board = (listings) => buildSellerBoard(listings, tracks, 'a', NOW);
  const rows = board(LISTINGS);
  assert.deepEqual(rows.map((r) => [r.id, r.place, r.isBest]), [['b', 1, true], ['a', 2, false]]);
  assert.equal(rows[0].move24h, -200);
  assert.deepEqual([priceMove(rows).kind, priceMove(rows).amount, priceMove(rows).percent], ['above', 300, 15]);
  const rivalSoldOut = board([LISTINGS[0], { ...LISTINGS[1], stockAvailable: false }]);
  assert.deepEqual(rivalSoldOut.map((r) => r.place), [1, null]);
  assert.equal(priceMove(rivalSoldOut).kind, 'no_rival_in_stock');
  assert.equal(priceMove(board([{ ...LISTINGS[0], stockAvailable: false }, LISTINGS[1]])).kind, 'own_out_of_stock');
  assert.equal(priceMove(board([{ ...LISTINGS[0], listedPriceMinorUnits: 1500 }, LISTINGS[1]])).kind, 'room');
  assert.equal(priceMove(board([LISTINGS[0]])).kind, 'alone');
  assert.equal(priceMove(board([{ ...LISTINGS[0], isStale: true }, LISTINGS[1]])).kind, 'stale');
  assert.equal(priceMove(board([{ ...LISTINGS[0], listedPriceMinorUnits: null }])), null);
  // Delivered totals are used only when every seller states one.
  assert.equal(board([{ ...LISTINGS[0], deliveredPriceMinorUnits: 2100 }, LISTINGS[1]]).find((r) => r.id === 'a').price, 2000);
});

test('a failed check never ends or changes a price line, a sold-out check ends it', () => {
  const point = (at, price, ok = true) => ({ at, price, ok });
  assert.deepEqual(stepSegments([point(10, 5), point(20, null, false), point(30, 7)], { start: 0, end: 40 }), [[{ at: 10, price: 5 }, { at: 30, price: 7 }]]);
  assert.equal(stepSegments([point(10, 5), point(20, null), point(30, 7)], { start: 0, end: 40 }).length, 2);
  assert.deepEqual(stepSegments([point(10, 5), point(20, null, false), point(30, 7)], { start: 25, end: 40 }), [[{ at: 25, price: 5 }, { at: 30, price: 7 }]]);
});

test('price range and check health keep the last good price apart from failures', () => {
  const own = buildSellerTracks(HISTORY, 'a')[0];
  const range = priceRange(own.points, { now: NOW });
  assert.deepEqual([range.low, range.high, range.current, range.positionPercent], [1800, 2000, 2000, 100]);
  assert.equal(priceRange([], { now: NOW }), null);
  const health = checkHealth(HISTORY[0].observations, NOW);
  assert.deepEqual([health.failedInRow, health.good, health.total, health.lastGoodAgoMs], [1, 2, 3, 2 * DAY]);
});

/* ── Pages ── */

const uptime = (props) => render(pages.UptimeDashboard.default, { monitor: { _id: 'u1' }, summary: { incidents: [] }, runs: [], status: { label: 'Waiting', tone: 'neutral' }, live: LIVE, ...props });
const content = (props) => render(pages.ContentDashboard.default, { monitor: { watchKeywords: [] }, runs: [], live: LIVE, ...props });
const price = (props) => render(pages.PriceDashboard.default, {
  monitor: { _id: 'a', seller: 'Audio Hub', currency: 'USD', currencyFractionDigits: 2, currentPriceMinorUnits: 2000, stockAvailable: true },
  listings: LISTINGS, sellerHistory: HISTORY, observations: HISTORY[0].observations, changes: [], image: null, live: LIVE, addSellerTo: '/x', ...props,
});

test('new monitors explain what will appear and show no invented numbers', () => {
  const pagesWithoutData = [
    uptime(), content(),
    price({ monitor: { _id: 'a', currency: 'USD', currencyFractionDigits: 2 }, listings: [], sellerHistory: [], observations: [] }),
  ];
  for (const html of pagesWithoutData) {
    assert.ok(html.includes('—'));
    assert.doesNotMatch(html, /NaN|undefined|Infinity|Invalid Date/);
  }
  assert.ok(pagesWithoutData[0].includes('No outage') === false || pagesWithoutData[0].includes('Outages are listed here'));
  assert.ok(pagesWithoutData[2].includes('No price yet'));
});

test('pages with data name failures in words', () => {
  const runs = [upRun(1, 3 * HOUR), downRun(2, 2 * HOUR), upRun(3, HOUR)];
  const html = uptime({ runs, summary: { incidents: [{ startSequence: 2, startedAt: iso(2 * HOUR), resolvedAt: iso(HOUR), durationMs: HOUR, lastHttpStatus: 503, checkCount: 1 }] } });
  for (const part of ['1 failed', 'Down 1 h', 'HTTP 503', 'Downtime allowance']) assert.ok(html.includes(part), part);
  assert.ok(html.includes('/client/uptime-monitors/u1/incidents/2'), 'an outage opens its own page');

  const edited = content({ runs: PAGE_RUNS, monitor: { watchKeywords: ['Pro'] } });
  for (const part of ['Quiet for 1 check', '<del>$24</del>', '<ins>$29</ins>', '2 times']) assert.ok(edited.includes(part), part);

  const priced = price();
  for (const part of ['The last check failed.', '$3.00 above the cheapest', 'Cheapest', 'This listing']) assert.ok(priced.includes(part), part);
  for (const text of [html, edited, priced]) assert.doesNotMatch(text, /NaN|undefined|Infinity|Invalid Date/);
});

test('a stopped monitor says so and offers to start again', () => {
  const live = { ...describeLiveState({ monitor: { status: 'budget_exhausted' }, now: NOW }), now: NOW, connected: true };
  const bar = render(pages.LiveParts.LiveBar, { live, lastCheckedAt: iso(10 * DAY), restartTo: '/client/uptime-monitors/new?x=1' });
  for (const part of ['Stopped', 'The credit budget is used up', '10 days ago', 'Watch it again']) assert.ok(bar.includes(part), part);
  assert.ok(!bar.includes('>Live<'));
});

test('a shop that was never read gets help and a check list instead of empty charts', () => {
  const failed = [1, 2].map((sequence) => ({ sequence, status: 'failed', httpStatus: 404, completedAt: iso(sequence * MIN), failure: { message: 'The page was not found (HTTP 404).', suggestedAction: '' } }));
  const html = price({
    monitor: { _id: 'a', currency: 'USD', currencyFractionDigits: 2, websiteDomain: 'shop.example', productUrl: 'https://shop.example/x' },
    listings: [listing('a', 'shop.example', null, { stockAvailable: null, lastObservedAt: null, isStale: true })],
    sellerHistory: [{ monitorId: 'a', seller: 'shop.example', observations: failed }], observations: failed,
  });
  for (const part of ['can&#x27;t be read yet', 'Latest checks', 'HTTP 404', 'href="https://shop.example/x"']) assert.ok(html.includes(part) || html.includes(part.replace('&#x27;', "'")), part);
  for (const part of ['old price', 'Price line', 'Sellers right now']) assert.ok(!html.includes(part), part);
});

test('the ticket explains a board price that includes delivery', () => {
  const html = price({ listings: [{ ...LISTINGS[0], deliveredPriceMinorUnits: 2150 }], sellerHistory: [HISTORY[0]] });
  assert.ok(html.includes('$21.50 with delivery') && html.includes('price with delivery'));
});

test('a check that only moved dates or counters is explained, not counted as a change', () => {
  const html = content({ runs: [PAGE_RUNS[0], { sequence: 2, status: 'no_change', visualOrNoiseOnly: true, headline: 'Only dates, counters or the order of lines changed', completedAt: iso(MIN) }] });
  for (const part of ['In 1 check only dates', 'Only dates, counters or the order of lines changed', 'Latest checks']) assert.ok(html.includes(part), part);
});
