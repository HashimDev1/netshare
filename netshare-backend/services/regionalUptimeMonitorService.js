import { percentile } from './resultEvidenceService.js';
import mongoose from 'mongoose';
import crypto from 'crypto';
import PDFDocument from 'pdfkit';
import UptimeProject from '../models/UptimeProject.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import TestingTask from '../models/TestingTask.js';
import Wallet from '../models/Wallet.js';
import User from '../models/User.js';
import { refundCredits, deductCredits } from './walletService.js';
import { estimateTaskPrice } from './pricingService.js';
import { validateTarget } from './targetValidationService.js';
import { resolveSupportedCountry } from './geoIpService.js';
import { ensureRegionAvailable } from './regionAvailabilityService.js';
import {
  resolveExecutionRegionAndSource,
  resolveScheduledTaskExecution,
} from './unifiedExecutionService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { notifyOnce } from './notificationService.js';
import config from '../config/env.js';
import { isAllowedDevLocalhost } from '../config/localhostDevHelper.js';
import logger from '../lib/logger.js';
import { classifyUptimeFailureReason, describeUptimeCheckError, isUptimeCheckError } from './uptimeCheckErrors.js';

export const REGIONAL_UPTIME_MONITOR = 'REGIONAL_UPTIME_MONITOR';
export const UPTIME_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  maxRuns: 500,
  maxBudgetCredits: 50000,
  maxHistory: 500,
  maxProjectTargets: 10,
  maxProjectRegions: 10,
});

const normalizeAlertPreferences = (prefs) => {
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) {
    return {
      notifyOnDown: true,
      notifyOnDegraded: true,
      notifyOnRecovery: true,
      emailEnabled: true,
      consecutiveFailuresThreshold: 1,
      cooldownMinutes: 15,
    };
  }
  const threshold = Number.isInteger(prefs.consecutiveFailuresThreshold)
    ? Math.min(10, Math.max(1, prefs.consecutiveFailuresThreshold))
    : 1;
  const cooldown = Number.isInteger(prefs.cooldownMinutes)
    ? Math.min(1440, Math.max(0, prefs.cooldownMinutes))
    : 15;
  return {
    notifyOnDown: prefs.notifyOnDown !== false,
    notifyOnDegraded: prefs.notifyOnDegraded !== false,
    notifyOnRecovery: prefs.notifyOnRecovery !== false,
    emailEnabled: prefs.emailEnabled !== false,
    consecutiveFailuresThreshold: threshold,
    cooldownMinutes: cooldown,
  };
};

const fail = (message, status = 400, code = 'INVALID_UPTIME_MONITOR') =>
  Object.assign(new Error(message), { status, code });
/** A message about an outage opens that outage, not only the monitor. */
const incidentLink = (monitor, run) => `/client/uptime-monitors/${monitor._id}/incidents/${run.sequence}`;
const safeError = value => String(value || 'Execution did not complete').slice(0, 1000)
  .replace(/([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+/gi, '$1[redacted]')
  .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');

export const ensureRegionalUptimeMonitorEnabled = () => {
  if (config.regionalUptimeMonitorEnabled !== true) throw fail('Regional uptime monitoring is unavailable', 404, 'SERVICE_UNAVAILABLE');
};

export const validateRegionalUptimeMonitorSubmission = input => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('Invalid monitor request');
  const allowed = new Set([
    'targetUrl', 'targetRegion', 'executionMode', 'expectedStatusCode', 'latencyThresholdMs',
    'intervalMinutes', 'maxRuns', 'creditBudget', 'name', 'expectedContent', 'alertPreferences', 'projectId',
  ]);
  if (Object.keys(input).some(key => !allowed.has(key))) throw fail('Unknown monitor request fields are not permitted');
  const {
    targetUrl, targetRegion, executionMode = 'auto', expectedStatusCode, latencyThresholdMs,
    intervalMinutes, maxRuns, creditBudget, name, expectedContent, alertPreferences, projectId,
  } = input;
  if (typeof targetUrl !== 'string' || !targetUrl.trim() || targetUrl.length > 2048) throw fail('Target URL is required and must not exceed 2048 characters');
  let parsed;
  try { parsed = new URL(targetUrl); } catch { throw fail('Target URL is malformed'); }
  if (parsed.username || parsed.password || parsed.hash) {
    throw fail('Monitor targets must be URLs without credentials or fragments');
  }
  const devLocalhost = isAllowedDevLocalhost(parsed.hostname);
  if (!devLocalhost && (parsed.protocol !== 'https:' || (parsed.port && parsed.port !== '443'))) {
    throw fail('Monitor targets must be public HTTPS URLs on port 443 without credentials or fragments');
  }
  if (devLocalhost && !['http:', 'https:'].includes(parsed.protocol)) {
    throw fail('Monitor targets must use http:// or https:// protocol');
  }
  const rawRegionTrimmed = typeof targetRegion === 'string' ? targetRegion.trim() : '';
  if (!rawRegionTrimmed || rawRegionTrimmed.length > 80) throw fail('Target region must be between 1 and 80 characters');
  let region;
  if (rawRegionTrimmed.toLowerCase() === 'cloud') {
    region = 'Cloud';
  } else {
    const country = resolveSupportedCountry(rawRegionTrimmed);
    if (!country) throw fail('Target region is not supported');
    region = country.countryName;
  }
  const cleanExecMode = ['auto', 'cloud', 'node'].includes(String(executionMode || 'auto').trim().toLowerCase())
    ? String(executionMode || 'auto').trim().toLowerCase()
    : 'auto';
  if (!Number.isInteger(expectedStatusCode) || expectedStatusCode < 100 || expectedStatusCode > 599) throw fail('Expected HTTP status must be an integer from 100 to 599');
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < UPTIME_MONITOR_LIMITS.minIntervalMinutes || intervalMinutes > UPTIME_MONITOR_LIMITS.maxIntervalMinutes) {
    throw fail(`Monitoring interval must be between ${UPTIME_MONITOR_LIMITS.minIntervalMinutes} and ${UPTIME_MONITOR_LIMITS.maxIntervalMinutes} minutes`);
  }
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > UPTIME_MONITOR_LIMITS.maxRuns) throw fail(`Maximum runs must be between 1 and ${UPTIME_MONITOR_LIMITS.maxRuns}`);
  if (!Number.isInteger(creditBudget) || creditBudget < 1 || creditBudget > UPTIME_MONITOR_LIMITS.maxBudgetCredits) throw fail(`Credit budget must be between 1 and ${UPTIME_MONITOR_LIMITS.maxBudgetCredits}`);
  if (latencyThresholdMs != null && (!Number.isInteger(latencyThresholdMs) || latencyThresholdMs < 50 || latencyThresholdMs > 120000)) {
    throw fail('Latency alert threshold must be an integer between 50 and 120000 ms');
  }
  if (expectedContent != null && (typeof expectedContent !== 'string' || expectedContent.trim().length > 200)) {
    throw fail('Expected content match text must be a string up to 200 characters');
  }
  if (name != null && (typeof name !== 'string' || name.trim().length > 120)) {
    throw fail('Monitor name must be a string up to 120 characters');
  }
  if (projectId != null && !mongoose.isValidObjectId(projectId)) {
    throw fail('Invalid project identifier');
  }
  const cleanExpectedContent = typeof expectedContent === 'string' && expectedContent.trim() ? expectedContent.trim() : null;
  const cleanName = typeof name === 'string' && name.trim() ? name.trim() : null;
  return {
    targetUrl: parsed.toString(),
    targetRegion: region,
    executionMode: cleanExecMode,
    expectedStatusCode,
    ...(latencyThresholdMs != null ? { latencyThresholdMs } : {}),
    ...(cleanExpectedContent ? { expectedContent: cleanExpectedContent } : {}),
    ...(cleanName ? { name: cleanName } : {}),
    ...(projectId ? { projectId } : {}),
    ...(alertPreferences != null ? { alertPreferences: normalizeAlertPreferences(alertPreferences) } : {}),
    intervalMinutes,
    maxRuns,
    creditBudget,
  };
};

export const validateRegionalUptimeTarget = async targetUrl => {
  const parsed = new URL(targetUrl);
  const devLocalhost = isAllowedDevLocalhost(parsed.hostname);
  const result = await validateTarget(targetUrl, devLocalhost ? {} : { allowedPorts: [443] });
  if (!result.valid) throw fail(`Target rejected: ${result.reason}`, 400, 'TARGET_REJECTED');
  return result;
};

const publicMonitor = monitor => {
  const value = monitor.toObject ? monitor.toObject() : { ...monitor };
  delete value.__v;
  delete value.clientId;
  return value;
};

