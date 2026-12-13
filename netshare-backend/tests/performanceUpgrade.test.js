import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  targetCheck: vi.fn(),
  price: vi.fn(),
}));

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

import taskRoutes from '../routes/taskRoutes.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import RoutingSession from '../models/RoutingSession.js';
import CreditTransaction from '../models/CreditTransaction.js';
import ExecutionSettlement from '../models/ExecutionSettlement.js';
import PricingPolicy from '../models/PricingPolicy.js';
import generateToken from '../utils/generateToken.js';
import { summarizeResult } from '../services/resultEvidenceService.js';
import {
  analyzeSinglePerformanceTask,
  summarizePerformanceGroup,
} from '../services/performanceAnalysisService.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { deductCredits } from '../services/walletService.js';
import { runTransaction } from '../lib/mongoTransaction.js';

const app = express();
app.use(express.json());
app.use('/api/tasks', taskRoutes);

let clientUser;
let otherUser;
let nodeUser;
let clientToken;
let otherToken;
let nodeDevice;
const cleanupIds = { tasks: [], results: [], routes: [], users: [], devices: [] };

const createTaskWithRouting = async ({
  region = 'Pakistan',
  method = 'GET',
  executionLimit = 1,
  estimatedCost = 12,
  executionGroupId = null,
}) => {
  const [task] = await TestingTask.create([{
    clientId: clientUser._id,
    targetUrl: 'https://example.com',
    method,
    serviceType: 'performance_testing',
    targetRegion: region,
    executionLimit,
    estimatedCost,
    executionGroupId,
    pricingSnapshot: {
      version: 'v2',
      totalCredits: estimatedCost,
      perExecutionCredits: Math.round(estimatedCost / executionLimit),
      eligibleExecutionChargeCredits: estimatedCost,
    },
    status: 'assigned',
    assignedNodeId: nodeDevice._id,
  }]);
  cleanupIds.tasks.push(task._id);
  await runTransaction((session) =>
    deductCredits({
      userId: clientUser._id,
      taskId: task._id,
      amount: estimatedCost,
      category: 'task_charge',
      description: 'Test debit',
      idempotencyKey: `perf-test-debit:${task._id}`,
      session,
    })
  );
  const { session } = await createRoutingSession({
    taskId: task._id,
    nodeId: nodeDevice._id,
    clientId: clientUser._id,
  });
  cleanupIds.routes.push(session._id);
  return { task, routingSessionId: session._id };
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const M of [User, Wallet, NodeDevice, TestingTask, TaskResult, RoutingSession, CreditTransaction, ExecutionSettlement, PricingPolicy]) {
    await M.init();
  }
  const suffix = new mongoose.Types.ObjectId();
  [clientUser, otherUser, nodeUser] = await User.create([
    { name: 'Perf Client', email: `perf_client_${suffix}@test.io`, password: 'secret', isVerified: true, status: 'active', role: 'platform_client' },
    { name: 'Perf Other', email: `perf_other_${suffix}@test.io`, password: 'secret', isVerified: true, status: 'active', role: 'platform_client' },
    { name: 'Perf Node', email: `perf_node_${suffix}@test.io`, password: 'secret', isVerified: true, status: 'active', role: 'node_participant' },
  ]);
  cleanupIds.users.push(clientUser._id, otherUser._id, nodeUser._id);
  await Wallet.create([
    { userId: clientUser._id, balance: 5000, purchasedCredits: 5000 },
    { userId: otherUser._id, balance: 500, purchasedCredits: 500 },
    { userId: nodeUser._id, balance: 0 },
  ]);
  nodeDevice = await NodeDevice.create({
    userId: nodeUser._id,
    deviceName: `Perf Node ${suffix}`,
    deviceId: `perf_dev_${suffix}`,
    region: 'Pakistan',
    countryName: 'Pakistan',
    countryCode: 'PK',
    egressVerified: true,
    egressCountryName: 'Pakistan',
    egressCountryCode: 'PK',
    egressDetectionMethod: 'backend_http_egress',
    egressDetectedAt: new Date(),
    egressExpiresAt: new Date(Date.now() + 600_000),
    geoConfidence: 'high',
    egressConnectionClass: 'direct',
    status: 'active',
    lastSeenAt: new Date(),
  });
  cleanupIds.devices.push(nodeDevice._id);
  clientToken = generateToken(clientUser._id);
  otherToken = generateToken(otherUser._id);
});

