import { percentile } from './resultEvidenceService.js';
import mongoose from 'mongoose';
import crypto from 'crypto';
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
import { runTransaction } from '../lib/mongoTransaction.js';
import { notifyOnce } from './notificationService.js';
import config from '../config/env.js';
import { isAllowedDevLocalhost } from '../config/localhostDevHelper.js';

export const REGIONAL_UPTIME_MONITOR = 'REGIONAL_UPTIME_MONITOR';
export const UPTIME_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  maxRuns: 500,
  maxBudgetCredits: 50000,
  maxHistory: 500,
});

const fail = (message, status = 400, code = 'INVALID_UPTIME_MONITOR') =>
  Object.assign(new Error(message), { status, code });
const safeError = value => String(value || 'Execution did not complete').slice(0, 1000)
  .replace(/([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+/gi, '$1[redacted]')
  .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');

export const ensureRegionalUptimeMonitorEnabled = () => {
  if (config.regionalUptimeMonitorEnabled !== true) throw fail('Regional uptime monitoring is unavailable', 404, 'SERVICE_UNAVAILABLE');
};

export const validateRegionalUptimeMonitorSubmission = input => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('Invalid monitor request');
  const allowed = new Set(['targetUrl', 'targetRegion', 'expectedStatusCode', 'latencyThresholdMs', 'intervalMinutes', 'maxRuns', 'creditBudget']);
  if (Object.keys(input).some(key => !allowed.has(key))) throw fail('Unknown monitor request fields are not permitted');
  const { targetUrl, targetRegion, expectedStatusCode, latencyThresholdMs, intervalMinutes, maxRuns, creditBudget } = input;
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
  if (typeof targetRegion !== 'string' || !targetRegion.trim() || targetRegion.trim().length > 80) throw fail('Target region must be between 1 and 80 characters');
  const country = resolveSupportedCountry(targetRegion);
  if (!country) throw fail('Target region is not supported');
  const region = country.countryName;
  if (!Number.isInteger(expectedStatusCode) || expectedStatusCode < 100 || expectedStatusCode > 599) throw fail('Expected HTTP status must be an integer from 100 to 599');
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < UPTIME_MONITOR_LIMITS.minIntervalMinutes || intervalMinutes > UPTIME_MONITOR_LIMITS.maxIntervalMinutes) {
    throw fail(`Monitoring interval must be between ${UPTIME_MONITOR_LIMITS.minIntervalMinutes} and ${UPTIME_MONITOR_LIMITS.maxIntervalMinutes} minutes`);
  }
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > UPTIME_MONITOR_LIMITS.maxRuns) throw fail(`Maximum runs must be between 1 and ${UPTIME_MONITOR_LIMITS.maxRuns}`);
  if (!Number.isInteger(creditBudget) || creditBudget < 1 || creditBudget > UPTIME_MONITOR_LIMITS.maxBudgetCredits) throw fail(`Credit budget must be between 1 and ${UPTIME_MONITOR_LIMITS.maxBudgetCredits}`);
  if (latencyThresholdMs != null && (!Number.isInteger(latencyThresholdMs) || latencyThresholdMs < 50 || latencyThresholdMs > 120000)) {
    throw fail('Latency alert threshold must be an integer between 50 and 120000 ms');
  }
  return {
    targetUrl: parsed.toString(),
    targetRegion: region,
    expectedStatusCode,
    ...(latencyThresholdMs != null ? { latencyThresholdMs } : {}),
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
  await ensureRegionAvailable(submission.targetRegion);
  const pricing = await estimateTaskPrice({ targetRegion: submission.targetRegion, executionLimit: 1 });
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
  const taskId = new mongoose.Types.ObjectId();
  return runTransaction(async session => {
    const candidate = await RegionalUptimeMonitor.findOne({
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
    const [task] = await TestingTask.create([{
      _id: taskId,
      clientId: monitor.clientId,
      targetUrl: monitor.targetUrl,
      method: 'GET',
      serviceType: 'performance_testing',
      targetRegion: monitor.targetRegion,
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
      region: monitor.targetRegion,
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

export const settleRegionalUptimeRun = async ({ task, node, payload, session }) => {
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
  const status = payload.statusCode;
  const hasHttpResponse = Number.isInteger(status) && status >= 100 && status <= 599;
  const expected = hasHttpResponse && status === run.expectedStatusCode;
  const rd = payload.resultData || {};
  const errStr = String(rd.error || (!expected && hasHttpResponse ? `Expected HTTP ${run.expectedStatusCode}; received HTTP ${status}` : ''));
  let failureCategory = null;
  if (!hasHttpResponse) {
    if (/\bunverified|region\b/i.test(errStr)) failureCategory = 'unverified_region';
    else if (/\b(?:dns|nxdomain|unknownhost|enotfound)\b/i.test(errStr)) failureCategory = 'dns_failure';
    else if (/\b(?:tls|ssl|cert|handshake|pkix)\b/i.test(errStr)) failureCategory = 'tls_failure';
    else if (/\b(?:timeout|timed out|etimedout)\b/i.test(errStr)) failureCategory = 'timeout';
    else if (/\b(?:node|webrtc|ice|offline|route_expired|no\s+eligible)\b/i.test(errStr)) failureCategory = 'node_unavailable';
    else failureCategory = 'target_unreachable';
  } else if (!expected) {
    failureCategory = 'http_error';
  }

  run.status = hasHttpResponse ? 'completed' : 'failed';
  run.httpStatus = hasHttpResponse ? status : null;
  run.responseLatencyMs = Number.isFinite(payload.latencyMs) ? payload.latencyMs : null;
  run.dnsLookupMs = Number.isFinite(Number(rd.dnsLookupMs)) ? Number(rd.dnsLookupMs) : null;
  run.tcpConnectMs = Number.isFinite(Number(rd.tcpConnectMs)) ? Number(rd.tcpConnectMs) : null;
  run.tlsHandshakeMs = Number.isFinite(Number(rd.tlsHandshakeMs)) ? Number(rd.tlsHandshakeMs) : null;
  run.ttfbMs = Number.isFinite(Number(rd.ttfbMs)) ? Number(rd.ttfbMs) : null;
  run.failureCategory = failureCategory;
  run.availabilitySuccess = hasHttpResponse ? expected : false;
  run.errorReason = hasHttpResponse
    ? (expected ? null : `Expected HTTP ${run.expectedStatusCode}; received HTTP ${status}`)
    : safeError(rd.error || 'No valid HTTP response was received');
  run.nodeRegion = (node.egressVerified && node.egressCountryName && node.egressCountryName !== 'Unknown')
    ? node.egressCountryName
    : (node.region || null);
  run.observedExitCountryCode = (node.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
    ? node.egressCountryCode
    : 'UNKNOWN';
  run.observedConnectionClass = node.egressConnectionClass && node.egressConnectionClass !== 'unknown'
    ? node.egressConnectionClass
    : (node.externalVpnDetected ? 'vpn' : (node.egressVerified ? 'direct' : 'unknown'));
  run.observedExternalVpn = Boolean(node.externalVpnDetected);
  run.completedAt = new Date();
  await run.save({ session });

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

  if (run.availabilitySuccess === false) {
    await notifyOnce({
      userId: monitor.clientId,
      eventKey: `regional_uptime:${monitor._id}:down:${run._id}`,
      type: 'monitor_alert',
      title: `Regional Outage (${run.nodeRegion || monitor.targetRegion})`,
      relatedType: 'regional_uptime_monitor',
      relatedId: monitor._id,
      message: `${monitor.targetUrl} failed check in ${run.nodeRegion || monitor.targetRegion} (${failureCategory || 'error'}): ${run.errorReason || 'Unavailable'}`,
    }, session).catch(() => {});
  } else if (
    monitor.latencyThresholdMs &&
    run.responseLatencyMs != null &&
    run.responseLatencyMs > monitor.latencyThresholdMs
  ) {
    await notifyOnce({
      userId: monitor.clientId,
      eventKey: `regional_uptime:${monitor._id}:slow:${run._id}`,
      type: 'monitor_alert',
      title: `Latency Threshold Exceeded (${run.nodeRegion || monitor.targetRegion})`,
      relatedType: 'regional_uptime_monitor',
      relatedId: monitor._id,
      message: `${monitor.targetUrl} responded in ${run.responseLatencyMs}ms (threshold ${monitor.latencyThresholdMs}ms) from ${run.nodeRegion || monitor.targetRegion}.`,
    }, session).catch(() => {});
  }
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
  run.status = 'failed';
  run.availabilitySuccess = false;
  run.errorReason = safeError(reason);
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

const uptimeSummary = runs => {
  // A completed HTTP response or a terminal execution failure is an uptime
  // sample. Cancelled-before-dispatch records are administrative events and
  // are excluded from the denominator.
  const samples = runs.filter(run => ['completed', 'failed'].includes(run.status));
  const latency = samples.map(run => run.responseLatencyMs).filter(Number.isFinite).sort((a, b) => a - b);
  const passed = samples.filter(run => run.availabilitySuccess === true).length;
  const bucketMap = new Map();
  for (const run of samples) {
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
    const at = run.completedAt || run.scheduledAt;
    if (run.availabilitySuccess === false) {
      if (!activeIncident) {
        activeIncident = {
          startedAt: at,
          resolvedAt: null,
          durationMs: null,
          ongoing: true,
          checkCount: 1,
          startSequence: run.sequence,
          endSequence: run.sequence,
          lastHttpStatus: run.httpStatus ?? null,
          lastErrorReason: run.errorReason || null,
        };
        incidents.push(activeIncident);
      } else {
        activeIncident.checkCount += 1;
        activeIncident.endSequence = run.sequence;
        activeIncident.lastHttpStatus = run.httpStatus ?? activeIncident.lastHttpStatus;
        activeIncident.lastErrorReason = run.errorReason || activeIncident.lastErrorReason;
      }
    } else if (run.availabilitySuccess === true && activeIncident) {
      activeIncident.resolvedAt = at;
      activeIncident.ongoing = false;
      activeIncident.durationMs = Math.max(0, new Date(at).getTime() - new Date(activeIncident.startedAt).getTime());
      activeIncident = null;
    }
  }
  return {
    measuredChecks: samples.length,
    successfulChecks: passed,
    unavailableChecks: samples.length - passed,
    failedExecutions: runs.filter(run => run.status === 'failed').length,
    uptimePercent: samples.length ? Number((passed / samples.length * 100).toFixed(2)) : null,
    averageLatencyMs: latency.length ? Number((latency.reduce((sum, item) => sum + item, 0) / latency.length).toFixed(2)) : null,
    p50LatencyMs: percentile(latency, 0.5),
    p95LatencyMs: percentile(latency, 0.95),
    trends,
    incidents: incidents.slice().reverse(),
  };
};

export const getRegionalUptimeMonitor = async ({ monitorId, clientId, historyLimit = 100, status = null, page = 1 }) => {
  const monitor = await RegionalUptimeMonitor.findOne({ _id: monitorId, clientId });
  if (!monitor) return null;
  const runFilter = { monitorId };
  if (status && status !== 'all') runFilter.status = String(status);
  const allRuns = await RegionalUptimeRun.find({ monitorId }).sort({ sequence: -1 }).limit(UPTIME_MONITOR_LIMITS.maxHistory).lean();
  const filteredRuns = (status && status !== 'all') ? allRuns.filter(r => r.status === String(status)) : allRuns;
  const limit = Math.min(UPTIME_MONITOR_LIMITS.maxHistory, Math.max(1, Number(historyLimit) || 100));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const start = (safePage - 1) * limit;
  return {
    monitor: publicMonitor(monitor),
    summary: uptimeSummary(allRuns),
    runs: filteredRuns.slice(start, start + limit).map(({ __v, taskId, ...run }) => run),
    pagination: { total: filteredRuns.length, page: safePage, limit, pages: Math.max(1, Math.ceil(filteredRuns.length / limit)) },
  };
};

export const listRegionalUptimeMonitors = async ({ clientId, limit = 100, page = 1, status = null, region = null, q = '' } = {}) => {
  const query = { clientId };
  if (status && status !== 'all') query.status = String(status);
  if (region && region !== 'all') query.targetRegion = String(region);
  if (typeof q === 'string' && q.trim()) {
    const escaped = q.trim().slice(0, 200).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.targetUrl = { $regex: escaped, $options: 'i' };
  }
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const monitors = await RegionalUptimeMonitor.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .skip((safePage - 1) * safeLimit)
    .limit(safeLimit)
    .lean();
  return monitors.map(monitor => {
    const { __v, clientId: ownerId, ...safe } = monitor;
    return safe;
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

export default {
  REGIONAL_UPTIME_MONITOR, ensureRegionalUptimeMonitorEnabled,
  validateRegionalUptimeMonitorSubmission, validateRegionalUptimeTarget,
  createRegionalUptimeMonitor, scheduleNextRegionalUptimeRun, markRegionalUptimeRunStarted,
  settleRegionalUptimeRun, failRegionalUptimeRun, getRegionalUptimeMonitor,
  listRegionalUptimeMonitors, pauseRegionalUptimeMonitor, resumeRegionalUptimeMonitor, cancelRegionalUptimeMonitor,
};
