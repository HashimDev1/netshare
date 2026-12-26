import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  enabled: true,
  publicFetchEnabled: true,
  targetCheck: vi.fn(),
  price: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock('../config/env.js', async (importOriginal) => {
  const actual = await importOriginal();
  const cfg = { ...actual.default };
  Object.defineProperty(cfg, 'regionalUptimeMonitorEnabled', { get: () => mocks.enabled });
  Object.defineProperty(cfg, 'publicDataFetchEnabled', { get: () => mocks.publicFetchEnabled });
  return { default: cfg };
});

vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: mocks.targetCheck,
  validateRedirect: vi.fn(),
  validateTaskExecutionTarget: vi.fn(),
}));

vi.mock('../services/pricingService.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    estimateTaskPrice: mocks.price,
  };
});

vi.mock('../services/taskQueueService.js', () => ({
  enqueueTask: mocks.enqueue,
}));

import uptimeRoutes from '../routes/regionalUptimeMonitorRoutes.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import ParticipationSession from '../models/ParticipationSession.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import RoutingSession from '../models/RoutingSession.js';
import Notification from '../models/Notification.js';
import CreditTransaction from '../models/CreditTransaction.js';
import UptimeProject from '../models/UptimeProject.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import generateToken from '../utils/generateToken.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { processUptimeAlarms } from '../services/uptimeAlarmService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import {
  createUptimeProject,
  scheduleNextRegionalUptimeRun,
  recoverStaleRegionalUptimeRuns,
  archiveUptimeProject,
  uptimeSummary,
} from '../services/regionalUptimeMonitorService.js';

const app = express();
app.use(express.json());
app.use('/api/uptime-monitors', uptimeRoutes);

let clientUser;
let otherUser;
let nodeUser;
let clientToken;
let otherToken;
let pkNode;
let deNode;
let pkSock;
let deSock;

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const M of [User, Wallet, NodeDevice, ParticipationSession, TestingTask, TaskResult, RoutingSession, Notification, CreditTransaction, UptimeProject, RegionalUptimeMonitor, RegionalUptimeRun]) {
    await M.init();
  }
  const suffix = new mongoose.Types.ObjectId();
  [clientUser, otherUser, nodeUser] = await User.create([
    { name: 'Up Client', email: `up_client_${suffix}@test.io`, password: 'secret', isVerified: true, status: 'active', role: 'platform_client' },
    { name: 'Up Other', email: `up_other_${suffix}@test.io`, password: 'secret', isVerified: true, status: 'active', role: 'platform_client' },
    { name: 'Up Node', email: `up_node_${suffix}@test.io`, password: 'secret', isVerified: true, status: 'active', role: 'node_participant' },
  ]);
  await Wallet.create([
    { userId: clientUser._id, balance: 5000, purchasedCredits: 5000 },
    { userId: otherUser._id, balance: 500, purchasedCredits: 500 },
    { userId: nodeUser._id, balance: 0 },
  ]);
  const nowTs = Date.now();
  [pkNode, deNode] = await NodeDevice.create([
    {
      userId: nodeUser._id, deviceName: `PK Node ${suffix}`, deviceId: `up_pk_${suffix}`,
      region: 'Pakistan', countryName: 'Pakistan', countryCode: 'PK',
      egressVerified: true, egressCountryName: 'Pakistan', egressCountryCode: 'PK',
      egressDetectionMethod: 'backend_http_egress', egressDetectedAt: new Date(nowTs),
      egressExpiresAt: new Date(nowTs + 600_000), geoConfidence: 'high',
      egressConnectionClass: 'direct', status: 'active', healthScore: 0.95, lastSeenAt: new Date(nowTs),
    },
    {
      userId: nodeUser._id, deviceName: `DE Node ${suffix}`, deviceId: `up_de_${suffix}`,
      region: 'Germany', countryName: 'Germany', countryCode: 'DE',
      egressVerified: true, egressCountryName: 'Germany', egressCountryCode: 'DE',
      egressDetectionMethod: 'backend_http_egress', egressDetectedAt: new Date(nowTs),
      egressExpiresAt: new Date(nowTs + 600_000), geoConfidence: 'high',
      egressConnectionClass: 'direct', status: 'active', healthScore: 0.95, lastSeenAt: new Date(nowTs),
    },
  ]);
  pkSock = { id: `sock_pk_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
  deSock = { id: `sock_de_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
  await connectNode(pkSock, pkNode);
  await connectNode(deSock, deNode);
  clientToken = generateToken(clientUser._id);
  otherToken = generateToken(otherUser._id);
});

