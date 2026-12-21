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
import PDFDocument from 'pdfkit';
import ContentChangeProject from '../models/ContentChangeProject.js';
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
import {
  resolveExecutionRegionAndSource,
  resolveScheduledTaskExecution,
} from './unifiedExecutionService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import config from '../config/env.js';
import { isAllowedDevLocalhost } from '../config/localhostDevHelper.js';
import { PUBLIC_DATA_FETCH_MAX_BYTES } from './publicDataFetchService.js';
import { emitUserEvent, notifyAndPush, notifyOnce } from './notificationService.js';
import {
  CONTENT_NORMALIZER_VERSION,
  comparableHash,
  describeChange,
  describeNoise,
  diffLines,
  isMutedChange,
  linesToText,
  pageToLines,
} from './contentDiffEngine.js';
import { describeMonitorFailure } from './monitorFailureReasons.js';
import { isCloudFetchDevAllowedUrl } from './cloudFetchDevAllowlist.js';
import logger from '../lib/logger.js';

// ─── Constants ────────────────────────────────────────────────────────────────

export const CONTENT_CHANGE_MONITOR = 'CONTENT_CHANGE_MONITOR';
export const CONTENT_CHANGE_MONITOR_VERSION = 1;

export const CONTENT_CHANGE_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  maxRuns: 500,
  maxBudgetCredits: 50000,
  maxHistory: 500,
  maxProjectUrls: 10,
  maxProjectRegions: 10,
  /** Mirror the PUBLIC_DATA_FETCH 1 MiB body limit. */
  maxResponseBytes: PUBLIC_DATA_FETCH_MAX_BYTES,
});

export const CONTENT_OBJECTIVE_CATEGORIES = Object.freeze([
  'competitor_pricing',
  'product_launches',
  'product_availability',
  'new_articles',
  'documentation_updates',
  'policy_changes',
  'public_announcements',
  'section_monitoring',
  'general',
]);

const SIGNIFICANCE_RANK = Object.freeze({ low: 1, medium: 2, high: 3, critical: 4 });

const normalizeContentAlertPreferences = (prefs, fallbackCategories = []) => {
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) {
    return {
      notifyOnMeaningfulChange: true,
      alertOnKeywords: true,
      minSignificance: 'low',
      emailEnabled: true,
      cooldownMinutes: 15,
    };
  }
  const minSig = ['low', 'medium', 'high', 'critical'].includes(prefs.minSignificance)
    ? prefs.minSignificance
    : 'low';
  const cooldown = Number.isInteger(prefs.cooldownMinutes)
    ? Math.min(1440, Math.max(0, prefs.cooldownMinutes))
    : 15;
  return {
    notifyOnMeaningfulChange: prefs.notifyOnMeaningfulChange !== false,
    alertOnKeywords: prefs.alertOnKeywords !== false,
    minSignificance: minSig,
    emailEnabled: prefs.emailEnabled !== false,
    cooldownMinutes: cooldown,
    ...(Array.isArray(prefs.alertOnCategories)
      ? { alertOnCategories: prefs.alertOnCategories.map(String).filter((c) => CHANGE_CATEGORIES.includes(c)) }
      : fallbackCategories?.length ? { alertOnCategories: fallbackCategories } : {}),
  };
};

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

export const CHANGE_CATEGORIES = Object.freeze([
  'Pricing',
  'Products',
  'Availability',
  'Policies',
  'Announcements',
  'Public business information',
  'Documentation',
  'Other content',
]);

