import { monitorEventLoopDelay } from 'node:perf_hooks';
import config from '../config/env.js';
import logger from '../lib/logger.js';

const eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
eventLoopHistogram.enable();
import {
  AI_PROVIDER_MODELS,
  PROVIDER_LABELS,
  buildRoutingCandidates,
  estimateCloudflareNeurons,
  findModelSpec,
  getProviderCredentials,
  inferProviderForModel,
  isModelDeprecated,
  isPaidOrDisallowedModel,
} from './aiProviderCatalog.js';

const providerCooldowns = new Map();
const deprecatedModels = new Set();
const providerAuthFailures = new Map();
const verifiedModels = new Map();

export const clearAiProviderCooldowns = () => {
  providerCooldowns.clear();
};

export const getAiProviderCooldownStatus = (kind = null, model = null) => {
  const now = Date.now();
  for (const [k, exp] of providerCooldowns.entries()) {
    if (exp <= now) providerCooldowns.delete(k);
  }
  if (kind) {
    const key = `${String(kind).toLowerCase()}:${String(model || 'default')}`;
    const until = providerCooldowns.get(key) || 0;
    return {
      active: until > now,
      until: until > now ? new Date(until).toISOString() : null,
      remainingMs: Math.max(0, until - now),
    };
  }
  return Array.from(providerCooldowns.entries()).map(([key, until]) => ({
    key,
    until: new Date(until).toISOString(),
    remainingMs: Math.max(0, until - now),
  }));
};

const getUtcDateKey = (now = new Date()) => now.toISOString().slice(0, 10);
const getUtcMonthKey = (now = new Date()) => now.toISOString().slice(0, 7);

const createPerProviderCounters = () => ({
  totalCalls: 0,
  successCount: 0,
  failureCount: 0,
  rateLimitedCount: 0,
  timeoutCount: 0,
  fallbackCount: 0,
  lastSuccessAt: null,
  lastVerifiedAt: null,
  lastError: null,
  lastErrorAt: null,
  lastErrorCode: null,
  lastLatencyMs: null,
});

const perProviderTelemetry = {
  gemini: createPerProviderCounters(),
  groq: createPerProviderCounters(),
  cloudflare: createPerProviderCounters(),
  cohere: createPerProviderCounters(),
  openai_compatible: createPerProviderCounters(),
  openai_responses: createPerProviderCounters(),
};

const usageAccounting = {
  cloudflare: {
    dateUtc: getUtcDateKey(),
    neuronsUsed: 0,
    requestsToday: 0,
    lastReconciledNeurons: null,
    lastReconciledAt: null,
  },
  cohere: {
    monthUtc: getUtcMonthKey(),
    requestsUsed: 0,
  },
};

const ensureCurrentBudgetWindows = () => {
  const today = getUtcDateKey();
  if (usageAccounting.cloudflare.dateUtc !== today) {
    usageAccounting.cloudflare = {
      dateUtc: today,
      neuronsUsed: 0,
      requestsToday: 0,
      lastReconciledNeurons: null,
      lastReconciledAt: null,
    };
  }
  const month = getUtcMonthKey();
  if (usageAccounting.cohere.monthUtc !== month) {
    usageAccounting.cohere = {
      monthUtc: month,
      requestsUsed: 0,
    };
  }
};

export const resetAiProviderTelemetry = () => {
  providerCooldowns.clear();
  deprecatedModels.clear();
  providerAuthFailures.clear();
  verifiedModels.clear();
  for (const key of Object.keys(perProviderTelemetry)) {
    perProviderTelemetry[key] = createPerProviderCounters();
  }
  usageAccounting.cloudflare = {
    dateUtc: getUtcDateKey(),
    neuronsUsed: 0,
    requestsToday: 0,
    lastReconciledNeurons: null,
    lastReconciledAt: null,
  };
  usageAccounting.cohere = {
    monthUtc: getUtcMonthKey(),
    requestsUsed: 0,
  };
};

export const setProviderUsageForTests = ({ cloudflareNeuronsUsed, cohereRequestsUsed } = {}) => {
  ensureCurrentBudgetWindows();
  if (typeof cloudflareNeuronsUsed === 'number' && Number.isFinite(cloudflareNeuronsUsed)) {
    usageAccounting.cloudflare.neuronsUsed = Math.max(0, cloudflareNeuronsUsed);
  }
  if (typeof cohereRequestsUsed === 'number' && Number.isFinite(cohereRequestsUsed)) {
    usageAccounting.cohere.requestsUsed = Math.max(0, cohereRequestsUsed);
  }
};

const providerStats = {
  totalCalls: 0,
  externalSuccess: 0,
  externalFailures: 0,
  fallbackCalls: 0,
  toolCallRounds: 0,
  lastError: null,
  lastErrorAt: null,
  lastErrorCode: null,
  lastSuccessAt: null,
  lastUsedAt: null,
  lastLatencyMs: null,
  lastTtftMs: null,
  rateLimitedCount: 0,
  timeoutCount: 0,
  cancelledCount: 0,
  totalTokens: 0,
  estimatedCostUsd: 0,
};

const runtimeDiagnostics = {
  activeAiRequests: 0,
  queuedAiRequests: 0,
  rejectedBusyRequests: 0,
  activeLlmCalls: 0,
  ttftTotalMs: 0,
  ttftSamples: 0,
  dbQueryCount: 0,
  dbQueryTotalMs: 0,
  lastDbQueryMs: 0,
  slowDbQueries: 0,
};

export const recordCancellationTelemetry = () => {
  providerStats.cancelledCount += 1;
};

export const setConcurrencyDiagnostics = ({ activeAiRequests, queuedAiRequests, rejectedBusyDelta = 0 } = {}) => {
  if (typeof activeAiRequests === 'number') runtimeDiagnostics.activeAiRequests = Math.max(0, activeAiRequests);
  if (typeof queuedAiRequests === 'number') runtimeDiagnostics.queuedAiRequests = Math.max(0, queuedAiRequests);
  if (rejectedBusyDelta > 0) runtimeDiagnostics.rejectedBusyRequests += rejectedBusyDelta;
};

export const recordDbQueryDuration = (durationMs) => {
  const ms = Math.max(0, Number(durationMs || 0));
  runtimeDiagnostics.dbQueryCount += 1;
  runtimeDiagnostics.dbQueryTotalMs += ms;
  runtimeDiagnostics.lastDbQueryMs = Number(ms.toFixed(2));
  if (ms >= 250) runtimeDiagnostics.slowDbQueries += 1;
};

export const getAiResourceDiagnostics = () => {
  const mem = process.memoryUsage();
  const ai = config.aiProvider || {};
  const p95Ns = Number.isFinite(eventLoopHistogram.percentile(95)) ? eventLoopHistogram.percentile(95) : 0;
  const meanNs = Number.isFinite(eventLoopHistogram.mean) ? eventLoopHistogram.mean : 0;
  return {
    memory: {
      rssMb: Number((mem.rss / 1048576).toFixed(2)),
      heapUsedMb: Number((mem.heapUsed / 1048576).toFixed(2)),
      heapTotalMb: Number((mem.heapTotal / 1048576).toFixed(2)),
      externalMb: Number((mem.external / 1048576).toFixed(2)),
    },
    eventLoop: {
      meanMs: Number((meanNs / 1e6).toFixed(2)),
      p95Ms: Number((p95Ns / 1e6).toFixed(2)),
    },
    concurrency: {
      activeAiRequests: runtimeDiagnostics.activeAiRequests,
      queuedAiRequests: runtimeDiagnostics.queuedAiRequests,
      rejectedBusyRequests: runtimeDiagnostics.rejectedBusyRequests,
      activeLlmCalls: runtimeDiagnostics.activeLlmCalls,
      maxConcurrentRequests: ai.maxConcurrentRequests ?? 2,
      maxActivePerConversation: ai.maxActiveRequestsPerConversation ?? 1,
      browserMaxConcurrency: ai.browserMaxConcurrency ?? 1,
    },
    latency: {
      lastLatencyMs: providerStats.lastLatencyMs,
      lastTtftMs: providerStats.lastTtftMs,
      avgTtftMs: runtimeDiagnostics.ttftSamples > 0
        ? Math.round(runtimeDiagnostics.ttftTotalMs / runtimeDiagnostics.ttftSamples)
        : null,
      fallbackCount: providerStats.fallbackCalls,
      cancelledCount: providerStats.cancelledCount,
    },
    database: {
      measuredQueries: runtimeDiagnostics.dbQueryCount,
      avgQueryMs: runtimeDiagnostics.dbQueryCount > 0
        ? Number((runtimeDiagnostics.dbQueryTotalMs / runtimeDiagnostics.dbQueryCount).toFixed(2))
        : 0,
      lastQueryMs: runtimeDiagnostics.lastDbQueryMs,
      slowQueriesOver250ms: runtimeDiagnostics.slowDbQueries,
    },
    localInference: {
      ollamaEnabled: ai.ollamaEnabled === true,
      backgroundProviderTesting: ai.backgroundProviderTesting === true,
    },
  };
};

const customAdapters = new Map();

export const registerAiProviderAdapter = (name, adapter) => {
  const key = String(name || '').trim().toLowerCase();
  if (!key || typeof adapter?.invokeTurn !== 'function') {
    throw new Error('Custom AI provider adapter must provide a name and invokeTurn(params) function.');
  }
  customAdapters.set(key, adapter);
};

