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

test('Uptime 90-day strip marks empty days and check errors as unknown (never green)', () => {
  const runs = [
    { sequence: 1, status: 'completed', availabilitySuccess: true, outcomeCategory: 'available', completedAt: new Date(NOW - 2 * DAY).toISOString() },
    { sequence: 2, status: 'failed', outcomeCategory: 'measurement_failed', completedAt: new Date(NOW - 1 * DAY).toISOString() },
    { sequence: 3, status: 'failed', availabilitySuccess: false, outcomeCategory: 'http_error', completedAt: new Date(NOW).toISOString() },
  ];
  const strip = buildUptime90DayStrip(runs, NOW);
  assert.equal(strip.length, 90);
  assert.equal(strip[0].status, 'unknown');
  assert.equal(strip[87].status, 'pass');
  assert.equal(strip[88].status, 'unknown');
  assert.match(strip[88].label, /check error/i);
  assert.equal(strip[89].status, 'fail');
});

test('Uptime headline and 30d stats exclude check errors honestly', () => {
  const monitor = { status: 'active' };
  const runs = [
    { sequence: 1, status: 'completed', availabilitySuccess: true, responseLatencyMs: 250, httpStatus: 200, completedAt: new Date(NOW - 3600_000).toISOString() },
    { sequence: 2, status: 'failed', outcomeCategory: 'measurement_failed', errorReason: 'Cloud disabled', completedAt: new Date(NOW).toISOString() },
  ];
  const headline = buildUptimeStatusHeadline({ monitor, runs });
  assert.equal(headline.tone, 'warn');
  assert.match(headline.label, /Checks failing/);
  assert.match(headline.sub, /Cloud disabled/);

  const stats = computeUptime30dStats(runs, NOW);
  assert.equal(stats.percent, 100);
  assert.equal(stats.checkErrors, 1);
  assert.equal(stats.avgMs, 250);
  assert.match(stats.note, /1 check error excluded/i);

  const pills = buildUptimeIncidentPills([], runs);
  assert.equal(pills.length, 1);
  assert.equal(pills[0].drawerSection, 'incidents');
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
