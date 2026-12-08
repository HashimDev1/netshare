import config from '../config/env.js';
import { getTurnDiagnostics, TURN_STATUSES } from './webrtcTurnService.js';
import { getQueueDiagnostics } from './taskQueueService.js';
import { getMlDiagnostics, probeMlReadiness } from './taskAllocationService.js';
import { getEmailDiagnostics } from './emailService.js';
import { safepayProvider } from './paymentProviders/safepayProvider.js';

/**
 * Builds an honest, sanitized status report of all NetShare infrastructure components
 * without leaking secrets, credentials, or PII.
 */
export const buildInfrastructureStatus = async ({ refresh = false, includeDetails = false } = {}) => {
  const [turn, redis, mlProbe] = await Promise.all([
    Promise.resolve(getTurnDiagnostics()),
    getQueueDiagnostics({ refreshPing: refresh }),
    config.enableMlAllocation || refresh
      ? probeMlReadiness(config.mlServiceUrl, 900)
      : Promise.resolve({ reachable: false, ready: false, modelLoaded: false, schemaValid: false, modelVersion: null, modelType: null, readyForProduction: false, latencyMs: null }),
  ]);

  const mlDiag = getMlDiagnostics();
  const smtp = getEmailDiagnostics();
  const safepay = safepayProvider.getConfigStatus();

  // 1. WebRTC TURN Relay state
  let turnHealth = 'not_configured';
  let turnUiStatus = 'configuration_required';
  let turnLabel = 'Configuration Required';
  let turnDetail = 'External TURN relay not configured; direct/STUN peer connectivity remains active.';

  if (turn.configured) {
    if (turn.status === TURN_STATUSES.RELAY_VERIFIED) {
      turnHealth = 'healthy';
      turnUiStatus = 'available';
      turnLabel = `Relay Verified (${turn.provider})`;
      turnDetail = `TURN relay allocation and DataChannel verified via ${turn.provider}.`;
    } else if (turn.status === TURN_STATUSES.RELAY_CANDIDATE_AVAILABLE) {
      turnHealth = 'degraded';
      turnUiStatus = 'operational_limited';
      turnLabel = `Candidate Available (${turn.provider})`;
      turnDetail = `Relay candidates gathered from ${turn.provider}; end-to-end relay DataChannel not yet verified.`;
    } else if (
      turn.status === TURN_STATUSES.AUTHENTICATION_FAILED ||
      turn.status === TURN_STATUSES.RELAY_ALLOCATION_FAILED ||
      turn.status === TURN_STATUSES.PROVIDER_UNAVAILABLE
    ) {
      turnHealth = 'unavailable';
      turnUiStatus = 'configuration_required';
      turnLabel = `Verification Failed (${turn.provider})`;
      turnDetail = turn.latestVerification?.error || 'Configured TURN relay failed connectivity verification.';
    } else {
      turnHealth = 'configured_unverified';
      turnUiStatus = 'operational_limited';
      turnLabel = `Configured (${turn.provider}, Unverified)`;
      turnDetail = `TURN provider ${turn.provider} is configured; run Test TURN to verify live relay allocation.`;
    }
  }

  // 2. Redis Task Queue state
  const redisHealth = redis.connected ? 'healthy' : (redis.multiWorkerStrict ? 'unavailable' : 'degraded');
  const redisUiStatus = redis.connected ? 'available' : 'operational_limited';
  const redisLabel = redis.connected ? 'Connected (Redis BullMQ)' : 'Degraded (In-Memory Queue)';
  const redisDetail = redis.connected
    ? `Redis BullMQ active at ${redis.host}:${redis.port} (worker: ${redis.workerRunning ? 'running' : 'stopped'}, pending: ${redis.counts.pending}, active: ${redis.counts.active}, failed: ${redis.counts.failed}).`
    : `Redis unreachable (${redis.error || 'offline'}); resilient single-node in-memory queue active.`;

  // 3. ML Node Ranking state
  const mlLiveActive = config.enableMlAllocation && mlProbe.ready && mlDiag.breaker.state !== 'OPEN';
  let mlHealth = 'disabled';
  let mlUiStatus = 'operational_limited';
  let mlLabel = 'Disabled (Analytical Default)';
  let mlDetail = 'External ML ranking is inactive; deterministic weighted analytical JS fallback selects eligible nodes.';

  if (config.enableMlAllocation) {
    if (mlLiveActive) {
      mlHealth = 'healthy';
      mlUiStatus = 'available';
      mlLabel = `Connected (${mlProbe.modelType || 'ML'} · ${mlProbe.modelVersion || 'loaded'})`;
      mlDetail = `Python ML microservice ready (${mlProbe.latencyMs ?? mlDiag.lastInferenceLatencyMs ?? '?'}ms, experimental synthetic-validated artifact; breaker: ${mlDiag.breaker.state}).`;
    } else if (!mlProbe.reachable) {
      mlHealth = 'unavailable';
      mlUiStatus = 'operational_limited';
      mlLabel = 'Unreachable (Analytical Fallback)';
      mlDetail = `ML microservice unreachable (breaker: ${mlDiag.breaker.state}); analytical JS fallback active.`;
    } else if (!mlProbe.ready) {
      mlHealth = 'degraded';
      mlUiStatus = 'operational_limited';
      mlLabel = 'Model Not Ready (Analytical Fallback)';
      mlDetail = 'ML service responded but required model/schema failed readiness check; analytical JS fallback active.';
    } else {
      mlHealth = 'degraded';
      mlUiStatus = 'operational_limited';
      mlLabel = 'Circuit Open (Analytical Fallback)';
      mlDetail = `ML circuit breaker is ${mlDiag.breaker.state}; analytical JS fallback active during cooldown.`;
    }
  }

  // 4. SMTP Email state
  let smtpHealth = 'disabled';
  let smtpUiStatus = 'operational_limited';
  let smtpLabel = 'Disabled';
  let smtpDetail = 'SMTP email delivery is disabled (SMTP_ENABLED=false).';
  const isGmail = smtp.provider === 'gmail';

  if (smtp.enabled && !smtp.configured) {
    smtpHealth = 'not_configured';
    smtpUiStatus = 'configuration_required';
    smtpLabel = 'Configuration Required';
    smtpDetail = 'SMTP_ENABLED is true but host, sender, or authentication credentials are incomplete.';
  } else if (smtp.configured) {
    if (smtp.lastVerificationOk === false) {
      smtpHealth = 'unavailable';
      smtpUiStatus = 'configuration_required';
      smtpLabel = smtp.developmentCapture
        ? 'Dev Capture Offline (Mailpit)'
        : (isGmail ? 'Gmail SMTP Verification Failed' : 'SMTP Verification Failed');
      smtpDetail = smtp.lastVerificationError || 'SMTP transport verification failed.';
    } else if (smtp.lastVerificationOk === true || smtp.acceptedCount > 0) {
      smtpHealth = 'healthy';
      smtpUiStatus = 'available';
      smtpLabel = smtp.developmentCapture
        ? 'Development Capture (Mailpit)'
        : (isGmail ? 'Gmail SMTP (STARTTLS)' : 'Authenticated SMTP');
      smtpDetail = smtp.developmentCapture
        ? `Mailpit SMTP capture verified at ${smtp.host}:${smtp.port} (accepted: ${smtp.acceptedCount}, failed: ${smtp.failedCount}).`
        : `${isGmail ? 'Gmail STARTTLS' : 'Authenticated TLS'} SMTP ready via ${smtp.host}:${smtp.port} as ${smtp.from} (accepted: ${smtp.acceptedCount}, failed: ${smtp.failedCount}).`;
    } else {
      smtpHealth = 'configured_unverified';
      smtpUiStatus = 'operational_limited';
      smtpLabel = smtp.developmentCapture
        ? 'Dev Capture Configured (Unverified)'
        : (isGmail ? 'Gmail SMTP Configured (Unverified)' : 'SMTP Configured (Unverified)');
      smtpDetail = `Configured for ${smtp.developmentCapture ? 'local Mailpit capture' : (isGmail ? `Gmail STARTTLS (${smtp.from})` : 'external SMTP')} at ${smtp.host}:${smtp.port}; click Send Test Email to verify.`;
    }
  }

  const infrastructure = [
    {
      id: 'webrtc_turn',
      name: 'WebRTC TURN Relay',
      status: turnUiStatus,
      health: turnHealth,
      statusLabel: turnLabel,
      detail: turnDetail,
      ...(includeDetails ? { diagnostics: turn } : {}),
    },
    {
      id: 'task_queue',
      name: 'Redis Task Queue',
      status: redisUiStatus,
      health: redisHealth,
      statusLabel: redisLabel,
      detail: redisDetail,
      ...(includeDetails ? { diagnostics: redis } : {}),
    },
    {
      id: 'ml_allocation',
      name: 'ML Node Ranking',
      status: mlUiStatus,
      health: mlHealth,
      statusLabel: mlLabel,
      detail: mlDetail,
      ...(includeDetails ? { diagnostics: { ...mlDiag, probe: mlProbe } } : {}),
    },
    {
      id: 'email_smtp',
      name: 'Email Delivery (SMTP)',
      status: smtpUiStatus,
      health: smtpHealth,
      statusLabel: smtpLabel,
      detail: smtpDetail,
      ...(includeDetails ? { diagnostics: smtp } : {}),
    },
    {
      id: 'payments',
      name: 'Payment & Checkout Gateway',
      status: safepay.configured ? 'available' : 'operational_limited',
      health: safepay.configured ? 'healthy' : 'not_configured',
      statusLabel: safepay.configured
        ? `Available (Safepay ${safepay.environment === 'production' ? 'Live' : 'Sandbox'})`
        : 'Manual Verification Only',
      detail: safepay.configured
        ? `Safepay ${safepay.environment} hosted checkout is active alongside manual wallet top-up review.`
        : 'Bank Transfer, EasyPaisa, and JazzCash top-ups require receipt upload and admin review.',
    },
  ];

  return {
    checkedAt: new Date().toISOString(),
    summary: {
      turn: turnHealth,
      redis: redisHealth,
      ml: mlHealth,
      smtp: smtpHealth,
      payments: safepay.configured ? 'healthy' : 'not_configured',
    },
    infrastructure,
    details: includeDetails
      ? {
          turn,
          redis,
          ml: { ...mlDiag, probe: mlProbe },
          smtp,
          payments: safepay,
        }
      : undefined,
  };
};
