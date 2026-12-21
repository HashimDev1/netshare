import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter } from 'react-router-dom';
import { asItem, describeIncident, durationMs, eventWords, failureText, incidentFacts, missedSales, otherOutage, placeRows, placesNote } from '../src/pages/client/incident/incidentView.js';
import { hostReport } from '../src/pages/client/needsYou/decisionView.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const MIN = 60_000;
const iso = (ago) => new Date(NOW - ago * MIN).toISOString();

let server;
let evidence;
before(async () => {
  server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  evidence = await server.ssrLoadModule('/src/pages/client/needsYou/DecisionEvidence.jsx');
});
after(async () => { await server?.close(); });
const render = (component, props) => renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(component, props)));

const data = ({ incident = {}, facts = {}, monitor = {}, decision = null } = {}) => ({
  monitor: { id: 'm1', name: 'Checkout', url: 'https://shop.example/checkout', status: 'active', intervalMinutes: 5, nextRunAt: iso(-3), checking: false, ...monitor },
  incident: {
    sequence: 12, itemId: 'uptime:m1:down', ongoing: true, startedAt: iso(32), lastGoodAt: iso(37), lastFailedAt: iso(2), endedAt: null, events: [], ...incident,
    facts: { checksInRow: 7, step: 'answer', httpStatus: 503, expectedStatusCode: 200, stepTimes: { address: 24, connect: 61, secure: 88 }, places: [{ label: 'Cloud', state: 'down', httpStatus: 503, at: iso(2) }], recent: [{ at: iso(37), state: 'up' }, { at: iso(32), state: 'down' }], skipped: 0, ...facts },
  },
  decision, others: { count: 0, outages: [] },
});
const over = (extra = {}) => data({ incident: { ongoing: false, endedAt: iso(0), ...extra.incident }, facts: extra.facts });

test('an open outage says how long, and what to do', () => {
  const words = describeIncident(data(), NOW);
  assert.equal(words.phase, 'open');
  assert.equal(words.title, 'Checkout has been down for 32 min');
  assert.ok(words.steps.length);
});

test('a claimed repair waits for proof and comes back when the next check fails', () => {
  assert.equal(describeIncident(data({ decision: { state: 'done', decidedAt: iso(1), failedAgainAt: null } }), NOW).phase, 'proving');
  const again = describeIncident(data({ decision: { state: 'done', decidedAt: iso(5), failedAgainAt: iso(2) } }), NOW);
  assert.equal(again.phase, 'open');
  assert.match(again.notice, /still failed/);
  assert.equal(describeIncident(data({ decision: { state: 'later', decidedAt: iso(1), until: iso(-60) } }), NOW).phase, 'open');
});

test('a closed outage is told in the past tense and asks for nothing', () => {
  const words = describeIncident(over(), NOW);
  assert.equal(words.title, 'Checkout was down for 32 min');
  assert.match(words.lead, /^The server answered with error 503 at the last failed check\. A check on .* found the page working again\.$/);
  assert.equal(words.primary, null);
  assert.equal(words.steps, null);
  assert.equal(describeIncident(over({ facts: { checksInRow: 1 } }), NOW).title, 'Checkout failed one check');
  assert.match(render(evidence.Visit, { item: asItem(over()) }), /Failed here/);
});

test('a monitor that stopped does not keep counting and does not claim a state', () => {
  const stopped = data({ monitor: { status: 'completed', nextRunAt: null } });
  const words = describeIncident(stopped, NOW);
  assert.equal(words.phase, 'unwatched');
  assert.match(words.lead, /can't tell whether it works now/);
  assert.equal(durationMs(stopped, NOW), 30 * MIN);
});

test('the start and the end are the time between two checks', () => {
  const [broke, back, checks] = incidentFacts(over());
  assert.equal(broke.label, 'It broke');
  assert.match(broke.value, / to /);
  assert.equal(back.label, 'It came back');
  assert.equal(checks.value, '7 failed');
  assert.doesNotMatch(incidentFacts(over({ incident: { lastFailedAt: iso(0), endedAt: iso(0) } }))[1].value, / to /);
  const first = incidentFacts(data({ incident: { lastGoodAt: null } }));
  assert.match(first[0].value, /^Before /);
  assert.equal(first.length, 2);
});

test('every kind of failure and event has its own words', () => {
  const failures = [['address'], ['connect'], ['secure'], ['answer'], ['content', 200], ['answer', 503], ['answer', 301]].map(([step, httpStatus = null]) => failureText({ step, httpStatus }));
  assert.equal(new Set(failures).size, failures.length);
  const events = ['last_good', 'first_failed', 'failed_again', 'error_changed', 'other_place', 'told', 'marked_fixed', 'reminder', 'still_failing', 'latest_failed', 'back']
    .map((kind) => eventWords({ kind, at: iso(1), place: 'Cloud', step: 'answer', httpStatus: 503, state: 'down', checks: 4, until: iso(-60), latencyMs: 210 }));
  assert.equal(new Set(events.map((event) => event.title)).size, events.length);
  for (const event of events) assert.doesNotMatch(`${event.title} ${event.text}`, /undefined|null|NaN/);
  assert.doesNotMatch(eventWords({ kind: 'back', at: iso(1), place: null, latencyMs: null }).text, /null|from/);
  assert.equal(eventWords({ kind: 'told', at: iso(1), email: false }).text, 'In the app.');
});

test('places are listed with what they saw, and one place alone is called out', () => {
  assert.match(placesNote(data()), /Only one place/);
  const two = data({ facts: { places: [{ label: 'Cloud', state: 'down', httpStatus: null, step: 'connect', at: iso(2) }, { label: 'Pakistan', state: 'up', at: iso(4) }] } });
  assert.deepEqual(placeRows(two).map((place) => [place.label, place.state]), [['Cloud', 'Fails'], ['Pakistan', 'Works']]);
  assert.equal(placeRows(two)[0].detail, "The server didn't accept a connection");
  assert.equal(placesNote(two), null);
});

test('missed sales come only from the number of the client', () => {
  assert.equal(missedSales('12,000', 30 * MIN), 6000);
  for (const nothing of ['', null, 'abc', '0', '-5']) assert.equal(missedSales(nothing, 30 * MIN), null);
});

test('the message for the host changes when the outage is over', () => {
  assert.match(hostReport(asItem(data()), NOW), /has a problem[\s\S]*Please check the server/);
  const text = hostReport(asItem(over()), NOW);
  assert.match(text, /had a problem[\s\S]*Working again: .*\(after 32 min\)[\s\S]*what caused this/);
});

test('other outages are named by their length', () => {
  assert.equal(otherOutage({ startedAt: iso(100), endedAt: iso(80), checks: 3, step: 'answer', httpStatus: 503 }).title, 'Down for 20 min');
  assert.equal(otherOutage({ startedAt: iso(100), endedAt: iso(80), checks: 1, step: 'answer', httpStatus: 503 }).title, 'One failed check');
  assert.equal(otherOutage({ startedAt: iso(100), endedAt: null, checks: 1, step: 'answer', httpStatus: 503 }).title, 'Still down');
});
