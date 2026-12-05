import { percentile } from './resultEvidenceService.js';
/**
 * contentChangeMonitorService.js — Phase 14A
 *
 * Backend foundation for monitoring changes in public website content.
 *
 * Design principles:
 * - Never fetches client targets on the backend. All fetches are executed
 *   exclusively via the existing Android WebRTC/VpnService pipeline through
 *   the PUBLIC_DATA_FETCH authorized GET executor.
 * - Content comparison uses SHA-256 over the raw response body string, so
 *   even a single character difference triggers a "changed" classification.
 * - Failures (HTTP errors, transport failures) are kept completely separate
 *   from content change detection. A failed run does NOT update the baseline
 *   or changeStatus of the parent monitor.
 * - Exactly-once settlement is enforced through atomic MongoDB transactions
 *   and run sequence index constraints.
 * - All SSRF, DNS-rebinding, redirect, identity, data-size, credential and
 *   ownership protections from PUBLIC_DATA_FETCH are fully reused.
 */

import mongoose from 'mongoose';
import crypto from 'crypto';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import TestingTask from '../models/TestingTask.js';
import Wallet from '../models/Wallet.js';
import User from '../models/User.js';
import { deductCredits, refundCredits } from './walletService.js';
import { estimateTaskPrice } from './pricingService.js';
import { validateTarget } from './targetValidationService.js';
import { resolveSupportedCountry } from './geoIpService.js';
import { ensureRegionAvailable } from './regionAvailabilityService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import config from '../config/env.js';
import { PUBLIC_DATA_FETCH_MAX_BYTES } from './publicDataFetchService.js';

// ─── Constants ────────────────────────────────────────────────────────────────

export const CONTENT_CHANGE_MONITOR = 'CONTENT_CHANGE_MONITOR';
export const CONTENT_CHANGE_MONITOR_VERSION = 1;

export const CONTENT_CHANGE_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  maxRuns: 500,
  maxBudgetCredits: 50000,
  maxHistory: 500,
  /** Mirror the PUBLIC_DATA_FETCH 1 MiB body limit. */
  maxResponseBytes: PUBLIC_DATA_FETCH_MAX_BYTES,
});

// ─── Internal helpers ─────────────────────────────────────────────────────────

const fail = (message, status = 400, code = 'INVALID_CONTENT_CHANGE_MONITOR') =>
  Object.assign(new Error(message), { status, code });

const safeError = value =>
  String(value || 'Execution did not complete').slice(0, 1000)
    .replace(/([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+/gi, '$1[redacted]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');

/**
 * Compute a SHA-256 hex digest of the raw response content string.
 * Using the same encoding as the PUBLIC_DATA_FETCH schema (UTF-8 string).
 */
export const hashContent = content =>
  crypto.createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex');

// ─── Feature gate ─────────────────────────────────────────────────────────────

export const ensureContentChangeMonitorEnabled = () => {
  if (config.contentChangeMonitorEnabled !== true) {
    throw fail('Content change monitoring is unavailable', 404, 'SERVICE_UNAVAILABLE');
  }
};

/**
 * Returns true only when BOTH the content change monitor service AND the
 * underlying PUBLIC_DATA_FETCH service are enabled. Scheduled execution
 * must be disabled when either flag is off.
 */
export const isContentChangeMonitorExecutable = () =>
  config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled === true;

// ─── Input validation ─────────────────────────────────────────────────────────

const ALLOWED_SUBMISSION_FIELDS = new Set([
  'targetUrl', 'targetRegion', 'intervalMinutes', 'maxRuns', 'creditBudget',
]);

export const validateContentChangeMonitorSubmission = input => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw fail('Invalid monitor request body');
  }
  if (Object.keys(input).some(key => !ALLOWED_SUBMISSION_FIELDS.has(key))) {
    throw fail('Unknown monitor request fields are not permitted');
  }
  const { targetUrl, targetRegion, intervalMinutes, maxRuns, creditBudget } = input;

  if (typeof targetUrl !== 'string' || !targetUrl.trim() || targetUrl.length > 2048) {
    throw fail('Target URL is required and must not exceed 2048 characters');
  }
  let parsed;
  try { parsed = new URL(targetUrl); } catch { throw fail('Target URL is malformed'); }
  if (
    parsed.protocol !== 'https:' ||
    (parsed.port && parsed.port !== '443') ||
    parsed.username || parsed.password || parsed.hash
  ) {
    throw fail('Monitor targets must be public HTTPS URLs on port 443 without credentials or fragments');
  }

  if (typeof targetRegion !== 'string' || !targetRegion.trim() || targetRegion.trim().length > 80) {
    throw fail('Target region must be between 1 and 80 characters');
  }
  const country = resolveSupportedCountry(targetRegion);
  if (!country) throw fail('Target region is not supported');
  const region = country.countryName;

  if (
    !Number.isInteger(intervalMinutes) ||
    intervalMinutes < CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes ||
    intervalMinutes > CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes
  ) {
    throw fail(`Monitoring interval must be between ${CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes} and ${CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes} minutes`);
  }
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > CONTENT_CHANGE_MONITOR_LIMITS.maxRuns) {
    throw fail(`Maximum runs must be between 1 and ${CONTENT_CHANGE_MONITOR_LIMITS.maxRuns}`);
  }
  if (
    !Number.isInteger(creditBudget) ||
    creditBudget < 1 ||
    creditBudget > CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits
  ) {
    throw fail(`Credit budget must be between 1 and ${CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits}`);
  }
  return { targetUrl: parsed.toString(), targetRegion: region, intervalMinutes, maxRuns, creditBudget };
};

