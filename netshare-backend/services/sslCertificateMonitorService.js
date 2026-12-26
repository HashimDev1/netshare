import mongoose from 'mongoose';
import crypto from 'crypto';
import PDFDocument from 'pdfkit';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';
import { readRenewalRhythm } from './certificateRenewalService.js';
import SslProject from '../models/SslProject.js';
import TestingTask from '../models/TestingTask.js';
import Wallet from '../models/Wallet.js';
import User from '../models/User.js';
import { refundCredits, deductCredits, canAfford } from './walletService.js';
import { estimateTaskPrice } from './pricingService.js';
import { resolveSupportedCountry } from './geoIpService.js';
import { ensureRegionAvailable } from './regionAvailabilityService.js';
import {
  resolveExecutionRegionAndSource,
  resolveScheduledTaskExecution,
} from './unifiedExecutionService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { percentile } from './resultEvidenceService.js';
import { SSL_CERTIFICATE_CHECK, validateSslCheckTarget } from './sslCheckService.js';
import { notifyOnce } from './notificationService.js';
import config from '../config/env.js';
import { isAllowedDevLocalhost } from '../config/localhostDevHelper.js';

export const SSL_CERTIFICATE_MONITOR = 'SSL_CERTIFICATE_MONITOR';
export const SSL_ANALYSIS_STATUSES = Object.freeze([
  'valid',
  'expiring_soon',
  'expired',
  'hostname_mismatch',
  'untrusted_chain',
  'self_signed',
  'renewed',
  'changed',
  'tls_handshake_failure',
  'unreachable',
]);
export const SSL_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  minWarningDays: 1,
  maxWarningDays: 90,
  maxRuns: 500,
  maxBudgetCredits: 50000,
  maxHistory: 500,
  maxProjectDomains: 25,
});

export const normalizeSslAlertPreferences = (raw = {}) => {
  const input = raw && typeof raw === 'object' ? raw : {};
  const cooldown = Number(input.cooldownMinutes);
  return {
    notifyOnExpiringSoon: input.notifyOnExpiringSoon !== false,
    notifyOnExpired: input.notifyOnExpired !== false,
    notifyOnUntrusted: input.notifyOnUntrusted !== false,
    notifyOnHostnameMismatch: input.notifyOnHostnameMismatch !== false,
    notifyOnFingerprintChange: input.notifyOnFingerprintChange !== false,
    notifyOnRenewal: input.notifyOnRenewal !== false,
    notifyOnFailure: input.notifyOnFailure !== false,
    emailEnabled: input.emailEnabled !== false,
    cooldownMinutes: Number.isInteger(cooldown) && cooldown >= 0 && cooldown <= 10080 ? cooldown : 0,
  };
};

export const classifySslFailure = ({ sslCheck, reason } = {}) => {
  const errStr = String(sslCheck?.error || reason || '').toLowerCase();
  const cat = String(sslCheck?.failureCategory || '').toLowerCase();
  const isUnreachable = cat === 'unreachable'
    || /dns|host lookup|timed out|timeout|refused|unreachable|network|socket/i.test(errStr);
  return {
    certStatus: 'failed',
    analysisStatus: isUnreachable ? 'unreachable' : 'tls_handshake_failure',
    failureCategory: isUnreachable ? 'unreachable' : 'tls_handshake_failure',
  };
};