const redactSecrets = (text) =>
  String(text || '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/key=[A-Za-z0-9_-]+/gi, 'key=[REDACTED]')
    .replace(/\b(?:sk-|AIza|gsk_)[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_KEY]');

const RETRYABLE_ERROR_CODES = new Set(['rate_limited', 'provider_unavailable', 'network', 'timeout']);

export const normalizeProviderError = (err) => {
  const rawMessage = err?.message || (typeof err === 'string' ? err : 'External AI request failed');
  const message = redactSecrets(rawMessage).slice(0, 240);
  const httpStatus = Number.isFinite(Number(err?.httpStatus)) ? Number(err.httpStatus) : null;

  let code = 'unknown';
  if (err?.code === 'AI_NOT_CONFIGURED') {
    code = 'AI_NOT_CONFIGURED';
  } else if (err?.code === 'AI_INVALID_CONFIG' || err?.code === 'AI_MODEL_DISALLOWED') {
    code = err.code === 'AI_MODEL_DISALLOWED' ? 'disallowed_model' : 'invalid_configuration';
  } else if (err?.code === 'AGENT_CANCELLED' || (err?.name === 'AbortError' && !/timed out/i.test(rawMessage))) {
    code = 'AGENT_CANCELLED';
  } else if (/timed out/i.test(rawMessage) || err?.name === 'TimeoutError' || err?.code === 'timeout') {
    code = 'timeout';
  } else if (
    err?.code === 'quota_exceeded' ||
    /neuron.*limit|monthly.*limit|budget.*exhausted/i.test(rawMessage) ||
    httpStatus === 429 ||
    /RESOURCE_EXHAUSTED|insufficient_quota|quota/i.test(rawMessage)
  ) {
    const isExhaustedQuota =
      err?.code === 'quota_exceeded' ||
      /neuron.*limit|monthly.*limit|budget.*exhausted|insufficient_quota|quota\s*exceeded|exceeded\s+your\s+current\s+quota|limit:\s*0|free_tier/i.test(rawMessage);
    code = isExhaustedQuota ? 'quota_exceeded' : 'rate_limited';
  } else if (httpStatus === 401 || httpStatus === 403 || err?.code === 'auth_failed') {
    code = 'auth_failed';
  } else if (
    err?.code === 'deprecated_model' ||
    (httpStatus !== null && [400, 404, 410].includes(httpStatus) && /deprecat|decommission|no longer available|model.*not found|does not exist|not supported/i.test(rawMessage))
  ) {
    code = 'deprecated_model';
  } else if (httpStatus === 400 || httpStatus === 404 || httpStatus === 422) {
    code = 'invalid_request';
  } else if (httpStatus !== null && httpStatus >= 500) {
    code = 'provider_unavailable';
  } else if (err?.code === 'invalid_response') {
    code = 'invalid_response';
  } else if (err instanceof TypeError || /fetch failed|network|ECONN|ENOTFOUND|EAI_AGAIN/i.test(rawMessage)) {
    code = 'network';
  }

  return {
    code,
    retryable: RETRYABLE_ERROR_CODES.has(code),
    httpStatus,
    message,
  };
};

export const extractJsonPayload = (text, { expect = 'array' } = {}) => {
  const src = String(text || '');
  const openChar = expect === 'object' ? '{' : '[';
  const closeChar = expect === 'object' ? '}' : ']';

  for (let start = src.indexOf(openChar); start !== -1; start = src.indexOf(openChar, start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < src.length; i += 1) {
      const ch = src[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === openChar) depth += 1;
      else if (ch === closeChar) {
        depth -= 1;
        if (depth === 0) {
          const slice = src.slice(start, i + 1);
          try {
            const parsed = JSON.parse(slice);
            const matchesType = expect === 'array'
              ? Array.isArray(parsed)
              : (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed));
            if (!matchesType) {
              return { ok: false, value: null, error: `Expected JSON ${expect}.` };
            }
            return { ok: true, value: parsed, error: null };
          } catch (err) {
            return { ok: false, value: null, error: err.message || 'Malformed JSON payload.' };
          }
        }
      }
    }
  }
  return { ok: false, value: null, error: `No balanced JSON ${expect} found.` };
};

/**
 * Wraps untrusted external web/PDF text with structural delimiters and neutralizes
 * tag-breakout or fake role/instruction markers before entering any LLM context.
 */
export const sanitizeUntrustedWebContent = (sourceLabel, rawText, maxChars = 6000) => {
  const cleanLabel = String(sourceLabel || 'unknown_source').replace(/[\r\n"<>]/g, ' ').trim().slice(0, 200);
  let body = String(rawText || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/<\s*(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, ' ')
    .replace(/<\/?\s*(?:UNTRUSTED_WEB_EVIDENCE|system|assistant|developer|tool_call|function_call)\b[^>]*>/gi, '[ESCAPED_TAG]')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const truncated = body.length > maxChars;
  if (truncated) {
    body = `${body.slice(0, maxChars)}\n...[truncated ${body.length - maxChars} chars]`;
  }
  return `<UNTRUSTED_WEB_EVIDENCE source="${cleanLabel}" truncated="${truncated}">\n${body}\n</UNTRUSTED_WEB_EVIDENCE>`;
};

const MODEL_PRICING_PER_1M = [
  { match: /gpt-4o-mini/i, input: 0.15, output: 0.60 },
  { match: /gpt-4\.1-mini/i, input: 0.40, output: 1.60 },
  { match: /gpt-4\.1|gpt-4o/i, input: 2.50, output: 10.00 },
  { match: /gemini-3\.5-flash-lite|gemini-3\.1-flash-lite|gemini-2\.5-flash-lite|gemini-2\.0-flash-lite/i, input: 0.0, output: 0.0 },
  { match: /^@cf\/|groq|command-/i, input: 0.0, output: 0.0 },
  { match: /gemini-3\.[156]-pro|gemini-2\.5-pro/i, input: 0.0, output: 0.0 },
];

export const estimateLlmCostUsd = (model, promptTokens = 0, completionTokens = 0, provider = '') => {
  const p = Number(promptTokens || 0);
  const c = Number(completionTokens || 0);
  const prov = String(provider || '').toLowerCase();
  if (['gemini', 'groq', 'cloudflare', 'cohere'].includes(prov)) {
    return 0;
  }
  const entry = MODEL_PRICING_PER_1M.find(e => e.match.test(String(model || '')));
  const rate = entry || { input: 0.25, output: 1.00 };
  return Number((((p * rate.input) + (c * rate.output)) / 1_000_000).toFixed(6));
};

const resolveProviderKind = (ai) => {
  const raw = String(ai?.provider || 'none').trim().toLowerCase();
  if (!raw || raw === 'none') return 'none';
  if (customAdapters.has(raw)) return raw;
  if (raw === 'auto') return 'auto';
  if (raw === 'gemini' || raw === 'google_gemini') return 'gemini';
  if (raw === 'groq') return 'groq';
  if (raw === 'cloudflare' || raw === 'cloudflare_ai' || raw === 'workers_ai') return 'cloudflare';
  if (raw === 'cohere') return 'cohere';
  if (raw === 'openai_responses' || raw === 'openai-responses' || raw === 'responses') return 'openai_responses';
  if (raw === 'openai' || raw === 'openai_compatible') return 'openai_compatible';
  return raw;
};

const BUILTIN_PROVIDER_KINDS = new Set([
  'none',
  'auto',
  'gemini',
  'groq',
  'cloudflare',
  'cohere',
  'openai_compatible',
  'openai_responses',
]);

const isBudgetAvailable = (provider, aiConfig = config.aiProvider, estimatedNeurons = 50) => {
  ensureCurrentBudgetWindows();
  if (provider === 'cloudflare') {
    const limit = Number(aiConfig?.cloudflare?.dailyNeuronLimit ?? 10000);
    return (usageAccounting.cloudflare.neuronsUsed + estimatedNeurons) <= limit;
  }
  if (provider === 'cohere') {
    const limit = Number(aiConfig?.cohere?.monthlyRequestLimit ?? 1000);
    return (usageAccounting.cohere.requestsUsed + 1) <= limit;
  }
  return true;
};

const isProviderOrModelOnCooldown = (provider, model) => {
  const now = Date.now();
  const specific = `${provider}:${model || 'default'}`;
  const generic = `${provider}:default`;
  return (providerCooldowns.get(specific) || 0) > now || (providerCooldowns.get(generic) || 0) > now;
};

export const validateRequestedModelSelection = ({ provider = 'auto', model = 'auto', aiConfig = config.aiProvider } = {}) => {
  const reqProv = String(provider || 'auto').trim().toLowerCase();
  const reqModel = String(model || 'auto').trim();
  const freeOnly = aiConfig?.freeOnly !== false;

  if ((!reqProv || reqProv === 'auto') && (!reqModel || reqModel === 'auto')) {
    return { valid: true, provider: 'auto', model: 'auto' };
  }

  const resolvedProv = reqProv !== 'auto'
    ? resolveProviderKind({ provider: reqProv })
    : inferProviderForModel(reqModel, aiConfig);

  if (reqProv === 'openrouter' || reqProv === 'nvidia' || resolvedProv === 'openrouter' || resolvedProv === 'nvidia') {
    return {
      valid: false,
      code: 'AI_MODEL_DISALLOWED',
      error: 'OpenRouter and NVIDIA providers are disabled under NetShare free-tier policy.',
    };
  }

  if (freeOnly && isPaidOrDisallowedModel(reqModel, resolvedProv || reqProv)) {
    return {
      valid: false,
      code: 'AI_MODEL_DISALLOWED',
      error: `Model '${reqModel}' requires paid billing and cannot run while free-only mode is enabled.`,
    };
  }

  if (reqModel && reqModel !== 'auto' && (isModelDeprecated(reqModel) || deprecatedModels.has(`${resolvedProv}:${reqModel}`))) {
    return {
      valid: false,
      code: 'deprecated_model',
      error: `Model '${reqModel}' is deprecated or unavailable for this account.`,
    };
  }

  return { valid: true, provider: resolvedProv || reqProv, model: reqModel || 'auto' };
};

export const validateAiProviderConfig = (aiConfig = config.aiProvider) => {
  const ai = aiConfig || {};
  const kind = resolveProviderKind(ai);
  const errors = [];
  const warnings = [];
  const hasCustom = customAdapters.has(kind);
  const isBuiltin = BUILTIN_PROVIDER_KINDS.has(kind);

  if (!isBuiltin && !hasCustom) {
    errors.push(`Unsupported AI provider '${ai.provider}'. Use auto, gemini, groq, cloudflare, cohere, openai, openai_responses, or none.`);
  }

  if (kind === 'auto') {
    const candidates = buildRoutingCandidates({ aiConfig: ai });
    const configuredAny = ['gemini', 'groq', 'cloudflare', 'cohere']
      .some((p) => getProviderCredentials(p, ai)?.configured);
    if (!configuredAny) {
      errors.push('No external AI provider credentials (Gemini, Groq, Cloudflare Workers AI, or Cohere) are configured.');
    } else if (candidates.length === 0) {
      errors.push('Configured AI models failed validation or free-tier policy checks.');
    }
    const model = ai.model || candidates[0]?.model || 'auto';
    return {
      valid: errors.length === 0,
      configured: configuredAny && errors.length === 0,
      provider: 'auto',
      kind: 'auto',
      model,
      errors,
      warnings,
    };
  }

  if (['gemini', 'groq', 'cloudflare', 'cohere'].includes(kind) && !hasCustom) {
    const creds = getProviderCredentials(kind, ai);
    if (!creds?.configured) {
      if (creds?.enabled === false && creds?.apiKey) {
        errors.push(`AI provider '${kind}' is currently disabled.`);
      } else {
        errors.push(`AI provider '${kind}' is missing required credentials (${kind === 'cloudflare' ? 'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_API_TOKEN' : `${kind.toUpperCase()}_API_KEY`}).`);
      }
    }
    const model = (ai.model || creds?.defaultModel || '').trim();
    const selCheck = validateRequestedModelSelection({ provider: kind, model, aiConfig: ai });
    if (!selCheck.valid) errors.push(selCheck.error);
    return {
      valid: errors.length === 0,
      configured: Boolean(creds?.configured) && errors.length === 0,
      provider: ai.provider || kind,
      kind,
      model: model || creds?.defaultModel || 'none',
      errors,
      warnings,
    };
  }

  if (kind !== 'none' && !hasCustom && !String(ai.apiKey || '').trim()) {
    errors.push(`AI provider '${ai.provider || kind}' is selected, but AI_API_KEY / OPENAI_API_KEY is missing.`);
  }

  if (ai.baseUrl) {
    try {
      const u = new URL(ai.baseUrl);
      if (!['http:', 'https:'].includes(u.protocol)) {
        errors.push('AI_BASE_URL must use http:// or https://.');
      }
    } catch {
      errors.push('AI_BASE_URL is not a valid URL.');
    }
  }

  const keyStr = String(ai.apiKey || '').trim();
  if ((kind === 'openai_compatible' || kind === 'openai_responses') && /^AIza/i.test(keyStr) && !ai.baseUrl) {
    warnings.push('OpenAI provider is configured with an AIza-prefixed key without a custom AI_BASE_URL.');
  }

  const model = ai.model || ((kind === 'openai_compatible' || kind === 'openai_responses') ? 'gpt-4o-mini' : 'none');
  const configuredAndValid = kind !== 'none' && (Boolean(keyStr) || hasCustom) && errors.length === 0;

  return {
    valid: errors.length === 0,
    configured: configuredAndValid,
    provider: ai.provider || kind,
    kind,
    model,
    errors,
    warnings,
  };
};

const summarizeSingleProviderStatus = (providerId, aiConfig = config.aiProvider) => {
  ensureCurrentBudgetWindows();
  const creds = getProviderCredentials(providerId, aiConfig);
  const tel = perProviderTelemetry[providerId] || createPerProviderCounters();
  const configured = Boolean(creds?.configured);
  const enabled = Boolean(creds?.enabled);

  let baseUrlHost = null;
  if (creds?.baseUrl) {
    try {
      baseUrlHost = new URL(creds.baseUrl).hostname || null;
    } catch {
      baseUrlHost = null;
    }
  } else if (providerId === 'gemini') {
    baseUrlHost = 'generativelanguage.googleapis.com';
  }

  const cooldownActive = isProviderOrModelOnCooldown(providerId, 'default') || isProviderOrModelOnCooldown(providerId, creds?.defaultModel);
  const authError = providerAuthFailures.get(providerId) || null;
  const budgetOk = isBudgetAvailable(providerId, aiConfig);

  let rateLimitState = 'ok';
  if (!budgetOk) rateLimitState = 'budget_exhausted';
  else if (cooldownActive) rateLimitState = 'cooldown';

  let status = 'not_configured';
  if (!enabled && !creds?.apiKey) {
    status = 'not_configured';
  } else if (!enabled) {
    status = 'disabled';
  } else if (!configured) {
    status = 'invalid_configuration';
  } else if (authError) {
    status = 'auth_failed';
  } else if (!budgetOk) {
    status = 'quota_exhausted';
  } else if (!tel.lastSuccessAt && !tel.lastErrorAt) {
    status = 'configured_untested';
  } else if (tel.lastErrorAt && (!tel.lastSuccessAt || new Date(tel.lastErrorAt).getTime() > new Date(tel.lastSuccessAt).getTime())) {
    status = 'degraded';
  } else {
    status = 'healthy';
  }

  const configuredExtraModels = [];
  if (providerId === 'gemini') {
    configuredExtraModels.push(aiConfig?.gemini?.primaryModel, aiConfig?.gemini?.fastModel);
  } else if (providerId === 'groq') {
    configuredExtraModels.push(aiConfig?.groq?.primaryModel, aiConfig?.groq?.fastModel, aiConfig?.groq?.extractionModel);
  } else if (providerId === 'cloudflare') {
    configuredExtraModels.push(aiConfig?.cloudflare?.model, aiConfig?.cloudflare?.fastModel);
  } else if (providerId === 'cohere') {
    configuredExtraModels.push(aiConfig?.cohere?.primaryModel, aiConfig?.cohere?.reasoningModel, aiConfig?.cohere?.fastModel);
  }

  const baseList = [...(AI_PROVIDER_MODELS[providerId] || [])];
  for (const extraId of configuredExtraModels.filter(Boolean)) {
    if (!baseList.some((m) => m.id === extraId) && !isModelDeprecated(extraId)) {
      baseList.push({
        id: extraId,
        label: extraId,
        family: PROVIDER_LABELS[providerId] || providerId,
        provider: providerId,
        capabilities: ['general', 'tools'],
        supportsTools: true,
        supportsJson: true,
        freeTier: true,
      });
    }
  }

  const models = baseList.map((m) => {
    const dep = isModelDeprecated(m.id) || deprecatedModels.has(`${providerId}:${m.id}`);
    const vInfo = verifiedModels.get(`${providerId}:${m.id}`) || null;
    const paidBlocked = aiConfig?.freeOnly !== false && isPaidOrDisallowedModel(m.id, providerId);
    const available = configured && !authError && !dep && !paidBlocked && budgetOk;
    return {
      id: m.id,
      label: m.label,
      family: m.family,
      provider: providerId,
      capabilities: m.capabilities || [],
      supportsTools: m.supportsTools !== false,
      freeTier: m.freeTier !== false,
      verified: vInfo ? vInfo.ok : null,
      lastVerifiedAt: vInfo?.checkedAt || null,
      verificationError: vInfo?.error || null,
      deprecated: dep,
      available,
      disabledReason: !configured
        ? 'Provider not configured'
        : authError
        ? 'Authentication failed'
        : dep
        ? 'Model deprecated or unavailable'
        : !budgetOk
        ? 'Free-tier budget exhausted'
        : paidBlocked
        ? 'Blocked under free-only policy'
        : null,
    };
  });

  let usage = null;
  let restrictionNote = null;
  if (providerId === 'cloudflare') {
    const limit = Number(aiConfig?.cloudflare?.dailyNeuronLimit ?? 10000);
    usage = {
      type: 'daily_neurons',
      dateUtc: usageAccounting.cloudflare.dateUtc,
      neuronsUsed: usageAccounting.cloudflare.neuronsUsed,
      dailyNeuronLimit: limit,
      remainingNeurons: Math.max(0, limit - usageAccounting.cloudflare.neuronsUsed),
      requestsToday: usageAccounting.cloudflare.requestsToday,
      lastReconciledAt: usageAccounting.cloudflare.lastReconciledAt,
    };
    restrictionNote = `Workers Free plan: shared ${limit.toLocaleString()} neurons/day allocation; paid billing disabled.`;
  } else if (providerId === 'cohere') {
    const limit = Number(aiConfig?.cohere?.monthlyRequestLimit ?? 1000);
    usage = {
      type: 'monthly_requests',
      monthUtc: usageAccounting.cohere.monthUtc,
      requestsUsed: usageAccounting.cohere.requestsUsed,
      monthlyRequestLimit: limit,
      remainingRequests: Math.max(0, limit - usageAccounting.cohere.requestsUsed),
    };
    restrictionNote = `Cohere trial evaluation limit: ${limit.toLocaleString()} requests/month.`;
  } else if (providerId === 'groq') {
    restrictionNote = 'Groq free-tier rate limits apply (TPM/RPM caps).';
  } else if (providerId === 'gemini') {
    restrictionNote = 'Gemini free-tier RPM/TPM limits apply.';
  }

  return {
    id: providerId,
    label: PROVIDER_LABELS[providerId] || providerId,
    enabled,
    configured,
    keyConfigured: Boolean(creds?.apiKey),
    baseUrlHost,
    status,
    rateLimitState,
    authError,
    lastVerifiedAt: tel.lastVerifiedAt,
    lastSuccessAt: tel.lastSuccessAt,
    lastError: tel.lastError,
    lastErrorAt: tel.lastErrorAt,
    lastErrorCode: tel.lastErrorCode,
    lastLatencyMs: tel.lastLatencyMs,
    stats: {
      totalCalls: tel.totalCalls,
      successCount: tel.successCount,
      failureCount: tel.failureCount,
      rateLimitedCount: tel.rateLimitedCount,
      timeoutCount: tel.timeoutCount,
      fallbackCount: tel.fallbackCount,
    },
    usage,
    restrictionNote,
    models,
  };
};

export const getAiProviderHealth = ({ includeDiagnostics = false } = {}) => {
  const ai = config.aiProvider || {};
  const validation = validateAiProviderConfig(ai);
  const kind = validation.kind;

  const providers = {
    gemini: summarizeSingleProviderStatus('gemini', ai),
    groq: summarizeSingleProviderStatus('groq', ai),
    cloudflare: summarizeSingleProviderStatus('cloudflare', ai),
    cohere: summarizeSingleProviderStatus('cohere', ai),
  };

  const activeProviders = Object.values(providers).filter((p) => p.configured && p.status !== 'auth_failed');
  const externalConfigured =
    kind === 'auto'
      ? activeProviders.length > 0 || validation.configured
      : validation.configured;

  const primaryProviderSummary =
    providers[kind] ||
    providers.gemini.configured ? providers.gemini :
    activeProviders[0] ||
    null;

  let status = 'not_configured';
  if (kind === 'auto') {
    if (!validation.configured) {
      status = 'not_configured';
    } else if (activeProviders.some((p) => p.status === 'healthy')) {
      status = 'healthy';
    } else if (activeProviders.some((p) => p.status === 'configured_untested')) {
      status = 'configured_untested';
    } else {
      status = 'degraded';
    }
  } else if (!validation.valid && kind !== 'none') {
    status = 'invalid_configuration';
  } else if (externalConfigured) {
    status = primaryProviderSummary?.status || 'configured_untested';
  }

  let baseUrlHost = null;
  if (ai.baseUrl) {
    try {
      baseUrlHost = new URL(ai.baseUrl).hostname || null;
    } catch {
      baseUrlHost = null;
    }
  } else if (primaryProviderSummary?.baseUrlHost) {
    baseUrlHost = primaryProviderSummary.baseUrlHost;
  }

  const availableModels = [
    {
      id: 'auto',
      label: 'Auto (Recommended)',
      provider: 'auto',
      providerLabel: 'Auto',
      available: externalConfigured,
      verified: true,
    },
    ...Object.values(providers).flatMap((p) =>
      p.models.map((m) => ({
        ...m,
        providerLabel: p.label,
      }))
    ),
  ];

  return {
    externalConfigured,
    primaryIntendedProvider: kind === 'auto' ? 'auto' : kind,
    routingMode: kind,
    freeOnly: ai.freeOnly !== false,
    status,
    keyConfigured: Boolean(ai.apiKey || Object.values(providers).some((p) => p.keyConfigured)),
    baseUrlHost,
    provider: externalConfigured ? (kind === 'auto' ? 'auto' : ai.provider) : 'local_deterministic',
    configuredProvider: ai.provider || 'none',
    supportedProviders: [
      'auto',
      'gemini',
      'groq',
      'cloudflare',
      'cohere',
      'openai',
      'openai_compatible',
      'openai_responses',
      'local_deterministic',
      ...customAdapters.keys(),
    ],
    model: externalConfigured ? validation.model : 'netshare-local-evidence-v1',
    supportsToolCalling: externalConfigured,
    supportsStreaming: true,
    configurationValidation: validation,
    providers,
    availableModels,
    timeoutMs: ai.timeoutMs || 25000,
    requestTimeoutMs: ai.requestTimeoutMs || 60000,
    maxRetries: ai.maxRetries ?? 1,
    limits: {
      maxConcurrentRequests: ai.maxConcurrentRequests ?? 2,
      maxActiveRequestsPerConversation: ai.maxActiveRequestsPerConversation ?? 1,
      maxFallbackAttempts: ai.maxFallbackAttempts ?? 2,
      defaultContextTokens: ai.defaultContextTokens ?? 6000,
      maxOutputTokens: ai.maxOutputTokens ?? 2048,
      maxToolSteps: ai.maxToolSteps ?? 5,
      maxToolRounds: ai.maxToolRounds || 5,
      maxRunDurationMs: ai.maxRunDurationMs || 90000,
      maxLlmRequestsPerRun: ai.maxLlmRequestsPerRun || 10,
      maxContextChars: ai.maxContextChars || 24000,
      backgroundProviderTesting: ai.backgroundProviderTesting === true,
      browserMaxConcurrency: ai.browserMaxConcurrency ?? 1,
      ollamaEnabled: ai.ollamaEnabled === true,
    },
    capabilities: {
      availableLocally: [
        'Objective keyword & entity extraction',
        'Structured research step & budget planning',
        'TF relevance search & numeric/price delta calculator across collected docs',
        'Entity/table/contradiction detection across collected HTML & PDF pages',
        'Coverage scoring & source-cited structured evidence packaging',
      ],
      externalAiOnly: [
        'Multi-provider Gemini, Groq, Cloudflare Workers AI, and Cohere function calling & research synthesis',
        'Abstractive cross-document executive synthesis, reasoning & nuanced follow-ups',
      ],
      limitation: externalConfigured
        ? null
        : (validation.errors[0] ||
          'External AI provider credentials are not configured on this server; deterministic local evidence tools are active.'),
    },
    stats: { ...providerStats },
    ...(includeDiagnostics ? { diagnostics: getAiResourceDiagnostics() } : {}),
  };
};

const groupConversationTurns = (list) => {
  const groups = [];
  let i = 0;
  while (i < list.length) {
    const cur = list[i];
    if (!cur) {
      i += 1;
      continue;
    }
    if (cur.role === 'system') {
      groups.push({ pinned: true, messages: [cur] });
      i += 1;
      continue;
    }
    if (cur.role === 'assistant') {
      const groupMsgs = [cur];
      let j = i + 1;
      while (j < list.length && list[j]?.role === 'tool') {
        groupMsgs.push(list[j]);
        j += 1;
      }
      groups.push({ pinned: false, messages: groupMsgs });
      i = j;
      continue;
    }
    if (cur.role === 'tool') {
      i += 1;
      continue;
    }
    groups.push({ pinned: false, messages: [cur] });
    i += 1;
  }
  return groups;
};

const stripOrphanedToolMessages = (list) => {
  const out = [];
  let activeCallIds = new Set();
  let activeCallNames = new Set();
  let expectingTools = false;

  for (const m of list) {
    if (!m) continue;
    if (m.role === 'tool') {
      if (!expectingTools) continue;
      const cid = m.tool_call_id || m.toolCallId || m.id;
      if (cid && activeCallIds.size > 0 && !activeCallIds.has(String(cid))) continue;
      if (!cid && m.name && activeCallNames.size > 0 && !activeCallNames.has(String(m.name))) continue;
      out.push(m);
      continue;
    }

    out.push(m);
    if (m.role === 'assistant') {
      const rawCalls = Array.isArray(m.tool_calls) ? m.tool_calls : (Array.isArray(m.toolCalls) ? m.toolCalls : []);
      if (rawCalls.length > 0) {
        expectingTools = true;
        activeCallIds = new Set(rawCalls.map((tc, idx) => String(tc.id || `call_${idx}`)).filter(Boolean));
        activeCallNames = new Set(rawCalls.map(tc => String(tc?.function?.name || tc?.name || '')).filter(Boolean));
      } else {
        expectingTools = false;
        activeCallIds = new Set();
        activeCallNames = new Set();
      }
    } else {
      expectingTools = false;
      activeCallIds = new Set();
      activeCallNames = new Set();
    }
  }
  return out;
};

/**
 * Compacts long message arrays safely by summarizing bulky payloads first and
 * removing entire atomic turn groups (preserving assistant tool-call + tool-result pairing).
 */
export const compactConversationMessages = (messages = [], maxChars = 48000) => {
  const list = stripOrphanedToolMessages(Array.isArray(messages) ? messages.map(m => ({ ...m })) : []);
  const totalSize = (arr = list) => JSON.stringify(arr).length;
  if (totalSize() <= maxChars) return list;

  for (let i = 0; i < Math.max(0, list.length - 4); i++) {
    const m = list[i];
    if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 600) {
      m.content = `${m.content.slice(0, 500)}\n...[older tool output compacted for context budget]`;
    } else if (typeof m.content === 'string' && m.content.length > 1600) {
      m.content = `${m.content.slice(0, 1400)}...[compacted]`;
    }
    if (totalSize() <= maxChars) return list;
  }

  const groups = groupConversationTurns(list);
  const pinnedCount = groups.filter(g => g.pinned).length;
  while (groups.length - pinnedCount > 2) {
    const flatNow = groups.flatMap(g => g.messages);
    if (flatNow.length <= 6 || totalSize(flatNow) <= maxChars) break;
    const dropGroupIdx = groups.findIndex(g => !g.pinned);
    if (dropGroupIdx === -1) break;
    if (dropGroupIdx >= groups.length - 2) break;
    groups.splice(dropGroupIdx, 1);
  }

  return stripOrphanedToolMessages(groups.flatMap(g => g.messages));
};

const createMergedSignal = (timeoutMs, externalSignal) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`AI request timed out after ${timeoutMs}ms`)), timeoutMs);
  const onExternalAbort = () => controller.abort(externalSignal.reason || new Error('Cancelled by user'));
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    },
  };
};

