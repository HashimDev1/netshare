import http from 'node:http';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import ExecutionSettlement from '../models/ExecutionSettlement.js';
import CreditTransaction from '../models/CreditTransaction.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { deductCredits } from '../services/walletService.js';
import {
  executeCloudTask,
  safeCloudHttpRequest,
} from '../services/cloudExecutionService.js';
import {
  EXTERNAL_PROVIDERS,
  executeGlobalpingMeasurement,
  executePageSpeedInsights,
  executeRipeAtlasMeasurement,
  resetExternalProviderCooldownsForTesting,
} from '../services/externalExecutionProviders.js';
import {
  EXECUTION_MODES,
  executeNonNodeTask,
  getExecutionArchitectureCapabilities,
} from '../services/unifiedExecutionService.js';
import { createTask } from '../controllers/taskController.js';

let mockHttpServer;
let mockBaseUrl;
let clientUser;
const createdTaskIds = [];

// Cloud performance_testing runs Lighthouse via PageSpeed Insights (cloudPerformanceService).
// PSI cannot reach this local mock server, so tests inject the real Lighthouse fixture.
const psiFixture = JSON.parse(readFileSync(new URL('./fixtures/psi-sample.json', import.meta.url), 'utf8'));
const mockPsiOptions = {
  apiKey: 'test-key',
  enabled: true,
  fetchFn: async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => psiFixture }),
};