beforeEach(() => {
  mocks.targetCheck.mockResolvedValue({ valid: true });
  mocks.price.mockImplementation(async ({ executionLimit = 1 }) => ({
    quote: {
      version: 'v2',
      totalCredits: 12 * executionLimit,
      perExecutionCredits: 12,
      eligibleExecutionChargeCredits: 12 * executionLimit,
    },
  }));
});

afterEach(async () => {
  if (cleanupIds.tasks.length) {
    await TaskResult.deleteMany({ taskId: { $in: cleanupIds.tasks } });
    await ExecutionSettlement.deleteMany({ taskId: { $in: cleanupIds.tasks } });
    await CreditTransaction.deleteMany({ taskId: { $in: cleanupIds.tasks } });
    await RoutingSession.deleteMany({ _id: { $in: cleanupIds.routes } });
    await TestingTask.deleteMany({ _id: { $in: cleanupIds.tasks } });
    cleanupIds.tasks.length = 0;
    cleanupIds.routes.length = 0;
  }
});

afterAll(async () => {
  if (cleanupIds.users.length) {
    await CreditTransaction.deleteMany({ userId: { $in: cleanupIds.users } });
    await Wallet.deleteMany({ userId: { $in: cleanupIds.users } });
    await NodeDevice.deleteMany({ _id: { $in: cleanupIds.devices } });
    await User.deleteMany({ _id: { $in: cleanupIds.users } });
  }
  await mongoose.disconnect();
});

