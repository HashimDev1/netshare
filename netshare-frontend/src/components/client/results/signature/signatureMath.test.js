import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSlider, daysLeftInfo, gaugeArc, gaugePosition, ladderPositions, ribbonPositions, sliderFromKey, sliderFromPointer, toneFromThresholds,
} from './signatureMath.js';

test('toneFromThresholds works in both directions and never guesses', () => {
  const limits = { good: 2.5, warn: 4 };
  assert.deepEqual([2.5, 2.6, 4, 4.1].map((v) => toneFromThresholds(v, limits)), ['good', 'warn', 'warn', 'bad']);
  assert.deepEqual([45, 30, 7, 6].map((v) => toneFromThresholds(v, { good: 30, warn: 7 }, { higherIsBetter: true })), ['good', 'good', 'warn', 'bad']);
  assert.equal(toneFromThresholds(null, limits), 'neutral');
  assert.equal(toneFromThresholds(3, null), 'neutral');
});

test('gaugePosition maps 0..max to -90..90 and stops at the end', () => {
  assert.deepEqual(gaugePosition(0, 10), { fraction: 0, angle: -90, overflow: false });
  assert.deepEqual(gaugePosition(5, 10), { fraction: 0.5, angle: 0, overflow: false });
  assert.deepEqual(gaugePosition(25, 10), { fraction: 1, angle: 90, overflow: true });
  for (const bad of [null, undefined, NaN, '5']) assert.equal(gaugePosition(bad, 10), null);
  assert.equal(gaugePosition(5, 0), null);
});

test('gaugeArc starts left, passes the top and ends right', () => {
  assert.equal(gaugeArc(0, 0.5), 'M 20 100 A 80 80 0 0 1 100 20');
  assert.equal(gaugeArc(0.5, 1), 'M 100 20 A 80 80 0 0 1 180 100');
});

test('ribbonPositions sorts by time, scales to the longest and separates close labels', () => {
  const { items, missing, max, lanes } = ribbonPositions([
    { id: 'done', seconds: 4 }, { id: 'first', seconds: 1 }, { id: 'main', seconds: 1.2 }, { id: 'none', seconds: null },
  ]);
  assert.equal(max, 4);
  assert.deepEqual(items.map((m) => [m.id, m.percent, m.lane, m.align]), [['first', 25, 0, 'center'], ['main', 30, 1, 'center'], ['done', 100, 0, 'end']]);
  assert.equal(lanes, 2);
  assert.deepEqual(missing.map((m) => m.id), ['none']);
});

test('ribbonPositions keeps a longer scale, puts 0 at the start and handles no data', () => {
  assert.equal(ribbonPositions([{ seconds: 2 }], { max: 8 }).items[0].percent, 25);
  assert.deepEqual(ribbonPositions([{ seconds: 0 }]).items.map((m) => [m.percent, m.align]), [[0, 'start']]);
  assert.deepEqual(ribbonPositions(null), { items: [], missing: [], max: null, lanes: 0 });
});

test('ladderPositions spaces rungs by value, highest first', () => {
  const { rungs, height } = ladderPositions([{ id: 'a', value: 100 }, { id: 'b', value: 200 }, { id: 'c', value: 125 }], { height: 200, minGap: 40 });
  assert.deepEqual(rungs.map((r) => [r.id, r.offset]), [['b', 0], ['c', 150], ['a', 200]]);
  assert.equal(height, 200);
});

test('ladderPositions keeps a readable gap for close or equal values and lists missing ones', () => {
  const { rungs, height, missing } = ladderPositions([{ id: 'a', value: 100 }, { id: 'b', value: 100 }, { id: 'c', value: 99 }, { id: 'd', value: null }], { height: 60, minGap: 40 });
  assert.deepEqual(rungs.map((r) => r.offset), [0, 40, 100]);
  assert.equal(height, 100);
  assert.deepEqual(missing.map((m) => m.id), ['d']);
  assert.deepEqual(ladderPositions([{ value: null }]).rungs, []);
});

test('daysLeftInfo reads days or dates, and has no fraction without a total', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  assert.deepEqual(daysLeftInfo({ validFrom: '2026-11-21T12:00:00Z', validTo: '2027-02-19T12:00:00Z', now }), { days: 60, total: 90, fraction: 60 / 90, expired: false });
  assert.deepEqual(daysLeftInfo({ daysLeft: 12 }), { days: 12, total: null, fraction: null, expired: false });
  assert.deepEqual(daysLeftInfo({ daysLeft: 400, totalDays: 90 }).fraction, 1);
  const expired = daysLeftInfo({ validFrom: '2026-09-01T00:00:00Z', validTo: '2026-12-20T00:00:00Z', now });
  assert.equal(expired.expired, true);
  assert.equal(expired.fraction, 0);
  assert.equal(daysLeftInfo({}), null);
  assert.equal(daysLeftInfo({ validTo: 'not a date' }), null);
});

test('slider values stay between 0 and 100', () => {
  assert.deepEqual([-5, 33.4, 250, NaN, null].map((v) => clampSlider(v)), [0, 33, 100, 50, 50]);
  assert.equal(sliderFromPointer(150, { left: 100, width: 200 }), 25);
  assert.equal(sliderFromPointer(900, { left: 100, width: 200 }), 100);
  assert.equal(sliderFromPointer(150, { left: 100, width: 0 }), null);
});

test('slider keys move, jump to the ends and ignore everything else', () => {
  assert.deepEqual(['ArrowLeft', 'ArrowRight', 'PageUp', 'Home', 'End'].map((key) => sliderFromKey(key, 50)), [45, 55, 70, 0, 100]);
  assert.equal(sliderFromKey('ArrowLeft', 2), 0);
  assert.equal(sliderFromKey('Tab', 50), null);
});
