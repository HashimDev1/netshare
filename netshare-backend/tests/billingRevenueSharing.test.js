import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { app } from '../server.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskSession from '../models/TaskSession.js';
import TaskResult from '../models/TaskResult.js';
import CreditTransaction from '../models/CreditTransaction.js';
import ExecutionSettlement from '../models/ExecutionSettlement.js';
import PricingPolicy from '../models/PricingPolicy.js';
import AdminLog from '../models/AdminLog.js';
import MarketplaceProduct from '../models/MarketplaceProduct.js';
import MarketplaceOrder from '../models/MarketplaceOrder.js';
import generateToken from '../utils/generateToken.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { addCredits, deductCredits } from '../services/walletService.js';
import { calculatePrice, invalidatePricingPolicyCache } from '../services/pricingService.js';
import { fromSubunits, splitRevenueSubunits, toSubunits } from '../services/creditPrecision.js';

describe('NetShare Billing, Credit Subunits, 70/30 Revenue Sharing & Admin Controls', () => {
  let client;
  let nodeUserA;
  let nodeUserB;
  let adminUser;
  let nodeA;
  let nodeB;
  let clientToken;
  let adminToken;
  let nodeAToken;

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    const ts = Date.now();
    [client, nodeUserA, nodeUserB, adminUser] = await User.create([
      { name: 'Bill Client', email: `bill_client_${ts}@netshare.local`, password: 'hashed_password_123', role: 'platform_client', isVerified: true, status: 'active' },
      { name: 'Bill Node A', email: `bill_node_a_${ts}@netshare.local`, password: 'hashed_password_123', role: 'node_participant', isVerified: true, status: 'active' },
      { name: 'Bill Node B', email: `bill_node_b_${ts}@netshare.local`, password: 'hashed_password_123', role: 'node_participant', isVerified: true, status: 'active' },
      { name: 'Bill Admin', email: `bill_admin_${ts}@netshare.local`, password: 'hashed_password_123', role: 'admin', isVerified: true, status: 'active' },
    ]);
    clientToken = generateToken(client._id);
    adminToken = generateToken(adminUser._id);
    nodeAToken = generateToken(nodeUserA._id);

    await Wallet.create([
      { userId: client._id, balance: 500, earnedCredits: 0, withdrawableCredits: 0, spentCredits: 0 },
      { userId: nodeUserA._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0, spentCredits: 0 },
      { userId: nodeUserB._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0, spentCredits: 0 },
      { userId: adminUser._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0, spentCredits: 0 },
    ]);

    const freshNow = new Date();
    const expires = new Date(Date.now() + 3600_000);
    [nodeA, nodeB] = await NodeDevice.create([
      {
        userId: nodeUserA._id,
        deviceName: `BillNodeA_${ts}`,
        deviceId: `bill_dev_a_${ts}`,
        region: 'Pakistan',
        countryCode: 'PK',
        countryName: 'Pakistan',
        egressCountryCode: 'PK',
        egressCountryName: 'Pakistan',
        egressVerified: true,
        egressDetectionMethod: 'backend_http_egress',
        geoDetectionMethod: 'ip_echo',
        egressDetectedAt: freshNow,
        egressExpiresAt: expires,
        egressConnectionClass: 'direct',
        geoConfidence: 'high',
        status: 'active',
        bandwidthLimitMB: 2048,
        usedBandwidthMB: 0,
        maxConcurrentTasks: 3,
        currentActiveTasks: 0,
        healthScore: 100,
        reliabilityScore: 98,
        lastSeenAt: freshNow,
      },
      {
        userId: nodeUserB._id,
        deviceName: `BillNodeB_${ts}`,
        deviceId: `bill_dev_b_${ts}`,
        region: 'Pakistan',
        countryCode: 'PK',
        countryName: 'Pakistan',
        egressCountryCode: 'PK',
        egressCountryName: 'Pakistan',
        egressVerified: true,
        egressDetectionMethod: 'backend_http_egress',
        geoDetectionMethod: 'ip_echo',
        egressDetectedAt: freshNow,
        egressExpiresAt: expires,
        egressConnectionClass: 'direct',
        geoConfidence: 'high',
        status: 'active',
        bandwidthLimitMB: 2048,
        usedBandwidthMB: 0,
        maxConcurrentTasks: 3,
        currentActiveTasks: 0,
        healthScore: 100,
        reliabilityScore: 95,
        lastSeenAt: freshNow,
      },
    ]);
  });

  afterAll(async () => {
    const userIds = [client?._id, nodeUserA?._id, nodeUserB?._id, adminUser?._id].filter(Boolean);
    const nodeIds = [nodeA?._id, nodeB?._id].filter(Boolean);
    await ExecutionSettlement.deleteMany({ $or: [{ clientId: { $in: userIds } }, { nodeUserId: { $in: userIds } }] });
    await TaskResult.deleteMany({ clientId: { $in: userIds } });
    await TaskSession.deleteMany({ clientId: { $in: userIds } });
    await TestingTask.deleteMany({ clientId: { $in: userIds } });
    await MarketplaceOrder.deleteMany({ userId: { $in: userIds } });
    await MarketplaceProduct.deleteMany({ createdBy: adminUser?._id });
    await CreditTransaction.deleteMany({ userId: { $in: userIds } });
    await PricingPolicy.deleteMany({ updatedBy: adminUser?._id });
    invalidatePricingPolicyCache();
    await AdminLog.deleteMany({ adminId: { $in: userIds } });
    await NodeDevice.deleteMany({ _id: { $in: nodeIds } });
    await Wallet.deleteMany({ userId: { $in: userIds } });
    await User.deleteMany({ _id: { $in: userIds } });
  });

  it('splits 12 credits with 70/30 share into exact 8.4 + 3.6 subunits with zero drift', () => {
    const split = splitRevenueSubunits(12, 70);
    expect(split.eligibleChargeSubunits).toBe(1200);
    expect(split.nodeRewardSubunits).toBe(840);
    expect(split.platformAllocationSubunits).toBe(360);
    expect(split.nodeRewardCredits).toBe(8.4);
    expect(split.platformAllocationCredits).toBe(3.6);
    expect(fromSubunits(split.nodeRewardSubunits + split.platformAllocationSubunits)).toBe(12);

    const quote = calculatePrice({
      executionLimit: 5,
      region: 'Pakistan',
      serviceType: 'PUBLIC_DATA_FETCH',
      availability: { eligibleNodes: 1, availableSlots: 1, averageReliability: 100, averageLatencyMs: 50 },
      activeDemand: 0,
    });
    expect(quote.revenueAllocation.nodeRevenueSharePercent).toBe(70);
    expect(quote.revenueAllocation.platformRevenueSharePercent).toBe(30);
    expect(
      toSubunits(quote.revenueAllocation.totalNodeRewardPool) +
      toSubunits(quote.revenueAllocation.totalPlatformAllocation)
    ).toBe(toSubunits(quote.totalCredits));
  });

  it('settles a 12-credit PUBLIC_DATA_FETCH task as 8.4 node + 3.6 platform and prevents duplicate rewards', async () => {
    const task = await TestingTask.create({
      clientId: client._id,
      targetUrl: 'https://example.com',
      method: 'GET',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 12,
      assignedNodeId: nodeA._id,
      pricingSnapshot: {
        version: 'rule-v1',
        totalCredits: 12,
        revenueAllocation: { nodeRevenueSharePercent: 70, platformRevenueSharePercent: 30 },
      },
      status: 'running',
    });
    await deductCredits({
      userId: client._id,
      taskId: task._id,
      category: 'task_charge',
      amount: 12,
      description: 'Test task charge',
      idempotencyKey: `task-submission:${task._id}`,
    });
    const { session: route } = await createRoutingSession({ taskId: task._id, nodeId: nodeA._id, clientId: client._id });
    route.status = 'active';
    await route.save();
    await TaskSession.create({ taskId: task._id, clientId: client._id, nodeId: nodeA._id, sessionToken: `tok_${task._id}`, status: 'running' });

    const payload = {
      contractVersion: 1,
      serviceType: 'PUBLIC_DATA_FETCH',
      taskId: String(task._id),
      routingSessionId: String(route._id),
      nodeId: String(nodeA._id),
      executedAt: new Date().toISOString(),
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 180,
      bandwidthUsedMB: 0.001,
      uploadBandwidthMB: 0.0005,
      targetRegion: 'Pakistan',
      resultData: {
        schemaVersion: 1,
        finalUrl: 'https://example.com/',
        contentType: 'text/html',
        httpStatus: 200,
        responseSizeBytes: Buffer.byteLength('<!doctype html><html><body>Example</body></html>', 'utf8'),
        ttfbMs: 90,
        totalTimeMs: 180,
        content: '<!doctype html><html><body>Example</body></html>',
      },
    };

    const first = await settleTaskResult(String(route._id), payload);
    expect(first.settled).toBe(true);

    // Duplicate callback attempt
    const duplicate = await settleTaskResult(String(route._id), payload);
    expect(duplicate.settled).toBe(false);

    const nodeWallet = await Wallet.findOne({ userId: nodeUserA._id });
    expect(nodeWallet.balance).toBe(8.4);
    expect(nodeWallet.withdrawableCredits).toBe(8.4);

    const rewardCount = await CreditTransaction.countDocuments({ userId: nodeUserA._id, idempotencyKey: `task-reward:${task._id}` });
    expect(rewardCount).toBe(1);

    const settlementDoc = await ExecutionSettlement.findOne({ taskId: task._id });
    expect(settlementDoc.eligibleExecutionChargeCredits).toBe(12);
    expect(settlementDoc.nodeRewardCredits).toBe(8.4);
    expect(settlementDoc.platformAllocationCredits).toBe(3.6);
    expect(settlementDoc.nodeRevenueSharePercent).toBe(70);

    // Wallet API returns exact fractional balance & settlement breakdown on transaction detail
    const wRes = await request(app).get('/api/wallet').set('Authorization', `Bearer ${nodeAToken}`).expect(200);
    expect(wRes.body.eligibleWithdrawalBalance).toBe(8.4);

    const tx = await CreditTransaction.findOne({ idempotencyKey: `task-reward:${task._id}` });
    const txRes = await request(app).get(`/api/wallet/transactions/${tx._id}`).set('Authorization', `Bearer ${nodeAToken}`).expect(200);
    expect(txRes.body.transaction.settlement.nodeRewardCredits).toBe(8.4);
    expect(txRes.body.transaction.settlement.platformAllocationCredits).toBe(3.6);
  });

  it('rewards legitimate SSL checks discovering expired/untrusted certificates', async () => {
    const task = await TestingTask.create({
      clientId: client._id,
      targetUrl: 'https://example.com',
      method: 'GET',
      serviceType: 'SSL_CERTIFICATE_CHECK',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 10,
      assignedNodeId: nodeB._id,
      pricingSnapshot: { version: 'rule-v1', revenueAllocation: { nodeRevenueSharePercent: 70, platformRevenueSharePercent: 30 } },
      status: 'running',
    });
    const { session: route } = await createRoutingSession({ taskId: task._id, nodeId: nodeB._id, clientId: client._id });
    route.status = 'active';
    await route.save();
    await TaskSession.create({ taskId: task._id, clientId: client._id, nodeId: nodeB._id, sessionToken: `tok_${task._id}`, status: 'running' });

    const now = Date.now();
    await settleTaskResult(String(route._id), {
      contractVersion: 1,
      serviceType: 'SSL_CERTIFICATE_CHECK',
      taskId: String(task._id),
      routingSessionId: String(route._id),
      nodeId: String(nodeB._id),
      executedAt: new Date().toISOString(),
      success: true,
      successRate: 100,
      statusCode: 0,
      latencyMs: 95,
      bandwidthUsedMB: 0.01,
      uploadBandwidthMB: 0.01,
      targetRegion: 'Pakistan',
      resultData: {
        schemaVersion: 1,
        finalUrl: 'https://example.com',
        hostname: 'example.com',
        port: 443,
        trusted: false,
        trustError: 'Certificate expired 5 days ago',
        subject: 'CN=expired.example.com',
        issuer: 'CN=Test CA',
        fingerprintSha256: 'a'.repeat(64),
        validFrom: new Date(now - 95 * 86400_000).toISOString(),
        validTo: new Date(now - 5 * 86400_000).toISOString(),
        daysRemaining: -5,
        tlsProtocol: 'TLSv1.3',
        tlsHandshakeMs: 40,
        totalTimeMs: 95,
      },
    });

    const nodeBWallet = await Wallet.findOne({ userId: nodeUserB._id });
    expect(nodeBWallet.balance).toBe(7);
    const settlement = await ExecutionSettlement.findOne({ taskId: task._id });
    expect(settlement.nodeRewardCredits).toBe(7);
    expect(settlement.platformAllocationCredits).toBe(3);
  });

  it('audits historical 1-credit underpaid tasks via dry-run and applies idempotent compensation once', async () => {
    const legacyTask = await TestingTask.create({
      clientId: client._id,
      targetUrl: 'https://reactnative.dev/blog',
      method: 'GET',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 12,
      assignedNodeId: nodeA._id,
      status: 'settled',
    });
    await TaskResult.create({
      taskId: legacyTask._id,
      nodeId: nodeA._id,
      clientId: client._id,
      nodeUserId: nodeUserA._id,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetUrl: 'https://reactnative.dev/blog',
      success: true,
      statusCode: 200,
    });
    await addCredits({
      userId: nodeUserA._id,
      taskId: legacyTask._id,
      category: 'node_reward',
      amount: 1,
      description: 'Legacy 1 credit payout',
      idempotencyKey: `task-reward:${legacyTask._id}`,
      withdrawable: true,
    });

    const walletBeforeApply = await Wallet.findOne({ userId: nodeUserA._id });
    const dryRes = await request(app)
      .get(`/api/admin/billing/reconciliation?taskIds=${legacyTask._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(dryRes.body.underpaidCount).toBe(1);
    expect(dryRes.body.items[0].originalNodeReward).toBe(1);
    expect(dryRes.body.items[0].proposedCorrectedNodeReward).toBe(8.4);
    expect(dryRes.body.items[0].proposedAdjustment).toBe(7.4);
    expect(dryRes.body.items[0].alreadyReconciled).toBe(false);
    // Dry-run does not alter wallet
    expect((await Wallet.findOne({ userId: nodeUserA._id })).balance).toBe(walletBeforeApply.balance);

    // Apply once cleanly
    const applyRes = await request(app)
      .post('/api/admin/billing/reconciliation/apply')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        taskIds: [String(legacyTask._id)],
        reason: 'Compensate legacy 1-credit underpayment',
        confirmApply: true,
      })
      .expect(200);

    expect(applyRes.body.appliedCount).toBe(1);
    expect((await Wallet.findOne({ userId: nodeUserA._id })).balance).toBe(16.8); // 8.4 + 1 + 7.4

    // Repeat is idempotent
    const secondApply = await request(app)
      .post('/api/admin/billing/reconciliation/apply')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        taskIds: [String(legacyTask._id)],
        reason: 'Compensate duplicate attempt',
        confirmApply: true,
      })
      .expect(200);
    expect(secondApply.body.appliedCount).toBe(0);
    expect((await Wallet.findOne({ userId: nodeUserA._id })).balance).toBe(16.8);
  });

  it('publishes versioned admin pricing policy (requiring 100% sum) and reports financial ledger totals', async () => {
    const badRes = await request(app)
      .put('/api/admin/billing/pricing-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nodeRevenueSharePercent: 75,
        platformRevenueSharePercent: 30,
        changeNote: 'Invalid sum test',
        confirmChange: true,
      });
    expect(badRes.status).toBe(400);

    const okRes = await request(app)
      .put('/api/admin/billing/pricing-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nodeRevenueSharePercent: 75,
        platformRevenueSharePercent: 25,
        pkrPerCredit: 2,
        changeNote: 'Increase node share to 75 percent',
        confirmChange: true,
      })
      .expect(201);
    expect(okRes.body.activePolicy.nodeRevenueSharePercent).toBe(75);
    expect(okRes.body.activePolicy.platformRevenueSharePercent).toBe(25);
    expect(okRes.body.activePolicy.pkrPerCredit).toBe(2);

    const repRes = await request(app)
      .get('/api/admin/billing/financial-report')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(repRes.body.totals.totalEligibleExecutionCharges).toBeGreaterThanOrEqual(22);
    expect(repRes.body.totals.totalNodeRewards).toBeGreaterThanOrEqual(15.4);
    expect(repRes.body.totals.totalPlatformAllocations).toBeGreaterThanOrEqual(6.6);
    expect(repRes.body.ledgerNote).toMatch(/not realized PKR cash profit/i);

    // Reset back to 70/30 cleanly for subsequent runs
    await request(app)
      .put('/api/admin/billing/pricing-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nodeRevenueSharePercent: 70,
        platformRevenueSharePercent: 30,
        pkrPerCredit: 1,
        changeNote: 'Restore standard 70/30 policy',
        confirmChange: true,
      })
      .expect(201);
  });
});
