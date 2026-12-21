import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FAILURE_CATEGORY_MAP,
  OUTCOME_CATEGORY_MAP,
  buildIncidentTimelineItems,
  buildUptimeExecutiveReport,
  buildUptimeLatestPhases,
  buildUptimeStatusStrip,
  computeResponseStats,
  computeUptimeVerdict,
  computeWindowUptime,
  deriveProbeSourceLabel,
  formatDurationHuman,
  formatOutcomeMeta,
  formatUptimePercent,
  formatLatency,
  formatVerificationMeta,
  inferLikelyPhaseCause,
  validateRegionalUptimeInput,
  getRunState,
  checkErrorReason,
} from './regionalUptimeView.js';

describe('regionalUptimeView helpers', () => {
  it('maps all 8 observation outcomes cleanly', () => {
    assert.deepEqual(formatOutcomeMeta('available'), { label: 'Available', tone: 'completed' });
    assert.deepEqual(formatOutcomeMeta('degraded_performance'), { label: 'Degraded performance', tone: 'pending' });
    assert.deepEqual(formatOutcomeMeta('target_unavailable'), { label: 'Target unavailable', tone: 'failed' });
    assert.deepEqual(formatOutcomeMeta('unexpected_response'), { label: 'Unexpected response', tone: 'failed' });
    assert.deepEqual(formatOutcomeMeta('node_unavailable'), { label: 'Node Unavailable', tone: 'pending' });
    assert.deepEqual(formatOutcomeMeta('measurement_failed'), { label: 'Measurement failed', tone: 'failed' });
    assert.deepEqual(formatOutcomeMeta('scheduled_missed'), { label: 'Scheduled missed', tone: 'neutral' });
    assert.deepEqual(formatOutcomeMeta('unknown'), { label: 'Unknown', tone: 'neutral' });
  });

  it('covers every outcomeCategory enum from RegionalUptimeRun.js', () => {
    for (const key of [
      'available',
      'degraded_performance',
      'target_unavailable',
      'unexpected_response',
      'node_unavailable',
      'measurement_failed',
      'unknown',
    ]) {
      assert.ok(OUTCOME_CATEGORY_MAP[key]?.label, `Missing outcomeCategory mapping for ${key}`);
      assert.ok(OUTCOME_CATEGORY_MAP[key]?.plainCause, `Missing plainCause for ${key}`);
    }
    assert.ok(FAILURE_CATEGORY_MAP.dns_failure.likelyCause.includes('DNS'));
    assert.ok(FAILURE_CATEGORY_MAP.tls_failure.likelyCause.includes('TLS'));
  });

  it('computes window uptime, response stats, status strip, phases, incidents, and verdict strictly from real runs', () => {
    const now = Date.parse('2026-12-20T12:00:00Z');
    const runs = [
      { _id: 'r1', sequence: 1, status: 'completed', outcomeCategory: 'available', availabilitySuccess: true, httpStatus: 200, responseLatencyMs: 240, dnsLookupMs: 28, tcpConnectMs: 37, tlsHandshakeMs: 62, ttfbMs: 200, contentDownloadMs: 40, nodeRegion: 'Pakistan', completedAt: '2026-12-20T11:50:00Z' },
      { _id: 'r2', sequence: 2, status: 'completed', outcomeCategory: 'available', availabilitySuccess: true, httpStatus: 200, responseLatencyMs: 905, nodeRegion: 'Pakistan', completedAt: '2026-12-20T11:55:00Z' },
      { _id: 'r3', sequence: 3, status: 'completed', outcomeCategory: 'target_unavailable', availabilitySuccess: false, httpStatus: 502, failureCategory: 'http_error', errorReason: 'Expected HTTP 200; received HTTP 502', responseLatencyMs: 300, nodeRegion: 'Pakistan', completedAt: '2026-12-20T11:58:00Z' },
    ];

    const w24 = computeWindowUptime(runs, 24 * 60 * 60 * 1000, now);
    assert.equal(w24.sufficient, true);
    assert.equal(w24.passed, 2);
    assert.equal(w24.total, 3);

    const wEmpty = computeWindowUptime([runs[0]], 24 * 60 * 60 * 1000, now);
    assert.equal(wEmpty.sufficient, false);
    assert.equal(wEmpty.display, 'Not enough checks');

    const stats = computeResponseStats(runs);
    assert.equal(stats.best, 240);
    assert.equal(stats.worst, 905);
    assert.equal(stats.typical, 300);

    const strip = buildUptimeStatusStrip(runs, 500, 90);
    assert.equal(strip[0].status, 'pass');
    assert.equal(strip[1].status, 'warn');
    assert.equal(strip[2].status, 'fail');
    assert.match(strip[0].label, /HTTP 200/);
    assert.match(strip[0].label, /Pakistan/);

    const phases = buildUptimeLatestPhases(runs[0]);
    assert.equal(phases.find((p) => p.key === 'dns').value, 28);
    assert.equal(phases.find((p) => p.key === 'server').value, 73);
    assert.equal(phases.find((p) => p.key === 'download').value, 40);

    const incItems = buildIncidentTimelineItems([{
      startSequence: 3,
      durationMs: 14 * 60 * 1000,
      checkCount: 3,
      classification: 'target_unavailable',
      failureCategory: 'dns_failure',
      affectedRegions: ['Pakistan'],
      startedAt: '2026-12-20T11:58:00Z',
    }], runs);
    assert.match(incItems[0].title, /Down 14 min/);
    assert.match(incItems[0].sub, /DNS/);

    assert.match(inferLikelyPhaseCause({ failureCategory: 'http_error', lastHttpStatus: 502 }), /502/);
    assert.equal(formatDurationHuman(2 * 86400_000 + 4 * 3600_000), '2 days 4 hours');

    const vDown = computeUptimeVerdict({ targetRegion: 'Pakistan', expectedStatusCode: 200 }, { incidents: [] }, runs, now);
    assert.equal(vDown.badge, 'DOWN');
    assert.equal(vDown.tone, 'bad');
  });

  it('maps outage verification statuses and builds honest executive reports', () => {
    assert.deepEqual(formatVerificationMeta('probe_failure'), { label: 'Probe Failure', tone: 'pending' });
    assert.deepEqual(formatVerificationMeta('repeated_probe_failure'), { label: 'Repeated Probe Failure', tone: 'failed' });
    assert.deepEqual(formatVerificationMeta('confirmed_outage'), { label: 'Confirmed Outage', tone: 'failed' });
    assert.deepEqual(formatVerificationMeta('node_unavailable'), { label: 'Node Unavailable', tone: 'neutral' });
    assert.equal(deriveProbeSourceLabel({ observedConnectionClass: 'cloud', nodeRegion: 'Cloud' }), 'NetShare Cloud');
    assert.equal(deriveProbeSourceLabel({ observedConnectionClass: 'direct', nodeRegion: 'Pakistan' }), 'Android Node (Direct)');

    const repNodeDown = buildUptimeExecutiveReport(
      { targetRegion: 'Pakistan' },
      { latestVerification: { status: 'node_unavailable', label: 'Node Unavailable', consecutiveFailures: 0, corroborationCount: 0 } },
      [{ sequence: 1, nodeRegion: 'Pakistan', observedConnectionClass: 'direct', outcomeCategory: 'node_unavailable', verificationStatus: 'node_unavailable', verificationLabel: 'Node Unavailable', errorReason: 'No node online', completedAt: '2026-12-20T08:00:00Z' }]
    );
    assert.match(repNodeDown.headline, /Node Unavailable.*not Target Down/);
    assert.equal(repNodeDown.evidenceRows[0].verification.label, 'Node Unavailable');
    assert.equal(repNodeDown.evidenceRows[0].consecutiveFailures, 0);
  });

  it('validates monitor budgets, intervals, and formats latency safely', () => {
    assert.equal(formatUptimePercent(null), 'N/A');
    assert.equal(formatUptimePercent(99.5), '99.50%');
    assert.equal(formatLatency(null), '--');
    assert.equal(formatLatency(142.4), '142 ms');

    const ok = validateRegionalUptimeInput({
      targetUrl: 'https://example.com/health',
      targetRegion: 'Pakistan',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 10,
      creditBudget: 100,
    }, 10);
    assert.equal(ok.valid, true);

    const low = validateRegionalUptimeInput({
      targetUrl: 'https://example.com/health',
      targetRegion: 'Pakistan',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 10,
      creditBudget: 5,
    }, 10);
    assert.equal(low.valid, false);
    assert.match(low.errors.creditBudget, /at least 1 run/i);
  });
});

