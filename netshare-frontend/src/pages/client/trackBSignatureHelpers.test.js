import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUptime90DayStrip,
  buildUptimeStatusHeadline,
  computeUptime30dStats,
  buildUptimeIncidentPills,
  buildContentBeforeAfter,
  countChangesThisMonth,
  computeUnchangedDays,
  buildEcommerceLadderData,
  extractRealProductImage,
  buildEcommerceTodayMovePill,
  buildSslSignatureStamps,
  buildSslRenewSentence,
  computeSslSealGrade,
} from './trackBSignatureHelpers.js';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

test('Uptime 90-day strip marks empty days and check errors grey (never green)', () => {
  const runs = [
    { sequence: 1, status: 'completed', availabilitySuccess: true, outcomeCategory: 'available', completedAt: new Date(NOW - 2 * DAY).toISOString() },
    { sequence: 2, status: 'failed', outcomeCategory: 'measurement_failed', completedAt: new Date(NOW - 1 * DAY).toISOString() },
    { sequence: 3, status: 'failed', availabilitySuccess: false, outcomeCategory: 'http_error', completedAt: new Date(NOW).toISOString() },
  ];
  const strip = buildUptime90DayStrip(runs, NOW);
  assert.equal(strip.length, 90);
  assert.equal(strip[0].status, 'unknown');
  assert.equal(strip[87].status, 'pass');
  assert.equal(strip[88].status, 'check_error');
  assert.match(strip[88].label, /could not run/i);
  assert.equal(strip[89].status, 'fail');
});

test('Uptime headline and 30d stats exclude check errors honestly', () => {
  const monitor = { status: 'active' };
  const runs = [
    { sequence: 1, status: 'completed', availabilitySuccess: true, responseLatencyMs: 250, httpStatus: 200, completedAt: new Date(NOW - 3600_000).toISOString() },
    { sequence: 2, status: 'failed', outcomeCategory: 'measurement_failed', errorReason: 'Cloud disabled', completedAt: new Date(NOW).toISOString() },
  ];
  const headline = buildUptimeStatusHeadline({ monitor, runs });
  assert.equal(headline.tone, 'neutral');
  assert.match(headline.label, /^Checks failing: /);
  assert.ok(!/Cloud disabled/.test(headline.label + headline.sub), 'a raw reason is never shown');

  const stats = computeUptime30dStats(runs, NOW);
  assert.equal(stats.percent, 100);
  assert.equal(stats.checkErrors, 1);
  assert.equal(stats.avgMs, 250);
  assert.match(stats.note, /1 check error left out/i);

  const pills = buildUptimeIncidentPills([], runs);
  assert.equal(pills.length, 1);
  assert.equal(pills[0].drawerSection, 'checks');
});

// One run per state, as GET /uptime-monitors/:id returns them.
const run = (sequence, daysAgo, extra) => ({ sequence, status: 'completed', completedAt: new Date(NOW - daysAgo * DAY).toISOString(), ...extra });
const UP = { availabilitySuccess: true, outcomeCategory: 'available', httpStatus: 200, responseLatencyMs: 100 };
const DOWN = { availabilitySuccess: false, outcomeCategory: 'target_unavailable', httpStatus: 503, responseLatencyMs: 90, errorReason: 'Expected HTTP 200; received HTTP 503' };
const SLOW = { availabilitySuccess: true, outcomeCategory: 'degraded_performance', httpStatus: 200, responseLatencyMs: 3312 };
const CHECK_ERROR = { status: 'failed', availabilitySuccess: null, outcomeCategory: 'check_error', httpStatus: null, responseLatencyMs: null, errorReason: "NetShare couldn't run this check: no device was available in this region before the deadline." };
const MONITOR = { status: 'active', latencyThresholdMs: 2000 };
const headlineOf = (...runs) => buildUptimeStatusHeadline({ monitor: MONITOR, runs });

test('uptime state "up": green Operational', () => {
  const runs = [run(1, 0, UP)];
  assert.deepEqual([headlineOf(...runs).label, headlineOf(...runs).tone], ['Operational', 'good']);
  assert.equal(buildUptime90DayStrip(runs, NOW)[89].status, 'pass');
  assert.equal(computeUptime30dStats(runs, NOW).percent, 100);
});

