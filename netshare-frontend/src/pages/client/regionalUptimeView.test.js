import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatOutcomeMeta,
  formatUptimePercent,
  formatLatency,
  validateRegionalUptimeInput,
} from './regionalUptimeView.js';

describe('regionalUptimeView helpers', () => {
  it('maps all 8 observation outcomes cleanly', () => {
    assert.deepEqual(formatOutcomeMeta('available'), { label: 'Available', tone: 'completed' });
    assert.deepEqual(formatOutcomeMeta('degraded_performance'), { label: 'Degraded performance', tone: 'pending' });
    assert.deepEqual(formatOutcomeMeta('target_unavailable'), { label: 'Target unavailable', tone: 'failed' });
    assert.deepEqual(formatOutcomeMeta('unexpected_response'), { label: 'Unexpected response', tone: 'failed' });
    assert.deepEqual(formatOutcomeMeta('node_unavailable'), { label: 'Node unavailable', tone: 'pending' });
    assert.deepEqual(formatOutcomeMeta('measurement_failed'), { label: 'Measurement failed', tone: 'failed' });
    assert.deepEqual(formatOutcomeMeta('scheduled_missed'), { label: 'Scheduled missed', tone: 'neutral' });
    assert.deepEqual(formatOutcomeMeta('unknown'), { label: 'Unknown', tone: 'neutral' });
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
