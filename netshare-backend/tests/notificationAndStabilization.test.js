import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import Notification from '../models/Notification.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import CollectedDocument from '../models/CollectedDocument.js';
import MarketplaceOrder from '../models/MarketplaceOrder.js';
import MarketplaceProduct from '../models/MarketplaceProduct.js';
import CreditTransaction from '../models/CreditTransaction.js';
import userRoutes from '../routes/userRoutes.js';
import { notificationRoutes } from '../routes/operationsRoutes.js';
import adminRoutes from '../routes/adminRoutes.js';
import generateToken from '../utils/generateToken.js';
import { resetEmailDiagnosticsForTests } from '../services/emailService.js';
import {
  dispatchNotificationEmailOnce,
  notifyAndPush,
  reconcileNotifications,
} from '../services/notificationService.js';
import {
  recoverPersistedTasks,
  resetRecoveryTrackingForTesting,
} from '../services/taskRecoveryService.js';
import { claimTaskOnNode } from '../services/allocationClaimService.js';
import { enqueueTask } from '../services/taskQueueService.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { handleTaskFailure } from '../services/secureTaskRoutingService.js';
import { runCleanup } from '../scripts/cleanupProductionData.mjs';

const app = express();
app.use(express.json());
app.use('/api/users', userRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/admin', adminRoutes);

const authHeader = (user) => ({ Authorization: `Bearer ${generateToken(user)}` });

const waitForValue = async (fn, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  return fn();
};

describe('Production Stabilization, Notification Control & Cleanup Regression Suite', () => {
  const createdUserIds = [];
  const createdNodeIds = [];
  const createdTaskIds = [];
  const createdMonitorIds = [];
  const createdOrderIds = [];
  const createdProductIds = [];
  const origFetch = globalThis.fetch;

  let clientUser;
  let nodeOwnerUser;
  let adminUser;
  let otherClientUser;
  let realNode;

  const trackUser = (u) => {
    if (u?._id) createdUserIds.push(u._id);
    return u;
  };

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    await Promise.all([
      User.init(),
      Wallet.init(),
      NodeDevice.init(),
      TestingTask.init(),
      Notification.init(),
      MarketplaceOrder.init(),
      CollectedDocument.init(),
    ]);

    const suffix = Date.now();
    clientUser = trackUser(await User.create({
      name: 'Stabilization Client',
      email: `stab_client_${suffix}@gmail.com`,
      password: 'hashed_password_value',
      role: 'platform_client',
      isVerified: true,
    }));
    nodeOwnerUser = trackUser(await User.create({
      name: 'Stabilization Node Owner',
      email: `stab_node_${suffix}@gmail.com`,
      password: 'hashed_password_value',
      role: 'node_participant',
      isVerified: true,
    }));
    adminUser = trackUser(await User.create({
      name: 'Stabilization Admin',
      email: `stab_admin_${suffix}@gmail.com`,
      password: 'hashed_password_value',
      role: 'admin',
      isVerified: true,
    }));
    otherClientUser = trackUser(await User.create({
      name: 'Other Client',
      email: `stab_other_${suffix}@gmail.com`,
      password: 'hashed_password_value',
      role: 'platform_client',
      isVerified: true,
    }));

    await Wallet.create([
      { userId: clientUser._id, balance: 500, balanceSubunits: 50000, spentCredits: 0 },
      { userId: nodeOwnerUser._id, balance: 20, balanceSubunits: 2000, earnedCredits: 20, withdrawableCredits: 20, withdrawableSubunits: 2000 },
      { userId: adminUser._id, balance: 0, balanceSubunits: 0 },
      { userId: otherClientUser._id, balance: 100, balanceSubunits: 10000 },
    ]);

    realNode = await NodeDevice.create({
      userId: nodeOwnerUser._id,
      deviceName: `Real Stabilization Node ${suffix}`,
      region: 'PK',
      countryCode: 'PK',
      countryName: 'Pakistan',
      status: 'active',
      maxConcurrentTasks: 4,
      currentActiveTasks: 0,
      lastSeenAt: new Date(),
    });
    createdNodeIds.push(realNode._id);
  }, 120000);

  beforeEach(() => {
    vi.unstubAllEnvs();
    globalThis.fetch = origFetch;
    resetEmailDiagnosticsForTests();
    resetRecoveryTrackingForTesting();
  });

  afterAll(async () => {
    globalThis.fetch = origFetch;
    vi.unstubAllEnvs();
    if (createdTaskIds.length) {
      await Notification.deleteMany({ relatedId: { $in: createdTaskIds } });
      await TaskSession.deleteMany({ taskId: { $in: createdTaskIds } });
      await RoutingSession.deleteMany({ taskId: { $in: createdTaskIds } });
      await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
    }
    if (createdMonitorIds.length) {
      await RegionalUptimeMonitor.deleteMany({ _id: { $in: createdMonitorIds } });
    }
    if (createdOrderIds.length) {
      await MarketplaceOrder.deleteMany({ _id: { $in: createdOrderIds } });
    }
    if (createdProductIds.length) {
      await MarketplaceProduct.deleteMany({ _id: { $in: createdProductIds } });
    }
    if (createdNodeIds.length) {
      await NodeDevice.deleteMany({ _id: { $in: createdNodeIds } });
    }
    if (createdUserIds.length) {
      await CreditTransaction.deleteMany({ userId: { $in: createdUserIds } });
      await Notification.deleteMany({ userId: { $in: createdUserIds } });
      await Wallet.deleteMany({ userId: { $in: createdUserIds } });
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
  });

  const stubBrevoProvider = () => {
    const sentEmails = [];
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('EMAIL_PROVIDER', 'brevo');
    vi.stubEnv('EMAIL_API_KEY', 'xkeysib-test-stabilization-key');
    vi.stubEnv('EMAIL_FROM', 'noreply@netshare.test');
    vi.stubEnv('SMTP_ENABLED', 'false');

    globalThis.fetch = vi.fn(async (url, options = {}) => {
      if (String(url).includes('brevo.com')) {
        const body = JSON.parse(options.body || '{}');
        sentEmails.push(body);
        return new Response(JSON.stringify({ messageId: `<brevo-${sentEmails.length}@test>` }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return origFetch(url, options);
    });
    return sentEmails;
  };

  it('rejects expired and missing-owner tasks during claim and safely retires backlog without flooding emails', async () => {
    const sentEmails = stubBrevoProvider();

    const deletedOwnerId = new mongoose.Types.ObjectId();
    const expiredTask = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: 'https://example.com',
      targetRegion: 'PK',
      serviceType: 'performance_testing',
      executionLimit: 1,
      estimatedCost: 12,
      status: 'pending',
      expiresAt: new Date(Date.now() - 60_000),
      createdAt: new Date(Date.now() - 2 * 3600_000),
      updatedAt: new Date(Date.now() - 2 * 3600_000),
    });
    const orphanTask = await TestingTask.create({
      clientId: deletedOwnerId,
      targetUrl: 'https://example.com',
      targetRegion: 'PK',
      serviceType: 'performance_testing',
      executionLimit: 1,
      estimatedCost: 12,
      status: 'pending',
      createdAt: new Date(Date.now() - 3 * 3600_000),
      updatedAt: new Date(Date.now() - 3 * 3600_000),
    });
    createdTaskIds.push(expiredTask._id, orphanTask._id);

    // Neither expired nor orphaned tasks may be claimed or enqueued
    const enqueueExpired = await enqueueTask(expiredTask);
    expect(enqueueExpired).toMatchObject({ skippedExpired: true });
    const claimedExpired = await claimTaskOnNode(expiredTask._id, realNode._id, 'PK');
    expect(claimedExpired).toBeNull();
    await expect(claimTaskOnNode(orphanTask._id, realNode._id, 'PK')).rejects.toThrow(/owner unavailable/i);

    // Recovery retires historical backlog and missing-owner tasks cleanly
    const firstRecovery = await recoverPersistedTasks(new Date());
    expect(firstRecovery.failed).toBeGreaterThanOrEqual(2);
    expect(firstRecovery.queued).toBe(0);

    const refreshedExpired = await TestingTask.findById(expiredTask._id).lean();
    const refreshedOrphan = await TestingTask.findById(orphanTask._id).lean();
    expect(refreshedExpired.status).toBe('failed');
    expect(refreshedOrphan.status).toBe('failed');

    // Second recovery pass does not re-queue or duplicate anything
    const secondRecovery = await recoverPersistedTasks(new Date());
    expect(secondRecovery.failed).toBe(0);
    expect(secondRecovery.queued).toBe(0);

    // Historical backlog cleanup suppressed emails and notifications
    expect(sentEmails.length).toBe(0);
  });

  it('prevents cross-user client task notifications to node owners and bounds reconcileNotifications lookback', async () => {
    const sentEmails = stubBrevoProvider();

    const oldCompletedTask = await TestingTask.create({
      clientId: clientUser._id,
      assignedNodeId: realNode._id,
      targetUrl: 'https://example.com',
      targetRegion: 'PK',
      serviceType: 'performance_testing',
      executionLimit: 1,
      estimatedCost: 10,
      status: 'settled',
      createdAt: new Date(Date.now() - 2 * 3600_000),
      updatedAt: new Date(Date.now() - 2 * 3600_000),
    });
    createdTaskIds.push(oldCompletedTask._id);

    await reconcileNotifications();

    const nodeTaskLeaks = await Notification.countDocuments({
      userId: nodeOwnerUser._id,
      relatedType: 'task',
      relatedId: oldCompletedTask._id,
    });
    expect(nodeTaskLeaks).toBe(0);
    expect(sentEmails.length).toBe(0);
  });

  it('defaults task completion and failure emails to off (in-app only) and honors explicit opt-in via API', async () => {
    const sentEmails = stubBrevoProvider();

    // Confirm defaults in GET /api/users/notification-preferences
    const prefsRes = await request(app)
      .get('/api/users/notification-preferences')
      .set(authHeader(clientUser))
      .expect(200);

    expect(prefsRes.body.notificationPreferences).toMatchObject({
      emailAlerts: true,
      taskCompletionEmails: false,
      taskFailureEmails: false,
      researchProjectEmails: true,
      priceAlertEmails: true,
      uptimeAlertEmails: true,
      contentChangeEmails: true,
      sslAlertEmails: true,
      monitoringSummaryEmails: false,
    });

    // 1. Complete a task with default preferences -> 1 client in-app notif, 1 node earnings notif, 0 emails
    const task1 = await TestingTask.create({
      clientId: clientUser._id,
      assignedNodeId: realNode._id,
      targetUrl: 'https://example.com',
      targetRegion: 'PK',
      serviceType: 'performance_testing',
      executionLimit: 1,
      estimatedCost: 12,
      status: 'assigned',
      executionAttempts: 1,
    });
    createdTaskIds.push(task1._id);
    const { session: route1 } = await createRoutingSession({
      taskId: task1._id,
      nodeId: realNode._id,
      clientId: clientUser._id,
    });
    await RoutingSession.updateOne({ _id: route1._id }, { $set: { status: 'active' } });
    await settleTaskResult(route1._id, {
      taskId: String(task1._id),
      serviceType: 'performance_testing',
      success: true,
      statusCode: 200,
      latencyMs: 140,
      responseSize: 512,
      bandwidthUsedMB: 0.01,
    });

    await new Promise((r) => setTimeout(r, 80));

    const clientNotifs1 = await Notification.find({ userId: clientUser._id, relatedId: task1._id }).lean();
    const nodeNotifs1 = await Notification.find({ userId: nodeOwnerUser._id, relatedId: task1._id }).lean();
    expect(clientNotifs1).toHaveLength(1);
    expect(clientNotifs1[0].type).toBe('task_status');
    expect(clientNotifs1[0].emailStatus).toBe('skipped');

    expect(nodeNotifs1).toHaveLength(1);
    expect(nodeNotifs1[0].type).toBe('node_earnings');
    expect(nodeNotifs1[0].link).toBe('/node/wallet');
    expect(sentEmails.length).toBe(0);

    // 2. Client explicitly enables taskCompletionEmails & taskFailureEmails via UI endpoint
    const updateRes = await request(app)
      .put('/api/users/notification-preferences')
      .set(authHeader(clientUser))
      .send({ taskCompletionEmails: true, taskFailureEmails: true })
      .expect(200);
    expect(updateRes.body.notificationPreferences.taskCompletionEmails).toBe(true);
    expect(updateRes.body.notificationPreferences.taskFailureEmails).toBe(true);

    const task2 = await TestingTask.create({
      clientId: clientUser._id,
      assignedNodeId: realNode._id,
      targetUrl: 'https://example.org',
      targetRegion: 'PK',
      serviceType: 'performance_testing',
      executionLimit: 1,
      estimatedCost: 10,
      status: 'assigned',
      executionAttempts: 1,
    });
    createdTaskIds.push(task2._id);
    const { session: route2 } = await createRoutingSession({
      taskId: task2._id,
      nodeId: realNode._id,
      clientId: clientUser._id,
    });
    await RoutingSession.updateOne({ _id: route2._id }, { $set: { status: 'active' } });
    await handleTaskFailure(route2._id, task2._id, 'target_timeout', 'Simulated timeout');

    await new Promise((r) => setTimeout(r, 80));

    // Client received failure + refund in-app notifications, and exactly ONE failure email (not refund email!)
    const clientFailureNotif = await waitForValue(async () => {
      const doc = await Notification.findOne({
        userId: clientUser._id,
        eventKey: `task:${task2._id}:failed`,
      }).lean();
      return doc && doc.emailStatus !== 'pending' && doc.emailStatus !== null ? doc : null;
    });
    expect(clientFailureNotif).toBeTruthy();
    expect(clientFailureNotif.emailStatus).toBe('accepted');
    expect(sentEmails.length).toBe(1);
    expect(sentEmails[0].to[0].email).toBe(clientUser.email);

    // Calling dispatchNotificationEmailOnce again never sends a duplicate email
    await dispatchNotificationEmailOnce(clientFailureNotif);
    expect(sentEmails.length).toBe(1);

    // 3. Stale optional notifications older than 15 minutes are skipped even if preferences are enabled
    const staleOptional = await notifyAndPush({
      userId: clientUser._id,
      eventKey: `task:${task2._id}:stale_test:completed`,
      type: 'task_status',
      title: 'Old Task Completed',
      relatedType: 'task',
      relatedId: task2._id,
      createdAt: new Date(Date.now() - 20 * 60_000),
      message: 'Historical backlog event',
    });
    const refreshedStale = await waitForValue(async () => {
      const doc = await Notification.findById(staleOptional._id).lean();
      return doc && doc.emailStatus !== null && doc.emailStatus !== 'pending' ? doc : null;
    });
    expect(refreshedStale.emailStatus).toBe('skipped');
    expect(sentEmails.length).toBe(1);

    // 4. Critical transactional emails remain active even when master emailAlerts is false
    await request(app)
      .put('/api/users/notification-preferences')
      .set(authHeader(clientUser))
      .send({ emailAlerts: false })
      .expect(200);

    await notifyAndPush({
      userId: clientUser._id,
      eventKey: `security:test:${Date.now()}`,
      type: 'security_alert',
      title: 'Critical Security Alert',
      relatedType: 'security',
      message: 'Password updated',
    });
    await waitForValue(() => (sentEmails.length >= 2 ? true : null));
    expect(sentEmails.length).toBe(2);
  });

  it('supports PUT /api/notifications/:id/read with ownership isolation', async () => {
    const note = await notifyAndPush({
      userId: clientUser._id,
      eventKey: `test:read:${Date.now()}`,
      type: 'system_notice',
      title: 'Read Check',
      relatedType: 'wallet',
      skipEmail: true,
      message: 'Check read endpoint',
    });

    // Other client cannot mark it read
    await request(app)
      .put(`/api/notifications/${note._id}/read`)
      .set(authHeader(otherClientUser))
      .expect(404);

    // Owner marks it read cleanly via PUT (matching intelligenceApi fix)
    const readRes = await request(app)
      .put(`/api/notifications/${note._id}/read`)
      .set(authHeader(clientUser))
      .expect(200);
    expect(readRes.body.notification.status).toBe('read');
  });

  it('classifies synthetic users/nodes in cleanup dry-run while preserving financial/real accounts and dashboard metrics', async () => {
    // Seed 1 confirmed synthetic test user without financial history & 1 test user WITH order (must stay uncertain/untouched)
    const ts = Date.now();
    const dummyTestUser = trackUser(await User.create({
      name: 'Harness Dummy Worker',
      email: `node_worker_${ts}_99@example.com`,
      password: 'hashed_password_value',
      role: 'node_participant',
      isVerified: true,
    }));
    const financedTestUser = trackUser(await User.create({
      name: 'Financed Test Account',
      email: `sfpy_e2e_${ts}@netshare.test`,
      password: 'hashed_password_value',
      role: 'platform_client',
      isVerified: true,
    }));
    const dummyNode = await NodeDevice.create({
      userId: dummyTestUser._id,
      deviceName: 'Phase2A Test Node',
      region: 'us-east',
      status: 'active',
      lastSeenAt: new Date(Date.now() - 3600_000),
    });
    createdNodeIds.push(dummyNode._id);

    const product = await MarketplaceProduct.create({
      name: `[TEST] Item ${ts}`,
      description: 'Test product',
      category: 'subscription',
      fulfillmentType: 'digital_good',
      requiredCredits: 10,
      pricePkr: 100,
      stock: 5,
      status: 'active',
    });
    createdProductIds.push(product._id);
    const order = await MarketplaceOrder.create({
      userId: financedTestUser._id,
      productId: product._id,
      productName: product.name,
      quantity: 1,
      creditsSpent: 10,
      paymentMethod: 'credits',
      paymentStatus: 'paid',
      orderStatus: 'confirmed',
    });
    createdOrderIds.push(order._id);

    // Dry-run cleanup must NOT delete anything, must catch dummyTestUser & dummyNode, and must protect real/financed users
    const report = await runCleanup({ dryRun: true });
    expect(report.mode).toBe('DRY_RUN_READ_ONLY');
    expect(report.details.dummyUsers.some((u) => u.id === String(dummyTestUser._id))).toBe(true);
    expect(report.details.uncertainUsers.some((u) => u.id === String(financedTestUser._id))).toBe(true);
    expect(report.details.dummyUsers.some((u) => u.id === String(clientUser._id))).toBe(false);
    expect(report.details.dummyNodes.some((n) => n.id === String(dummyNode._id))).toBe(true);

    // Verify zero destructive deletions occurred during dry-run
    expect(await User.findById(dummyTestUser._id)).toBeTruthy();

    // Verify Admin Dashboard endpoint populates all expected keys cleanly & ignores stale dummyNode from activeNodes
    const dashRes = await request(app)
      .get('/api/admin/dashboard')
      .set(authHeader(adminUser))
      .expect(200);

    expect(dashRes.body.monitorsSummary).toHaveProperty('totalMonitors');
    expect(dashRes.body.intelligenceSummary).toHaveProperty('collectedDocuments');
    expect(dashRes.body.marketplaceSummary).toHaveProperty('totalOrders');
    expect(dashRes.body.marketplaceSummary.totalOrders).toBeGreaterThanOrEqual(1);
    // Fresh active count excludes the 1h-stale dummyNode
    expect(dashRes.body.activeNodes).toBe(1);
    expect(dashRes.body.totalNodes).toBeGreaterThanOrEqual(2);
  });
});
