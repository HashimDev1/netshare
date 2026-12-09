import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkAiProviderConnection,
  getAiProviderHealth,
  invokeCohereV2DocumentTurn,
  resetAiProviderTelemetry,
  runExternalLlmToolTurn,
  runStructuredJsonTurn,
  setProviderUsageForTests,
  validateRequestedModelSelection,
} from '../services/aiProviderService.js';
import { buildRoutingCandidates } from '../services/aiProviderCatalog.js';

const MULTI_TEST_CONFIG = {
  provider: 'auto',
  model: 'auto',
  freeOnly: true,
  quotaCooldownMs: 60000,
  timeoutMs: 3000,
  maxRetries: 0,
  gemini: {
    enabled: true,
    apiKey: 'test-gemini-placeholder-123456',
    primaryModel: 'gemini-3.5-flash-lite',
    fastModel: 'gemini-3.1-flash-lite',
  },
  groq: {
    enabled: true,
    apiKey: 'test-groq-placeholder-1234567890',
    baseUrl: 'https://api.groq.com/openai/v1',
    primaryModel: 'openai/gpt-oss-120b',
    fastModel: 'openai/gpt-oss-20b',
    extractionModel: 'qwen/qwen3.8-27b',
  },
  cloudflare: {
    enabled: true,
    accountId: 'cf-acc-123456',
    apiToken: 'cf-tok-secret-9999',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/cf-acc-123456/ai/v1',
    model: '@cf/google/gemma-4-26b-a4b-it',
    fastModel: '@cf/meta/llama-3.1-8b-instruct-fp8-fast',
    dailyNeuronLimit: 10000,
  },
  cohere: {
    enabled: true,
    apiKey: 'cohere-secret-key-8888',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    v2BaseUrl: 'https://api.cohere.com/v2',
    primaryModel: 'command-a-plus-05-2026',
    reasoningModel: 'command-a-reasoning-08-2025',
    fastModel: 'command-r-08-2024',
    monthlyRequestLimit: 1000,
  },
};