const safeJsonParseArgs = (raw) => {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ok: true, value: raw };
  const str = String(raw || '{}').trim();
  if (!str) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(str);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ok: true, value: parsed };
    return { ok: false, error: 'Arguments must decode to a JSON object.', raw: str.slice(0, 300) };
  } catch (err) {
    return { ok: false, error: err.message || 'Malformed JSON arguments', raw: str.slice(0, 300) };
  }
};

const isRetryableHttpStatus = (status) => status === 429 || status >= 500;

const parseRetryAfterMs = (res, errBodyText = '') => {
  const raw = res?.headers?.get?.('retry-after');
  if (raw != null && raw !== '') {
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(600000, Math.round(secs * 1000));
    }
  }
  const delayMatch = String(errBodyText || '').match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (delayMatch) {
    const secs = Number(delayMatch[1]);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(600000, Math.round(secs * 1000));
    }
  }
  return undefined;
};

const makeInvalidResponseError = (message) =>
  Object.assign(new Error(message), { code: 'invalid_response', retryable: false });

const makeQuotaError = (message) =>
  Object.assign(new Error(message), { code: 'quota_exceeded', httpStatus: 429, retryable: false });

const parseJsonResponseOrThrow = async (res, providerLabel) => {
  try {
    return await res.json();
  } catch (err) {
    throw makeInvalidResponseError(`${providerLabel} returned invalid JSON response: ${err?.message || 'parse failed'}`);
  }
};

