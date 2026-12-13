import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({ sslEnabled: true, target: vi.fn(), price: vi.fn() }));
vi.mock('../config/env.js', async importOriginal => {
  const actual = await importOriginal();
  const config = { ...actual.default };
  Object.defineProperty(config, 'sslCertificateMonitorEnabled', { get: () => mocks.sslEnabled });
  return { ...actual, default: config };
});
vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: mocks.target,
  validateRedirect: vi.fn(),
  validateTaskExecutionTarget: vi.fn(),
}));
vi.mock('../services/pricingService.js', () => ({ estimateTaskPrice: mocks.price, PRICING_VERSION: 'test' }));

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import TestingTask from '../models/TestingTask.js';
import NodeDevice from '../models/NodeDevice.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import CreditTransaction from '../models/CreditTransaction.js';
import Notification from '../models/Notification.js';
import AdminLog from '../models/AdminLog.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';
import MarketplaceProduct from '../models/MarketplaceProduct.js';
import MarketplaceOrder from '../models/MarketplaceOrder.js';
import sslCertificateMonitorRoutes from '../routes/sslCertificateMonitorRoutes.js';
import adminRoutes from '../routes/adminRoutes.js';
import taskRoutes from '../routes/taskRoutes.js';
import { confirmPaidOrderTransaction } from '../services/safepayCheckoutService.js';
import generateToken from '../utils/generateToken.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { SSL_CERTIFICATE_CHECK, SSL_CERTIFICATE_CHECK_VERSION, validateSslCheckSubmission } from '../services/sslCheckService.js';
import {
  createSslCertificateMonitor,
  scheduleNextSslCertificateRun,
  failSslCertificateRun,
  pauseSslCertificateMonitor,
  resumeSslCertificateMonitor,
  cancelSslCertificateMonitor,
  getSslCertificateMonitor,
  getSslCertificateHistory,
} from '../services/sslCertificateMonitorService.js';
import { runSslCertificateSchedulerTick } from '../services/sslCertificateScheduler.js';

