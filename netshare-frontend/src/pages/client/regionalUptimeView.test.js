import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUptimeExecutiveReport,
  deriveProbeSourceLabel,
  formatOutcomeMeta,
  formatUptimePercent,
  formatLatency,
  formatVerificationMeta,
  validateRegionalUptimeInput,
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
