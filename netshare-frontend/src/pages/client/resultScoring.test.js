import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NOT_MEASURED,
  formatMs,
  sortChecks,
  summarizeChecks,
  toneFromChecks,
  normalizeGrade,
  normalizeScore,
  toneFromGrade,
  toneFromScore,
  summarizeSeries,
  buildTimingSegments,
  normalizeSeverity,
  groupFindings,
} from './resultScoring.js';

test('formatMs renders missing or invalid durations as "Not measured", never 0', () => {
  for (const missing of [null, undefined, NaN, Infinity, '', '120', -5, {}]) {
    assert.equal(formatMs(missing), NOT_MEASURED);
  }
  assert.equal(formatMs(0), '0 ms'); // a real measured zero stays zero
  assert.equal(formatMs(0.42), '0.4 ms');
  assert.equal(formatMs(9.96), '10 ms');
  assert.equal(formatMs(12.6), '13 ms');
  assert.equal(formatMs(999.4), '999 ms');
  assert.equal(formatMs(1534), '1.53 s');
  assert.equal(formatMs(2000), '2 s');
});

test('sortChecks orders fail, warn, pass, unknown and is stable without mutating input', () => {
  const checks = [
    { id: 'p1', status: 'pass' },
    { id: 'u1', status: 'bogus' },
    { id: 'w1', status: 'warn' },
    { id: 'f1', status: 'fail' },
    { id: 'p2', status: 'pass' },
    { id: 'f2', status: 'fail' },
    { id: 'u2' },
  ];
  const snapshot = checks.map((c) => c.id);
  assert.deepEqual(sortChecks(checks).map((c) => c.id), ['f1', 'f2', 'w1', 'p1', 'p2', 'u1', 'u2']);
  assert.deepEqual(checks.map((c) => c.id), snapshot);
  assert.deepEqual(sortChecks(null), []);
});

test('summarizeChecks excludes unknown checks from the pass percentage', () => {
  const summary = summarizeChecks([
    { status: 'pass' }, { status: 'pass' }, { status: 'pass' },
    { status: 'warn' }, { status: 'fail' }, { status: 'unknown' }, { status: undefined },
  ]);
  assert.deepEqual(summary, {
    total: 7, passed: 3, warned: 1, failed: 1, unknown: 2, evaluated: 5, passPercent: 60,
  });
});

test('summarizeChecks reports null (not 0%) when nothing was evaluated', () => {
  assert.equal(summarizeChecks([]).passPercent, null);
  assert.equal(summarizeChecks([{ status: 'unknown' }, {}]).passPercent, null);
  assert.equal(summarizeChecks(undefined).total, 0);
  assert.equal(summarizeChecks([{ status: 'pass' }, { status: 'fail' }, { status: 'fail' }]).passPercent, 33);
});

test('toneFromChecks: fail > warn > pass; nothing evaluated is neutral', () => {
  assert.equal(toneFromChecks([{ status: 'pass' }, { status: 'warn' }, { status: 'fail' }]), 'bad');
  assert.equal(toneFromChecks([{ status: 'pass' }, { status: 'warn' }]), 'warn');
  assert.equal(toneFromChecks([{ status: 'pass' }, { status: 'unknown' }]), 'good');
  assert.equal(toneFromChecks([{ status: 'unknown' }]), 'neutral');
  assert.equal(toneFromChecks([]), 'neutral');
  assert.equal(toneFromChecks(null), 'neutral');
});

test('grades and scores are validated, never coerced', () => {
  assert.equal(normalizeGrade(' b+ '), 'B+');
  assert.equal(normalizeGrade('A\u2212'), 'A-');
  assert.equal(normalizeGrade('A\u2212\u2212'), null);
  assert.equal(normalizeGrade('E'), null);
  assert.equal(normalizeGrade('A++'), null);
  assert.equal(normalizeGrade(90), null);
  assert.equal(normalizeScore(0), 0);
  assert.equal(normalizeScore(100), 100);
  for (const bad of [null, undefined, -1, 101, NaN, '80']) assert.equal(normalizeScore(bad), null);

  assert.equal(toneFromGrade('A'), 'good');
  assert.equal(toneFromGrade('B-'), 'good');
  assert.equal(toneFromGrade('C'), 'warn');
  assert.equal(toneFromGrade('F'), 'bad');
  assert.equal(toneFromGrade(null), 'neutral');
  assert.equal(toneFromScore(95), 'good');
  assert.equal(toneFromScore(50), 'warn');
  assert.equal(toneFromScore(49.9), 'bad');
  assert.equal(toneFromScore(null), 'neutral');
});

test('summarizeSeries drops non-numeric samples instead of treating them as 0', () => {
  assert.deepEqual(summarizeSeries([120, null, 80, undefined, 'x', 100, NaN]), { count: 3, median: 100, min: 80, max: 120 });
  assert.deepEqual(summarizeSeries([10, 20, 30, 40]), { count: 4, median: 25, min: 10, max: 40 });
  assert.deepEqual(summarizeSeries([null, undefined]), { count: 0, median: null, min: null, max: null });
  assert.deepEqual(summarizeSeries('nope'), { count: 0, median: null, min: null, max: null });
});

test('buildTimingSegments omits unmeasured phases and never fills gaps', () => {
  const { segments, notMeasured, totalMs } = buildTimingSegments({ dns: 20, tcp: null, tls: 30, ttfb: 50, download: undefined });
  assert.deepEqual(segments.map((s) => [s.key, s.ms, s.percent]), [['dns', 20, 20], ['tls', 30, 30], ['ttfb', 50, 50]]);
  assert.deepEqual(notMeasured, ['TCP connect', 'Content download']);
  assert.equal(totalMs, 100);

  const empty = buildTimingSegments({});
  assert.deepEqual(empty.segments, []);
  assert.equal(empty.totalMs, null);
  assert.equal(empty.notMeasured.length, 5);

  const negative = buildTimingSegments({ dns: -3, tcp: 0 });
  assert.deepEqual(negative.segments.map((s) => s.key), ['tcp']);
  assert.equal(negative.totalMs, 0);
  assert.ok(negative.notMeasured.includes('DNS lookup'));
});

test('groupFindings orders severities and keeps unknown ones as unclassified', () => {
  assert.equal(normalizeSeverity('Critical'), 'critical');
  assert.equal(normalizeSeverity('high'), 'unclassified');
  assert.equal(normalizeSeverity(undefined), 'unclassified');
  const groups = groupFindings([
    { id: 1, severity: 'minor' },
    { id: 2, severity: 'CRITICAL' },
    { id: 3, severity: 'weird' },
    { id: 4, severity: 'minor' },
    null,
  ]);
  assert.deepEqual(groups.map((g) => [g.severity, g.items.map((f) => f.id)]), [
    ['critical', [2]], ['minor', [1, 4]], ['unclassified', [3]],
  ]);
  assert.deepEqual(groupFindings(undefined), []);
});