describe('check errors', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const run = (sequence, extra) => ({ sequence, status: 'completed', completedAt: new Date(now - (10 - sequence) * 60_000).toISOString(), region: 'Cloud', ...extra });
  const up = run(1, { httpStatus: 200, availabilitySuccess: true, outcomeCategory: 'available', responseLatencyMs: 90 });
  const slow = run(2, { httpStatus: 200, availabilitySuccess: true, outcomeCategory: 'degraded_performance', responseLatencyMs: 3100 });
  const down = run(3, { httpStatus: 503, availabilitySuccess: false, outcomeCategory: 'target_unavailable', errorReason: 'Expected HTTP 200; received HTTP 503' });
  const reason = "NetShare couldn't run this check: cloud checks are switched off on this server.";
  const error = run(4, { status: 'failed', httpStatus: null, availabilitySuccess: null, outcomeCategory: 'check_error', errorReason: reason });

  it('gives every check one state and a grey block for check errors', () => {
    assert.deepEqual([up, slow, down, error, run(5, { status: 'queued' })].map(getRunState), ['up', 'slow', 'down', 'check_error', 'pending']);
    const strip = buildUptimeStatusStrip([up, slow, down, error]);
    assert.deepEqual(strip.map((item) => item.status), ['pass', 'warn', 'fail', 'check_error']);
    assert.match(strip[3].label, /NetShare couldn't run this check/);
  });

  it('leaves check errors out of the uptime percentage', () => {
    const window = computeWindowUptime([up, slow, down, error], 86_400_000, now);
    assert.equal(window.total, 3);
    assert.equal(window.failed, 1);
  });

  it('says that the check could not run and what the last completed check found', () => {
    const verdict = computeUptimeVerdict({ targetRegion: 'Cloud' }, { incidents: [] }, [up, error], now);
    assert.equal(verdict.badge, 'CHECK ERROR');
    assert.equal(verdict.tone, 'neutral');
    assert.ok(verdict.explanation.startsWith(reason));
    assert.match(verdict.explanation, /last completed check.*was up/);
  });

  it('does not turn the unknown length of an ongoing incident into 0 seconds', () => {
    const incidents = [{ ongoing: true, durationMs: null, checkCount: 2, startedAt: down.completedAt }];
    assert.match(computeUptimeVerdict({}, { incidents }, [down], now).explanation, /is ongoing \(2 check\(s\)\)/);
  });

  it('never shows a setting name as the reason', () => {
    assert.doesNotMatch(checkErrorReason({ errorReason: 'disabled (PAGESPEED_ENABLED=false)' }), /PAGESPEED/);
  });
});