export const createRegionalUptimeMonitor = async ({ clientId, input, idempotencyKey, now = new Date() }) => {
  ensureRegionalUptimeMonitorEnabled();
  const submission = validateRegionalUptimeMonitorSubmission(input);
  if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{8,100}$/.test(idempotencyKey)) {
    throw fail('An Idempotency-Key header with 8 to 100 safe characters is required');
  }
  const requestHash = crypto.createHash('sha256').update(JSON.stringify(submission)).digest('hex');
  await validateRegionalUptimeTarget(submission.targetUrl);
  if (submission.expectedContent && config.publicDataFetchEnabled !== true) {
    throw fail('Content-matched uptime checks require public data fetch capability to be enabled', 400, 'SERVICE_UNAVAILABLE');
  }
  const resolvedExec = await resolveExecutionRegionAndSource({
    targetRegion: submission.targetRegion,
    executionMode: submission.executionMode,
    serviceType: REGIONAL_UPTIME_MONITOR,
  });
  submission.targetRegion = resolvedExec.targetRegion;
  submission.executionMode = resolvedExec.executionMode;
  const pricing = await estimateTaskPrice({
    targetRegion: submission.targetRegion,
    executionLimit: 1,
    serviceType: submission.expectedContent ? 'PUBLIC_DATA_FETCH' : 'performance_testing',
    executionMode: resolvedExec.executionSource,
  });
  const perRunCredits = pricing.quote.totalCredits;
  if (submission.creditBudget < perRunCredits) throw fail(`Credit budget must cover at least one run (${perRunCredits} credits)`);
  if (submission.creditBudget > perRunCredits * submission.maxRuns) throw fail(`Credit budget cannot exceed the maximum run cost of ${perRunCredits * submission.maxRuns} credits`);
  if (submission.creditBudget > UPTIME_MONITOR_LIMITS.maxBudgetCredits) throw fail('Credit budget exceeds the service limit');
  const monitorId = new mongoose.Types.ObjectId();

  const create = () => runTransaction(async session => {
    const prior = await RegionalUptimeMonitor.findOne({ clientId, clientRequestKey: idempotencyKey }).session(session);
    if (prior) {
      if (prior.requestHash !== requestHash) throw fail('Idempotency-Key was already used for a different monitor request', 409, 'IDEMPOTENCY_CONFLICT');
      return prior;
    }
    const owner = await User.findOne({
      _id: clientId, status: 'active', isVerified: true,
      role: { $in: ['platform_client', 'both'] }
    }).session(session);
    if (!owner) throw fail('Account cannot create monitors', 403, 'ACCOUNT_NOT_AUTHORIZED');
    const wallet = await Wallet.findOne({ userId: clientId }).session(session);
    if (!wallet || wallet.balance < submission.creditBudget) throw fail('Insufficient credits for the approved monitor budget', 400, 'INSUFFICIENT_CREDITS');

    const [created] = await RegionalUptimeMonitor.create([{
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
      description: `Regional uptime monitor budget reserved (${submission.maxRuns} maximum runs)`,
      idempotencyKey: `regional-uptime-reserve:${monitorId}`, session
    });
    return created;
  });
  let monitor;
  try { monitor = await create(); }
  catch (error) {
    if (error.code === 11000 || error.status === 409) {
      const prior = await RegionalUptimeMonitor.findOne({ clientId, clientRequestKey: idempotencyKey });
      if (prior?.requestHash === requestHash) monitor = prior;
      else if (prior) throw fail('Idempotency-Key was already used for a different monitor request', 409, 'IDEMPOTENCY_CONFLICT');
      else throw error;
    } else throw error;
  }
  return { monitor: publicMonitor(monitor), pricePerRunCredits: monitor.perRunCredits };
};