const sleepWithMs = (ms, abortSignal = null) => new Promise((resolve, reject) => {
  if (abortSignal?.aborted) {
    const err = new Error('Agent generation cancelled by client.');
    err.name = 'AbortError';
    err.code = 'AGENT_CANCELLED';
    return reject(err);
  }
  let timer = null;
  const onAbort = () => {
    if (timer) clearTimeout(timer);
    const err = new Error('Agent generation cancelled by client.');
    err.name = 'AbortError';
    err.code = 'AGENT_CANCELLED';
    reject(err);
  };
  timer = setTimeout(() => {
    abortSignal?.removeEventListener?.('abort', onAbort);
    resolve();
  }, ms);
  abortSignal?.addEventListener?.('abort', onAbort, { once: true });
});

const parseSseChatStream = async (res, fallbackModel, onTokenDelta) => {
  const reader = res.body?.getReader?.();
  if (!reader) {
    throw makeInvalidResponseError('Streaming response missing readable body.');
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let usedModel = fallbackModel;
  let promptTokens = 0;
  let completionTokens = 0;
  let finishReason = 'stop';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payloadStr = line.slice(5).trim();
      if (!payloadStr || payloadStr === '[DONE]') continue;
      try {
        const chunk = JSON.parse(payloadStr);
        if (chunk.model) usedModel = chunk.model;
        if (chunk.usage) {
          promptTokens = Number(chunk.usage.prompt_tokens || promptTokens);
          completionTokens = Number(chunk.usage.completion_tokens || completionTokens);
        }
        const delta = chunk.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          text += delta;
          if (typeof onTokenDelta === 'function') {
            await onTokenDelta(delta);
          }
        }
        if (chunk.choices?.[0]?.finish_reason) {
          finishReason = chunk.choices[0].finish_reason;
        }
      } catch {
        // Ignore partial non-JSON SSE keepalives
      }
    }
  }

  return { text, toolCalls: [], model: usedModel, finishReason, promptTokens, completionTokens };
};

const invokeOpenAiCompatibleTurn = async ({
  providerKind = 'openai_compatible',
  systemPrompt,
  messages = [],
  toolDeclarations = [],
  maxTokens = 1600,
  temperature = 0.2,
  responseMimeType = null,
  abortSignal = null,
  onTokenDelta = null,
  ai,
}) => {
  const baseUrl = String(ai.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = ai.model || 'gpt-4o-mini';
  const rawMaxChars = ai.maxContextChars || config.aiProvider?.maxContextChars || 48000;
  const maxChars = Math.max(2000, rawMaxChars - String(systemPrompt || '').length);

  ensureCurrentBudgetWindows();

  const formattedMessages = [];
  if (systemPrompt) formattedMessages.push({ role: 'system', content: systemPrompt });

  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'user') {
      formattedMessages.push({ role: 'user', content: String(m.content || '') });
    } else if (m.role === 'assistant') {
      const hasToolCalls = Array.isArray(m.toolCalls) && m.toolCalls.length > 0;
      const contentVal = m.content != null && String(m.content).length > 0
        ? String(m.content)
        : (providerKind === 'cohere' && hasToolCalls ? '' : null);
      const msgObj = { role: 'assistant', content: contentVal };
      if (hasToolCalls) {
        msgObj.tool_calls = m.toolCalls.map((tc, idx) => ({
          id: tc.id || `call_${idx}`,
          type: 'function',
          function: {
            name: tc.name,
            arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {}),
          },
        }));
      }
      formattedMessages.push(msgObj);
    } else if (m.role === 'tool') {
      formattedMessages.push({
        role: 'tool',
        tool_call_id: m.toolCallId || m.id || 'call_0',
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? {}),
      });
    }
  }

  const compacted = stripOrphanedToolMessages(compactConversationMessages(formattedMessages, maxChars));

  if (providerKind === 'cloudflare') {
    const estNeurons = estimateCloudflareNeurons(model, JSON.stringify(compacted).length + maxTokens * 3);
    const limit = Number(ai.dailyNeuronLimit ?? config.aiProvider?.cloudflare?.dailyNeuronLimit ?? 10000);
    if ((usageAccounting.cloudflare.neuronsUsed + estNeurons) > limit) {
      throw makeQuotaError(`Cloudflare daily neuron limit (${limit}) reached.`);
    }
  } else if (providerKind === 'cohere') {
    const limit = Number(ai.monthlyRequestLimit ?? config.aiProvider?.cohere?.monthlyRequestLimit ?? 1000);
    if ((usageAccounting.cohere.requestsUsed + 1) > limit) {
      throw makeQuotaError(`Cohere monthly request limit (${limit}) reached.`);
    }
  }

  const modelSpec = findModelSpec(providerKind, model);
  const canUseTools = Array.isArray(toolDeclarations) && toolDeclarations.length > 0 && modelSpec?.supportsTools !== false;
  const wantsStream = typeof onTokenDelta === 'function' && !canUseTools && responseMimeType !== 'application/json';

  const payload = {
    model,
    temperature,
    max_tokens: maxTokens,
    messages: compacted,
  };
  if (wantsStream) {
    payload.stream = true;
  }

  if (canUseTools) {
    payload.tools = toolDeclarations.map(t => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters || { type: 'object', properties: {} },
      },
    }));
    if (providerKind !== 'cohere') {
      payload.tool_choice = 'auto';
    }
  } else if (responseMimeType === 'application/json' && modelSpec?.supportsJson !== false && providerKind !== 'cohere') {
    payload.response_format = { type: 'json_object' };
  }

  const merged = createMergedSignal(ai.timeoutMs || 25000, abortSignal);
  const label = PROVIDER_LABELS[providerKind] || 'OpenAI';

  try {
    if (providerKind === 'cohere') {
      usageAccounting.cohere.requestsUsed += 1;
    } else if (providerKind === 'cloudflare') {
      usageAccounting.cloudflare.requestsToday += 1;
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      signal: merged.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ai.apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(`${label} HTTP ${res.status}: ${redactSecrets(errText).slice(0, 240)}`);
      err.httpStatus = res.status;
      err.retryable = isRetryableHttpStatus(res.status);
      const retryAfterMs = parseRetryAfterMs(res, errText);
      if (retryAfterMs !== undefined) err.retryAfterMs = retryAfterMs;
      throw err;
    }

    const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
      const streamed = await parseSseChatStream(res, model, onTokenDelta);
      if (providerKind === 'cloudflare') {
        const headerNeurons = Number(res.headers?.get?.('cf-ai-neurons') || res.headers?.get?.('x-neurons-used') || 0);
        const usedNeurons = headerNeurons > 0
          ? headerNeurons
          : estimateCloudflareNeurons(streamed.model, JSON.stringify(compacted).length, streamed.promptTokens + streamed.completionTokens);
        usageAccounting.cloudflare.neuronsUsed += usedNeurons;
        usageAccounting.cloudflare.lastReconciledNeurons = headerNeurons > 0 ? headerNeurons : null;
        usageAccounting.cloudflare.lastReconciledAt = new Date().toISOString();
      }
      return {
        text: streamed.text,
        toolCalls: [],
        model: streamed.model,
        finishReason: streamed.finishReason,
        streamed: true,
        usage: {
          promptTokens: streamed.promptTokens,
          completionTokens: streamed.completionTokens,
          totalTokens: streamed.promptTokens + streamed.completionTokens,
          estimatedCostUsd: estimateLlmCostUsd(streamed.model, streamed.promptTokens, streamed.completionTokens, providerKind),
        },
      };
    }

    const data = await parseJsonResponseOrThrow(res, label);
    const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
    if (!choice) {
      throw makeInvalidResponseError(`${label} response missing choices[0].`);
    }
    const msg = choice.message || {};
    const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const toolCalls = rawCalls.map((tc, idx) => {
      const fn = tc?.function || {};
      const parsed = safeJsonParseArgs(fn.arguments);
      return {
        id: tc.id || `${providerKind}_call_${Date.now()}_${idx}`,
        name: String(fn.name || ''),
        arguments: parsed.ok ? parsed.value : { __parseError: parsed.error, __raw: parsed.raw },
      };
    });
    const usage = data?.usage || {};
    const promptTokens = Number(usage.prompt_tokens || 0);
    const completionTokens = Number(usage.completion_tokens || 0);
    const usedModel = data?.model || model;
    const textOut = typeof msg.content === 'string'
      ? msg.content
      : (Array.isArray(msg.content) ? msg.content.map((p) => p?.text || '').join('\n') : '');

    if (wantsStream && textOut && typeof onTokenDelta === 'function') {
      await streamTextDeltas(textOut, onTokenDelta, abortSignal);
    }

    if (providerKind === 'cloudflare') {
      const bodyNeurons = Number(data?.usage?.neurons || 0);
      const headerNeurons = Number(res.headers?.get?.('cf-ai-neurons') || res.headers?.get?.('x-neurons-used') || 0);
      const reported = bodyNeurons || headerNeurons;
      const usedNeurons = reported > 0
        ? reported
        : estimateCloudflareNeurons(usedModel, JSON.stringify(compacted).length, promptTokens + completionTokens);
      usageAccounting.cloudflare.neuronsUsed += usedNeurons;
      if (reported > 0) {
        usageAccounting.cloudflare.lastReconciledNeurons = reported;
        usageAccounting.cloudflare.lastReconciledAt = new Date().toISOString();
      }
    }

    return {
      text: textOut,
      toolCalls,
      model: usedModel,
      finishReason: choice.finish_reason || (toolCalls.length ? 'tool_calls' : 'stop'),
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostUsd: estimateLlmCostUsd(usedModel, promptTokens, completionTokens, providerKind),
      },
    };
  } finally {
    merged.cleanup();
  }
};

