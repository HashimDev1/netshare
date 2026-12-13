import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import mongoose from 'mongoose';
import config from '../config/env.js';
import User from '../models/User.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import {
  SUPPORTED_BROWSER_VIEWPORTS,
  compareBrowserInspections,
  extractStructuredPageInspection,
  getBrowserInspectCapabilities,
} from '../services/browserPageInspectService.js';
import { buildRoutingCandidates } from '../services/aiProviderCatalog.js';
import {
  clearAiProviderCooldowns,
  registerAiProviderAdapter,
  runExternalLlmToolTurn,
} from '../services/aiProviderService.js';
import { generateClientServiceInsight } from '../services/serviceInsightService.js';

describe('Browser Page Inspection & Visual Intelligence Upgrade', () => {
  let clientUser;
  const createdTaskIds = [];

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(config.mongoUri);
    }
    clientUser = await User.create({
      name: 'Browser Upgrade Tester',
      email: `browser-upgrade-${Date.now()}@netshare.local`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
  }, 30000);

  beforeEach(() => {
    clearAiProviderCooldowns();
  });

  afterAll(async () => {
    await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
    await TaskResult.deleteMany({ taskId: { $in: createdTaskIds } });
    if (clientUser?._id) await User.deleteMany({ _id: clientUser._id });
  });

  test('exposes honest Android WebView capabilities & viewports without Lighthouse/CWV claims', () => {
    const caps = getBrowserInspectCapabilities();
    expect(caps.engine).toMatch(/Android WebView/i);
    expect(Array.isArray(caps.supportedViewports)).toBe(true);
    expect(caps.supportedViewports.length).toBe(SUPPORTED_BROWSER_VIEWPORTS.length);
    expect(caps.supportedViewports.some((v) => v.width === 360 && v.height === 800)).toBe(true);
    expect(caps.supportedViewports.some((v) => v.width === 1920 && v.height === 1080)).toBe(true);
    expect(caps.lighthouseSupported).toBe(false);
    expect(caps.coreWebVitalsSupported).toBe(false);
  });

  test('extracts visual diagnostics from horizontal overflow, broken images, and browser errors', () => {
    const inspected = extractStructuredPageInspection({
      finalUrl: 'https://example.com/',
      httpStatus: 200,
      pageTitle: 'Example Page',
      textContent: 'Welcome to Example Store.',
      pageLoadTimeMs: 420,
      ttfbMs: 85,
      totalTimeMs: 510,
      resourceCount: 6,
      blockedResourceCount: 1,
      transferredBytes: 24576,
      viewport: { width: 360, height: 800, deviceScaleFactor: 2 },
      rawInspection: {
        layoutMetrics: {
          viewportWidthPx: 360,
          contentWidthPx: 410,
          horizontalOverflowDetected: true,
          horizontalOverflowPx: 50,
          brokenImagesCount: 2,
        },
        browserErrors: [
          { category: 'console_error', message: 'Uncaught ReferenceError: app is not defined' },
          { category: 'http_error', message: 'HTTP 404 loading banner.png' },
        ],
      },
    });

    expect(inspected.visualDiagnostics.horizontalOverflowDetected).toBe(true);
    expect(inspected.visualDiagnostics.horizontalOverflowPx).toBe(50);
    expect(inspected.visualDiagnostics.brokenImagesCount).toBe(2);
    expect(inspected.visualDiagnostics.browserErrorCount).toBe(2);
    expect(inspected.visualDiagnostics.findings.length).toBeGreaterThanOrEqual(3);
  });

  test('compares two browser captures cleanly across viewports', () => {
    const baseline = {
      browserPageInspect: {
        finalUrl: 'https://example.com/',
        viewport: { width: 360, height: 800, deviceScaleFactor: 2 },
        httpStatus: 200,
        pageLoadTimeMs: 500,
        resourceCount: 8,
        blockedResourceCount: 0,
        pageInspection: { visualDiagnostics: { horizontalOverflowDetected: true, findings: [{ code: 'horizontal_overflow' }] } },
      },
    };
    const desktop = {
      browserPageInspect: {
        finalUrl: 'https://example.com/',
        viewport: { width: 1365, height: 768, deviceScaleFactor: 1 },
        httpStatus: 200,
        pageLoadTimeMs: 380,
        resourceCount: 10,
        blockedResourceCount: 1,
        pageInspection: { visualDiagnostics: { horizontalOverflowDetected: false, findings: [] } },
      },
    };
    const cmp = compareBrowserInspections(baseline, desktop);
    expect(cmp.deltas.viewportChanged).toBe(true);
    expect(cmp.deltas.pageLoadTimeDiffMs).toBe(-120);
    expect(cmp.deltas.resourceCountDiff).toBe(2);
  });

  test('gates vision analysis strictly to vision-capable providers (Gemini) and rejects non-vision fallbacks', async () => {
    const noVisionAiConfig = {
      provider: 'auto',
      model: 'auto',
      gemini: { enabled: false, apiKey: '' },
      groq: { enabled: true, apiKey: 'gsk_test_key_123456', primaryModel: 'llama-3.3-70b-versatile' },
      cloudflare: { enabled: true, apiKey: 'cf_test_token_1234', accountId: 'acc_test_1', model: '@cf/google/gemma-4-26b-a4b-it' },
      cohere: { enabled: true, apiKey: 'cohere_test_key_12345', primaryModel: 'command-a-plus-05-2026' },
      freeOnly: true,
    };
    const candidates = buildRoutingCandidates({
      taskType: 'vision_analysis',
      requiresVision: true,
      aiConfig: noVisionAiConfig,
    });
    expect(candidates).toEqual([]);

    const geminiAiConfig = {
      ...noVisionAiConfig,
      gemini: { enabled: true, apiKey: 'AIzaTestKey123456789', primaryModel: 'gemini-2.5-flash' },
    };
    const visionCandidates = buildRoutingCandidates({
      taskType: 'vision_analysis',
      requiresVision: true,
      aiConfig: geminiAiConfig,
    });
    expect(visionCandidates.length).toBeGreaterThan(0);
    expect(visionCandidates.every((c) => c.provider === 'gemini')).toBe(true);

    await expect(
      runExternalLlmToolTurn({
        overrideConfig: noVisionAiConfig,
        taskType: 'vision_analysis',
        requiresVision: true,
        messages: [{ role: 'user', content: 'Inspect screenshot', images: [{ mimeType: 'image/png', dataBase64: 'iVBORw==' }] }],
      })
    ).rejects.toMatchObject({ code: 'VISION_UNSUPPORTED' });
  });

  test('generates deterministic browser inspection insight without external AI hallucination', async () => {
    const task = await TestingTask.create({
      clientId: clientUser._id,
      serviceType: 'BROWSER_PAGE_INSPECT',
      targetUrl: 'https://example.com',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 12,
      status: 'settled',
      creditCost: 12,
      browserPageInspect: {
        contractVersion: 1,
        viewport: { width: 360, height: 800, deviceScaleFactor: 2 },
        pageLoadTimeoutMs: 15000,
        maxTextBytes: 32768,
        captureScreenshot: false,
      },
    });
    createdTaskIds.push(task._id);

    await TaskResult.create({
      taskId: task._id,
      targetUrl: task.targetUrl,
      serviceType: 'BROWSER_PAGE_INSPECT',
      clientId: clientUser._id,
      nodeUserId: clientUser._id,
      nodeId: new mongoose.Types.ObjectId(),
      success: true,
      statusCode: 200,
      latencyMs: 310,
      executionMode: 'direct',
      verifiedExitRegion: 'Pakistan',
      browserPageInspect: {
        contractVersion: 1,
        finalUrl: 'https://example.com/',
        httpStatus: 200,
        pageTitle: 'Example Shop',
        textContent: 'Public shop landing page text.',
        textSizeBytes: 30,
        viewport: { width: 360, height: 800, deviceScaleFactor: 2 },
        ttfbMs: 65,
        pageLoadTimeMs: 240,
        totalTimeMs: 310,
        resourceCount: 4,
        blockedResourceCount: 0,
        transferredBytes: 12000,
        pageInspection: extractStructuredPageInspection({
          finalUrl: 'https://example.com/',
          httpStatus: 200,
          pageTitle: 'Example Shop',
          textContent: 'Public shop landing page text.',
          pageLoadTimeMs: 240,
          ttfbMs: 65,
          totalTimeMs: 310,
          resourceCount: 4,
          blockedResourceCount: 0,
          transferredBytes: 12000,
          viewport: { width: 360, height: 800, deviceScaleFactor: 2 },
          rawInspection: {
            layoutMetrics: { horizontalOverflowDetected: true, horizontalOverflowPx: 28, brokenImagesCount: 1 },
          },
        }),
      },
    });

    const insight = await generateClientServiceInsight({
      clientId: clientUser._id,
      serviceType: 'BROWSER_PAGE_INSPECT',
      targetId: String(task._id),
      overrideAiConfig: {
        gemini: { enabled: false, apiKey: '' },
        groq: { enabled: false, apiKey: '' },
        cloudflare: { enabled: false, apiKey: '' },
        cohere: { enabled: false, apiKey: '' },
      },
    });

    expect(insight.aiHealth.mode).toBe('local_deterministic');
    expect(insight.summary).toMatch(/2 visual\/layout observation/i);
    expect([...(insight.observedFacts || []), ...(insight.interpretations || [])].join(' ')).toMatch(/overflow|broken image|missing alt/i);
    expect(Array.isArray(insight.evidenceRefs)).toBe(true);
  });
});