export const validateContentChangeMonitorTarget = async targetUrl => {
  const result = await validateTarget(targetUrl, { allowedPorts: [443] });
  if (!result.valid) throw fail(`Target rejected: ${result.reason}`, 400, 'TARGET_REJECTED');
  return result;
};

// ─── Public shape ─────────────────────────────────────────────────────────────

const publicMonitor = monitor => {
  const value = monitor.toObject ? monitor.toObject() : { ...monitor };
  delete value.__v;
  delete value.clientId;
  return value;
};

// ─── Credit accounting helpers ────────────────────────────────────────────────

const refundAvailableCredits = async (monitor, session, { amount = monitor.availableCredits, keySuffix = 'close' } = {}) => {
  if (!Number.isInteger(amount) || amount <= 0) return 0;
  monitor.availableCredits -= amount;
  monitor.refundedCredits += amount;
  await monitor.save({ session });
  await refundCredits({
    userId: monitor.clientId, taskId: monitor._id, amount,
    description: 'Unused content change monitor credits returned',
    idempotencyKey: `ccm-refund:${monitor._id}:${keySuffix}:${monitor.refundedCredits}`,
    session,
  });
  return amount;
};

const maybeFinishMonitor = async (monitor, session) => {
  if (monitor.status === 'active' && monitor.inFlightRuns === 0) {
    if (monitor.scheduledRuns >= monitor.maxRuns) {
      monitor.status = 'completed';
      monitor.nextRunAt = null;
      monitor.terminalAt = new Date();
    } else if (monitor.availableCredits < monitor.perRunCredits) {
      monitor.status = 'budget_exhausted';
      monitor.nextRunAt = null;
      monitor.terminalAt = new Date();
    }
  }
  if (!['active', 'paused'].includes(monitor.status) && monitor.inFlightRuns === 0 && monitor.availableCredits > 0) {
    await refundAvailableCredits(monitor, session, { keySuffix: monitor.status });
  } else {
    await monitor.save({ session });
  }
};

// ─── Monitor lifecycle ────────────────────────────────────────────────────────

/**
 * Create a new content change monitor.
 * Validates the target, calculates per-run cost, reserves the full credit
 * budget atomically, and schedules the first run immediately.
 */