const sanitizeSectionSelector = (sel) => {
  if (typeof sel !== 'string') return null;
  const trimmed = sel.trim().slice(0, 160);
  if (!trimmed) return null;
  if (!/^[a-zA-Z0-9\s.#_:\-[\]="'(),>+~*]+$/.test(trimmed)) return null;
  if (/(?:script|javascript:|expression)/i.test(trimmed)) return null;
  return trimmed;
};

/**
 * Readable text of a page, one line per visible block. Scripts, ads, navigation, tracking
 * parameters and spacing are left out; prices, dates and product details stay.
 */
export const normalizeComparableText = (raw = '', options = {}) =>
  linesToText(pageToLines(raw, { sectionSelector: sanitizeSectionSelector(options?.sectionSelector) }));

/**
 * Compares two versions of a page. With `literal`, dates and counters count as changes too.
 */
export const classifyContentChange = (previousRaw = '', currentRaw = '', objective = '', options = {}) => {
  const normalize = raw => normalizeComparableText(raw, { sectionSelector: options?.sectionSelector });
  const previous = normalize(previousRaw);
  const current = normalize(currentRaw);
  const hunks = diffLines(previous, current, { literal: options?.literal === true });
  if (!hunks.length) return { ...describeNoise(previous, current), visualOrNoiseOnly: true };
  return {
    ...describeChange(hunks, {
      objective,
      objectiveCategory: options?.objectiveCategory || 'general',
      watchKeywords: (Array.isArray(options?.watchKeywords) ? options.watchKeywords : [])
        .map(keyword => String(keyword || '').trim()).filter(Boolean),
    }),
    visualOrNoiseOnly: false,
  };
};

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
  'objective', 'objectiveCategory', 'alertOnCategories', 'sectionSelector',
  'sensitivity', 'watchKeywords', 'alertPreferences', 'name', 'projectId', 'executionMode',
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
  if (parsed.username || parsed.password || parsed.hash) {
    throw fail('Monitor targets must be URLs without credentials or fragments');
  }
  const devLocalhost = isAllowedDevLocalhost(parsed.hostname) || isCloudFetchDevAllowedUrl(parsed);
  if (!devLocalhost && (parsed.protocol !== 'https:' || (parsed.port && parsed.port !== '443'))) {
    throw fail('Monitor targets must be public HTTPS URLs on port 443 without credentials or fragments');
  }
  if (devLocalhost && !['http:', 'https:'].includes(parsed.protocol)) {
    throw fail('Monitor targets must use http:// or https:// protocol');
  }

  const rawRegionTrimmed = typeof targetRegion === 'string' ? targetRegion.trim() : '';
  if (!rawRegionTrimmed || rawRegionTrimmed.length > 80) {
    throw fail('Target region must be between 1 and 80 characters');
  }
  let region;
  if (rawRegionTrimmed.toLowerCase() === 'cloud') {
    region = 'Cloud';
  } else {
    const country = resolveSupportedCountry(rawRegionTrimmed);
    if (!country) throw fail('Target region is not supported');
    region = country.countryName;
  }
  const cleanExecMode = ['auto', 'cloud', 'node'].includes(String(input.executionMode || 'auto').trim().toLowerCase())
    ? String(input.executionMode || 'auto').trim().toLowerCase()
    : 'auto';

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
  const cleanSelector = input.sectionSelector != null ? sanitizeSectionSelector(input.sectionSelector) : null;
  if (input.sectionSelector && !cleanSelector) {
    throw fail('Section CSS selector contains unsupported characters');
  }
  const cleanObjectiveCategory = CONTENT_OBJECTIVE_CATEGORIES.includes(input.objectiveCategory)
    ? input.objectiveCategory
    : 'general';
  const cleanSensitivity = ['low', 'medium', 'high'].includes(input.sensitivity)
    ? input.sensitivity
    : 'medium';
  const cleanKeywords = Array.isArray(input.watchKeywords)
    ? [...new Set(input.watchKeywords.map((k) => String(k || '').trim().slice(0, 64)).filter(Boolean))].slice(0, 15)
    : [];
  const cleanCategories = Array.isArray(input.alertOnCategories)
    ? input.alertOnCategories.map(String).filter(c => CHANGE_CATEGORIES.includes(c))
    : [];
  if (input.projectId != null && !mongoose.isValidObjectId(input.projectId)) {
    throw fail('Invalid project identifier');
  }
  return {
    targetUrl: parsed.toString(),
    targetRegion: region,
    executionMode: cleanExecMode,
    intervalMinutes,
    maxRuns,
    creditBudget,
    ...(typeof input.name === 'string' && input.name.trim() ? { name: input.name.trim().slice(0, 120) } : {}),
    ...(input.projectId ? { projectId: input.projectId } : {}),
    objectiveCategory: cleanObjectiveCategory,
    ...(cleanSelector ? { sectionSelector: cleanSelector } : {}),
    sensitivity: cleanSensitivity,
    ...(cleanKeywords.length ? { watchKeywords: cleanKeywords } : {}),
    ...(typeof input.objective === 'string' && input.objective.trim() ? { objective: input.objective.trim().slice(0, 500) } : {}),
    ...(cleanCategories.length ? { alertOnCategories: cleanCategories } : {}),
    ...(input.alertPreferences != null ? { alertPreferences: normalizeContentAlertPreferences(input.alertPreferences, cleanCategories) } : {}),
  };
};

export const validateContentChangeMonitorTarget = async targetUrl => {
  const parsed = new URL(targetUrl);
  const devLocalhost = isAllowedDevLocalhost(parsed.hostname) || isCloudFetchDevAllowedUrl(parsed);
  if (isCloudFetchDevAllowedUrl(parsed)) return { valid: true, isLocalhostDevTarget: true };
  const result = await validateTarget(targetUrl, devLocalhost ? {} : { allowedPorts: [443] });
  if (!result.valid) throw fail(`Target rejected: ${result.reason}`, 400, 'TARGET_REJECTED');
  return result;
};

// ─── Public shape ─────────────────────────────────────────────────────────────

const publicMonitor = monitor => {
  const value = monitor.toObject ? monitor.toObject() : { ...monitor };
  delete value.__v;
  delete value.clientId;
  value.lastFailure = value.lastErrorReason
    ? describeMonitorFailure({ failureCategory: value.lastFailureCategory, errorReason: value.lastErrorReason })
    : null;
  return value;
};

const publicRun = ({ __v, taskId, pendingAlert, ...run }) => ({
  ...run,
  sourceLabel: run.observedExitCountryCode === 'CLOUD' || run.region === 'Cloud' ? 'Cloud' : (run.nodeRegion || run.region || null),
  failure: run.status === 'failed'
    ? describeMonitorFailure({ failureCategory: run.failureCategory, errorReason: run.errorReason, httpStatus: run.httpStatus })
    : null,
});

/** Stores why a run failed on the run and its monitor. The page baseline is left untouched. */
const recordRunFailure = ({ run, monitor, reason }) => {
  run.status = 'failed';
  run.errorReason = safeError(reason);
  run.httpStatus ??= Number(/\bHTTP (\d{3})\b/.exec(run.errorReason)?.[1]) || null;
  run.failureCategory = describeMonitorFailure({ errorReason: run.errorReason, httpStatus: run.httpStatus }).code;
  monitor.lastErrorReason = run.errorReason;
  monitor.lastFailureCategory = run.failureCategory;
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
  const resolvedExec = await resolveExecutionRegionAndSource({
    targetRegion: submission.targetRegion,
    executionMode: submission.executionMode,
    serviceType: CONTENT_CHANGE_MONITOR,
  });
  submission.targetRegion = resolvedExec.targetRegion;
  submission.executionMode = resolvedExec.executionMode;

  const pricing = await estimateTaskPrice({
    targetRegion: submission.targetRegion,
    executionLimit: 1,
    executionMode: resolvedExec.executionSource,
  });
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
  const preCandidate = await ContentChangeMonitor.findById(monitorId).select('targetRegion executionMode').lean();
  const resolvedExec = preCandidate
    ? await resolveScheduledTaskExecution({
        targetRegion: preCandidate.targetRegion,
        executionMode: preCandidate.executionMode || 'auto',
        serviceType: CONTENT_CHANGE_MONITOR,
      })
    : { executionSource: 'node', targetRegion: 'Pakistan' };
  const taskId = new mongoose.Types.ObjectId();
  return runTransaction(async session => {
    const candidate = await ContentChangeMonitor.findOne({
      _id: monitorId,
      status: 'active',
      deletedAt: null,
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
      targetRegion: resolvedExec.targetRegion || monitor.targetRegion,
      executionSource: resolvedExec.executionSource,
      requestedExecutionMode: monitor.executionMode || 'auto',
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
      region: resolvedExec.targetRegion || monitor.targetRegion,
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
export const settleContentChangeRun = async ({
  task,
  node,
  payload,
  session,
  emitNotifications = true,
}) => {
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
    run.httpStatus = Number.isInteger(httpStatus) ? httpStatus : null;
    run.responseLatencyMs = latency;
    recordRunFailure({ run, monitor, reason: resultData.error || `Non-2xx or empty response (HTTP ${httpStatus ?? 'none'})` });
    run.nodeRegion = (node?.egressVerified && node.egressCountryName && node.egressCountryName !== 'Unknown')
      ? node.egressCountryName
      : (node?.region || resultData.observedExitCountry || null);
    run.observedExitCountryCode = (node?.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
      ? node.egressCountryCode
      : (resultData.observedExitCountryCode || 'UNKNOWN');
    run.observedConnectionClass = node?.egressConnectionClass && node.egressConnectionClass !== 'unknown'
      ? node.egressConnectionClass
      : (node?.externalVpnDetected ? 'vpn' : (node?.egressVerified ? 'direct' : (resultData.observedConnectionClass || 'unknown')));
    run.observedExternalVpn = Boolean(node?.externalVpnDetected);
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
    run._alertDecision = null;
    return run;
  }

  // ── Valid HTTP response path ──────────────────────────────────────────────
  const contentHash = hashContent(rawContent);
  const normalizedText = normalizeComparableText(rawContent, { sectionSelector: monitor.sectionSelector });
  const normalizedContentHash = comparableHash(normalizedText);
  const contentType = typeof resultData.contentType === 'string'
    ? resultData.contentType.slice(0, 100) : null;

  run.httpStatus = httpStatus;
  run.responseLatencyMs = latency;
  run.contentHash = contentHash;
  run.normalizedContentHash = normalizedContentHash;
  run.contentType = contentType;
  run.responseSizeBytes = responseSizeBytes;
  run.sectionExtracted = Boolean(monitor.sectionSelector);
  run.nodeRegion = (node?.egressVerified && node.egressCountryName && node.egressCountryName !== 'Unknown')
    ? node.egressCountryName
    : (node?.region || resultData.observedExitCountry || null);
  run.observedExitCountryCode = (node?.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
    ? node.egressCountryCode
    : (resultData.observedExitCountryCode || 'UNKNOWN');
  run.observedConnectionClass = node?.egressConnectionClass && node.egressConnectionClass !== 'unknown'
    ? node.egressConnectionClass
    : (node?.externalVpnDetected ? 'vpn' : (node?.egressVerified ? 'direct' : (resultData.observedConnectionClass || 'unknown')));
  run.observedExternalVpn = Boolean(node?.externalVpnDetected);
  run.completedAt = new Date();

  const contentPreview = rawContent.slice(0, 2048);
  const normalizedPreview = normalizedText.slice(0, 8192);
  run.normalizedPreview = normalizedPreview;

  const comparableSnapshots = monitor.normalizerVersion === CONTENT_NORMALIZER_VERSION;
  monitor.normalizerVersion = CONTENT_NORMALIZER_VERSION;
  if (!monitor.baselineContentHash) {
    // First valid observation — establish baseline without reporting a change.
    run.status = 'first_observation';
    run.contentPreview = contentPreview;
    run.comparedAgainstHash = null;
    run.headline = 'First snapshot saved';
    run.meaningfulSummary = 'This check is the reference. Later checks are compared with it.';
    monitor.baselineContentHash = contentHash;
    monitor.baselineNormalizedHash = normalizedContentHash;
    monitor.baselineContentPreview = contentPreview;
    monitor.baselineNormalizedText = normalizedText;
    monitor.baselineObservedAt = run.completedAt;
    monitor.lastContentHash = contentHash;
    monitor.lastNormalizedHash = normalizedContentHash;
    monitor.lastContentPreview = contentPreview;
    monitor.lastNormalizedText = normalizedText;
    monitor.lastContentType = contentType;
    monitor.changeStatus = 'no_change';
    monitor.lastMeaningfulSummary = run.meaningfulSummary;
  } else {
    const previousHash = monitor.lastContentHash || monitor.baselineContentHash;
    const previousNormHash = monitor.lastNormalizedHash;
    const previousComparable = monitor.lastNormalizedText || monitor.lastContentPreview || monitor.baselineNormalizedText || monitor.baselineContentPreview || '';
    run.comparedAgainstHash = previousHash;
    run.contentPreview = contentPreview;

    const rawEqual = contentHash === previousHash;
    const normEqual = Boolean(previousNormHash && normalizedContentHash === previousNormHash);
    const sensitivity = monitor.sensitivity || 'medium';

    if (!rawEqual && !comparableSnapshots) {
      // The stored text came from an older extraction, so a line diff would report a page-wide rewrite.
      run.status = 'no_change';
      run.headline = 'New reference snapshot saved';
      run.meaningfulSummary = 'The way pages are read was improved, so this check is the new reference. It was not compared with the previous check.';
      monitor.lastMeaningfulSummary = run.meaningfulSummary;
      monitor.baselineNormalizedHash = normalizedContentHash;
      monitor.baselineNormalizedText = normalizedText;
    } else if (rawEqual || (normEqual && sensitivity !== 'high')) {
      run.status = 'no_change';
      run.visualOrNoiseOnly = !rawEqual && normEqual;
      const noise = run.visualOrNoiseOnly ? describeNoise(previousComparable, normalizedText) : null;
      run.headline = noise?.headline || 'No change detected';
      run.meaningfulSummary = noise?.meaningfulSummary || 'The page is the same as at the previous check.';
      monitor.lastMeaningfulSummary = run.meaningfulSummary;
    } else {
      const classified = classifyContentChange(previousComparable, rawContent, monitor.objective || '', {
        sectionSelector: monitor.sectionSelector,
        objectiveCategory: monitor.objectiveCategory,
        watchKeywords: monitor.watchKeywords,
        literal: sensitivity === 'high',
      });
      if (classified.visualOrNoiseOnly && sensitivity !== 'high') {
        run.status = 'no_change';
        run.visualOrNoiseOnly = true;
        run.headline = classified.headline;
        run.meaningfulSummary = classified.meaningfulSummary;
        monitor.lastMeaningfulSummary = classified.meaningfulSummary;
      } else {
        run.status = 'changed';
        run.changeCategory = classified.category;
        run.changeImportance = classified.importance;
        run.meaningfulSummary = classified.meaningfulSummary;
        run.headline = classified.headline;
        run.relevanceReason = classified.relevanceReason;
        run.recommendedAction = classified.recommendedAction;
        run.matchedKeywords = classified.matchedKeywords;
        run.priceDelta = classified.priceDelta;
        run.diffHunks = classified.diffHunks;
        run.muted = isMutedChange(classified.diffHunks, monitor.mutedSections);
        run.visualOrNoiseOnly = classified.visualOrNoiseOnly;
        run.addedLinesCount = classified.addedCount;
        run.removedLinesCount = classified.removedCount;
        monitor.totalChanges += 1;
        monitor.lastChangeCategory = classified.category;
        monitor.lastChangeImportance = classified.importance;
        monitor.lastMeaningfulSummary = classified.meaningfulSummary;
        monitor.lastDiffSummary = {
          headline: classified.headline,
          category: classified.category,
          importance: classified.importance,
          relevanceReason: classified.relevanceReason,
          recommendedAction: classified.recommendedAction,
          priceDelta: classified.priceDelta,
          matchedKeywords: classified.matchedKeywords,
          diffHunks: classified.diffHunks.slice(0, 10),
          observedAt: run.completedAt,
        };
      }
    }
    const baseNorm = monitor.baselineNormalizedHash;
    const isSameAsBaseline = contentHash === monitor.baselineContentHash || (baseNorm && normalizedContentHash === baseNorm && sensitivity !== 'high');
    monitor.changeStatus = isSameAsBaseline ? 'no_change' : 'changed';
    monitor.lastContentPreview = contentPreview;
    monitor.lastNormalizedText = normalizedText;
    monitor.lastNormalizedHash = normalizedContentHash;
    monitor.lastContentHash = contentHash;
    monitor.lastContentType = contentType;
  }
  monitor.lastErrorReason = null;
  monitor.lastFailureCategory = null;

  const prefs = normalizeContentAlertPreferences(monitor.alertPreferences, monitor.alertOnCategories);
  let alertDecision = null;
  if (run.status === 'changed') {
    const allowedCats = Array.isArray(monitor.alertOnCategories) && monitor.alertOnCategories.length > 0
      ? monitor.alertOnCategories
      : null;
    const categoryAllowed = !allowedCats || allowedCats.includes(run.changeCategory) || (prefs.alertOnKeywords && run.matchedKeywords?.length > 0);
    const sigOk = (SIGNIFICANCE_RANK[run.changeImportance || 'low'] || 1) >= (SIGNIFICANCE_RANK[prefs.minSignificance || 'low'] || 1);
    const cooldownMs = (prefs.cooldownMinutes || 0) * 60_000;
    const inCooldown = monitor.lastAlertedAt && (run.completedAt.getTime() - new Date(monitor.lastAlertedAt).getTime()) < cooldownMs;

    // A decision that says no also stops the plain notification of device results.
    if (run.muted) alertDecision = { shouldAlert: false };
    else if (prefs.notifyOnMeaningfulChange && categoryAllowed && sigOk && !inCooldown && !(run.visualOrNoiseOnly && sensitivity !== 'high')) {
      monitor.lastAlertedAt = run.completedAt;
      alertDecision = {
        shouldAlert: true,
        eventKey: `content_change:${monitor._id}:changed:${run._id}`,
        type: 'monitor_change',
        title: run.headline || `${run.changeCategory || 'Content'} Change Detected`,
        relatedType: 'content_change_monitor',
        relatedId: monitor._id,
        link: `/client/content-monitors/${monitor._id}/review?change=${run.sequence}`,
        skipEmail: prefs.emailEnabled === false,
        message: `${monitor.targetUrl}: ${run.meaningfulSummary || 'Page content changed from prior observation.'}`,
      };
    }
  }

  // Device results are announced by the settlement service. Cloud results have no such step.
  if (alertDecision?.shouldAlert && !emitNotifications && !node) {
    const { shouldAlert, ...event } = alertDecision;
    run.pendingAlert = event;
  }
  await run.save({ session });

  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= run.costCredits;
  monitor.completedRuns += 1;
  monitor.spentCredits += run.costCredits;
  monitor.lastRunAt = run.completedAt;
  await maybeFinishMonitor(monitor, session);

  if (emitNotifications && alertDecision?.shouldAlert) {
    await notifyOnce({
      userId: monitor.clientId,
      eventKey: alertDecision.eventKey,
      type: alertDecision.type,
      title: alertDecision.title,
      relatedType: alertDecision.relatedType,
      relatedId: alertDecision.relatedId,
      link: alertDecision.link,
      skipEmail: alertDecision.skipEmail,
      message: alertDecision.message,
    }, session).catch(() => {});
  }
  run._alertDecision = alertDecision;
  return run;
};

/**
 * Delivers alerts of cloud results after their settlement has committed. The unique event key makes
 * a retry harmless.
 */
export const dispatchPendingContentChangeAlerts = async ({ limit = 100 } = {}) => {
  const pending = await ContentChangeRun.find({ 'pendingAlert.eventKey': { $exists: true } }).sort({ completedAt: 1 }).limit(limit).lean();
  let sent = 0;
  for (const run of pending) {
    try {
      const monitor = await ContentChangeMonitor.findById(run.monitorId).select('clientId deletedAt').lean();
      if (monitor && !monitor.deletedAt) {
        await notifyAndPush({ userId: monitor.clientId, ...run.pendingAlert });
        emitUserEvent(monitor.clientId, 'monitor:updated', { kind: 'content_change', monitorId: String(run.monitorId) });
        sent += 1;
      }
      await ContentChangeRun.updateOne({ _id: run._id }, { $unset: { pendingAlert: 1 } });
    } catch (error) {
      logger.warn({ err: error, runId: String(run._id) }, 'Content change alert delivery will be retried');
    }
  }
  return sent;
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

  recordRunFailure({ run, monitor, reason });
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
const changeSummary = (runs, monitor = null, now = new Date()) => {
  const completed = runs.filter(r => ['first_observation', 'no_change', 'changed'].includes(r.status));
  const failed = runs.filter(r => r.status === 'failed');
  const changed = runs.filter(r => r.status === 'changed');
  const latencies = completed.map(r => r.responseLatencyMs).filter(Number.isFinite).sort((a, b) => a - b);

  let scheduledExpectedChecks = completed.length + failed.length;
  if (monitor?.createdAt && monitor?.intervalMinutes) {
    const endMs = monitor.terminalAt ? new Date(monitor.terminalAt).getTime() : new Date(now).getTime();
    const startMs = new Date(monitor.createdAt).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      const slots = Math.floor((endMs - startMs) / (monitor.intervalMinutes * 60_000)) + 1;
      scheduledExpectedChecks = Math.min(monitor.maxRuns || slots, Math.max(scheduledExpectedChecks, slots));
    }
  }
  const missedIntervals = Math.max(0, scheduledExpectedChecks - completed.length);
  const monitoringCoveragePercent = scheduledExpectedChecks > 0
    ? Number(Math.min(100, (completed.length / scheduledExpectedChecks) * 100).toFixed(2))
    : null;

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
    scheduledExpectedChecks,
    missedIntervals,
    monitoringCoveragePercent,
    averageLatencyMs: latencies.length
      ? Number((latencies.reduce((s, v) => s + v, 0) / latencies.length).toFixed(2))
      : null,
    p50LatencyMs: latencies.length >= 2 ? percentile(latencies, 0.5) : null,
    p95LatencyMs: latencies.length >= 5 ? percentile(latencies, 0.95) : null,
    trends,
  };
};

export const getContentChangeMonitor = async ({ monitorId, clientId, historyLimit = 100, status = null, page = 1 }) => {
  const monitor = await ContentChangeMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  const allRuns = await ContentChangeRun.find({ monitorId }).sort({ sequence: -1 }).limit(CONTENT_CHANGE_MONITOR_LIMITS.maxHistory).lean();
  const filteredRuns = (status && status !== 'all') ? allRuns.filter(r => r.status === String(status)) : allRuns;
  const limit = Math.min(CONTENT_CHANGE_MONITOR_LIMITS.maxHistory, Math.max(1, Number(historyLimit) || 100));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const start = (safePage - 1) * limit;
  return {
    monitor: publicMonitor(monitor),
    summary: changeSummary(allRuns, monitor),
    runs: filteredRuns.slice(start, start + limit).map(publicRun),
    pagination: { total: filteredRuns.length, page: safePage, limit, pages: Math.max(1, Math.ceil(filteredRuns.length / limit)) },
  };
};

const ACTIVITY_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Stored checks per monitor for the last 14 days (UTC days, oldest first) and the last 24 hours. */
const contentChangeActivity = async (monitorIds, now = new Date()) => {
  const today = Date.parse(now.toISOString().slice(0, 10));
  const start = new Date(today - (ACTIVITY_DAYS - 1) * DAY_MS);
  const dayAgo = now.getTime() - DAY_MS;
  const result = new Map(monitorIds.map(id => [String(id), {
    days: Array.from({ length: ACTIVITY_DAYS }, (_, index) => ({
      date: new Date(start.getTime() + index * DAY_MS).toISOString().slice(0, 10), changes: 0, checks: 0,
    })),
    changes24h: 0, highImportance24h: 0, highImportance14d: 0, failed24h: 0,
  }]));
  const runs = await ContentChangeRun.find({
    monitorId: { $in: monitorIds }, completedAt: { $gte: start }, status: { $in: ['first_observation', 'no_change', 'changed', 'failed'] },
  }).select('monitorId status completedAt changeImportance').lean();
  for (const run of runs) {
    const entry = result.get(String(run.monitorId));
    const at = new Date(run.completedAt).getTime();
    const recent = at >= dayAgo;
    if (run.status === 'failed') { if (recent) entry.failed24h += 1; continue; }
    const day = entry.days[Math.floor((at - start.getTime()) / DAY_MS)];
    if (!day) continue;
    day.checks += 1;
    if (run.status !== 'changed') continue;
    day.changes += 1;
    const important = ['high', 'critical'].includes(run.changeImportance);
    if (important) entry.highImportance14d += 1;
    if (recent) {
      entry.changes24h += 1;
      if (important) entry.highImportance24h += 1;
    }
  }
  return result;
};

export const listContentChangeMonitors = async ({ clientId, limit = 100, page = 1, status = null, region = null, projectId = null, q = '' } = {}) => {
  const query = { clientId, deletedAt: null };
  if (status && status !== 'all') query.status = String(status);
  if (region && region !== 'all') query.targetRegion = String(region);
  if (projectId && mongoose.isValidObjectId(projectId)) query.projectId = projectId;
  if (typeof q === 'string' && q.trim()) {
    const escaped = q.trim().slice(0, 200).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = [{ targetUrl: { $regex: escaped, $options: 'i' } }, { name: { $regex: escaped, $options: 'i' } }];
  }
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const monitors = await ContentChangeMonitor.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .skip((safePage - 1) * safeLimit)
    .limit(safeLimit)
    .lean();
  const activity = await contentChangeActivity(monitors.map(monitor => monitor._id));
  return monitors.map(({ baselineNormalizedText, lastNormalizedText, baselineContentPreview, lastContentPreview, ...monitor }) => ({
    ...publicMonitor(monitor),
    activity: activity.get(String(monitor._id)),
  }));
};

export const triggerContentChangeCheckNow = async ({ monitorId, clientId, now = new Date() }) => {
  ensureContentChangeMonitorEnabled();
  if (!isContentChangeMonitorExecutable()) {
    throw fail('Content change monitoring requires public data fetch to be enabled', 404, 'SERVICE_UNAVAILABLE');
  }
  const monitor = await ContentChangeMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  if (monitor.status !== 'active') throw fail(`Monitor cannot run check while status is ${monitor.status}`, 409, 'MONITOR_NOT_ACTIVE');
  if (monitor.inFlightRuns > 0) throw fail('A check is already in flight for this monitor', 409, 'CHECK_ALREADY_IN_FLIGHT');
  if (monitor.scheduledRuns >= monitor.maxRuns || monitor.availableCredits < monitor.perRunCredits) {
    throw fail('Monitor has reached maximum runs or exhausted credit budget', 409, 'MONITOR_EXHAUSTED');
  }
  await ContentChangeMonitor.updateOne({ _id: monitor._id, inFlightRuns: 0 }, { $set: { nextRunAt: now } });
  const scheduled = await scheduleNextContentChangeRun(monitor._id, now);
  return { triggered: Boolean(scheduled), run: scheduled?.run || null, task: scheduled?.task || null };
};

export const updateContentChangeAlertPreferences = async ({ monitorId, clientId, alertPreferences, watchKeywords }) => {
  ensureContentChangeMonitorEnabled();
  const monitor = await ContentChangeMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  if (alertPreferences) {
    monitor.alertPreferences = normalizeContentAlertPreferences(alertPreferences, monitor.alertOnCategories);
    if (Array.isArray(alertPreferences.alertOnCategories)) {
      monitor.alertOnCategories = alertPreferences.alertOnCategories.map(String).filter((c) => CHANGE_CATEGORIES.includes(c));
    }
  }
  if (Array.isArray(watchKeywords)) {
    monitor.watchKeywords = [...new Set(watchKeywords.map((k) => String(k || '').trim().slice(0, 64)).filter(Boolean))].slice(0, 15);
  }
  await monitor.save();
  return { monitor: publicMonitor(monitor) };
};

export const recoverStaleContentChangeRuns = async (now = new Date(), staleMinutes = 10) => {
  const cutoff = new Date(new Date(now).getTime() - Math.max(2, staleMinutes) * 60_000);
  const candidates = await ContentChangeRun.find({
    status: { $in: ['queued', 'running'] },
  }).sort({ scheduledAt: 1 }).limit(100);
  let recovered = 0;
  for (const r of candidates) {
    try {
      const task = await TestingTask.findById(r.taskId);
      const isTaskEnded = task && ['failed', 'cancelled'].includes(task.status);
      const isAgedOut = r.scheduledAt && new Date(r.scheduledAt) <= cutoff;
      if (!isTaskEnded && !isAgedOut) continue;
      if (!task || ['settled', 'completed'].includes(task.status)) continue;
      await runTransaction(async (session) => {
        const done = await failContentChangeRun({ task, reason: isTaskEnded ? `Recovered orphaned run after task ended (${task.status})` : 'Scheduled observation timed out or stalled across restart', session });
        if (done) {
          recovered += 1;
          if (['pending', 'assigned', 'running'].includes(task.status)) {
            task.status = 'failed';
            await task.save({ session });
          }
        }
      });
    } catch {
      // ignore concurrent recovery
    }
  }
  return recovered;
};

export const createContentChangeProject = async ({ clientId, input, idempotencyKey = null, now = new Date() }) => {
  ensureContentChangeMonitorEnabled();
  if (!isContentChangeMonitorExecutable()) {
    throw fail('Content change monitoring requires public data fetch to be enabled', 404, 'SERVICE_UNAVAILABLE');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('Invalid project request');
  const {
    name,
    targetUrls = [],
    targetRegions = [],
    objectiveCategory = 'general',
    objective = null,
    sectionSelector = null,
    sensitivity = 'medium',
    watchKeywords = [],
    alertPreferences = null,
    intervalMinutes = 60,
    maxRunsPerMonitor = 20,
    creditLimit = null,
  } = input;

  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
    throw fail('Project name is required (max 120 characters)');
  }
  const cleanUrls = [...new Set((Array.isArray(targetUrls) ? targetUrls : []).map((u) => String(u || '').trim()).filter(Boolean))];
  const cleanRegionsInput = [...new Set((Array.isArray(targetRegions) ? targetRegions : []).map((r) => String(r || '').trim()).filter(Boolean))];
  if (cleanUrls.length === 0 || cleanUrls.length > CONTENT_CHANGE_MONITOR_LIMITS.maxProjectUrls) {
    throw fail(`Provide between 1 and ${CONTENT_CHANGE_MONITOR_LIMITS.maxProjectUrls} public URLs`);
  }
  if (cleanRegionsInput.length === 0 || cleanRegionsInput.length > CONTENT_CHANGE_MONITOR_LIMITS.maxProjectRegions) {
    throw fail(`Provide between 1 and ${CONTENT_CHANGE_MONITOR_LIMITS.maxProjectRegions} execution regions`);
  }
  for (const urlStr of cleanUrls) {
    await validateContentChangeMonitorTarget(urlStr);
  }
  const normalizedRegions = [];
  const regionSources = new Map();
  for (const rawRegion of cleanRegionsInput) {
    const resolved = await resolveExecutionRegionAndSource({
      targetRegion: rawRegion,
      executionMode: 'auto',
      serviceType: CONTENT_CHANGE_MONITOR,
    });
    if (!normalizedRegions.includes(resolved.targetRegion)) {
      normalizedRegions.push(resolved.targetRegion);
      regionSources.set(resolved.targetRegion, resolved.executionSource);
    }
  }

  const safeInterval = Number.parseInt(intervalMinutes, 10);
  const safeMaxRuns = Math.min(CONTENT_CHANGE_MONITOR_LIMITS.maxRuns, Math.max(1, Number.parseInt(maxRunsPerMonitor, 10) || 20));
  if (!Number.isInteger(safeInterval) || safeInterval < CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes || safeInterval > CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes) {
    throw fail(`Monitoring interval must be between ${CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes} and ${CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes} minutes`);
  }
  const cleanSelector = sectionSelector ? sanitizeSectionSelector(sectionSelector) : null;
  if (sectionSelector && !cleanSelector) throw fail('Invalid CSS section selector');
  const cleanObjCat = CONTENT_OBJECTIVE_CATEGORIES.includes(objectiveCategory) ? objectiveCategory : 'general';
  const cleanSensitivity = ['low', 'medium', 'high'].includes(sensitivity) ? sensitivity : 'medium';
  const cleanKeywords = Array.isArray(watchKeywords)
    ? [...new Set(watchKeywords.map((k) => String(k || '').trim().slice(0, 64)).filter(Boolean))].slice(0, 15)
    : [];
  const normalizedAlerts = normalizeContentAlertPreferences(alertPreferences);

  const regionQuotes = new Map();
  for (const reg of normalizedRegions) {
    const p = await estimateTaskPrice({
      targetRegion: reg,
      executionLimit: 1,
      executionMode: regionSources.get(reg) || 'auto',
    });
    regionQuotes.set(reg, p);
  }
  const specs = [];
  let totalMaxBudget = 0;
  for (const targetUrl of cleanUrls) {
    for (const targetRegion of normalizedRegions) {
      const q = regionQuotes.get(targetRegion);
      const perRunCredits = q.quote.totalCredits;
      const monBudget = perRunCredits * safeMaxRuns;
      totalMaxBudget += monBudget;
      specs.push({ targetUrl, targetRegion, perRunCredits, monBudget, pricingQuote: q.quote });
    }
  }
  const requestedLimit = creditLimit != null ? Number.parseInt(creditLimit, 10) : totalMaxBudget;
  if (!Number.isInteger(requestedLimit) || requestedLimit < specs.reduce((s, m) => s + m.perRunCredits, 0)) {
    throw fail('Credit budget must cover at least one check per monitored page');
  }
  const effectiveTotalBudget = Math.min(requestedLimit, totalMaxBudget);
  if (effectiveTotalBudget > CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits) {
    throw fail('Total project budget exceeds limit');
  }

  const projectId = new mongoose.Types.ObjectId();
  const ratio = effectiveTotalBudget / totalMaxBudget;
  let remaining = effectiveTotalBudget;

  return runTransaction(async (session) => {
    const owner = await User.findOne({ _id: clientId, status: 'active', isVerified: true, role: { $in: ['platform_client', 'both'] } }).session(session);
    if (!owner) throw fail('Account cannot create monitors', 403, 'ACCOUNT_NOT_AUTHORIZED');
    const wallet = await Wallet.findOne({ userId: clientId }).session(session);
    if (!wallet || wallet.balance < effectiveTotalBudget) {
      throw fail(`Insufficient credits (${effectiveTotalBudget} credits required)`, 400, 'INSUFFICIENT_CREDITS');
    }

    const [project] = await ContentChangeProject.create([{
      _id: projectId,
      clientId,
      name: name.trim(),
      targetUrls: cleanUrls,
      targetRegions: normalizedRegions,
      objectiveCategory: cleanObjCat,
      objective: typeof objective === 'string' && objective.trim() ? objective.trim().slice(0, 500) : null,
      sectionSelector: cleanSelector,
      sensitivity: cleanSensitivity,
      watchKeywords: cleanKeywords,
      alertPreferences: normalizedAlerts,
      intervalMinutes: safeInterval,
      maxRunsPerMonitor: safeMaxRuns,
      creditLimit: effectiveTotalBudget,
      status: 'active',
    }], { session });

    const createdMonitors = [];
    for (let idx = 0; idx < specs.length; idx++) {
      const spec = specs[idx];
      const isLast = idx === specs.length - 1;
      const alloc = isLast ? remaining : Math.max(spec.perRunCredits, Math.floor(spec.monBudget * ratio));
      remaining -= alloc;
      const monId = new mongoose.Types.ObjectId();
      const [created] = await ContentChangeMonitor.create([{
        _id: monId,
        clientId,
        projectId,
        name: `${name.trim()} — ${new URL(spec.targetUrl).hostname}`,
        ...(idx === 0 && idempotencyKey ? { clientRequestKey: `proj:${idempotencyKey}` } : {}),
        targetUrl: spec.targetUrl,
        targetRegion: spec.targetRegion,
        objectiveCategory: cleanObjCat,
        ...(typeof objective === 'string' && objective.trim() ? { objective: objective.trim().slice(0, 500) } : {}),
        ...(cleanSelector ? { sectionSelector: cleanSelector } : {}),
        sensitivity: cleanSensitivity,
        watchKeywords: cleanKeywords,
        alertPreferences: normalizedAlerts,
        ...(normalizedAlerts.alertOnCategories?.length ? { alertOnCategories: normalizedAlerts.alertOnCategories } : {}),
        intervalMinutes: safeInterval,
        maxRuns: safeMaxRuns,
        perRunCredits: spec.perRunCredits,
        creditBudget: alloc,
        availableCredits: alloc,
        pricingSnapshot: spec.pricingQuote,
        status: 'active',
        nextRunAt: now,
      }], { session });
      await deductCredits({
        userId: clientId,
        taskId: monId,
        amount: alloc,
        description: `Content change project "${name.trim()}" monitor (${spec.targetUrl})`,
        idempotencyKey: `ccm-reserve:${monId}`,
        session,
      });
      createdMonitors.push(publicMonitor(created));
    }

    return { project: project.toObject(), monitors: createdMonitors };
  });
};

export const listContentChangeProjects = async ({ clientId }) => {
  const projects = await ContentChangeProject.find({ clientId, deletedAt: null }).sort({ createdAt: -1 }).lean();
  if (!projects.length) return [];
  const monitors = await ContentChangeMonitor.find({
    clientId,
    projectId: { $in: projects.map((p) => p._id) },
    deletedAt: null,
  }).lean();
  return projects.map((project) => {
    const pMons = monitors.filter((m) => String(m.projectId) === String(project._id));
    return {
      ...project,
      monitorCount: pMons.length,
      activeMonitorCount: pMons.filter((m) => m.status === 'active').length,
      totalChanges: pMons.reduce((s, m) => s + Number(m.totalChanges || 0), 0),
      changedMonitorsCount: pMons.filter((m) => m.changeStatus === 'changed').length,
    };
  });
};

export const getContentChangeProjectDetails = async ({ projectId, clientId }) => {
  const project = await ContentChangeProject.findOne({ _id: projectId, clientId, deletedAt: null }).lean();
  if (!project) return null;
  const monitors = await ContentChangeMonitor.find({ projectId: project._id, clientId, deletedAt: null }).lean();
  const runs = monitors.length
    ? await ContentChangeRun.find({ monitorId: { $in: monitors.map((m) => m._id) } }).sort({ scheduledAt: -1 }).limit(300).lean()
    : [];
  return {
    project,
    monitors: monitors.map(publicMonitor),
    summary: changeSummary(runs, monitors[0] || project),
    recentRuns: runs.slice(0, 100).map(({ __v, taskId, ...r }) => r),
  };
};

export const archiveContentChangeProject = async ({ projectId, clientId }) => {
  const project = await ContentChangeProject.findOne({ _id: projectId, clientId, deletedAt: null });
  if (!project) return null;
  const monitors = await ContentChangeMonitor.find({ projectId: project._id, clientId, deletedAt: null });
  for (const mon of monitors) {
    if (['active', 'paused'].includes(mon.status)) {
      await cancelContentChangeMonitor({ monitorId: mon._id, clientId });
    }
  }
  project.status = 'archived';
  await project.save();
  return { project: project.toObject(), archived: true };
};

const escHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const csvCellContent = (value) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

export const buildContentChangeReportExport = async ({ monitor, summary, runs = [], format = 'csv' }) => {
  const fmt = String(format || 'csv').toLowerCase();
  const baseName = `netshare-content-${monitor._id}`;

  if (fmt === 'json') {
    return {
      contentType: 'application/json; charset=utf-8',
      filename: `${baseName}.json`,
      body: JSON.stringify({ schemaVersion: 'netshare.content.report.v1', exportedAt: new Date().toISOString(), monitor, summary, runs }, null, 2),
    };
  }
  if (fmt === 'html') {
    const latestDiff = monitor.lastDiffSummary || runs.find((r) => r.status === 'changed') || null;
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>NetShare Content Change Report</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111; margin: 32px; line-height: 1.5; }
  .box { border: 1px solid #ddd; border-left: 4px solid #059669; padding: 12px 16px; margin-bottom: 18px; background: #fafafa; }
  .added { background: #ecfdf5; color: #065f46; padding: 4px 8px; margin: 2px 0; }
  .removed { background: #fff1f2; color: #9f1239; padding: 4px 8px; margin: 2px 0; text-decoration: line-through; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
  th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
  th { background: #f3f4f6; }
</style></head><body>
  <h1>Website Content Change Report</h1>
  <div class="box">
    <div><strong>Target URL:</strong> ${escHtml(monitor.targetUrl)} | <strong>Region:</strong> ${escHtml(monitor.targetRegion)}</div>
    <div><strong>Status:</strong> ${escHtml(monitor.changeStatus || 'pending_baseline')} | <strong>Total Changes:</strong> ${escHtml(monitor.totalChanges || 0)} | <strong>Coverage:</strong> ${escHtml(summary.monitoringCoveragePercent != null ? `${summary.monitoringCoveragePercent}%` : 'N/A')}</div>
    <div><strong>Latest Finding:</strong> ${escHtml(latestDiff?.headline || monitor.lastMeaningfulSummary || 'No changes recorded.')}</div>
  </div>
  ${latestDiff?.diffHunks?.length ? `<h2>Before vs After Comparison</h2>${latestDiff.diffHunks.map((h) => `${h.before ? `<div class="removed">- ${escHtml(h.before)}</div>` : ''}${h.after ? `<div class="added">+ ${escHtml(h.after)}</div>` : ''}`).join('')}` : ''}
  <h2>Observation Timeline</h2>
  <table><tr><th>#</th><th>Outcome</th><th>Category</th><th>Importance</th><th>Summary</th><th>Timestamp</th></tr>
    ${runs.slice(0, 100).map((r) => `<tr><td>${escHtml(r.sequence)}</td><td>${escHtml(r.status)}</td><td>${escHtml(r.changeCategory || '—')}</td><td>${escHtml(r.changeImportance || '—')}</td><td>${escHtml(r.headline || r.meaningfulSummary || r.errorReason || '—')}</td><td>${escHtml(r.completedAt || r.scheduledAt)}</td></tr>`).join('')}
  </table>
</body></html>`;
    return { contentType: 'text/html; charset=utf-8', filename: `${baseName}.html`, body: html };
  }
  if (fmt === 'pdf') {
    const buffer = await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 48, size: 'A4' });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      doc.fontSize(18).text('NetShare Content Change Intelligence Report');
      doc.moveDown(0.4);
      doc.fontSize(10).fillColor('#555555').text(`Target: ${monitor.targetUrl}`);
      doc.text(`Region: ${monitor.targetRegion} | Objective: ${monitor.objectiveCategory || 'general'} | Total Changes: ${monitor.totalChanges || 0}`);
      doc.moveDown(0.8);
      doc.fillColor('#111111').fontSize(12).text('Latest Summary');
      doc.fontSize(10).text(monitor.lastMeaningfulSummary || 'Baseline active; awaiting subsequent checks.');
      if (monitor.lastDiffSummary?.recommendedAction) {
        doc.moveDown(0.4);
        doc.text(`Recommended Action: ${monitor.lastDiffSummary.recommendedAction}`);
      }
      const changes = runs.filter((r) => r.status === 'changed').slice(0, 10);
      if (changes.length) {
        doc.moveDown(0.8);
        doc.fontSize(12).text('Recent Changes');
        doc.fontSize(10);
        changes.forEach((c) => {
          doc.text(`- Check #${c.sequence} (${new Date(c.completedAt || c.scheduledAt).toISOString()}): [${c.changeCategory || 'Other'}/${c.changeImportance || 'low'}] ${c.headline || c.meaningfulSummary}`);
        });
      }
      doc.end();
    });
    return { contentType: 'application/pdf', filename: `${baseName}.pdf`, body: buffer };
  }
  const headers = ['monitorId', 'targetUrl', 'region', 'sequence', 'status', 'changeCategory', 'changeImportance', 'headline', 'meaningfulSummary', 'addedLines', 'removedLines', 'httpStatus', 'completedAt'];
  const rows = (runs.length ? runs : [null]).map((r) => [
    monitor._id, monitor.targetUrl, monitor.targetRegion, r?.sequence ?? '', r?.status ?? '', r?.changeCategory ?? '', r?.changeImportance ?? '',
    r?.headline ?? '', r?.meaningfulSummary ?? '', r?.addedLinesCount ?? '', r?.removedLinesCount ?? '', r?.httpStatus ?? '',
    r?.completedAt ? new Date(r.completedAt).toISOString() : '',
  ]);
  const csv = `${headers.map(csvCellContent).join(',')}\r\n${rows.map((r) => r.map(csvCellContent).join(',')).join('\r\n')}\r\n`;
  return { contentType: 'text/csv; charset=utf-8', filename: `${baseName}.csv`, body: `\uFEFF${csv}` };
};

export default {
  CONTENT_CHANGE_MONITOR,
  CONTENT_CHANGE_MONITOR_VERSION,
  CONTENT_CHANGE_MONITOR_LIMITS,
  CONTENT_OBJECTIVE_CATEGORIES,
  hashContent,
  normalizeComparableText,
  classifyContentChange,
  ensureContentChangeMonitorEnabled,
  isContentChangeMonitorExecutable,
  validateContentChangeMonitorSubmission,
  validateContentChangeMonitorTarget,
  createContentChangeMonitor,
  scheduleNextContentChangeRun,
  markContentChangeRunStarted,
  settleContentChangeRun,
  failContentChangeRun,
  dispatchPendingContentChangeAlerts,
  pauseContentChangeMonitor,
  resumeContentChangeMonitor,
  cancelContentChangeMonitor,
  getContentChangeMonitor,
  listContentChangeMonitors,
  triggerContentChangeCheckNow,
  updateContentChangeAlertPreferences,
  recoverStaleContentChangeRuns,
  createContentChangeProject,
  listContentChangeProjects,
  getContentChangeProjectDetails,
  archiveContentChangeProject,
  buildContentChangeReportExport,
};
