import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';

const origEnv = vi.hoisted(() => {
  const prev = {
    PUBLIC_DATA_FETCH_ENABLED: process.env.PUBLIC_DATA_FETCH_ENABLED,
    REGIONAL_UPTIME_MONITOR_ENABLED: process.env.REGIONAL_UPTIME_MONITOR_ENABLED,
    CONTENT_CHANGE_MONITOR_ENABLED: process.env.CONTENT_CHANGE_MONITOR_ENABLED,
    ECOMMERCE_MONITOR_ENABLED: process.env.ECOMMERCE_MONITOR_ENABLED,
  };
  process.env.PUBLIC_DATA_FETCH_ENABLED = 'true';
  process.env.REGIONAL_UPTIME_MONITOR_ENABLED = 'true';
  process.env.CONTENT_CHANGE_MONITOR_ENABLED = 'true';
  process.env.ECOMMERCE_MONITOR_ENABLED = 'true';
  return prev;
});

vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: vi.fn(async () => ({ valid: true, resolvedIp: '93.184.216.34' })),
}));

import { app } from '../server.js';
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
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import generateToken from '../utils/generateToken.js';
import { getGeoIpMetadata } from '../services/geoIpService.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { createRoutingSession, transitionRoutingSession } from '../services/routingSessionService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { scheduleNextContentChangeRun } from '../services/contentChangeMonitorService.js';
import { scheduleNextRegionalUptimeRun } from '../services/regionalUptimeMonitorService.js';
import { scheduleNextEcommerceObservation } from '../services/ecommerceMonitorService.js';
import { processUptimeAlarms } from '../services/uptimeAlarmService.js';
import { runRegionalUptimeSchedulerTick } from '../services/regionalUptimeScheduler.js';
import { runContentChangeSchedulerTick } from '../services/contentChangeMonitorScheduler.js';
import { runEcommerceMonitorSchedulerTick } from '../services/ecommerceMonitorScheduler.js';
import { getMemoryQueue } from '../services/taskQueueService.js';

const runId = `client_integ_${Date.now()}`;
let clientA, clientB, nodeOwnerA, nodeOwnerB, adminUser;
let tokenClientA, tokenClientB, tokenNodeA, tokenNodeB, tokenAdmin;
let walletClientA;
let nodeA;
let sockNodeA;

const createdIds = {
  uptimeMonitors: [],
  contentMonitors: [],
  ecommerceMonitors: [],
  tasks: [],
};