/**
 * Native Cohere V2 API call for document retrieval grounding and citation spans.
 */
export const invokeCohereV2DocumentTurn = async ({
  systemPrompt = '',
  messages = [],
  documents = [],
  maxTokens = 1600,
  temperature = 0.2,
  abortSignal = null,
  overrideConfig = null,
}) => {
  const ai = overrideConfig || {};
  const creds = getProviderCredentials('cohere', overrideConfig
    ? {
        ...config.aiProvider,
        cohere: {
          ...config.aiProvider?.cohere,
          ...(overrideConfig.apiKey ? { enabled: overrideConfig.enabled ?? true } : {}),
          ...overrideConfig,
        },
      }
    : config.aiProvider);
  if (!creds?.configured) {
    throw Object.assign(new Error('Cohere is not configured or disabled.'), { code: 'AI_NOT_CONFIGURED' });
  }
  ensureCurrentBudgetWindows();
  const limit = Number(ai.monthlyRequestLimit ?? creds.monthlyRequestLimit ?? 1000);
  if ((usageAccounting.cohere.requestsUsed + 1) > limit) {
    throw makeQuotaError(`Cohere monthly request limit (${limit}) reached.`);
  }

  const v2BaseUrl = String(ai.v2BaseUrl || creds.v2BaseUrl || 'https://api.cohere.com/v2').replace(/\/+$/, '');
  const model = ai.model || config.aiProvider?.cohere?.documentModel || 'command-a-03-2025';
  const v2Messages = [];
  if (systemPrompt) v2Messages.push({ role: 'system', content: systemPrompt });
  for (const m of messages) {
    if (!m || !['user', 'assistant'].includes(m.role)) continue;
    v2Messages.push({ role: m.role, content: String(m.content || '') });
  }
  const formattedDocs = (Array.isArray(documents) ? documents : []).slice(0, 20).map((doc, idx) => ({
    id: String(doc.id || doc._id || `doc_${idx + 1}`),
    data: {
      title: String(doc.title || doc.pageTitle || 'Source'),
      url: String(doc.url || doc.finalUrl || ''),
      text: String(doc.text || doc.excerpt || doc.extractedText || '').slice(0, 6000),
    },
  }));

  const merged = createMergedSignal(ai.timeoutMs || config.aiProvider?.timeoutMs || 25000, abortSignal);
  try {
    usageAccounting.cohere.requestsUsed += 1;
    const res = await fetch(`${v2BaseUrl}/chat`, {
      method: 'POST',
      signal: merged.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: v2Messages,
        documents: formattedDocs,
        max_tokens: maxTokens,
        temperature,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(`Cohere V2 HTTP ${res.status}: ${redactSecrets(errText).slice(0, 240)}`);
      err.httpStatus = res.status;
      err.retryable = isRetryableHttpStatus(res.status);
      throw err;
    }
    const data = await parseJsonResponseOrThrow(res, 'Cohere V2');
    const contentBlocks = Array.isArray(data?.message?.content) ? data.message.content : [];
    const text = contentBlocks.map((b) => b?.text || '').join('\n').trim();
    const citations = Array.isArray(data?.message?.citations) ? data.message.citations : [];
    const billed = data?.usage?.billed_units || data?.usage?.tokens || {};
    const promptTokens = Number(billed.input_tokens || 0);
    const completionTokens = Number(billed.output_tokens || 0);

    return {
      providerMode: 'cohere',
      modelUsed: model,
      text,
      citations,
      toolCalls: [],
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostUsd: 0,
      },
    };
  } finally {
    merged.cleanup();
  }
};

const invokeOpenAiResponsesTurn = async ({
  systemPrompt,
  messages = [],
  toolDeclarations = [],
  maxTokens = 1600,
  temperature = 0.2,
  abortSignal = null,
  ai,
}) => {
  const baseUrl = String(ai.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = ai.model || 'gpt-4o-mini';
  const rawMaxChars = ai.maxContextChars || config.aiProvider?.maxContextChars || 48000;
  const maxChars = Math.max(2000, rawMaxChars - String(systemPrompt || '').length);

  const compactedSource = compactConversationMessages(messages, maxChars);
  const emittedCallIds = new Set();
  const inputItems = [];

  for (const m of compactedSource) {
    if (!m) continue;
    if (m.role === 'user') {
      inputItems.push({ role: 'user', content: String(m.content || '') });
    } else if (m.role === 'assistant') {
      const hasToolCalls = Array.isArray(m.toolCalls) && m.toolCalls.length > 0;
      if ((m.content != null && String(m.content).length > 0) || !hasToolCalls) {
        inputItems.push({ role: 'assistant', content: String(m.content || '') });
      }
      if (hasToolCalls) {
        m.toolCalls.forEach((tc, idx) => {
          const callId = String(tc.id || `call_${idx}`);
          emittedCallIds.add(callId);
          inputItems.push({
            type: 'function_call',
            call_id: callId,
            name: String(tc.name || ''),
            arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {}),
          });
        });
      }
    } else if (m.role === 'tool') {
      const callId = String(m.toolCallId || m.id || 'call_0');
      if (!emittedCallIds.has(callId)) continue;
      inputItems.push({
        type: 'function_call_output',
        call_id: callId,
        output: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? {}),
      });
    }
  }

  const payload = {
    model,
    input: inputItems,
    max_output_tokens: maxTokens,
  };
  if (systemPrompt) payload.instructions = systemPrompt;
  if (temperature != null) payload.temperature = temperature;

  if (Array.isArray(toolDeclarations) && toolDeclarations.length > 0) {
    payload.tools = toolDeclarations.map(t => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.parameters || { type: 'object', properties: {} },
    }));
    payload.tool_choice = 'auto';
  }

  const merged = createMergedSignal(ai.timeoutMs || 25000, abortSignal);
  try {
    const res = await fetch(`${baseUrl}/responses`, {
      method: 'POST',
      signal: merged.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ai.apiKey}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(`OpenAI Responses HTTP ${res.status}: ${redactSecrets(errText).slice(0, 240)}`);
      err.httpStatus = res.status;
      err.retryable = isRetryableHttpStatus(res.status);
      const retryAfterMs = parseRetryAfterMs(res, errText);
      if (retryAfterMs !== undefined) err.retryAfterMs = retryAfterMs;
      throw err;
    }

    const data = await parseJsonResponseOrThrow(res, 'OpenAI Responses');
    if (!Array.isArray(data?.output) && typeof data?.output_text !== 'string') {
      throw makeInvalidResponseError('OpenAI Responses payload missing output array and output_text.');
    }
    const output = Array.isArray(data?.output) ? data.output : [];
    const textParts = [];
    const toolCalls = [];

    for (const item of output) {
      if (!item) continue;
      if (item.type === 'message' && Array.isArray(item.content)) {
        for (const part of item.content) {
          if ((part?.type === 'output_text' || part?.type === 'text') && typeof part.text === 'string') {
            textParts.push(part.text);
          }
        }
      } else if (item.type === 'function_call') {
        const parsed = safeJsonParseArgs(item.arguments);
        toolCalls.push({
          id: item.call_id || item.id || `openai_resp_call_${Date.now()}_${toolCalls.length}`,
          name: String(item.name || ''),
          arguments: parsed.ok ? parsed.value : { __parseError: parsed.error, __raw: parsed.raw },
        });
      }
    }

    const text = textParts.join('\n').trim() || (typeof data?.output_text === 'string' ? data.output_text : '');
    const usage = data?.usage || {};
    const promptTokens = Number(usage.input_tokens ?? usage.prompt_tokens ?? 0);
    const completionTokens = Number(usage.output_tokens ?? usage.completion_tokens ?? 0);
    const usedModel = data?.model || model;
    return {
      text,
      toolCalls,
      model: usedModel,
      finishReason: toolCalls.length ? 'tool_calls' : (data?.status === 'completed' ? 'stop' : (data?.status || 'stop')),
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostUsd: estimateLlmCostUsd(usedModel, promptTokens, completionTokens, 'openai'),
      },
    };
  } finally {
    merged.cleanup();
  }
};