test('uptime state "down": red, counts in the percentage, and "since" is the start of the open outage', () => {
  const runs = [run(1, 1, UP), run(2, 0, DOWN)];
  const start = new Date(NOW - 3 * DAY).toISOString();
  const incidents = [{ startedAt: new Date(NOW - 9 * DAY).toISOString(), resolvedAt: new Date(NOW - 8 * DAY).toISOString(), ongoing: false }, { startedAt: start, resolvedAt: null, ongoing: true }];
  const headline = buildUptimeStatusHeadline({ monitor: MONITOR, runs, incidents });
  assert.equal(headline.tone, 'bad');
  assert.match(headline.label, /^Down since Dec 18, /, 'not the start of the resolved outage of Dec 12');
  assert.match(headlineOf(...runs).label, /^Down since \d/, 'an outage of today shows the time only');
  assert.equal(buildUptime90DayStrip(runs, NOW)[89].status, 'fail');
  assert.equal(computeUptime30dStats(runs, NOW).percent, 50);
});

test('uptime state "degraded_performance": amber Slow, still counted as up', () => {
  const runs = [run(1, 0, SLOW)];
  const headline = headlineOf(...runs);
  assert.deepEqual([headline.label, headline.tone], ['Slow', 'warn']);
  assert.match(headline.sub, /3312 ms · slower than your limit of 2000 ms/);
  assert.equal(buildUptime90DayStrip(runs, NOW)[89].status, 'warn');
  assert.equal(computeUptime30dStats(runs, NOW).percent, 100);
  assert.equal(buildUptime90DayStrip([...runs, run(2, 0, DOWN)], NOW)[89].status, 'fail', 'down wins over slow');
});

test('uptime state "check_error": grey with a plain reason, never down, never an incident, not in the percentage', () => {
  const runs = [run(1, 1, UP), run(2, 0, CHECK_ERROR)];
  const headline = headlineOf(...runs);
  assert.equal(headline.label, 'Checks failing: no device was available in this region before the deadline');
  assert.equal(headline.tone, 'neutral');
  assert.match(headline.sub, /does not count as downtime.*last completed check, .*, was up\./);
  assert.ok(!/down since/i.test(headline.label));
  const strip = buildUptime90DayStrip(runs, NOW);
  assert.equal(strip[89].status, 'check_error');
  const stats = computeUptime30dStats(runs, NOW);
  assert.deepEqual([stats.percent, stats.measuredCount, stats.note], [100, 1, 'Uptime, 30 days · 1 check error left out']);
  const [pill, ...rest] = buildUptimeIncidentPills([], runs);
  assert.deepEqual([rest.length, pill.tone, pill.drawerSection], [0, 'neutral', 'checks']);
  // Stored before check_error existed.
  for (const outcomeCategory of ['node_unavailable', 'measurement_failed']) {
    assert.equal(headlineOf(run(1, 0, { ...CHECK_ERROR, outcomeCategory, availabilitySuccess: false })).tone, 'neutral', outcomeCategory);
  }
  // Only check errors: no percentage at all.
  const none = computeUptime30dStats([run(1, 0, CHECK_ERROR)], NOW);
  assert.deepEqual([none.percent, none.display, none.note], [null, '—', 'No completed checks in 30 days · 1 check error left out']);
  // A day with a real result keeps it.
  assert.equal(buildUptime90DayStrip([run(1, 0, UP), run(2, 0, CHECK_ERROR)], NOW)[89].status, 'pass');
});

test('uptime state "no data": grey, no percentage, no claim about the website', () => {
  assert.deepEqual([headlineOf().label, headlineOf().tone], ['Waiting for first check', 'neutral']);
  assert.ok(buildUptime90DayStrip([], NOW).every((day) => day.status === 'unknown'));
  const stats = computeUptime30dStats([], NOW);
  assert.deepEqual([stats.percent, stats.avgMs, stats.note], [null, null, 'No completed checks in 30 days']);
  assert.equal(headlineOf(run(1, 0, { status: 'running' })).tone, 'neutral');
  assert.equal(buildUptimeIncidentPills([], [])[0].tone, 'neutral');
  assert.equal(buildUptimeIncidentPills([], [run(1, 0, UP)])[0].tone, 'good');
});

test('incident pills: a finished outage is not "ongoing" and names its reason', () => {
  const startedAt = new Date(NOW - DAY).toISOString();
  const [done, open] = buildUptimeIncidentPills([
    { startedAt, resolvedAt: new Date(NOW).toISOString(), ongoing: false, durationMs: 600_000, lastErrorReason: 'HTTP 503' },
    { startedAt, resolvedAt: null, ongoing: true, durationMs: null, lastHttpStatus: 500 },
  ]);
  assert.match(done.label, /down 10 min · HTTP 503/);
  assert.match(open.label, /ongoing · HTTP 500/);
});

