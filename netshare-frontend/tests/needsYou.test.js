import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter } from 'react-router-dom';
import { coverageRow, describeItem, doneNote, hostReport, laterOptions, money, nameOf, outageHelp, restartPath, visitSteps } from '../src/pages/client/needsYou/decisionView.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const MIN = 60_000;
const iso = (ago) => new Date(NOW - ago).toISOString();

let server;
let DecisionEvidence;
before(async () => {
  server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  ({ default: DecisionEvidence } = await server.ssrLoadModule('/src/pages/client/needsYou/DecisionEvidence.jsx'));
});
after(async () => { await server?.close(); });
const render = (item) => renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(DecisionEvidence, { item, now: NOW })));

const outage = (facts = {}, extra = {}) => ({
  id: 'uptime:1:down', kind: 'uptime_down', monitorKind: 'uptime', monitorId: '1', name: 'Checkout', url: 'https://shop.example/checkout', since: iso(42 * MIN), at: iso(2 * MIN), ...extra,
  facts: { step: 'answer', httpStatus: 503, expectedStatusCode: 200, checksInRow: 8, stepTimes: { address: 12, connect: 31, secure: 48, answer: null }, places: [{ label: 'Cloud', state: 'down' }], recent: [{ at: iso(7 * MIN), state: 'up' }, { at: iso(2 * MIN), state: 'down' }], ...facts },
});
const price = (facts = {}, extra = {}) => ({
  id: 'ecommerce:2:move', kind: 'price_move', monitorKind: 'ecommerce', monitorId: '2', name: 'Life Q30', seller: 'Audio Hub', url: 'https://hub.example/q30', at: iso(MIN), ...extra,
  facts: { move: 'price_down', currency: 'PKR', fractionDigits: 2, before: 1850000, after: 1750000, now: 1750000, target: null, delivered: false,
    shops: [{ monitorId: '2', seller: 'Audio Hub', price: 1750000, stock: true, isThis: true }, { monitorId: '3', seller: 'Gadget Lane', price: 1790000, stock: true, isThis: false }], ...facts },
});

test('an outage says how long, what fails and what to do', () => {
  const words = describeItem(outage(), NOW);
  assert.equal(words.title, 'Checkout has been down for 42 min');
  assert.match(words.lead, /server is reachable.*error 503/i);
  assert.ok(words.steps.length >= 2);
  assert.equal(words.primary, "I've fixed it");
});

test('one failed check asks for a second check, not for a repair', () => {
  const words = describeItem(outage({ checksInRow: 1 }), NOW);
  assert.equal(words.label, 'Failed once');
  assert.equal(words.steps, null);
  assert.equal(words.primary, 'Check again now');
  assert.ok(!words.canReport);
});

test('places are compared only when there is more than one', () => {
  assert.doesNotMatch(describeItem(outage(), NOW).lead, /fails from/);
  assert.match(describeItem(outage({ places: [{ label: 'Cloud', state: 'down' }, { label: 'Pakistan', state: 'up' }] }), NOW).lead, /fails from Cloud but works from Pakistan/);
});

test('every failed step and status has its own help', () => {
  const causes = [...['address', 'connect', 'secure', 'answer', 'content'].map((step) => outageHelp({ step, httpStatus: null }).cause), ...[403, 404, 429, 500, 302].map((httpStatus) => outageHelp({ step: 'answer', httpStatus, expectedStatusCode: 200 }).cause)];
  assert.equal(new Set(causes).size, causes.length);
});

test('the visit stops at the failed step and shows a secure step only for https', () => {
  assert.deepEqual(visitSteps(outage()).map((step) => step.state), ['done', 'done', 'done', 'failed', 'not_reached']);
  assert.equal(visitSteps(outage({}, { url: 'http://shop.example' })).length, 4);
  const html = render(outage({ stepTimes: { address: null, connect: 31, secure: 48 } }));
  assert.match(html, /Fails here/);
  assert.match(html, /<b>Find the address<\/b><span>OK<\/span>/, 'a time that was not measured is not invented');
  assert.match(html, /Last 2 checks, 1 failed/);
});