export const createContentChangeMonitor = async ({ clientId, input, idempotencyKey, now = new Date() }) => {
  ensureContentChangeMonitorEnabled();
  if (!isContentChangeMonitorExecutable()) {
    throw fail('Content change monitoring requires public data fetch to be enabled', 404, 'SERVICE_UNAVAILABLE');
  }
  const submission = validateContentChangeMonitorSubmission(input);

  if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{8,100}$/.test(idempotencyKey)) {
    throw fail('An Idempotency-Key header with 8 to 100 safe characters is required');
  }
  const requestHash = crypto.createHash('sha256').update(JSON.stringify(submission)).digest('hex');
  await validateContentChangeMonitorTarget(submission.targetUrl);
  await ensureRegionAvailable(submission.targetRegion);

  const pricing = await estimateTaskPrice({ targetRegion: submission.targetRegion, executionLimit: 1 });
  const perRunCredits = pricing.quote.totalCredits;

  if (submission.creditBudget < perRunCredits) {
    throw fail(`Credit budget must cover at least one run (${perRunCredits} credits)`);
  }
  if (submission.creditBudget > perRunCredits * submission.maxRuns) {
    throw fail(`Credit budget cannot exceed the maximum run cost of ${perRunCredits * submission.maxRuns} credits`);
  }
  if (submission.creditBudget > CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits) {
    throw fail('Credit budget exceeds the service limit');
  }

  const monitorId = new mongoose.Types.ObjectId();

  const create = () => runTransaction(async session => {
    const prior = await ContentChangeMonitor.findOne({ clientId, clientRequestKey: idempotencyKey }).session(session);
    if (prior) {
      if (prior.requestHash !== requestHash) {
        throw fail('Idempotency-Key was already used for a different monitor request', 409, 'IDEMPOTENCY_CONFLICT');
      }
      return prior;
    }
    const owner = await User.findOne({
      _id: clientId, status: 'active', isVerified: true,
      role: { $in: ['platform_client', 'both'] },
    }).session(session);
    if (!owner) throw fail('Account cannot create monitors', 403, 'ACCOUNT_NOT_AUTHORIZED');

    const wallet = await Wallet.findOne({ userId: clientId }).session(session);
    if (!wallet || wallet.balance < submission.creditBudget) {
      throw fail('Insufficient credits for the approved monitor budget', 400, 'INSUFFICIENT_CREDITS');
    }
    const [created] = await ContentChangeMonitor.create([{
      _id: monitorId,
      clientId,
      clientRequestKey: idempotencyKey,
      requestHash,
      ...submission,
      perRunCredits,
      availableCredits: submission.creditBudget,
      inFlightCredits: 0,
      spentCredits: 0,
      refundedCredits: 0,
      scheduledRuns: 0,
      inFlightRuns: 0,
      completedRuns: 0,
      failedRuns: 0,
      pricingSnapshot: pricing.quote,
      status: 'active',
      nextRunAt: now,
    }], { session });
    await deductCredits({
      userId: clientId, taskId: monitorId, amount: submission.creditBudget,
      description: `Content change monitor budget reserved (${submission.maxRuns} maximum runs)`,
      idempotencyKey: `ccm-reserve:${monitorId}`,
      session,
    });
    return created;
  });

  let monitor;
  try { monitor = await create(); }
  catch (error) {
    if (error.code === 11000 || error.status === 409) {
      const prior = await ContentChangeMonitor.findOne({ clientId, clientRequestKey: idempotencyKey });
      if (prior?.requestHash === requestHash) monitor = prior;
      else if (prior) throw fail('Idempotency-Key was already used for a different monitor request', 409, 'IDEMPOTENCY_CONFLICT');
      else throw error;
    } else throw error;
  }
  return { monitor: publicMonitor(monitor), pricePerRunCredits: monitor.perRunCredits };
};

/**
 * Atomically claim one slot for the next scheduled run.
 * Creates a PUBLIC_DATA_FETCH-typed TestingTask and a ContentChangeRun
 * record in the same transaction.
 */