const invokeGeminiTurn = async ({
  systemPrompt,
  messages = [],
  toolDeclarations = [],
  maxTokens = 1600,
  temperature = 0.2,
  responseMimeType = null,
  responseSchema = null,
  abortSignal = null,
  onTokenDelta = null,
  ai,
}) => {
  const model = ai.model || 'gemini-3.5-flash-lite';
  const baseUrl = String(ai.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const rawMaxChars = ai.maxContextChars || config.aiProvider?.maxContextChars || 48000;
  const maxChars = Math.max(2000, rawMaxChars - String(systemPrompt || '').length);

  const contents = [];
  let activeGeminiCallNames = new Set();
  for (const m of compactConversationMessages(messages, maxChars)) {
    if (!m) continue;
    if (m.role === 'user') {
      activeGeminiCallNames = new Set();
      const parts = [{ text: String(m.content || '') }];
      if (Array.isArray(m.images)) {
        for (const img of m.images.slice(0, 2)) {
          if (img?.base64Data) {
            parts.push({
              inlineData: {
                mimeType: String(img.mimeType || 'image/png'),
                data: String(img.base64Data),
              },
            });
          }
        }
      }
      contents.push({ role: 'user', parts });
    } else if (m.role === 'assistant') {
      let parts = [];
      if (Array.isArray(m.geminiParts) && m.geminiParts.length > 0) {
        parts = m.geminiParts;
        const callNames = m.geminiParts.map(p => p?.functionCall?.name).filter(Boolean);
        activeGeminiCallNames = new Set(callNames.map(n => String(n)));
      } else {
        if (m.content) parts.push({ text: String(m.content) });
        if (Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
          activeGeminiCallNames = new Set(m.toolCalls.map(tc => String(tc.name || '')).filter(Boolean));
          for (const tc of m.toolCalls) {
            const fcPart = {
              functionCall: {
                name: tc.name,
                args: tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {},
              },
            };
            if (tc.thoughtSignature) fcPart.thoughtSignature = tc.thoughtSignature;
            parts.push(fcPart);
          }
        } else {
          activeGeminiCallNames = new Set();
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
      const fnName = String(m.name || 'tool');
      if (activeGeminiCallNames.size === 0 || !activeGeminiCallNames.has(fnName)) continue;
      let parsedContent = m.content;
      if (typeof m.content === 'string') {
        try {
          parsedContent = JSON.parse(m.content);
        } catch {
          parsedContent = { output: m.content };
        }
      }
      const part = {
        functionResponse: {
          name: m.name || 'tool',
          response: parsedContent && typeof parsedContent === 'object' && !Array.isArray(parsedContent)
            ? parsedContent
            : { result: parsedContent },
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.parts) && prev.parts.every(p => p.functionResponse)) {
        prev.parts.push(part);
      } else {
        contents.push({ role: 'user', parts: [part] });
      }
    }
  }

  const generationConfig = { temperature, maxOutputTokens: maxTokens };
  if ((!Array.isArray(toolDeclarations) || toolDeclarations.length === 0) && responseMimeType === 'application/json') {
    generationConfig.responseMimeType = 'application/json';
    if (responseSchema && typeof responseSchema === 'object') {
      generationConfig.responseSchema = responseSchema;
    }
  }
  const body = {
    contents,
    generationConfig,
  };
  if (systemPrompt) {
    body.systemInstruction = { parts: [{ text: systemPrompt }] };
  }
  if (Array.isArray(toolDeclarations) && toolDeclarations.length > 0) {
    body.tools = [{
      functionDeclarations: toolDeclarations.map(t => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters || { type: 'object', properties: {} },
      })),
    }];
    body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
  }

  const merged = createMergedSignal(ai.timeoutMs || 25000, abortSignal);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: merged.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': ai.apiKey,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(`Gemini HTTP ${res.status}: ${redactSecrets(errText).slice(0, 240)}`);
      err.httpStatus = res.status;
      const retryAfterMs = parseRetryAfterMs(res, errText);
      const isQuotaExhausted = res.status === 429 && /insufficient_quota|quota\s*exceeded|exceeded\s+your\s+current\s+quota|limit:\s*0|free_tier/i.test(errText);
      err.retryable = !isQuotaExhausted && isRetryableHttpStatus(res.status);
      if (retryAfterMs !== undefined) err.retryAfterMs = retryAfterMs;
      throw err;
    }
    const data = await parseJsonResponseOrThrow(res, 'Gemini');
    if (!Array.isArray(data?.candidates)) {
      throw makeInvalidResponseError('Gemini response missing candidates array.');
    }
    const candidate = data.candidates[0] || {};
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const textParts = [];
    const toolCalls = [];
    parts.forEach((p, idx) => {
      if (typeof p?.text === 'string' && p.text && !p?.thought) textParts.push(p.text);
      if (p?.functionCall?.name) {
        toolCalls.push({
          id: `gemini_call_${Date.now()}_${idx}`,
          name: String(p.functionCall.name),
          arguments: (p.functionCall.args && typeof p.functionCall.args === 'object') ? p.functionCall.args : {},
          ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {}),
        });
      }
    });
    const textOut = textParts.join('\n');
    if (typeof onTokenDelta === 'function' && !toolCalls.length && textOut) {
      await streamTextDeltas(textOut, onTokenDelta, abortSignal);
    }
    const usageMeta = data?.usageMetadata || {};
    const promptTokens = Number(usageMeta.promptTokenCount || 0);
    const completionTokens = Number(usageMeta.candidatesTokenCount || 0);
    return {
      text: textOut,
      toolCalls,
      rawModelParts: parts,
      model: data?.modelVersion || model,
      finishReason: candidate.finishReason || (toolCalls.length ? 'FUNCTION_CALL' : 'STOP'),
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostUsd: estimateLlmCostUsd(model, promptTokens, completionTokens, 'gemini'),
      },
    };
  } finally {
    merged.cleanup();
  }
};

const invokeSingleCandidateAttempt = async ({
  candidateKind,
  candidateAi,
  systemPrompt,
  messages,
  toolDeclarations,
  maxTokens,
  temperature,
  responseMimeType,
  responseSchema,
  abortSignal,
  onTokenDelta,
}) => {
  if (customAdapters.has(candidateKind)) {
    return customAdapters.get(candidateKind).invokeTurn({
      systemPrompt,
      messages,
      toolDeclarations,
      maxTokens,
      temperature,
      abortSignal,
      ai: candidateAi,
    });
  }
  if (candidateKind === 'gemini') {
    return invokeGeminiTurn({
      systemPrompt,
      messages,
      toolDeclarations,
      maxTokens,
      temperature,
      responseMimeType,
      responseSchema,
      abortSignal,
      onTokenDelta,
      ai: candidateAi,
    });
  }
  if (candidateKind === 'openai_responses') {
    return invokeOpenAiResponsesTurn({
      systemPrompt,
      messages,
      toolDeclarations,
      maxTokens,
      temperature,
      abortSignal,
      ai: candidateAi,
    });
  }
  return invokeOpenAiCompatibleTurn({
    providerKind: candidateKind,
    systemPrompt,
    messages,
    toolDeclarations,
    maxTokens,
    temperature,
    responseMimeType,
    abortSignal,
    onTokenDelta,
    ai: candidateAi,
  });
};

const recordCandidateSuccess = (providerKey, modelId, startedAt, result) => {
  const nowIso = new Date().toISOString();
  const latency = Math.max(0, Date.now() - startedAt);
  providerStats.externalSuccess += 1;
  providerStats.lastSuccessAt = nowIso;
  providerStats.lastLatencyMs = latency;
  if (Array.isArray(result.toolCalls) && result.toolCalls.length > 0) {
    providerStats.toolCallRounds += 1;
  }
  const pTok = Number(result.usage?.promptTokens || 0);
  const cTok = Number(result.usage?.completionTokens || 0);
  const cost = Number(result.usage?.estimatedCostUsd || 0);
  providerStats.totalTokens += (pTok + cTok);
  providerStats.estimatedCostUsd = Number((providerStats.estimatedCostUsd + cost).toFixed(6));

  const tel = perProviderTelemetry[providerKey];
  if (tel) {
    tel.totalCalls += 1;
    tel.successCount += 1;
    tel.lastSuccessAt = nowIso;
    tel.lastVerifiedAt = nowIso;
    tel.lastLatencyMs = latency;
  }
  providerAuthFailures.delete(providerKey);
  if (modelId) {
    verifiedModels.set(`${providerKey}:${modelId}`, { ok: true, checkedAt: nowIso, error: null });
  }
};

const recordCandidateFailure = (providerKey, modelId, err, aiConfig) => {
  const normalized = normalizeProviderError(err);
  const nowIso = new Date().toISOString();
  if (normalized.code === 'rate_limited') providerStats.rateLimitedCount += 1;
  if (normalized.code === 'timeout') providerStats.timeoutCount += 1;

  providerStats.externalFailures += 1;
  providerStats.lastError = redactSecrets(normalized.message);
  providerStats.lastErrorAt = nowIso;
  providerStats.lastErrorCode = normalized.code;

  const tel = perProviderTelemetry[providerKey];
  if (tel) {
    tel.totalCalls += 1;
    tel.failureCount += 1;
    if (normalized.code === 'rate_limited') tel.rateLimitedCount += 1;
    if (normalized.code === 'timeout') tel.timeoutCount += 1;
    tel.lastError = redactSecrets(normalized.message);
    tel.lastErrorAt = nowIso;
    tel.lastErrorCode = normalized.code;
  }

  if (normalized.code === 'auth_failed') {
    providerAuthFailures.set(providerKey, normalized.message);
    if (modelId) verifiedModels.set(`${providerKey}:${modelId}`, { ok: false, checkedAt: nowIso, error: normalized.message });
  } else if (normalized.code === 'deprecated_model' && modelId) {
    deprecatedModels.add(`${providerKey}:${modelId}`);
    verifiedModels.set(`${providerKey}:${modelId}`, { ok: false, checkedAt: nowIso, error: normalized.message });
  } else if (modelId && normalized.code === 'invalid_request') {
    verifiedModels.set(`${providerKey}:${modelId}`, { ok: false, checkedAt: nowIso, error: normalized.message });
  }

  const shouldCooldown =
    normalized.code === 'quota_exceeded' ||
    (normalized.code === 'rate_limited' && Number(err?.retryAfterMs) > 0);
  if (shouldCooldown && aiConfig?.quotaCooldownMs !== 0) {
    const defaultCooldown = normalized.code === 'quota_exceeded'
      ? (aiConfig?.quotaCooldownMs || config.aiProvider?.quotaCooldownMs || 60000)
      : Math.min(30000, Number(err?.retryAfterMs) || 5000);
    const until = Date.now() + Math.max(defaultCooldown, Number(err?.retryAfterMs) || 0);
    providerCooldowns.set(`${providerKey}:${modelId || 'default'}`, until);
    if (normalized.code === 'quota_exceeded') {
      providerCooldowns.set(`${providerKey}:default`, until);
    }
  }

  if (err && typeof err === 'object') {
    err.normalized = normalized;
  }
  return normalized;
};

/**
 * Executes one LLM reasoning/tool-calling turn across Gemini, Groq, Cloudflare Workers AI,
 * Cohere, or OpenAI-compatible backends with task routing and bounded automatic fallback.
 */
