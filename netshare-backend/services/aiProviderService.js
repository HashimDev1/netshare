import config from '../config/env.js';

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
  rateLimitedCount: 0,
  timeoutCount: 0,
  totalTokens: 0,
  estimatedCostUsd: 0,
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
    .replace(/\b(?:sk-|AIza)[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]');

const RETRYABLE_ERROR_CODES = new Set(['rate_limited', 'provider_unavailable', 'network', 'timeout']);

export const normalizeProviderError = (err) => {
  const rawMessage = err?.message || (typeof err === 'string' ? err : 'External AI request failed');
  const message = redactSecrets(rawMessage).slice(0, 240);
  const httpStatus = Number.isFinite(Number(err?.httpStatus)) ? Number(err.httpStatus) : null;

  let code = 'unknown';
  if (err?.code === 'AI_NOT_CONFIGURED') {
    code = 'AI_NOT_CONFIGURED';
  } else if (err?.code === 'AI_INVALID_CONFIG') {
    code = 'invalid_configuration';
  } else if (err?.code === 'AGENT_CANCELLED' || (err?.name === 'AbortError' && !/timed out/i.test(rawMessage))) {
    code = 'AGENT_CANCELLED';
  } else if (/timed out/i.test(rawMessage) || err?.name === 'TimeoutError' || err?.code === 'timeout') {
    code = 'timeout';
  } else if (httpStatus === 429 || /RESOURCE_EXHAUSTED|insufficient_quota|quota/i.test(rawMessage)) {
    code = /insufficient_quota|quota\s*exceeded/i.test(rawMessage) ? 'quota_exceeded' : 'rate_limited';
  } else if (httpStatus === 401 || httpStatus === 403) {
    code = 'auth_failed';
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
  { match: /gemini-3\.5-flash-lite|gemini-2\.5-flash-lite|gemini-2\.0-flash-lite/i, input: 0.075, output: 0.30 },
  { match: /gemini-3\.[56]-flash|gemini-2\.5-flash|gemini-2\.0-flash/i, input: 0.15, output: 0.60 },
  { match: /gemini-2\.5-pro|gemini-1\.5-pro/i, input: 1.25, output: 5.00 },
];

export const estimateLlmCostUsd = (model, promptTokens = 0, completionTokens = 0, provider = '') => {
  const p = Number(promptTokens || 0);
  const c = Number(completionTokens || 0);
  const entry = MODEL_PRICING_PER_1M.find(e => e.match.test(String(model || '')));
  const rate = entry || (provider === 'gemini' ? { input: 0.15, output: 0.60 } : { input: 0.25, output: 1.00 });
  return Number((((p * rate.input) + (c * rate.output)) / 1_000_000).toFixed(6));
};

const resolveProviderKind = (ai) => {
  const raw = String(ai?.provider || 'none').trim().toLowerCase();
  if (!raw || raw === 'none') return 'none';
  if (customAdapters.has(raw)) return raw;
  if (raw === 'gemini' || raw === 'google_gemini') return 'gemini';
  if (raw === 'openai_responses' || raw === 'openai-responses' || raw === 'responses') return 'openai_responses';
  if (raw === 'openai' || raw === 'openai_compatible') return 'openai_compatible';
  return raw;
};

const BUILTIN_PROVIDER_KINDS = new Set(['none', 'gemini', 'openai_compatible', 'openai_responses']);

export const validateAiProviderConfig = (aiConfig = config.aiProvider) => {
  const ai = aiConfig || {};
  const kind = resolveProviderKind(ai);
  const errors = [];
  const warnings = [];
  const hasCustom = customAdapters.has(kind);
  const isBuiltin = BUILTIN_PROVIDER_KINDS.has(kind);

  if (!isBuiltin && !hasCustom) {
    errors.push(`Unsupported AI provider '${ai.provider}'. Use gemini, openai, openai_responses, or none.`);
  }

  if (kind !== 'none' && !hasCustom && !String(ai.apiKey || '').trim()) {
    errors.push(`AI provider '${ai.provider || kind}' is selected, but AI_API_KEY / ${kind === 'gemini' ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY'} is missing.`);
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
  if (kind === 'gemini' && keyStr && /^sk-/i.test(keyStr) && !ai.baseUrl) {
    warnings.push('AI_PROVIDER=gemini is configured with an sk-prefixed key; verify a Gemini API key or custom AI_BASE_URL is intended.');
  }
  if ((kind === 'openai_compatible' || kind === 'openai_responses') && /^AIza/i.test(keyStr) && !ai.baseUrl) {
    warnings.push('OpenAI provider is configured with an AIza-prefixed key without a custom AI_BASE_URL.');
  }

  const model = ai.model || (kind === 'gemini' ? 'gemini-3.5-flash-lite' : ((kind === 'openai_compatible' || kind === 'openai_responses') ? 'gpt-4o-mini' : 'none'));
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

export const getAiProviderHealth = () => {
  const ai = config.aiProvider || {};
  const validation = validateAiProviderConfig(ai);
  const kind = validation.kind;
  const externalConfigured = validation.configured;
  const model = validation.model;
  let baseUrlHost = null;
  if (ai.baseUrl) {
    try {
      baseUrlHost = new URL(ai.baseUrl).hostname || null;
    } catch {
      baseUrlHost = null;
    }
  }
  const hasSuccess = Boolean(providerStats.lastSuccessAt);
  const hasError = Boolean(providerStats.lastErrorAt);
  let status = 'not_configured';
  if (!validation.valid && kind !== 'none') {
    status = 'invalid_configuration';
  } else if (externalConfigured) {
    if (!hasSuccess && !hasError) {
      status = 'configured_untested';
    } else if (hasError && (!hasSuccess || new Date(providerStats.lastErrorAt).getTime() > new Date(providerStats.lastSuccessAt).getTime())) {
      status = 'degraded';
    } else {
      status = 'healthy';
    }
  }

  return {
    externalConfigured,
    primaryIntendedProvider: 'gemini',
    status,
    keyConfigured: Boolean(ai.apiKey),
    baseUrlHost,
    provider: externalConfigured ? ai.provider : 'local_deterministic',
    configuredProvider: ai.provider || 'none',
    supportedProviders: ['gemini', 'openai', 'openai_compatible', 'openai_responses', 'local_deterministic', ...customAdapters.keys()],
    model: externalConfigured ? model : 'netshare-local-evidence-v1',
    supportsToolCalling: externalConfigured,
    supportsStreaming: true,
    configurationValidation: validation,
    timeoutMs: ai.timeoutMs || 25000,
    maxRetries: ai.maxRetries ?? 1,
    limits: {
      maxToolRounds: ai.maxToolRounds || 8,
      maxRunDurationMs: ai.maxRunDurationMs || 90000,
      maxLlmRequestsPerRun: ai.maxLlmRequestsPerRun || 10,
      maxContextChars: ai.maxContextChars || 48000,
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
        'Multi-round Gemini / OpenAI autonomous function calling & research planning',
        'Abstractive cross-document executive synthesis, reasoning & nuanced follow-ups',
      ],
      limitation: externalConfigured
        ? null
        : (validation.errors[0] ||
          'External AI provider credentials (AI_PROVIDER=gemini + GEMINI_API_KEY or AI_API_KEY) are not configured on this server; deterministic local evidence tools and rule-based planning are active (not equivalent to external Gemini/GPT reasoning).'),
    },
    stats: { ...providerStats },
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
      // Orphaned leading tool response without a preceding assistant turn: drop cleanly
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

  // First pass: shrink older bulky tool outputs and older prose (preserving newest 4 messages intact)
  for (let i = 0; i < Math.max(0, list.length - 4); i++) {
    const m = list[i];
    if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 600) {
      m.content = `${m.content.slice(0, 500)}\n...[older tool output compacted for context budget]`;
    } else if (typeof m.content === 'string' && m.content.length > 1600) {
      m.content = `${m.content.slice(0, 1400)}...[compacted]`;
    }
    if (totalSize() <= maxChars) return list;
  }

  // Second pass: drop oldest complete non-system turn groups while preserving tool-call / tool-result pairing
  const groups = groupConversationTurns(list);
  const pinnedCount = groups.filter(g => g.pinned).length;
  while (groups.length - pinnedCount > 2) {
    const flatNow = groups.flatMap(g => g.messages);
    if (flatNow.length <= 6 || totalSize(flatNow) <= maxChars) break;
    const dropGroupIdx = groups.findIndex(g => !g.pinned);
    if (dropGroupIdx === -1) break;
    // Keep at least the latest turn group intact plus at least 1 recent group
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

const parseRetryAfterMs = (res) => {
  const raw = res?.headers?.get?.('retry-after');
  if (raw == null || raw === '') return undefined;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(4000, Math.round(secs * 1000));
  }
  return undefined;
};

const makeInvalidResponseError = (message) =>
  Object.assign(new Error(message), { code: 'invalid_response', retryable: false });

const parseJsonResponseOrThrow = async (res, providerLabel) => {
  try {
    return await res.json();
  } catch (err) {
    throw makeInvalidResponseError(`${providerLabel} returned invalid JSON response: ${err?.message || 'parse failed'}`);
  }
};

const sleepWithMs = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const invokeOpenAiCompatibleTurn = async ({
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

  const formattedMessages = [];
  if (systemPrompt) formattedMessages.push({ role: 'system', content: systemPrompt });

  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'user') {
      formattedMessages.push({ role: 'user', content: String(m.content || '') });
    } else if (m.role === 'assistant') {
      const msgObj = { role: 'assistant', content: m.content != null ? String(m.content) : null };
      if (Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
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
  const payload = {
    model,
    temperature,
    max_tokens: maxTokens,
    messages: compacted,
  };
  if (Array.isArray(toolDeclarations) && toolDeclarations.length > 0) {
    payload.tools = toolDeclarations.map(t => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters || { type: 'object', properties: {} },
      },
    }));
    payload.tool_choice = 'auto';
  }

  const merged = createMergedSignal(ai.timeoutMs || 25000, abortSignal);
  try {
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
      const err = new Error(`OpenAI HTTP ${res.status}: ${redactSecrets(errText).slice(0, 240)}`);
      err.httpStatus = res.status;
      err.retryable = isRetryableHttpStatus(res.status);
      const retryAfterMs = parseRetryAfterMs(res);
      if (retryAfterMs !== undefined) err.retryAfterMs = retryAfterMs;
      throw err;
    }
    const data = await parseJsonResponseOrThrow(res, 'OpenAI');
    const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
    if (!choice) {
      throw makeInvalidResponseError('OpenAI response missing choices[0].');
    }
    const msg = choice.message || {};
    const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const toolCalls = rawCalls.map((tc, idx) => {
      const fn = tc?.function || {};
      const parsed = safeJsonParseArgs(fn.arguments);
      return {
        id: tc.id || `openai_call_${Date.now()}_${idx}`,
        name: String(fn.name || ''),
        arguments: parsed.ok ? parsed.value : { __parseError: parsed.error, __raw: parsed.raw },
      };
    });
    const usage = data?.usage || {};
    const promptTokens = Number(usage.prompt_tokens || 0);
    const completionTokens = Number(usage.completion_tokens || 0);
    const usedModel = data?.model || model;
    return {
      text: typeof msg.content === 'string' ? msg.content : '',
      toolCalls,
      model: usedModel,
      finishReason: choice.finish_reason || (toolCalls.length ? 'tool_calls' : 'stop'),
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
      const retryAfterMs = parseRetryAfterMs(res);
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
  abortSignal = null,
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
      contents.push({ role: 'user', parts: [{ text: String(m.content || '') }] });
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

  const body = {
    contents,
    generationConfig: { temperature, maxOutputTokens: maxTokens },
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
      err.retryable = isRetryableHttpStatus(res.status);
      const retryAfterMs = parseRetryAfterMs(res);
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
    const usageMeta = data?.usageMetadata || {};
    const promptTokens = Number(usageMeta.promptTokenCount || 0);
    const completionTokens = Number(usageMeta.candidatesTokenCount || 0);
    return {
      text: textParts.join('\n'),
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

/**
 * Executes one LLM reasoning/tool-calling turn with bounded retries, cancellation, and token tracking.
 */
export const runExternalLlmToolTurn = async ({
  systemPrompt,
  messages = [],
  toolDeclarations = [],
  maxTokens = 1600,
  temperature = 0.2,
  abortSignal = null,
  overrideConfig = null,
}) => {
  const ai = overrideConfig || config.aiProvider || {};
  const validation = validateAiProviderConfig(ai);
  const kind = validation.kind;
  const externalConfigured = Boolean(kind !== 'none' && (ai.apiKey || customAdapters.has(kind)));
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
  const maxRetries = Math.max(0, Math.min(3, ai.maxRetries ?? 1));
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (abortSignal?.aborted) {
      const cancelErr = new Error('Agent generation cancelled by client.');
      cancelErr.name = 'AbortError';
      cancelErr.code = 'AGENT_CANCELLED';
      throw cancelErr;
    }
    try {
      let result;
      if (customAdapters.has(kind)) {
        result = await customAdapters.get(kind).invokeTurn({
          systemPrompt,
          messages,
          toolDeclarations,
          maxTokens,
          temperature,
          abortSignal,
          ai,
        });
      } else if (kind === 'gemini') {
        result = await invokeGeminiTurn({
          systemPrompt,
          messages,
          toolDeclarations,
          maxTokens,
          temperature,
          abortSignal,
          ai,
        });
      } else if (kind === 'openai_responses') {
        result = await invokeOpenAiResponsesTurn({
          systemPrompt,
          messages,
          toolDeclarations,
          maxTokens,
          temperature,
          abortSignal,
          ai,
        });
      } else {
        result = await invokeOpenAiCompatibleTurn({
          systemPrompt,
          messages,
          toolDeclarations,
          maxTokens,
          temperature,
          abortSignal,
          ai,
        });
      }

      providerStats.externalSuccess += 1;
      providerStats.lastSuccessAt = new Date().toISOString();
      providerStats.lastLatencyMs = Math.max(0, Date.now() - startedAt);
      if (Array.isArray(result.toolCalls) && result.toolCalls.length > 0) {
        providerStats.toolCallRounds += 1;
      }
      const pTok = Number(result.usage?.promptTokens || 0);
      const cTok = Number(result.usage?.completionTokens || 0);
      const cost = Number(result.usage?.estimatedCostUsd || 0);
      providerStats.totalTokens += (pTok + cTok);
      providerStats.estimatedCostUsd = Number((providerStats.estimatedCostUsd + cost).toFixed(6));

      return {
        providerMode: ai.provider || kind,
        modelUsed: result.model,
        text: result.text || '',
        toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [],
        ...(Array.isArray(result.rawModelParts) ? { rawModelParts: result.rawModelParts } : {}),
        finishReason: result.finishReason || 'stop',
        usage: {
          promptTokens: pTok,
          completionTokens: cTok,
          totalTokens: pTok + cTok,
          estimatedCostUsd: cost,
        },
      };
    } catch (err) {
      lastErr = err;
      const normalized = normalizeProviderError(err);
      if (normalized.code === 'rate_limited') providerStats.rateLimitedCount += 1;
      if (normalized.code === 'timeout') providerStats.timeoutCount += 1;
      if (
        normalized.code === 'AGENT_CANCELLED' ||
        abortSignal?.aborted ||
        err?.retryable === false ||
        !normalized.retryable
      ) {
        break;
      }
      if (attempt < maxRetries) {
        const delayMs = Math.min(4000, err?.retryAfterMs ?? ((ai.retryBaseDelayMs ?? 500) * (2 ** attempt)));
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

  const normalized = normalizeProviderError(lastErr);
  providerStats.externalFailures += 1;
  providerStats.lastError = redactSecrets(normalized.message);
  providerStats.lastErrorAt = new Date().toISOString();
  providerStats.lastErrorCode = normalized.code;
  if (lastErr && typeof lastErr === 'object') {
    lastErr.normalized = normalized;
  }
  throw lastErr;
};

export const checkAiProviderConnection = async ({ overrideConfig } = {}) => {
  const ai = overrideConfig || config.aiProvider || {};
  const validation = validateAiProviderConfig(ai);
  const checkedAt = new Date().toISOString();
  if (validation.kind === 'none' || (!ai.apiKey && !customAdapters.has(validation.kind))) {
    return {
      ok: false,
      status: 'not_configured',
      provider: 'local_deterministic',
      validation,
      checkedAt,
    };
  }
  if (!validation.valid) {
    return {
      ok: false,
      status: 'invalid_configuration',
      provider: validation.provider,
      error: { code: 'invalid_configuration', retryable: false, message: validation.errors.join(' ') },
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
      provider: validation.provider,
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
 * Invokes configured external LLM with bounded retries, usage tracking, and explicit fallback disclosure.
 */
export const generateHybridCompletion = async ({
  systemPrompt,
  userPrompt,
  history = [],
  localFallbackFn,
  overrideConfig = null,
  abortSignal = null,
}) => {
  const ai = overrideConfig || config.aiProvider || {};
  const kind = resolveProviderKind(ai);
  const externalConfigured = Boolean(kind !== 'none' && (ai.apiKey || customAdapters.has(kind)));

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