export const scheduleNextContentChangeRun = async (monitorId, now = new Date()) => {
  ensureContentChangeMonitorEnabled();
  const taskId = new mongoose.Types.ObjectId();
  return runTransaction(async session => {
    const candidate = await ContentChangeMonitor.findOne({
      _id: monitorId,
      status: 'active',
      nextRunAt: { $lte: now },
      inFlightRuns: 0,
      $expr: {
        $and: [
          { $lt: ['$scheduledRuns', '$maxRuns'] },
          { $gte: ['$availableCredits', '$perRunCredits'] },
        ]
      },
    }).session(session);
    if (!candidate) {
      // If budget is gone while runs remain, transition to budget_exhausted.
      const exhausted = await ContentChangeMonitor.findOneAndUpdate({
        _id: monitorId, status: 'active', nextRunAt: { $lte: now }, inFlightRuns: 0,
        $expr: {
          $and: [
            { $lt: ['$scheduledRuns', '$maxRuns'] },
            { $lt: ['$availableCredits', '$perRunCredits'] },
          ]
        },
      }, { $set: { status: 'budget_exhausted', nextRunAt: null, terminalAt: now } }, { new: true, session });
      if (exhausted?.availableCredits > 0) {
        await refundAvailableCredits(exhausted, session, { keySuffix: 'budget-exhausted' });
      }
      return null;
    }

    // Conditional write – guards against concurrent scheduler instances.
    const monitor = await ContentChangeMonitor.findOneAndUpdate({
      _id: candidate._id,
      status: 'active',
      scheduledRuns: candidate.scheduledRuns,
      availableCredits: { $gte: candidate.perRunCredits },
      inFlightRuns: 0,
      nextRunAt: { $lte: now },
    }, {
      $inc: {
        scheduledRuns: 1,
        inFlightRuns: 1,
        inFlightCredits: candidate.perRunCredits,
        availableCredits: -candidate.perRunCredits,
      },
      $set: {
        nextRunAt: new Date(+now + candidate.intervalMinutes * 60_000),
        lastRunAt: now,
      },
    }, { new: true, session });
    if (!monitor) return null;

    const sequence = monitor.scheduledRuns;
    const costCredits = candidate.perRunCredits;

    // Create a PUBLIC_DATA_FETCH task — execution is always through the
    // Android WebRTC/VpnService pipeline, never directly from the backend.
    const [task] = await TestingTask.create([{
      _id: taskId,
      clientId: monitor.clientId,
      targetUrl: monitor.targetUrl,
      method: 'GET',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: monitor.targetRegion,
      executionLimit: 1,
      estimatedCost: costCredits,
      pricingSnapshot: monitor.pricingSnapshot,
      status: 'pending',
      contentChangeMonitorId: monitor._id,
      contentChangeRunCost: costCredits,
    }], { session });

    const [run] = await ContentChangeRun.create([{
      monitorId: monitor._id,
      sequence,
      taskId: task._id,
      region: monitor.targetRegion,
      costCredits,
      scheduledAt: now,
      status: 'queued',
    }], { session });

    task.contentChangeRunId = run._id;
    await task.save({ session });
    return { task, run };
  });
};

export const markContentChangeRunStarted = async (task, now = new Date()) => {
  if (!task?.contentChangeRunId) return false;
  const result = await ContentChangeRun.updateOne(
    { _id: task.contentChangeRunId, taskId: task._id, status: 'queued' },
    { $set: { status: 'running', startedAt: now } }
  );
  return result.modifiedCount === 1;
};

// ─── Settlement ────────────────────────────────────────────────────────────────

/**
 * Settle a completed content change run.
 *
 * The settlement logic separates three clearly distinct outcomes:
 *
 * 1. FAILED (transport / HTTP error)
 *    - No content hash is computed.
 *    - Baseline and changeStatus are untouched.
 *    - Reserved credits are returned to availableCredits (if monitor still active).
 *
 * 2. FIRST OBSERVATION (first valid HTTP response)
 *    - SHA-256 is computed and stored as the baseline.
 *    - changeStatus remains null → 'no_change' equivalent.
 *    - Credits are spent.
 *
 * 3. SUBSEQUENT OBSERVATION (second+ valid HTTP response)
 *    - SHA-256 is compared against the stored baseline.
 *    - Monitor changeStatus and totalChanges are updated accordingly.
 *    - Credits are spent.
 */