beforeEach(() => {
  resetAiProviderTelemetry();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Multi-Provider AI Architecture (Gemini, Groq, Cloudflare, Cohere)', () => {
  it('routes task types across the 4 free-tier providers cleanly and rejects paid/deprecated models', () => {
    const generalChain = buildRoutingCandidates({
      taskType: 'general_conversation',
      aiConfig: MULTI_TEST_CONFIG,
    });
    expect(generalChain[0].provider).toBe('groq');
    expect(generalChain[0].model).toBe('openai/gpt-oss-20b');

    const comparisonChain = buildRoutingCandidates({
      taskType: 'project_comparison',
      aiConfig: MULTI_TEST_CONFIG,
    });
    expect(comparisonChain[0].provider).toBe('cohere');
    expect(comparisonChain[0].model).toBe('command-a-plus-05-2026');

    const extractionChain = buildRoutingCandidates({
      taskType: 'structured_extraction',
      aiConfig: MULTI_TEST_CONFIG,
    });
    expect(extractionChain[0].provider).toBe('groq');
    expect(extractionChain[0].model).toBe('qwen/qwen3.8-27b');

    expect(validateRequestedModelSelection({ provider: 'openrouter', model: 'any' }).valid).toBe(false);
    expect(validateRequestedModelSelection({ provider: 'nvidia', model: 'any' }).valid).toBe(false);
    expect(validateRequestedModelSelection({ provider: 'openai', model: 'gpt-4o', aiConfig: MULTI_TEST_CONFIG }).valid).toBe(false);
    expect(validateRequestedModelSelection({ provider: 'cloudflare', model: '@cf/deepseek-ai/deepseek-r1', aiConfig: MULTI_TEST_CONFIG }).valid).toBe(false);
  });

  it('tracks Cloudflare daily neuron allocation, reconciles headers, and blocks before exceeding 10k limit', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      model: '@cf/meta/llama-3.1-8b-instruct-fp8-fast',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Cloudflare OK' } }],
      usage: { prompt_tokens: 20, completion_tokens: 10 },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'cf-ai-neurons': '180' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await runExternalLlmToolTurn({
      systemPrompt: 'Respond cleanly',
      messages: [{ role: 'user', content: 'Hi Cloudflare' }],
      overrideConfig: { ...MULTI_TEST_CONFIG, provider: 'cloudflare', model: '@cf/meta/llama-3.1-8b-instruct-fp8-fast' },
    });

    expect(res.providerMode).toBe('cloudflare');
    expect(res.text).toBe('Cloudflare OK');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe('https://api.cloudflare.com/client/v4/accounts/cf-acc-123456/ai/v1/chat/completions');

    // Simulate remaining neuron budget near limit -> should fail-closed on Cloudflare and fall back cleanly!
    setProviderUsageForTests({ cloudflareNeuronsUsed: 9995 });
    const fallbackFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      model: 'command-r-08-2024',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Fallback response' } }],
      usage: { prompt_tokens: 12, completion_tokens: 8 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fallbackFetch);

    const fallbackTurn = await runExternalLlmToolTurn({
      systemPrompt: 'Test',
      messages: [{ role: 'user', content: 'Next turn' }],
      overrideConfig: {
        ...MULTI_TEST_CONFIG,
        provider: 'cloudflare',
        model: '@cf/google/gemma-4-26b-a4b-it',
        gemini: { enabled: false, apiKey: '' },
        groq: { enabled: false, apiKey: '' },
      },
    });
    expect(fallbackTurn.providerMode).toBe('cohere');
    expect(fallbackTurn.fallbackUsed).toBe(true);
    // Ensure Cloudflare URL was NOT called once neuron budget was exhausted
    expect(fallbackFetch.mock.calls[0][0]).toContain('cohere');
  });

  it('sends Cohere-safe OpenAI compat payloads (no unsupported params), enforces 1000/mo budget, and supports native V2 docs citations', async () => {
    const calls = [];
    const fetchMock = vi.fn().mockImplementation(async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.includes('/compatibility/v1/chat/completions')) {
        return new Response(JSON.stringify({
          model: 'command-a-plus-05-2026',
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'SearchCollection', arguments: '{"query":"price"}' } }],
            },
          }],
          usage: { prompt_tokens: 25, completion_tokens: 15 },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Latency was 42 ms.' }],
          citations: [{ start: 12, end: 17, text: '42 ms', sources: [{ type: 'document', id: 'doc1' }] }],
        },
        usage: { billed_units: { input_tokens: 30, output_tokens: 10 } },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const compatTurn = await runExternalLlmToolTurn({
      systemPrompt: 'Analyze docs',
      messages: [{ role: 'user', content: 'Find pricing' }],
      toolDeclarations: [{ name: 'SearchCollection', description: 'Search docs', parameters: { type: 'object', properties: {} } }],
      overrideConfig: { ...MULTI_TEST_CONFIG, provider: 'cohere', model: 'command-a-plus-05-2026' },
    });

    expect(compatTurn.providerMode).toBe('cohere');
    expect(compatTurn.toolCalls[0].name).toBe('SearchCollection');
    expect(calls[0].body.tool_choice).toBeUndefined();
    expect(calls[0].body.response_format).toBeUndefined();

    const v2Turn = await invokeCohereV2DocumentTurn({
      messages: [{ role: 'user', content: 'What was the latency?' }],
      documents: [{ id: 'doc1', title: 'Report', url: 'https://example.com', text: 'Latency is 42 ms.' }],
      overrideConfig: { apiKey: 'cohere-secret-key-8888', model: 'command-a-03-2025' },
    });
    expect(v2Turn.citations.length).toBe(1);
    expect(v2Turn.text).toContain('42 ms');

    // Enforce monthly limit (1000) before calling Cohere
    setProviderUsageForTests({ cohereRequestsUsed: 1000 });
    await expect(
      runExternalLlmToolTurn({
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Hi' }],
        overrideConfig: {
          ...MULTI_TEST_CONFIG,
          provider: 'cohere',
          model: 'command-a-plus-05-2026',
          gemini: { enabled: false, apiKey: '' },
          groq: { enabled: false, apiKey: '' },
          cloudflare: { enabled: false, accountId: '', apiToken: '' },
        },
      })
    ).rejects.toMatchObject({ code: 'quota_exceeded' });
  });

  it('automatically falls back across HTTP 429, deprecated model 404, and streams SSE deltas cleanly', async () => {
    const streamedDeltas = [];
    const ssePayload = [
      'data: {"model":"command-r-08-2024","choices":[{"delta":{"content":"Hello "}}]}\n\n',
      'data: {"model":"command-r-08-2024","choices":[{"delta":{"content":"world"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
      'data: [DONE]\n\n',
    ].join('');

    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes('api.groq.com')) {
        return new Response('Rate limited', { status: 429, headers: { 'Retry-After': '10' } });
      }
      if (url.includes('api.cloudflare.com')) {
        return new Response(JSON.stringify({ errors: [{ message: 'model decommissioned' }] }), { status: 404 });
      }
      if (url.includes('cohere')) {
        return new Response(ssePayload, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      return new Response('Timeout', { status: 503 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const turn = await runExternalLlmToolTurn({
      systemPrompt: 'Chat',
      messages: [{ role: 'user', content: 'Say hello' }],
      taskType: 'general_conversation',
      onTokenDelta: (delta) => streamedDeltas.push(delta),
      overrideConfig: MULTI_TEST_CONFIG,
    });

    expect(turn.providerMode).toBe('cohere');
    expect(turn.fallbackUsed).toBe(true);
    expect(turn.text).toBe('Hello world');

    // Also verify SSE parsing directly when primary supports streaming
    streamedDeltas.length = 0;
    const directTurn = await runExternalLlmToolTurn({
      systemPrompt: 'Chat',
      messages: [{ role: 'user', content: 'Say hello again' }],
      onTokenDelta: (delta) => streamedDeltas.push(delta),
      overrideConfig: { ...MULTI_TEST_CONFIG, provider: 'cohere', model: 'command-r-08-2024' },
    });
    expect(directTurn.text).toBe('Hello world');
    expect(streamedDeltas).toEqual(['Hello ', 'world']);
  });

  it('never leaks API keys in health payloads and parses structured JSON extraction across multi-provider', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      model: 'qwen/qwen3.8-27b',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"items":[{"name":"Plan A","price":49}]}' } }],
      usage: { prompt_tokens: 18, completion_tokens: 12 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const jsonRes = await runStructuredJsonTurn({
      systemPrompt: 'Extract pricing JSON',
      messages: [{ role: 'user', content: 'Extract' }],
      expect: 'object',
      taskType: 'structured_extraction',
      overrideConfig: MULTI_TEST_CONFIG,
    });
    expect(jsonRes.ok).toBe(true);
    expect(jsonRes.data.items[0].price).toBe(49);

    const health = getAiProviderHealth();
    const raw = JSON.stringify(health);
    expect(raw).not.toContain('AIza');
    expect(raw).not.toContain('gsk_');
    expect(raw).not.toContain('cf-tok-secret');
    expect(raw).not.toContain('cohere-secret');
    expect(health.providers.cloudflare.models.length).toBeGreaterThanOrEqual(7);
    expect(health.providers.cohere.models.length).toBeGreaterThanOrEqual(5);

    const checkRes = await checkAiProviderConnection({
      provider: 'groq',
      model: 'qwen/qwen3.8-27b',
      overrideConfig: MULTI_TEST_CONFIG,
    });
    expect(checkRes.ok).toBe(true);
    expect(checkRes.provider).toBe('groq');
  });
});