export const classifySslAudit = ({
  sslCheck,
  monitor,
  prevFingerprint = null,
  prevIssuer = null,
  prevValidTo = null,
  checkTime = new Date(),
}) => {
  const subjectAltNames = Array.isArray(sslCheck.subjectAltNames)
    ? [...new Set(sslCheck.subjectAltNames.map((s) => String(s || '').trim()).filter(Boolean))].slice(0, 60)
    : [];
  const trustErr = String(sslCheck.trustError || '');
  const expiredPhrase = /expired/i.test(trustErr);
  const mismatchPhrase = /hostname|san|subject\s*alt|does not match|mismatch|common name/i.test(trustErr);
  const selfSignedPhrase = /self[- ]signed|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN/i.test(trustErr);

  const isExpiredByDate = Boolean(sslCheck.validTo && new Date(sslCheck.validTo) <= checkTime) || Number(sslCheck.daysRemaining) <= 0;
  const isNotYetValid = Boolean(sslCheck.validFrom && new Date(sslCheck.validFrom) > checkTime);
  const hostnameMatch = sslCheck.hostnameMatch === false || mismatchPhrase
    ? false
    : (sslCheck.hostnameMatch === true ? true : sslCheck.trusted === true);
  const isSelfSigned = Boolean(
    sslCheck.isSelfSigned
    || selfSignedPhrase
    || (sslCheck.subject && sslCheck.issuer && sslCheck.subject === sslCheck.issuer && sslCheck.trusted === false && !expiredPhrase && !mismatchPhrase)
  );
  const chainTrusted = sslCheck.chainTrusted === false
    ? false
    : (sslCheck.chainTrusted === true ? true : sslCheck.trusted === true);

  const fingerprintChanged = Boolean(prevFingerprint && prevFingerprint !== sslCheck.fingerprintSha256);
  const issuerChanged = Boolean(prevIssuer && prevIssuer !== sslCheck.issuer);
  const validToExtended = Boolean(
    prevValidTo && sslCheck.validTo && new Date(sslCheck.validTo).getTime() > new Date(prevValidTo).getTime() + 86_400_000
  );
  const effectiveTrusted = Boolean(sslCheck.trusted) && !isExpiredByDate && !isNotYetValid && hostnameMatch !== false && chainTrusted !== false && !isSelfSigned;
  const renewalDetected = Boolean(fingerprintChanged && effectiveTrusted && validToExtended);

  let certStatus = 'valid';
  let analysisStatus = 'valid';
  if (isExpiredByDate || (!sslCheck.trusted && expiredPhrase)) {
    certStatus = 'expired';
    analysisStatus = 'expired';
  } else if (hostnameMatch === false) {
    certStatus = 'untrusted';
    analysisStatus = 'hostname_mismatch';
  } else if (isSelfSigned) {
    certStatus = 'untrusted';
    analysisStatus = 'self_signed';
  } else if (!sslCheck.trusted || isNotYetValid || chainTrusted === false) {
    certStatus = 'untrusted';
    analysisStatus = 'untrusted_chain';
  } else if (Number(sslCheck.daysRemaining) <= Number(monitor?.warningDays ?? 30)) {
    certStatus = 'expiring_soon';
    analysisStatus = 'expiring_soon';
  } else if (fingerprintChanged && renewalDetected) {
    certStatus = 'changed';
    analysisStatus = 'renewed';
  } else if (fingerprintChanged) {
    certStatus = 'changed';
    analysisStatus = 'changed';
  }

  return {
    certStatus,
    analysisStatus,
    effectiveTrusted,
    subjectAltNames,
    hostnameMatch,
    chainTrusted,
    isSelfSigned,
    fingerprintChanged,
    issuerChanged,
    renewalDetected,
  };
};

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
  const allowed = new Set(['targetUrl', 'targetRegion', 'executionMode', 'warningDays', 'intervalMinutes', 'maxRuns', 'creditBudget', 'name', 'alertPreferences', 'projectId']);
  if (Object.keys(input).some(key => !allowed.has(key))) throw fail('Unknown monitor request fields are not permitted');
  const { targetUrl, targetRegion, executionMode = 'auto', warningDays = 30, intervalMinutes, maxRuns, creditBudget, name, alertPreferences, projectId } = input;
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
  const rawRegionTrimmed = typeof targetRegion === 'string' ? targetRegion.trim() : '';
  if (!rawRegionTrimmed || rawRegionTrimmed.length > 80) {
    throw fail('Target region must be between 1 and 80 characters');
  }
  let resolvedRegionName;
  if (rawRegionTrimmed.toLowerCase() === 'cloud') {
    resolvedRegionName = 'Cloud';
  } else {
    const country = resolveSupportedCountry(rawRegionTrimmed);
    if (!country) throw fail('Target region is not supported');
    resolvedRegionName = country.countryName;
  }
  const cleanExecMode = ['auto', 'cloud', 'node'].includes(String(executionMode || 'auto').trim().toLowerCase())
    ? String(executionMode || 'auto').trim().toLowerCase()
    : 'auto';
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
    ...(typeof name === 'string' && name.trim() ? { name: name.trim().slice(0, 120) } : {}),
    ...(projectId && mongoose.isValidObjectId(projectId) ? { projectId } : {}),
    alertPreferences: normalizeSslAlertPreferences(alertPreferences),
    targetUrl: parsed.toString(),
    hostname: parsed.hostname.toLowerCase(),
    targetRegion: resolvedRegionName,
    executionMode: cleanExecMode,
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
  const resolvedExec = await resolveExecutionRegionAndSource({
    targetRegion: submission.targetRegion,
    executionMode: submission.executionMode,
    serviceType: SSL_CERTIFICATE_MONITOR,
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
    if (!canAfford(wallet, submission.creditBudget)) {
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
  const preCandidate = await SslCertificateMonitor.findById(monitorId).select('targetRegion executionMode').lean();
  const resolvedExec = preCandidate
    ? await resolveScheduledTaskExecution({
        targetRegion: preCandidate.targetRegion,
        executionMode: preCandidate.executionMode || 'auto',
        serviceType: SSL_CERTIFICATE_MONITOR,
      })
    : { executionSource: 'node', targetRegion: 'Pakistan' };
  const taskId = new mongoose.Types.ObjectId();
  return runTransaction(async session => {
    const candidate = await SslCertificateMonitor.findOne({
      _id: monitorId,
      status: 'active',
      deletedAt: null,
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
      targetRegion: resolvedExec.targetRegion || monitor.targetRegion,
      executionSource: resolvedExec.executionSource,
      requestedExecutionMode: monitor.executionMode || 'auto',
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
      nodeRegion: resolvedExec.targetRegion || monitor.targetRegion,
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

export const settleSslCertificateRun = async ({ task, node, sslCheck, session, emitNotifications = true }) => {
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

  const prefs = normalizeSslAlertPreferences(monitor.alertPreferences);
  const hasAudit = Boolean(sslCheck && sslCheck.fingerprintSha256 && sslCheck.validFrom && sslCheck.validTo);
  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= run.creditsCharged;

  if (!hasAudit) {
    const failedInfo = classifySslFailure({ sslCheck });
    run.status = 'failed';
    run.certificateStatus = 'failed';
    run.analysisStatus = failedInfo.analysisStatus;
    run.failureCategory = failedInfo.failureCategory;
    run.errorReason = safeError(sslCheck?.error || 'TLS handshake could not inspect peer certificate');
    run.nodeRegion = (node?.egressVerified && node.egressCountryName && node.egressCountryName !== 'Unknown')
      ? node.egressCountryName
      : (node?.region || (task?.executionSource === 'cloud' ? 'Cloud' : monitor.targetRegion));
    run.observedExitCountryCode = (node?.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
      ? node.egressCountryCode
      : (task?.executionSource === 'cloud' ? 'CLOUD' : 'UNKNOWN');
    run.observedConnectionClass = node?.egressConnectionClass && node.egressConnectionClass !== 'unknown'
      ? node.egressConnectionClass
      : (node?.externalVpnDetected ? 'vpn' : (node?.egressVerified ? 'direct' : (task?.executionSource === 'cloud' ? 'cloud' : 'unknown')));
    run.observedExternalVpn = Boolean(node?.externalVpnDetected);
    run.completedAt = new Date();
    await run.save({ session });

    monitor.failedRuns += 1;
    monitor.lastCertificateStatus = 'failed';
    monitor.lastAnalysisStatus = failedInfo.analysisStatus;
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

    const cooldownMs = (prefs.cooldownMinutes || 0) * 60_000;
    const inCooldown = monitor.lastAlertedAt && (run.completedAt.getTime() - new Date(monitor.lastAlertedAt).getTime()) < cooldownMs;
    let alertDecision = { shouldAlert: false };
    if (prefs.notifyOnFailure && !inCooldown) {
      monitor.lastAlertedAt = run.completedAt;
      alertDecision = {
        shouldAlert: true,
        eventKey: `ssl_monitor:${monitor._id}:failed:${run._id}`,
        type: 'monitor_alert',
        title: 'SSL Check Failed',
        relatedType: 'ssl_monitor',
        relatedId: monitor._id,
        skipEmail: prefs.emailEnabled === false,
        message: `Probe could not verify ${monitor.hostname}: ${run.errorReason}`,
      };
    }

    await maybeFinishMonitor(monitor, session);
    if (emitNotifications && alertDecision.shouldAlert) {
      await notifyOnce({
        userId: monitor.clientId,
        eventKey: alertDecision.eventKey,
        type: alertDecision.type,
        title: alertDecision.title,
        relatedType: alertDecision.relatedType,
        relatedId: alertDecision.relatedId,
        skipEmail: alertDecision.skipEmail,
        message: alertDecision.message,
      }, session).catch(() => {});
    }
    run._alertDecision = alertDecision;
    return run;
  }

  const prevFingerprint = monitor.lastFingerprintSha256 || null;
  const prevIssuer = monitor.lastIssuer || null;
  const prevValidTo = monitor.lastValidTo || null;
  const checkTime = sslCheck.executedAt ? new Date(sslCheck.executedAt) : new Date();
  const classified = classifySslAudit({ sslCheck, monitor, prevFingerprint, prevIssuer, prevValidTo, checkTime });
  const {
    certStatus, analysisStatus, effectiveTrusted, subjectAltNames,
    hostnameMatch, chainTrusted, isSelfSigned, fingerprintChanged, issuerChanged, renewalDetected,
  } = classified;

  run.status = 'completed';
  run.certificateStatus = certStatus;
  run.analysisStatus = analysisStatus;
  run.trusted = effectiveTrusted;
  run.hostnameMatch = hostnameMatch;
  run.chainTrusted = chainTrusted;
  run.isSelfSigned = isSelfSigned;
  run.subject = sslCheck.subject;
  run.issuer = sslCheck.issuer;
  run.subjectAltNames = subjectAltNames;
  run.fingerprintSha256 = sslCheck.fingerprintSha256;
  run.previousFingerprintSha256 = prevFingerprint;
  run.fingerprintChanged = fingerprintChanged;
  run.issuerChanged = issuerChanged;
  run.renewalDetected = renewalDetected;
  run.validFrom = sslCheck.validFrom;
  run.validTo = sslCheck.validTo;
  run.daysRemaining = sslCheck.daysRemaining;
  run.tlsProtocol = sslCheck.tlsProtocol;
  run.tlsHandshakeMs = sslCheck.tlsHandshakeMs;
  run.nodeRegion = (node?.egressVerified && node.egressCountryName && node.egressCountryName !== 'Unknown')
    ? node.egressCountryName
    : (node?.region || (task?.executionSource === 'cloud' ? 'Cloud' : monitor.targetRegion));
  run.observedExitCountryCode = (node?.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
    ? node.egressCountryCode
    : (task?.executionSource === 'cloud' ? 'CLOUD' : 'UNKNOWN');
  run.observedConnectionClass = node?.egressConnectionClass && node.egressConnectionClass !== 'unknown'
    ? node.egressConnectionClass
    : (node?.externalVpnDetected ? 'vpn' : (node?.egressVerified ? 'direct' : (task?.executionSource === 'cloud' ? 'cloud' : 'unknown')));
  run.observedExternalVpn = Boolean(node?.externalVpnDetected);
  run.errorReason = sslCheck.trustError || (!effectiveTrusted && hostnameMatch === false ? 'Certificate does not match hostname' : null);
  run.completedAt = new Date();
  await run.save({ session });

  monitor.completedRuns += 1;
  monitor.spentCredits += run.creditsCharged;
  if (certStatus !== 'valid') monitor.warningRuns += 1;
  monitor.baselineFingerprintSha256 = monitor.baselineFingerprintSha256 || sslCheck.fingerprintSha256;
  monitor.lastFingerprintSha256 = sslCheck.fingerprintSha256;
  monitor.lastIssuer = sslCheck.issuer;
  monitor.lastSubject = sslCheck.subject;
  monitor.lastSubjectAltNames = subjectAltNames;
  monitor.lastValidFrom = sslCheck.validFrom;
  monitor.lastValidTo = sslCheck.validTo;
  monitor.lastDaysRemaining = sslCheck.daysRemaining;
  monitor.lastTlsProtocol = sslCheck.tlsProtocol;
  monitor.lastTlsHandshakeMs = sslCheck.tlsHandshakeMs;
  monitor.lastTrusted = effectiveTrusted;
  monitor.lastHostnameMatch = hostnameMatch;
  monitor.lastChainTrusted = chainTrusted;
  monitor.lastIsSelfSigned = isSelfSigned;
  monitor.lastRenewalDetected = renewalDetected;
  monitor.lastCertificateStatus = certStatus;
  monitor.lastAnalysisStatus = analysisStatus;
  monitor.lastErrorReason = run.errorReason;
  monitor.certificateChanged = monitor.certificateChanged || fingerprintChanged;
  monitor.lastRunAt = run.completedAt;

  const rhythm = await readRenewalRhythm(monitor, { session, now: run.completedAt.getTime() });
  monitor.renewalExpectedAt = rhythm?.expectedAt || null;
  // A certificate that renews itself needs no countdown: only the last days, a week of them once the renewal is late.
  const renewsByItself = Boolean(rhythm) && sslCheck.daysRemaining > (rhythm.state === 'late' ? 7 : 2);
  let alertDecision = { shouldAlert: false };
  if (rhythm?.state === 'late' && ['valid', 'expiring_soon'].includes(certStatus) && prefs.notifyOnExpiringSoon && monitor.lateRenewalToldFor !== sslCheck.fingerprintSha256) {
    // Told once for each certificate, usually long before the reminder about its last days.
    monitor.lateRenewalToldFor = sslCheck.fingerprintSha256;
    monitor.lastAlertedAt = run.completedAt;
    alertDecision = {
      shouldAlert: true,
      eventKey: `ssl_monitor:${monitor._id}:late_renewal:${sslCheck.fingerprintSha256}`,
      type: 'monitor_alert',
      title: `The certificate of ${monitor.hostname} did not renew itself`.slice(0, 160),
      relatedType: 'ssl_monitor',
      relatedId: monitor._id,
      skipEmail: prefs.emailEnabled === false,
      message: `It usually renews ${rhythm.usualDaysBefore} days before the end, and is now ${rhythm.daysLate} days late. It still works for ${sslCheck.daysRemaining} days, so visitors see nothing yet.`,
    };
  } else if (certStatus !== 'valid') {
    const allowedByPref = (
      (analysisStatus === 'expired' && prefs.notifyOnExpired)
      || (analysisStatus === 'expiring_soon' && prefs.notifyOnExpiringSoon && !renewsByItself)
      || (analysisStatus === 'hostname_mismatch' && prefs.notifyOnHostnameMismatch)
      || ((analysisStatus === 'untrusted_chain' || analysisStatus === 'self_signed') && prefs.notifyOnUntrusted)
      || (analysisStatus === 'renewed' && prefs.notifyOnRenewal)
      || (analysisStatus === 'changed' && prefs.notifyOnFingerprintChange)
    );
    const cooldownMs = (prefs.cooldownMinutes || 0) * 60_000;
    const inCooldown = monitor.lastAlertedAt && (run.completedAt.getTime() - new Date(monitor.lastAlertedAt).getTime()) < cooldownMs;
    if (allowedByPref && !inCooldown) {
      monitor.lastAlertedAt = run.completedAt;
      const title = analysisStatus === 'expired'
        ? 'SSL Certificate Expired'
        : certStatus === 'untrusted'
          ? 'SSL Certificate Untrusted / Hostname Mismatch'
          : analysisStatus === 'expiring_soon'
            ? 'SSL Certificate Expiring Soon'
            : analysisStatus === 'renewed'
              ? 'SSL Certificate Renewed'
              : 'SSL Certificate Changed';
      alertDecision = {
        shouldAlert: true,
        // The last days are announced once a day, not after every check.
        eventKey: analysisStatus === 'expiring_soon'
          ? `ssl_monitor:${monitor._id}:expiring_soon:${sslCheck.fingerprintSha256}:${run.completedAt.toISOString().slice(0, 10)}`
          : `ssl_monitor:${monitor._id}:${certStatus}:${run._id}`,
        type: 'monitor_alert',
        title,
        relatedType: 'ssl_monitor',
        relatedId: monitor._id,
        skipEmail: prefs.emailEnabled === false,
        message: `${monitor.hostname || monitor.targetUrl}: status=${analysisStatus}${Number.isFinite(sslCheck.daysRemaining) ? `, ${sslCheck.daysRemaining} day(s) remaining` : ''}${run.errorReason ? ` (${run.errorReason})` : ''}.`,
      };
    }
  }

  await maybeFinishMonitor(monitor, session);

  if (emitNotifications && alertDecision.shouldAlert) {
    await notifyOnce({
      userId: monitor.clientId,
      eventKey: alertDecision.eventKey,
      type: alertDecision.type,
      title: alertDecision.title,
      relatedType: alertDecision.relatedType,
      relatedId: alertDecision.relatedId,
      skipEmail: alertDecision.skipEmail,
      message: alertDecision.message,
    }, session).catch(() => {});
  }
  run._alertDecision = alertDecision;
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

  const failedInfo = classifySslFailure({ reason });
  run.status = 'failed';
  run.certificateStatus = 'failed';
  run.analysisStatus = failedInfo.analysisStatus;
  run.failureCategory = failedInfo.failureCategory;
  run.errorReason = safeError(reason);
  run.completedAt = new Date();
  await run.save({ session });

  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= run.creditsCharged;
  monitor.failedRuns += 1;
  monitor.lastCertificateStatus = 'failed';
  monitor.lastAnalysisStatus = failedInfo.analysisStatus;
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
  const prefs = normalizeSslAlertPreferences(monitor.alertPreferences);
  if (prefs.notifyOnFailure) {
    await notifyOnce({
      userId: monitor.clientId,
      eventKey: `ssl_monitor:${run.monitorId}:failed:${run._id}`,
      type: 'monitor_alert',
      title: 'SSL Check Failed',
      relatedType: 'ssl_monitor',
      relatedId: run.monitorId,
      skipEmail: prefs.emailEnabled === false,
      message: `Probe could not verify ${monitor.hostname}: ${run.errorReason}`,
    }, session).catch(() => {});
  }
  await maybeFinishMonitor(monitor, session);
  return true;
};

const sslSummary = (runs, monitor = null) => {
  const samples = runs.filter(run => run.status === 'completed');
  const failed = runs.filter(run => run.status === 'failed');
  const handshakeLatencies = samples.map(run => run.tlsHandshakeMs).filter(Number.isFinite).sort((a, b) => a - b);

  let scheduledExpectedChecks = runs.length;
  let missedIntervals = 0;
  let monitoringCoveragePercent = null;
  if (monitor?.createdAt && Number.isFinite(monitor.intervalMinutes) && monitor.intervalMinutes > 0) {
    const startMs = new Date(monitor.createdAt).getTime();
    const endMs = monitor.terminalAt ? new Date(monitor.terminalAt).getTime() : Date.now();
    const elapsedIntervals = Math.max(1, Math.floor((endMs - startMs) / (monitor.intervalMinutes * 60_000)) + 1);
    scheduledExpectedChecks = monitor.maxRuns ? Math.min(monitor.maxRuns, elapsedIntervals) : elapsedIntervals;
    const executedCount = samples.length + failed.length;
    missedIntervals = Math.max(0, scheduledExpectedChecks - Math.max(executedCount, monitor.scheduledRuns || 0));
    monitoringCoveragePercent = scheduledExpectedChecks > 0
      ? Number(Math.min(100, (samples.length / scheduledExpectedChecks) * 100).toFixed(1))
      : null;
  }

  return {
    measuredChecks: samples.length,
    failedChecks: failed.length,
    trustedChecks: samples.filter(run => run.trusted === true).length,
    untrustedOrExpiredChecks: samples.filter(run => run.trusted === false || run.certificateStatus === 'expired').length,
    expiringSoonChecks: samples.filter(run => run.certificateStatus === 'expiring_soon').length,
    fingerprintChanges: samples.filter(run => run.fingerprintChanged === true).length,
    renewalsDetected: samples.filter(run => run.renewalDetected === true || run.analysisStatus === 'renewed').length,
    hostnameMismatches: samples.filter(run => run.analysisStatus === 'hostname_mismatch' || run.hostnameMatch === false).length,
    selfSignedChecks: samples.filter(run => run.analysisStatus === 'self_signed' || run.isSelfSigned === true).length,
    untrustedChainChecks: samples.filter(run => run.analysisStatus === 'untrusted_chain').length,
    scheduledExpectedChecks,
    missedIntervals,
    monitoringCoveragePercent,
    averageHandshakeMs: handshakeLatencies.length
      ? Number((handshakeLatencies.reduce((sum, v) => sum + v, 0) / handshakeLatencies.length).toFixed(2))
      : null,
    p50HandshakeMs: handshakeLatencies.length >= 2 ? percentile(handshakeLatencies, 0.5) : null,
    p95HandshakeMs: handshakeLatencies.length >= 5 ? percentile(handshakeLatencies, 0.95) : null,
  };
};

export const listSslCertificateMonitors = async ({ clientId, limit = 100, projectId = null }) => {
  const query = { clientId, deletedAt: null };
  if (projectId && mongoose.isValidObjectId(projectId)) query.projectId = projectId;
  const monitors = await SslCertificateMonitor.find(query)
    .sort({ createdAt: -1 })
    .limit(Math.min(100, Math.max(1, Number(limit) || 100)))
    .lean();
  return monitors.map(({ __v, clientId: ownerId, ...safe }) => safe);
};

export const getSslCertificateMonitor = async ({ monitorId, clientId, historyLimit = 100 }) => {
  const monitor = await SslCertificateMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  const runs = await SslCertificateRun.find({ monitorId })
    .sort({ sequence: -1 })
    .limit(SSL_MONITOR_LIMITS.maxHistory)
    .lean();
  const limit = Math.min(SSL_MONITOR_LIMITS.maxHistory, Math.max(1, Number(historyLimit) || 100));
  return {
    monitor: publicMonitor(monitor),
    summary: sslSummary(runs, monitor),
    renewal: await readRenewalRhythm(monitor),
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
  await resolveExecutionRegionAndSource({
    targetRegion: monitor.targetRegion,
    executionMode: monitor.executionMode || 'auto',
    serviceType: SSL_CERTIFICATE_MONITOR,
  });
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

export const triggerSslCheckNow = async ({ monitorId, clientId, now = new Date() }) => {
  ensureSslCertificateMonitorEnabled();
  const monitor = await SslCertificateMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  if (monitor.status !== 'active') throw fail(`Monitor cannot run check while status is ${monitor.status}`, 409, 'MONITOR_NOT_ACTIVE');
  if (monitor.inFlightRuns > 0) throw fail('A check is already in flight for this monitor', 409, 'CHECK_ALREADY_IN_FLIGHT');
  if (monitor.scheduledRuns >= monitor.maxRuns || monitor.availableCredits < monitor.perRunCredits) {
    throw fail('Monitor has reached maximum runs or exhausted credit budget', 409, 'MONITOR_EXHAUSTED');
  }
  await SslCertificateMonitor.updateOne({ _id: monitor._id, inFlightRuns: 0 }, { $set: { nextRunAt: now } });
  const scheduled = await scheduleNextSslCertificateRun(monitor._id, now);
  return { triggered: Boolean(scheduled), run: scheduled?.run || null, task: scheduled?.task || null };
};

export const updateSslAlertPreferences = async ({ monitorId, clientId, alertPreferences }) => {
  ensureSslCertificateMonitorEnabled();
  const monitor = await SslCertificateMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  if (alertPreferences) {
    monitor.alertPreferences = normalizeSslAlertPreferences(alertPreferences);
  }
  await monitor.save();
  return { monitor: publicMonitor(monitor) };
};

export const recoverStaleSslCertificateRuns = async (now = new Date()) => {
  const candidates = await SslCertificateRun.find({ status: { $in: ['queued', 'running'] } }).limit(100).lean();
  let recovered = 0;
  for (const r of candidates) {
    const task = await TestingTask.findById(r.taskId).select('status completedAt').lean();
    const ageMs = now.getTime() - new Date(r.scheduledAt || r.createdAt || now).getTime();
    const taskTerminal = task && ['completed', 'failed', 'cancelled'].includes(task.status);
    if (!taskTerminal && ageMs < 15 * 60_000) continue;
    await runTransaction(async (session) => {
      const done = await failSslCertificateRun({
        task: {
          _id: r.taskId,
          sslCertificateRunId: r._id,
          sslCertificateMonitorId: r.monitorId,
        },
        reason: taskTerminal
          ? `Recovered orphaned SSL check after task ended (${task.status})`
          : 'Recovered stale SSL check run after execution timeout',
        session,
      });
      if (done) recovered += 1;
    }).catch(() => {});
  }
  return recovered;
};

export const createSslProject = async ({ clientId, input, idempotencyKey = null, now = new Date() }) => {
  ensureSslCertificateMonitorEnabled();
  const {
    name,
    targetUrls = [],
    targetRegions = [],
    warningDays = 30,
    intervalMinutes = 60,
    maxRunsPerMonitor = 10,
    creditLimit = null,
    alertPreferences = {},
  } = input || {};

  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
    throw fail('Project name is required (1–120 characters)');
  }
  if (!Array.isArray(targetUrls) || targetUrls.length === 0 || targetUrls.length > SSL_MONITOR_LIMITS.maxProjectDomains) {
    throw fail(`Provide between 1 and ${SSL_MONITOR_LIMITS.maxProjectDomains} HTTPS domain URLs`);
  }
  if (!Array.isArray(targetRegions) || targetRegions.length === 0 || targetRegions.length > 5) {
    throw fail('Select between 1 and 5 execution regions');
  }

  const cleanUrls = [];
  for (const rawUrl of targetUrls) {
    let parsed;
    try { parsed = new URL(String(rawUrl || '').trim()); } catch { throw fail(`Invalid URL: ${rawUrl}`); }
    const devLocal = isAllowedDevLocalhost(parsed.hostname);
    if (parsed.protocol !== 'https:' || (!devLocal && parsed.port && parsed.port !== '443') || parsed.username || parsed.password || parsed.hash) {
      throw fail(`SSL project requires public HTTPS URLs on port 443: ${rawUrl}`);
    }
    await validateSslCheckTarget(parsed.toString()).catch((err) => {
      throw fail(err.message, 400, err.code || 'TARGET_REJECTED');
    });
    const normUrl = parsed.toString();
    if (!cleanUrls.includes(normUrl)) cleanUrls.push(normUrl);
  }

  const normalizedRegions = [];
  const regionSources = new Map();
  for (const reg of targetRegions) {
    const resolved = await resolveExecutionRegionAndSource({
      targetRegion: reg,
      executionMode: 'auto',
      serviceType: SSL_CERTIFICATE_MONITOR,
    });
    if (!normalizedRegions.includes(resolved.targetRegion)) {
      normalizedRegions.push(resolved.targetRegion);
      regionSources.set(resolved.targetRegion, resolved.executionSource);
    }
  }

  const warn = Number(warningDays);
  if (!Number.isInteger(warn) || warn < SSL_MONITOR_LIMITS.minWarningDays || warn > SSL_MONITOR_LIMITS.maxWarningDays) {
    throw fail(`Expiry warning threshold must be between ${SSL_MONITOR_LIMITS.minWarningDays} and ${SSL_MONITOR_LIMITS.maxWarningDays} days`);
  }
  const safeInterval = Math.min(SSL_MONITOR_LIMITS.maxIntervalMinutes, Math.max(SSL_MONITOR_LIMITS.minIntervalMinutes, Number.parseInt(intervalMinutes, 10) || 60));
  const safeMaxRuns = Math.min(SSL_MONITOR_LIMITS.maxRuns, Math.max(1, Number.parseInt(maxRunsPerMonitor, 10) || 10));
  const normalizedAlerts = normalizeSslAlertPreferences(alertPreferences);

  const regionQuotes = new Map();
  for (const reg of normalizedRegions) {
    regionQuotes.set(reg, await estimateTaskPrice({
      targetRegion: reg,
      executionLimit: 1,
      executionMode: regionSources.get(reg) || 'auto',
    }));
  }

  const specs = [];
  let totalMaxBudget = 0;
  for (const targetUrl of cleanUrls) {
    const hostname = new URL(targetUrl).hostname.toLowerCase();
    for (const targetRegion of normalizedRegions) {
      const q = regionQuotes.get(targetRegion);
      const perRunCredits = q.quote.totalCredits;
      const monBudget = perRunCredits * safeMaxRuns;
      totalMaxBudget += monBudget;
      specs.push({ targetUrl, hostname, targetRegion, perRunCredits, monBudget, pricingQuote: q.quote });
    }
  }

  const requestedLimit = creditLimit != null ? Number.parseInt(creditLimit, 10) : totalMaxBudget;
  if (!Number.isInteger(requestedLimit) || requestedLimit < specs.reduce((s, m) => s + m.perRunCredits, 0)) {
    throw fail('Credit budget must cover at least one check per monitored domain');
  }
  const effectiveTotalBudget = Math.min(requestedLimit, totalMaxBudget);
  if (effectiveTotalBudget > SSL_MONITOR_LIMITS.maxBudgetCredits) {
    throw fail('Total project budget exceeds service limit');
  }

  const projectId = new mongoose.Types.ObjectId();
  const ratio = effectiveTotalBudget / totalMaxBudget;
  let remaining = effectiveTotalBudget;

  return runTransaction(async (session) => {
    const owner = await User.findOne({ _id: clientId, status: 'active', isVerified: true, role: { $in: ['platform_client', 'both'] } }).session(session);
    if (!owner) throw fail('Account cannot create monitors', 403, 'ACCOUNT_NOT_AUTHORIZED');
    const wallet = await Wallet.findOne({ userId: clientId }).session(session);
    if (!canAfford(wallet, effectiveTotalBudget)) {
      throw fail(`Insufficient credits (${effectiveTotalBudget} credits required)`, 400, 'INSUFFICIENT_CREDITS');
    }

    const [project] = await SslProject.create([{
      _id: projectId,
      clientId,
      name: name.trim(),
      targetUrls: cleanUrls,
      hostnames: cleanUrls.map((u) => new URL(u).hostname.toLowerCase()),
      targetRegions: normalizedRegions,
      warningDays: warn,
      intervalMinutes: safeInterval,
      maxRunsPerMonitor: safeMaxRuns,
      creditLimit: effectiveTotalBudget,
      alertPreferences: normalizedAlerts,
      status: 'active',
    }], { session });

    const createdMonitors = [];
    for (let idx = 0; idx < specs.length; idx++) {
      const spec = specs[idx];
      const isLast = idx === specs.length - 1;
      const alloc = isLast ? remaining : Math.max(spec.perRunCredits, Math.floor(spec.monBudget * ratio));
      remaining -= alloc;
      const monId = new mongoose.Types.ObjectId();
      const [created] = await SslCertificateMonitor.create([{
        _id: monId,
        clientId,
        projectId,
        name: `${name.trim()} — ${spec.hostname}`,
        ...(idx === 0 && idempotencyKey ? { clientRequestKey: `sslproj:${idempotencyKey}` } : {}),
        targetUrl: spec.targetUrl,
        hostname: spec.hostname,
        targetRegion: spec.targetRegion,
        warningDays: warn,
        intervalMinutes: safeInterval,
        maxRuns: safeMaxRuns,
        perRunCredits: spec.perRunCredits,
        creditBudget: alloc,
        availableCredits: alloc,
        alertPreferences: normalizedAlerts,
        pricingSnapshot: spec.pricingQuote,
        status: 'active',
        nextRunAt: now,
      }], { session });
      await deductCredits({
        userId: clientId,
        taskId: monId,
        amount: alloc,
        description: `SSL project "${name.trim()}" monitor (${spec.hostname})`,
        idempotencyKey: `ssl-monitor-reserve:${monId}`,
        session,
      });
      createdMonitors.push(publicMonitor(created));
    }

    return { project: project.toObject(), monitors: createdMonitors };
  });
};

export const listSslProjects = async ({ clientId }) => {
  const projects = await SslProject.find({ clientId, deletedAt: null }).sort({ createdAt: -1 }).lean();
  if (!projects.length) return [];
  const monitors = await SslCertificateMonitor.find({
    clientId,
    projectId: { $in: projects.map((p) => p._id) },
    deletedAt: null,
  }).lean();
  return projects.map((project) => {
    const pMons = monitors.filter((m) => String(m.projectId) === String(project._id));
    const attentionCount = pMons.filter((m) => ['expired', 'untrusted', 'expiring_soon', 'changed', 'failed'].includes(m.lastCertificateStatus)).length;
    return {
      ...project,
      monitorCount: pMons.length,
      activeMonitorCount: pMons.filter((m) => m.status === 'active').length,
      attentionRequiredCount: attentionCount,
      healthyCount: pMons.filter((m) => m.lastCertificateStatus === 'valid').length,
    };
  });
};

export const getSslProjectDetails = async ({ projectId, clientId }) => {
  const project = await SslProject.findOne({ _id: projectId, clientId, deletedAt: null }).lean();
  if (!project) return null;
  const monitors = await SslCertificateMonitor.find({ projectId: project._id, clientId, deletedAt: null }).lean();
  const runs = monitors.length
    ? await SslCertificateRun.find({ monitorId: { $in: monitors.map((m) => m._id) } }).sort({ scheduledAt: -1 }).limit(300).lean()
    : [];
  const attentionRows = monitors.map((m) => ({
    monitorId: String(m._id),
    hostname: m.hostname,
    targetUrl: m.targetUrl,
    targetRegion: m.targetRegion,
    certificateStatus: m.lastCertificateStatus || 'pending',
    analysisStatus: m.lastAnalysisStatus || m.lastCertificateStatus || 'pending',
    daysRemaining: m.lastDaysRemaining ?? null,
    validTo: m.lastValidTo || null,
    issuer: m.lastIssuer || null,
    hostnameMatch: m.lastHostnameMatch ?? null,
    chainTrusted: m.lastChainTrusted ?? null,
    isSelfSigned: Boolean(m.lastIsSelfSigned),
    renewalDetected: Boolean(m.lastRenewalDetected),
    requiresAttention: ['expired', 'untrusted', 'expiring_soon', 'changed', 'failed'].includes(m.lastCertificateStatus),
    lastRunAt: m.lastRunAt || null,
  }));
  return {
    project,
    monitors: monitors.map(publicMonitor),
    attentionSummary: attentionRows,
    summary: sslSummary(runs, monitors[0] || project),
    recentRuns: runs.slice(0, 100).map(({ __v, taskId, ...r }) => r),
  };
};

export const archiveSslProject = async ({ projectId, clientId }) => {
  const project = await SslProject.findOne({ _id: projectId, clientId, deletedAt: null });
  if (!project) return null;
  const monitors = await SslCertificateMonitor.find({ projectId: project._id, clientId, deletedAt: null });
  for (const mon of monitors) {
    if (['active', 'paused'].includes(mon.status)) {
      await cancelSslCertificateMonitor({ monitorId: mon._id, clientId });
    }
  }
  project.status = 'archived';
  await project.save();
  return { project: project.toObject(), archived: true };
};

const escHtmlSsl = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const csvCellSsl = (value) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

export const buildSslReportExport = async ({ monitor, summary, runs = [], format = 'csv' }) => {
  const fmt = String(format || 'csv').toLowerCase();
  const baseName = `netshare-ssl-${monitor.hostname || monitor._id}`;
  const scopeNote = 'Certificate & TLS connection monitoring only — confirms transport certificate validity, expiry, issuer, and hostname trust; does not audit cipher-suite strength or full website security.';

  if (fmt === 'json') {
    return {
      contentType: 'application/json; charset=utf-8',
      filename: `${baseName}.json`,
      body: JSON.stringify({
        schemaVersion: 'netshare.ssl.report.v1',
        exportedAt: new Date().toISOString(),
        monitoringScope: scopeNote,
        monitor,
        summary,
        runs,
      }, null, 2),
    };
  }
  if (fmt === 'html') {
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>NetShare SSL Certificate Report — ${escHtmlSsl(monitor.hostname)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111; margin: 32px; line-height: 1.5; }
  .box { border: 1px solid #ddd; border-left: 4px solid #059669; padding: 12px 16px; margin-bottom: 18px; background: #fafafa; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
  th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
  th { background: #f3f4f6; }
  .note { font-size: 12px; color: #555; margin-top: 8px; }
</style></head><body>
  <h1>SSL Certificate Monitoring Report</h1>
  <div class="box">
    <div><strong>Hostname:</strong> ${escHtmlSsl(monitor.hostname)} | <strong>Region:</strong> ${escHtmlSsl(monitor.targetRegion)}</div>
    <div><strong>Analysis Status:</strong> ${escHtmlSsl(monitor.lastAnalysisStatus || monitor.lastCertificateStatus || 'pending')} | <strong>Days Remaining:</strong> ${escHtmlSsl(monitor.lastDaysRemaining ?? 'N/A')} | <strong>Trusted:</strong> ${escHtmlSsl(monitor.lastTrusted === true ? 'Yes' : monitor.lastTrusted === false ? 'No' : 'Pending')}</div>
    <div><strong>Issuer:</strong> ${escHtmlSsl(monitor.lastIssuer || 'N/A')} | <strong>Protocol:</strong> ${escHtmlSsl(monitor.lastTlsProtocol || 'N/A')}</div>
    <div><strong>Coverage:</strong> ${escHtmlSsl(summary.monitoringCoveragePercent != null ? `${summary.monitoringCoveragePercent}%` : 'N/A')} | <strong>SANs:</strong> ${escHtmlSsl((monitor.lastSubjectAltNames || []).join(', ') || 'None recorded')}</div>
    <div class="note">${escHtmlSsl(scopeNote)}</div>
  </div>
  <h2>Check History</h2>
  <table><tr><th>#</th><th>Analysis</th><th>Trusted</th><th>Days Left</th><th>TLS</th><th>Issuer</th><th>Timestamp</th></tr>
    ${runs.slice(0, 100).map((r) => `<tr><td>${escHtmlSsl(r.sequence)}</td><td>${escHtmlSsl(r.analysisStatus || r.certificateStatus)}</td><td>${escHtmlSsl(r.trusted == null ? '—' : (r.trusted ? 'Yes' : 'No'))}</td><td>${escHtmlSsl(r.daysRemaining ?? '—')}</td><td>${escHtmlSsl(r.tlsProtocol || '—')}</td><td>${escHtmlSsl(r.issuer || '—')}</td><td>${escHtmlSsl(r.completedAt || r.scheduledAt)}</td></tr>`).join('')}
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
      doc.fontSize(18).text('NetShare SSL Certificate Intelligence Report');
      doc.moveDown(0.4);
      doc.fontSize(10).fillColor('#555555').text(`Hostname: ${monitor.hostname} | Region: ${monitor.targetRegion}`);
      doc.text(`Status: ${monitor.lastAnalysisStatus || monitor.lastCertificateStatus || 'pending'} | Days Remaining: ${monitor.lastDaysRemaining ?? 'N/A'} | Trusted: ${monitor.lastTrusted === true ? 'Yes' : 'No'}`);
      doc.text(`Issuer: ${monitor.lastIssuer || 'N/A'} | TLS Protocol: ${monitor.lastTlsProtocol || 'N/A'}`);
      if (monitor.lastSubjectAltNames?.length) {
        doc.text(`Subject Alt Names (SAN): ${monitor.lastSubjectAltNames.slice(0, 10).join(', ')}`);
      }
      doc.moveDown(0.6);
      doc.fontSize(9).fillColor('#666666').text(scopeNote);
      doc.moveDown(0.8);
      doc.fillColor('#111111').fontSize(12).text('Recent Check History');
      doc.fontSize(10);
      runs.slice(0, 15).forEach((r) => {
        doc.text(`- Check #${r.sequence}: [${r.analysisStatus || r.certificateStatus}] daysLeft=${r.daysRemaining ?? 'N/A'}, trusted=${r.trusted ?? 'N/A'}, protocol=${r.tlsProtocol || 'N/A'}`);
      });
      doc.end();
    });
    return { contentType: 'application/pdf', filename: `${baseName}.pdf`, body: buffer };
  }
  const headers = ['monitorId', 'hostname', 'targetRegion', 'sequence', 'certificateStatus', 'analysisStatus', 'trusted', 'hostnameMatch', 'chainTrusted', 'isSelfSigned', 'renewalDetected', 'daysRemaining', 'validFrom', 'validTo', 'issuer', 'subjectAltNames', 'fingerprintSha256', 'tlsProtocol', 'tlsHandshakeMs', 'completedAt'];
  const rows = (runs.length ? runs : [null]).map((r) => [
    monitor._id, monitor.hostname, monitor.targetRegion, r?.sequence ?? '', r?.certificateStatus ?? '', r?.analysisStatus ?? '',
    r?.trusted ?? '', r?.hostnameMatch ?? '', r?.chainTrusted ?? '', r?.isSelfSigned ?? '', r?.renewalDetected ?? '',
    r?.daysRemaining ?? '', r?.validFrom ? new Date(r.validFrom).toISOString() : '', r?.validTo ? new Date(r.validTo).toISOString() : '',
    r?.issuer ?? '', Array.isArray(r?.subjectAltNames) ? r.subjectAltNames.join('; ') : '', r?.fingerprintSha256 ?? '',
    r?.tlsProtocol ?? '', r?.tlsHandshakeMs ?? '', r?.completedAt ? new Date(r.completedAt).toISOString() : '',
  ]);
  const csv = `${headers.map(csvCellSsl).join(',')}\r\n${rows.map((r) => r.map(csvCellSsl).join(',')).join('\r\n')}\r\n`;
  return { contentType: 'text/csv; charset=utf-8', filename: `${baseName}.csv`, body: `\uFEFF${csv}` };
};

export default {
  SSL_CERTIFICATE_MONITOR,
  SSL_ANALYSIS_STATUSES,
  SSL_MONITOR_LIMITS,
  normalizeSslAlertPreferences,
  classifySslFailure,
  classifySslAudit,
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
  triggerSslCheckNow,
  updateSslAlertPreferences,
  recoverStaleSslCertificateRuns,
  createSslProject,
  listSslProjects,
  getSslProjectDetails,
  archiveSslProject,
  buildSslReportExport,
};
