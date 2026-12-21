import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.PAGESPEED_ENABLED = 'false'; });

import { executeCloudTask } from '../services/cloudExecutionService.js';
import { classifyUptimeFailureReason, describeUptimeCheckError, isUptimeCheckError } from '../services/uptimeCheckErrors.js';
import { uptimeSummary } from '../services/regionalUptimeMonitorService.js';

describe('cloud uptime checks use the HTTP probe', () => {
  let server; let base;
  const pageSpeed = vi.fn();
  const run = (path, link) => executeCloudTask({
    task: { serviceType: 'performance_testing', executionSource: 'cloud', targetUrl: `${base}${path}`, executionLimit: 1, ...link },
    allowLocalTestTarget: true,
    cloudPerformanceOptions: { apiKey: 'key', enabled: true, fetchFn: pageSpeed },
  });
  beforeAll(async () => {
    server = http.createServer((req, res) => { res.statusCode = Number(req.url.slice(1)); res.end('ok'); });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterEach(() => { pageSpeed.mockReset(); vi.restoreAllMocks(); });
  afterAll(() => new Promise(done => server.close(done)));

  it.each([[{ regionalUptimeMonitorId: 'm1' }], [{ regionalUptimeRunId: 'r1' }]])('never calls PageSpeed for %j', async (link) => {
    const globalFetch = vi.spyOn(globalThis, 'fetch');
    const up = await run('/200', link);
    expect(up).toMatchObject({ success: true, statusCode: 200, publicFetch: { httpStatus: 200 }, resultData: { dataSource: 'NetShare Cloud Uptime Probe' } });
    expect(Number.isFinite(up.latencyMs)).toBe(true);
    const down = await run('/503', link);
    expect(down).toMatchObject({ success: false, statusCode: 503 });
    expect(pageSpeed).not.toHaveBeenCalled();
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it('works with PAGESPEED_ENABLED=false, while a real performance test reports it as disabled', async () => {
    const task = { serviceType: 'performance_testing', executionSource: 'cloud', targetUrl: `${base}/200`, executionLimit: 1 };
    expect((await executeCloudTask({ task: { ...task, regionalUptimeRunId: 'r1' }, allowLocalTestTarget: true })).success).toBe(true);
    await expect(executeCloudTask({ task, allowLocalTestTarget: true })).rejects.toMatchObject({ code: 'PAGESPEED_DISABLED' });
  });

  it('still sends an unlinked performance test to PageSpeed', async () => {
    pageSpeed.mockRejectedValue(new Error('stop'));
    await expect(run('/200', {})).rejects.toThrow(/PageSpeed/);
    expect(pageSpeed).toHaveBeenCalled();
  });
});

describe('check errors and website failures', () => {
  it.each([
    ['Cloud execution is disabled on this deployment', 'cloud_disabled'],
    ['PAGESPEED_DISABLED', 'provider_unavailable'],
    ['cloud_execution_timeout. Cloud or external execution exceeded its processing deadline', 'deadline_exceeded'],
    ['pending_allocation_timeout. Task expired before node allocation', 'no_device'],
    ['node_disconnected.', 'device_lost'],
    ['getaddrinfo EAI_AGAIN example.com', 'checker_network'],
    ['Private/reserved IPv4 address. RFC1918 and loopback ranges are blocked.', 'address_not_allowed'],
  ])('%s is a check error', (reason, category) => {
    expect(classifyUptimeFailureReason(reason)).toEqual({ kind: 'check_error', category });
    const sentence = describeUptimeCheckError(reason);
    expect(sentence).toMatch(/^NetShare couldn't run this check: [a-z].*\.$/);
    expect(sentence).not.toMatch(/[A-Z]{2,}_|_[a-z]|=false/);
    expect(describeUptimeCheckError(sentence)).toBe(sentence);
  });

  it.each([
    ['connect ECONNREFUSED 1.2.3.4:443', 'target_unreachable'],
    ['connect failed: EHOSTUNREACH (No route to host)', 'target_unreachable'],
    ['DNS resolution failed: ENOTFOUND', 'dns_failure'],
    ['Unable to resolve host "x.com": No address associated with hostname', 'dns_failure'],
    ['certificate has expired', 'tls_failure'],
    ['Cloud request timed out after 15000ms', 'timeout'],
    ['socket hang up', 'target_unreachable'],
  ])('%s is a website failure', (reason, category) => {
    expect(classifyUptimeFailureReason(reason)).toEqual({ kind: 'target', category });
  });

  it('leaves check errors out of uptime and incidents, also for runs stored before this outcome existed', () => {
    const at = minute => new Date(Date.UTC(2026, 11, 21, 10, minute));
    const base = (sequence, extra) => ({ sequence, status: 'completed', completedAt: at(sequence), region: 'Cloud', ...extra });
    const runs = [
      base(1, { httpStatus: 200, availabilitySuccess: true, outcomeCategory: 'available', responseLatencyMs: 100 }),
      base(2, { status: 'failed', httpStatus: null, availabilitySuccess: false, outcomeCategory: 'measurement_failed', failureCategory: 'measurement_failed', errorReason: 'Cloud performance testing is disabled on this server (PAGESPEED_ENABLED=false). No measurement was made.' }),
      base(3, { status: 'failed', httpStatus: null, availabilitySuccess: null, outcomeCategory: 'check_error', errorReason: 'NetShare couldn\'t run this check: an internal error stopped it.' }),
      base(4, { httpStatus: 503, availabilitySuccess: false, outcomeCategory: 'target_unavailable', errorReason: 'Expected HTTP 200; received HTTP 503' }),
      base(5, { status: 'failed', httpStatus: null, availabilitySuccess: false, outcomeCategory: 'measurement_failed', failureCategory: 'measurement_failed', errorReason: 'connect ECONNREFUSED 1.2.3.4:443' }),
    ];
    expect(runs.map(isUptimeCheckError)).toEqual([false, true, true, false, false]);
    const summary = uptimeSummary(runs);
    expect(summary).toMatchObject({ measuredChecks: 3, checkErrors: 2, successfulChecks: 1, unavailableChecks: 2, uptimePercent: 33.33, observedAvailabilityPercent: 33.33 });
    expect(summary.incidents).toHaveLength(1);
    expect(summary.incidents[0]).toMatchObject({ startSequence: 4, endSequence: 5, checkCount: 2 });
    expect(summary.trends[0]).toMatchObject({ checks: 3, uptimePercent: 33.33 });
  });
});
