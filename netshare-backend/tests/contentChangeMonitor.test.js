/**
 * phase14aContentChangeMonitor.test.js
 *
 * Automated tests for the Phase 14A Content Change Monitor backend.
 *
 * Covers:
 *  - Input validation (URL format, region, interval, runs, budget)
 *  - Target SSRF validation delegation
 *  - Feature flag enforcement (disabled by default)
 *  - Dual-flag scheduler gate (contentChangeMonitor AND publicDataFetch)
 *  - Budget reservation and idempotency key binding
 *  - Atomic single-claim scheduling (no duplicate tasks per interval)
 *  - First observation (baseline establishment)
 *  - No-change detection (same SHA-256 hash)
 *  - Change detection (different SHA-256 hash)
 *  - Failed fetch: credits returned, baseline/changeStatus unchanged
 *  - Cancellation: queued tasks cancelled, budget refunded exactly once
 *  - Ownership isolation (different clientId cannot access monitor)
 *  - Credit accounting accuracy across the full lifecycle
 *  - Scheduler disabled when publicDataFetch flag is off
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  ccmEnabled:  true,
  pdfEnabled:  true,
  targetCheck: vi.fn(),
  price:       vi.fn(),
}));

vi.mock('../config/env.js', async importOriginal => {
  const actual = await importOriginal();
  const config = { ...actual.default };
  Object.defineProperty(config, 'contentChangeMonitorEnabled', { get: () => mocks.ccmEnabled });
  Object.defineProperty(config, 'publicDataFetchEnabled',      { get: () => mocks.pdfEnabled });
  return { default: config };
});
vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: mocks.targetCheck,
  validateRedirect: vi.fn(),
  validateTaskExecutionTarget: vi.fn(),
}));
vi.mock('../services/pricingService.js', () => ({
  estimateTaskPrice: mocks.price,
  PRICING_VERSION: 'test',
}));

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import {
  hashContent,
  ensureContentChangeMonitorEnabled,
  isContentChangeMonitorExecutable,
  validateContentChangeMonitorSubmission,
  validateContentChangeMonitorTarget,
  createContentChangeMonitor,
  scheduleNextContentChangeRun,
  settleContentChangeRun,
  failContentChangeRun,
  cancelContentChangeMonitor,
  getContentChangeMonitor,
  listContentChangeMonitors,
  CONTENT_CHANGE_MONITOR_LIMITS,
} from '../services/contentChangeMonitorService.js';
import { runContentChangeSchedulerTick } from '../services/contentChangeMonitorScheduler.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const BASE_URL = 'https://example.com/page';
const REGION   = 'Pakistan';

const baseInput = (overrides = {}) => ({
  targetUrl:       BASE_URL,
  targetRegion:    REGION,
  intervalMinutes: 5,
  maxRuns:         2,
  creditBudget:    20,
  ...overrides,
});

const CONTENT_V1 = '<html>Version 1</html>';
const CONTENT_V2 = '<html>Version 2 — changed</html>';

const makePayload = ({ content = CONTENT_V1, httpStatus = 200, latencyMs = 100 } = {}) => ({
  statusCode: httpStatus,
  latencyMs,
  resultData: {
    httpStatus,
    content,
    contentType: 'text/html; charset=utf-8',
    responseSizeBytes: Buffer.byteLength(content, 'utf8'),
    error: null,
  },
});

const makeFailPayload = (statusCode = 503) => ({
  statusCode,
  latencyMs: null,
  resultData: { httpStatus: statusCode, content: null, contentType: null, responseSizeBytes: 0, error: `HTTP ${statusCode}` },
});

let contexts = [];

const newClient = async ({ withVerifiedNode = true } = {}) => {
  const suffix = new mongoose.Types.ObjectId();
  const [user] = await User.create([{
    name: 'CCM client', email: `p14a_${suffix}@test.io`,
    password: 'fixture', role: 'platform_client', status: 'active', isVerified: true,
  }]);
  const [wallet] = await Wallet.create([{ userId: user._id, balance: 200 }]);
  const context = { user, wallet, monitors: [], tasks: [], nodes: [], nodeUsers: [], sockets: [] };
  contexts.push(context);
  if (withVerifiedNode) {
    await attachVerifiedNode(context);
  }
  return context;
};

const attachVerifiedNode = async (context, { countryCode = 'PK', countryName = 'Pakistan', verified = true, expired = false, connect = true } = {}) => {
  const suffix = new mongoose.Types.ObjectId();
  const [nodeUser] = await User.create([{
    name: 'CCM node', email: `p14a_node_${suffix}@test.io`,
    password: 'fixture', role: 'node_participant', status: 'active', isVerified: true,
  }]);
  context.nodeUsers.push(nodeUser._id);
  const now = Date.now();
  const [node] = await NodeDevice.create([{
    userId: nodeUser._id,
    deviceName: `CCM fixture ${suffix}`,
    deviceId: `ccm_dev_${suffix}`,
    region: verified ? countryName : 'UNKNOWN',
    countryCode: verified ? countryCode : 'UNKNOWN',
    countryName: verified ? countryName : 'Unknown',
    egressVerified: verified,
    egressCountryCode: verified ? countryCode : 'UNKNOWN',
    egressCountryName: verified ? countryName : 'Unknown',
    egressDetectionMethod: verified ? 'backend_http_egress' : 'failed',
    egressDetectedAt: verified ? new Date(now - (expired ? 1_200_000 : 1_000)) : null,
    egressExpiresAt: verified ? new Date(now + (expired ? -5_000 : 600_000)) : null,
    geoConfidence: verified ? 'high' : 'none',
    status: 'active',
    bandwidthLimitMB: 2048,
    usedBandwidthMB: 0,
    maxConcurrentTasks: 3,
    currentActiveTasks: 0,
    healthScore: 0.95,
    lastSeenAt: new Date(now),
  }]);
  context.nodes.push(node._id);
  if (connect) {
    const sock = { id: `sock_ccm_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
    context.sockets.push(sock);
    await connectNode(sock, node);
  }
  return node;
};

const makeNode = () => ({
  _id:    new mongoose.Types.ObjectId(),
  region: REGION,
  countryCode: 'PK',
  countryName: REGION,
  egressVerified: true,
  egressCountryCode: 'PK',
  egressCountryName: REGION,
  egressDetectionMethod: 'backend_http_egress',
  egressDetectedAt: new Date(),
  egressExpiresAt: new Date(Date.now() + 600_000),
});

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const model of [ContentChangeMonitor, ContentChangeRun, CreditTransaction]) await model.init();
});

afterEach(async () => {
  for (const context of contexts.splice(0)) {
    for (const sock of context.sockets) {
      await disconnectNode(sock, 'test_cleanup');
    }
    const taskIds = [
      ...context.tasks.map(t => t._id),
      ...await TestingTask.find({ clientId: context.user._id }).distinct('_id'),
    ];
    const monitorIds = context.monitors.map(m => m._id);
    await ContentChangeRun.deleteMany({ monitorId: { $in: monitorIds } });
    await TestingTask.deleteMany({ _id: { $in: taskIds } });
    await ContentChangeMonitor.deleteMany({ _id: { $in: monitorIds } });
    await NodeDevice.deleteMany({ _id: { $in: context.nodes } });
    await CreditTransaction.deleteMany({ userId: context.user._id });
    await Wallet.deleteMany({ userId: context.user._id });
    await User.deleteMany({ _id: { $in: [context.user._id, ...context.nodeUsers] } });
  }
  mocks.ccmEnabled  = true;
  mocks.pdfEnabled  = true;
  mocks.targetCheck.mockReset().mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
  mocks.price.mockReset().mockResolvedValue({ quote: { totalCredits: 10, executionLimit: 1, version: 'test' } });
});

afterAll(async () => { await mongoose.disconnect(); });

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Phase 14A — Content Change Monitor', () => {

  // ── Hashing ────────────────────────────────────────────────────────────────

  it('computes SHA-256 content hashes deterministically and detects any byte change', () => {
    const h1 = hashContent(CONTENT_V1);
    const h2 = hashContent(CONTENT_V2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h2).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).not.toBe(h2);
    // Deterministic
    expect(hashContent(CONTENT_V1)).toBe(h1);
    // Empty/null safety
    expect(hashContent('')).toMatch(/^[a-f0-9]{64}$/);
    expect(hashContent(null)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashContent('')).toBe(hashContent(null));
  });

  // ── Input validation ───────────────────────────────────────────────────────

  it('validates URL format, region, interval, runs and budget bounds', () => {
    expect(validateContentChangeMonitorSubmission(baseInput()).targetRegion).toBe('Pakistan');
    expect(validateContentChangeMonitorSubmission(baseInput({ targetRegion: 'DE' })).targetRegion).toBe('Germany');
    const invalids = [
      baseInput({ targetUrl: 'http://example.com' }),
      baseInput({ targetUrl: 'https://example.com:8443' }),
      baseInput({ targetUrl: 'https://user:pass@example.com' }),
      baseInput({ targetUrl: 'https://example.com/#anchor' }),
      baseInput({ targetRegion: 'Mars' }),
      baseInput({ intervalMinutes: 4 }),
      baseInput({ intervalMinutes: 1441 }),
      baseInput({ maxRuns: 0 }),
      baseInput({ maxRuns: 501 }),
      baseInput({ creditBudget: 0 }),
      baseInput({ extra: 'field' }),
    ];
    for (const invalid of invalids) {
      expect(() => validateContentChangeMonitorSubmission(invalid)).toThrow();
    }
  });

  // ── Feature flag gate ──────────────────────────────────────────────────────

  it('throws SERVICE_UNAVAILABLE and blocks scheduler when contentChangeMonitor flag is off', async () => {
    mocks.ccmEnabled = false;
    expect(() => ensureContentChangeMonitorEnabled()).toThrow(/unavailable/i);
    expect(await runContentChangeSchedulerTick()).toEqual({ scheduled: 0, enqueued: 0 });
    mocks.ccmEnabled = true;
  });

  it('blocks scheduler when publicDataFetch flag is off even if contentChangeMonitor is on', async () => {
    mocks.pdfEnabled = false;
    expect(isContentChangeMonitorExecutable()).toBe(false);
    expect(await runContentChangeSchedulerTick()).toEqual({ scheduled: 0, enqueued: 0 });
    mocks.pdfEnabled = true;
  });

  // ── SSRF delegation ────────────────────────────────────────────────────────

  it('delegates SSRF/DNS validation via validateTarget with allowedPorts: [443]', async () => {
    await validateContentChangeMonitorTarget(BASE_URL);
    expect(mocks.targetCheck).toHaveBeenCalledWith(BASE_URL, { allowedPorts: [443] });
    mocks.targetCheck.mockResolvedValueOnce({ valid: false, reason: 'private address' });
    await expect(validateContentChangeMonitorTarget(BASE_URL)).rejects.toMatchObject({ code: 'TARGET_REJECTED' });
  });

  // ── Budget reservation and idempotency ─────────────────────────────────────

  it('reserves the approved budget once and enforces idempotency key binding', async () => {
    const ctx = await newClient();
    const { user, wallet, monitors } = ctx;

    // Budget must cover at least one run
    await expect(createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 1, creditBudget: 20 }),
      idempotencyKey: 'ccm-idem-key-001',
    })).rejects.toThrow(/cannot exceed the maximum run cost/i);

    // Correct — budget exactly covers one run (perRunCredits = 10)
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 1, creditBudget: 10 }),
      idempotencyKey: 'ccm-idem-key-001',
    });
    const monitorId = created.monitor._id;
    monitors.push({ _id: monitorId });
    expect(created.pricePerRunCredits).toBe(10);
    expect((await Wallet.findById(wallet._id)).balance).toBe(190);

    // Idempotent retry must return the same monitor without double-billing
    const retry = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 1, creditBudget: 10 }),
      idempotencyKey: 'ccm-idem-key-001',
    });
    expect(String(retry.monitor._id)).toBe(String(monitorId));
    expect((await Wallet.findById(wallet._id)).balance).toBe(190);
    expect(await CreditTransaction.countDocuments({ userId: user._id, type: 'debit', idempotencyKey: `ccm-reserve:${monitorId}` })).toBe(1);

    // Conflicting payload on same key must be rejected (with UAE also live)
    await attachVerifiedNode(ctx, { countryCode: 'AE', countryName: 'United Arab Emirates' });
    await expect(createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 1, creditBudget: 10, targetRegion: 'UAE' }),
      idempotencyKey: 'ccm-idem-key-001',
    })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
  });

  // ── Atomic single-claim scheduling ─────────────────────────────────────────

  it('creates at most one task per monitor interval under concurrent scheduling', async () => {
    const { user, monitors, tasks } = await newClient();
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 2, creditBudget: 20 }),
      idempotencyKey: 'ccm-sched-race-01',
    });
    const monitorId = new mongoose.Types.ObjectId(created.monitor._id);
    monitors.push({ _id: monitorId });
    const now = new Date();
    const [first, second] = await Promise.all([
      scheduleNextContentChangeRun(monitorId, now),
      scheduleNextContentChangeRun(monitorId, now),
    ]);
    const scheduled = [first, second].filter(Boolean);
    expect(scheduled).toHaveLength(1);
    const { task, run } = scheduled[0];
    tasks.push(task);
    expect(task.serviceType).toBe('PUBLIC_DATA_FETCH');
    expect(task.method).toBe('GET');
    expect(task.executionLimit).toBe(1);
    expect(String(task.contentChangeMonitorId)).toBe(String(monitorId));
    expect(await TestingTask.countDocuments({ contentChangeMonitorId: monitorId })).toBe(1);
    expect(await ContentChangeRun.countDocuments({ monitorId })).toBe(1);
    expect(run.status).toBe('queued');
  });

  // ── First observation (baseline) ──────────────────────────────────────────

  it('establishes a SHA-256 baseline on the first valid HTTP response', async () => {
    const { user, monitors, tasks } = await newClient();
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 2, creditBudget: 20 }),
      idempotencyKey: 'ccm-baseline-01',
    });
    const monitorId = new mongoose.Types.ObjectId(created.monitor._id);
    monitors.push({ _id: monitorId });

    const { task, run } = await scheduleNextContentChangeRun(monitorId, new Date());
    tasks.push(task);
    const node = makeNode();
    await runTransaction(session =>
      settleContentChangeRun({ task, node, payload: makePayload({ content: CONTENT_V1 }), session })
    );

    const storedRun     = await ContentChangeRun.findById(run._id);
    const storedMonitor = await ContentChangeMonitor.findById(monitorId);
    expect(storedRun.status).toBe('first_observation');
    expect(storedRun.contentHash).toBe(hashContent(CONTENT_V1));
    expect(storedRun.comparedAgainstHash).toBeNull();
    expect(storedMonitor.baselineContentHash).toBe(hashContent(CONTENT_V1));
    expect(storedMonitor.changeStatus).toBe('no_change');
    expect(storedMonitor.totalChanges).toBe(0);
    expect(storedMonitor.completedRuns).toBe(1);
    expect(storedMonitor.spentCredits).toBe(10);
  });

  // ── No-change detection ───────────────────────────────────────────────────

  it('records no_change when consecutive responses have the same SHA-256 hash', async () => {
    const { user, monitors, tasks } = await newClient();
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 3, creditBudget: 30 }),
      idempotencyKey: 'ccm-nochange-01',
    });
    const monitorId = new mongoose.Types.ObjectId(created.monitor._id);
    monitors.push({ _id: monitorId });
    const node = makeNode();

    // Run 1 — baseline
    const r1 = await scheduleNextContentChangeRun(monitorId, new Date());
    tasks.push(r1.task);
    await runTransaction(session =>
      settleContentChangeRun({ task: r1.task, node, payload: makePayload({ content: CONTENT_V1 }), session })
    );

    // Run 2 — same content (advance time past the interval)
    const r2 = await scheduleNextContentChangeRun(monitorId, new Date(Date.now() + 10 * 60_000));
    tasks.push(r2.task);
    await runTransaction(session =>
      settleContentChangeRun({ task: r2.task, node, payload: makePayload({ content: CONTENT_V1 }), session })
    );

    const storedRun2 = await ContentChangeRun.findById(r2.run._id);
    expect(storedRun2.status).toBe('no_change');
    expect(storedRun2.comparedAgainstHash).toBe(hashContent(CONTENT_V1));
    const storedMonitor = await ContentChangeMonitor.findById(monitorId);
    expect(storedMonitor.changeStatus).toBe('no_change');
    expect(storedMonitor.totalChanges).toBe(0);
  });

  // ── Change detection ──────────────────────────────────────────────────────

  it('records changed when the SHA-256 hash differs from the baseline', async () => {
    const { user, monitors, tasks } = await newClient();
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 3, creditBudget: 30 }),
      idempotencyKey: 'ccm-change-01',
    });
    const monitorId = new mongoose.Types.ObjectId(created.monitor._id);
    monitors.push({ _id: monitorId });
    const node = makeNode();

    // Run 1 — baseline
    const r1 = await scheduleNextContentChangeRun(monitorId, new Date());
    tasks.push(r1.task);
    await runTransaction(session =>
      settleContentChangeRun({ task: r1.task, node, payload: makePayload({ content: CONTENT_V1 }), session })
    );

    // Run 2 — different content (advance time past the interval)
    const r2 = await scheduleNextContentChangeRun(monitorId, new Date(Date.now() + 10 * 60_000));
    tasks.push(r2.task);
    await runTransaction(session =>
      settleContentChangeRun({ task: r2.task, node, payload: makePayload({ content: CONTENT_V2 }), session })
    );

    const storedRun2    = await ContentChangeRun.findById(r2.run._id);
    const storedMonitor = await ContentChangeMonitor.findById(monitorId);
    expect(storedRun2.status).toBe('changed');
    expect(storedRun2.contentHash).toBe(hashContent(CONTENT_V2));
    expect(storedRun2.comparedAgainstHash).toBe(hashContent(CONTENT_V1));
    expect(storedMonitor.changeStatus).toBe('changed');
    expect(storedMonitor.totalChanges).toBe(1);
    expect(storedMonitor.lastContentHash).toBe(hashContent(CONTENT_V2));
    // Baseline remains anchored to the first observation
    expect(storedMonitor.baselineContentHash).toBe(hashContent(CONTENT_V1));
  });

  // ── Failed fetch: does NOT affect baseline ────────────────────────────────

  it('records a failed run separately without touching the baseline or changeStatus', async () => {
    const { user, wallet, monitors, tasks } = await newClient();
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 3, creditBudget: 30 }),
      idempotencyKey: 'ccm-fail-01',
    });
    const monitorId = new mongoose.Types.ObjectId(created.monitor._id);
    monitors.push({ _id: monitorId });
    const node = makeNode();

    // Run 1 — baseline established
    const r1 = await scheduleNextContentChangeRun(monitorId, new Date());
    tasks.push(r1.task);
    await runTransaction(session =>
      settleContentChangeRun({ task: r1.task, node, payload: makePayload({ content: CONTENT_V1 }), session })
    );

    // Run 2 — HTTP 503 failure (advance time past the interval)
    const r2 = await scheduleNextContentChangeRun(monitorId, new Date(Date.now() + 10 * 60_000));
    tasks.push(r2.task);
    await runTransaction(session =>
      settleContentChangeRun({ task: r2.task, node, payload: makeFailPayload(503), session })
    );

    const storedRun2    = await ContentChangeRun.findById(r2.run._id);
    const storedMonitor = await ContentChangeMonitor.findById(monitorId);

    // Failed run outcome
    expect(storedRun2.status).toBe('failed');
    expect(storedRun2.contentHash).toBeNull();
    expect(storedRun2.comparedAgainstHash).toBeNull();

    // Baseline and change status must remain completely untouched
    expect(storedMonitor.baselineContentHash).toBe(hashContent(CONTENT_V1));
    expect(storedMonitor.changeStatus).toBe('no_change');
    expect(storedMonitor.totalChanges).toBe(0);
    expect(storedMonitor.failedRuns).toBe(1);

    // Credits for the failed run are returned to the budget.
    // budget=30, run1 cost=10 (spent), run2 failed → 10 returned → available = 30 - 10 = 20
    expect(storedMonitor.availableCredits).toBe(20);
    expect(storedMonitor.spentCredits).toBe(10);
    expect(storedMonitor.status).toBe('active');

    // Wallet balance is unchanged by a failed run (credit still in monitor budget)
    expect((await Wallet.findById(wallet._id)).balance).toBe(170);
  });

  it('records a worker-side failure via failContentChangeRun without updating baseline', async () => {
    const { user, monitors, tasks } = await newClient();
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 2, creditBudget: 20 }),
      idempotencyKey: 'ccm-workerfail-01',
    });
    const monitorId = new mongoose.Types.ObjectId(created.monitor._id);
    monitors.push({ _id: monitorId });

    const scheduled = await scheduleNextContentChangeRun(monitorId, new Date());
    tasks.push(scheduled.task);
    await runTransaction(session =>
      failContentChangeRun({ task: scheduled.task, reason: 'Node disconnected', session })
    );

    const result = await getContentChangeMonitor({ monitorId, clientId: user._id });
    expect(result.summary).toMatchObject({ measuredChecks: 0, failedExecutions: 1, totalChanges: 0 });
    expect(result.runs[0]).toMatchObject({ status: 'failed', errorReason: 'Node disconnected' });
    expect(result.monitor.baselineContentHash).toBeNull();
    expect(result.monitor.changeStatus).toBeNull();
    expect(result.monitor.status).toBe('active');
  });

  // ── Cancellation ──────────────────────────────────────────────────────────

  it('cancels queued tasks, refunds unused budget exactly once and is idempotent', async () => {
    const { user, wallet, monitors, tasks } = await newClient();
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 2, creditBudget: 20 }),
      idempotencyKey: 'ccm-cancel-01',
    });
    const monitorId = new mongoose.Types.ObjectId(created.monitor._id);
    monitors.push({ _id: monitorId });

    const scheduled = await scheduleNextContentChangeRun(monitorId, new Date());
    tasks.push(scheduled.task);

    const cancelled = await cancelContentChangeMonitor({ monitorId, clientId: user._id });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.monitor.status).toBe('cancelled');
    expect((await TestingTask.findById(scheduled.task._id)).status).toBe('cancelled');
    expect((await ContentChangeRun.findById(scheduled.run._id)).status).toBe('cancelled');
    expect((await Wallet.findById(wallet._id)).balance).toBe(200);

    // Second cancel — idempotent (no double refund)
    await cancelContentChangeMonitor({ monitorId, clientId: user._id });
    expect((await Wallet.findById(wallet._id)).balance).toBe(200);
    expect(await CreditTransaction.countDocuments({
      userId: user._id,
      idempotencyKey: { $regex: `^ccm-refund:${monitorId}:` },
    })).toBe(1);
  });

  // ── Ownership isolation ───────────────────────────────────────────────────

  it('returns null for a monitor queried by a different clientId', async () => {
    const ctx1 = await newClient();
    const ctx2 = await newClient();
    const created = await createContentChangeMonitor({
      clientId: ctx1.user._id,
      input: baseInput({ maxRuns: 1, creditBudget: 10 }),
      idempotencyKey: 'ccm-ownership-01',
    });
    ctx1.monitors.push({ _id: created.monitor._id });
    expect(await getContentChangeMonitor({
      monitorId: created.monitor._id, clientId: ctx2.user._id,
    })).toBeNull();
  });

  // ── List API ──────────────────────────────────────────────────────────────

  it('lists only monitors owned by the authenticated client', async () => {
    const ctx1 = await newClient();
    const ctx2 = await newClient();
    const m1 = await createContentChangeMonitor({
      clientId: ctx1.user._id,
      input: baseInput({ maxRuns: 1, creditBudget: 10 }),
      idempotencyKey: 'ccm-list-01',
    });
    ctx1.monitors.push({ _id: m1.monitor._id });

    const list1 = await listContentChangeMonitors({ clientId: ctx1.user._id });
    const list2 = await listContentChangeMonitors({ clientId: ctx2.user._id });
    expect(list1).toHaveLength(1);
    expect(list2).toHaveLength(0);
    // clientId must never be exposed in list output
    expect(list1[0].clientId).toBeUndefined();
  });

  // ── Complete lifecycle: credits settled correctly ──────────────────────────

  it('settles credits correctly: run cost spent, no extra transactions', async () => {
    const { user, wallet, monitors, tasks } = await newClient();
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 1, creditBudget: 10 }),
      idempotencyKey: 'ccm-lifecycle-01',
    });
    const monitorId = new mongoose.Types.ObjectId(created.monitor._id);
    monitors.push({ _id: monitorId });
    expect((await Wallet.findById(wallet._id)).balance).toBe(190);

    const { task } = await scheduleNextContentChangeRun(monitorId, new Date());
    tasks.push(task);
    await runTransaction(session =>
      settleContentChangeRun({ task, node: makeNode(), payload: makePayload(), session })
    );

    const m = await ContentChangeMonitor.findById(monitorId);
    expect(m.status).toBe('completed');
    expect(m.spentCredits).toBe(10);
    expect(m.availableCredits).toBe(0);
    expect(m.inFlightCredits).toBe(0);
    // No refund transaction should exist — full budget was spent
    expect(await CreditTransaction.countDocuments({
      userId: user._id, idempotencyKey: { $regex: `^ccm-refund:${monitorId}:` },
    })).toBe(0);
    // Wallet balance stays at 190 (budget was pre-reserved)
    expect((await Wallet.findById(wallet._id)).balance).toBe(190);
  });

  // ── Duplicate settlement guard ─────────────────────────────────────────────

  it('does not settle an already-settled run a second time', async () => {
    const { user, monitors, tasks } = await newClient();
    const created = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ maxRuns: 2, creditBudget: 20 }),
      idempotencyKey: 'ccm-dup-01',
    });
    const monitorId = new mongoose.Types.ObjectId(created.monitor._id);
    monitors.push({ _id: monitorId });

    const { task } = await scheduleNextContentChangeRun(monitorId, new Date());
    tasks.push(task);
    const node = makeNode();
    await runTransaction(session =>
      settleContentChangeRun({ task, node, payload: makePayload(), session })
    );
    // Attempting to re-settle must throw (run is no longer in queued/running state)
    await expect(
      runTransaction(session =>
        settleContentChangeRun({ task, node, payload: makePayload(), session })
      )
    ).rejects.toThrow(/binding/i);
  });

  // ── Live region availability & verified egress enforcement ───────────────────

  it('rejects valid ISO countries without live verified nodes and allows verified dynamic countries', async () => {
    const ctx = await newClient({ withVerifiedNode: false });
    const { user, wallet, monitors } = ctx;

    // Valid ISO country ('France') with 0 verified nodes must fail before wallet debit
    await expect(createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ targetRegion: 'France' }),
      idempotencyKey: 'ccm-no-nodes-01',
    })).rejects.toMatchObject({ status: 400, code: 'REGION_UNAVAILABLE' });
    expect((await Wallet.findById(wallet._id)).balance).toBe(200);

    // Unverified and expired nodes must not make 'Germany' available
    await attachVerifiedNode(ctx, { countryCode: 'DE', countryName: 'Germany', verified: false });
    await attachVerifiedNode(ctx, { countryCode: 'DE', countryName: 'Germany', verified: true, expired: true });
    await expect(createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ targetRegion: 'Germany' }),
      idempotencyKey: 'ccm-unverified-de-01',
    })).rejects.toMatchObject({ status: 400, code: 'REGION_UNAVAILABLE' });

    // Verified active node in 'Canada' dynamically unlocks monitor creation
    await attachVerifiedNode(ctx, { countryCode: 'CA', countryName: 'Canada' });
    const createdCa = await createContentChangeMonitor({
      clientId: user._id,
      input: baseInput({ targetRegion: 'CA' }),
      idempotencyKey: 'ccm-verified-ca-01',
    });
    monitors.push({ _id: createdCa.monitor._id });
    expect(createdCa.monitor.targetRegion).toBe('Canada');
  });
});
