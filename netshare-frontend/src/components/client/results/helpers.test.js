import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NOT_MEASURED,
  clientBillingRows,
  formatBytes,
  formatDuration,
  formatNumber,
  formatPercent,
  hbarRows,
  formatTimeAgo,
  formatTimeUntil,
  linePaths,
  multiLinePaths,
  normalizeStatus,
  sortChecksFailedFirst,
  sortIssues,
  stackedSegments,
  toneForScore,
  toneForSeverity,
  toneForStatus,
} from './helpers.js';

test('formatting never turns missing values into 0', () => {
  assert.equal(formatNumber(null), NOT_MEASURED);
  assert.equal(formatNumber(1234.5, { decimals: 1, unit: 'ms' }), '1,234.5 ms');
  assert.equal(formatDuration(undefined), NOT_MEASURED);
  assert.equal(formatDuration(850), '850 ms');
  assert.equal(formatDuration(2400), '2.40 s');
  assert.equal(formatDuration(12500), '12.5 s');
  assert.equal(formatBytes(NaN), NOT_MEASURED);
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(3 * 1024 * 1024), '3.00 MB');
  assert.equal(formatPercent(null), NOT_MEASURED);
  assert.equal(formatPercent(99.5, 1), '99.5%');
});

test('tones for statuses, severities and scores', () => {
  assert.equal(normalizeStatus('PASSED'), 'pass');
  assert.equal(normalizeStatus('down'), 'fail');
  assert.equal(normalizeStatus('???'), 'unknown');
  assert.equal(toneForStatus('fail'), 'bad');
  assert.equal(toneForStatus('warning'), 'warn');
  assert.equal(toneForStatus(undefined), 'neutral');
  assert.equal(toneForSeverity('HIGH'), 'bad');
  assert.equal(toneForSeverity('med'), 'warn');
  assert.equal(toneForSeverity('low'), 'neutral');
  assert.equal(toneForScore(92), 'good');
  assert.equal(toneForScore(50), 'warn');
  assert.equal(toneForScore(49), 'bad');
  assert.equal(toneForScore(140), 'neutral');
  assert.equal(toneForScore(null), 'neutral');
});

test('checks sort failed first, then warn, unknown, pass, stable within groups', () => {
  const sorted = sortChecksFailedFirst([
    { id: 'a', status: 'pass' }, { id: 'b', status: 'fail' }, { id: 'c', status: 'unknown' },
    { id: 'd', status: 'warn' }, { id: 'e', status: 'fail' }, null,
  ]);
  assert.deepEqual(sorted.map((c) => c.id), ['b', 'e', 'd', 'c', 'a']);
});

test('issues sort by severity with unknown severities last', () => {
  const sorted = sortIssues([
    { id: 1, severity: 'low' }, { id: 2, severity: 'weird' }, { id: 3, severity: 'high' },
    { id: 4, severity: 'medium' }, { id: 5, severity: 'critical' },
  ]);
  assert.deepEqual(sorted.map((i) => i.id), [5, 3, 4, 1, 2]);
});

test('stacked bar skips null segments and reports them', () => {
  const { total, segments, skipped } = stackedSegments([
    { label: 'DNS', value: 20 }, { label: 'TLS', value: null }, { label: 'Wait', value: 60 }, { label: 'Bad', value: -1 },
  ]);
  assert.equal(total, 80);
  assert.deepEqual(segments.map((s) => [s.label, s.percent]), [['DNS', 25], ['Wait', 75]]);
  assert.deepEqual(skipped, ['TLS', 'Bad']);
  assert.equal(stackedSegments([{ label: 'x', value: null }]).total, null);
});

test('horizontal bars scale to the largest measured value', () => {
  const rows = hbarRows([{ label: 'a', value: 50 }, { label: 'b', value: 100 }, { label: 'c', value: null }]);
  assert.deepEqual(rows.map((r) => r.width), [50, 100, null]);
  assert.deepEqual(hbarRows([{ label: 'a', value: 30 }], { max: 60 }).map((r) => r.width), [50]);
});

test('line chart breaks the line at missing values instead of drawing 0', () => {
  const { paths, points, min, max } = linePaths([10, 20, null, 30, 40], { width: 100, height: 50, padding: 0 });
  assert.equal(paths.length, 2);
  assert.equal(points.length, 4);
  assert.equal(min, 10);
  assert.equal(max, 40);
  assert.match(paths[0], /^M0,50 L25,/);
  assert.deepEqual(linePaths([null, undefined]).paths, []);
});

test('clientBillingRows keeps only the client wallet entries', () => {
  const rows = clientBillingRows([
    { type: 'debit', amount: 12, category: 'task_charge', description: 'Task submission cost' },
    { type: 'credit', amount: 8.4, category: 'node_reward', description: 'Task reward (70% of 12 credits)' },
    { type: 'credit', amount: 3.6, category: 'platform_commission', description: 'Platform commission' },
    { type: 'credit', amount: 12, category: 'refund', description: 'Refund for failed task' },
    { type: 'credit', amount: 8.4, category: 'other', description: 'Task reward (70% of 12 credits)' },
    { type: 'debit', amount: 1, category: 'other', description: 'Legacy charge' },
    { type: 'debit', amount: null, category: 'task_charge' },
    { type: 'debit', amount: 2, category: 'task_charge', userId: 'someone-else' },
  ], { clientUserId: 'client-1' });
  assert.deepEqual(rows.map((r) => [r.category, r.amount]), [
    ['task_charge', 12], ['refund', 12], ['other', 1],
  ]);
  assert.deepEqual(clientBillingRows(null), []);
});

test('multiLinePaths shares one y-scale and keeps null gaps per series', () => {
  const chart = multiLinePaths([
    { id: 'a', label: 'A', values: [10, null, 30] },
    { id: 'b', label: 'B', values: [20, 20, 20] },
    { id: 'c', label: 'C', values: [null, null, null] },
  ], { width: 100, height: 50, padding: 0 });
  assert.equal(chart.min, 10);
  assert.equal(chart.max, 30);
  assert.equal(chart.series[0].paths.length, 2);
  assert.equal(chart.series[1].paths.length, 1);
  assert.equal(chart.series[1].points[0].y, 25);
  assert.deepEqual(chart.series[2].paths, []);
  assert.deepEqual(multiLinePaths([]).series, []);
});

test('relative times are short and never invented', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  assert.equal(formatTimeAgo('2026-12-21T11:55:00Z', now), '5 min ago');
  assert.equal(formatTimeAgo('2026-12-20T09:00:00Z', now), '1 day ago');
  assert.equal(formatTimeAgo('2026-12-21T11:59:50Z', now), 'just now');
  assert.equal(formatTimeAgo(null, now), null);
  assert.equal(formatTimeUntil('2026-12-21T15:00:00Z', now), 'in 3 h');
  assert.equal(formatTimeUntil('2026-12-21T11:00:00Z', now), 'due now');
  assert.equal(formatTimeUntil(undefined, now), null);
});