const refundAvailableCredits = async (monitor, session, { amount = monitor.availableCredits, keySuffix = 'close' } = {}) => {
  if (!Number.isInteger(amount) || amount <= 0) return 0;
  monitor.availableCredits -= amount;
  monitor.refundedCredits += amount;
  await monitor.save({ session });
  await refundCredits({
    userId: monitor.clientId, taskId: monitor._id, amount,
    description: 'Unused regional uptime monitor credits returned',
    idempotencyKey: `regional-uptime-refund:${monitor._id}:${keySuffix}:${monitor.refundedCredits}`, session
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

// Atomically materializes one ordinary authorized GET task per monitor interval.
// The unique monitor/sequence index is a second guard against multi-instance races.
export const scheduleNextRegionalUptimeRun = async (monitorId, now = new Date()) => {
  ensureRegionalUptimeMonitorEnabled();
  const preCandidate = await RegionalUptimeMonitor.findById(monitorId).select('targetRegion executionMode').lean();
  const resolvedExec = preCandidate
    ? await resolveScheduledTaskExecution({
      targetRegion: preCandidate.targetRegion,
      executionMode: preCandidate.executionMode || 'auto',
      serviceType: REGIONAL_UPTIME_MONITOR,
    })
    : { executionSource: 'node', targetRegion: 'Pakistan' };
  const taskId = new mongoose.Types.ObjectId();
  return runTransaction(async session => {
    const candidate = await RegionalUptimeMonitor.findOne({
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
      const exhausted = await RegionalUptimeMonitor.findOneAndUpdate({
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
    const monitor = await RegionalUptimeMonitor.findOneAndUpdate({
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

    // The conditional write and transaction ensure a concurrent scheduler
    // cannot claim the same occurrence or oversubscribe its reserved budget.
    const sequence = monitor.scheduledRuns;
    const costCredits = candidate.perRunCredits;
    const usesContentCheck = Boolean(monitor.expectedContent);
    const [task] = await TestingTask.create([{
      _id: taskId,
      clientId: monitor.clientId,
      targetUrl: monitor.targetUrl,
      method: 'GET',
      serviceType: usesContentCheck ? 'PUBLIC_DATA_FETCH' : 'performance_testing',
      ...(usesContentCheck ? { maxPageBytes: 262144 } : {}),
      targetRegion: resolvedExec.targetRegion || monitor.targetRegion,
      executionSource: resolvedExec.executionSource,
      requestedExecutionMode: monitor.executionMode || 'auto',
      executionLimit: 1,
      estimatedCost: costCredits,
      pricingSnapshot: monitor.pricingSnapshot,
      status: 'pending',
      regionalUptimeMonitorId: monitor._id,
      regionalUptimeRunCost: costCredits,
    }], { session });
    const [run] = await RegionalUptimeRun.create([{
      monitorId: monitor._id,
      sequence,
      taskId: task._id,
      region: resolvedExec.targetRegion || monitor.targetRegion,
      expectedStatusCode: monitor.expectedStatusCode,
      costCredits,
      scheduledAt: now,
      status: 'queued',
    }], { session });
    task.regionalUptimeRunId = run._id;
    await task.save({ session });
    return { task, run };
  });
};

export const markRegionalUptimeRunStarted = async (task, now = new Date()) => {
  if (!task?.regionalUptimeRunId) return false;
  const result = await RegionalUptimeRun.updateOne({
    _id: task.regionalUptimeRunId,
    taskId: task._id, status: 'queued'
  }, { $set: { status: 'running', startedAt: now } });
  return result.modifiedCount === 1;
};

export const settleRegionalUptimeRun = async ({
  task,
  node,
  payload,
  publicFetch = null,
  session,
  emitNotifications = true,
}) => {
  if (!task.regionalUptimeRunId) return null;
  const run = await RegionalUptimeRun.findOne({
    _id: task.regionalUptimeRunId,
    taskId: task._id, monitorId: task.regionalUptimeMonitorId, status: { $in: ['queued', 'running'] }
  }).session(session);
  const monitor = await RegionalUptimeMonitor.findOne({
    _id: task.regionalUptimeMonitorId,
    clientId: task.clientId
  }).session(session);
  if (!run || !monitor || monitor.inFlightRuns < 1 || monitor.inFlightCredits < run.costCredits) {
    throw fail('Monitor run binding or reserved budget is invalid', 409, 'MONITOR_RUN_BINDING');
  }
  const pf = publicFetch || payload.publicFetch;
  const rd = payload.resultData || {};
  const firstExec = Array.isArray(rd.executions) ? rd.executions[0] : null;
  const status = Number.isInteger(payload.statusCode)
    ? payload.statusCode
    : (Number.isInteger(pf?.httpStatus) ? pf.httpStatus : payload.statusCode);
  const hasHttpResponse = Number.isInteger(status) && status >= 100 && status <= 599;
  const statusMatched = hasHttpResponse && status === run.expectedStatusCode;
  let contentMatched = null;
  if (monitor.expectedContent) {
    if (!hasHttpResponse) {
      contentMatched = false;
    } else {
      const bodyText = String(pf?.content || pf?.textPreview || rd.content || '');
      contentMatched = bodyText.toLowerCase().includes(monitor.expectedContent.toLowerCase());
    }
  }
  const expected = Boolean(statusMatched && (contentMatched === null || contentMatched === true));

  const errStr = String(
    rd.error ||
    pf?.error ||
    (!hasHttpResponse ? '' : !statusMatched
      ? `Expected HTTP ${run.expectedStatusCode}; received HTTP ${status}`
      : (contentMatched === false ? `Expected content "${monitor.expectedContent}" not found` : ''))
  );
  let failureCategory = null;
  let outcomeCategory = 'available';
  if (!hasHttpResponse) {
    const evidence = classifyUptimeFailureReason(errStr);
    failureCategory = evidence?.category || 'target_unreachable';
    outcomeCategory = evidence?.kind === 'check_error' ? 'check_error' : 'target_unavailable';
  } else if (!statusMatched) {
    failureCategory = 'http_error';
    outcomeCategory = status >= 500 ? 'target_unavailable' : 'unexpected_response';
  } else if (contentMatched === false) {
    failureCategory = 'content_mismatch';
    outcomeCategory = 'unexpected_response';
  } else if (
    monitor.latencyThresholdMs &&
    Number.isFinite(payload.latencyMs) &&
    payload.latencyMs > monitor.latencyThresholdMs
  ) {
    outcomeCategory = 'degraded_performance';
  }

  run.status = hasHttpResponse ? 'completed' : 'failed';
  run.httpStatus = hasHttpResponse ? status : null;
  run.responseLatencyMs = Number.isFinite(payload.latencyMs)
    ? payload.latencyMs
    : (Number.isFinite(pf?.totalTimeMs) ? pf.totalTimeMs : null);
  run.dnsLookupMs = Number.isFinite(Number(rd.dnsLookupMs ?? firstExec?.dnsLookupMs))
    ? Number(rd.dnsLookupMs ?? firstExec?.dnsLookupMs)
    : null;
  run.tcpConnectMs = Number.isFinite(Number(rd.tcpConnectMs ?? firstExec?.tcpConnectMs))
    ? Number(rd.tcpConnectMs ?? firstExec?.tcpConnectMs)
    : null;
  run.tlsHandshakeMs = Number.isFinite(Number(rd.tlsHandshakeMs ?? firstExec?.tlsHandshakeMs))
    ? Number(rd.tlsHandshakeMs ?? firstExec?.tlsHandshakeMs)
    : null;
  run.ttfbMs = Number.isFinite(Number(rd.ttfbMs ?? firstExec?.ttfbMs ?? pf?.ttfbMs))
    ? Number(rd.ttfbMs ?? firstExec?.ttfbMs ?? pf?.ttfbMs)
    : null;
  run.contentDownloadMs = Number.isFinite(Number(rd.contentDownloadMs ?? firstExec?.contentDownloadMs))
    ? Number(rd.contentDownloadMs ?? firstExec?.contentDownloadMs)
    : null;
  run.failureCategory = failureCategory;
  run.outcomeCategory = outcomeCategory;
  run.contentMatched = contentMatched;
  const checkError = outcomeCategory === 'check_error';
  run.availabilitySuccess = hasHttpResponse ? expected : (checkError ? null : false);
  run.errorReason = hasHttpResponse
    ? (expected
      ? null
      : (!statusMatched
        ? `Expected HTTP ${run.expectedStatusCode}; received HTTP ${status}`
        : `Expected content "${monitor.expectedContent}" was not matched`))
    : (checkError ? describeUptimeCheckError(errStr) : safeError(rd.error || pf?.error || 'No valid HTTP response was received'));
  if (checkError) logger.warn({ runId: String(run._id), reason: safeError(errStr) }, 'Uptime check could not run');
  run.nodeRegion = (node?.egressVerified && node.egressCountryName && node.egressCountryName !== 'Unknown')
    ? node.egressCountryName
    : (node?.region || payload?.observedExitCountry || 'Cloud');
  run.observedExitCountryCode = (node?.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
    ? node.egressCountryCode
    : (payload?.observedExitCountryCode || 'UNKNOWN');
  run.observedConnectionClass = node?.egressConnectionClass && node.egressConnectionClass !== 'unknown'
    ? node.egressConnectionClass
    : (node?.externalVpnDetected ? 'vpn' : (node?.egressVerified ? 'direct' : (payload?.observedConnectionClass || 'unknown')));
  run.observedExternalVpn = Boolean(node?.externalVpnDetected);
  run.executionNodeId = node?._id || null;
  run.executionSource = (() => {
    const rawSrc = String(payload?.executionSource || '').trim().toLowerCase();
    if (['node', 'cloud', 'external', 'hybrid'].includes(rawSrc)) return rawSrc;
    const cls = String(run.observedConnectionClass || '').toLowerCase();
    if (cls === 'cloud' || String(run.nodeRegion || '').toLowerCase() === 'cloud') return 'cloud';
    if (cls.startsWith('external_')) return 'external';
    if (node?._id) return 'node';
    return null;
  })();
  run.completedAt = new Date();
  await run.save({ session });

  const prefs = normalizeAlertPreferences(monitor.alertPreferences);
  const prevConsecutive = Number(monitor.consecutiveFailures || 0);
  const nowTs = run.completedAt;
  const cooldownMs = (prefs.cooldownMinutes || 0) * 60_000;
  const inCooldown = monitor.lastAlertedAt && (nowTs.getTime() - new Date(monitor.lastAlertedAt).getTime()) < cooldownMs;

  let alertDecision = null;
  if (run.availabilitySuccess === false) {
    monitor.consecutiveFailures = prevConsecutive + 1;
    const peerRuns = await fetchPeerTargetRuns({
      clientId: monitor.clientId,
      targetUrl: monitor.targetUrl,
      excludeMonitorId: monitor._id,
      minTime: new Date(nowTs.getTime() - CORROBORATION_WINDOW_MS),
      maxTime: new Date(nowTs.getTime() + CORROBORATION_WINDOW_MS),
      session,
    });
    const corroboration = findIndependentCorroboration({ run, monitor, peerRuns });
    const ver = classifyProbeVerification({
      run,
      monitor,
      consecutiveFailures: monitor.consecutiveFailures,
      corroboration,
    });
    const regionText = run.nodeRegion || monitor.targetRegion;
    if (
      prefs.notifyOnDown &&
      monitor.consecutiveFailures >= prefs.consecutiveFailuresThreshold &&
      (!inCooldown || prevConsecutive < prefs.consecutiveFailuresThreshold)
    ) {
      monitor.lastAlertedAt = nowTs;
      const msg = ver.verificationStatus === 'confirmed_outage'
        ? `${monitor.targetUrl} failed in ${regionText} (${outcomeCategory}) and was independently corroborated by ${corroboration.corroborationCount} other source(s): ${corroboration.corroboratedBy.slice(0, 3).join(', ')}.`
        : ver.verificationStatus === 'repeated_probe_failure'
          ? `${monitor.targetUrl} failed ${monitor.consecutiveFailures} consecutive single-monitor check(s) in ${regionText} (${outcomeCategory}): ${run.errorReason || 'Unavailable'}. No independent corroboration yet — confirm from a second region or probe source before treating as a confirmed outage.`
          : `${monitor.targetUrl} recorded a single probe failure in ${regionText} (${outcomeCategory}): ${run.errorReason || 'Unavailable'}. Await follow-up or independent corroboration before confirming an outage.`;
      alertDecision = {
        shouldAlert: true,
        eventKey: `regional_uptime:${monitor._id}:down:${run._id}`,
        type: 'monitor_outage',
        title: `${ver.verificationLabel} (${regionText})`,
        relatedType: 'regional_uptime_monitor',
        relatedId: monitor._id,
        link: incidentLink(monitor, run),
        skipEmail: prefs.emailEnabled === false,
        message: msg,
      };
    }
  } else if (outcomeCategory === 'degraded_performance') {
    monitor.consecutiveFailures = 0;
    if (prefs.notifyOnDegraded && !inCooldown) {
      monitor.lastAlertedAt = nowTs;
      alertDecision = {
        shouldAlert: true,
        eventKey: `regional_uptime:${monitor._id}:slow:${run._id}`,
        type: 'monitor_alert',
        title: `Latency Threshold Exceeded (${run.nodeRegion || monitor.targetRegion})`,
        relatedType: 'regional_uptime_monitor',
        relatedId: monitor._id,
        skipEmail: prefs.emailEnabled === false,
        message: `${monitor.targetUrl} responded in ${run.responseLatencyMs}ms (threshold ${monitor.latencyThresholdMs}ms) from ${run.nodeRegion || monitor.targetRegion}.`,
      };
    }
  } else if (run.availabilitySuccess === true) {
    monitor.consecutiveFailures = 0;
    if (prefs.notifyOnRecovery && prevConsecutive >= prefs.consecutiveFailuresThreshold) {
      monitor.lastAlertedAt = nowTs;
      alertDecision = {
        shouldAlert: true,
        eventKey: `regional_uptime:${monitor._id}:recovered:${run._id}`,
        type: 'monitor_recovery',
        title: `Uptime Recovered (${run.nodeRegion || monitor.targetRegion})`,
        relatedType: 'regional_uptime_monitor',
        relatedId: monitor._id,
        link: incidentLink(monitor, run),
        skipEmail: prefs.emailEnabled === false,
        message: `${monitor.targetUrl} recovered in ${run.nodeRegion || monitor.targetRegion} (HTTP ${run.httpStatus}).`,
      };
    }
  }

  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= run.costCredits;
  if (hasHttpResponse) {
    monitor.completedRuns += 1;
    monitor.spentCredits += run.costCredits;
  } else {
    monitor.failedRuns += 1;
    if (monitor.status === 'active') monitor.availableCredits += run.costCredits;
    else {
      monitor.refundedCredits += run.costCredits;
      await refundCredits({
        userId: monitor.clientId, taskId: monitor._id, amount: run.costCredits,
        description: 'Unexecuted regional uptime run credits returned',
        idempotencyKey: `regional-uptime-run-refund:${run._id}`, session
      });
    }
  }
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
    }, session).catch(() => { });
  }
  run._alertDecision = alertDecision;
  return run;
};

export const failRegionalUptimeRun = async ({ task, reason, session }) => {
  if (!task?.regionalUptimeRunId) return false;
  const run = await RegionalUptimeRun.findOne({
    _id: task.regionalUptimeRunId,
    taskId: task._id, monitorId: task.regionalUptimeMonitorId, status: { $in: ['queued', 'running'] }
  }).session(session);
  if (!run) return false;
  const monitor = await RegionalUptimeMonitor.findById(run.monitorId).session(session);
  if (!monitor || monitor.inFlightRuns < 1 || monitor.inFlightCredits < run.costCredits) return false;
  // A failure of the website is only recorded with evidence for it. Anything else is NetShare's own problem.
  const evidence = classifyUptimeFailureReason(reason);
  const checkError = evidence?.kind !== 'target';
  run.status = 'failed';
  run.availabilitySuccess = checkError ? null : false;
  run.failureCategory = evidence?.category || 'internal_error';
  run.outcomeCategory = checkError ? 'check_error' : 'target_unavailable';
  run.errorReason = checkError ? describeUptimeCheckError(reason) : safeError(reason);
  if (checkError) logger.warn({ runId: String(run._id), reason: safeError(reason) }, 'Uptime check could not run');
  run.completedAt = new Date();
  await run.save({ session });
  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= run.costCredits;
  monitor.failedRuns += 1;
  if (monitor.status === 'active') monitor.availableCredits += run.costCredits;
  else {
    monitor.refundedCredits += run.costCredits;
    await refundCredits({
      userId: monitor.clientId, taskId: monitor._id, amount: run.costCredits,
      description: 'Unexecuted regional uptime run credits returned',
      idempotencyKey: `regional-uptime-run-refund:${run._id}`, session
    });
  }
  await maybeFinishMonitor(monitor, session);
  return true;
};

export const CORROBORATION_WINDOW_MS = 10 * 60_000;

export const deriveProbeSource = (run) => {
  const cls = String(run?.observedConnectionClass || '').toLowerCase();
  const reg = String(run?.nodeRegion || run?.region || '').trim();
  if (cls === 'cloud' || reg.toLowerCase() === 'cloud') return 'NetShare Cloud';
  if (cls === 'external_probe') return 'External Probe';
  if (cls === 'external_lighthouse') return 'External Lighthouse';
  if (cls === 'vpn') return 'Android Node (VPN)';
  if (cls === 'direct') return 'Android Node (Direct)';
  if (reg && reg.toLowerCase() !== 'unknown') return 'Android Node';
  return 'Unknown';
};


export const deriveExecutionClass = (run) => {
  const src = String(run?.executionSource || '').trim().toLowerCase();
  if (src === 'cloud') return 'cloud';
  if (src === 'external') return 'external';
  if (src === 'node') return 'node';
  const cls = String(run?.observedConnectionClass || '').trim().toLowerCase();
  const reg = String(run?.nodeRegion || run?.region || '').trim().toLowerCase();
  if (cls === 'cloud' || reg === 'cloud') return 'cloud';
  if (cls === 'external_probe' || cls === 'external_lighthouse') return 'external';
  if (cls === 'direct' || cls === 'vpn' || run?.executionNodeId) return 'node';
  if (reg && reg !== 'unknown') return 'node';
  return 'unknown';
};

/**
 * Checks whether a target-side failed probe is independently corroborated by at least one
 * genuinely independent failure on the same URL within the corroboration window.
 *
 * Strict independence rules:
 * - Multiple retries from one monitor or same taskId are NEVER independent.
 * - Multiple monitors executing on the SAME Android node (executionNodeId) are NEVER independent.
 * - Multiple monitors both executing on NetShare Cloud ('cloud') are NEVER independent.
 * - check errors (NetShare could not run the check) NEVER corroborate target outages.
 * - Independent corroboration requires EITHER:
 *     (a) a distinct execution source class (e.g. node vs cloud, node vs external, cloud vs external), OR
 *     (b) a distinct verified non-cloud region (with distinct taskId and distinct executionNodeId when known).
 */
export const findIndependentCorroboration = ({
  run,
  monitor = null,
  peerRuns = [],
  windowMs = CORROBORATION_WINDOW_MS,
}) => {
  const runTime = new Date(run?.completedAt || run?.scheduledAt || 0).getTime();
  if (!Number.isFinite(runTime) || runTime <= 0) {
    return { corroborated: false, corroborationCount: 0, corroboratedBy: [] };
  }
  const selfTaskId = run?.taskId ? String(run.taskId) : null;
  const selfNodeId = run?.executionNodeId ? String(run.executionNodeId) : null;
  const selfExecClass = deriveExecutionClass(run);
  const selfRegion = String(run?.nodeRegion || run?.region || monitor?.targetRegion || '').trim().toLowerCase();
  const selfSource = deriveProbeSource(run).toLowerCase();
  const seenKeys = new Set();
  const corroboratedBy = [];

  for (const peer of Array.isArray(peerRuns) ? peerRuns : []) {
    if (!peer || peer.availabilitySuccess !== false) continue;
    if (isUptimeCheckError(peer)) continue;
    if (!['completed', 'failed'].includes(peer.status)) continue;
    const peerTime = new Date(peer.completedAt || peer.scheduledAt || 0).getTime();
    if (!Number.isFinite(peerTime) || Math.abs(peerTime - runTime) > windowMs) continue;

    // 1. Multiple records or retries from the same execution taskId are NEVER independent
    const peerTaskId = peer?.taskId ? String(peer.taskId) : null;
    if (selfTaskId && peerTaskId && selfTaskId === peerTaskId) continue;

    // 2. Two runs from the exact same Android node are NEVER independent (even across different monitors)
    const peerNodeId = peer?.executionNodeId ? String(peer.executionNodeId) : null;
    if (selfNodeId && peerNodeId && selfNodeId === peerNodeId) continue;

    const peerExecClass = deriveExecutionClass(peer);
    const peerRegion = String(peer.nodeRegion || peer.region || '').trim();
    const peerRegionLower = peerRegion.toLowerCase();
    const peerSource = deriveProbeSource(peer);
    const peerSourceLower = peerSource.toLowerCase();

    // 3. Two runs on the shared NetShare Cloud server are NEVER independent
    if (selfExecClass === 'cloud' && peerExecClass === 'cloud') continue;

    // 4. Reject unknown execution classes unless both have distinct explicit node IDs & distinct verified regions
    if (selfExecClass === 'unknown' || peerExecClass === 'unknown') {
      const hasDistinctExplicitNodes = Boolean(selfNodeId && peerNodeId && selfNodeId !== peerNodeId);
      const hasDistinctVerifiedRegions = Boolean(
        selfRegion && peerRegionLower && selfRegion !== 'unknown' && peerRegionLower !== 'unknown' &&
        selfRegion !== 'cloud' && peerRegionLower !== 'cloud' && selfRegion !== peerRegionLower
      );
      if (!hasDistinctExplicitNodes || !hasDistinctVerifiedRegions) continue;
    }

    // 5. Require genuine source-class independence OR distinct verified non-cloud regions
    const isDistinctSourceClass = selfExecClass !== peerExecClass && selfExecClass !== 'unknown' && peerExecClass !== 'unknown';
    const isDistinctVerifiedRegion = Boolean(
      selfRegion && peerRegionLower &&
      selfRegion !== 'unknown' && peerRegionLower !== 'unknown' &&
      selfRegion !== 'cloud' && peerRegionLower !== 'cloud' &&
      selfRegion !== peerRegionLower
    );
    if (!isDistinctSourceClass && !isDistinctVerifiedRegion) continue;

    // 6. Never let the exact same monitor + region + source label corroborate itself
    if (peerRegionLower === selfRegion && peerSourceLower === selfSource) continue;

    const dedupeKey = `${peerExecClass}::${peerNodeId || peerRegionLower}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    corroboratedBy.push(`${peerRegion || 'Unknown region'} (${peerSource})`);
  }

  return {
    corroborated: corroboratedBy.length > 0,
    corroborationCount: corroboratedBy.length,
    corroboratedBy,
  };
};

export const classifyProbeVerification = ({
  run,
  monitor = null,
  consecutiveFailures = 0,
  corroboration = null,
}) => {
  if (!run || run.status === 'queued' || run.status === 'running') {
    return { verificationStatus: 'pending', verificationLabel: 'Pending', isTargetOutage: false };
  }
  const oc = deriveRunOutcome(run, monitor);
  if (oc === 'check_error') {
    return { verificationStatus: 'check_error', verificationLabel: 'Check error', isTargetOutage: false };
  }
  if (run.availabilitySuccess === true) {
    if (oc === 'degraded_performance') {
      return { verificationStatus: 'degraded', verificationLabel: 'Degraded Performance', isTargetOutage: false };
    }
    return { verificationStatus: 'operational', verificationLabel: 'Operational', isTargetOutage: false };
  }
  if (corroboration?.corroborated) {
    return { verificationStatus: 'confirmed_outage', verificationLabel: 'Confirmed Outage', isTargetOutage: true };
  }
  if (Number(consecutiveFailures) >= 2) {
    return { verificationStatus: 'repeated_probe_failure', verificationLabel: 'Repeated Probe Failure', isTargetOutage: true };
  }
  return { verificationStatus: 'probe_failure', verificationLabel: 'Probe Failure', isTargetOutage: true };
};

export const enrichRunsWithVerification = (runs = [], monitor = null, peerRuns = []) => {
  const asc = [...runs].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
  let streak = 0;
  const enrichedBySeq = new Map();

  for (const run of asc) {
    const oc = deriveRunOutcome(run, monitor);
    let currentStreak = streak;
    let corroboration = { corroborated: false, corroborationCount: 0, corroboratedBy: [] };

    if (run.status === 'completed' || run.status === 'failed') {
      if (oc === 'check_error') {
        // A check that could not run is neither downtime nor part of a failure streak.
        currentStreak = 0;
      } else if (run.availabilitySuccess === false) {
        streak += 1;
        currentStreak = streak;
        corroboration = findIndependentCorroboration({ run, monitor, peerRuns });
      } else if (run.availabilitySuccess === true) {
        streak = 0;
        currentStreak = 0;
      }
    }

    const ver = classifyProbeVerification({
      run,
      monitor,
      consecutiveFailures: currentStreak,
      corroboration,
    });

    enrichedBySeq.set(run.sequence, {
      ...run,
      ...presentCheckError(run, oc),
      probeSource: deriveProbeSource(run),
      consecutiveFailures: currentStreak,
      corroborationCount: corroboration.corroborationCount,
      corroboratedBy: corroboration.corroboratedBy,
      verificationStatus: ver.verificationStatus,
      verificationLabel: ver.verificationLabel,
      isTargetOutage: ver.isTargetOutage,
    });
  }

  return runs.map(run => enrichedBySeq.get(run.sequence) || run);
};

const fetchPeerTargetRuns = async ({ clientId, targetUrl, excludeMonitorId, minTime, maxTime, session = null }) => {
  if (!clientId || !targetUrl) return [];
  const peerMonitorQuery = RegionalUptimeMonitor.find({
    clientId,
    targetUrl,
    deletedAt: null,
    ...(excludeMonitorId ? { _id: { $ne: excludeMonitorId } } : {}),
  }).select('_id targetRegion');
  if (session) peerMonitorQuery.session(session);
  const peerMonitors = await peerMonitorQuery.lean();
  if (!peerMonitors.length) return [];
  const peerRunsQuery = RegionalUptimeRun.find({
    monitorId: { $in: peerMonitors.map(m => m._id) },
    status: { $in: ['completed', 'failed'] },
    availabilitySuccess: false,
    ...(minTime && maxTime ? { completedAt: { $gte: minTime, $lte: maxTime } } : {}),
  }).select('taskId monitorId region nodeRegion observedExitCountryCode observedConnectionClass executionNodeId executionSource outcomeCategory failureCategory availabilitySuccess status completedAt scheduledAt').limit(200);
  if (session) peerRunsQuery.session(session);
  return peerRunsQuery.lean();
};

/** Older runs keep their stored values. When read, a check error always has one outcome and one plain-English reason. */
const presentCheckError = (run, outcome) => (outcome === 'check_error'
  ? { outcomeCategory: 'check_error', availabilitySuccess: null, errorReason: describeUptimeCheckError(run.errorReason, run.failureCategory) }
  : {});

export const deriveRunOutcome = (run, monitor) => {
  if (isUptimeCheckError(run)) return 'check_error';
  // Stored before check errors existed: "measurement failed" could hide a real failure such as a refused connection.
  if (run.httpStatus == null && ['node_unavailable', 'measurement_failed'].includes(run.outcomeCategory)) return 'target_unavailable';
  if (run.outcomeCategory && run.outcomeCategory !== 'unknown') return run.outcomeCategory;
  if (run.status === 'queued' || run.status === 'running') return 'unknown';
  if (run.availabilitySuccess === true) {
    if (monitor?.latencyThresholdMs && Number.isFinite(run.responseLatencyMs) && run.responseLatencyMs > monitor.latencyThresholdMs) {
      return 'degraded_performance';
    }
    return 'available';
  }
  if (run.httpStatus != null && run.httpStatus >= 100 && run.httpStatus < 500) {
    return 'unexpected_response';
  }
  if (run.status === 'failed' && run.httpStatus == null) {
    return ['target_unreachable', 'dns_failure', 'tls_failure', 'timeout'].includes(run.failureCategory) ? 'target_unavailable' : 'check_error';
  }
  return run.availabilitySuccess === false ? 'target_unavailable' : 'unknown';
};

export const uptimeSummary = (runs, monitor = null, now = new Date(), peerRuns = []) => {
  const enrichedAll = enrichRunsWithVerification(runs, monitor, peerRuns);
  const samples = enrichedAll.filter(run => ['completed', 'failed'].includes(run.status));
  const latency = samples.map(run => run.responseLatencyMs).filter(Number.isFinite).sort((a, b) => a - b);
  const passed = samples.filter(run => run.availabilitySuccess === true).length;
  const testedRegions = [...new Set(samples.map(r => r.nodeRegion || r.region || monitor?.targetRegion).filter(Boolean))];

  const outcomeBreakdown = {
    available: 0,
    degraded_performance: 0,
    target_unavailable: 0,
    unexpected_response: 0,
    check_error: 0,
    scheduled_missed: 0,
    unknown: 0,
  };
  let targetMeasuredChecks = 0;
  let targetHealthyChecks = 0;

  for (const run of samples) {
    const oc = deriveRunOutcome(run, monitor);
    outcomeBreakdown[oc] = (outcomeBreakdown[oc] || 0) + 1;
    if (['available', 'degraded_performance', 'target_unavailable', 'unexpected_response'].includes(oc)) {
      targetMeasuredChecks += 1;
      if (oc === 'available' || oc === 'degraded_performance') {
        targetHealthyChecks += 1;
      }
    }
  }

  let scheduledExpectedChecks = samples.length;
  if (monitor?.createdAt && monitor?.intervalMinutes) {
    const endWindowMs = monitor.terminalAt ? new Date(monitor.terminalAt).getTime() : new Date(now).getTime();
    const startWindowMs = new Date(monitor.createdAt).getTime();
    if (Number.isFinite(startWindowMs) && Number.isFinite(endWindowMs) && endWindowMs >= startWindowMs) {
      const intervalMs = monitor.intervalMinutes * 60_000;
      const elapsedSlots = Math.floor((endWindowMs - startWindowMs) / intervalMs) + 1;
      scheduledExpectedChecks = Math.min(monitor.maxRuns || elapsedSlots, Math.max(samples.length, elapsedSlots));
    }
  }
  const missedIntervals = Math.max(0, scheduledExpectedChecks - targetMeasuredChecks);
  outcomeBreakdown.scheduled_missed = missedIntervals;
  const monitoringCoveragePercent = scheduledExpectedChecks > 0
    ? Number(Math.min(100, (targetMeasuredChecks / scheduledExpectedChecks) * 100).toFixed(2))
    : null;
  const observedAvailabilityPercent = targetMeasuredChecks > 0
    ? Number(((targetHealthyChecks / targetMeasuredChecks) * 100).toFixed(2))
    : null;

  const bucketMap = new Map();
  for (const run of samples.filter(item => deriveRunOutcome(item, monitor) !== 'check_error')) {
    const date = new Date(run.completedAt || run.scheduledAt);
    const key = date.toISOString().slice(0, 10);
    const bucket = bucketMap.get(key) || { date: key, checks: 0, successes: 0, latencyTotalMs: 0, latencySamples: 0 };
    bucket.checks += 1;
    if (run.availabilitySuccess) bucket.successes += 1;
    if (Number.isFinite(run.responseLatencyMs)) { bucket.latencyTotalMs += run.responseLatencyMs; bucket.latencySamples += 1; }
    bucketMap.set(key, bucket);
  }
  const trends = [...bucketMap.values()].sort((a, b) => a.date.localeCompare(b.date)).map(bucket => ({
    date: bucket.date,
    checks: bucket.checks,
    uptimePercent: Number((bucket.successes / bucket.checks * 100).toFixed(2)),
    averageLatencyMs: bucket.latencySamples ? Number((bucket.latencyTotalMs / bucket.latencySamples).toFixed(2)) : null,
  }));
  const incidents = [];
  let activeIncident = null;
  for (const run of [...samples].sort((a, b) => (a.sequence || 0) - (b.sequence || 0))) {
    const oc = deriveRunOutcome(run, monitor);
    const at = run.completedAt || run.scheduledAt;
    const regionLabel = run.nodeRegion || run.region || monitor?.targetRegion || 'Unknown';
    if (oc === 'check_error') {
      // A check that could not run neither opens nor closes an incident.
      continue;
    }
    if (run.availabilitySuccess === false) {
      if (!activeIncident) {
        activeIncident = {
          startedAt: at,
          lastObservedAt: at,
          resolvedAt: null,
          durationMs: null,
          ongoing: true,
          checkCount: 1,
          startSequence: run.sequence,
          endSequence: run.sequence,
          affectedRegions: [regionLabel],
          classification: oc,
          verificationStatus: run.verificationStatus || 'probe_failure',
          verificationLabel: run.verificationLabel || 'Probe Failure',
          corroborationCount: run.corroborationCount || 0,
          corroboratedBy: run.corroboratedBy || [],
          lastHttpStatus: run.httpStatus ?? null,
          lastErrorReason: run.errorReason || null,
          failureEvidence: [{
            sequence: run.sequence,
            region: regionLabel,
            probeSource: run.probeSource || deriveProbeSource(run),
            httpStatus: run.httpStatus ?? null,
            reason: run.errorReason || oc,
            verificationLabel: run.verificationLabel || 'Probe Failure',
            at,
          }],
        };
        incidents.push(activeIncident);
      } else {
        activeIncident.checkCount += 1;
        activeIncident.endSequence = run.sequence;
        activeIncident.lastObservedAt = at;
        if (!activeIncident.affectedRegions.includes(regionLabel)) activeIncident.affectedRegions.push(regionLabel);
        activeIncident.lastHttpStatus = run.httpStatus ?? activeIncident.lastHttpStatus;
        activeIncident.lastErrorReason = run.errorReason || activeIncident.lastErrorReason;
        if ((run.corroborationCount || 0) > (activeIncident.corroborationCount || 0)) {
          activeIncident.verificationStatus = run.verificationStatus;
          activeIncident.verificationLabel = run.verificationLabel;
          activeIncident.corroborationCount = run.corroborationCount;
          activeIncident.corroboratedBy = run.corroboratedBy || [];
        } else if (activeIncident.verificationStatus !== 'confirmed_outage') {
          activeIncident.verificationStatus = 'repeated_probe_failure';
          activeIncident.verificationLabel = 'Repeated Probe Failure';
        }
        if (activeIncident.failureEvidence.length < 10) {
          activeIncident.failureEvidence.push({
            sequence: run.sequence,
            region: regionLabel,
            probeSource: run.probeSource || deriveProbeSource(run),
            httpStatus: run.httpStatus ?? null,
            reason: run.errorReason || oc,
            verificationLabel: run.verificationLabel || 'Probe Failure',
            at,
          });
        }
      }
    } else if (run.availabilitySuccess === true && activeIncident) {
      activeIncident.resolvedAt = at;
      activeIncident.ongoing = false;
      activeIncident.durationMs = Math.max(0, new Date(at).getTime() - new Date(activeIncident.startedAt).getTime());
      activeIncident = null;
    }
  }

  const latestSample = [...samples].sort((a, b) => (b.sequence || 0) - (a.sequence || 0))[0] || null;
  const latestVerification = latestSample ? {
    status: latestSample.verificationStatus,
    label: latestSample.verificationLabel,
    consecutiveFailures: latestSample.consecutiveFailures || 0,
    corroborationCount: latestSample.corroborationCount || 0,
    corroboratedBy: latestSample.corroboratedBy || [],
    probeSource: latestSample.probeSource || deriveProbeSource(latestSample),
  } : {
    status: 'pending',
    label: 'Pending',
    consecutiveFailures: 0,
    corroborationCount: 0,
    corroboratedBy: [],
    probeSource: null,
  };

  const keyFindings = [];
  if (!samples.length) {
    keyFindings.push('No probe measurements have completed yet.');
  } else {
    if (observedAvailabilityPercent != null) {
      keyFindings.push(`Observed availability is ${observedAvailabilityPercent}% across ${targetMeasuredChecks} target check(s) from ${testedRegions.length} region${testedRegions.length === 1 ? '' : 's'} (${testedRegions.join(', ') || 'Unknown'}).`);
    } else {
      keyFindings.push('No valid target response has been measured yet — the checks so far could not run.');
    }
    if (latestVerification.status === 'confirmed_outage') {
      keyFindings.push(`Latest failure is a Confirmed Outage corroborated by ${latestVerification.corroborationCount} independent source(s): ${latestVerification.corroboratedBy.slice(0, 3).join(', ')}.`);
    } else if (latestVerification.status === 'repeated_probe_failure') {
      keyFindings.push(`Latest status is Repeated Probe Failure (${latestVerification.consecutiveFailures} consecutive failures from a single monitor without independent corroboration).`);
    } else if (latestVerification.status === 'probe_failure') {
      keyFindings.push('Latest check recorded a single Probe Failure with no independent corroboration.');
    } else if (latestVerification.status === 'check_error') {
      keyFindings.push('The latest check could not run. This is not downtime of the website.');
    } else if (latestVerification.status === 'degraded') {
      keyFindings.push('Latest target check responded successfully but exceeded your latency threshold.');
    }
    if (outcomeBreakdown.check_error > 0) {
      keyFindings.push(`${outcomeBreakdown.check_error} check(s) could not run and were left out of the uptime percentage.`);
    }
    if (testedRegions.length === 1) {
      keyFindings.push(`Only 1 region (${testedRegions[0]}) was tested; multi-region verification has not occurred.`);
    }
  }

  let recommendedAction;
  if (!samples.length) {
    recommendedAction = 'Wait for the first scheduled probe to complete or trigger Check Now to establish baseline reachability.';
  } else if (latestVerification.status === 'confirmed_outage') {
    recommendedAction = 'Investigate the target server, DNS, TLS, and upstream provider immediately — outage is independently corroborated.';
  } else if (latestVerification.status === 'repeated_probe_failure') {
    recommendedAction = 'Run a check from a second region or external probe source to corroborate whether the target is genuinely down or only unreachable from this node.';
  } else if (latestVerification.status === 'probe_failure') {
    recommendedAction = 'Monitor the next scheduled probe or run an immediate verification check before escalating a single failed probe.';
  } else if (latestVerification.status === 'check_error') {
    recommendedAction = 'Run the check again. If it keeps failing, choose automatic or cloud checks for this monitor.';
  } else if (latestVerification.status === 'degraded') {
    recommendedAction = 'Inspect server response times (TTFB) and compare against another region to diagnose latency.';
  } else {
    recommendedAction = 'Target is responding normally; continue scheduled monitoring for availability or latency regressions.';
  }

  return {
    measuredChecks: samples.length - outcomeBreakdown.check_error,
    targetMeasuredChecks,
    successfulChecks: passed,
    unavailableChecks: targetMeasuredChecks - targetHealthyChecks,
    checkErrors: outcomeBreakdown.check_error,
    failedExecutions: runs.filter(run => run.status === 'failed').length,
    scheduledExpectedChecks,
    missedIntervals,
    monitoringCoveragePercent,
    observedAvailabilityPercent,
    uptimePercent: observedAvailabilityPercent,
    testedRegionsCount: testedRegions.length,
    testedRegions,
    latestVerification,
    keyFindings,
    recommendedAction,
    outcomeBreakdown,
    averageLatencyMs: latency.length ? Number((latency.reduce((sum, item) => sum + item, 0) / latency.length).toFixed(2)) : null,
    p50LatencyMs: latency.length >= 2 ? percentile(latency, 0.5) : null,
    p95LatencyMs: latency.length >= 5 ? percentile(latency, 0.95) : null,
    percentilesMeaningful: latency.length >= 5,
    trends,
    incidents: incidents.slice().reverse(),
  };
};

export const getRegionalUptimeMonitor = async ({ monitorId, clientId, historyLimit = 100, status = null, page = 1 }) => {
  const monitor = await RegionalUptimeMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  const allRuns = await RegionalUptimeRun.find({ monitorId }).sort({ sequence: -1 }).limit(UPTIME_MONITOR_LIMITS.maxHistory).lean();
  const times = allRuns.map(r => new Date(r.completedAt || r.scheduledAt).getTime()).filter(Number.isFinite);
  const peerRuns = times.length
    ? await fetchPeerTargetRuns({
      clientId,
      targetUrl: monitor.targetUrl,
      excludeMonitorId: monitor._id,
      minTime: new Date(Math.min(...times) - CORROBORATION_WINDOW_MS),
      maxTime: new Date(Math.max(...times) + CORROBORATION_WINDOW_MS),
    })
    : [];
  const enrichedAll = enrichRunsWithVerification(allRuns, monitor, peerRuns);
  const filteredRuns = (status && status !== 'all') ? enrichedAll.filter(r => r.status === String(status)) : enrichedAll;
  const limit = Math.min(UPTIME_MONITOR_LIMITS.maxHistory, Math.max(1, Number(historyLimit) || 100));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const start = (safePage - 1) * limit;
  return {
    monitor: publicMonitor(monitor),
    summary: uptimeSummary(allRuns, monitor, new Date(), peerRuns),
    runs: filteredRuns.slice(start, start + limit).map(({ __v, taskId, ...run }) => run),
    pagination: { total: filteredRuns.length, page: safePage, limit, pages: Math.max(1, Math.ceil(filteredRuns.length / limit)) },
  };
};

const RECENT_CHECKS = 30;

/** The last checks of every monitor, newest first, so a list can show how each website is doing without opening it. */
const recentChecks = monitorIds => Promise.all(monitorIds.map(monitorId => RegionalUptimeRun.find({ monitorId })
  .select('-_id sequence status scheduledAt completedAt httpStatus responseLatencyMs availabilitySuccess outcomeCategory failureCategory errorReason').sort({ sequence: -1 }).limit(RECENT_CHECKS).lean()));

export const listRegionalUptimeMonitors = async ({ clientId, limit = 100, page = 1, status = null, region = null, projectId = null, q = '' } = {}) => {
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
  const monitors = await RegionalUptimeMonitor.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .skip((safePage - 1) * safeLimit)
    .limit(safeLimit)
    .lean();
  const recent = await recentChecks(monitors.map(monitor => monitor._id));
  return monitors.map((monitor, index) => {
    const { __v, clientId: ownerId, ...safe } = monitor;
    return { ...safe, recentRuns: recent[index] };
  });
};

export const pauseRegionalUptimeMonitor = async ({ monitorId, clientId, adminOverride = false, now = new Date() }) => {
  if (!adminOverride) ensureRegionalUptimeMonitorEnabled();
  const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
  const monitor = await RegionalUptimeMonitor.findOne(filter);
  if (!monitor) return null;
  if (monitor.status !== 'active') return { monitor: publicMonitor(monitor), paused: false };
  monitor.status = 'paused';
  monitor.pausedAt = now;
  monitor.nextRunAt = null;
  await monitor.save();
  return { monitor: publicMonitor(monitor), paused: true };
};

export const resumeRegionalUptimeMonitor = async ({ monitorId, clientId, adminOverride = false, now = new Date() }) => {
  if (!adminOverride) ensureRegionalUptimeMonitorEnabled();
  const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
  const monitor = await RegionalUptimeMonitor.findOne(filter);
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

export const cancelRegionalUptimeMonitor = async ({ monitorId, clientId, adminOverride = false }) => {
  return runTransaction(async session => {
    const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
    const monitor = await RegionalUptimeMonitor.findOne(filter).session(session);
    if (!monitor) return null;
    if (!['active', 'paused'].includes(monitor.status)) return { monitor: publicMonitor(monitor), cancelled: false };
    monitor.status = 'cancelled';
    monitor.nextRunAt = null;
    monitor.terminalAt = new Date();

    const queuedRuns = await RegionalUptimeRun.find({ monitorId, status: 'queued' }).session(session);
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
    } else await monitor.save({ session });
    return { monitor: publicMonitor(monitor), cancelled: true };
  });
};

/**
 * Triggers an immediate out-of-band check on an active monitor if no check is currently in flight
 * and sufficient runs/budget remain. Sets nextRunAt = now and invokes atomic scheduler claim.
 */
export const triggerRegionalUptimeCheckNow = async ({ monitorId, clientId, now = new Date() }) => {
  ensureRegionalUptimeMonitorEnabled();
  const monitor = await RegionalUptimeMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  if (monitor.status !== 'active') {
    throw fail(`Monitor cannot run immediate check while status is ${monitor.status}`, 409, 'MONITOR_NOT_ACTIVE');
  }
  if (monitor.inFlightRuns > 0) {
    throw fail('A check is already running for this monitor; please wait for completion.', 409, 'CHECK_ALREADY_IN_FLIGHT');
  }
  if (monitor.scheduledRuns >= monitor.maxRuns || monitor.availableCredits < monitor.perRunCredits) {
    throw fail('Monitor has reached maximum runs or exhausted credit budget', 409, 'MONITOR_EXHAUSTED');
  }
  await RegionalUptimeMonitor.updateOne({ _id: monitor._id, inFlightRuns: 0 }, { $set: { nextRunAt: now } });
  const scheduled = await scheduleNextRegionalUptimeRun(monitor._id, now);
  return { triggered: Boolean(scheduled), run: scheduled?.run || null, task: scheduled?.task || null };
};

export const updateRegionalUptimeAlertPreferences = async ({ monitorId, clientId, alertPreferences }) => {
  ensureRegionalUptimeMonitorEnabled();
  const monitor = await RegionalUptimeMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  monitor.alertPreferences = normalizeAlertPreferences(alertPreferences);
  await monitor.save();
  return { monitor: publicMonitor(monitor) };
};

/**
 * Safely fails orphaned queued/running uptime checks whose tasks or nodes stalled
 * across a backend restart beyond staleMinutes, releasing inFlightRuns locks.
 */
export const recoverStaleRegionalUptimeRuns = async (now = new Date(), staleMinutes = 10) => {
  const cutoff = new Date(new Date(now).getTime() - Math.max(2, staleMinutes) * 60_000);
  const staleRuns = await RegionalUptimeRun.find({
    status: { $in: ['queued', 'running'] },
    scheduledAt: { $lte: cutoff },
  }).sort({ scheduledAt: 1 }).limit(50);
  let recovered = 0;
  for (const r of staleRuns) {
    try {
      const task = await TestingTask.findById(r.taskId);
      if (!task) continue;
      if (['settled', 'completed'].includes(task.status)) continue;
      const reason = 'Scheduled observation timed out or stalled during node allocation / backend restart recovery';
      await runTransaction(async (session) => {
        const done = await failRegionalUptimeRun({ task, reason, session });
        if (done && ['pending', 'assigned', 'running'].includes(task.status)) {
          task.status = 'failed';
          await task.save({ session });
        }
      });
      recovered += 1;
    } catch {
      // Ignore concurrent resolution race on individual stale run
    }
  }
  return recovered;
};

/**
 * Creates an Uptime Project grouping multiple target websites and available regions,
 * creating one RegionalUptimeMonitor per (url, region) with one atomic credit reservation.
 */
export const createUptimeProject = async ({ clientId, input, idempotencyKey = null, now = new Date() }) => {
  ensureRegionalUptimeMonitorEnabled();
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('Invalid project request');
  const {
    name,
    targetUrls = [],
    targetRegions = [],
    executionMode = 'auto',
    intervalMinutes = 60,
    expectedStatusCode = 200,
    latencyThresholdMs = 2000,
    expectedContent = null,
    alertPreferences = null,
    maxRunsPerMonitor = 20,
    creditLimit = null,
  } = input;

  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
    throw fail('Project name is required (max 120 characters)');
  }
  const cleanUrls = [...new Set((Array.isArray(targetUrls) ? targetUrls : []).map((u) => String(u || '').trim()).filter(Boolean))];
  const cleanRegionsInput = [...new Set((Array.isArray(targetRegions) ? targetRegions : []).map((r) => String(r || '').trim()).filter(Boolean))];
  if (cleanUrls.length === 0 || cleanUrls.length > UPTIME_MONITOR_LIMITS.maxProjectTargets) {
    throw fail(`Provide between 1 and ${UPTIME_MONITOR_LIMITS.maxProjectTargets} target URLs`);
  }
  if (cleanRegionsInput.length === 0 || cleanRegionsInput.length > UPTIME_MONITOR_LIMITS.maxProjectRegions) {
    throw fail(`Provide between 1 and ${UPTIME_MONITOR_LIMITS.maxProjectRegions} execution regions`);
  }
  const cleanExpectedContent = typeof expectedContent === 'string' && expectedContent.trim() ? expectedContent.trim() : null;
  if (cleanExpectedContent && config.publicDataFetchEnabled !== true) {
    throw fail('Content-matched uptime checks require public data fetch capability to be enabled', 400, 'SERVICE_UNAVAILABLE');
  }

  const cleanExecMode = ['auto', 'cloud', 'node'].includes(String(executionMode || 'auto').trim().toLowerCase())
    ? String(executionMode || 'auto').trim().toLowerCase()
    : 'auto';

  const normalizedRegions = [];
  const regionSources = new Map();
  for (const rawRegion of cleanRegionsInput) {
    const resolved = await resolveExecutionRegionAndSource({
      targetRegion: rawRegion,
      executionMode: cleanExecMode,
      serviceType: REGIONAL_UPTIME_MONITOR,
    });
    if (!normalizedRegions.includes(resolved.targetRegion)) {
      normalizedRegions.push(resolved.targetRegion);
      regionSources.set(resolved.targetRegion, resolved.executionSource);
    }
  }
  for (const urlStr of cleanUrls) {
    await validateRegionalUptimeTarget(urlStr);
  }

  const normalizedAlerts = normalizeAlertPreferences(alertPreferences);
  const safeInterval = Number.parseInt(intervalMinutes, 10);
  const safeStatus = Number.parseInt(expectedStatusCode, 10);
  const safeThreshold = latencyThresholdMs != null ? Number.parseInt(latencyThresholdMs, 10) : null;
  const safeMaxRuns = Math.min(UPTIME_MONITOR_LIMITS.maxRuns, Math.max(1, Number.parseInt(maxRunsPerMonitor, 10) || 20));
  if (!Number.isInteger(safeInterval) || safeInterval < UPTIME_MONITOR_LIMITS.minIntervalMinutes || safeInterval > UPTIME_MONITOR_LIMITS.maxIntervalMinutes) {
    throw fail(`Monitoring interval must be between ${UPTIME_MONITOR_LIMITS.minIntervalMinutes} and ${UPTIME_MONITOR_LIMITS.maxIntervalMinutes} minutes`);
  }
  if (!Number.isInteger(safeStatus) || safeStatus < 100 || safeStatus > 599) {
    throw fail('Expected HTTP status must be between 100 and 599');
  }

  const regionQuotes = new Map();
  for (const reg of normalizedRegions) {
    const p = await estimateTaskPrice({
      targetRegion: reg,
      executionLimit: 1,
      serviceType: cleanExpectedContent ? 'PUBLIC_DATA_FETCH' : 'performance_testing',
      executionMode: regionSources.get(reg) || 'auto',
    });
    regionQuotes.set(reg, p);
  }

  const monitorSpecs = [];
  let totalMaxBudget = 0;
  for (const targetUrl of cleanUrls) {
    for (const targetRegion of normalizedRegions) {
      const q = regionQuotes.get(targetRegion);
      const perRunCredits = q.quote.totalCredits;
      const monBudget = perRunCredits * safeMaxRuns;
      totalMaxBudget += monBudget;
      monitorSpecs.push({ targetUrl, targetRegion, perRunCredits, monBudget, pricingQuote: q.quote });
    }
  }

  const requestedLimit = creditLimit != null ? Number.parseInt(creditLimit, 10) : totalMaxBudget;
  if (!Number.isInteger(requestedLimit) || requestedLimit < monitorSpecs.reduce((s, m) => s + m.perRunCredits, 0)) {
    throw fail('Credit budget must be enough for at least one check per target/region pair');
  }
  const effectiveTotalBudget = Math.min(requestedLimit, totalMaxBudget);
  if (effectiveTotalBudget > UPTIME_MONITOR_LIMITS.maxBudgetCredits) {
    throw fail('Total project budget exceeds platform ceiling');
  }

  const projectId = new mongoose.Types.ObjectId();
  const ratio = effectiveTotalBudget / totalMaxBudget;
  let remainingToAssign = effectiveTotalBudget;

  return runTransaction(async (session) => {
    const owner = await User.findOne({
      _id: clientId,
      status: 'active',
      isVerified: true,
      role: { $in: ['platform_client', 'both'] },
    }).session(session);
    if (!owner) throw fail('Account cannot create uptime projects', 403, 'ACCOUNT_NOT_AUTHORIZED');
    const wallet = await Wallet.findOne({ userId: clientId }).session(session);
    if (!wallet || wallet.balance < effectiveTotalBudget) {
      throw fail(`Insufficient credits (${effectiveTotalBudget} credits required)`, 400, 'INSUFFICIENT_CREDITS');
    }

    const [project] = await UptimeProject.create([{
      _id: projectId,
      clientId,
      name: name.trim(),
      targetUrls: cleanUrls,
      targetRegions: normalizedRegions,
      intervalMinutes: safeInterval,
      expectedStatusCode: safeStatus,
      latencyThresholdMs: safeThreshold ?? 2000,
      expectedContent: cleanExpectedContent,
      alertPreferences: normalizedAlerts,
      creditLimit: effectiveTotalBudget,
      maxRunsPerMonitor: safeMaxRuns,
      status: 'active',
    }], { session });

    const createdMonitors = [];
    for (let idx = 0; idx < monitorSpecs.length; idx++) {
      const spec = monitorSpecs[idx];
      const isLast = idx === monitorSpecs.length - 1;
      const allocated = isLast
        ? remainingToAssign
        : Math.max(spec.perRunCredits, Math.floor(spec.monBudget * ratio));
      remainingToAssign -= allocated;
      const monId = new mongoose.Types.ObjectId();
      const [created] = await RegionalUptimeMonitor.create([{
        _id: monId,
        clientId,
        projectId,
        name: `${name.trim()} (${spec.targetRegion})`,
        ...(idx === 0 && idempotencyKey ? { clientRequestKey: `proj:${idempotencyKey}` } : {}),
        targetUrl: spec.targetUrl,
        targetRegion: spec.targetRegion,
        executionMode: cleanExecMode,
        expectedStatusCode: safeStatus,
        ...(safeThreshold != null ? { latencyThresholdMs: safeThreshold } : {}),
        ...(cleanExpectedContent ? { expectedContent: cleanExpectedContent } : {}),
        alertPreferences: normalizedAlerts,
        intervalMinutes: safeInterval,
        maxRuns: safeMaxRuns,
        perRunCredits: spec.perRunCredits,
        creditBudget: allocated,
        availableCredits: allocated,
        pricingSnapshot: spec.pricingQuote,
        status: 'active',
        nextRunAt: now,
      }], { session });

      await deductCredits({
        userId: clientId,
        taskId: monId,
        amount: allocated,
        description: `Uptime project "${name.trim()}" monitor budget (${spec.targetUrl} @ ${spec.targetRegion})`,
        idempotencyKey: `regional-uptime-reserve:${monId}`,
        session,
      });
      createdMonitors.push(publicMonitor(created));
    }

    return { project: project.toObject(), monitors: createdMonitors };
  });
};

export const listUptimeProjects = async ({ clientId }) => {
  const projects = await UptimeProject.find({ clientId, deletedAt: null }).sort({ createdAt: -1 }).lean();
  if (!projects.length) return [];
  const monitors = await RegionalUptimeMonitor.find({
    clientId,
    projectId: { $in: projects.map((p) => p._id) },
    deletedAt: null,
  }).lean();
  const monIds = monitors.map((m) => m._id);
  const runs = monIds.length
    ? await RegionalUptimeRun.find({ monitorId: { $in: monIds } }).sort({ sequence: -1 }).limit(1000).lean()
    : [];

  return projects.map((project) => {
    const pMons = monitors.filter((m) => String(m.projectId) === String(project._id));
    const pMonIdSet = new Set(pMons.map((m) => String(m._id)));
    const pRuns = runs.filter((r) => pMonIdSet.has(String(r.monitorId)));
    const summary = uptimeSummary(pRuns, pMons[0] || project);
    return {
      ...project,
      monitorCount: pMons.length,
      activeMonitorCount: pMons.filter((m) => m.status === 'active').length,
      observedAvailabilityPercent: summary.observedAvailabilityPercent,
      monitoringCoveragePercent: summary.monitoringCoveragePercent,
      ongoingIncidentsCount: summary.incidents.filter((i) => i.ongoing).length,
      averageLatencyMs: summary.averageLatencyMs,
    };
  });
};

export const getUptimeProjectDetails = async ({ projectId, clientId }) => {
  const project = await UptimeProject.findOne({ _id: projectId, clientId, deletedAt: null }).lean();
  if (!project) return null;
  const monitors = await RegionalUptimeMonitor.find({ projectId: project._id, clientId, deletedAt: null })
    .sort({ targetUrl: 1, targetRegion: 1 })
    .lean();
  const monIds = monitors.map((m) => m._id);
  const runs = monIds.length
    ? await RegionalUptimeRun.find({ monitorId: { $in: monIds } }).sort({ scheduledAt: -1 }).limit(500).lean()
    : [];

  const summary = uptimeSummary(runs, monitors[0] || project);
  const regionComparison = monitors.map((mon) => {
    const monRuns = runs.filter((r) => String(r.monitorId) === String(mon._id));
    const monSummary = uptimeSummary(monRuns, mon);
    const latest = monRuns[0] || null;
    return {
      monitorId: String(mon._id),
      targetUrl: mon.targetUrl,
      region: mon.targetRegion,
      status: mon.status,
      observedAvailabilityPercent: monSummary.observedAvailabilityPercent,
      monitoringCoveragePercent: monSummary.monitoringCoveragePercent,
      averageLatencyMs: monSummary.averageLatencyMs,
      p95LatencyMs: monSummary.p95LatencyMs,
      measuredChecks: monSummary.measuredChecks,
      latestOutcome: latest ? deriveRunOutcome(latest, mon) : 'unknown',
      latestHttpStatus: latest?.httpStatus ?? null,
      lastCheckedAt: latest?.completedAt || latest?.scheduledAt || null,
    };
  });

  return {
    project,
    monitors: monitors.map(publicMonitor),
    summary,
    regionComparison,
    recentRuns: runs.slice(0, 100).map(({ __v, taskId, ...r }) => ({ ...r, ...presentCheckError(r, deriveRunOutcome(r, null)) })),
  };
};

export const archiveUptimeProject = async ({ projectId, clientId }) => {
  const project = await UptimeProject.findOne({ _id: projectId, clientId, deletedAt: null });
  if (!project) return null;
  const monitors = await RegionalUptimeMonitor.find({ projectId: project._id, clientId, deletedAt: null });
  for (const mon of monitors) {
    if (['active', 'paused'].includes(mon.status)) {
      await cancelRegionalUptimeMonitor({ monitorId: mon._id, clientId });
    }
  }
  project.status = 'archived';
  await project.save();
  return { project: project.toObject(), archived: true };
};

const escapeHtmlUptime = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const csvCellUptime = (value) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

export const buildUptimeReportExport = async ({ monitor, summary, runs = [], format = 'csv' }) => {
  const fmt = String(format || 'csv').toLowerCase();
  const baseName = `netshare-uptime-${monitor._id}`;

  if (fmt === 'json') {
    return {
      contentType: 'application/json; charset=utf-8',
      filename: `${baseName}.json`,
      body: JSON.stringify({
        schemaVersion: 'netshare.uptime.report.v1',
        exportedAt: new Date().toISOString(),
        monitor,
        summary,
        runs,
      }, null, 2),
    };
  }

  if (fmt === 'html') {
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>NetShare Regional Uptime Report</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111; margin: 32px; line-height: 1.5; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
  th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
  th { background: #f3f4f6; }
  .box { border: 1px solid #ddd; border-left: 4px solid #059669; padding: 12px 16px; margin-bottom: 16px; background: #fafafa; }
</style></head><body>
  <h1>Regional Uptime Report</h1>
  <div class="box">
    <div><strong>Target:</strong> ${escapeHtmlUptime(monitor.targetUrl)} | <strong>Region:</strong> ${escapeHtmlUptime(monitor.targetRegion)}</div>
    <div><strong>Observed Availability:</strong> ${escapeHtmlUptime(summary.observedAvailabilityPercent != null ? `${summary.observedAvailabilityPercent}%` : 'Insufficient target checks')} | <strong>Monitoring Coverage:</strong> ${escapeHtmlUptime(summary.monitoringCoveragePercent != null ? `${summary.monitoringCoveragePercent}%` : 'N/A')} (${summary.missedIntervals || 0} missed interval(s))</div>
    <div><strong>Average Latency:</strong> ${escapeHtmlUptime(summary.averageLatencyMs != null ? `${summary.averageLatencyMs} ms` : 'N/A')}</div>
  </div>
  <h2>Incidents (${(summary.incidents || []).length})</h2>
  <table><tr><th>Started</th><th>Resolved</th><th>Duration (s)</th><th>Checks</th><th>Reason</th></tr>
    ${(summary.incidents || []).map((i) => `<tr><td>${escapeHtmlUptime(i.startedAt)}</td><td>${escapeHtmlUptime(i.ongoing ? 'Ongoing' : i.resolvedAt)}</td><td>${escapeHtmlUptime(i.durationMs != null ? Math.round(i.durationMs / 1000) : 'Ongoing')}</td><td>${escapeHtmlUptime(i.checkCount)}</td><td>${escapeHtmlUptime(i.lastErrorReason || i.classification)}</td></tr>`).join('') || '<tr><td colspan="5">No incidents recorded.</td></tr>'}
  </table>
  <h2>Recent Checks</h2>
  <table><tr><th>Region</th><th>Probe Source</th><th>Response Time</th><th>HTTP / Reason</th><th>Consecutive Failures</th><th>Verification Status</th><th>Timestamp</th></tr>
    ${runs.slice(0, 100).map((r) => `<tr><td>${escapeHtmlUptime(r.nodeRegion || r.region)}</td><td>${escapeHtmlUptime(r.probeSource || deriveProbeSource(r))}</td><td>${escapeHtmlUptime(r.responseLatencyMs != null ? `${r.responseLatencyMs} ms` : 'N/A')}</td><td>${escapeHtmlUptime(r.httpStatus != null ? `HTTP ${r.httpStatus}` : (r.errorReason || 'N/A'))}</td><td>${escapeHtmlUptime(r.consecutiveFailures ?? 0)}</td><td>${escapeHtmlUptime(r.verificationLabel || r.outcomeCategory || r.status)}</td><td>${escapeHtmlUptime(r.completedAt || r.scheduledAt)}</td></tr>`).join('')}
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
      doc.fontSize(18).text('NetShare Regional Uptime Intelligence Report');
      doc.moveDown(0.4);
      doc.fontSize(10).fillColor('#555555').text(`Target: ${monitor.targetUrl}`);
      doc.text(`Region: ${monitor.targetRegion} | Expected HTTP: ${monitor.expectedStatusCode} | Interval: ${monitor.intervalMinutes} min`);
      doc.moveDown(0.8);
      doc.fillColor('#111111').fontSize(12).text('Availability & Coverage');
      doc.fontSize(10);
      doc.text(`Observed Availability: ${summary.observedAvailabilityPercent != null ? `${summary.observedAvailabilityPercent}%` : 'Insufficient valid checks'}`);
      doc.text(`Monitoring Coverage: ${summary.monitoringCoveragePercent != null ? `${summary.monitoringCoveragePercent}%` : 'N/A'} (${summary.targetMeasuredChecks || 0}/${summary.scheduledExpectedChecks || 0} intervals)`);
      doc.text(`Average Latency: ${summary.averageLatencyMs != null ? `${summary.averageLatencyMs} ms` : 'N/A'}`);
      doc.moveDown(0.6);
      doc.fontSize(12).text(`Incidents (${(summary.incidents || []).length})`);
      doc.fontSize(10);
      if (!summary.incidents?.length) {
        doc.text('No downtime or unexpected-response incidents recorded.');
      } else {
        summary.incidents.slice(0, 15).forEach((inc) => {
          doc.text(`- ${new Date(inc.startedAt).toISOString()}: ${inc.ongoing ? 'Ongoing' : 'Resolved'} (${inc.checkCount} failed check(s)) — ${inc.lastErrorReason || inc.classification}`);
        });
      }
      doc.end();
    });
    return { contentType: 'application/pdf', filename: `${baseName}.pdf`, body: buffer };
  }

  const headers = [
    'monitorId', 'targetUrl', 'region', 'probeSource', 'sequence', 'status', 'outcomeCategory',
    'verificationStatus', 'verificationLabel', 'consecutiveFailures', 'corroborationCount',
    'httpStatus', 'responseLatencyMs', 'dnsLookupMs', 'tcpConnectMs', 'tlsHandshakeMs',
    'ttfbMs', 'contentMatched', 'nodeRegion', 'errorReason', 'scheduledAt', 'completedAt',
  ];
  const rows = (runs.length ? runs : [null]).map((r) => [
    monitor._id,
    monitor.targetUrl,
    monitor.targetRegion,
    r ? (r.probeSource || deriveProbeSource(r)) : '',
    r?.sequence ?? '',
    r?.status ?? '',
    r?.outcomeCategory ?? '',
    r?.verificationStatus ?? '',
    r?.verificationLabel ?? '',
    r?.consecutiveFailures ?? '',
    r?.corroborationCount ?? '',
    r?.httpStatus ?? '',
    r?.responseLatencyMs ?? '',
    r?.dnsLookupMs ?? '',
    r?.tcpConnectMs ?? '',
    r?.tlsHandshakeMs ?? '',
    r?.ttfbMs ?? '',
    r?.contentMatched ?? '',
    r?.nodeRegion ?? '',
    r?.errorReason ?? '',
    r?.scheduledAt ? new Date(r.scheduledAt).toISOString() : '',
    r?.completedAt ? new Date(r.completedAt).toISOString() : '',
  ]);
  const csv = `${headers.map(csvCellUptime).join(',')}\r\n${rows.map((r) => r.map(csvCellUptime).join(',')).join('\r\n')}\r\n`;
  return { contentType: 'text/csv; charset=utf-8', filename: `${baseName}.csv`, body: `\uFEFF${csv}` };
};

export default {
  REGIONAL_UPTIME_MONITOR, ensureRegionalUptimeMonitorEnabled,
  validateRegionalUptimeMonitorSubmission, validateRegionalUptimeTarget,
  createRegionalUptimeMonitor, scheduleNextRegionalUptimeRun, markRegionalUptimeRunStarted,
  settleRegionalUptimeRun, failRegionalUptimeRun, getRegionalUptimeMonitor,
  listRegionalUptimeMonitors, pauseRegionalUptimeMonitor, resumeRegionalUptimeMonitor, cancelRegionalUptimeMonitor,
  triggerRegionalUptimeCheckNow, updateRegionalUptimeAlertPreferences, recoverStaleRegionalUptimeRuns,
  createUptimeProject, listUptimeProjects, getUptimeProjectDetails, archiveUptimeProject,
  uptimeSummary, buildUptimeReportExport,
};