export const settleContentChangeRun = async ({ task, node, payload, session }) => {
  if (!task.contentChangeRunId) return null;

  const run = await ContentChangeRun.findOne({
    _id: task.contentChangeRunId,
    taskId: task._id,
    monitorId: task.contentChangeMonitorId,
    status: { $in: ['queued', 'running'] },
  }).session(session);

  const monitor = await ContentChangeMonitor.findOne({
    _id: task.contentChangeMonitorId,
    clientId: task.clientId,
  }).session(session);

  if (!run || !monitor || monitor.inFlightRuns < 1 || monitor.inFlightCredits < run.costCredits) {
    throw fail('Monitor run binding or reserved budget is invalid', 409, 'MONITOR_RUN_BINDING');
  }

  const httpStatus = payload.statusCode;
  const hasHttpResp = Number.isInteger(httpStatus) && httpStatus >= 200 && httpStatus <= 299;
  const latency = Number.isFinite(payload.latencyMs) ? payload.latencyMs : null;
  const resultData = payload.resultData || {};
  const rawContent = resultData.content;
  const hasContent = hasHttpResp && typeof rawContent === 'string' && rawContent.length > 0;
  const responseSizeBytes = hasContent && Number.isInteger(resultData.responseSizeBytes)
    ? resultData.responseSizeBytes : null;

  // ── Failure path ───────────────────────────────────────────────────────────
  if (!hasHttpResp || !hasContent) {
    run.status = 'failed';
    run.httpStatus = Number.isInteger(httpStatus) ? httpStatus : null;
    run.responseLatencyMs = latency;
    run.errorReason = safeError(resultData.error || `Non-2xx or empty response (HTTP ${httpStatus ?? 'none'})`);
    run.nodeRegion = node.region || null;
    run.completedAt = new Date();
    await run.save({ session });

    monitor.inFlightRuns -= 1;
    monitor.inFlightCredits -= run.costCredits;
    monitor.failedRuns += 1;
    // Return the reserved credits on failure — content was not observed.
    if (monitor.status === 'active') {
      monitor.availableCredits += run.costCredits;
    } else {
      monitor.refundedCredits += run.costCredits;
      await refundCredits({
        userId: monitor.clientId, taskId: monitor._id, amount: run.costCredits,
        description: 'Unexecuted content change run credits returned',
        idempotencyKey: `ccm-run-refund:${run._id}`,
        session,
      });
    }
    monitor.lastRunAt = run.completedAt;
    await maybeFinishMonitor(monitor, session);
    return run;
  }

  // ── Valid HTTP response path ──────────────────────────────────────────────
  const contentHash = hashContent(rawContent);
  const contentType = typeof resultData.contentType === 'string'
    ? resultData.contentType.slice(0, 100) : null;

  run.httpStatus = httpStatus;
  run.responseLatencyMs = latency;
  run.contentHash = contentHash;
  run.contentType = contentType;
  run.responseSizeBytes = responseSizeBytes;
  run.nodeRegion = node.region || null;
  run.completedAt = new Date();

  const contentPreview = rawContent.slice(0, 2048);

  if (!monitor.baselineContentHash) {
    // First valid observation — establish the baseline.
    run.status = 'first_observation';
    run.contentPreview = contentPreview;
    run.comparedAgainstHash = null;
    monitor.baselineContentHash = contentHash;
    monitor.baselineContentPreview = contentPreview;
    monitor.baselineObservedAt = run.completedAt;
    monitor.lastContentHash = contentHash;
    monitor.lastContentPreview = contentPreview;
    monitor.lastContentType = contentType;
    monitor.changeStatus = 'no_change';
  } else {
    // Compare against the previous valid observation to prevent duplicate consecutive alerts,
    // while keeping baselineContentHash anchored to the initial observation.
    const previousHash = monitor.lastContentHash || monitor.baselineContentHash;
    run.comparedAgainstHash = previousHash;
    run.contentPreview = contentPreview;
    if (contentHash === previousHash) {
      run.status = 'no_change';
    } else {
      run.status = 'changed';
      monitor.totalChanges += 1;
    }
    monitor.changeStatus = contentHash === monitor.baselineContentHash ? 'no_change' : 'changed';
    monitor.lastContentPreview = contentPreview;
    monitor.lastContentHash = contentHash;
    monitor.lastContentType = contentType;
  }
  await run.save({ session });

  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= run.costCredits;
  monitor.completedRuns += 1;
  monitor.spentCredits += run.costCredits;
  monitor.lastRunAt = run.completedAt;
  await maybeFinishMonitor(monitor, session);
  return run;
};

/**
 * Mark a run as failed when the task worker encounters a routing or
 * node assignment error before any settlement payload is available.
 */
