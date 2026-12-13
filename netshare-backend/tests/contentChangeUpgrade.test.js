import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  ccmEnabled: true,
  pdfEnabled: true,
  targetCheck: vi.fn(),
  price: vi.fn(),
}));

vi.mock('../config/env.js', async (importOriginal) => {
  const actual = await importOriginal();
  const config = { ...actual.default };
  Object.defineProperty(config, 'contentChangeMonitorEnabled', { get: () => mocks.ccmEnabled });
  Object.defineProperty(config, 'publicDataFetchEnabled', { get: () => mocks.pdfEnabled });
  return { ...actual, default: config };
});
vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: mocks.targetCheck,
  validateRedirect: vi.fn(),
  validateTaskExecutionTarget: vi.fn(),
}));
vi.mock('../services/pricingService.js', () => ({
  estimateTaskPrice: mocks.price,
  PRICING_VERSION: 'test-upgrade',
}));

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import CreditTransaction from '../models/CreditTransaction.js';
import Notification from '../models/Notification.js';
import ContentChangeProject from '../models/ContentChangeProject.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import contentChangeMonitorRoutes from '../routes/contentChangeMonitorRoutes.js';
import generateToken from '../utils/generateToken.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { PUBLIC_DATA_FETCH, PUBLIC_DATA_FETCH_VERSION } from '../services/publicDataFetchService.js';
import {
  normalizeComparableText,
  classifyContentChange,
  createContentChangeMonitor,
  scheduleNextContentChangeRun,
  getContentChangeMonitor,
  recoverStaleContentChangeRuns,
} from '../services/contentChangeMonitorService.js';

const app = express();
app.use(express.json());
app.use('/api/content-change-monitors', contentChangeMonitorRoutes);

