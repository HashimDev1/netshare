import config from '../config/env.js';
import { getTurnDiagnostics, probeTurnApiRetrieval, TURN_STATUSES } from './webrtcTurnService.js';
import { getQueueDiagnostics } from './taskQueueService.js';
import { getMlDiagnostics, probeMlReadiness } from './taskAllocationService.js';
import { getEmailDiagnostics } from './emailService.js';
import { safepayProvider } from './paymentProviders/safepayProvider.js';
import { getExternalProviderStatuses } from './externalExecutionProviders.js';

/**
 * Builds an honest, sanitized status report of all NetShare infrastructure components
 * without leaking secrets, credentials, or PII.
 */
export const buildInfrastructureStatus = async ({ refresh = false, includeDetails = false } = {}) => {
  const preTurn = getTurnDiagnostics();
  const shouldProbeTurnApi = refresh && preTurn.configured && preTurn.credentialMode === 'retrieved_api' && !preTurn.apiRetrievalVerified;
  const [, redis, mlProbe] = await Promise.all([
    shouldProbeTurnApi ? probeTurnApiRetrieval().catch(() => null) : Promise.resolve(null),
    getQueueDiagnostics({ refreshPing: refresh }),
    config.enableMlAllocation || refresh
      ? probeMlReadiness(config.mlServiceUrl, 900)
      : Promise.resolve({ reachable: false, ready: false, modelLoaded: false, schemaValid: false, modelVersion: null, modelType: null, readyForProduction: false, latencyMs: null }),
  ]);

  const mlDiag = getMlDiagnostics();
  const turn = shouldProbeTurnApi ? getTurnDiagnostics() : preTurn;
  const smtp = getEmailDiagnostics();
  const safepay = safepayProvider.getConfigStatus();
  const externalProviders = getExternalProviderStatuses();

  // 1. WebRTC TURN Relay state
  let turnHealth = 'not_configured';
  let turnUiStatus = 'configuration_required';
  let turnLabel = 'Configuration Required';
  let turnDetail = 'External TURN relay not configured; direct/STUN peer connectivity remains active.';

  if (turn.configured) {
    const modeDesc = turn.credentialMode === 'retrieved_api'
      ? 'retrieved existing credential via API'
      : (turn.credentialMode === 'ephemeral_secret_api'
        ? 'generated temporary credential'
        : (turn.credentialMode && turn.credentialMode !== 'none' ? turn.credentialMode : ''));
    const modeNote = modeDesc ? ` · ${modeDesc}` : '';
    const udpNote = turn.backendUdpTurnSupported === false
      ? ' Backend UDP TURN URL missing (only TCP/TLS URLs supplied for Android).'
      : '';

    if (turn.status === TURN_STATUSES.RELAY_VERIFIED) {
      turnHealth = 'healthy';
      turnUiStatus = 'available';
      turnLabel = `Relay Verified (${turn.provider})`;
      turnDetail = `TURN relay allocation and WebRTC DataChannel connectivity verified via ${turn.provider}${modeNote}; direct P2P remains preferred.`;
    } else if (turn.status === TURN_STATUSES.RELAY_CANDIDATE_AVAILABLE) {
      turnHealth = 'degraded';
      turnUiStatus = 'operational_limited';
      turnLabel = `Relay Allocated (${turn.provider})`;
      turnDetail = `Relay candidates allocated from ${turn.provider}${modeNote}; end-to-end WebRTC DataChannel connectivity not yet verified.${udpNote}`;
    } else if (
      turn.status === TURN_STATUSES.AUTHENTICATION_FAILED ||
      turn.status === TURN_STATUSES.RELAY_ALLOCATION_FAILED ||
      turn.status === TURN_STATUSES.PROVIDER_UNAVAILABLE
    ) {
      turnHealth = 'unavailable';
      turnUiStatus = 'configuration_required';
      turnLabel = turn.apiRetrievalVerified
        ? `Relay Allocation Failed (${turn.provider})`
        : `Verification Failed (${turn.provider})`;
      turnDetail = turn.apiRetrievalVerified
        ? `Provider configured and ${turn.retrievedRelayUrlsCount || 0} relay URL(s) retrieved, but relay verification failed: ${turn.latestVerification?.error || 'no relay candidate gathered'}.`
        : (turn.latestVerification?.error || turn.lastApiRetrievalError || 'Configured TURN relay failed connectivity verification.');
    } else if (turn.status === TURN_STATUSES.API_RETRIEVED || turn.apiRetrievalVerified) {
      turnHealth = 'api_retrieved';
      turnUiStatus = 'operational_limited';
      turnLabel = `API Ready (${turn.provider} · Relay Unverified)`;
      turnDetail = `Provider ${turn.provider}${modeNote} configured and API retrieved ${turn.retrievedRelayUrlsCount || 0} relay URL(s) (${turn.udpTurnUrls || 0} UDP, ${turn.tcpTlsTurnUrls || 0} TCP/TLS); run Test TURN to verify relay allocation & WebRTC connectivity.${udpNote}`;
    } else {
      turnHealth = 'configured_unverified';
      turnUiStatus = 'operational_limited';
      turnLabel = `Configured (${turn.provider}, Unverified)`;
      turnDetail = `TURN provider ${turn.provider}${modeNote} is configured with direct P2P preferred; run Test TURN to retrieve ICE servers and verify live relay allocation.${udpNote}`;
    }
  }

  // 2. Redis Task Queue state
  let redisHealth = 'degraded';
  let redisUiStatus = 'operational_limited';
  let redisLabel = 'Degraded (In-Memory Queue)';
  let redisDetail = `Redis unreachable (${redis.error || 'offline'}); resilient single-node in-memory queue active.`;

  if (redis.singleInstanceMode) {
    redisHealth = 'healthy';
    redisUiStatus = 'available';
    redisLabel = 'Single-Instance Mode (In-Memory)';
    redisDetail = `Intentional single-instance mode active with durable MongoDB recovery and zero Redis commands (pending: ${redis.counts.pending}, active: ${redis.counts.active}).`;
  } else if (redis.connected) {
    redisHealth = 'healthy';
    redisUiStatus = 'available';
    redisLabel = redis.freeTierMode ? 'Connected (Redis BullMQ · Free-Tier)' : 'Connected (Redis BullMQ)';
    const workerDesc = redis.workerRunning
      ? 'running'
      : (redis.workerStandby ? 'standby (on-demand)' : 'stopped');
    redisDetail = `Redis BullMQ active at ${redis.host}:${redis.port} (worker: ${workerDesc}, pending: ${redis.counts.pending}, active: ${redis.counts.active}, delayed: ${redis.counts.delayed ?? 0}, failed: ${redis.counts.failed}).`;
  } else if (redis.multiWorkerStrict) {
    redisHealth = 'unavailable';
    redisUiStatus = 'configuration_required';
    redisLabel = 'Unavailable (Multi-Worker Strict)';
  }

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

  // 4. Transactional Email Delivery state (HTTPS API: Brevo/Resend OR SMTP)
  let emailHealth = 'disabled';
  let emailUiStatus = 'operational_limited';
  let emailLabel = 'Disabled';
  let emailDetail = 'No transactional email provider (Brevo, Resend, or SMTP) is enabled and configured.';
  const isHttpsApi = smtp.transportType === 'https_api';
  const isBrevo = smtp.provider === 'brevo';
  const isResend = smtp.provider === 'resend';
  const isGmail = smtp.provider === 'gmail';
  const httpsDisplayName = isBrevo ? 'Brevo HTTPS API' : (isResend ? 'Resend HTTPS API' : 'HTTPS Email API');

  if (smtp.enabled && !smtp.configured) {
    emailHealth = 'not_configured';
    emailUiStatus = 'configuration_required';
    emailLabel = isHttpsApi ? `${httpsDisplayName} Incomplete` : 'Configuration Required';
    emailDetail = isHttpsApi
      ? `${httpsDisplayName} is selected, but EMAIL_API_KEY or EMAIL_FROM is missing or invalid.`
      : 'SMTP_ENABLED is true but host, sender, or authentication credentials are incomplete.';
  } else if (smtp.configured) {
    if (smtp.lastVerificationOk === false) {
      emailHealth = 'unavailable';
      emailUiStatus = 'configuration_required';
      emailLabel = isHttpsApi
        ? `${httpsDisplayName} Verification Failed`
        : (smtp.developmentCapture
          ? 'Dev Capture Offline (Mailpit)'
          : (isGmail ? 'Gmail SMTP Verification Failed' : 'SMTP Verification Failed'));
      emailDetail = smtp.lastVerificationError || `${isHttpsApi ? httpsDisplayName : 'SMTP'} transport verification failed.`;
    } else if (isHttpsApi) {
      const deliverySuffix = smtp.providerAccepted
        ? `provider submissions accepted (accepted: ${smtp.acceptedCount}, failed: ${smtp.failedCount}; inbox delivery depends on downstream mail routing)`
        : (smtp.providerVerified
          ? 'provider API key verified; no email submissions accepted in this process yet'
          : 'provider configured; run Send Test Email to verify API key and provider acceptance');
      if (smtp.providerVerified || smtp.providerAccepted) {
        emailHealth = 'healthy';
        emailUiStatus = 'available';
        emailLabel = smtp.providerAccepted ? `${httpsDisplayName} (Accepted)` : `${httpsDisplayName} (Verified)`;
      } else {
        emailHealth = 'configured_unverified';
        emailUiStatus = 'available';
        emailLabel = `${httpsDisplayName} Configured (Unverified)`;
      }
      emailDetail = `${httpsDisplayName} ready via ${smtp.host}:${smtp.port} as ${smtp.from || 'configured sender'}; ${deliverySuffix}.`;
    } else if (smtp.lastVerificationOk === true || smtp.acceptedCount > 0) {
      emailHealth = 'healthy';
      emailUiStatus = 'available';
      emailLabel = smtp.developmentCapture
        ? 'Development Capture (Mailpit)'
        : (isGmail ? 'Gmail SMTP (STARTTLS)' : 'Authenticated SMTP');
      emailDetail = smtp.developmentCapture
        ? `Mailpit SMTP capture verified at ${smtp.host}:${smtp.port} (accepted: ${smtp.acceptedCount}, failed: ${smtp.failedCount}).`
        : `${isGmail ? 'Gmail STARTTLS' : 'Authenticated TLS'} SMTP ready via ${smtp.host}:${smtp.port} as ${smtp.from} (accepted: ${smtp.acceptedCount}, failed: ${smtp.failedCount}).`;
    } else {
      emailHealth = 'configured_unverified';
      emailUiStatus = 'operational_limited';
      emailLabel = smtp.developmentCapture
        ? 'Dev Capture Configured (Unverified)'
        : (isGmail ? 'Gmail SMTP Configured (Unverified)' : 'SMTP Configured (Unverified)');
      emailDetail = `Configured for ${smtp.developmentCapture ? 'local Mailpit capture' : (isGmail ? `Gmail STARTTLS (${smtp.from})` : 'external SMTP')} at ${smtp.host}:${smtp.port}; click Send Test Email to verify.`;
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
      providerConfigured: Boolean(turn.providerConfigured ?? turn.configured),
      apiRetrievalVerified: Boolean(turn.apiRetrievalVerified),
      relayAllocationVerified: Boolean(turn.relayAllocationVerified),
      relayConnectivityVerified: Boolean(turn.relayConnectivityVerified),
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
      name: isHttpsApi ? `Email Delivery (${httpsDisplayName})` : 'Email Delivery (SMTP)',
      status: emailUiStatus,
      health: emailHealth,
      statusLabel: emailLabel,
      detail: emailDetail,
      configurationState: smtp.configurationState,
      providerAvailability: smtp.available ? 'available' : (smtp.enabled ? 'unavailable' : 'disabled'),
      providerAccepted: Boolean(smtp.providerAccepted),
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
    {
      id: 'hybrid_execution',
      name: 'Hybrid Cloud & External Providers',
      status: config.hybrid?.cloudExecutionEnabled ? 'available' : 'operational_limited',
      health: config.hybrid?.cloudExecutionEnabled ? 'healthy' : 'disabled',
      statusLabel: config.hybrid?.cloudExecutionEnabled
        ? `Cloud Active · Globalping ${externalProviders.globalping?.enabled ? 'On' : 'Off'} · PSI ${externalProviders.pagespeed?.enabled ? 'On' : 'Off'}`
        : 'Android Nodes Only',
      detail: `Cloud HTTP/TLS execution is ${config.hybrid?.cloudExecutionEnabled ? 'enabled' : 'disabled'} (server browser: ${config.hybrid?.serverBrowserEnabled ? 'enabled' : 'disabled'}). External providers: Globalping (${externalProviders.globalping?.enabled ? 'enabled' : 'disabled'}), PageSpeed Insights (${externalProviders.pagespeed?.enabled ? 'enabled' : 'disabled'}), RIPE Atlas (${externalProviders.ripe_atlas?.configured ? 'configured' : 'disabled'}).`,
      ...(includeDetails ? { diagnostics: { cloudEnabled: Boolean(config.hybrid?.cloudExecutionEnabled), serverBrowserEnabled: Boolean(config.hybrid?.serverBrowserEnabled), externalProviders } } : {}),
    },
  ];

  return {
    checkedAt: new Date().toISOString(),
    summary: {
      turn: turnHealth,
      turnStages: {
        provider: turn.provider,
        credentialMode: turn.credentialMode,
        providerConfigured: Boolean(turn.providerConfigured ?? turn.configured),
        apiRetrievalVerified: Boolean(turn.apiRetrievalVerified),
        relayAllocationVerified: Boolean(turn.relayAllocationVerified),
        relayConnectivityVerified: Boolean(turn.relayConnectivityVerified),
      },
      redis: redisHealth,
      redisMode: redis.mode,
      redisSingleInstance: Boolean(redis.singleInstanceMode),
      ml: mlHealth,
      email: emailHealth,
      smtp: emailHealth,
      emailStatus: {
        provider: smtp.provider,
        transportType: smtp.transportType,
        configured: Boolean(smtp.configured),
        available: Boolean(smtp.available),
        providerVerified: Boolean(smtp.providerVerified),
        providerAccepted: Boolean(smtp.providerAccepted),
        inboxDeliveryConfirmed: false,
        configurationState: smtp.configurationState,
        availabilityState: smtp.availabilityState,
      },
      payments: safepay.configured ? 'healthy' : 'not_configured',
      hybrid: {
        cloudExecutionEnabled: Boolean(config.hybrid?.cloudExecutionEnabled),
        serverBrowserEnabled: Boolean(config.hybrid?.serverBrowserEnabled),
        externalProviders: {
          globalping: Boolean(externalProviders.globalping?.enabled),
          pagespeed: Boolean(externalProviders.pagespeed?.enabled),
          ripe_atlas: Boolean(externalProviders.ripe_atlas?.configured),
        },
      },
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
