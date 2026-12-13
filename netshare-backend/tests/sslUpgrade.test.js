import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({ sslEnabled: true, target: vi.fn(), price: vi.fn() }));
vi.mock('../config/env.js', async (importOriginal) => {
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
vi.mock('../services/pricingService.js', () => ({ estimateTaskPrice: mocks.price, PRICING_VERSION: 'test-ssl-up' }));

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
import SslProject from '../models/SslProject.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';
import sslCertificateMonitorRoutes from '../routes/sslCertificateMonitorRoutes.js';
import generateToken from '../utils/generateToken.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { SSL_CERTIFICATE_CHECK, SSL_CERTIFICATE_CHECK_VERSION } from '../services/sslCheckService.js';
import {
  classifySslAudit,
  classifySslFailure,
  createSslCertificateMonitor,
  scheduleNextSslCertificateRun,
  getSslCertificateMonitor,
  recoverStaleSslCertificateRuns,
} from '../services/sslCertificateMonitorService.js';

const app = express();
app.use(express.json());
app.use('/api/ssl-monitors', sslCertificateMonitorRoutes);

const fp1 = '1'.repeat(64);
const fp2 = '2'.repeat(64);
const fp3 = '3'.repeat(64);

let contexts = [];
const setupContext = async ({ balance = 500 } = {}) => {
  const suffix = new mongoose.Types.ObjectId();
  const [client, otherClient, nodeUser] = await User.create([
    { name: 'SSL Upgrade Client', email: `sslu_c_${suffix}@test.io`, password: 'fixture', role: 'platform_client', status: 'active', isVerified: true },
    { name: 'SSL Other Client', email: `sslu_o_${suffix}@test.io`, password: 'fixture', role: 'platform_client', status: 'active', isVerified: true },
    { name: 'SSL Node Owner', email: `sslu_n_${suffix}@test.io`, password: 'fixture', role: 'node_participant', status: 'active', isVerified: true },
  ]);
  await Wallet.create([
    { userId: client._id, balance, earnedCredits: 0, spentCredits: 0 },
    { userId: otherClient._id, balance: 200, earnedCredits: 0, spentCredits: 0 },
    { userId: nodeUser._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0, spentCredits: 0 },
  ]);
  const now = Date.now();
  const [node] = await NodeDevice.create([{
    userId: nodeUser._id,
    deviceName: `Edge SSL ${suffix}`,
    deviceId: `sslu_dev_${suffix}`,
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
  const sock = { id: `sock_sslu_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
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
    SslProject.init(),
    SslCertificateMonitor.init(),
    SslCertificateRun.init(),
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
  mocks.sslEnabled = true;
  mocks.target.mockReset();
  mocks.price.mockReset();
  for (const ctx of contexts) {
    await disconnectNode(ctx.sock, 'test_cleanup');
    const userIds = [ctx.client._id, ctx.otherClient._id, ctx.nodeUser._id];
    const tasks = await TestingTask.find({ clientId: { $in: userIds } }).select('_id').lean();
    const taskIds = tasks.map((t) => t._id);
    await Promise.all([
      SslCertificateRun.deleteMany({ clientId: { $in: userIds } }),
      SslCertificateMonitor.deleteMany({ clientId: { $in: userIds } }),
      SslProject.deleteMany({ clientId: { $in: userIds } }),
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

async function settleSslRun({ task, node, clientId, certOverrides = {} }) {
  await TestingTask.updateOne({ _id: task._id }, { $set: { status: 'running', assignedNodeId: node._id } });
  await NodeDevice.updateOne({ _id: node._id }, { $set: { currentActiveTasks: 1 } });
  const { session: route } = await createRoutingSession({ taskId: task._id, nodeId: node._id, clientId });
  const now = new Date();
  return settleTaskResult(route._id, {
    contractVersion: SSL_CERTIFICATE_CHECK_VERSION,
    serviceType: SSL_CERTIFICATE_CHECK,
    taskId: String(task._id),
    routingSessionId: String(route._id),
    nodeId: String(node._id),
    executedAt: now.toISOString(),
    success: true,
    successRate: 100,
    statusCode: 200,
    latencyMs: 100,
    bandwidthUsedMB: 0.01,
    targetRegion: 'Pakistan',
    resultData: {
      schemaVersion: SSL_CERTIFICATE_CHECK_VERSION,
      finalUrl: task.targetUrl,
      hostname: new URL(task.targetUrl).hostname,
      port: 443,
      trusted: true,
      trustError: null,
      subject: `CN=${new URL(task.targetUrl).hostname}`,
      issuer: 'CN=Let\'s Encrypt R3',
      subjectAltNames: [new URL(task.targetUrl).hostname, `www.${new URL(task.targetUrl).hostname}`],
      hostnameMatch: true,
      chainTrusted: true,
      isSelfSigned: false,
      fingerprintSha256: fp1,
      validFrom: new Date(now.getTime() - 10 * 86400000).toISOString(),
      validTo: new Date(now.getTime() + 50 * 86400000).toISOString(),
      daysRemaining: 50,
      tlsProtocol: 'TLSv1.3',
      tlsHandshakeMs: 62,
      totalTimeMs: 100,
      error: null,
      ...certOverrides,
    },
  });
}

describe('SSL Certificate Intelligence Upgrade', () => {
  it('classifies all certificate & handshake analysis states accurately without fabricating security claims', () => {
    const now = new Date();
    const baseCert = {
      fingerprintSha256: fp1,
      trusted: true,
      hostnameMatch: true,
      chainTrusted: true,
      isSelfSigned: false,
      subject: 'CN=example.com',
      issuer: 'CN=R3',
      subjectAltNames: ['example.com', 'www.example.com'],
      validFrom: new Date(now.getTime() - 10 * 86400000),
      validTo: new Date(now.getTime() + 60 * 86400000),
      daysRemaining: 60,
    };

    expect(classifySslAudit({ sslCheck: baseCert, monitor: { warningDays: 14 }, checkTime: now }).analysisStatus).toBe('valid');
    expect(classifySslAudit({ sslCheck: { ...baseCert, daysRemaining: 7 }, monitor: { warningDays: 14 }, checkTime: now }).analysisStatus).toBe('expiring_soon');
    expect(classifySslAudit({ sslCheck: { ...baseCert, validTo: new Date(now.getTime() - 86400000), daysRemaining: -1 }, monitor: { warningDays: 14 }, checkTime: now }).analysisStatus).toBe('expired');
    expect(classifySslAudit({ sslCheck: { ...baseCert, trusted: false, hostnameMatch: false, trustError: 'Hostname mismatch' }, monitor: { warningDays: 14 }, checkTime: now }).analysisStatus).toBe('hostname_mismatch');
    expect(classifySslAudit({ sslCheck: { ...baseCert, trusted: false, isSelfSigned: true, subject: 'CN=dev', issuer: 'CN=dev' }, monitor: { warningDays: 14 }, checkTime: now }).analysisStatus).toBe('self_signed');
    expect(classifySslAudit({ sslCheck: { ...baseCert, trusted: false, chainTrusted: false }, monitor: { warningDays: 14 }, checkTime: now }).analysisStatus).toBe('untrusted_chain');

    // Renewal vs unexpected fingerprint change
    const renewed = classifySslAudit({
      sslCheck: { ...baseCert, fingerprintSha256: fp2, validTo: new Date(now.getTime() + 89 * 86400000), daysRemaining: 89 },
      monitor: { warningDays: 14 },
      prevFingerprint: fp1,
      prevValidTo: new Date(now.getTime() + 60 * 86400000),
      checkTime: now,
    });
    expect(renewed.analysisStatus).toBe('renewed');
    expect(renewed.renewalDetected).toBe(true);

    const swapped = classifySslAudit({
      sslCheck: { ...baseCert, fingerprintSha256: fp3, validTo: new Date(now.getTime() + 60 * 86400000) },
      monitor: { warningDays: 14 },
      prevFingerprint: fp1,
      prevValidTo: new Date(now.getTime() + 60 * 86400000),
      checkTime: now,
    });
    expect(swapped.analysisStatus).toBe('changed');
    expect(swapped.renewalDetected).toBe(false);

    expect(classifySslFailure({ reason: 'DNS lookup timed out', sslCheck: { failureCategory: 'unreachable' } }).analysisStatus).toBe('unreachable');
    expect(classifySslFailure({ reason: 'HandshakeException: SSLV3_ALERT_HANDSHAKE_FAILURE' }).analysisStatus).toBe('tls_handshake_failure');
  });

  it('persists SANs, renewal detection, deduplicated alerts, and report exports end-to-end via settleTaskResult', async () => {
    mocks.target.mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
    mocks.price.mockResolvedValue({ quote: { totalCredits: 10, perExecutionCredits: 10, version: 'test' } });
    const ctx = await setupContext({ balance: 300 });

    const { monitor } = await createSslCertificateMonitor({
      clientId: ctx.client._id,
      input: {
        name: 'Primary Edge SSL',
        targetUrl: 'https://example.com',
        targetRegion: 'Pakistan',
        warningDays: 14,
        intervalMinutes: 15,
        maxRuns: 4,
        creditBudget: 40,
      },
      idempotencyKey: 'ssl-up-lifecycle-01',
    });

    // Run 1: valid with SANs
    const run1 = await scheduleNextSslCertificateRun(monitor._id, new Date());
    await settleSslRun({ task: run1.task, node: ctx.node, clientId: ctx.client._id });

    // Run 2: legitimate renewal (extended validTo)
    await SslCertificateMonitor.updateOne({ _id: monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const run2 = await scheduleNextSslCertificateRun(monitor._id, new Date());
    const now2 = new Date();
    await settleSslRun({
      task: run2.task,
      node: ctx.node,
      clientId: ctx.client._id,
      certOverrides: {
        fingerprintSha256: fp2,
        validTo: new Date(now2.getTime() + 90 * 86400000).toISOString(),
        daysRemaining: 90,
      },
    });

    // Run 3: hostname mismatch
    await SslCertificateMonitor.updateOne({ _id: monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const run3 = await scheduleNextSslCertificateRun(monitor._id, new Date());
    await settleSslRun({
      task: run3.task,
      node: ctx.node,
      clientId: ctx.client._id,
      certOverrides: {
        trusted: false,
        hostnameMatch: false,
        subjectAltNames: ['other-site.org'],
        trustError: 'Hostname mismatch: expected example.com',
      },
    });

    const details = await getSslCertificateMonitor({ monitorId: monitor._id, clientId: ctx.client._id });
    expect(details.monitor.lastAnalysisStatus).toBe('hostname_mismatch');
    expect(details.monitor.lastHostnameMatch).toBe(false);
    expect(details.summary.renewalsDetected).toBe(1);
    expect(details.summary.hostnameMismatches).toBe(1);

    const notifs = await Notification.find({ userId: ctx.client._id, relatedType: 'ssl_monitor', relatedId: monitor._id }).lean();
    expect(notifs.some((n) => n.title === 'SSL Certificate Renewed')).toBe(true);
    expect(notifs.some((n) => n.title === 'SSL Certificate Untrusted / Hostname Mismatch')).toBe(true);

    for (const fmt of ['json', 'csv', 'html', 'pdf']) {
      const expRes = await request(app)
        .get(`/api/ssl-monitors/${monitor._id}/report?format=${fmt}`)
        .auth(ctx.clientToken, { type: 'bearer' });
      expect(expRes.status).toBe(200);
    }

    const otherRes = await request(app)
      .get(`/api/ssl-monitors/${monitor._id}`)
      .auth(ctx.otherToken, { type: 'bearer' });
    expect(otherRes.status).toBe(404);
  });

  it('supports multi-domain SSL projects with attention summary, Check Now, stale recovery, and archive refund', async () => {
    mocks.target.mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
    mocks.price.mockResolvedValue({ quote: { totalCredits: 10, perExecutionCredits: 10, version: 'test' } });
    const ctx = await setupContext({ balance: 400 });

    const createProj = await request(app)
      .post('/api/ssl-monitors/projects')
      .auth(ctx.clientToken, { type: 'bearer' })
      .set('Idempotency-Key', 'ssl-proj-test-01')
      .send({
        name: 'Core Fleet SSL',
        targetUrls: ['https://example.com', 'https://api.example.com'],
        targetRegions: ['Pakistan'],
        warningDays: 30,
        intervalMinutes: 60,
        maxRunsPerMonitor: 3,
        creditLimit: 60,
      });
    expect(createProj.status).toBe(201);
    expect(createProj.body.monitors).toHaveLength(2);
    expect((await Wallet.findOne({ userId: ctx.client._id })).balance).toBe(340);

    const monA = createProj.body.monitors[0]._id;
    const alertRes = await request(app)
      .put(`/api/ssl-monitors/${monA}/alerts`)
      .auth(ctx.clientToken, { type: 'bearer' })
      .send({ alertPreferences: { emailEnabled: false, cooldownMinutes: 15 } });
    expect(alertRes.status).toBe(200);
    expect(alertRes.body.monitor.alertPreferences.emailEnabled).toBe(false);

    const checkNowRes = await request(app)
      .post(`/api/ssl-monitors/${monA}/check-now`)
      .auth(ctx.clientToken, { type: 'bearer' });
    expect(checkNowRes.status).toBe(200);
    expect(checkNowRes.body.triggered).toBe(true);

    const taskRow = await TestingTask.findOne({ sslCertificateMonitorId: monA });
    await settleSslRun({
      task: taskRow,
      node: ctx.node,
      clientId: ctx.client._id,
      certOverrides: { daysRemaining: 5 },
    });

    const projDetails = await request(app)
      .get(`/api/ssl-monitors/projects/${createProj.body.project._id}`)
      .auth(ctx.clientToken, { type: 'bearer' });
    expect(projDetails.status).toBe(200);
    expect(projDetails.body.attentionSummary).toHaveLength(2);
    expect(projDetails.body.attentionSummary.some((row) => row.requiresAttention === true)).toBe(true);

    // Check stale recovery when second monitor has orphaned queued run
    const monB = createProj.body.monitors[1]._id;
    const checkNowB = await request(app)
      .post(`/api/ssl-monitors/${monB}/check-now`)
      .auth(ctx.clientToken, { type: 'bearer' });
    await TestingTask.updateOne({ _id: checkNowB.body.run.taskId }, { $set: { status: 'cancelled' } });
    const recovered = await recoverStaleSslCertificateRuns(new Date());
    expect(recovered).toBe(1);

    const archRes = await request(app)
      .delete(`/api/ssl-monitors/projects/${createProj.body.project._id}`)
      .auth(ctx.clientToken, { type: 'bearer' });
    expect(archRes.status).toBe(200);
    expect(archRes.body.archived).toBe(true);
    // 10 credits spent on monA run; rest refunded => 390
    expect((await Wallet.findOne({ userId: ctx.client._id })).balance).toBe(390);
  });
});