let contexts = [];
const setupContext = async ({ balance = 500 } = {}) => {
  const suffix = new mongoose.Types.ObjectId();
  const [client, otherClient, nodeUser] = await User.create([
    { name: 'CCM Upgrade Client', email: `ccmu_c_${suffix}@test.io`, password: 'fixture', role: 'platform_client', status: 'active', isVerified: true },
    { name: 'CCM Other Client', email: `ccmu_o_${suffix}@test.io`, password: 'fixture', role: 'platform_client', status: 'active', isVerified: true },
    { name: 'CCM Node Owner', email: `ccmu_n_${suffix}@test.io`, password: 'fixture', role: 'node_participant', status: 'active', isVerified: true },
  ]);
  await Wallet.create([
    { userId: client._id, balance, earnedCredits: 0, spentCredits: 0 },
    { userId: otherClient._id, balance: 200, earnedCredits: 0, spentCredits: 0 },
    { userId: nodeUser._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0, spentCredits: 0 },
  ]);
  const now = Date.now();
  const [node] = await NodeDevice.create([{
    userId: nodeUser._id,
    deviceName: `Edge CCM ${suffix}`,
    deviceId: `ccmu_dev_${suffix}`,
    region: 'Pakistan',
    countryCode: 'PK',
    countryName: 'Pakistan',
    egressVerified: true,
    egressCountryCode: 'PK',
    egressCountryName: 'Pakistan',
    egressDetectionMethod: 'backend_http_egress',
    egressDetectedAt: new Date(now - 1000),
    egressExpiresAt: new Date(now + 600000),
    geoConfidence: 'high',
    status: 'active',
    healthScore: 0.95,
    bandwidthLimitMB: 2048,
    usedBandwidthMB: 0,
    maxConcurrentTasks: 5,
    currentActiveTasks: 0,
    lastSeenAt: new Date(now),
    apiKey: `nsk_${suffix}`,
  }]);
  const sock = { id: `sock_ccmu_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
  await connectNode(sock, node);
  const ctx = {
    client,
    otherClient,
    nodeUser,
    node,
    sock,
    clientToken: generateToken(client._id),
    otherToken: generateToken(otherClient._id),
  };
  contexts.push(ctx);
  return ctx;
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  await Promise.all([
    ContentChangeProject.init(),
    ContentChangeMonitor.init(),
    ContentChangeRun.init(),
    TestingTask.init(),
    TaskResult.init(),
    Wallet.init(),
    CreditTransaction.init(),
    User.init(),
    NodeDevice.init(),
    Notification.init(),
  ]);
});

afterEach(async () => {
  mocks.ccmEnabled = true;
  mocks.pdfEnabled = true;
  mocks.targetCheck.mockReset();
  mocks.price.mockReset();
  for (const ctx of contexts) {
    await disconnectNode(ctx.sock, 'test_cleanup');
    const userIds = [ctx.client._id, ctx.otherClient._id, ctx.nodeUser._id];
    const tasks = await TestingTask.find({ clientId: { $in: userIds } }).select('_id').lean();
    const taskIds = tasks.map((t) => t._id);
    await Promise.all([
      ContentChangeRun.deleteMany({ clientId: { $in: userIds } }),
      ContentChangeMonitor.deleteMany({ clientId: { $in: userIds } }),
      ContentChangeProject.deleteMany({ clientId: { $in: userIds } }),
      TaskResult.deleteMany({ taskId: { $in: taskIds } }),
      TaskSession.deleteMany({ taskId: { $in: taskIds } }),
      RoutingSession.deleteMany({ taskId: { $in: taskIds } }),
      BandwidthUsage.deleteMany({ taskId: { $in: taskIds } }),
      TestingTask.deleteMany({ _id: { $in: taskIds } }),
      Notification.deleteMany({ userId: { $in: userIds } }),
      CreditTransaction.deleteMany({ userId: { $in: userIds } }),
      Wallet.deleteMany({ userId: { $in: userIds } }),
      NodeDevice.deleteMany({ _id: ctx.node._id }),
      User.deleteMany({ _id: { $in: userIds } }),
    ]);
  }
  contexts = [];
});

afterAll(async () => {
  await mongoose.disconnect();
});

async function executePublicFetchSettlement({ task, node, clientId, html, httpStatus = 200, error = null }) {
  await TestingTask.updateOne({ _id: task._id }, { $set: { status: 'running', assignedNodeId: node._id } });
  await NodeDevice.updateOne({ _id: node._id }, { $set: { currentActiveTasks: 1 } });
  const { session: route } = await createRoutingSession({ taskId: task._id, nodeId: node._id, clientId });
  const nowIso = new Date().toISOString();
  const isOk = httpStatus >= 200 && httpStatus < 300 && !error;
  return settleTaskResult(route._id, {
    contractVersion: PUBLIC_DATA_FETCH_VERSION,
    serviceType: PUBLIC_DATA_FETCH,
    taskId: String(task._id),
    routingSessionId: String(route._id),
    nodeId: String(node._id),
    executedAt: nowIso,
    success: isOk,
    successRate: isOk ? 100 : 0,
    statusCode: httpStatus,
    latencyMs: 95,
    bandwidthUsedMB: 0.02,
    targetRegion: 'Pakistan',
    resultData: {
      schemaVersion: PUBLIC_DATA_FETCH_VERSION,
      finalUrl: task.targetUrl,
      httpStatus,
      contentType: isOk ? 'text/html; charset=utf-8' : null,
      responseSizeBytes: isOk ? Buffer.byteLength(html || '', 'utf8') : 0,
      content: isOk ? (html || '') : null,
      ttfbMs: 35,
      totalTimeMs: 95,
      error: isOk ? null : (error || `HTTP ${httpStatus}`),
    },
  });
}

describe('Content Change Intelligence Upgrade', () => {
  it('filters tracking/ad/session noise while detecting real price & keyword changes in selected sections', () => {
    const html1 = `
      <html><body>
        <nav><a href="/home?utm_source=abc">Home</a></nav>
        <div class="ad-banner" data-session="sess_111">Sponsored Promo 111</div>
        <section id="pricing">
          <h2>Pro Plan</h2>
          <p>Current price: $199.00 per year</p>
          <p>Status: In Stock</p>
        </section>
        <footer>Updated 2026-12-01T10:00:00Z nonce-998877</footer>
      </body></html>
    `;
    const htmlNoisyOnly = `
      <html><body>
        <nav><a href="/home?utm_source=xyz&fbclid=999">Home</a></nav>
        <div class="ad-banner" data-session="sess_222">Sponsored Promo 222</div>
        <section id="pricing">
          <h2>Pro Plan</h2>
          <p>Current price: $199.00 per year</p>
          <p>Status: In Stock</p>
        </section>
        <footer>Updated 2026-12-11T12:34:56Z nonce-112233</footer>
      </body></html>
    `;
    const htmlRealChange = `
      <html><body>
        <nav><a href="/home?utm_source=xyz">Home</a></nav>
        <section id="pricing">
          <h2>Pro Plan</h2>
          <p>Current price: $149.00 per year (Holiday discount)</p>
          <p>Status: Limited Availability</p>
        </section>
      </body></html>
    `;

    const norm1 = normalizeComparableText(html1, { sectionSelector: '#pricing' });
    const normNoisy = normalizeComparableText(htmlNoisyOnly, { sectionSelector: '#pricing' });
    expect(norm1).toBe(normNoisy);
    expect(norm1).toContain('$199.00');

    const classified = classifyContentChange(html1, htmlRealChange, 'Track competitor pricing drops', {
      sectionSelector: '#pricing',
      objectiveCategory: 'competitor_pricing',
      watchKeywords: ['holiday discount', 'limited'],
    });
    expect(classified.addedCount).toBeGreaterThan(0);
    expect(classified.priceDelta).not.toBeNull();
    expect(classified.priceDelta.fromAmount).toBe(199);
    expect(classified.priceDelta.toAmount).toBe(149);
    expect(classified.priceDelta.percentChange).toBeCloseTo(-25.13, 1);
    expect(classified.matchedKeywords).toContain('holiday discount');
    expect(classified.diffHunks.length).toBeGreaterThan(0);
    expect(classified.headline).toMatch(/199|149|Pricing/i);
  });

  it('settles baseline, ignores noise-only jitter, alerts once on meaningful change, preserves baseline on failure, and exports reports', async () => {
    mocks.targetCheck.mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
    mocks.price.mockResolvedValue({ quote: { totalCredits: 10, perExecutionCredits: 10, version: 'test' } });
    const ctx = await setupContext({ balance: 300 });

    const { monitor } = await createContentChangeMonitor({
      clientId: ctx.client._id,
      input: {
        name: 'Pricing Page Watch',
        targetUrl: 'https://example.com/pricing',
        targetRegion: 'Pakistan',
        objectiveCategory: 'competitor_pricing',
        sectionSelector: '#pricing',
        sensitivity: 'medium',
        watchKeywords: ['limited time', 'discount'],
        intervalMinutes: 5,
        maxRuns: 5,
        creditBudget: 50,
      },
      idempotencyKey: 'ccmu-lifecycle-01',
    });

    // Run 1: baseline creation (must NOT emit change notification)
    const run1 = await scheduleNextContentChangeRun(monitor._id, new Date());
    await executePublicFetchSettlement({
      task: run1.task,
      node: ctx.node,
      clientId: ctx.client._id,
      html: '<html><body><div id="pricing"><p>Pro Plan $100</p></div></body></html>',
    });
    let details = await getContentChangeMonitor({ monitorId: monitor._id, clientId: ctx.client._id });
    expect(details.runs[0].status).toBe('first_observation');
    expect(details.monitor.totalChanges).toBe(0);
    expect(await Notification.countDocuments({ userId: ctx.client._id, relatedType: 'content_change_monitor' })).toBe(0);

    // Run 2: noisy attribute/timestamp change outside section -> settled as no_change
    await ContentChangeMonitor.updateOne({ _id: monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const run2 = await scheduleNextContentChangeRun(monitor._id, new Date());
    await executePublicFetchSettlement({
      task: run2.task,
      node: ctx.node,
      clientId: ctx.client._id,
      html: '<html><body data-csrf="abc123"><div id="pricing"><p>Pro Plan $100</p></div><span>2026-12-11T09:00:00Z</span></body></html>',
    });
    details = await getContentChangeMonitor({ monitorId: monitor._id, clientId: ctx.client._id });
    expect(details.runs[0].status).toBe('no_change');
    expect(details.monitor.totalChanges).toBe(0);

    // Run 3: real price change -> 1 deduplicated notification + priceDelta + diffHunks
    await ContentChangeMonitor.updateOne({ _id: monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const run3 = await scheduleNextContentChangeRun(monitor._id, new Date());
    await executePublicFetchSettlement({
      task: run3.task,
      node: ctx.node,
      clientId: ctx.client._id,
      html: '<html><body><div id="pricing"><p>Pro Plan $80 Limited time discount</p></div></body></html>',
    });
    details = await getContentChangeMonitor({ monitorId: monitor._id, clientId: ctx.client._id });
    expect(details.runs[0].status).toBe('changed');
    expect(details.runs[0].priceDelta?.fromAmount).toBe(100);
    expect(details.runs[0].priceDelta?.toAmount).toBe(80);
    expect(details.runs[0].diffHunks?.length).toBeGreaterThan(0);
    const notifsAfterChange = await Notification.find({ userId: ctx.client._id, relatedType: 'content_change_monitor' }).lean();
    expect(notifsAfterChange).toHaveLength(1);

    // Run 4: failed HTTP 500 fetch -> does NOT overwrite baseline or trigger false change alert
    await ContentChangeMonitor.updateOne({ _id: monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const run4 = await scheduleNextContentChangeRun(monitor._id, new Date());
    await executePublicFetchSettlement({
      task: run4.task,
      node: ctx.node,
      clientId: ctx.client._id,
      httpStatus: 503,
      html: '<html><body>Service Unavailable</body></html>',
      error: 'Upstream 503',
    });
    details = await getContentChangeMonitor({ monitorId: monitor._id, clientId: ctx.client._id });
    expect(details.monitor.totalChanges).toBe(1);
    expect(details.monitor.changeStatus).toBe('changed');
    expect(details.monitor.lastContentPreview).toContain('Pro Plan $80');

    // Exports work cleanly in PDF, HTML, CSV, JSON
    for (const fmt of ['json', 'csv', 'html', 'pdf']) {
      const expRes = await request(app)
        .get(`/api/content-change-monitors/${monitor._id}/report?format=${fmt}`)
        .auth(ctx.clientToken, { type: 'bearer' });
      expect(expRes.status).toBe(200);
    }
    // Cross-user isolation enforced
    const otherRes = await request(app)
      .get(`/api/content-change-monitors/${monitor._id}`)
      .auth(ctx.otherToken, { type: 'bearer' });
    expect(otherRes.status).toBe(404);
  });

  it('creates multi-page projects, supports Check Now, alert updates, stale run recovery, and archive refund', async () => {
    mocks.targetCheck.mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
    mocks.price.mockResolvedValue({ quote: { totalCredits: 10, perExecutionCredits: 10, version: 'test' } });
    const ctx = await setupContext({ balance: 400 });

    const createProj = await request(app)
      .post('/api/content-change-monitors/projects')
      .auth(ctx.clientToken, { type: 'bearer' })
      .set('Idempotency-Key', 'ccm-proj-test-01')
      .send({
        name: 'SaaS Docs & Pricing',
        targetUrls: ['https://example.com/pricing', 'https://example.com/docs'],
        targetRegions: ['Pakistan'],
        objectiveCategory: 'documentation_updates',
        sensitivity: 'medium',
        intervalMinutes: 15,
        maxRunsPerMonitor: 3,
        creditLimit: 60,
      });
    expect(createProj.status).toBe(201);
    expect(createProj.body.monitors).toHaveLength(2);
    expect((await Wallet.findOne({ userId: ctx.client._id })).balance).toBe(340);

    const monId = createProj.body.monitors[0]._id;
    const alertUpd = await request(app)
      .put(`/api/content-change-monitors/${monId}/alerts`)
      .auth(ctx.clientToken, { type: 'bearer' })
      .send({ alertPreferences: { emailEnabled: false, cooldownMinutes: 30 } });
    expect(alertUpd.status).toBe(200);
    expect(alertUpd.body.monitor.alertPreferences.emailEnabled).toBe(false);

    const checkNowRes = await request(app)
      .post(`/api/content-change-monitors/${monId}/check-now`)
      .auth(ctx.clientToken, { type: 'bearer' });
    expect(checkNowRes.status).toBe(202);
    expect(checkNowRes.body.triggered).toBe(true);

    // Simulate orphaned queued run whose task ended -> stale recovery returns in-flight credits
    const queuedTaskId = checkNowRes.body.run.taskId;
    await TestingTask.updateOne({ _id: queuedTaskId }, { $set: { status: 'failed' } });
    const recovered = await recoverStaleContentChangeRuns(new Date());
    expect(recovered).toBe(1);

    const archRes = await request(app)
      .delete(`/api/content-change-monitors/projects/${createProj.body.project._id}`)
      .auth(ctx.clientToken, { type: 'bearer' });
    expect(archRes.status).toBe(200);
    expect(archRes.body.archived).toBe(true);
    expect((await Wallet.findOne({ userId: ctx.client._id })).balance).toBe(400);
  });
});