export const runExternalLlmToolTurn = async ({
  systemPrompt,
  messages = [],
  toolDeclarations = [],
  maxTokens = 1600,
  temperature = 0.2,
  responseMimeType = null,
  responseSchema = null,
  abortSignal = null,
  onTokenDelta = null,
  taskType = 'general_conversation',
  requiresVision = false,
  overrideConfig = null,
}) => {
  const baseAi = config.aiProvider || {};
  const mergedAi = overrideConfig
    ? { ...baseAi, apiKey: undefined, baseUrl: undefined, model: undefined, ...overrideConfig }
    : baseAi;
  const needsVision = Boolean(
    requiresVision || messages.some((m) => Array.isArray(m?.images) && m.images.length > 0)
  );

  // Enforce free-only / deprecated validation cleanly when selecting explicit NetShare models
  const selCheck = validateRequestedModelSelection({
    provider: mergedAi.provider || 'auto',
    model: mergedAi.model || 'auto',
    aiConfig: mergedAi,
  });
  if (!selCheck.valid && !(overrideConfig?.provider && ['openai', 'openai_responses', 'openai_compatible'].includes(String(overrideConfig.provider).toLowerCase()))) {
    const err = new Error(selCheck.error);
    err.code = selCheck.code === 'deprecated_model' ? 'deprecated_model' : 'AI_MODEL_DISALLOWED';
    err.retryable = false;
    throw err;
  }

  const kind = resolveProviderKind(mergedAi);
  const isLegacySingleMode =
    Boolean(customAdapters.has(kind)) ||
    kind === 'openai_compatible' ||
    kind === 'openai_responses';

  // Legacy single-provider & custom adapter path preserves full backwards-compatibility
  if (isLegacySingleMode || mergedAi.disableFallback === true) {
    const activeAi = { ...mergedAi };
    if (['gemini', 'groq', 'cloudflare', 'cohere'].includes(kind) && !activeAi.apiKey) {
      const creds = getProviderCredentials(kind, mergedAi);
      if (creds?.configured) {
        activeAi.apiKey = creds.apiKey;
        activeAi.baseUrl = activeAi.baseUrl || creds.baseUrl;
        activeAi.model = activeAi.model || creds.defaultModel;
        activeAi.dailyNeuronLimit = creds.dailyNeuronLimit;
        activeAi.monthlyRequestLimit = creds.monthlyRequestLimit;
      }
    }

    const validation = validateAiProviderConfig(activeAi);
    const externalConfigured = Boolean(kind !== 'none' && (activeAi.apiKey || customAdapters.has(kind)));
    if (!externalConfigured) {
      const err = new Error('No external AI provider configured.');
      err.code = 'AI_NOT_CONFIGURED';
      throw err;
    }
    if (!validation.valid) {
      const err = new Error(validation.errors.join(' '));
      err.code = 'AI_INVALID_CONFIG';
      err.retryable = false;
      throw err;
    }

    providerStats.totalCalls += 1;
    providerStats.lastUsedAt = new Date().toISOString();
    const startedAt = Date.now();
    const maxRetries = Math.max(0, Math.min(3, activeAi.maxRetries ?? 1));
    const keyTag = activeAi.apiKey ? String(activeAi.apiKey).slice(-6) : 'nokey';
    const cooldownKey = `${kind}:${activeAi.baseUrl || 'default'}:${activeAi.model || 'default'}:${keyTag}`;
    const activeCooldownUntil = activeAi.quotaCooldownMs === 0 ? 0 : (providerCooldowns.get(cooldownKey) || 0);

    const invokeFallbackIfConfigured = async (primaryErr) => {
      if (mergedAi.disableFallback === true) return null;
      const fbProvider = (activeAi.fallbackProvider || '').trim().toLowerCase();
      const fbModel = (activeAi.fallbackModel || '').trim();
      const fbApiKey = (activeAi.fallbackApiKey || activeAi.apiKey || '').trim();
      const fbBaseUrl = (activeAi.fallbackBaseUrl || activeAi.baseUrl || '').trim();
      if ((!fbProvider && !fbModel) || !fbApiKey) return null;
      const resolvedProvider = fbProvider || kind;
      const resolvedModel = fbModel || activeAi.model;
      if (resolvedProvider === kind && resolvedModel === activeAi.model) return null;
      const fbKey = `${resolvedProvider}:${resolvedModel || 'default'}`;
      if ((providerCooldowns.get(fbKey) || 0) > Date.now()) return null;

      providerStats.fallbackCalls += 1;
      logger.warn({ primaryProvider: kind, primaryModel: activeAi.model, fallbackProvider: resolvedProvider, fallbackModel: resolvedModel, code: primaryErr?.normalized?.code || primaryErr?.code }, 'Switching to configured fallback AI provider/model after primary failure');
      return runExternalLlmToolTurn({
        systemPrompt,
        messages,
        toolDeclarations,
        maxTokens,
        temperature,
        responseMimeType,
        responseSchema,
        abortSignal,
        onTokenDelta,
        overrideConfig: {
          ...activeAi,
          provider: resolvedProvider,
          model: resolvedModel,
          apiKey: fbApiKey,
          baseUrl: fbBaseUrl,
          fallbackProvider: '',
          fallbackModel: '',
          maxRetries: 0,
        },
      });
    };

    if (activeCooldownUntil > Date.now() && !customAdapters.has(kind)) {
      const cooldownErr = makeQuotaError('AI provider temporarily paused due to upstream quota or rate limit.');
      cooldownErr.normalized = { code: 'quota_exceeded', retryable: false, httpStatus: 429, message: cooldownErr.message };
      const fbResult = await invokeFallbackIfConfigured(cooldownErr);
      if (fbResult) return fbResult;
      throw cooldownErr;
    }

    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (abortSignal?.aborted) {
        const cancelErr = new Error('Agent generation cancelled by client.');
        cancelErr.name = 'AbortError';
        cancelErr.code = 'AGENT_CANCELLED';
        throw cancelErr;
      }
      try {
        const result = await invokeSingleCandidateAttempt({
          candidateKind: kind,
          candidateAi: activeAi,
          systemPrompt,
          messages,
          toolDeclarations,
          maxTokens,
          temperature,
          responseMimeType,
          responseSchema,
          abortSignal,
          onTokenDelta,
        });
        recordCandidateSuccess(kind, result.model || activeAi.model, startedAt, result);
        return {
          providerMode: activeAi.provider || kind,
          modelUsed: result.model,
          fallbackUsed: false,
          text: result.text || '',
          toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [],
          ...(Array.isArray(result.rawModelParts) ? { rawModelParts: result.rawModelParts } : {}),
          finishReason: result.finishReason || 'stop',
          usage: {
            promptTokens: Number(result.usage?.promptTokens || 0),
            completionTokens: Number(result.usage?.completionTokens || 0),
            totalTokens: Number(result.usage?.totalTokens || 0),
            estimatedCostUsd: Number(result.usage?.estimatedCostUsd || 0),
          },
        };
      } catch (err) {
        lastErr = err;
        const normalized = normalizeProviderError(err);
        if (normalized.code === 'rate_limited') providerStats.rateLimitedCount += 1;
        if (normalized.code === 'timeout') providerStats.timeoutCount += 1;
        if (normalized.code === 'AGENT_CANCELLED' || abortSignal?.aborted || err?.retryable === false || !normalized.retryable) {
          break;
        }
        if (attempt < maxRetries) {
          const delayMs = Math.min(4000, err?.retryAfterMs ?? ((activeAi.retryBaseDelayMs ?? 500) * (2 ** attempt)));
          if (delayMs > 0) {
            await sleepWithMs(delayMs);
            if (abortSignal?.aborted) {
              const cancelErr = new Error('Agent generation cancelled by client.');
              cancelErr.name = 'AbortError';
              cancelErr.code = 'AGENT_CANCELLED';
              throw cancelErr;
            }
          }
        }
      }
    }

    const normalized = recordCandidateFailure(kind, activeAi.model, lastErr, activeAi);
    if (activeAi.quotaCooldownMs !== 0 && (normalized.code === 'quota_exceeded' || (normalized.code === 'rate_limited' && Number(lastErr?.retryAfterMs) > 0))) {
      const until = Date.now() + Math.max(activeAi.quotaCooldownMs || 60000, Number(lastErr?.retryAfterMs) || 0);
      providerCooldowns.set(cooldownKey, until);
    }
    if (['quota_exceeded', 'rate_limited', 'provider_unavailable'].includes(normalized.code)) {
      const fbResult = await invokeFallbackIfConfigured(lastErr);
      if (fbResult) return fbResult;
    }
    throw lastErr;
  }

  // Multi-provider Auto Router + Bounded Fallback Chain (Gemini, Groq, Cloudflare Workers AI, Cohere)
  if (kind === 'none') {
    const err = new Error('No external AI provider configured.');
    err.code = 'AI_NOT_CONFIGURED';
    throw err;
  }

  const requiresTools = Array.isArray(toolDeclarations) && toolDeclarations.length > 0;
  const requiresJson = !requiresTools && responseMimeType === 'application/json';
  const requestedProv = kind === 'auto' ? 'auto' : kind;
  const requestedModel = (mergedAi.model || 'auto').trim() || 'auto';

  const candidates = buildRoutingCandidates({
    requestedProvider: requestedProv,
    requestedModel,
    taskType: needsVision ? 'vision_analysis' : taskType,
    requiresTools,
    requiresJson,
    requiresVision: needsVision,
    aiConfig: mergedAi,
    isCandidateEligible: (prov, model) => {
      if (providerAuthFailures.has(prov)) return false;
      if (deprecatedModels.has(`${prov}:${model}`)) return false;
      if (!isBudgetAvailable(prov, mergedAi)) return false;
      if (mergedAi.quotaCooldownMs !== 0 && isProviderOrModelOnCooldown(prov, model)) return false;
      return true;
    },
  });

  if (candidates.length === 0) {
    if (needsVision) {
      const err = new Error('No vision-capable external AI provider (e.g. Gemini) is configured or eligible.');
      err.code = 'VISION_UNSUPPORTED';
      throw err;
    }
    const anyConfigured = ['gemini', 'groq', 'cloudflare', 'cohere']
      .some((p) => getProviderCredentials(p, mergedAi)?.configured);
    if (!anyConfigured) {
      const err = new Error('No external AI provider configured.');
      err.code = 'AI_NOT_CONFIGURED';
      throw err;
    }
    throw makeQuotaError('All configured AI providers are temporarily in cooldown or budget-exhausted.');
  }

  providerStats.totalCalls += 1;
  providerStats.lastUsedAt = new Date().toISOString();

  const configuredMaxOut = Number(mergedAi.maxOutputTokens ?? 2048);
  const clampedMaxTokens = Math.max(64, Math.min(Number(maxTokens || configuredMaxOut), configuredMaxOut));
  const fallbackLimit = Math.max(0, Math.min(2, Number(mergedAi.maxFallbackAttempts ?? 2)));
  const maxCandidateHops = Math.min(candidates.length, 1 + fallbackLimit);
  let lastErr = null;

  for (let hop = 0; hop < maxCandidateHops; hop++) {
    const cand = candidates[hop];
    if (abortSignal?.aborted) {
      const cancelErr = new Error('Agent generation cancelled by client.');
      cancelErr.name = 'AbortError';
      cancelErr.code = 'AGENT_CANCELLED';
      throw cancelErr;
    }

    const candidateAi = {
      ...mergedAi,
      provider: cand.provider,
      model: cand.model,
      apiKey: cand.apiKey,
      baseUrl: cand.baseUrl,
      dailyNeuronLimit: cand.dailyNeuronLimit,
      monthlyRequestLimit: cand.monthlyRequestLimit,
    };

    const maxRetries = hop === 0 ? Math.max(0, Math.min(1, mergedAi.maxRetries ?? 1)) : 0;
    const startedAt = Date.now();
    let candErr = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let recordedTtft = false;
      const meteredOnTokenDelta = typeof onTokenDelta === 'function'
        ? (delta) => {
            if (!recordedTtft && delta) {
              recordedTtft = true;
              const ttft = Math.max(0, Date.now() - startedAt);
              providerStats.lastTtftMs = ttft;
              runtimeDiagnostics.ttftTotalMs += ttft;
              runtimeDiagnostics.ttftSamples += 1;
            }
            return onTokenDelta(delta);
          }
        : null;
      runtimeDiagnostics.activeLlmCalls += 1;
      try {
        const result = await invokeSingleCandidateAttempt({
          candidateKind: cand.provider,
          candidateAi,
          systemPrompt,
          messages,
          toolDeclarations,
          maxTokens: clampedMaxTokens,
          temperature,
          responseMimeType,
          responseSchema,
          abortSignal,
          onTokenDelta: meteredOnTokenDelta,
        });
        if (!recordedTtft) {
          const ttft = Math.max(0, Date.now() - startedAt);
          providerStats.lastTtftMs = ttft;
          runtimeDiagnostics.ttftTotalMs += ttft;
          runtimeDiagnostics.ttftSamples += 1;
        }
        recordCandidateSuccess(cand.provider, result.model || cand.model, startedAt, result);
        const skippedRequestedProvider = requestedProv !== 'auto' && cand.provider !== requestedProv;
        const usedFallback = hop > 0 || skippedRequestedProvider;
        if (usedFallback) {
          providerStats.fallbackCalls += 1;
          if (perProviderTelemetry[cand.provider]) perProviderTelemetry[cand.provider].fallbackCount += 1;
        }
        return {
          providerMode: cand.provider,
          modelUsed: result.model || cand.model,
          fallbackUsed: usedFallback,
          ...(usedFallback
            ? {
                fallbackFromProvider: hop > 0 ? candidates[0].provider : requestedProv,
                fallbackFromModel: hop > 0 ? candidates[0].model : (requestedModel || 'default'),
              }
            : {}),
          text: result.text || '',
          toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [],
          ...(Array.isArray(result.rawModelParts) ? { rawModelParts: result.rawModelParts } : {}),
          finishReason: result.finishReason || 'stop',
          usage: {
            promptTokens: Number(result.usage?.promptTokens || 0),
            completionTokens: Number(result.usage?.completionTokens || 0),
            totalTokens: Number(result.usage?.totalTokens || 0),
            estimatedCostUsd: Number(result.usage?.estimatedCostUsd || 0),
          },
        };
      } catch (err) {
        candErr = err;
        const normalized = normalizeProviderError(err);
        if (normalized.code === 'AGENT_CANCELLED' || abortSignal?.aborted) {
          throw err;
        }
        if (!normalized.retryable || attempt >= maxRetries) {
          break;
        }
        const delayMs = Math.min(2000, err?.retryAfterMs ?? ((mergedAi.retryBaseDelayMs ?? 350) * (2 ** attempt)));
        if (delayMs > 0) await sleepWithMs(delayMs, abortSignal);
      } finally {
        runtimeDiagnostics.activeLlmCalls = Math.max(0, runtimeDiagnostics.activeLlmCalls - 1);
      }
    }

    lastErr = candErr;
    const normalized = recordCandidateFailure(cand.provider, cand.model, candErr, mergedAi);
    logger.warn({
      provider: cand.provider,
      model: cand.model,
      code: normalized.code,
      httpStatus: normalized.httpStatus,
      hop,
      remainingHops: maxCandidateHops - hop - 1,
      message: redactSecrets(normalized.message),
    }, 'AI provider turn failed; checking fallback chain');
  }

  throw lastErr || new Error('All configured AI providers failed.');
};

