import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import config from '../config/env.js';
import User from '../models/User.js';
import ResearchProject from '../models/ResearchProject.js';
import CollectedDocument from '../models/CollectedDocument.js';
import CollectionApproval from '../models/CollectionApproval.js';
import AgentSession from '../models/AgentSession.js';
import generateToken from '../utils/generateToken.js';
import intelligenceRoutes from '../routes/intelligenceRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import {
  getAiProviderHealth,
  getAiResourceDiagnostics,
  resetAiProviderTelemetry,
  runExternalLlmToolTurn,
} from '../services/aiProviderService.js';
import {
  askResearchAgent,
  cancelAgentRun,
} from '../services/intelligenceAgentService.js';

const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/intelligence', intelligenceRoutes);
  app.use(errorHandler);
  return app;
};

describe('AI Agent Performance, Concurrency, Fallback Cap & Cancellation Suite', () => {
  const origFetch = globalThis.fetch;
  let owner;
  let ownerHeaders;
  let app;
  const createdSessionIds = [];
  const createdProjectIds = [];
  const createdApprovalIds = [];

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    app = buildApp();
    const suffix = `perf-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    owner = await User.create({
      name: 'Perf Test Client',
      email: `perf-client-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    const token = generateToken(owner._id);
    ownerHeaders = { Authorization: `Bearer ${token}` };
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    resetAiProviderTelemetry();
  });

  afterAll(async () => {
    if (createdApprovalIds.length) {
      await CollectionApproval.deleteMany({ _id: { $in: createdApprovalIds } });
    }
    if (createdSessionIds.length) {
      await AgentSession.deleteMany({ _id: { $in: createdSessionIds } });
    }
    if (createdProjectIds.length) {
      await CollectedDocument.deleteMany({ projectId: { $in: createdProjectIds } });
      await ResearchProject.deleteMany({ _id: { $in: createdProjectIds } });
    }
    if (owner?._id) {
      await User.deleteOne({ _id: owner._id });
    }
  });

  it('caps sequential fallback attempts to at most 2 fallback hops (primary + 2 fallbacks = 3 requests max)', async () => {
    const fetchSpy = vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      error: { message: 'Temporary quota exhausted' },
    }), { status: 429, headers: { 'Content-Type': 'application/json' } }));
    globalThis.fetch = fetchSpy;

    const multiCfg = {
      provider: 'auto',
      model: 'auto',
      freeOnly: true,
      timeoutMs: 3000,
      maxRetries: 0,
      maxFallbackAttempts: 2,
      quotaCooldownMs: 60000,
      gemini: { enabled: true, apiKey: 'AIzaFakeKey123', primaryModel: 'gemini-3.5-flash-lite', fastModel: 'gemini-3.1-flash-lite' },
      groq: { enabled: true, apiKey: 'gsk_FakeKey123', baseUrl: 'https://api.groq.com/openai/v1', primaryModel: 'openai/gpt-oss-120b', fastModel: 'openai/gpt-oss-20b' },
      cloudflare: { enabled: true, accountId: 'acc', apiToken: 'cf_Fake123', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acc/ai/v1', model: '@cf/google/gemma-4-26b-a4b-it', dailyNeuronLimit: 10000 },
      cohere: { enabled: true, apiKey: 'cohere_Fake123', baseUrl: 'https://api.cohere.ai/compatibility/v1', primaryModel: 'command-a-plus-05-2026', monthlyRequestLimit: 1000 },
    };

    await expect(
      runExternalLlmToolTurn({
        systemPrompt: 'Test fallback limit',
        messages: [{ role: 'user', content: 'Hello' }],
        overrideConfig: multiCfg,
      })
    ).rejects.toThrow();

    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('handles simple general-knowledge conversation with 1 LLM call and 0 ResearchProject/CollectedDocument queries', async () => {
    const project = await ResearchProject.create({
      clientId: owner._id,
      title: 'Unrelated Store Project',
      objective: 'Track laptop prices',
      startUrl: 'https://example.com/laptops',
      canonicalStartUrl: 'https://example.com/laptops',
      seedDomain: 'example.com',
      targetRegion: 'US',
      maxCreditBudget: 50,
      status: 'completed',
    });
    createdProjectIds.push(project._id);
    await CollectedDocument.create({
      projectId: project._id,
      clientId: owner._id,
      title: 'Laptop Page',
      sourceUrl: 'https://example.com/laptops',
      canonicalUrl: 'https://example.com/laptops',
      finalUrl: 'https://example.com/laptops',
      domain: 'example.com',
      documentType: 'html',
      extractedText: 'Laptop $999',
      wordCount: 2,
      httpStatus: 200,
    });

    const session = await AgentSession.create({
      clientId: owner._id,
      scope: 'global',
      title: 'Simple Chat Test',
      messages: [],
    });
    createdSessionIds.push(session._id);

    const fetchSpy = vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'Hello! How can I assist you today?' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 8, totalTokenCount: 23 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    globalThis.fetch = fetchSpy;

    const findDocsSpy = vi.spyOn(CollectedDocument, 'find');
    const findProjectsSpy = vi.spyOn(ResearchProject, 'find');

    const res = await askResearchAgent({
      sessionId: String(session._id),
      clientId: owner._id,
      question: 'Hello!',
      overrideAiConfig: {
        provider: 'gemini',
        apiKey: 'AIzaFakeGemini123',
        model: 'gemini-3.5-flash-lite',
        timeoutMs: 3000,
        maxRetries: 0,
      },
    });

    expect(res.reply.content).toContain('Hello');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(findDocsSpy).not.toHaveBeenCalled();
    expect(findProjectsSpy).not.toHaveBeenCalled();

    findDocsSpy.mockRestore();
    findProjectsSpy.mockRestore();
  });

  it('rejects concurrent overlapping requests for the same conversation and aborts cleanly without touching pending approvals', async () => {
    const project = await ResearchProject.create({
      clientId: owner._id,
      title: 'Approval Isolation Project',
      objective: 'Check uptime safely',
      startUrl: 'https://example.com/status',
      canonicalStartUrl: 'https://example.com/status',
      seedDomain: 'example.com',
      targetRegion: 'US',
      maxCreditBudget: 50,
      status: 'completed',
    });
    createdProjectIds.push(project._id);

    const approval = await CollectionApproval.create({
      projectId: project._id,
      clientId: owner._id,
      actionType: 'discover_links',
      title: 'Approved Android Task',
      summary: 'Distributed node link discovery request',
      reason: 'Distributed node verification',
      itemCount: 1,
      unitEstimatedCredits: 2,
      estimatedCredits: 2,
      executionIdempotencyKey: `perf-approval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      status: 'approved',
      expiresAt: new Date(Date.now() + 180000),
    });
    createdApprovalIds.push(approval._id);

    const session = await AgentSession.create({
      clientId: owner._id,
      scope: 'global',
      title: 'Concurrency & Cancellation Test',
      messages: [],
    });
    createdSessionIds.push(session._id);

    let rejectPendingFetch;
    globalThis.fetch = vi.fn().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      rejectPendingFetch = reject;
      init?.signal?.addEventListener('abort', () => {
        const abortErr = new Error('Aborted by signal');
        abortErr.name = 'AbortError';
        reject(abortErr);
      }, { once: true });
    }));

    const firstRunPromise = askResearchAgent({
      sessionId: String(session._id),
      clientId: owner._id,
      question: 'Tell me a long story about performance engineering.',
      requestId: 'req-1',
      overrideAiConfig: {
        provider: 'gemini',
        apiKey: 'AIzaFakeGemini123',
        model: 'gemini-3.5-flash-lite',
        timeoutMs: 10000,
        maxRetries: 0,
      },
    });

    await new Promise((r) => setTimeout(r, 40));

    await expect(
      askResearchAgent({
        sessionId: String(session._id),
        clientId: owner._id,
        question: 'Overlapping rapid click!',
        requestId: 'req-2',
        overrideAiConfig: {
          provider: 'gemini',
          apiKey: 'AIzaFakeGemini123',
          model: 'gemini-3.5-flash-lite',
          timeoutMs: 10000,
          maxRetries: 0,
        },
      })
    ).rejects.toMatchObject({ code: 'AGENT_BUSY' });

    const cancelOut = await cancelAgentRun({
      sessionId: String(session._id),
      clientId: owner._id,
    });
    expect(cancelOut.cancelled).toBe(true);

    const cancelledRes = await firstRunPromise;
    expect(cancelledRes.session.runStatus).toBe('cancelled');
    expect(cancelledRes.reply.stoppedEarly).toBe(true);
    expect(cancelledRes.reply.stopReason).toBe('Cancelled by client.');

    const unchangedApproval = await CollectionApproval.findById(approval._id).lean();
    expect(unchangedApproval.status).toBe('approved');
    if (rejectPendingFetch) rejectPendingFetch = null;
  });

  it('lists universal agent sessions with lightweight projection without exposing message arrays or leaking server diagnostics to client health', async () => {
    const sess = await AgentSession.create({
      clientId: owner._id,
      scope: 'global',
      title: 'Projected Sidebar Conversation',
      messages: [
        { role: 'user', content: 'First message content hidden from sidebar' },
        { role: 'assistant', content: 'Second reply preview only 120 chars max' },
      ],
    });
    createdSessionIds.push(sess._id);

    const res = await request(app)
      .get('/api/intelligence/agent/sessions')
      .set(ownerHeaders)
      .expect(200);

    const found = (res.body.sessions || []).find((s) => String(s._id) === String(sess._id));
    expect(found).toBeTruthy();
    expect(found.messages).toBeUndefined();
    expect(found.messageCount).toBe(2);
    expect(found.lastMessagePreview).toContain('Second reply preview');
    expect(res.body.aiHealth?.diagnostics).toBeUndefined();

    const adminView = getAiProviderHealth({ includeDiagnostics: true });
    expect(adminView.diagnostics?.memory?.rssMb).toBeGreaterThan(0);
    expect(adminView.diagnostics?.localInference?.ollamaEnabled).toBe(false);
    expect(getAiResourceDiagnostics().concurrency.maxConcurrentRequests).toBeGreaterThanOrEqual(1);
  });
});
