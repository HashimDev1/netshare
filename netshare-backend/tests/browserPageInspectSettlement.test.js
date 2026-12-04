import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import CreditTransaction from '../models/CreditTransaction.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { deductCredits } from '../services/walletService.js';
import { downloadTaskReport } from '../controllers/taskController.js';
import { extractStructuredPageInspection } from '../services/browserPageInspectService.js';
import { querySimpleCssValue } from '../services/ecommerceMonitorService.js';

let client, contributor, node, task, route;
const payload = () => ({
  contractVersion: 1,
  serviceType: 'BROWSER_PAGE_INSPECT',
  taskId: String(task._id),
  routingSessionId: String(route._id),
  nodeId: String(node._id),
  targetRegion: 'P12A',
  executedAt: new Date().toISOString(),
  success: true,
  successRate: 100,
  statusCode: 200,
  latencyMs: 34,
  bandwidthUsedMB: 0.02,
  uploadBandwidthMB: 0,
  packetLoss: null,
  resultData: {
    schemaVersion: 1,
    finalUrl: 'https://example.com/landing',
    httpStatus: 200,
    pageTitle: 'Example page',
    viewport: { width: 1365, height: 768, deviceScaleFactor: 1 },
    textContent: 'Example text',
    textSizeBytes: 12,
    screenshotArtifact: null,
    resourceCount: 3,
    blockedResourceCount: 1,
    transferredBytes: 2048,
    ttfbMs: 12,
    pageLoadTimeMs: 30,
    totalTimeMs: 34,
    error: null,
  },
});

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const model of [User, Wallet, TaskResult, CreditTransaction]) await model.init();
  const suffix = new mongoose.Types.ObjectId();
  [client, contributor] = await User.create([
    { name: 'Browser inspect client', email: `p12a_client_${suffix}@test.io`, password: 'fixture', role: 'platform_client', isVerified: true },
    { name: 'Browser inspect node', email: `p12a_node_${suffix}@test.io`, password: 'fixture', role: 'node_participant', isVerified: true },
  ]);
  await Wallet.create([{ userId: client._id, balance: 100 }, { userId: contributor._id, balance: 0 }]);
  node = await NodeDevice.create({ userId: contributor._id, deviceName: 'P12A fixture', region: 'P12A',
    status: 'active', bandwidthLimitMB: 100, usedBandwidthMB: 0, maxConcurrentTasks: 1, currentActiveTasks: 1 });
  task = await TestingTask.create({ clientId: client._id, targetUrl: 'https://example.com', method: 'GET',
    serviceType: 'BROWSER_PAGE_INSPECT', targetRegion: 'P12A', executionLimit: 1, estimatedCost: 10,
    status: 'running', assignedNodeId: node._id,
    browserPageInspect: { viewport: { width: 1365, height: 768, deviceScaleFactor: 1 },
      pageLoadTimeoutMs: 15000, maxTextBytes: 32768, captureScreenshot: false } });
  const debit = () => runTransaction(session => deductCredits({ userId: client._id, taskId: task._id,
    amount: task.estimatedCost, description: 'Browser inspection test debit',
    idempotencyKey: `task-submission:${task._id}`, session }));
  await debit();
  await debit();
  route = (await createRoutingSession({ taskId: task._id, clientId: client._id, nodeId: node._id })).session;
  await RoutingSession.updateOne({ _id: route._id }, { status: 'active' });
  await TaskSession.create({ taskId: task._id, clientId: client._id, nodeId: node._id,
    sessionToken: `p12a-${suffix}`, status: 'running' });
});

