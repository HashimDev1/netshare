import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import config from '../config/env.js';
import intelligenceRoutes from '../routes/intelligenceRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import generateToken from '../utils/generateToken.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import ResearchProject from '../models/ResearchProject.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import AgentSession from '../models/AgentSession.js';
import {
  clearAiProviderCooldowns,
  getAiProviderCooldownStatus,
  normalizeProviderError,
  registerAiProviderAdapter,
  runExternalLlmToolTurn,
} from '../services/aiProviderService.js';
import { analyzeResearchIntent, askResearchAgent } from '../services/intelligenceAgentService.js';

const buildTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/intelligence', intelligenceRoutes);
  app.use(errorHandler);
  return app;
};

describe('UI/Agent Fixes — Intent Routing, Gemini Quota Handling & Attached Result Context', () => {
  let app;
  let owner;
  let ownerHeaders;

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    app = buildTestApp();
    owner = await User.create({
      name: 'Quota & Routing User',
      email: `quota-routing-${Date.now()}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    await Wallet.create({ userId: owner._id, balance: 200 });
    ownerHeaders = { Authorization: `Bearer ${generateToken(owner)}` };
  }, 30000);

  beforeEach(() => {
    clearAiProviderCooldowns();
  });

  afterAll(async () => {
    clearAiProviderCooldowns();
    if (owner?._id) {
      await Promise.all([
        AgentSession.deleteMany({ clientId: owner._id }),
        RegionalUptimeMonitor.deleteMany({ clientId: owner._id }),
        ResearchProject.deleteMany({ clientId: owner._id }),
        Wallet.deleteMany({ userId: owner._id }),
        User.deleteMany({ _id: owner._id }),
      ]);
    }
    await mongoose.disconnect();
  });

  it('classifies general knowledge questions cleanly and answers without project/node search', async () => {
    const intent = analyzeResearchIntent({ question: 'What is the name of Instagram founder?' });
    expect(intent.primaryIntent).toBe('general_knowledge');

    await ResearchProject.create({
      clientId: owner._id,
      title: 'Unrelated Store Audit',
      objective: 'Analyze unrelated electronics catalog pricing',
      startUrl: 'https://unrelated.example.com/',
      canonicalStartUrl: 'https://unrelated.example.com/',
      seedDomain: 'unrelated.example.com',
      targetRegion: 'Pakistan',
      maxCreditBudget: 50,
    });

    const adapterName = `mock_gk_${Date.now()}`;
    let seenTools = null;
    registerAiProviderAdapter(adapterName, {
      invokeTurn: async ({ toolDeclarations }) => {
        seenTools = toolDeclarations;
        return {
          text: 'Instagram was founded by Kevin Systrom and Mike Krieger.',
          toolCalls: [],
          model: 'mock-gemini-ok',
          finishReason: 'STOP',
          usage: { promptTokens: 20, completionTokens: 12, estimatedCostUsd: 0 },
        };
      },
    });

    const out = await askResearchAgent({
      clientId: owner._id,
      allowGlobal: true,
      question: 'What is the name of Instagram founder?',
      overrideAiConfig: {
        provider: adapterName,
        model: 'mock-gemini-ok',
        apiKey: 'mock-key-value',
      },
    });

    expect(seenTools).toEqual([]);
    expect(out.reply.content).toBe('Instagram was founded by Kevin Systrom and Mike Krieger.');
    expect(out.reply.toolCalls).toEqual([]);
    expect(out.intentAnalysis.primaryIntent).toBe('general_knowledge');
  });

  it('handles Gemini HTTP 429 quota exhaustion gracefully, triggers cooldown/fallback, and hides raw error JSON from customers', async () => {
    const raw429 = normalizeProviderError(
      Object.assign(
        new Error('Gemini HTTP 429: {"error":{"code":429,"message":"You exceeded your current quota, limit: 0","status":"RESOURCE_EXHAUSTED"}}'),
        { httpStatus: 429 }
      )
    );
    expect(raw429.code).toBe('quota_exceeded');
    expect(raw429.retryable).toBe(false);

    const exhaustedAdapter = `mock_quota_${Date.now()}`;
    const fallbackAdapter = `mock_fallback_${Date.now()}`;
    let primaryCalls = 0;

    registerAiProviderAdapter(exhaustedAdapter, {
      invokeTurn: async () => {
        primaryCalls += 1;
        const err = new Error('Gemini HTTP 429: {"error":{"code":429,"message":"You exceeded your current quota","status":"RESOURCE_EXHAUSTED"}}');
        err.httpStatus = 429;
        err.retryable = false;
        throw err;
      },
    });
    registerAiProviderAdapter(fallbackAdapter, {
      invokeTurn: async () => ({
        text: 'Answered by configured fallback provider.',
        toolCalls: [],
        model: 'fallback-model',
        finishReason: 'STOP',
        usage: { promptTokens: 10, completionTokens: 8, estimatedCostUsd: 0 },
      }),
    });

    const outNoFallback = await askResearchAgent({
      clientId: owner._id,
      allowGlobal: true,
      question: 'What is the name of Instagram founder?',
      overrideAiConfig: {
        provider: exhaustedAdapter,
        model: 'gemini-exhausted-test',
        apiKey: 'mock-key',
      },
    });

    expect(primaryCalls).toBe(1);
    expect(outNoFallback.aiServiceUnavailable).toBe(true);
    expect(outNoFallback.reply.content).toBe('The AI service is temporarily unavailable. You can retry or continue working with your saved research.');
    expect(outNoFallback.reply.content).not.toMatch(/RESOURCE_EXHAUSTED|Gemini HTTP 429|current quota/i);
    expect(outNoFallback.reply.content).not.toContain('unrelated.example.com');

    // Configured fallback activates cleanly when primary fails
    const fbTurn = await runExternalLlmToolTurn({
      systemPrompt: 'Test',
      messages: [{ role: 'user', content: 'Hi' }],
      overrideConfig: {
        provider: exhaustedAdapter,
        model: 'gemini-exhausted-2',
        apiKey: 'mock-key',
        fallbackProvider: fallbackAdapter,
        fallbackModel: 'fallback-model',
        fallbackApiKey: 'fb-key',
      },
    });
    expect(fbTurn.text).toBe('Answered by configured fallback provider.');
    expect(getAiProviderCooldownStatus().length).toBeGreaterThanOrEqual(1);
  });

  it('attaches a service result directly into an AI Agent session and answers from its stored evidence', async () => {
    const mon = await RegionalUptimeMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://status.example.org/ping',
      targetRegion: 'United Kingdom',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 10,
      perRunCredits: 1,
      creditBudget: 10,
      availableCredits: 9,
      spentCredits: 1,
      completedRuns: 1,
    });

    const createRes = await request(app)
      .post('/api/intelligence/agent/sessions')
      .set(ownerHeaders)
      .send({
        title: 'Uptime Attach Check',
        attachedResult: {
          serviceType: 'REGIONAL_UPTIME_MONITOR',
          targetId: String(mon._id),
          label: 'https://status.example.org/ping',
        },
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.session.attachedResult.targetId).toBe(String(mon._id));

    const askRes = await request(app)
      .post('/api/intelligence/agent/ask')
      .set(ownerHeaders)
      .send({
        sessionId: createRes.body.session._id,
        question: 'Summarize the findings for this attached monitor',
      });
    expect(askRes.status).toBe(200);
    expect(askRes.body.reply.content).toContain('status.example.org/ping');
  });
});