beforeAll(async () => {
  const activeVersion = getGeoIpMetadata()?.versionId || '';
  [clientA, clientB, nodeOwnerA, nodeOwnerB, adminUser] = await User.create([
    { name: 'Client A', email: `${runId}_ca@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
    { name: 'Client B', email: `${runId}_cb@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
    { name: 'Node A', email: `${runId}_na@test.io`, password: 'Password123!', role: 'node_participant', isVerified: true, status: 'active' },
    { name: 'Node B', email: `${runId}_nb@test.io`, password: 'Password123!', role: 'node_participant', isVerified: true, status: 'active' },
    { name: 'Admin', email: `${runId}_adm@test.io`, password: 'Password123!', role: 'admin', isVerified: true, status: 'active' },
  ]);

  tokenClientA = generateToken(clientA._id);
  tokenClientB = generateToken(clientB._id);
  tokenNodeA = generateToken(nodeOwnerA._id);
  tokenNodeB = generateToken(nodeOwnerB._id);
  tokenAdmin = generateToken(adminUser._id);

  [walletClientA] = await Wallet.create([
    { userId: clientA._id, balance: 2000, spentCredits: 0, earnedCredits: 0 },
    { userId: clientB._id, balance: 500, spentCredits: 0, earnedCredits: 0 },
    { userId: nodeOwnerA._id, balance: 0, spentCredits: 0, earnedCredits: 0, withdrawableCredits: 0 },
    { userId: nodeOwnerB._id, balance: 0, spentCredits: 0, earnedCredits: 0, withdrawableCredits: 0 },
  ]);

  nodeA = await NodeDevice.create({
    userId: nodeOwnerA._id,
    deviceName: `${runId}_node_a`,
    region: 'Pakistan',
    countryCode: 'PK',
    countryName: 'Pakistan',
    egressIp: '154.192.***.***',
    egressCountryCode: 'PK',
    egressCountryName: 'Pakistan',
    egressDetectionMethod: 'backend_http_egress',
    egressDetectedAt: new Date(),
    egressExpiresAt: new Date(Date.now() + 600_000),
    egressVerified: true,
    geoConfidence: 'high',
    geoDetectionMethod: 'geoip_mmdb',
    geoProvider: 'DB-IP Country Lite',
    geoDatabaseVersion: activeVersion,
    status: 'active',
    bandwidthLimitMB: 2048,
    usedBandwidthMB: 0,
    maxConcurrentTasks: 5,
    currentActiveTasks: 0,
    healthScore: 1,
    lastSeenAt: new Date(),
  });

  sockNodeA = {
    id: `${runId}_sock_a`,
    user: nodeOwnerA,
    node: nodeA,
    connected: true,
    handshake: { address: '154.192.0.1', headers: {} },
    conn: { remoteAddress: '154.192.0.1' },
    join() {},
    emit() {},
    disconnect() {},
  };
  await connectNode(sockNodeA, nodeA);
});

afterEach(async () => {
  await NodeDevice.updateOne(
    { _id: nodeA._id },
    { $set: { status: 'active', currentActiveTasks: 0, lastSeenAt: new Date(), egressExpiresAt: new Date(Date.now() + 600_000) } }
  );
});

afterAll(async () => {
  for (const [k, v] of Object.entries(origEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (sockNodeA) await disconnectNode(sockNodeA, 'cleanup').catch(() => {});
  const userIds = [clientA?._id, clientB?._id, nodeOwnerA?._id, nodeOwnerB?._id, adminUser?._id].filter(Boolean);
  await Notification.deleteMany({ userId: { $in: userIds } });
  await CreditTransaction.deleteMany({ userId: { $in: userIds } });
  await RegionalUptimeRun.deleteMany({ monitorId: { $in: createdIds.uptimeMonitors } });
  await RegionalUptimeMonitor.deleteMany({ _id: { $in: createdIds.uptimeMonitors } });
  await ContentChangeRun.deleteMany({ monitorId: { $in: createdIds.contentMonitors } });
  await ContentChangeMonitor.deleteMany({ _id: { $in: createdIds.contentMonitors } });
  await EcommerceObservation.deleteMany({ monitorId: { $in: createdIds.ecommerceMonitors } });
  await EcommerceMonitor.deleteMany({ _id: { $in: createdIds.ecommerceMonitors } });
  const taskIds = await TestingTask.find({ clientId: { $in: userIds } }).distinct('_id');
  await TaskResult.deleteMany({ taskId: { $in: taskIds } });
  await TaskSession.deleteMany({ taskId: { $in: taskIds } });
  await RoutingSession.deleteMany({ taskId: { $in: taskIds } });
  await BandwidthUsage.deleteMany({ taskId: { $in: taskIds } });
  await TestingTask.deleteMany({ _id: { $in: taskIds } });
  await NodeDevice.deleteMany({ userId: { $in: userIds } });
  await Wallet.deleteMany({ userId: { $in: userIds } });
  await User.deleteMany({ _id: { $in: userIds } });
});

async function getPerRunCredits() {
  const est = await request(app)
    .post('/api/tasks/estimate')
    .set('Authorization', `Bearer ${tokenClientA}`)
    .send({ targetRegion: 'Pakistan', executionLimit: 1 });
  return est.body.quote.totalCredits;
}

async function makeActiveRoute(task) {
  task.status = 'running';
  task.assignedNodeId = nodeA._id;
  await task.save();
  nodeA.currentActiveTasks += 1;
  await nodeA.save();
  const { session: route } = await createRoutingSession({ taskId: task._id, clientId: task.clientId, nodeId: nodeA._id });
  await transitionRoutingSession(route._id, 'negotiating', { reason: 'test', rotate: false });
  await transitionRoutingSession(route._id, 'active', { reason: 'test', rotate: false });
  return route;
}

describe('Client integration, monitor pause/resume, content-change settlement & security guards', () => {
  it('wires ContentChangeMonitor end-to-end through settleTaskResult, stores previews, and notifies on change', async () => {
    const perRun = await getPerRunCredits();
    const createRes = await request(app)
      .post('/api/content-change-monitors')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', `${runId}_ccm_1`)
      .send({
        targetUrl: 'https://example.com/feed.txt',
        targetRegion: 'Pakistan',
        intervalMinutes: 5,
        maxRuns: 3,
        creditBudget: perRun * 3,
      });
    expect(createRes.status).toBe(201);
    const monitorId = createRes.body.monitor._id;
    createdIds.contentMonitors.push(monitorId);

    // Run 1: baseline observation
    const r1 = await scheduleNextContentChangeRun(monitorId, new Date());
    expect(r1).not.toBeNull();
    const route1 = await makeActiveRoute(r1.task);
    const body1 = '{"version":1,"status":"ok"}';
    await settleTaskResult(route1._id, {
      contractVersion: 1,
      serviceType: 'PUBLIC_DATA_FETCH',
      taskId: String(r1.task._id),
      routingSessionId: String(route1._id),
      nodeId: String(nodeA._id),
      targetRegion: r1.task.targetRegion,
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 120,
      bandwidthUsedMB: 0.01,
      uploadBandwidthMB: 0.002,
      executedAt: new Date().toISOString(),
      resultData: {
        schemaVersion: 1,
        httpStatus: 200,
        finalUrl: 'https://example.com/feed.txt',
        contentType: 'application/json',
        content: body1,
        responseSizeBytes: Buffer.byteLength(body1, 'utf8'),
        ttfbMs: 40,
        totalTimeMs: 120,
        error: null,
      },
    });

    // Run 2: changed payload
    const r2 = await scheduleNextContentChangeRun(monitorId, new Date(Date.now() + 600_000));
    expect(r2).not.toBeNull();
    const route2 = await makeActiveRoute(r2.task);
    const body2 = '{"version":2,"status":"changed"}';
    await settleTaskResult(route2._id, {
      contractVersion: 1,
      serviceType: 'PUBLIC_DATA_FETCH',
      taskId: String(r2.task._id),
      routingSessionId: String(route2._id),
      nodeId: String(nodeA._id),
      targetRegion: r2.task.targetRegion,
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 145,
      bandwidthUsedMB: 0.01,
      uploadBandwidthMB: 0.002,
      executedAt: new Date().toISOString(),
      resultData: {
        schemaVersion: 1,
        httpStatus: 200,
        finalUrl: 'https://example.com/feed.txt',
        contentType: 'application/json',
        content: body2,
        responseSizeBytes: Buffer.byteLength(body2, 'utf8'),
        ttfbMs: 45,
        totalTimeMs: 145,
        error: null,
      },
    });

    const detailRes = await request(app)
      .get(`/api/content-change-monitors/${monitorId}`)
      .set('Authorization', `Bearer ${tokenClientA}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.monitor.changeStatus).toBe('changed');
    expect(detailRes.body.monitor.totalChanges).toBe(1);
    expect(detailRes.body.monitor.inFlightRuns).toBe(0);
    expect(detailRes.body.monitor.baselineContentPreview).toBe(body1);
    expect(detailRes.body.monitor.lastContentPreview).toBe(body2);
    expect(detailRes.body.runs[0].status).toBe('changed');

    const changeNote = await Notification.findOne({
      userId: clientA._id,
      type: 'monitor_change',
      relatedType: 'content_monitor',
      relatedId: monitorId,
    });
    expect(changeNote).not.toBeNull();
    expect(changeNote.link).toBe(`/client/content-monitors/${monitorId}`);
    await request(app).delete(`/api/content-change-monitors/${monitorId}`).set('Authorization', `Bearer ${tokenClientA}`);
  });

  it('supports pause, resume, and cancel-from-paused across uptime, content, and ecommerce monitors', async () => {
    const perRun = await getPerRunCredits();
    const upCreate = await request(app)
      .post('/api/uptime-monitors')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', `${runId}_up_pause`)
      .send({ targetUrl: 'https://example.com/health', targetRegion: 'Pakistan', expectedStatusCode: 200, intervalMinutes: 5, maxRuns: 4, creditBudget: perRun * 4 });
    expect(upCreate.status).toBe(201);
    const upId = upCreate.body.monitor._id;
    createdIds.uptimeMonitors.push(upId);

    // Pause stops scheduling and keeps budget intact
    expect((await request(app).put(`/api/uptime-monitors/${upId}/pause`).set('Authorization', `Bearer ${tokenClientB}`)).status).toBe(404);
    const upPause = await request(app).put(`/api/uptime-monitors/${upId}/pause`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(upPause.status).toBe(200);
    expect(upPause.body.paused).toBe(true);
    expect(upPause.body.monitor.status).toBe('paused');
    expect(upPause.body.monitor.availableCredits).toBe(perRun * 4);
    const tickPaused = await runRegionalUptimeSchedulerTick(new Date(Date.now() + 3600_000));
    expect(tickPaused.scheduled).toBe(0);

    // Resume then pause again, then cancel from paused and verify refund
    const upResume = await request(app).put(`/api/uptime-monitors/${upId}/resume`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(upResume.status).toBe(200);
    expect(upResume.body.resumed).toBe(true);
    expect(upResume.body.monitor.status).toBe('active');
    await request(app).put(`/api/uptime-monitors/${upId}/pause`).set('Authorization', `Bearer ${tokenClientA}`);
    const upCancel = await request(app).delete(`/api/uptime-monitors/${upId}`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(upCancel.status).toBe(200);
    expect(upCancel.body.cancelled).toBe(true);
    expect(upCancel.body.monitor.status).toBe('cancelled');
    expect(upCancel.body.monitor.refundedCredits).toBe(perRun * 4);

    // Content change pause/resume
    const ccmCreate = await request(app)
      .post('/api/content-change-monitors')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', `${runId}_ccm_pause`)
      .send({ targetUrl: 'https://example.com/status.txt', targetRegion: 'Pakistan', intervalMinutes: 5, maxRuns: 2, creditBudget: perRun * 2 });
    const ccmId = ccmCreate.body.monitor._id;
    createdIds.contentMonitors.push(ccmId);
    const ccmPause = await request(app).put(`/api/content-change-monitors/${ccmId}/pause`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(ccmPause.body.monitor.status).toBe('paused');
    await runContentChangeSchedulerTick(new Date(Date.now() + 3600_000));
    expect(await ContentChangeRun.countDocuments({ monitorId: ccmId })).toBe(0);
    const ccmResume = await request(app).put(`/api/content-change-monitors/${ccmId}/resume`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(ccmResume.body.monitor.status).toBe('active');
    await request(app).delete(`/api/content-change-monitors/${ccmId}`).set('Authorization', `Bearer ${tokenClientA}`);

    // Ecommerce pause/resume
    const ecoCreate = await request(app)
      .post('/api/ecommerce-monitors')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', `${runId}_eco_pause`)
      .send({
        productName: 'Test Item',
        productUrl: 'https://example.com/product.json',
        targetRegion: 'Pakistan',
        priceFieldPath: 'price',
        stockFieldPath: 'inStock',
        currency: 'USD',
        intervalMinutes: 5,
        maxRuns: 3,
        creditBudget: perRun * 3,
      });
    expect(ecoCreate.status).toBe(201);
    const ecoId = ecoCreate.body.monitor._id;
    createdIds.ecommerceMonitors.push(ecoId);
    const ecoPause = await request(app).put(`/api/ecommerce-monitors/${ecoId}/pause`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(ecoPause.body.monitor.status).toBe('paused');
    expect((await runEcommerceMonitorSchedulerTick(new Date(Date.now() + 3600_000))).scheduled).toBe(0);
    const ecoResume = await request(app).put(`/api/ecommerce-monitors/${ecoId}/resume`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(ecoResume.body.monitor.status).toBe('active');
    const ecoCancel = await request(app).delete(`/api/ecommerce-monitors/${ecoId}`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(ecoCancel.body.monitor.refundedCredits).toBe(perRun * 3);
  });

  it('tracks regional uptime outage and recovery incidents and emits notifications', async () => {
    const perRun = await getPerRunCredits();
    const upCreate = await request(app)
      .post('/api/uptime-monitors')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', `${runId}_up_inc`)
      .send({ targetUrl: 'https://example.com/ping', targetRegion: 'Pakistan', expectedStatusCode: 200, intervalMinutes: 5, maxRuns: 4, creditBudget: perRun * 4 });
    const upId = upCreate.body.monitor._id;
    createdIds.uptimeMonitors.push(upId);

    // Run 1: outage (503 != 200)
    const r1 = await scheduleNextRegionalUptimeRun(upId, new Date());
    const route1 = await makeActiveRoute(r1.task);
    await settleTaskResult(route1._id, {
      taskId: String(r1.task._id), routingSessionId: String(route1._id), targetRegion: r1.task.targetRegion,
      success: false, successRate: 0, statusCode: 503, latencyMs: 210, downloadBandwidthMB: 0.01, uploadBandwidthMB: 0.002,
      resultData: { schemaVersion: 2, requestedExecutions: 1, attemptedExecutions: 1, completedExecutions: 0, totalDurationMs: 210, executions: [{ execution: 1, success: false, statusCode: 503, latencyMs: 210, responseSizeBytes: 0, error: 'HTTP 503' }] },
    });

    // Other places look first. The alarm goes out once they had their time to answer.
    await processUptimeAlarms(new Date());
    await processUptimeAlarms(new Date(Date.now() + 120_000));

    // Run 2: recovered (200)
    const r2 = await scheduleNextRegionalUptimeRun(upId, new Date(Date.now() + 600_000));
    const route2 = await makeActiveRoute(r2.task);
    await settleTaskResult(route2._id, {
      taskId: String(r2.task._id), routingSessionId: String(route2._id), targetRegion: r2.task.targetRegion,
      success: true, successRate: 100, statusCode: 200, latencyMs: 95, downloadBandwidthMB: 0.01, uploadBandwidthMB: 0.002,
      resultData: { schemaVersion: 2, requestedExecutions: 1, attemptedExecutions: 1, completedExecutions: 1, totalDurationMs: 95, executions: [{ execution: 1, success: true, statusCode: 200, latencyMs: 95, responseSizeBytes: 512 }] },
    });

    const detail = await request(app).get(`/api/uptime-monitors/${upId}`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(detail.status).toBe(200);
    expect(detail.body.summary.incidents).toHaveLength(1);
    expect(detail.body.summary.incidents[0]).toMatchObject({
      ongoing: false,
      checkCount: 1,
      lastHttpStatus: 503,
    });
    expect(await Notification.exists({ userId: clientA._id, type: 'monitor_outage', relatedId: upId })).toBeTruthy();
    expect(await Notification.exists({ userId: clientA._id, type: 'monitor_recovery', relatedId: upId })).toBeTruthy();
  });

  it('supports Results Center search/date/ecommerce filters, dashboard KPIs, notifications unread-count & redacts observedNodeIp', async () => {
    const taskRes = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .send({ targetUrl: 'https://example.com/search-target', serviceType: 'performance_testing', targetRegion: 'Pakistan', executionLimit: 1 });
    expect(taskRes.status).toBe(201);
    const taskId = taskRes.body.task._id;
    createdIds.tasks.push(taskId);
    const memQueue = getMemoryQueue();
    const deadline = Date.now() + 3000;
    while ((memQueue.isProcessing || memQueue.jobs.some((j) => String(j.data?.taskId) === String(taskId))) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    memQueue.jobs = memQueue.jobs.filter((j) => String(j.data?.taskId) !== String(taskId));
    const taskDoc = await TestingTask.findById(taskId);
    const route = await makeActiveRoute(taskDoc);
    await settleTaskResult(route._id, {
      taskId: String(taskId), routingSessionId: String(route._id), targetRegion: 'Pakistan',
      success: true, successRate: 100, statusCode: 200, latencyMs: 110, downloadBandwidthMB: 0.01, uploadBandwidthMB: 0.002,
      resultData: { schemaVersion: 2, requestedExecutions: 1, attemptedExecutions: 1, completedExecutions: 1, totalDurationMs: 110, executions: [{ execution: 1, success: true, statusCode: 200, latencyMs: 110, responseSizeBytes: 400 }] },
    });

    const today = new Date().toISOString().slice(0, 10);
    const resultsRes = await request(app)
      .get(`/api/tasks/results?q=search-target&from=${today}&to=${today}`)
      .set('Authorization', `Bearer ${tokenClientA}`);
    expect(resultsRes.status).toBe(200);
    expect(resultsRes.body.total).toBe(1);
    expect(resultsRes.body.tasks[0].evidence.observedNodeIp).toBeNull();

    const detailRes = await request(app)
      .get(`/api/tasks/${taskId}`)
      .set('Authorization', `Bearer ${tokenClientA}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.result.observedNodeIp).toBeUndefined();
    expect(detailRes.body.evidence.observedNodeIp).toBeNull();

    const dashRes = await request(app)
      .get('/api/tasks/client/dashboard')
      .set('Authorization', `Bearer ${tokenClientA}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.totalTasks).toBeGreaterThanOrEqual(1);
    expect(dashRes.body.capabilities.allocationMode).toBe('analytical_fallback');
    expect(Array.isArray(dashRes.body.recentTransactions)).toBe(true);
    expect(typeof dashRes.body.unreadNotifications).toBe('number');

    const unreadRes = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', `Bearer ${tokenClientA}`);
    expect(unreadRes.status).toBe(200);
    expect(unreadRes.body.unreadCount).toBeGreaterThanOrEqual(1);

    // Ownership hardening on dev task/session routes, node pause/resume & admin proof ID check
    expect((await request(app).put(`/api/tasks/${taskId}/start`).set('Authorization', `Bearer ${tokenNodeB}`)).status).toBe(403);
    const sess = await TaskSession.findOne({ taskId });
    expect((await request(app).put(`/api/sessions/${sess._id}/start`).set('Authorization', `Bearer ${tokenNodeB}`)).status).toBe(403);
    expect((await request(app).put('/api/node/pause').set('Authorization', `Bearer ${tokenClientA}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/payments/top-ups/bad-id/proof').set('Authorization', `Bearer ${tokenAdmin}`)).status).toBe(400);

    // Phase 4 & 5: Task details include execution timeline, billing ledger, executed egress country, and zero routing tokens
    expect(detailRes.body.task.assignedNodeId.egressCountryCode).toBe('PK');
    expect(detailRes.body.task.assignedNodeId.egressIp).toBeUndefined();
    expect(detailRes.body.timeline).toBeTruthy();
    expect(detailRes.body.timeline.routingStatus).toBe('completed');
    expect(Array.isArray(detailRes.body.timeline.stateHistory)).toBe(true);
    expect(detailRes.body.billing).toBeTruthy();
    expect(Array.isArray(detailRes.body.billing.transactions)).toBe(true);
    expect(detailRes.body.billing.transactions.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(detailRes.body)).not.toContain('routingToken');
    expect(JSON.stringify(detailRes.body)).not.toContain('154.192');
  });

  it('supports Idempotency-Key deduplication on POST /api/tasks, rejects payload mismatch, and exposes honest GET /api/tasks/service-status', async () => {
    const beforeWallet = await Wallet.findOne({ userId: clientA._id }).lean();
    const idemKey = `${runId}_task_idem_1`;
    const body = {
      targetUrl: 'https://example.com/idempotent-check',
      serviceType: 'performance_testing',
      targetRegion: 'Pakistan',
      executionLimit: 1,
    };

    const first = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', idemKey)
      .send(body);
    expect(first.status).toBe(201);
    const createdId = first.body.task._id;
    createdIds.tasks.push(createdId);

    const retry = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', idemKey)
      .send(body);
    expect(retry.status).toBe(200);
    expect(retry.body.deduplicated).toBe(true);
    expect(retry.body.task._id).toBe(createdId);

    const mismatch = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', idemKey)
      .send({ ...body, executionLimit: 2 });
    expect(mismatch.status).toBe(409);

    const afterWallet = await Wallet.findOne({ userId: clientA._id }).lean();
    const debits = await CreditTransaction.find({ taskId: createdId, type: 'debit' }).lean();
    expect(debits).toHaveLength(1);
    expect(beforeWallet.balance - afterWallet.balance).toBe(debits[0].amount);

    const memQueue = getMemoryQueue();
    const deadline = Date.now() + 3000;
    while ((memQueue.isProcessing || memQueue.jobs.some((j) => String(j.data?.taskId) === String(createdId))) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    memQueue.jobs = memQueue.jobs.filter((j) => String(j.data?.taskId) !== String(createdId));

    // Phase 8: Live service status readiness endpoint exposes honest statuses and zero secrets
    const statusRes = await request(app)
      .get('/api/tasks/service-status')
      .set('Authorization', `Bearer ${tokenClientA}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.source).toBe('live_backend_config');
    expect(statusRes.body.connectedNodesCount).toBeGreaterThanOrEqual(1);
    const serviceMap = new Map(statusRes.body.services.map((s) => [s.id, s]));
    expect(serviceMap.get('performance_testing')?.status).toBe('available');
    expect(serviceMap.get('PUBLIC_DATA_FETCH')?.statusLabel).toBe('Available');
    expect(serviceMap.get('BROWSER_PAGE_INSPECT')?.status).toBe('coming_soon');
    expect(serviceMap.get('BROWSER_PAGE_INSPECT')?.statusLabel).toBe('Coming soon');
    expect(statusRes.body.capabilities?.browserPageInspectEnabled).toBe(false);
    expect(Array.isArray(statusRes.body.infrastructure)).toBe(true);
    const rawJson = JSON.stringify(statusRes.body);
    expect(rawJson).not.toMatch(/JWT_SECRET|SMTP_PASS|TWILIO_AUTH_TOKEN|TURN_CREDENTIAL/);

    // Historical monitor list endpoints always succeed even when creation flags vary
    for (const ep of ['/api/uptime-monitors', '/api/content-change-monitors', '/api/ecommerce-monitors']) {
      const listRes = await request(app).get(ep).set('Authorization', `Bearer ${tokenClientA}`);
      expect(listRes.status).toBe(200);
      expect(Array.isArray(listRes.body.monitors)).toBe(true);
    }
  });
});