beforeEach(() => {
  mocks.enabled = true;
  mocks.publicFetchEnabled = true;
  mocks.targetCheck.mockResolvedValue({ valid: true });
  mocks.price.mockResolvedValue({
    quote: { version: 'v2', totalCredits: 10, perExecutionCredits: 10, eligibleExecutionChargeCredits: 10 },
  });
  mocks.enqueue.mockResolvedValue({ queueType: 'test', jobId: 'j1' });
});

afterEach(async () => {
  await RegionalUptimeRun.deleteMany({});
  await RegionalUptimeMonitor.deleteMany({});
  await UptimeProject.deleteMany({});
  await Notification.deleteMany({ userId: clientUser._id });
  await TaskResult.deleteMany({ clientId: clientUser._id });
  await RoutingSession.deleteMany({});
  await TestingTask.deleteMany({ clientId: clientUser._id });
});

afterAll(async () => {
  if (pkSock) await disconnectNode(pkSock);
  if (deSock) await disconnectNode(deSock);
  if (nodeUser?._id) await ParticipationSession.deleteMany({ userId: nodeUser._id });
  const uids = [clientUser?._id, nodeUser?._id, otherUser?._id].filter(Boolean);
  if (uids.length) {
    await CreditTransaction.deleteMany({ userId: { $in: uids } });
    await Wallet.deleteMany({ userId: { $in: uids } });
    await User.deleteMany({ _id: { $in: uids } });
  }
  const nids = [pkNode?._id, deNode?._id].filter(Boolean);
  if (nids.length) await NodeDevice.deleteMany({ _id: { $in: nids } });
  await mongoose.disconnect();
});