export const failContentChangeRun = async ({ task, reason, session }) => {
  if (!task?.contentChangeRunId) return false;
  const run = await ContentChangeRun.findOne({
    _id: task.contentChangeRunId,
    taskId: task._id,
    monitorId: task.contentChangeMonitorId,
    status: { $in: ['queued', 'running'] },
  }).session(session);
  if (!run) return false;

  const monitor = await ContentChangeMonitor.findById(run.monitorId).session(session);
  if (!monitor || monitor.inFlightRuns < 1 || monitor.inFlightCredits < run.costCredits) return false;

  run.status = 'failed';
  run.errorReason = safeError(reason);
  run.completedAt = new Date();
  await run.save({ session });

  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= run.costCredits;
  monitor.failedRuns += 1;
  if (monitor.status === 'active') {
    monitor.availableCredits += run.costCredits;
  } else {
    monitor.refundedCredits += run.costCredits;
    await refundCredits({
      userId: monitor.clientId, taskId: monitor._id, amount: run.costCredits,
      description: 'Unexecuted content change run credits returned',
      idempotencyKey: `ccm-run-refund:${run._id}`,
      session,
    });
  }
  await maybeFinishMonitor(monitor, session);
  return true;
};

// ─── Cancellation ─────────────────────────────────────────────────────────────

export const pauseContentChangeMonitor = async ({ monitorId, clientId, adminOverride = false, now = new Date() }) => {
  if (!adminOverride) ensureContentChangeMonitorEnabled();
  const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
  const monitor = await ContentChangeMonitor.findOne(filter);
  if (!monitor) return null;
  if (monitor.status !== 'active') return { monitor: publicMonitor(monitor), paused: false };
  monitor.status = 'paused';
  monitor.pausedAt = now;
  monitor.nextRunAt = null;
  await monitor.save();
  return { monitor: publicMonitor(monitor), paused: true };
};

export const resumeContentChangeMonitor = async ({ monitorId, clientId, adminOverride = false, now = new Date() }) => {
  if (!adminOverride) {
    ensureContentChangeMonitorEnabled();
    if (!isContentChangeMonitorExecutable()) {
      throw fail('Content change monitoring requires public data fetch to be enabled', 404, 'SERVICE_UNAVAILABLE');
    }
  }
  const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
  const monitor = await ContentChangeMonitor.findOne(filter);
  if (!monitor) return null;
  if (monitor.status !== 'paused') return { monitor: publicMonitor(monitor), resumed: false };
  if (monitor.scheduledRuns >= monitor.maxRuns || monitor.availableCredits < monitor.perRunCredits) {
    throw fail('Monitor has no remaining runs or budget to resume', 409, 'MONITOR_EXHAUSTED');
  }
  monitor.status = 'active';
  monitor.pausedAt = null;
  monitor.nextRunAt = now;
  await monitor.save();
  return { monitor: publicMonitor(monitor), resumed: true };
};

export const cancelContentChangeMonitor = async ({ monitorId, clientId, adminOverride = false }) => {
  return runTransaction(async session => {
    const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
    const monitor = await ContentChangeMonitor.findOne(filter).session(session);
    if (!monitor) return null;
    if (!['active', 'paused'].includes(monitor.status)) return { monitor: publicMonitor(monitor), cancelled: false };

    monitor.status = 'cancelled';
    monitor.nextRunAt = null;
    monitor.terminalAt = new Date();

    const queuedRuns = await ContentChangeRun.find({ monitorId, status: 'queued' }).session(session);
    for (const run of queuedRuns) {
      const task = await TestingTask.findOne({ _id: run.taskId, status: { $in: ['pending', 'assigned'] } }).session(session);
      if (!task) continue;
      task.status = 'cancelled';
      await task.save({ session });
      run.status = 'cancelled';
      run.errorReason = 'Monitor cancelled before dispatch';
      run.completedAt = new Date();
      await run.save({ session });
      monitor.inFlightRuns = Math.max(0, monitor.inFlightRuns - 1);
      monitor.inFlightCredits = Math.max(0, monitor.inFlightCredits - run.costCredits);
      monitor.availableCredits += run.costCredits;
    }
    if (monitor.inFlightRuns === 0 && monitor.availableCredits > 0) {
      await refundAvailableCredits(monitor, session, { keySuffix: 'cancel' });
    } else {
      await monitor.save({ session });
    }
    return { monitor: publicMonitor(monitor), cancelled: true };
  });
};

// ─── Query helpers ────────────────────────────────────────────────────────────

/**
 * Compute a summary over all completed and failed runs.
 * Failed executions are counted separately from content change events.
 */