test('Content change returns single-snapshot message when only 1 snapshot exists and diff lines for 2+', () => {
  const single = buildContentBeforeAfter([
    { sequence: 1, contentPreview: 'Hello world', completedAt: '2026-12-20T10:00:00.000Z' },
  ]);
  assert.equal(single.mode, 'single');
  assert.match(single.message, /First snapshot saved/);

  const compare = buildContentBeforeAfter([
    { sequence: 1, contentHash: 'a', contentPreview: 'Plan Pro $29\nSupport email', completedAt: '2026-12-13T10:00:00.000Z' },
    { sequence: 2, contentHash: 'b', contentPreview: 'Plan Pro $35\nSupport email', completedAt: '2026-12-20T10:00:00.000Z' },
  ]);
  assert.equal(compare.mode, 'compare');
  assert.ok(compare.beforeLines.some((l) => l.type === 'removed'));
  assert.ok(compare.afterLines.some((l) => l.type === 'added'));
  assert.equal(countChangesThisMonth([{ status: 'changed', completedAt: new Date(NOW - 2 * DAY).toISOString() }], NOW), 1);
});

test('E-commerce ladder uses real currency, marks You/cheapest/out-of-stock, and never invents images', () => {
  assert.equal(extractRealProductImage({ productName: 'Book' }, []), null);
  assert.equal(extractRealProductImage({ imageUrl: 'https://books.toscrape.com/a.jpg' }, []), 'https://books.toscrape.com/a.jpg');
  assert.equal(extractRealProductImage({ imageUrl: 'javascript:alert(1)' }, []), null);

  const ladder = buildEcommerceLadderData({
    currentMonitorId: 'm1',
    group: {
      currency: 'GBP',
      currencyFractionDigits: 2,
      listings: [
        { monitorId: 'm1', seller: 'YouShop', currency: 'GBP', deliveredPriceMinorUnits: 5177, stockAvailable: true, matchStatus: 'verified' },
        { monitorId: 'm2', seller: 'CheaperBooks', currency: 'GBP', deliveredPriceMinorUnits: 4500, stockAvailable: true, matchStatus: 'verified' },
        { monitorId: 'm3', seller: 'EmptyStore', currency: 'GBP', deliveredPriceMinorUnits: 3000, stockAvailable: false, matchStatus: 'verified' },
      ],
    },
  });
  assert.equal(ladder.currency, 'GBP');
  assert.match(ladder.verdictLead, /2nd of 2/);
  assert.match(ladder.verdictLead, /6\.77/);
  assert.equal(ladder.items.find((i) => i.id === 'm2').isCheapest, true);
  assert.equal(ladder.items.find((i) => i.id === 'm3').isCheapest, false);
  assert.equal(ladder.items.find((i) => i.id === 'm3').note, 'Out of stock');

  assert.equal(computeUnchangedDays([{ status: 'observed', direction: 'initial', completedAt: new Date(NOW - 5 * DAY).toISOString() }], NOW), 5);
  const move = buildEcommerceTodayMovePill([{ seller: 'TechHub', observations: [{ status: 'observed', direction: 'decrease', priceChangePercent: -9.9, observedPriceMinorUnits: 769900, completedAt: new Date(NOW - 1000).toISOString() }] }], 'PKR', 2, NOW);
  assert.ok(move && /9\.9%/.test(move.label));
});

test('SSL stamps, renew sentence, and seal only emit when real checks exist', () => {
  assert.equal(computeSslSealGrade(null), null);
  assert.equal(computeSslSealGrade({ trusted: true, hostnameMatch: true, chainTrusted: true, isSelfSigned: false, daysRemaining: 37, tlsProtocol: 'TLSv1.3', validTo: '2027-01-28T00:00:00Z' }).value, 'A');
  const stamps = buildSslSignatureStamps({ trusted: true, hostnameMatch: true, isSelfSigned: false, daysRemaining: 23, tlsProtocol: 'TLSv1.3' });
  assert.ok(stamps.some((s) => s.label === 'TRUSTED'));
  assert.ok(stamps.some((s) => s.label === 'HOSTNAME OK'));
  assert.ok(stamps.some((s) => s.label === 'TLS 1.3'));
  assert.ok(stamps.some((s) => s.label === 'NOT SELF-SIGNED'));
  assert.ok(stamps.some((s) => s.label === 'EXPIRES SOON'));
  assert.match(buildSslRenewSentence({ trusted: true, validTo: '2027-01-28T00:00:00Z', daysRemaining: 37 }), /Renew before/);
  assert.match(buildSslRenewSentence({ isSelfSigned: true }), /self-signed/i);
});
