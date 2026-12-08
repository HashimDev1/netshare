import mongoose from 'mongoose';
import crypto from 'crypto';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';
import TestingTask from '../models/TestingTask.js';
import Wallet from '../models/Wallet.js';
import User from '../models/User.js';
import { refundCredits, deductCredits } from './walletService.js';
import { estimateTaskPrice } from './pricingService.js';
import { resolveSupportedCountry } from './geoIpService.js';
import { ensureRegionAvailable } from './regionAvailabilityService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { percentile } from './resultEvidenceService.js';
import { SSL_CERTIFICATE_CHECK, validateSslCheckTarget } from './sslCheckService.js';
import { notifyOnce } from './notificationService.js';
import config from '../config/env.js';
import { isAllowedDevLocalhost } from '../config/localhostDevHelper.js';

export const SSL_CERTIFICATE_MONITOR = 'SSL_CERTIFICATE_MONITOR';
export const SSL_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  minWarningDays: 1,
  maxWarningDays: 90,
  maxRuns: 500,
  maxBudgetCredits: 50000,
  maxHistory: 500,
});

const fail = (message, status = 400, code = 'INVALID_SSL_MONITOR') =>
  Object.assign(new Error(message), { status, code });

const safeError = value => String(value || 'Execution did not complete').slice(0, 1000)
  .replace(/([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+/gi, '$1[redacted]')
  .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');

export const ensureSslCertificateMonitorEnabled = () => {
  if (config.sslCertificateMonitorEnabled !== true) {
    throw fail('SSL certificate monitoring is unavailable', 404, 'SERVICE_UNAVAILABLE');
  }
};

export const validateSslCertificateMonitorSubmission = input => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('Invalid monitor request');
  const allowed = new Set(['targetUrl', 'targetRegion', 'warningDays', 'intervalMinutes', 'maxRuns', 'creditBudget']);
  if (Object.keys(input).some(key => !allowed.has(key))) throw fail('Unknown monitor request fields are not permitted');
  const { targetUrl, targetRegion, warningDays = 30, intervalMinutes, maxRuns, creditBudget } = input;
  if (typeof targetUrl !== 'string' || !targetUrl.trim() || targetUrl.length > 2048) {
    throw fail('Target URL is required and must not exceed 2048 characters');
  }
  let parsed;
  try { parsed = new URL(targetUrl); } catch { throw fail('Target URL is malformed'); }
  if (parsed.username || parsed.password || parsed.hash) {
    throw fail('SSL monitors require URLs without credentials or fragments');
  }
  const devLocalhost = isAllowedDevLocalhost(parsed.hostname);
  if (parsed.protocol !== 'https:' || (!devLocalhost && parsed.port && parsed.port !== '443')) {
    throw fail('SSL monitors require public HTTPS URLs on port 443 without credentials or fragments');
  }
  if (typeof targetRegion !== 'string' || !targetRegion.trim() || targetRegion.trim().length > 80) {
    throw fail('Target region must be between 1 and 80 characters');
  }
  const country = resolveSupportedCountry(targetRegion);
  if (!country) throw fail('Target region is not supported');
  const warn = Number(warningDays);
  if (!Number.isInteger(warn) || warn < SSL_MONITOR_LIMITS.minWarningDays || warn > SSL_MONITOR_LIMITS.maxWarningDays) {
    throw fail(`Expiry warning threshold must be between ${SSL_MONITOR_LIMITS.minWarningDays} and ${SSL_MONITOR_LIMITS.maxWarningDays} days`);
  }
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < SSL_MONITOR_LIMITS.minIntervalMinutes || intervalMinutes > SSL_MONITOR_LIMITS.maxIntervalMinutes) {
    throw fail(`Monitoring interval must be between ${SSL_MONITOR_LIMITS.minIntervalMinutes} and ${SSL_MONITOR_LIMITS.maxIntervalMinutes} minutes`);
  }
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > SSL_MONITOR_LIMITS.maxRuns) {
    throw fail(`Maximum runs must be between 1 and ${SSL_MONITOR_LIMITS.maxRuns}`);
  }
  if (!Number.isInteger(creditBudget) || creditBudget < 1 || creditBudget > SSL_MONITOR_LIMITS.maxBudgetCredits) {
    throw fail(`Credit budget must be between 1 and ${SSL_MONITOR_LIMITS.maxBudgetCredits}`);
  }
  return {
    targetUrl: parsed.toString(),
    hostname: parsed.hostname.toLowerCase(),
    targetRegion: country.countryName,
    warningDays: warn,
    intervalMinutes,
    maxRuns,
    creditBudget,
  };
};

