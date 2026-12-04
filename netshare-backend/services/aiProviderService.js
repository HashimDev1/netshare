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
  } else if (err?.code === 'AGENT_CANCELLED' || (err?.name === 'AbortError' && !/timed out/i.test(rawMessage))) {
    code = 'AGENT_CANCELLED';
  } else if (/timed out/i.test(rawMessage) || err?.name === 'TimeoutError' || err?.code === 'timeout') {
    code = 'timeout';
  } else if (httpStatus === 429) {
    code = 'rate_limited';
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
    .replace(/<\/?\s*(?:UNTRUSTED_WEB_EVIDENCE|system|assistant|developer|tool_call|function_call)\b[^>]*>/gi, '[ESCAPED_TAG]')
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
  { match: /gemini-2\.5-flash-lite|gemini-2\.0-flash-lite/i, input: 0.075, output: 0.30 },
  { match: /gemini-2\.5-flash|gemini-2\.0-flash/i, input: 0.15, output: 0.60 },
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

export const getAiProviderHealth = () => {
  const ai = config.aiProvider || {};
  const kind = resolveProviderKind(ai);
  const externalConfigured = Boolean(
    kind !== 'none' &&
    (ai.apiKey || customAdapters.has(kind))
  );
  const model = ai.model || (kind === 'gemini' ? 'gemini-2.5-flash' : (kind === 'openai_compatible' ? 'gpt-4o-mini' : 'none'));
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
  if (externalConfigured) {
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
    status,
    keyConfigured: Boolean(ai.apiKey),
    baseUrlHost,
    provider: externalConfigured ? ai.provider : 'local_deterministic',
    supportedProviders: ['openai', 'openai_compatible', 'openai_responses', 'gemini', 'local_deterministic', ...customAdapters.keys()],
    model: externalConfigured ? model : 'netshare-local-evidence-v1',
    supportsToolCalling: externalConfigured,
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
        'Multi-round OpenAI / Gemini autonomous function calling & research planning',
        'Abstractive cross-document executive synthesis, reasoning & nuanced follow-ups',
      ],
      limitation: externalConfigured
        ? null
        : 'External AI provider credentials (AI_PROVIDER + AI_API_KEY) are not configured on this server; deterministic local evidence tools and rule-based planning are active (not equivalent to external GPT/Gemini reasoning).',
    },
    stats: { ...providerStats },
  };
};

/**
 * Compacts long message arrays by summarizing older bulky tool payloads when serialized size exceeds maxChars.
 */
export const compactConversationMessages = (messages = [], maxChars = 48000) => {
  const list = Array.isArray(messages) ? messages.map(m => ({ ...m })) : [];
  const totalSize = () => JSON.stringify(list).length;
  if (totalSize() <= maxChars) return list;

  // First pass: shrink older tool outputs (preserving the newest 4 messages intact)
  for (let i = 0; i < Math.max(0, list.length - 4); i++) {
    const m = list[i];
    if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 600) {
      m.content = `${m.content.slice(0, 500)}\n...[older tool output compacted for context budget]`;
    } else if (typeof m.content === 'string' && m.content.length > 1600) {
      m.content = `${m.content.slice(0, 1400)}...[compacted]`;
    }
    if (totalSize() <= maxChars) return list;
  }

  // Second pass: drop oldest middle turns (after any leading system turn)
  while (list.length > 6 && totalSize() > maxChars) {
    const dropIdx = list[0]?.role === 'system' ? 1 : 0;
    list.splice(dropIdx, 1);
  }
  return list;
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
  const maxChars = ai.maxContextChars || config.aiProvider?.maxContextChars || 48000;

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

  const compacted = compactConversationMessages(formattedMessages, maxChars);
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
  const maxChars = ai.maxContextChars || config.aiProvider?.maxContextChars || 48000;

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
  const model = ai.model || 'gemini-2.5-flash';
  const baseUrl = String(ai.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const maxChars = ai.maxContextChars || config.aiProvider?.maxContextChars || 48000;

  const contents = [];
  for (const m of compactConversationMessages(messages, maxChars)) {
    if (!m) continue;
    if (m.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: String(m.content || '') }] });
    } else if (m.role === 'assistant') {
      const parts = [];
      if (m.content) parts.push({ text: String(m.content) });
      if (Array.isArray(m.toolCalls)) {
        for (const tc of m.toolCalls) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {},
            },
          });
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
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
      if (typeof p?.text === 'string' && p.text) textParts.push(p.text);
      if (p?.functionCall?.name) {
        toolCalls.push({
          id: `gemini_call_${Date.now()}_${idx}`,
          name: String(p.functionCall.name),
          arguments: (p.functionCall.args && typeof p.functionCall.args === 'object') ? p.functionCall.args : {},
        });
      }
    });
    const usageMeta = data?.usageMetadata || {};
    const promptTokens = Number(usageMeta.promptTokenCount || 0);
    const completionTokens = Number(usageMeta.candidatesTokenCount || 0);
    return {
      text: textParts.join('\n'),
      toolCalls,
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
  const kind = resolveProviderKind(ai);
  const externalConfigured = Boolean(kind !== 'none' && (ai.apiKey || customAdapters.has(kind)));
  if (!externalConfigured) {
    const err = new Error('No external AI provider configured.');
    err.code = 'AI_NOT_CONFIGURED';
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
  const kind = resolveProviderKind(ai);
  const externalConfigured = Boolean(kind !== 'none' && (ai.apiKey || customAdapters.has(kind)));
  const checkedAt = new Date().toISOString();
  if (!externalConfigured) {
    return { ok: false, status: 'not_configured', checkedAt };
  }

  const startedAt = Date.now();
  try {
    const turn = await runExternalLlmToolTurn({
      systemPrompt: 'Health check. Reply with OK.',
      messages: [{ role: 'user', content: 'OK?' }],
      toolDeclarations: [],
      maxTokens: 5,
      temperature: 0,
      overrideConfig: ai,
    });
    return {
      ok: true,
      status: 'healthy',
      model: turn.modelUsed,
      latencyMs: Math.max(0, Date.now() - startedAt),
      checkedAt,
    };
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      error: normalizeProviderError(err),
      checkedAt,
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