const app = express();
app.use(express.json());
app.use('/api/ssl-monitors', sslCertificateMonitorRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/admin', adminRoutes);

const baseInput = (overrides = {}) => ({
  targetUrl: 'https://example.com',
  targetRegion: 'Pakistan',
  warningDays: 30,
  intervalMinutes: 15,
  maxRuns: 3,
  creditBudget: 30,
  ...overrides,
});

const fingerprintA = 'a'.repeat(64);
const fingerprintB = 'b'.repeat(64);

let contexts = [];
const setupContext = async ({ balance = 200 } = {}) => {
  const suffix = new mongoose.Types.ObjectId();
  const [client, otherClient, admin, nodeUser] = await User.create([
    { name: 'SSL Client', email: `ssl_c_${suffix}@test.io`, password: 'fixture', role: 'platform_client', status: 'active', isVerified: true },
    { name: 'Other Client', email: `ssl_o_${suffix}@test.io`, password: 'fixture', role: 'platform_client', status: 'active', isVerified: true },
    { name: 'Admin User', email: `ssl_a_${suffix}@test.io`, password: 'fixture', role: 'admin', status: 'active', isVerified: true },
    { name: 'SSL Node Owner', email: `ssl_n_${suffix}@test.io`, password: 'fixture', role: 'node_participant', status: 'active', isVerified: true },
  ]);
  await Wallet.create([
    { userId: client._id, balance, earnedCredits: 0, spentCredits: 0 },
    { userId: otherClient._id, balance: 200, earnedCredits: 0, spentCredits: 0 },
    { userId: nodeUser._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0, spentCredits: 0 },
  ]);
  const now = Date.now();
  const [node] = await NodeDevice.create([{
    userId: nodeUser._id,
    deviceName: `Edge Worker SSL ${suffix}`,
    deviceId: `ssl_dev_${suffix}`,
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
  const sock = { id: `sock_ssl_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
  await connectNode(sock, node);
  const ctx = {
    client, otherClient, admin, nodeUser, node, sock,
    clientToken: generateToken(client._id),
    otherToken: generateToken(otherClient._id),
    adminToken: generateToken(admin._id),
    monitorIds: [],
  };
  contexts.push(ctx);
  return ctx;
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  await Promise.all([
    SslCertificateMonitor.init(), SslCertificateRun.init(), TestingTask.init(),
    TaskResult.init(), Wallet.init(), CreditTransaction.init(), User.init(), NodeDevice.init(),
  ]);
});

afterEach(async () => {
  mocks.sslEnabled = true;
  mocks.target.mockReset();
  mocks.price.mockReset();
  for (const ctx of contexts) {
    await disconnectNode(ctx.sock, 'test_cleanup');
    const userIds = [ctx.client._id, ctx.otherClient._id, ctx.admin._id, ctx.nodeUser._id];
    const tasks = await TestingTask.find({ clientId: { $in: userIds } }).select('_id').lean();
    const taskIds = tasks.map(t => t._id);
    await Promise.all([
      SslCertificateRun.deleteMany({ clientId: { $in: userIds } }),
      SslCertificateMonitor.deleteMany({ clientId: { $in: userIds } }),
      TaskResult.deleteMany({ taskId: { $in: taskIds } }),
      TaskSession.deleteMany({ taskId: { $in: taskIds } }),
      RoutingSession.deleteMany({ taskId: { $in: taskIds } }),
      BandwidthUsage.deleteMany({ taskId: { $in: taskIds } }),
      TestingTask.deleteMany({ _id: { $in: taskIds } }),
      Notification.deleteMany({ userId: { $in: userIds } }),
      AdminLog.deleteMany({ adminId: { $in: userIds } }),
      MarketplaceOrder.deleteMany({ userId: { $in: userIds } }),
      MarketplaceProduct.deleteMany({ _id: { $in: ctx.productIds || [] } }),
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

describe('SSL Certificate & TLS Health Monitoring', () => {
  it('validates HTTPS port 443 URLs, warningDays bounds, and standalone submission envelope', async () => {
    mocks.target.mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
    mocks.price.mockResolvedValue({ quote: { totalCredits: 10, perExecutionCredits: 10, version: 'test' } });
    const ctx = await setupContext();

    await expect(createSslCertificateMonitor({
      clientId: ctx.client._id,
      input: baseInput({ targetUrl: 'http://example.com' }),
      idempotencyKey: 'ssl-test-key-0001',
    })).rejects.toThrow(/HTTPS/i);

    await expect(createSslCertificateMonitor({
      clientId: ctx.client._id,
      input: baseInput({ warningDays: 120 }),
      idempotencyKey: 'ssl-test-key-0002',
    })).rejects.toThrow(/warning threshold/i);

    expect(() => validateSslCheckSubmission({
      targetUrl: 'https://example.com',
      serviceType: SSL_CERTIFICATE_CHECK,
      targetRegion: 'Pakistan',
      executionLimit: 2,
    })).toThrow(/one HTTPS execution/i);
  });

  it('creates monitor idempotently, reserves budget once, and settles valid + expiring + changed + untrusted certs via settleTaskResult', async () => {
    mocks.target.mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
    mocks.price.mockResolvedValue({ quote: { totalCredits: 10, perExecutionCredits: 10, version: 'test' } });
    const ctx = await setupContext({ balance: 100 });

    const created = await createSslCertificateMonitor({
      clientId: ctx.client._id,
      input: baseInput({ maxRuns: 4, creditBudget: 40, warningDays: 14 }),
      idempotencyKey: 'ssl-create-idem-01',
    });
    const dup = await createSslCertificateMonitor({
      clientId: ctx.client._id,
      input: baseInput({ maxRuns: 4, creditBudget: 40, warningDays: 14 }),
      idempotencyKey: 'ssl-create-idem-01',
    });
    expect(String(dup.monitor._id)).toBe(String(created.monitor._id));
    expect((await Wallet.findOne({ userId: ctx.client._id })).balance).toBe(60);

    // Run 1: valid certificate (60 days left, trusted: true)
    const run1 = await scheduleNextSslCertificateRun(created.monitor._id, new Date());
    expect(run1).not.toBeNull();
    await TestingTask.updateOne({ _id: run1.task._id }, { $set: { status: 'running', assignedNodeId: ctx.node._id } });
    await NodeDevice.updateOne({ _id: ctx.node._id }, { $set: { currentActiveTasks: 1 } });
    const { session: route1 } = await createRoutingSession({ taskId: run1.task._id, nodeId: ctx.node._id, clientId: ctx.client._id });
    const now1 = new Date();
    const validTo1 = new Date(now1.getTime() + 60 * 86400000);
    await settleTaskResult(route1._id, {
      contractVersion: SSL_CERTIFICATE_CHECK_VERSION,
      serviceType: SSL_CERTIFICATE_CHECK,
      taskId: String(run1.task._id),
      routingSessionId: String(route1._id),
      nodeId: String(ctx.node._id),
      executedAt: now1.toISOString(),
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 140,
      bandwidthUsedMB: 0.01,
      uploadBandwidthMB: 0.005,
      targetRegion: 'Pakistan',
      resultData: {
        schemaVersion: SSL_CERTIFICATE_CHECK_VERSION,
        finalUrl: 'https://example.com/',
        hostname: 'example.com',
        port: 443,
        trusted: true,
        trustError: null,
        subject: 'CN=example.com',
        issuer: 'CN=DigiCert Global G2 TLS RSA SHA256 2020 CA1',
        fingerprintSha256: fingerprintA,
        validFrom: new Date(now1.getTime() - 30 * 86400000).toISOString(),
        validTo: validTo1.toISOString(),
        daysRemaining: 60,
        tlsProtocol: 'TLSv1.3',
        tlsHandshakeMs: 92,
        totalTimeMs: 140,
        error: null,
      },
    });

    let details = await getSslCertificateMonitor({ monitorId: created.monitor._id, clientId: ctx.client._id });
    expect(details.monitor.lastCertificateStatus).toBe('valid');
    expect(details.monitor.lastFingerprintSha256).toBe(fingerprintA);
    expect(details.monitor.spentCredits).toBe(10);
    expect((await Wallet.findOne({ userId: ctx.nodeUser._id })).withdrawableCredits).toBeGreaterThan(0);

    // Run 2: rotated fingerprint + expiring soon (7 days <= 14)
    await SslCertificateMonitor.updateOne({ _id: created.monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const run2 = await scheduleNextSslCertificateRun(created.monitor._id, new Date());
    await TestingTask.updateOne({ _id: run2.task._id }, { $set: { status: 'running', assignedNodeId: ctx.node._id } });
    await NodeDevice.updateOne({ _id: ctx.node._id }, { $set: { currentActiveTasks: 1 } });
    const { session: route2 } = await createRoutingSession({ taskId: run2.task._id, nodeId: ctx.node._id, clientId: ctx.client._id });
    const now2 = new Date();
    await settleTaskResult(route2._id, {
      contractVersion: SSL_CERTIFICATE_CHECK_VERSION,
      serviceType: SSL_CERTIFICATE_CHECK,
      taskId: String(run2.task._id),
      routingSessionId: String(route2._id),
      nodeId: String(ctx.node._id),
      executedAt: now2.toISOString(),
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 110,
      bandwidthUsedMB: 0.01,
      targetRegion: 'Pakistan',
      resultData: {
        schemaVersion: SSL_CERTIFICATE_CHECK_VERSION,
        finalUrl: 'https://example.com/',
        hostname: 'example.com',
        port: 443,
        trusted: true,
        trustError: null,
        subject: 'CN=example.com',
        issuer: 'CN=Let\'s Encrypt R3',
        fingerprintSha256: fingerprintB,
        validFrom: new Date(now2.getTime() - 80 * 86400000).toISOString(),
        validTo: new Date(now2.getTime() + 7 * 86400000).toISOString(),
        daysRemaining: 7,
        tlsProtocol: 'TLSv1.3',
        tlsHandshakeMs: 75,
        totalTimeMs: 110,
        error: null,
      },
    });

    // Run 3: untrusted expired cert observation (statusCode: 0 allowed for completed SSL audit)
    await SslCertificateMonitor.updateOne({ _id: created.monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const run3 = await scheduleNextSslCertificateRun(created.monitor._id, new Date());
    await TestingTask.updateOne({ _id: run3.task._id }, { $set: { status: 'running', assignedNodeId: ctx.node._id } });
    await NodeDevice.updateOne({ _id: ctx.node._id }, { $set: { currentActiveTasks: 1 } });
    const { session: route3 } = await createRoutingSession({ taskId: run3.task._id, nodeId: ctx.node._id, clientId: ctx.client._id });
    const now3 = new Date();
    await settleTaskResult(route3._id, {
      contractVersion: SSL_CERTIFICATE_CHECK_VERSION,
      serviceType: SSL_CERTIFICATE_CHECK,
      taskId: String(run3.task._id),
      routingSessionId: String(route3._id),
      nodeId: String(ctx.node._id),
      executedAt: now3.toISOString(),
      success: true,
      successRate: 100,
      statusCode: 0,
      latencyMs: 95,
      bandwidthUsedMB: 0.01,
      targetRegion: 'Pakistan',
      resultData: {
        schemaVersion: SSL_CERTIFICATE_CHECK_VERSION,
        finalUrl: 'https://example.com/',
        hostname: 'example.com',
        port: 443,
        trusted: false,
        trustError: 'Certificate expired',
        subject: 'CN=example.com',
        issuer: 'CN=Let\'s Encrypt R3',
        fingerprintSha256: fingerprintB,
        validFrom: new Date(now3.getTime() - 95 * 86400000).toISOString(),
        validTo: new Date(now3.getTime() - 5 * 86400000).toISOString(),
        daysRemaining: -5,
        tlsProtocol: 'TLS',
        tlsHandshakeMs: 65,
        totalTimeMs: 95,
        error: null,
      },
    });

    details = await getSslCertificateMonitor({ monitorId: created.monitor._id, clientId: ctx.client._id });
    expect(details.monitor.lastCertificateStatus).toBe('expired');
    expect(details.monitor.certificateChanged).toBe(true);
    expect(details.monitor.spentCredits).toBe(30);
    expect(details.monitor.warningRuns).toBe(2);
    expect(details.summary.untrustedOrExpiredChecks).toBe(1);
    expect(details.summary.fingerprintChanges).toBe(1);
    const sslNotifs = await Notification.find({ userId: ctx.client._id, relatedType: 'ssl_monitor', relatedId: created.monitor._id }).lean();
    expect(sslNotifs.some(n => n.title === 'SSL Certificate Expiring Soon')).toBe(true);
    expect(sslNotifs.some(n => n.title === 'SSL Certificate Expired')).toBe(true);

    // Cancel remaining budget (10 credits unspent) and verify atomic refund
    const cancelled = await cancelSslCertificateMonitor({ monitorId: created.monitor._id, clientId: ctx.client._id });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.monitor.refundedCredits).toBe(10);
    expect((await Wallet.findOne({ userId: ctx.client._id })).balance).toBe(70);
  });

  it('prevents concurrent scheduler runs, releases budget on failed probe, enforces ownership, and supports admin oversight', async () => {
    mocks.target.mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
    mocks.price.mockResolvedValue({ quote: { totalCredits: 10, perExecutionCredits: 10, version: 'test' } });
    const ctx = await setupContext({ balance: 100 });

    const createdRes = await request(app)
      .post('/api/ssl-monitors')
      .auth(ctx.clientToken, { type: 'bearer' })
      .set('Idempotency-Key', 'ssl-api-route-01')
      .send(baseInput({ maxRuns: 2, creditBudget: 20 }));
    expect(createdRes.status).toBe(201);
    const monitorId = createdRes.body.monitor._id;

    // Owner isolation
    expect((await request(app).get(`/api/ssl-monitors/${monitorId}`).auth(ctx.otherToken, { type: 'bearer' })).status).toBe(404);
    expect(await getSslCertificateHistory({ monitorId, clientId: ctx.otherClient._id })).toBeNull();

    // Concurrent scheduler ticks allocate only 1 task
    const [tickA, tickB] = await Promise.all([
      runSslCertificateSchedulerTick(new Date()),
      runSslCertificateSchedulerTick(new Date()),
    ]);
    expect(tickA.scheduled + tickB.scheduled).toBe(1);

    // Transport failure releases reserved in-flight budget cleanly
    const failedTask = await TestingTask.findOne({ sslCertificateMonitorId: monitorId });
    await runTransaction(async session => {
      await failSslCertificateRun({ task: failedTask, reason: 'TUN route disconnected', session });
    });
    const afterFail = await getSslCertificateMonitor({ monitorId, clientId: ctx.client._id });
    expect(afterFail.monitor.failedRuns).toBe(1);
    expect(afterFail.monitor.lastCertificateStatus).toBe('failed');
    expect(afterFail.monitor.availableCredits).toBe(20);
    const failedNotif = await Notification.findOne({ userId: ctx.client._id, relatedType: 'ssl_monitor', relatedId: monitorId, title: 'SSL Check Failed' });
    expect(failedNotif).not.toBeNull();

    // Pause / resume works
    await pauseSslCertificateMonitor({ monitorId, clientId: ctx.client._id });
    await resumeSslCertificateMonitor({ monitorId, clientId: ctx.client._id });

    // Non-admin rejected on admin endpoints; Admin lists, inspects details/ledger, pauses/resumes & cancels with full refund
    expect((await request(app).get('/api/admin/monitors').auth(ctx.clientToken, { type: 'bearer' })).status).toBe(403);
    expect((await request(app).get(`/api/admin/monitors/ssl/${monitorId}`).auth(ctx.clientToken, { type: 'bearer' })).status).toBe(403);
    const adminList = await request(app).get('/api/admin/monitors?kind=ssl').auth(ctx.adminToken, { type: 'bearer' });
    expect(adminList.status).toBe(200);
    expect(adminList.body.monitors.some(m => m._id === monitorId)).toBe(true);

    const adminDetail = await request(app).get(`/api/admin/monitors/ssl/${monitorId}`).auth(ctx.adminToken, { type: 'bearer' });
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.body.monitor._id).toBe(monitorId);
    expect(adminDetail.body.runs.length).toBeGreaterThanOrEqual(1);
    expect(adminDetail.body.tasks.length).toBeGreaterThanOrEqual(1);
    expect(adminDetail.body.transactions.length).toBeGreaterThanOrEqual(1);

    const adminPause = await request(app).put(`/api/admin/monitors/ssl/${monitorId}/pause`).auth(ctx.adminToken, { type: 'bearer' });
    expect(adminPause.status).toBe(200);
    expect(adminPause.body.monitor.status).toBe('paused');
    const adminResume = await request(app).put(`/api/admin/monitors/ssl/${monitorId}/resume`).auth(ctx.adminToken, { type: 'bearer' });
    expect(adminResume.status).toBe(200);
    expect(adminResume.body.monitor.status).toBe('active');

    const adminCancel = await request(app)
      .put(`/api/admin/monitors/ssl/${monitorId}/cancel`)
      .auth(ctx.adminToken, { type: 'bearer' });
    expect(adminCancel.status).toBe(200);
    expect(adminCancel.body.monitor.status).toBe('cancelled');
    expect((await Wallet.findOne({ userId: ctx.client._id })).balance).toBe(100);

    // Standalone on-demand SSL_CERTIFICATE_CHECK task endpoint + capabilities + service-status
    const capRes = await request(app).get('/api/tasks/capabilities?includeMeta=1').auth(ctx.clientToken, { type: 'bearer' });
    expect(capRes.status).toBe(200);
    expect(capRes.body.sslCertificateMonitorEnabled).toBe(true);
    expect(capRes.body.sslCertificateCheckEnabled).toBe(true);

    const statusRes = await request(app).get('/api/tasks/service-status').auth(ctx.clientToken, { type: 'bearer' });
    expect(statusRes.status, JSON.stringify(statusRes.body)).toBe(200);
    const sslSvc = statusRes.body.services.find(s => s.id === 'SSL_CERTIFICATE_MONITOR');
    expect(sslSvc?.status).toBe('available');

    const prevFlag = process.env.SSL_CERTIFICATE_MONITOR_ENABLED;
    process.env.SSL_CERTIFICATE_MONITOR_ENABLED = 'true';
    try {
      const taskRes = await request(app)
        .post('/api/tasks')
        .auth(ctx.clientToken, { type: 'bearer' })
        .set('Idempotency-Key', 'ssl-standalone-task-01')
        .send({
          targetUrl: 'https://example.com',
          serviceType: 'SSL_CERTIFICATE_CHECK',
          targetRegion: 'Pakistan',
          executionLimit: 1,
        });
      expect(taskRes.status, JSON.stringify(taskRes.body)).toBe(201);
      expect(taskRes.body.task.serviceType).toBe('SSL_CERTIFICATE_CHECK');

      const standaloneId = taskRes.body.task._id;
      await TestingTask.updateOne({ _id: standaloneId }, { $set: { status: 'running', assignedNodeId: ctx.node._id } });
      await NodeDevice.updateOne({ _id: ctx.node._id }, { $set: { currentActiveTasks: 1 } });
      const { session: standaloneRoute } = await createRoutingSession({ taskId: standaloneId, nodeId: ctx.node._id, clientId: ctx.client._id });
      const nowS = new Date();
      await settleTaskResult(standaloneRoute._id, {
        contractVersion: SSL_CERTIFICATE_CHECK_VERSION,
        serviceType: SSL_CERTIFICATE_CHECK,
        taskId: String(standaloneId),
        routingSessionId: String(standaloneRoute._id),
        nodeId: String(ctx.node._id),
        executedAt: nowS.toISOString(),
        success: true,
        successRate: 100,
        statusCode: 200,
        latencyMs: 88,
        bandwidthUsedMB: 0.01,
        targetRegion: 'Pakistan',
        resultData: {
          schemaVersion: SSL_CERTIFICATE_CHECK_VERSION,
          finalUrl: 'https://example.com/',
          hostname: 'example.com',
          port: 443,
          trusted: true,
          trustError: null,
          subject: 'CN=example.com',
          issuer: 'CN=DigiCert TLS',
          fingerprintSha256: fingerprintA,
          validFrom: new Date(nowS.getTime() - 10 * 86400000).toISOString(),
          validTo: new Date(nowS.getTime() + 50 * 86400000).toISOString(),
          daysRemaining: 50,
          tlsProtocol: 'TLSv1.3',
          tlsHandshakeMs: 44,
          totalTimeMs: 88,
          error: null,
        },
      });
      const detailRes = await request(app).get(`/api/tasks/${standaloneId}`).auth(ctx.clientToken, { type: 'bearer' });
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.evidence.sslCheck?.fingerprintSha256).toBe(fingerprintA);
      expect(detailRes.body.evidence.observedNodeIp).toBeNull();
    } finally {
      if (prevFlag === undefined) delete process.env.SSL_CERTIFICATE_MONITOR_ENABLED;
      else process.env.SSL_CERTIFICATE_MONITOR_ENABLED = prevFlag;
    }

    // Marketplace Safepay monitor_service provisioning creates monitor on paid confirmation without premature node payouts
    const product = await MarketplaceProduct.create({
      name: 'SSL Security Plan (12 checks)',
      description: 'Automated SSL monitoring plan',
      category: 'monitoring_plan',
      fulfillmentType: 'monitor_service',
      serviceType: 'SSL_CERTIFICATE_MONITOR',
      requiredCredits: 1200,
      pricePkr: 1200,
      creditGrant: 120,
      stock: 5,
      status: 'active',
      commissionBps: 1500,
    });
    ctx.productIds = [product._id];
    const order = await MarketplaceOrder.create({
      orderNumber: `NS-SSL-${Date.now()}`,
      userId: ctx.client._id,
      productId: product._id,
      productName: product.name,
      creditsSpent: 1200,
      subtotalMinor: 120000,
      totalMinor: 120000,
      totalPkr: 1200,
      currency: 'PKR',
      paymentProvider: 'safepay',
      paymentStatus: 'pending',
      orderStatus: 'pending_payment',
      status: 'pending',
      platformCommissionMinor: 18000,
      nodeRewardPoolMinor: 102000,
      items: [{
        productId: product._id,
        name: product.name,
        category: product.category,
        fulfillmentType: 'monitor_service',
        serviceType: 'SSL_CERTIFICATE_MONITOR',
        creditGrant: 120,
        quantity: 1,
        unitPricePkr: 1200,
        unitPriceMinor: 120000,
        subtotalPkr: 1200,
        subtotalMinor: 120000,
        commissionMinor: 18000,
        nodeRewardPoolMinor: 102000,
        configSnapshot: {
          targetUrl: 'https://example.org',
          targetRegion: 'Pakistan',
          executionLimit: 12,
        },
      }],
    });
    const prevWithdraw = (await Wallet.findOne({ userId: ctx.nodeUser._id })).withdrawableCredits;
    const confirmed = await confirmPaidOrderTransaction(order._id, 'safepay_webhook');
    expect(confirmed.paymentStatus).toBe('paid');
    const provisionedMonitor = await SslCertificateMonitor.findOne({ clientId: ctx.client._id, hostname: 'example.org' });
    expect(provisionedMonitor).not.toBeNull();
    expect(provisionedMonitor.creditBudget).toBe(120);
    // Node reward does NOT release on client purchase alone
    expect((await Wallet.findOne({ userId: ctx.nodeUser._id })).withdrawableCredits).toBe(prevWithdraw);

    // Server never blindly marks an expired certificate as valid even if payload claimed trusted=true
    const spoofRun = await scheduleNextSslCertificateRun(provisionedMonitor._id, new Date());
    await TestingTask.updateOne({ _id: spoofRun.task._id }, { $set: { status: 'running', assignedNodeId: ctx.node._id } });
    await NodeDevice.updateOne({ _id: ctx.node._id }, { $set: { currentActiveTasks: 1 } });
    const { session: spoofRoute } = await createRoutingSession({ taskId: spoofRun.task._id, nodeId: ctx.node._id, clientId: ctx.client._id });
    const nowSpoof = new Date();
    const expiredIso = new Date(nowSpoof.getTime() - 2 * 86400000).toISOString();
    const validFromIso = new Date(nowSpoof.getTime() - 92 * 86400000).toISOString();
    await settleTaskResult(spoofRoute._id, {
      contractVersion: SSL_CERTIFICATE_CHECK_VERSION,
      serviceType: SSL_CERTIFICATE_CHECK,
      taskId: String(spoofRun.task._id),
      routingSessionId: String(spoofRoute._id),
      nodeId: String(ctx.node._id),
      executedAt: nowSpoof.toISOString(),
      success: true,
      successRate: 100,
      statusCode: 0,
      latencyMs: 70,
      bandwidthUsedMB: 0.01,
      targetRegion: 'Pakistan',
      resultData: {
        schemaVersion: SSL_CERTIFICATE_CHECK_VERSION,
        finalUrl: 'https://example.org/',
        hostname: 'example.org',
        port: 443,
        trusted: true,
        trustError: null,
        subject: 'CN=example.org',
        issuer: 'CN=Test CA',
        fingerprintSha256: 'c'.repeat(64),
        validFrom: validFromIso,
        validTo: expiredIso,
        daysRemaining: 10,
        tlsProtocol: 'TLSv1.3',
        tlsHandshakeMs: 30,
        totalTimeMs: 70,
        error: null,
      },
    });
    const updatedProv = await getSslCertificateMonitor({ monitorId: provisionedMonitor._id, clientId: ctx.client._id });
    expect(updatedProv.monitor.lastCertificateStatus).toBe('expired');
    expect(updatedProv.monitor.lastTrusted).toBe(false);
  });
});