test('the message for the host holds measured facts only', () => {
  const text = hostReport(outage(), NOW);
  assert.match(text, /HTTP 503 instead of 200/);
  assert.match(text, /DNS 12 ms, connect 31 ms, TLS 48 ms/);
  const quiet = hostReport(outage({ httpStatus: null, step: 'connect', stepTimes: {} }), NOW);
  assert.doesNotMatch(quiet, /Measured times|HTTP|null|undefined|NaN/);
  assert.doesNotMatch(hostReport(outage({ stepTimes: { address: 1, connect: 2, secure: 0 } }, { url: 'http://shop.example' }), NOW), /TLS/);
});

test('a repair that did not work says so, and a confirmed one drops the old evidence', () => {
  assert.match(describeItem(outage({}, { failedAgainAt: iso(MIN) }), NOW).notice, /still failed/);
  const proven = outage({}, { provenAt: iso(MIN), needsProof: true });
  assert.equal(describeItem(proven, NOW).title, 'Checkout works again');
  assert.equal(render(proven), '');
  assert.match(doneNote(proven, NOW), /Confirmed by a check 1 min ago/);
  assert.match(doneNote({ needsProof: true }, NOW), /No check has finished/);
});

test('a price move compares the shops that were read', () => {
  const words = describeItem(price(), NOW);
  assert.equal(words.title, 'Audio Hub dropped its price to Rs17,500');
  assert.match(words.lead, /was Rs18,500 before.*cheapest of 2 shops/);
  assert.equal(words.context, 'Life Q30');
  const html = render(price());
  assert.match(html, /Down 5\.4%/);
  assert.match(html, /\+Rs400/);
  assert.match(render(price({ shops: price().facts.shops.map((shop) => ({ ...shop, isThis: false })) })), /has no recent price from it/);
  assert.match(describeItem(price({ now: 1700000 }), NOW).lead, /The price is Rs17,000 now/);
});

test('a target price names the target', () => {
  const words = describeItem(price({ move: 'target', target: 1800000 }, { kind: 'price_target' }), NOW);
  assert.equal(words.title, 'Life Q30 reached your target price');
  assert.match(words.lead, /asked for Rs18,000 or less/);
});

test('a page change shows the edit and counts the changes that also wait', () => {
  const item = { kind: 'content_change', monitorKind: 'content_change', monitorId: '4', name: 'Rival pricing', url: 'https://rival.example/pricing', at: iso(MIN),
    facts: { headline: 'Pro price lowered', importance: 'critical', keywords: ['Pro'], suggestion: 'Compare the price.', olderChanges: 2, moreEdits: 1, edits: [{ section: 'Plans', before: 'Pro $35 per month', after: 'Pro $29 per month' }] } };
  const words = describeItem(item, NOW);
  assert.equal(words.label, 'Important');
  assert.match(words.lead, /Found on Rival pricing\. It mentions Pro.*2 earlier changes on this page are also waiting/);
  assert.match(render(item), /<del>.*\$35.*<\/del>.*<ins>.*\$29.*<\/ins>/);
});

test('monitors that stop can be started again with the same settings', () => {
  const row = { kind: 'content_change', monitorId: '5', name: 'News', url: 'https://news.example/a?b=1', state: 'ended', at: iso(60 * MIN), reason: 'checks', restart: { targetRegion: 'Cloud', intervalMinutes: 30, objectiveCategory: 'general_content' } };
  const link = new URL(restartPath(row), 'https://x.example');
  assert.equal(link.pathname, '/client/content-monitors/new');
  assert.deepEqual(Object.fromEntries(link.searchParams), { targetUrl: row.url, targetRegion: 'Cloud', intervalMinutes: '30', objectiveCategory: 'general_content', name: 'News' });
  assert.equal(coverageRow(row, NOW).action, 'Watch again');
  const soon = { ...row, state: 'ending', checksLeft: 3, at: new Date(NOW + 90 * MIN).toISOString() };
  assert.match(coverageRow(soon, NOW).note, /3 checks left/);
  assert.equal(describeItem({ kind: 'coverage', facts: { monitors: [soon] } }, NOW).label, 'Ending soon');
  assert.equal(describeItem({ kind: 'coverage', facts: { monitors: [row, soon] } }, NOW).title, '2 monitors stopped or about to stop');
});

test('names, prices and reminder times are readable', () => {
  assert.equal(nameOf({ name: 'https://www.shop.example/a/', url: 'https://www.shop.example/a/' }), 'shop.example/a');
  assert.equal(money(null, { currency: 'PKR', fractionDigits: 2 }), null);
  assert.deepEqual(laterOptions(NOW).map((option) => option.until > new Date(NOW)), [true, true, true]);
});