const publicMonitor = monitor => {
  const value = monitor.toObject ? monitor.toObject() : { ...monitor };
  delete value.__v;
  delete value.clientId;
  return value;
};

export const createSslCertificateMonitor = async ({ clientId, input, idempotencyKey, now = new Date() }) => {
  ensureSslCertificateMonitorEnabled();
  const submission = validateSslCertificateMonitorSubmission(input);
  if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{8,100}$/.test(idempotencyKey)) {
    throw fail('An Idempotency-Key header with 8 to 100 safe characters is required');
  }
  const requestHash = crypto.createHash('sha256').update(JSON.stringify(submission)).digest('hex');
  await validateSslCheckTarget(submission.targetUrl).catch(err => {
    throw fail(err.message, 400, err.code || 'TARGET_REJECTED');
  });
  await ensureRegionAvailable(submission.targetRegion);
  const pricing = await estimateTaskPrice({ targetRegion: submission.targetRegion, executionLimit: 1 });
  const perRunCredits = pricing.quote.totalCredits;
  if (submission.creditBudget < perRunCredits) {
    throw fail(`Credit budget must cover at least one run (${perRunCredits} credits)`);
  }
  if (submission.creditBudget > perRunCredits * submission.maxRuns) {
    throw fail(`Credit budget cannot exceed the maximum run cost of ${perRunCredits * submission.maxRuns} credits`);
  }
  const monitorId = new mongoose.Types.ObjectId();

  const create = () => runTransaction(async session => {
    const prior = await SslCertificateMonitor.findOne({ clientId, clientRequestKey: idempotencyKey }).session(session);
    if (prior) {
      if (prior.requestHash !== requestHash) throw fail('Idempotency-Key was already used for a different monitor request', 409, 'IDEMPOTENCY_CONFLICT');
      return prior;
    }
    const owner = await User.findOne({
      _id: clientId,
      status: 'active',
      isVerified: true,
      role: { $in: ['platform_client', 'both'] },
    }).session(session);
    if (!owner) throw fail('Account cannot create monitors', 403, 'ACCOUNT_NOT_AUTHORIZED');
    const wallet = await Wallet.findOne({ userId: clientId }).session(session);
    if (!wallet || wallet.balance < submission.creditBudget) {
      throw fail('Insufficient credits for the approved monitor budget', 400, 'INSUFFICIENT_CREDITS');
    }

    const [created] = await SslCertificateMonitor.create([{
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
      warningRuns: 0,
      pricingSnapshot: pricing.quote,
      status: 'active',
      nextRunAt: now,
    }], { session });
    await deductCredits({
      userId: clientId,
      taskId: monitorId,
      amount: submission.creditBudget,
      description: `SSL certificate monitor budget reserved (${submission.maxRuns} maximum runs)`,
      idempotencyKey: `ssl-monitor-reserve:${monitorId}`,
      session,
    });
    return created;
  });

  let monitor;
  try { monitor = await create(); }
  catch (error) {
    if (error.code === 11000 || error.status === 409) {
      const prior = await SslCertificateMonitor.findOne({ clientId, clientRequestKey: idempotencyKey });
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
    userId: monitor.clientId,
    taskId: monitor._id,
    amount,
    description: 'Unused SSL certificate monitor credits returned',
    idempotencyKey: `ssl-monitor-refund:${monitor._id}:${keySuffix}:${monitor.refundedCredits}`,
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

export const scheduleNextSslCertificateRun = async (monitorId, now = new Date()) => {
  ensureSslCertificateMonitorEnabled();
  const taskId = new mongoose.Types.ObjectId();
  return runTransaction(async session => {
    const candidate = await SslCertificateMonitor.findOne({
      _id: monitorId,
      status: 'active',
      nextRunAt: { $lte: now },
      inFlightRuns: 0,
      $expr: {
        $and: [
          { $lt: ['$scheduledRuns', '$maxRuns'] },
          { $gte: ['$availableCredits', '$perRunCredits'] },
        ],
      },
    }).session(session);
    if (!candidate) {
      const exhausted = await SslCertificateMonitor.findOneAndUpdate({
        _id: monitorId,
        status: 'active',
        nextRunAt: { $lte: now },
        inFlightRuns: 0,
        $expr: {
          $and: [
            { $lt: ['$scheduledRuns', '$maxRuns'] },
            { $lt: ['$availableCredits', '$perRunCredits'] },
          ],
        },
      }, { $set: { status: 'budget_exhausted', nextRunAt: null, terminalAt: now } }, { new: true, session });
      if (exhausted?.availableCredits > 0) {
        await refundAvailableCredits(exhausted, session, { keySuffix: 'budget-exhausted' });
      }
      return null;
    }

    const monitor = await SslCertificateMonitor.findOneAndUpdate({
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
    const creditsCharged = candidate.perRunCredits;
    const [task] = await TestingTask.create([{
      _id: taskId,
      clientId: monitor.clientId,
      targetUrl: monitor.targetUrl,
      method: 'GET',
      serviceType: SSL_CERTIFICATE_CHECK,
      targetRegion: monitor.targetRegion,
      executionLimit: 1,
      estimatedCost: creditsCharged,
      pricingSnapshot: monitor.pricingSnapshot,
      status: 'pending',
      sslCertificateMonitorId: monitor._id,
      sslCertificateRunCost: creditsCharged,
    }], { session });
    const [run] = await SslCertificateRun.create([{
      monitorId: monitor._id,
      clientId: monitor.clientId,
      sequence,
      taskId: task._id,
      nodeRegion: monitor.targetRegion,
      creditsCharged,
      scheduledAt: now,
      status: 'queued',
    }], { session });
    task.sslCertificateRunId = run._id;
    await task.save({ session });
    return { task, run };
  });
};

export const markSslCertificateRunStarted = async (task, now = new Date()) => {
  if (!task?.sslCertificateRunId) return false;
  const result = await SslCertificateRun.updateOne({
    _id: task.sslCertificateRunId,
    taskId: task._id,
    status: 'queued',
  }, { $set: { status: 'running', startedAt: now } });
  return result.modifiedCount === 1;
};

export const settleSslCertificateRun = async ({ task, node, sslCheck, session }) => {
  if (!task.sslCertificateRunId) return null;
  const run = await SslCertificateRun.findOne({
    _id: task.sslCertificateRunId,
    taskId: task._id,
    monitorId: task.sslCertificateMonitorId,
    status: { $in: ['queued', 'running'] },
  }).session(session);
  const monitor = await SslCertificateMonitor.findOne({
    _id: task.sslCertificateMonitorId,
    clientId: task.clientId,
  }).session(session);
  if (!run || !monitor || monitor.inFlightRuns < 1 || monitor.inFlightCredits < run.creditsCharged) {
    throw fail('SSL monitor run binding or reserved budget is invalid', 409, 'MONITOR_RUN_BINDING');
  }

  const hasAudit = Boolean(sslCheck && sslCheck.fingerprintSha256 && sslCheck.validFrom && sslCheck.validTo);
  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= run.creditsCharged;

  if (!hasAudit) {
    run.status = 'failed';
    run.certificateStatus = 'failed';
    run.errorReason = safeError(sslCheck?.error || 'TLS handshake could not inspect peer certificate');
    run.nodeRegion = (node.egressVerified && node.egressCountryName && node.egressCountryName !== 'Unknown')
      ? node.egressCountryName
      : (node.region || monitor.targetRegion);
    run.observedExitCountryCode = (node.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
      ? node.egressCountryCode
      : 'UNKNOWN';
    run.observedConnectionClass = node.egressConnectionClass && node.egressConnectionClass !== 'unknown'
      ? node.egressConnectionClass
      : (node.externalVpnDetected ? 'vpn' : (node.egressVerified ? 'direct' : 'unknown'));
    run.observedExternalVpn = Boolean(node.externalVpnDetected);
    run.completedAt = new Date();
    await run.save({ session });

    monitor.failedRuns += 1;
    monitor.lastRunAt = run.completedAt;
    if (monitor.status === 'active') monitor.availableCredits += run.creditsCharged;
    else {
      monitor.refundedCredits += run.creditsCharged;
      await refundCredits({
        userId: monitor.clientId,
        taskId: monitor._id,
        amount: run.creditsCharged,
        description: 'Unexecuted SSL certificate check credits returned',
        idempotencyKey: `ssl-monitor-run-refund:${run._id}`,
        session,
      });
    }
    await maybeFinishMonitor(monitor, session);
    return run;
  }

  const prevFingerprint = monitor.lastFingerprintSha256 || null;
  const prevIssuer = monitor.lastIssuer || null;
  const fingerprintChanged = Boolean(prevFingerprint && prevFingerprint !== sslCheck.fingerprintSha256);
  const issuerChanged = Boolean(prevIssuer && prevIssuer !== sslCheck.issuer);
  const checkTime = sslCheck.executedAt ? new Date(sslCheck.executedAt) : new Date();
  const isExpiredByDate = Boolean(sslCheck.validTo && new Date(sslCheck.validTo) <= checkTime) || sslCheck.daysRemaining <= 0;
  const isNotYetValid = Boolean(sslCheck.validFrom && new Date(sslCheck.validFrom) > checkTime);
  const expiredPhrase = /expired/i.test(sslCheck.trustError || '');

  let certStatus = 'valid';
  if (isExpiredByDate || (!sslCheck.trusted && expiredPhrase)) {
    certStatus = 'expired';
  } else if (!sslCheck.trusted || isNotYetValid) {
    certStatus = 'untrusted';
  } else if (sslCheck.daysRemaining <= monitor.warningDays) {
    certStatus = 'expiring_soon';
  } else if (fingerprintChanged) {
    certStatus = 'changed';
  }

  run.status = 'completed';
  run.certificateStatus = certStatus;
  run.trusted = sslCheck.trusted;
  run.subject = sslCheck.subject;
  run.issuer = sslCheck.issuer;
  run.fingerprintSha256 = sslCheck.fingerprintSha256;
  run.previousFingerprintSha256 = prevFingerprint;
  run.fingerprintChanged = fingerprintChanged;
  run.issuerChanged = issuerChanged;
  run.validFrom = sslCheck.validFrom;
  run.validTo = sslCheck.validTo;
  run.daysRemaining = sslCheck.daysRemaining;
  run.tlsProtocol = sslCheck.tlsProtocol;
  run.tlsHandshakeMs = sslCheck.tlsHandshakeMs;
  run.nodeRegion = (node.egressVerified && node.egressCountryName && node.egressCountryName !== 'Unknown')
    ? node.egressCountryName
    : (node.region || monitor.targetRegion);
  run.observedExitCountryCode = (node.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
    ? node.egressCountryCode
    : 'UNKNOWN';
  run.observedConnectionClass = node.egressConnectionClass && node.egressConnectionClass !== 'unknown'
    ? node.egressConnectionClass
    : (node.externalVpnDetected ? 'vpn' : (node.egressVerified ? 'direct' : 'unknown'));
  run.observedExternalVpn = Boolean(node.externalVpnDetected);
  run.errorReason = sslCheck.trustError || null;
  run.completedAt = new Date();
  await run.save({ session });

  monitor.completedRuns += 1;
  monitor.spentCredits += run.creditsCharged;
  if (certStatus !== 'valid') monitor.warningRuns += 1;
  monitor.baselineFingerprintSha256 = monitor.baselineFingerprintSha256 || sslCheck.fingerprintSha256;
  monitor.lastFingerprintSha256 = sslCheck.fingerprintSha256;
  monitor.lastIssuer = sslCheck.issuer;
  monitor.lastSubject = sslCheck.subject;
  monitor.lastValidFrom = sslCheck.validFrom;
  monitor.lastValidTo = sslCheck.validTo;
  monitor.lastDaysRemaining = sslCheck.daysRemaining;
  monitor.lastTlsProtocol = sslCheck.tlsProtocol;
  monitor.lastTlsHandshakeMs = sslCheck.tlsHandshakeMs;
  monitor.lastTrusted = sslCheck.trusted;
  monitor.lastCertificateStatus = certStatus;
  monitor.lastErrorReason = sslCheck.trustError || null;
  monitor.certificateChanged = monitor.certificateChanged || fingerprintChanged;
  monitor.lastRunAt = run.completedAt;
  await maybeFinishMonitor(monitor, session);

  if (certStatus !== 'valid') {
    await notifyOnce({
      userId: monitor.clientId,
      eventKey: `ssl_monitor:${monitor._id}:${certStatus}:${run._id}`,
      type: 'monitor_alert',
      title: certStatus === 'expired'
        ? 'SSL Certificate Expired'
        : certStatus === 'untrusted'
          ? 'SSL Certificate Untrusted / Hostname Mismatch'
          : certStatus === 'expiring_soon'
            ? 'SSL Certificate Expiring Soon'
            : 'SSL Certificate Changed',
      relatedType: 'ssl_monitor',
      relatedId: monitor._id,
      message: `${monitor.hostname || monitor.targetUrl}: status=${certStatus}${Number.isFinite(sslCheck.daysRemaining) ? `, ${sslCheck.daysRemaining} day(s) remaining` : ''}${sslCheck.trustError ? ` (${sslCheck.trustError})` : ''}.`,
    }, session).catch(() => {});
  }
  return run;
};

export const failSslCertificateRun = async ({ task, reason, session }) => {
  if (!task?.sslCertificateRunId) return false;
  const run = await SslCertificateRun.findOne({
    _id: task.sslCertificateRunId,
    taskId: task._id,
    monitorId: task.sslCertificateMonitorId,
    status: { $in: ['queued', 'running'] },
  }).session(session);
  if (!run) return false;
  const monitor = await SslCertificateMonitor.findById(run.monitorId).session(session);
  if (!monitor || monitor.inFlightRuns < 1 || monitor.inFlightCredits < run.creditsCharged) return false;

  run.status = 'failed';
  run.certificateStatus = 'failed';
  run.errorReason = safeError(reason);
  run.completedAt = new Date();
  await run.save({ session });

  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= run.creditsCharged;
  monitor.failedRuns += 1;
  monitor.lastCertificateStatus = 'failed';
  monitor.lastErrorReason = run.errorReason;
  monitor.lastRunAt = run.completedAt;
  if (monitor.status === 'active') monitor.availableCredits += run.creditsCharged;
  else {
    monitor.refundedCredits += run.creditsCharged;
    await refundCredits({
      userId: monitor.clientId,
      taskId: monitor._id,
      amount: run.creditsCharged,
      description: 'Unexecuted SSL certificate check credits returned',
      idempotencyKey: `ssl-monitor-run-refund:${run._id}`,
      session,
    });
  }
  await notifyOnce({
    userId: monitor.clientId,
    eventKey: `ssl_monitor:${run.monitorId}:failed:${run._id}`,
    type: 'monitor_alert',
    title: 'SSL Check Failed',
    relatedType: 'ssl_monitor',
    relatedId: run.monitorId,
    message: `Probe could not verify ${monitor.hostname}: ${run.errorReason}`,
  }, session).catch(() => {});
  await maybeFinishMonitor(monitor, session);
  return true;
};

const sslSummary = (runs) => {
  const samples = runs.filter(run => run.status === 'completed');
  const handshakeLatencies = samples.map(run => run.tlsHandshakeMs).filter(Number.isFinite).sort((a, b) => a - b);
  return {
    measuredChecks: samples.length,
    failedChecks: runs.filter(run => run.status === 'failed').length,
    trustedChecks: samples.filter(run => run.trusted === true).length,
    untrustedOrExpiredChecks: samples.filter(run => run.trusted === false || run.certificateStatus === 'expired').length,
    expiringSoonChecks: samples.filter(run => run.certificateStatus === 'expiring_soon').length,
    fingerprintChanges: samples.filter(run => run.fingerprintChanged === true).length,
    averageHandshakeMs: handshakeLatencies.length
      ? Number((handshakeLatencies.reduce((sum, v) => sum + v, 0) / handshakeLatencies.length).toFixed(2))
      : null,
    p95HandshakeMs: percentile(handshakeLatencies, 0.95),
  };
};

export const listSslCertificateMonitors = async ({ clientId, limit = 100 }) => {
  const monitors = await SslCertificateMonitor.find({ clientId })
    .sort({ createdAt: -1 })
    .limit(Math.min(100, Math.max(1, Number(limit) || 100)))
    .lean();
  return monitors.map(({ __v, clientId: ownerId, ...safe }) => safe);
};

export const getSslCertificateMonitor = async ({ monitorId, clientId, historyLimit = 100 }) => {
  const monitor = await SslCertificateMonitor.findOne({ _id: monitorId, clientId });
  if (!monitor) return null;
  const runs = await SslCertificateRun.find({ monitorId })
    .sort({ sequence: -1 })
    .limit(SSL_MONITOR_LIMITS.maxHistory)
    .lean();
  const limit = Math.min(SSL_MONITOR_LIMITS.maxHistory, Math.max(1, Number(historyLimit) || 100));
  return {
    monitor: publicMonitor(monitor),
    summary: sslSummary(runs),
    runs: runs.slice(0, limit).map(({ __v, taskId, clientId: ownerId, ...run }) => run),
  };
};

export const getSslCertificateHistory = async ({ monitorId, clientId, limit = 100, beforeSequence = null }) => {
  const monitor = await SslCertificateMonitor.findOne({ _id: monitorId, clientId }).select('_id');
  if (!monitor) return null;
  const query = { monitorId };
  const seq = Number(beforeSequence);
  if (Number.isInteger(seq) && seq > 0) query.sequence = { $lt: seq };
  const rows = await SslCertificateRun.find(query)
    .sort({ sequence: -1 })
    .limit(Math.min(SSL_MONITOR_LIMITS.maxHistory, Math.max(1, Number(limit) || 100)))
    .lean();
  return {
    monitorId: String(monitorId),
    runs: rows.map(({ __v, taskId, clientId: ownerId, ...run }) => run),
  };
};

export const pauseSslCertificateMonitor = async ({ monitorId, clientId, adminOverride = false, now = new Date() }) => {
  if (!adminOverride) ensureSslCertificateMonitorEnabled();
  const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
  const monitor = await SslCertificateMonitor.findOne(filter);
  if (!monitor) return null;
  if (monitor.status !== 'active') return { monitor: publicMonitor(monitor), paused: false };
  monitor.status = 'paused';
  monitor.pausedAt = now;
  monitor.nextRunAt = null;
  await monitor.save();
  return { monitor: publicMonitor(monitor), paused: true };
};

export const resumeSslCertificateMonitor = async ({ monitorId, clientId, adminOverride = false, now = new Date() }) => {
  if (!adminOverride) ensureSslCertificateMonitorEnabled();
  const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
  const monitor = await SslCertificateMonitor.findOne(filter);
  if (!monitor) return null;
  if (monitor.status !== 'paused') return { monitor: publicMonitor(monitor), resumed: false };
  if (monitor.scheduledRuns >= monitor.maxRuns || monitor.availableCredits < monitor.perRunCredits) {
    throw fail('Monitor has no remaining runs or budget to resume', 409, 'MONITOR_EXHAUSTED');
  }
  await validateSslCheckTarget(monitor.targetUrl).catch(err => {
    throw fail(err.message, 400, err.code || 'TARGET_REJECTED');
  });
  await ensureRegionAvailable(monitor.targetRegion);
  monitor.status = 'active';
  monitor.pausedAt = null;
  monitor.nextRunAt = now;
  await monitor.save();
  return { monitor: publicMonitor(monitor), resumed: true };
};

export const cancelSslCertificateMonitor = async ({ monitorId, clientId, adminOverride = false }) => {
  return runTransaction(async session => {
    const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
    const monitor = await SslCertificateMonitor.findOne(filter).session(session);
    if (!monitor) return null;
    if (!['active', 'paused'].includes(monitor.status)) return { monitor: publicMonitor(monitor), cancelled: false };
    monitor.status = 'cancelled';
    monitor.nextRunAt = null;
    monitor.terminalAt = new Date();

    const queuedRuns = await SslCertificateRun.find({ monitorId, status: 'queued' }).session(session);
    for (const run of queuedRuns) {
      const task = await TestingTask.findOne({ _id: run.taskId, status: { $in: ['pending', 'assigned'] } }).session(session);
      if (!task) continue;
      task.status = 'cancelled';
      await task.save({ session });
      run.status = 'cancelled';
      run.certificateStatus = 'failed';
      run.errorReason = 'Monitor cancelled before dispatch';
      run.completedAt = new Date();
      await run.save({ session });
      monitor.inFlightRuns = Math.max(0, monitor.inFlightRuns - 1);
      monitor.inFlightCredits = Math.max(0, monitor.inFlightCredits - run.creditsCharged);
      monitor.availableCredits += run.creditsCharged;
    }
    if (monitor.inFlightRuns === 0 && monitor.availableCredits > 0) {
      await refundAvailableCredits(monitor, session, { keySuffix: 'cancel' });
    } else await monitor.save({ session });
    return { monitor: publicMonitor(monitor), cancelled: true };
  });
};

export default {
  SSL_CERTIFICATE_MONITOR,
  SSL_MONITOR_LIMITS,
  ensureSslCertificateMonitorEnabled,
  validateSslCertificateMonitorSubmission,
  createSslCertificateMonitor,
  scheduleNextSslCertificateRun,
  markSslCertificateRunStarted,
  settleSslCertificateRun,
  failSslCertificateRun,
  listSslCertificateMonitors,
  getSslCertificateMonitor,
  getSslCertificateHistory,
  pauseSslCertificateMonitor,
  resumeSslCertificateMonitor,
  cancelSslCertificateMonitor,
};