const changeSummary = runs => {
  const completed = runs.filter(r => ['first_observation', 'no_change', 'changed'].includes(r.status));
  const failed = runs.filter(r => r.status === 'failed');
  const changed = runs.filter(r => r.status === 'changed');
  const latencies = completed.map(r => r.responseLatencyMs).filter(Number.isFinite).sort((a, b) => a - b);

  const bucketMap = new Map();
  for (const run of completed) {
    const date = new Date(run.completedAt || run.scheduledAt);
    const key = date.toISOString().slice(0, 10);
    const bucket = bucketMap.get(key) || {
      date: key, checks: 0, changes: 0, latencyTotalMs: 0, latencySamples: 0,
    };
    bucket.checks += 1;
    if (run.status === 'changed') bucket.changes += 1;
    if (Number.isFinite(run.responseLatencyMs)) {
      bucket.latencyTotalMs += run.responseLatencyMs;
      bucket.latencySamples += 1;
    }
    bucketMap.set(key, bucket);
  }

  const trends = [...bucketMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(bucket => ({
      date: bucket.date,
      checks: bucket.checks,
      changes: bucket.changes,
      averageLatencyMs: bucket.latencySamples
        ? Number((bucket.latencyTotalMs / bucket.latencySamples).toFixed(2))
        : null,
    }));

  return {
    measuredChecks: completed.length,
    failedExecutions: failed.length,
    totalChanges: changed.length,
    averageLatencyMs: latencies.length
      ? Number((latencies.reduce((s, v) => s + v, 0) / latencies.length).toFixed(2))
      : null,
    p50LatencyMs: percentile(latencies, 0.5),
    p95LatencyMs: percentile(latencies, 0.95),
    trends,
  };
};

export const getContentChangeMonitor = async ({ monitorId, clientId, historyLimit = 100, status = null, page = 1 }) => {
  const monitor = await ContentChangeMonitor.findOne({ _id: monitorId, clientId });
  if (!monitor) return null;
  const allRuns = await ContentChangeRun.find({ monitorId }).sort({ sequence: -1 }).limit(CONTENT_CHANGE_MONITOR_LIMITS.maxHistory).lean();
  const filteredRuns = (status && status !== 'all') ? allRuns.filter(r => r.status === String(status)) : allRuns;
  const limit = Math.min(CONTENT_CHANGE_MONITOR_LIMITS.maxHistory, Math.max(1, Number(historyLimit) || 100));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const start = (safePage - 1) * limit;
  return {
    monitor: publicMonitor(monitor),
    summary: changeSummary(allRuns),
    runs: filteredRuns.slice(start, start + limit).map(({ __v, taskId, ...run }) => run),
    pagination: { total: filteredRuns.length, page: safePage, limit, pages: Math.max(1, Math.ceil(filteredRuns.length / limit)) },
  };
};

export const listContentChangeMonitors = async ({ clientId, limit = 100, page = 1, status = null, region = null, q = '' } = {}) => {
  const query = { clientId };
  if (status && status !== 'all') query.status = String(status);
  if (region && region !== 'all') query.targetRegion = String(region);
  if (typeof q === 'string' && q.trim()) {
    const escaped = q.trim().slice(0, 200).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.targetUrl = { $regex: escaped, $options: 'i' };
  }
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const monitors = await ContentChangeMonitor.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .skip((safePage - 1) * safeLimit)
    .limit(safeLimit)
    .lean();
  return monitors.map(monitor => {
    const { __v, clientId: ownerId, ...safe } = monitor;
    return safe;
  });
};

export default {
  CONTENT_CHANGE_MONITOR,
  CONTENT_CHANGE_MONITOR_VERSION,
  CONTENT_CHANGE_MONITOR_LIMITS,
  hashContent,
  ensureContentChangeMonitorEnabled,
  isContentChangeMonitorExecutable,
  validateContentChangeMonitorSubmission,
  validateContentChangeMonitorTarget,
  createContentChangeMonitor,
  scheduleNextContentChangeRun,
  markContentChangeRunStarted,
  settleContentChangeRun,
  failContentChangeRun,
  pauseContentChangeMonitor,
  resumeContentChangeMonitor,
  cancelContentChangeMonitor,
  getContentChangeMonitor,
  listContentChangeMonitors,
};