afterAll(async () => {
  if (task) {
    await TaskResult.deleteMany({ taskId: task._id });
    await TaskSession.deleteMany({ taskId: task._id });
    await RoutingSession.deleteMany({ taskId: task._id });
    await BandwidthUsage.deleteMany({ taskId: task._id });
    await CreditTransaction.deleteMany({ taskId: task._id });
    await TestingTask.deleteOne({ _id: task._id });
  }
  if (node) await NodeDevice.deleteOne({ _id: node._id });
  const userIds = [client?._id, contributor?._id].filter(Boolean);
  await Wallet.deleteMany({ userId: { $in: userIds } });
  await User.deleteMany({ _id: { $in: userIds } });
  await mongoose.disconnect();
});

describe('Phase 12A browser page inspection settlement contract', () => {
  it('persists bounded metadata once and keeps task debit and node reward idempotent', async () => {
    const first = await settleTaskResult(route._id, payload());
    expect(first.settled).toBe(true);
    const duplicate = await settleTaskResult(route._id, payload());
    expect(duplicate.settled).toBe(false);

    const result = await TaskResult.findOne({ taskId: task._id });
    expect(result.browserPageInspect.toObject()).toMatchObject({
      contractVersion: 1,
      finalUrl: 'https://example.com/landing',
      httpStatus: 200,
      pageTitle: 'Example page',
      textContent: 'Example text',
      textSizeBytes: 12,
      screenshotArtifact: null,
      resourceCount: 3,
      sourceNodeId: node._id,
    });
    expect(result.resultData.textContent).toBeUndefined();
    expect(await TaskResult.countDocuments({ taskId: task._id })).toBe(1);
    expect(await CreditTransaction.countDocuments({ taskId: task._id, type: 'debit' })).toBe(1);
    expect(await CreditTransaction.countDocuments({ taskId: task._id, type: 'credit' })).toBe(1);
    expect(await BandwidthUsage.countDocuments({ taskId: task._id })).toBe(1);
  });

  it('persists accessibility structural evidence and localization attributes through task settlement', async () => {
    const suffix = new mongoose.Types.ObjectId();
    const accTask = await TestingTask.create({
      clientId: client._id, targetUrl: 'https://example.com', method: 'GET',
      serviceType: 'accessibility_testing', targetRegion: 'P12A', executionLimit: 1, estimatedCost: 5,
      status: 'running', assignedNodeId: node._id,
    });
    await runTransaction(session => deductCredits({
      userId: client._id, taskId: accTask._id, amount: 5, description: 'Accessibility test debit',
      idempotencyKey: `task-submission:${accTask._id}`, session,
    }));
    const accRoute = (await createRoutingSession({ taskId: accTask._id, clientId: client._id, nodeId: node._id })).session;
    await RoutingSession.updateOne({ _id: accRoute._id }, { status: 'active' });
    await TaskSession.create({ taskId: accTask._id, clientId: client._id, nodeId: node._id, sessionToken: `acc-${suffix}`, status: 'running' });

    try {
      const accRes = await settleTaskResult(accRoute._id, {
        taskId: String(accTask._id),
        routingSessionId: String(accRoute._id),
        targetRegion: 'P12A',
        success: true,
        statusCode: 200,
        latencyMs: 45,
        bandwidthUsedMB: 0.01,
        uploadBandwidthMB: 0,
        successRate: 100,
        resultData: {
          schemaVersion: 2,
          requestedExecutions: 1,
          attemptedExecutions: 1,
          completedExecutions: 1,
          totalDurationMs: 45,
          executions: [{
            execution: 1,
            success: true,
            statusCode: 200,
            latencyMs: 45,
            responseSizeBytes: 512,
            serviceEvidence: {
              httpReachable: true,
              httpSuccess: true,
              hasHtmlLang: true,
              hasDocumentTitle: true,
              hasMainLandmark: false,
              hasViewportMeta: true,
              hasH1Heading: true,
              imageCount: 4,
              imagesMissingAlt: 1,
              metaLanguage: 'en-US',
              textDirection: 'ltr',
              hreflangCount: 2,
            },
          }],
        },
      });
      expect(accRes.settled).toBe(true);
      const saved = await TaskResult.findOne({ taskId: accTask._id }).lean();
      expect(saved.resultData.executions[0].serviceEvidence).toMatchObject({
        hasHtmlLang: true,
        hasDocumentTitle: true,
        hasMainLandmark: false,
        hasViewportMeta: true,
        hasH1Heading: true,
        imageCount: 4,
        imagesMissingAlt: 1,
        metaLanguage: 'en-US',
        textDirection: 'ltr',
        hreflangCount: 2,
      });
    } finally {
      await TaskResult.deleteMany({ taskId: accTask._id });
      await TaskSession.deleteMany({ taskId: accTask._id });
      await RoutingSession.deleteMany({ taskId: accTask._id });
      await BandwidthUsage.deleteMany({ taskId: accTask._id });
      await CreditTransaction.deleteMany({ taskId: accTask._id });
      await TestingTask.deleteOne({ _id: accTask._id });
    }
  });

  it('persists structured 7-section pageInspection, wallet categories, typed CSV columns, and cheerio CSS extraction', async () => {
    const html = `<!doctype html><html lang="en"><head><title>Spec Store</title>
      <meta name="description" content="Trusted electronics catalog" />
      <link rel="canonical" href="https://example.com/catalog" />
      <meta property="og:title" content="Spec Store OG" />
      </head><body>
      <header><nav><a href="/deals">Deals</a><a href="https://partner.example.org/out">Partner</a></nav></header>
      <main><h1>Catalog Heading</h1><p>High quality laptops in stock.</p>
      <div class="product-card"><span class="price-box" data-role="main">PKR 125,000</span></div>
      <img src="/hero.png" alt="Hero image" width="800" height="400" />
      <ul><li>Fast shipping</li><li>1 year warranty</li></ul></main></body></html>`;

    const extracted = extractStructuredPageInspection({
      rawInspection: {
        htmlSnapshot: html,
        contentType: 'text/html; charset=utf-8',
        responseHeaders: { 'content-type': 'text/html', server: 'nginx' },
        redirectHistory: [{ from: 'http://example.com/catalog', url: 'https://example.com/catalog', statusCode: 301 }],
        blockedResources: ['https://tracker.example.net/pixel.js'],
      },
      finalUrl: 'https://example.com/catalog',
      httpStatus: 200,
      pageTitle: 'Spec Store',
      textContent: 'Catalog Heading High quality laptops in stock.',
      resourceCount: 5,
      blockedResourceCount: 1,
      transferredBytes: 4096,
      ttfbMs: 22,
      pageLoadTimeMs: 95,
      totalTimeMs: 110,
      targetRegion: 'P12A',
      nodeId: node._id,
    });
    expect(extracted.overview.pageTitle).toBe('Spec Store');
    expect(extracted.overview.wordCount).toBeGreaterThan(0);
    expect(extracted.content.headings.length).toBe(1);
    expect(extracted.seo.metaDescription).toBe('Trusted electronics catalog');
    expect(extracted.seo.openGraph['og:title']).toBe('Spec Store OG');
    expect(extracted.structure.totalLinks).toBe(2);
    expect(extracted.content.images.length).toBe(1);
    expect(extracted.technical.redirectHistory.length).toBe(1);
    expect(extracted.technical.responseHeaders.server).toBe('nginx');

    const suffix = new mongoose.Types.ObjectId();
    const richTask = await TestingTask.create({
      clientId: client._id, targetUrl: 'https://example.com/catalog', method: 'GET',
      serviceType: 'BROWSER_PAGE_INSPECT', targetRegion: 'P12A', executionLimit: 1, estimatedCost: 8,
      status: 'running', assignedNodeId: node._id,
      browserPageInspect: { viewport: { width: 1365, height: 768, deviceScaleFactor: 1 }, captureScreenshot: false },
    });
    await runTransaction(session => deductCredits({
      userId: client._id, taskId: richTask._id, category: 'task_charge', amount: 8,
      description: 'Rich inspect debit', idempotencyKey: `task-submission:${richTask._id}`, session,
    }));
    const richRoute = (await createRoutingSession({ taskId: richTask._id, clientId: client._id, nodeId: node._id })).session;
    await RoutingSession.updateOne({ _id: richRoute._id }, { status: 'active' });
    await TaskSession.create({ taskId: richTask._id, clientId: client._id, nodeId: node._id, sessionToken: `rich-${suffix}`, status: 'running' });

    try {
      const settled = await settleTaskResult(richRoute._id, {
        contractVersion: 1,
        serviceType: 'BROWSER_PAGE_INSPECT',
        taskId: String(richTask._id),
        routingSessionId: String(richRoute._id),
        nodeId: String(node._id),
        targetRegion: 'P12A',
        executedAt: new Date().toISOString(),
        success: true,
        successRate: 100,
        statusCode: 200,
        latencyMs: 110,
        bandwidthUsedMB: 0.03,
        uploadBandwidthMB: 0,
        packetLoss: null,
        resultData: {
          schemaVersion: 1,
          finalUrl: 'https://example.com/catalog',
          httpStatus: 200,
          pageTitle: 'Spec Store',
          viewport: { width: 1365, height: 768, deviceScaleFactor: 1 },
          textContent: 'Catalog Heading High quality laptops in stock.',
          textSizeBytes: 46,
          screenshotArtifact: null,
          resourceCount: 5,
          blockedResourceCount: 1,
          transferredBytes: 4096,
          ttfbMs: 22,
          pageLoadTimeMs: 95,
          totalTimeMs: 110,
          pageInspection: {
            htmlSnapshot: html,
            contentType: 'text/html; charset=utf-8',
            responseHeaders: { 'content-type': 'text/html', server: 'nginx' },
            redirectHistory: [{ from: 'https://example.com', url: 'https://example.com/catalog', statusCode: 301 }],
            blockedResources: ['https://tracker.example.net/pixel.js'],
          },
          error: null,
        },
      });
      expect(settled.settled).toBe(true);
      const savedRes = await TaskResult.findOne({ taskId: richTask._id }).lean();
      expect(savedRes.browserPageInspect.pageInspection.seo.canonicalUrl).toBe('https://example.com/catalog');

      const txDebit = await CreditTransaction.findOne({ taskId: richTask._id, type: 'debit' }).lean();
      const txReward = await CreditTransaction.findOne({ taskId: richTask._id, type: 'credit' }).lean();
      expect(txDebit.category).toBe('task_charge');
      expect(txReward.category).toBe('node_reward');

      let csvStatus = 0;
      let csvBody = '';
      const mockRes = {
        setHeader: () => {},
        status: (code) => { csvStatus = code; return mockRes; },
        send: (body) => { csvBody = body; return mockRes; },
        json: (obj) => { csvBody = JSON.stringify(obj); return mockRes; },
      };
      await downloadTaskReport({ params: { id: String(richTask._id) }, user: client }, mockRes);
      expect(csvStatus).toBe(200);
      expect(csvBody).toContain('typedPageTitle');
      expect(csvBody).toContain('Spec Store');
      expect(csvBody).toContain('https://example.com/catalog');

      // Cheerio full selector extraction
      if (typeof querySimpleCssValue === 'function') {
        expect(querySimpleCssValue(html, '.product-card > span.price-box[data-role="main"]')).toContain('125,000');
      }
    } finally {
      await TaskResult.deleteMany({ taskId: richTask._id });
      await TaskSession.deleteMany({ taskId: richTask._id });
      await RoutingSession.deleteMany({ taskId: richTask._id });
      await BandwidthUsage.deleteMany({ taskId: richTask._id });
      await CreditTransaction.deleteMany({ taskId: richTask._id });
      await TestingTask.deleteOne({ _id: richTask._id });
    }
  });
});