describe('NetShare 3.0 Phase 1 — Unified Execution Architecture', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    for (const model of [User, Wallet, TestingTask, TaskResult, ExecutionSettlement, CreditTransaction]) {
      await model.init();
    }

    const suffix = new mongoose.Types.ObjectId();
    clientUser = await User.create({
      name: 'Hybrid Phase1 Client',
      email: `p1_hybrid_${suffix}@test.io`,
      password: 'fixture',
      role: 'platform_client',
      isVerified: true,
      status: 'active',
    });
    await Wallet.create({ userId: clientUser._id, balance: 200 });

    mockHttpServer = http.createServer((req, res) => {
      if (req.url === '/redir-metadata') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        return res.end();
      }
      if (req.url === '/fail-503') {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'text/plain');
        return res.end('Service unavailable');
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Language', 'en-US');
      return res.end(
        '<html lang=en dir=ltr><head><meta name=viewport content="width=device-width, initial-scale=1"><title>Cloud Fixture</title></head>' +
        '<body><main><h1>Hybrid Cloud Check</h1><img src="/a.png" alt="Diagram"></main></body></html>'
      );
    });

    await new Promise((resolve) => {
      mockHttpServer.listen(0, '127.0.0.1', () => {
        const addr = mockHttpServer.address();
        mockBaseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (createdTaskIds.length > 0) {
      await TaskResult.deleteMany({ taskId: { $in: createdTaskIds } });
      await ExecutionSettlement.deleteMany({ taskId: { $in: createdTaskIds } });
      await CreditTransaction.deleteMany({ taskId: { $in: createdTaskIds } });
      await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
    }
    if (clientUser?._id) {
      await Wallet.deleteMany({ userId: clientUser._id });
      await User.deleteOne({ _id: clientUser._id });
    }
    if (mockHttpServer) {
      await new Promise((r) => mockHttpServer.close(r));
    }
    await mongoose.disconnect();
  });

  it('blocks SSRF private/metadata targets and unsafe redirects inside Cloud Executor', async () => {
    await expect(safeCloudHttpRequest('http://169.254.169.254/latest/meta-data/')).rejects.toThrow();
    await expect(safeCloudHttpRequest('http://10.0.0.5/admin')).rejects.toThrow();
    await expect(safeCloudHttpRequest('http://metadata.google.internal/')).rejects.toThrow();

    // Redirecting to cloud metadata must be blocked when validateRedirect runs
    await expect(safeCloudHttpRequest(`${mockBaseUrl}/redir-metadata`, { allowLocalTestTarget: false })).rejects.toThrow();
  });

  it('executes supported Cloud services safely and refuses BROWSER_PAGE_INSPECT without a server browser runtime', async () => {
    const perfOut = await executeCloudTask({
      task: { targetUrl: `${mockBaseUrl}/`, serviceType: 'performance_testing', executionLimit: 1 },
      allowLocalTestTarget: true,
      cloudPerformanceOptions: mockPsiOptions,
    });
    expect(perfOut.success).toBe(true);
    expect(perfOut.statusCode).toBe(200);
    expect(perfOut.executionSource).toBe('cloud');
    expect(perfOut.resultData.executions.length).toBe(1); // one Lighthouse run
    expect(perfOut.cloudPerformance.source).toBe('pagespeed_insights');
    // Without a PageSpeed key the cloud run fails clearly instead of producing data.
    await expect(executeCloudTask({
      task: { targetUrl: `${mockBaseUrl}/`, serviceType: 'performance_testing', executionLimit: 1 },
      cloudPerformanceOptions: { apiKey: '', enabled: true },
    })).rejects.toMatchObject({ code: 'PAGESPEED_KEY_MISSING' });

    const a11yOut = await executeCloudTask({
      task: { targetUrl: `${mockBaseUrl}/`, serviceType: 'accessibility_testing', executionLimit: 1 },
      allowLocalTestTarget: true,
    });
    expect(a11yOut.success).toBe(true);
    expect(a11yOut.accessibilityAudit?.overview?.counts?.failedChecks).toBe(0);

    const bpiRefused = await executeCloudTask({
      task: { targetUrl: `${mockBaseUrl}/`, serviceType: 'BROWSER_PAGE_INSPECT', executionLimit: 1 },
      allowLocalTestTarget: true,
    });
    expect(bpiRefused.success).toBe(false);
    expect(bpiRefused.error).toContain('disabled');
  });

  it('handles Globalping polling + 429 cooldown, PageSpeed Insights parsing, and unconfigured RIPE Atlas honestly', async () => {
    resetExternalProviderCooldownsForTesting();

    let callNum = 0;
    const mockGlobalpingFetch = async (url, opts) => {
      callNum += 1;
      if (opts?.method === 'POST') {
        expect(url).toContain('/measurements');
        return {
          ok: true,
          status: 202,
          headers: new Map(),
          json: async () => ({ id: 'gp_meas_01', probesCount: 2 }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        json: async () => ({
          id: 'gp_meas_01',
          type: 'http',
          status: 'finished',
          results: [
            {
              probe: { country: 'DE', city: 'Frankfurt', continent: 'EU', asn: 3320, network: 'Deutsche Telekom AG' },
              result: {
                status: 'finished',
                statusCode: 200,
                timings: { total: 128, dns: 22, tcp: 15, tls: 28, firstByte: 55, download: 8 },
                tls: { authorized: true, expiresAt: '2027-02-18T00:00:00Z', issuer: { O: 'Let\'s Encrypt' } },
              },
            },
          ],
        }),
      };
    };

    const gpOut = await executeGlobalpingMeasurement({
      targetUrl: 'https://example.com/health',
      targetRegion: 'Germany',
      probeLimit: 1,
      fetchFn: mockGlobalpingFetch,
    });
    expect(callNum).toBe(2);
    expect(gpOut.success).toBe(true);
    expect(gpOut.executionSource).toBe('external');
    expect(gpOut.providerIdentity).toBe('globalping');
    expect(gpOut.latencyMs).toBe(128);
    expect(gpOut.resultData.observations[0].probe.country).toBe('DE');

    // Cooldown triggers on HTTP 429 and blocks immediate repeat
    await expect(
      executeGlobalpingMeasurement({
        targetUrl: 'https://example.com/health',
        fetchFn: async () => ({ status: 429, ok: false, headers: { get: () => '30' }, json: async () => ({}) }),
      })
    ).rejects.toThrow(/rate limit/i);
    await expect(
      executeGlobalpingMeasurement({
        targetUrl: 'https://example.com/health',
        fetchFn: mockGlobalpingFetch,
      })
    ).rejects.toThrow(/cooldown active/i);
    resetExternalProviderCooldownsForTesting();

    const psiOut = await executePageSpeedInsights({
      targetUrl: 'https://example.com',
      strategy: 'mobile',
      categories: ['performance', 'accessibility'],
      fetchFn: async () => ({
        ok: true,
        status: 200,
        headers: new Map(),
        json: async () => ({
          lighthouseResult: {
            lighthouseVersion: '12.0.0',
            fetchTime: '2026-12-14T00:00:00Z',
            finalDisplayedUrl: 'https://example.com/',
            categories: { performance: { score: 0.92 }, accessibility: { score: 0.88 } },
            audits: {
              'largest-contentful-paint': { numericValue: 1840, displayValue: '1.8 s', score: 0.94 },
              'color-contrast': { title: 'Color contrast', description: 'Check contrast', score: 0 },
            },
          },
        }),
      }),
    });
    expect(psiOut.success).toBe(true);
    expect(psiOut.providerIdentity).toBe(EXTERNAL_PROVIDERS.PAGESPEED);
    expect(psiOut.resultData.categoryScores.performance).toBe(92);
    expect(psiOut.resultData.categoryScores.accessibility).toBe(88);

    await expect(executeRipeAtlasMeasurement({ targetUrl: 'https://example.com' })).rejects.toThrow(/not configured/i);
  });

  it('persists non-node Cloud outcomes with 0 node rewards, refunds on failure, refuses silent node substitution, and creates separate hybrid child tasks', async () => {
    const caps = getExecutionArchitectureCapabilities();
    expect(caps.modes).toEqual(['cloud', 'node', 'external', 'hybrid']);
    expect(caps.cloud.enabled).toBe(true);

    // 1. Cloud execution success persists TaskResult without nodeId or fake ExecutionSettlement
    const cloudTask = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: `${mockBaseUrl}/`,
      serviceType: 'performance_testing',
      targetRegion: 'Cloud',
      executionSource: EXECUTION_MODES.CLOUD,
      requestedExecutionMode: EXECUTION_MODES.CLOUD,
      executionLimit: 1,
      estimatedCost: 8,
      status: 'pending',
    });
    createdTaskIds.push(cloudTask._id);
    await runTransaction((session) =>
      deductCredits({
        userId: clientUser._id,
        taskId: cloudTask._id,
        amount: 8,
        description: 'Cloud task debit',
        idempotencyKey: `task-submission:${cloudTask._id}`,
        session,
      })
    );

    const cloudOutcome = await executeNonNodeTask(cloudTask, { allowLocalTestTarget: true, cloudPerformanceOptions: mockPsiOptions });
    expect(cloudOutcome.result.cloudPerformance.performanceScore).toBe(32);
    expect(cloudOutcome.result.observedExitCountry).toBe('Cloud (Google)');
    expect(cloudOutcome.result.executionSource).toBe('cloud');
    expect(cloudOutcome.result.nodeId).toBeNull();
    expect(cloudOutcome.result.nodeUserId).toBeNull();
    expect(cloudOutcome.result.provenance).toBe('cloud_executor');
    expect(cloudOutcome.task.status).toBe('settled');
    expect(await ExecutionSettlement.countDocuments({ taskId: cloudTask._id })).toBe(0);

    // 2. Cloud target failure refunds reserved credits
    const failingCloudTask = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: `${mockBaseUrl}/fail-503`,
      serviceType: 'performance_testing',
      targetRegion: 'Cloud',
      executionSource: EXECUTION_MODES.CLOUD,
      requestedExecutionMode: EXECUTION_MODES.CLOUD,
      executionLimit: 1,
      estimatedCost: 8,
      status: 'pending',
    });
    createdTaskIds.push(failingCloudTask._id);
    await runTransaction((session) =>
      deductCredits({
        userId: clientUser._id,
        taskId: failingCloudTask._id,
        amount: 8,
        description: 'Cloud fail test debit',
        idempotencyKey: `task-submission:${failingCloudTask._id}`,
        session,
      })
    );
    const balBeforeFail = (await Wallet.findOne({ userId: clientUser._id }).lean()).balance;
    // Missing PageSpeed key: the cloud performance run fails clearly and is refunded.
    const failedOutcome = await executeNonNodeTask(failingCloudTask, { allowLocalTestTarget: true, cloudPerformanceOptions: { apiKey: '', enabled: true } });
    expect(failedOutcome.task.status).toBe('failed');
    expect(failedOutcome.result.resultData.error || failedOutcome.task.resultSummary?.message || '').toMatch(/PAGESPEED_API_KEY is missing/);
    expect(failedOutcome.task.settlementStatus).toBe('refunded');
    const balAfterFail = (await Wallet.findOne({ userId: clientUser._id }).lean()).balance;
    expect(balAfterFail).toBe(balBeforeFail + 8);

    // 3. Explicit node task NEVER silently falls back to cloud
    const nodeTask = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: 'https://example.com',
      serviceType: 'performance_testing',
      targetRegion: 'Pakistan',
      executionSource: EXECUTION_MODES.NODE,
      executionLimit: 1,
      estimatedCost: 8,
      status: 'pending',
    });
    createdTaskIds.push(nodeTask._id);
    await expect(executeNonNodeTask(nodeTask)).rejects.toThrow(/cannot be substituted/i);

    // 4. Hybrid createTask produces separate source-isolated child tasks under one executionGroupId
    const resMock = {
      statusCode: 200,
      body: null,
      status(c) {
        this.statusCode = c;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    await createTask(
      {
        user: clientUser,
        headers: {},
        body: {
          targetUrl: 'https://example.com',
          serviceType: 'performance_testing',
          targetRegion: 'Pakistan',
          executionLimit: 1,
          executionSource: 'hybrid',
          externalProvider: 'globalping',
        },
      },
      resMock
    );
    expect(resMock.statusCode).toBe(201);
    expect(resMock.body.tasks?.length).toBe(3);
    const sources = resMock.body.tasks.map((t) => t.executionSource);
    expect(sources).toEqual(['cloud', 'node', 'external']);
    for (const child of resMock.body.tasks) createdTaskIds.push(child._id);
  });
});