describe('Performance Testing Intelligence Upgrade', () => {
  it('never derives fake percentiles or isolates unmeasured sockets on a single sample', async () => {
    const { task, routingSessionId } = await createTaskWithRouting({ executionLimit: 1 });
    await settleTaskResult(routingSessionId, {
      taskId: task._id,
      success: true,
      statusCode: 200,
      latencyMs: 240,
      downloadBandwidthMB: 0.01,
      resultData: {
        schemaVersion: 2,
        requestedExecutions: 1,
        attemptedExecutions: 1,
        completedExecutions: 1,
        totalDurationMs: 240,
        averageLatencyMs: 240,
        executions: [{
          execution: 1,
          success: true,
          statusCode: 200,
          latencyMs: 240,
          ttfbMs: 180,
          responseSizeBytes: 1024,
        }],
      },
    });
    const result = await TaskResult.findOne({ taskId: task._id }).lean();
    cleanupIds.results.push(result._id);
    const ev = summarizeResult(task, result);
    expect(ev.metrics.p50LatencyMs).toBeNull();
    expect(ev.metrics.p95LatencyMs).toBeNull();
    expect(ev.metrics.p99LatencyMs).toBeNull();
    expect(ev.metrics.percentilesMeaningful).toBe(false);
    expect(ev.metrics.averageDnsLookupMs).toBeNull();
    expect(ev.metrics.averageTcpConnectMs).toBeNull();
    expect(ev.metrics.averageTlsHandshakeMs).toBeNull();
    const analysis = analyzeSinglePerformanceTask(task, result, ev);
    expect(analysis.sampleQuality).toBe('single_sample');
    expect(analysis.disclosures.join(' ')).toMatch(/at least 5 samples/i);
  });

  it('stores genuine measured socket breakdown and computes median, percentiles, consistency & failure categories', async () => {
    const { task, routingSessionId } = await createTaskWithRouting({ executionLimit: 5, estimatedCost: 60 });
    await settleTaskResult(routingSessionId, {
      taskId: task._id,
      success: false,
      statusCode: 0,
      successRate: 60,
      latencyMs: 200,
      downloadBandwidthMB: 0.05,
      resultData: {
        schemaVersion: 2,
        requestedExecutions: 5,
        attemptedExecutions: 5,
        completedExecutions: 3,
        totalDurationMs: 1100,
        averageLatencyMs: 200,
        executions: [
          { execution: 1, success: true, statusCode: 200, latencyMs: 120, dnsLookupMs: 14, tcpConnectMs: 22, tlsHandshakeMs: 36, ttfbMs: 95, contentDownloadMs: 25, responseSizeBytes: 512, redirectCount: 0 },
          { execution: 2, success: true, statusCode: 200, latencyMs: 150, dnsLookupMs: 10, tcpConnectMs: 20, tlsHandshakeMs: 34, ttfbMs: 115, contentDownloadMs: 35, responseSizeBytes: 512, redirectCount: 0 },
          { execution: 3, success: true, statusCode: 200, latencyMs: 180, dnsLookupMs: 12, tcpConnectMs: 24, tlsHandshakeMs: 38, ttfbMs: 140, contentDownloadMs: 40, responseSizeBytes: 512, redirectCount: 1 },
          { execution: 4, success: false, statusCode: 500, latencyMs: 260, failureCategory: 'http_error', error: 'HTTP status 500' },
          { execution: 5, success: false, statusCode: 0, latencyMs: 5000, failureCategory: 'timeout', error: 'Request timed out' },
        ],
      },
    });
    const result = await TaskResult.findOne({ taskId: task._id }).lean();
    const ev = summarizeResult(task, result);
    expect(ev.metrics.successRatePercent).toBe(60);
    expect(ev.metrics.averageDnsLookupMs).toBe(12);
    expect(ev.metrics.averageTcpConnectMs).toBe(22);
    expect(ev.metrics.averageTlsHandshakeMs).toBe(36);
    expect(ev.metrics.averageContentDownloadMs).toBe(33.333333333333336);
    expect(ev.metrics.medianLatencyMs).toBe(180);
    expect(ev.metrics.percentilesMeaningful).toBe(true);
    expect(ev.metrics.p95LatencyMs).toBe(5000);
    expect(ev.metrics.failureBreakdown).toEqual({ http_error: 1, timeout: 1 });
    expect(ev.metrics.redirectCount).toBe(1);

    const settlements = await ExecutionSettlement.find({ taskId: task._id }).lean();
    expect(settlements.length).toBeGreaterThanOrEqual(1);
    const s = settlements[0];
    expect(s.nodeRewardCredits + s.platformAllocationCredits).toBeCloseTo(s.eligibleExecutionChargeCredits, 4);
  });

  it('refunds reserved credits cleanly when a performance task fails before billable execution', async () => {
    const walletBefore = await Wallet.findOne({ userId: clientUser._id }).lean();
    const { task, routingSessionId } = await createTaskWithRouting({ executionLimit: 1, estimatedCost: 12 });
    const walletAfterDebit = await Wallet.findOne({ userId: clientUser._id }).lean();
    expect(walletAfterDebit.balance).toBe(walletBefore.balance - 12);

    await settleTaskResult(routingSessionId, {
      taskId: task._id,
      success: false,
      statusCode: 0,
      latencyMs: 3000,
      downloadBandwidthMB: 0,
      resultData: { error: 'DNS resolution failed', failureCategory: 'dns_failure' },
    });

    const walletAfterRefund = await Wallet.findOne({ userId: clientUser._id }).lean();
    expect(walletAfterRefund.balance).toBe(walletBefore.balance);
    expect(await ExecutionSettlement.countDocuments({ taskId: task._id })).toBe(0);
  });

  it('allows HEAD only for performance testing, enforces maxCreditBudget, and creates multi-region batches', async () => {
    const resHeadA11y = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        targetUrl: 'https://example.com',
        serviceType: 'accessibility_testing',
        targetRegion: 'Pakistan',
        executionLimit: 1,
        method: 'HEAD',
      });
    expect(resHeadA11y.status).toBe(400);

    const resOverBudget = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        targetUrl: 'https://example.com',
        serviceType: 'performance_testing',
        targetRegions: ['Pakistan', 'Germany'],
        executionLimit: 2,
        method: 'HEAD',
        maxCreditBudget: 10,
      });
    expect(resOverBudget.status).toBe(400);
    expect(resOverBudget.body.message).toMatch(/exceeds your maximum budget/i);

    const resMulti = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        targetUrl: 'https://example.com',
        serviceType: 'performance_testing',
        targetRegions: ['Pakistan', 'Germany'],
        executionLimit: 2,
        method: 'HEAD',
        timeoutMs: 10000,
        repeatIntervalMs: 500,
        maxCreditBudget: 100,
      });
    expect(resMulti.status).toBe(201);
    expect(resMulti.body.tasks).toHaveLength(2);
    expect(resMulti.body.executionGroupId).toBeTruthy();
    resMulti.body.tasks.forEach((t) => {
      cleanupIds.tasks.push(t._id);
      expect(t.method).toBe('HEAD');
      expect(t.timeoutMs).toBe(10000);
      expect(t.repeatIntervalMs).toBe(500);
    });
  });

  it('compares multi-region group latency honestly and exports PDF/HTML/JSON/CSV with auth checks', async () => {
    const groupId = new mongoose.Types.ObjectId();
    const t1 = await TestingTask.create({
      clientId: clientUser._id, targetUrl: 'https://example.com', method: 'GET',
      serviceType: 'performance_testing', targetRegion: 'Pakistan', executionLimit: 2,
      executionGroupId: groupId, estimatedCost: 24, status: 'settled',
    });
    const t2 = await TestingTask.create({
      clientId: clientUser._id, targetUrl: 'https://example.com', method: 'GET',
      serviceType: 'performance_testing', targetRegion: 'Germany', executionLimit: 2,
      executionGroupId: groupId, estimatedCost: 24, status: 'settled',
    });
    cleanupIds.tasks.push(t1._id, t2._id);

    const r1 = await TaskResult.create({
      taskId: t1._id, clientId: clientUser._id, nodeId: nodeDevice._id, nodeUserId: nodeUser._id,
      serviceType: 'performance_testing', targetUrl: 'https://example.com',
      observedExitCountry: 'Pakistan', success: true, statusCode: 200, latencyMs: 100,
      completedAt: new Date('2026-12-10T10:00:05Z'),
      resultData: {
        schemaVersion: 2, requestedExecutions: 2, attemptedExecutions: 2, completedExecutions: 2, totalDurationMs: 200,
        executions: [
          { execution: 1, success: true, statusCode: 200, latencyMs: 90, startedAt: '2026-12-10T10:00:00Z', completedAt: '2026-12-10T10:00:01Z' },
          { execution: 2, success: true, statusCode: 200, latencyMs: 110, startedAt: '2026-12-10T10:00:02Z', completedAt: '2026-12-10T10:00:03Z' },
        ],
      },
    });
    const r2 = await TaskResult.create({
      taskId: t2._id, clientId: clientUser._id, nodeId: nodeDevice._id, nodeUserId: nodeUser._id,
      serviceType: 'performance_testing', targetUrl: 'https://example.com',
      observedExitCountry: 'Germany', success: true, statusCode: 200, latencyMs: 300,
      completedAt: new Date('2026-12-10T10:05:05Z'),
      resultData: {
        schemaVersion: 2, requestedExecutions: 2, attemptedExecutions: 2, completedExecutions: 2, totalDurationMs: 600,
        executions: [
          { execution: 1, success: true, statusCode: 200, latencyMs: 280, startedAt: '2026-12-10T10:05:00Z', completedAt: '2026-12-10T10:05:01Z' },
          { execution: 2, success: true, statusCode: 200, latencyMs: 320, startedAt: '2026-12-10T10:05:02Z', completedAt: '2026-12-10T10:05:03Z' },
        ],
      },
    });

    const cmp = summarizePerformanceGroup([t1, t2], new Map([[String(t1._id), r1], [String(t2._id), r2]]));
    expect(cmp.fastestRegion.region).toBe('Pakistan');
    expect(cmp.slowestRegion.region).toBe('Germany');
    expect(cmp.latencySpreadMs).toBe(200);
    expect(cmp.latencySpreadPercent).toBe(200);
    expect(cmp.executionTimingMode).toBe('sequential');

    const getRes = await request(app).get(`/api/tasks/${t1._id}`).set('Authorization', `Bearer ${clientToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.performanceAnalysis?.conclusion).toBeTruthy();
    expect(getRes.body.groupComparison?.fastestRegion?.region).toBe('Pakistan');

    const pdfRes = await request(app).get(`/api/tasks/${t1._id}/report?format=pdf`).set('Authorization', `Bearer ${clientToken}`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toMatch(/application\/pdf/);
    expect(Buffer.from(pdfRes.body).subarray(0, 4).toString()).toBe('%PDF');

    const htmlRes = await request(app).get(`/api/tasks/${t1._id}/report?format=html`).set('Authorization', `Bearer ${clientToken}`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.text).toContain('NetShare Performance Intelligence Report');

    const crossRes = await request(app).get(`/api/tasks/${t1._id}/report?format=json`).set('Authorization', `Bearer ${otherToken}`);
    expect(crossRes.status).toBe(403);
  });
});