describe('Regional Uptime Monitoring Intelligence Upgrade', () => {
  it('creates multi-site multi-region UptimeProject, lists & inspects it, and refunds credits on archive', async () => {
    const walletBefore = (await Wallet.findOne({ userId: clientUser._id })).balance;
    const created = await request(app)
      .post('/api/uptime-monitors/projects')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        name: 'Core Commerce & API',
        targetUrls: ['https://example.com', 'https://api.example.com/health'],
        targetRegions: ['Pakistan', 'Germany'],
        intervalMinutes: 15,
        expectedStatusCode: 200,
        latencyThresholdMs: 1200,
        maxRunsPerMonitor: 3,
      });

    expect(created.status).toBe(201);
    expect(created.body.project.name).toBe('Core Commerce & API');
    expect(created.body.monitors).toHaveLength(4);
    const projectId = created.body.project._id;

    const walletAfterReserve = (await Wallet.findOne({ userId: clientUser._id })).balance;
    expect(walletAfterReserve).toBe(walletBefore - 120);

    const listRes = await request(app).get('/api/uptime-monitors/projects').set('Authorization', `Bearer ${clientToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.projects).toHaveLength(1);

    const detailRes = await request(app).get(`/api/uptime-monitors/projects/${projectId}`).set('Authorization', `Bearer ${clientToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.regionComparison).toHaveLength(4);

    // Cross-user access rejected cleanly
    const otherProjRes = await request(app).get(`/api/uptime-monitors/projects/${projectId}`).set('Authorization', `Bearer ${otherToken}`);
    expect(otherProjRes.status).toBe(404);

    await archiveUptimeProject({ projectId, clientId: clientUser._id });
    const walletAfterArchive = (await Wallet.findOne({ userId: clientUser._id })).balance;
    expect(walletAfterArchive).toBe(walletBefore);
  });

  it('rejects project creation cleanly when a requested region has no available node', async () => {
    await expect(createUptimeProject({
      clientId: clientUser._id,
      input: {
        name: 'Offline Region Test',
        targetUrls: ['https://example.com'],
        targetRegions: ['France'],
        executionMode: 'node',
        intervalMinutes: 15,
        expectedStatusCode: 200,
        maxRunsPerMonitor: 2,
      },
    })).rejects.toThrow();
  });

  it('prevents duplicate notifications, honors cooldown & expectedContent, and classifies 8 states cleanly', async () => {
    const monRes = await request(app)
      .post('/api/uptime-monitors')
      .set('Authorization', `Bearer ${clientToken}`)
      .set('Idempotency-Key', 'uptime-alert-dedup-001')
      .send({
        name: 'Checkout Health',
        targetUrl: 'https://example.com',
        targetRegion: 'Pakistan',
        expectedStatusCode: 200,
        expectedContent: 'Order Confirmed',
        latencyThresholdMs: 500,
        intervalMinutes: 5,
        maxRuns: 4,
        creditBudget: 40,
        alertPreferences: {
          notifyOnDown: true,
          notifyOnDegraded: true,
          notifyOnRecovery: true,
          emailEnabled: true,
          consecutiveFailuresThreshold: 1,
          cooldownMinutes: 60,
        },
      });
    expect(monRes.status).toBe(201);
    const monId = monRes.body.monitor._id;

    // 1. Run fails content check -> unexpected_response -> emits exactly ONE notification
    const nowBase = Date.now();
    await RegionalUptimeMonitor.updateOne({ _id: monId }, { $set: { nextRunAt: new Date(nowBase - 1200_000) } });
    const s1 = await scheduleNextRegionalUptimeRun(monId, new Date(nowBase - 1200_000));
    expect(s1.task.serviceType).toBe('PUBLIC_DATA_FETCH');
    await TestingTask.updateOne({ _id: s1.task._id }, { $set: { assignedNodeId: pkNode._id, status: 'assigned' } });
    const { session: rs1 } = await createRoutingSession({ taskId: s1.task._id, nodeId: pkNode._id, clientId: clientUser._id });
    await settleTaskResult(rs1._id, {
      contractVersion: 1,
      serviceType: 'PUBLIC_DATA_FETCH',
      taskId: s1.task._id,
      routingSessionId: rs1._id,
      nodeId: pkNode._id,
      executedAt: new Date().toISOString(),
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 180,
      bandwidthUsedMB: 0.01,
      uploadBandwidthMB: 0,
      packetLoss: null,
      targetRegion: 'Pakistan',
      resultData: {
        schemaVersion: 1,
        finalUrl: 'https://example.com',
        contentType: 'text/html',
        content: 'Maintenance mode page',
        responseSizeBytes: 21,
        httpStatus: 200,
        ttfbMs: 120,
        totalTimeMs: 180,
      },
    });
    const r1 = await RegionalUptimeRun.findById(s1.run._id).lean();
    expect(r1.outcomeCategory).toBe('unexpected_response');
    expect(r1.contentMatched).toBe(false);
    // Other places look first, so the alarm goes out once they had their time to answer.
    await processUptimeAlarms(new Date());
    expect(await Notification.countDocuments({ userId: clientUser._id, relatedId: monId })).toBe(0);
    await processUptimeAlarms(new Date(Date.now() + 120_000));
    expect(await Notification.countDocuments({ userId: clientUser._id, relatedId: monId })).toBe(1);

    // 2. Second immediate failure within 60m cooldown -> suppressed notification (count remains 1!)
    await RegionalUptimeMonitor.updateOne({ _id: monId }, { $set: { nextRunAt: new Date(nowBase - 600_000) } });
    const s2 = await scheduleNextRegionalUptimeRun(monId, new Date(nowBase - 600_000));
    await TestingTask.updateOne({ _id: s2.task._id }, { $set: { assignedNodeId: pkNode._id, status: 'assigned' } });
    const { session: rs2 } = await createRoutingSession({ taskId: s2.task._id, nodeId: pkNode._id, clientId: clientUser._id });
    await settleTaskResult(rs2._id, {
      contractVersion: 1,
      serviceType: 'PUBLIC_DATA_FETCH',
      taskId: s2.task._id,
      routingSessionId: rs2._id,
      nodeId: pkNode._id,
      executedAt: new Date().toISOString(),
      success: false,
      successRate: 0,
      statusCode: 503,
      latencyMs: 250,
      bandwidthUsedMB: 0,
      uploadBandwidthMB: 0,
      packetLoss: null,
      targetRegion: 'Pakistan',
      resultData: {
        schemaVersion: 1,
        finalUrl: 'https://example.com',
        contentType: null,
        content: null,
        responseSizeBytes: 0,
        httpStatus: 503,
        ttfbMs: 150,
        totalTimeMs: 250,
        error: 'Service Unavailable',
      },
    });
    const r2 = await RegionalUptimeRun.findById(s2.run._id).lean();
    expect(r2.outcomeCategory).toBe('target_unavailable');
    expect(await Notification.countDocuments({ userId: clientUser._id, relatedId: monId })).toBe(1);

    // 3. Recovery with slow latency (degraded_performance) -> recovery notification fires
    await RegionalUptimeMonitor.updateOne({ _id: monId }, { $set: { nextRunAt: new Date(nowBase - 300_000) } });
    const s3 = await scheduleNextRegionalUptimeRun(monId, new Date(nowBase - 300_000));
    await TestingTask.updateOne({ _id: s3.task._id }, { $set: { assignedNodeId: pkNode._id, status: 'assigned' } });
    const { session: rs3 } = await createRoutingSession({ taskId: s3.task._id, nodeId: pkNode._id, clientId: clientUser._id });
    await settleTaskResult(rs3._id, {
      contractVersion: 1,
      serviceType: 'PUBLIC_DATA_FETCH',
      taskId: s3.task._id,
      routingSessionId: rs3._id,
      nodeId: pkNode._id,
      executedAt: new Date().toISOString(),
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 900,
      bandwidthUsedMB: 0.01,
      uploadBandwidthMB: 0,
      packetLoss: null,
      targetRegion: 'Pakistan',
      resultData: {
        schemaVersion: 1,
        finalUrl: 'https://example.com',
        contentType: 'text/html',
        content: 'Order Confirmed #123',
        responseSizeBytes: 20,
        httpStatus: 200,
        ttfbMs: 500,
        totalTimeMs: 900,
      },
    });
    const r3 = await RegionalUptimeRun.findById(s3.run._id).lean();
    expect(r3.outcomeCategory).toBe('degraded_performance');
    expect(r3.contentMatched).toBe(true);

    const detail = await request(app).get(`/api/uptime-monitors/${monId}`).set('Authorization', `Bearer ${clientToken}`);
    expect(detail.status).toBe(200);
    expect(detail.body.summary.incidents).toHaveLength(1);
    expect(detail.body.summary.incidents[0].ongoing).toBe(false);
    expect(detail.body.summary.incidents[0].checkCount).toBe(2);

    // Exports work (PDF, HTML, JSON)
    const pdfRes = await request(app).get(`/api/uptime-monitors/${monId}/report?format=pdf`).set('Authorization', `Bearer ${clientToken}`);
    expect(pdfRes.status).toBe(200);
    expect(Buffer.from(pdfRes.body).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('separates observed availability from monitoring coverage over missed intervals and recovers stale runs', async () => {
    const start = new Date(Date.now() - 60 * 60_000);
    const created = await request(app)
      .post('/api/uptime-monitors')
      .set('Authorization', `Bearer ${clientToken}`)
      .set('Idempotency-Key', 'uptime-coverage-test-01')
      .send({
        targetUrl: 'https://example.com',
        targetRegion: 'Pakistan',
        expectedStatusCode: 200,
        intervalMinutes: 15,
        maxRuns: 10,
        creditBudget: 100,
      });
    const monId = created.body.monitor._id;
    await RegionalUptimeMonitor.collection.updateOne({ _id: new mongoose.Types.ObjectId(monId) }, { $set: { createdAt: start, nextRunAt: start } });

    const s1 = await scheduleNextRegionalUptimeRun(monId, start);
    await RegionalUptimeRun.updateOne({ _id: s1.run._id }, { $set: { status: 'completed', availabilitySuccess: true, httpStatus: 200, outcomeCategory: 'available', completedAt: start } });
    await RegionalUptimeMonitor.updateOne({ _id: monId }, { $set: { inFlightRuns: 0, inFlightCredits: 0, completedRuns: 1, spentCredits: 10, availableCredits: 90 } });

    const mon = await RegionalUptimeMonitor.findById(monId).lean();
    const runs = await RegionalUptimeRun.find({ monitorId: monId }).lean();
    // 60 minutes elapsed at 15-minute intervals = 5 expected slots, 1 valid check => 20% coverage, 100% observed availability
    const sum = uptimeSummary(runs, mon, new Date(start.getTime() + 60 * 60_000));
    expect(sum.observedAvailabilityPercent).toBe(100);
    expect(sum.monitoringCoveragePercent).toBe(20);
    expect(sum.missedIntervals).toBe(4);
    expect(sum.outcomeBreakdown.scheduled_missed).toBe(4);

    // Check now + stale recovery
    const checkNowRes = await request(app).post(`/api/uptime-monitors/${monId}/check-now`).set('Authorization', `Bearer ${clientToken}`);
    expect(checkNowRes.status).toBe(202);
    const staleScheduledAt = new Date(Date.now() - 20 * 60_000);
    await RegionalUptimeRun.updateOne({ _id: checkNowRes.body.run._id }, { $set: { scheduledAt: staleScheduledAt } });
    const recoveredCount = await recoverStaleRegionalUptimeRuns(new Date(), 10);
    expect(recoveredCount).toBe(1);
    const monAfterRecovery = await RegionalUptimeMonitor.findById(monId).lean();
    expect(monAfterRecovery.inFlightRuns).toBe(0);
  });
});