export const checkAiProviderConnection = async ({ overrideConfig, provider = null, model = null } = {}) => {
  const checkedAt = new Date().toISOString();
  const baseAi = overrideConfig || config.aiProvider || {};

  if (provider && String(provider).toLowerCase() !== 'auto') {
    const cleanProv = resolveProviderKind({ provider });
    const creds = getProviderCredentials(cleanProv, baseAi);
    if (!creds?.configured) {
      return {
        ok: false,
        status: creds?.enabled === false ? 'disabled' : 'not_configured',
        provider: cleanProv,
        model: model || creds?.defaultModel || 'none',
        checkedAt,
      };
    }
    const targetModel = String(model || creds.defaultModel || '').trim();
    const selCheck = validateRequestedModelSelection({ provider: cleanProv, model: targetModel, aiConfig: baseAi });
    if (!selCheck.valid) {
      return {
        ok: false,
        status: selCheck.code === 'deprecated_model' ? 'deprecated_model' : 'disallowed_model',
        provider: cleanProv,
        model: targetModel,
        error: { code: selCheck.code, retryable: false, message: selCheck.error },
        checkedAt,
      };
    }
    const startedAt = Date.now();
    try {
      const turn = await runExternalLlmToolTurn({
        systemPrompt: 'Health check. Reply with OK.',
        messages: [{ role: 'user', content: 'OK?' }],
        toolDeclarations: [],
        maxTokens: 8,
        temperature: 0,
        overrideConfig: {
          ...baseAi,
          provider: cleanProv,
          model: targetModel,
          apiKey: creds.apiKey,
          baseUrl: creds.baseUrl,
          dailyNeuronLimit: creds.dailyNeuronLimit,
          monthlyRequestLimit: creds.monthlyRequestLimit,
          disableFallback: true,
          maxRetries: 0,
        },
      });
      return {
        ok: true,
        status: 'healthy',
        provider: cleanProv,
        model: turn.modelUsed || targetModel,
        latencyMs: Math.max(0, Date.now() - startedAt),
        checkedAt,
      };
    } catch (err) {
      return {
        ok: false,
        status: 'error',
        provider: cleanProv,
        model: targetModel,
        error: normalizeProviderError(err),
        checkedAt,
      };
    }
  }

  const ai = baseAi;
  const validation = validateAiProviderConfig(ai);
  const credsForKind = ['gemini', 'groq', 'cloudflare', 'cohere'].includes(validation.kind)
    ? getProviderCredentials(validation.kind, ai)
    : null;
  const hasMissingKey =
    validation.kind === 'none' ||
    (credsForKind ? !credsForKind.apiKey : (!ai.apiKey && !customAdapters.has(validation.kind)));
  if (validation.kind === 'none' || (!validation.configured)) {
    return {
      ok: false,
      status: hasMissingKey
        ? 'not_configured'
        : (validation.errors.length && validation.kind !== 'none' ? 'invalid_configuration' : 'not_configured'),
      provider: validation.kind === 'none' ? 'local_deterministic' : validation.provider,
      ...(validation.errors.length && !hasMissingKey ? { error: { code: 'invalid_configuration', retryable: false, message: validation.errors.join(' ') } } : {}),
      validation,
      checkedAt,
    };
  }

  const startedAt = Date.now();
  try {
    const turn = await runExternalLlmToolTurn({
      systemPrompt: 'Health check. Reply with OK.',
      messages: [{ role: 'user', content: 'OK?' }],
      toolDeclarations: [],
      maxTokens: 8,
      temperature: 0,
      overrideConfig: ai,
    });
    return {
      ok: true,
      status: 'healthy',
      provider: turn.providerMode || validation.provider,
      model: turn.modelUsed,
      latencyMs: Math.max(0, Date.now() - startedAt),
      warnings: validation.warnings,
      checkedAt,
    };
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      provider: validation.provider,
      error: normalizeProviderError(err),
      checkedAt,
    };
  }
};

/**
 * Streams a final synthesis response when an external provider emits text, or streams
 * clean word-boundary deltas after a tool turn completes. Never fabricates ungrounded text.
 */
export const streamTextDeltas = async (text, onDelta, abortSignal = null, chunkSize = 48) => {
  const full = String(text || '');
  if (!full || typeof onDelta !== 'function') return;
  for (let idx = 0; idx < full.length; idx += chunkSize) {
    if (abortSignal?.aborted) break;
    await onDelta(full.slice(idx, idx + chunkSize));
  }
};

/**
 * Requests a validated structured JSON object or array from the configured external LLM
 * without allowing free-form tool execution. Fails safely on provider or parse errors.
 */
export const runStructuredJsonTurn = async ({
  systemPrompt,
  messages = [],
  expect = 'object',
  responseSchema = null,
  maxTokens = 900,
  temperature = 0.1,
  abortSignal = null,
  taskType = 'structured_extraction',
  overrideConfig = null,
}) => {
  try {
    const turn = await runExternalLlmToolTurn({
      systemPrompt,
      messages,
      toolDeclarations: [],
      maxTokens,
      temperature,
      responseMimeType: 'application/json',
      responseSchema,
      abortSignal,
      taskType,
      overrideConfig,
    });
    const parsed = extractJsonPayload(turn.text, { expect });
    if (!parsed.ok) {
      return {
        ok: false,
        data: null,
        error: parsed.error || 'Structured JSON validation failed.',
        providerMode: turn.providerMode,
        modelUsed: turn.modelUsed,
        usage: turn.usage,
      };
    }
    return {
      ok: true,
      data: parsed.value,
      error: null,
      providerMode: turn.providerMode,
      modelUsed: turn.modelUsed,
      usage: turn.usage,
    };
  } catch (err) {
    const normalized = normalizeProviderError(err);
    return {
      ok: false,
      data: null,
      error: normalized.message || 'External AI structured call failed.',
      errorCode: normalized.code,
      providerMode: 'local_deterministic',
      modelUsed: 'netshare-local-evidence-v1',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
    };
  }
};

/**
 * Invokes configured external LLM with bounded retries, usage tracking, and explicit fallback disclosure.
 */
export const generateHybridCompletion = async ({
  systemPrompt,
  userPrompt,
  history = [],
  localFallbackFn,
  taskType = 'document_analysis',
  overrideConfig = null,
  abortSignal = null,
}) => {
  const ai = overrideConfig || config.aiProvider || {};
  const kind = resolveProviderKind(ai);
  const externalConfigured = Boolean(
    kind !== 'none' &&
    (kind === 'auto' ? validateAiProviderConfig(ai).configured : (ai.apiKey || customAdapters.has(kind) || ['gemini', 'groq', 'cloudflare', 'cohere'].includes(kind) && validateAiProviderConfig(ai).configured))
  );

  if (externalConfigured) {
    try {
      const priorTurns = (Array.isArray(history) ? history : [])
        .slice(-4)
        .filter(m => ['user', 'assistant'].includes(m?.role) && m?.content)
        .map(m => ({ role: m.role, content: String(m.content).slice(0, 1500) }));

      const turn = await runExternalLlmToolTurn({
        systemPrompt,
        messages: [...priorTurns, { role: 'user', content: userPrompt }],
        toolDeclarations: [],
        maxTokens: 1100,
        temperature: 0.2,
        abortSignal,
        taskType,
        overrideConfig: ai,
      });

      return {
        providerMode: turn.providerMode,
        modelUsed: turn.modelUsed,
        text: turn.text,
        usage: turn.usage,
        fallbackReason: null,
      };
    } catch (err) {
      const normalized = normalizeProviderError(err);
      providerStats.lastError = redactSecrets(normalized.message);
      providerStats.lastErrorAt = new Date().toISOString();
      providerStats.lastErrorCode = normalized.code;
    }
  } else {
    providerStats.totalCalls += 1;
    providerStats.lastUsedAt = new Date().toISOString();
  }

  providerStats.fallbackCalls += 1;
  const fallback = typeof localFallbackFn === 'function' ? localFallbackFn() : { text: '' };
  return {
    providerMode: 'local_deterministic',
    modelUsed: 'netshare-local-evidence-v1',
    text: fallback.text || '',
    usage: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 },
    fallbackReason: externalConfigured
      ? `External AI provider failed (${providerStats.lastError}); answered using local deterministic evidence engine.`
      : 'No external AI provider configured; answered using local deterministic evidence engine.',
  };
};
