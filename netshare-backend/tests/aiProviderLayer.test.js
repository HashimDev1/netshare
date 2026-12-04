import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkAiProviderConnection,
  extractJsonPayload,
  getAiProviderHealth,
  normalizeProviderError,
  runExternalLlmToolTurn,
} from '../services/aiProviderService.js';

const BASE_OPENAI_CFG = {
  provider: 'openai',
  apiKey: 'sk-testSECRET1234567890',
  model: 'gpt-4o-mini',
  timeoutMs: 2000,
  maxRetries: 1,
  retryBaseDelayMs: 1,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('aiProviderService hardening', () => {
  it('fails closed when unconfigured and never calls fetch on health check', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    await expect(
      runExternalLlmToolTurn({
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Hello' }],
        overrideConfig: { provider: 'none', apiKey: '' },
      })
    ).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' });

    const checkRes = await checkAiProviderConnection({
      overrideConfig: { provider: 'none', apiKey: '' },
    });
    expect(checkRes.ok).toBe(false);
    expect(checkRes.status).toBe('not_configured');
    expect(fetchSpy).not.toHaveBeenCalled();

    const health = getAiProviderHealth();
    const serialized = JSON.stringify(health);
    expect(Object.prototype.hasOwnProperty.call(health, 'apiKey')).toBe(false);
    expect(serialized).not.toContain('sk-');
  });

  it('retries 429 rate_limited using Retry-After and updates rateLimitedCount', async () => {
    const beforeCount = getAiProviderHealth().stats.rateLimitedCount;
    const fetchMock = vi.fn().mockImplementation(async () => new Response('Rate limited sk-shouldredact1234', {
      status: 429,
      headers: { 'Retry-After': '0' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    let caught = null;
    try {
      await runExternalLlmToolTurn({
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Hi' }],
        overrideConfig: BASE_OPENAI_CFG,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeTruthy();
    expect(caught.normalized.code).toBe('rate_limited');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getAiProviderHealth().stats.rateLimitedCount - beforeCount).toBeGreaterThanOrEqual(1);
  });

  it('does not retry 401 auth_failed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    let caught = null;
    try {
      await runExternalLlmToolTurn({
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Hi' }],
        overrideConfig: BASE_OPENAI_CFG,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeTruthy();
    expect(caught.normalized.code).toBe('auth_failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('normalizes timeouts cleanly and increments timeoutCount', async () => {
    const beforeTimeouts = getAiProviderHealth().stats.timeoutCount;
    const fetchMock = vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        reject(init.signal.reason || new Error('AI request timed out after 50ms'));
      }, { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);

    let caught = null;
    try {
      await runExternalLlmToolTurn({
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Slow' }],
        overrideConfig: { ...BASE_OPENAI_CFG, timeoutMs: 50, maxRetries: 0 },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeTruthy();
    expect(caught.normalized.code).toBe('timeout');
    expect(getAiProviderHealth().stats.timeoutCount - beforeTimeouts).toBeGreaterThanOrEqual(1);
  });

  it('flags invalid JSON and missing choices/candidates as non-retryable invalid_response and redacts leaked keys', async () => {
    const badJsonFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('Unexpected token <'); },
    });
    vi.stubGlobal('fetch', badJsonFetch);

    await expect(
      runExternalLlmToolTurn({
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Hi' }],
        overrideConfig: BASE_OPENAI_CFG,
      })
    ).rejects.toMatchObject({ code: 'invalid_response' });
    expect(badJsonFetch).toHaveBeenCalledTimes(1);

    const missingChoicesFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'empty' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', missingChoicesFetch);
    await expect(
      runExternalLlmToolTurn({
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Hi' }],
        overrideConfig: BASE_OPENAI_CFG,
      })
    ).rejects.toMatchObject({ code: 'invalid_response' });

    const leakedKeyFetch = vi.fn().mockResolvedValue(new Response('Bad key sk-abcdefghijk123', { status: 400 }));
    vi.stubGlobal('fetch', leakedKeyFetch);
    await expect(
      runExternalLlmToolTurn({
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Hi' }],
        overrideConfig: BASE_OPENAI_CFG,
      })
    ).rejects.toBeTruthy();
    expect(getAiProviderHealth().stats.lastError).not.toContain('sk-abc');

    const geminiMissingCandidates = vi.fn().mockResolvedValue(new Response(JSON.stringify({ promptFeedback: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', geminiMissingCandidates);
    await expect(
      runExternalLlmToolTurn({
        systemPrompt: 'Test',
        messages: [{ role: 'user', content: 'Hi' }],
        overrideConfig: {
          provider: 'gemini',
          apiKey: 'AIzaTestSecret123456',
          model: 'gemini-2.5-flash',
          timeoutMs: 2000,
          maxRetries: 1,
        },
      })
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('flags malformed tool-call JSON arguments with __parseError and parses extractJsonPayload cases', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      model: 'gpt-4o-mini',
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          content: '',
          tool_calls: [{
            id: 'call_bad_1',
            type: 'function',
            function: { name: 'SearchCollection', arguments: '{bad_json' },
          }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const turn = await runExternalLlmToolTurn({
      systemPrompt: 'Test',
      messages: [{ role: 'user', content: 'Search' }],
      overrideConfig: BASE_OPENAI_CFG,
    });
    expect(turn.toolCalls[0].arguments.__parseError).toBeTruthy();

    expect(extractJsonPayload('Here is JSON:\n[{"stepNumber":1}]', { expect: 'array' })).toMatchObject({
      ok: true,
      value: [{ stepNumber: 1 }],
    });
    expect(extractJsonPayload('{"a": 1}', { expect: 'array' }).ok).toBe(false);
    expect(extractJsonPayload('{not json}', { expect: 'object' }).ok).toBe(false);
    expect(normalizeProviderError(new TypeError('fetch failed')).code).toBe('network');
  });
});
