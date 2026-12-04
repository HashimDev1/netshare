import { beforeAll, afterAll, beforeEach, describe, it, expect } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { app } from '../server.js';
import config from '../config/env.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import RoutingSession from '../models/RoutingSession.js';
import CreditTransaction from '../models/CreditTransaction.js';
import generateToken from '../utils/generateToken.js';
import { claimTaskOnNode } from '../services/allocationClaimService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { abortAndroidRoutesForNode } from '../services/secureTaskRoutingService.js';
import { refundFailedTaskCredits } from '../services/walletService.js';
import { estimateTaskPrice } from '../services/pricingService.js';

let clientUser, nodeUserA, nodeUserB;
let nodeDeviceA, nodeDeviceB;
let clientWallet, nodeWalletA;
let createdUserIds = [];

const auth = user => ({ Authorization: `Bearer ${generateToken(user)}` });

beforeAll(async () => {
  for (const model of [User, Wallet, NodeDevice, TestingTask, TaskResult, RoutingSession, CreditTransaction]) {
    await model.init();
  }

  [clientUser, nodeUserA, nodeUserB] = await User.create([
    {
      name: 'Concurrency Client',
      email: `conc_client_${Date.now()}@test.io`,
      password: 'HashedPassword123!',
      role: 'platform_client',
      isVerified: true,
      authorizationVersion: 0,
      status: 'active',
    },
    {
      name: 'Concurrency Node A',
      email: `conc_node_a_${Date.now()}@test.io`,
      password: 'HashedPassword123!',
      role: 'node_participant',
      isVerified: true,
      authorizationVersion: 0,
      status: 'active',
    },
    {
      name: 'Concurrency Node B',
      email: `conc_node_b_${Date.now()}@test.io`,
      password: 'HashedPassword123!',
      role: 'node_participant',
      isVerified: true,
      authorizationVersion: 0,
      status: 'active',
    },
  ]);
  createdUserIds = [clientUser._id, nodeUserA._id, nodeUserB._id];

  [clientWallet, nodeWalletA] = await Wallet.create([
    { userId: clientUser._id, balance: 20, spentCredits: 0, earnedCredits: 0 },
    { userId: nodeUserA._id, balance: 10, spentCredits: 0, earnedCredits: 10, withdrawableCredits: 10 },
  ]);

  [nodeDeviceA, nodeDeviceB] = await NodeDevice.create([
    {
      userId: nodeUserA._id,
      deviceName: 'Conc-Node-A',
      region: 'PK',
      status: 'active',
      bandwidthLimitMB: 500,
      healthScore: 100,
      lastSeenAt: new Date(),
      maxConcurrentTasks: 2,
      currentActiveTasks: 0,
    },
    {
      userId: nodeUserB._id,
      deviceName: 'Conc-Node-B',
      region: 'PK',
      status: 'active',
      bandwidthLimitMB: 500,
      healthScore: 100,
      lastSeenAt: new Date(),
      maxConcurrentTasks: 2,
      currentActiveTasks: 0,
    },
  ]);
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await TestingTask.deleteMany({ clientId: { $in: createdUserIds } });
    await RoutingSession.deleteMany({ clientId: { $in: createdUserIds } });
    await TaskResult.deleteMany({ clientId: { $in: createdUserIds } });
    await CreditTransaction.deleteMany({ userId: { $in: createdUserIds } });
    await Wallet.deleteMany({ userId: { $in: createdUserIds } });
    await NodeDevice.deleteMany({ userId: { $in: createdUserIds } });
    await User.deleteMany({ _id: { $in: createdUserIds } });
  }
});

describe('Transaction Concurrency & Session Correctness', () => {

  describe('1. Concurrent Task Submission (Double-Spend Protection)', () => {
    it('prevents double spending when simultaneous tasks exceed user balance', async () => {
      const pricing = await estimateTaskPrice({ targetRegion: 'PK', executionLimit: 1 });
      const taskCost = pricing.quote.totalCredits;

      // Set client balance to exactly taskCost (sufficient for exactly 1 task)
      await Wallet.updateOne({ userId: clientUser._id }, { $set: { balance: taskCost, spentCredits: 0 } });

      const taskPayload1 = {
        targetUrl: 'https://example.com/check-1',
        serviceType: 'performance_testing',
        targetRegion: 'PK',
        executionLimit: 1,
      };

      const taskPayload2 = {
        targetUrl: 'https://example.com/check-2',
        serviceType: 'performance_testing',
        targetRegion: 'PK',
        executionLimit: 1,
      };

      // Dispatch two concurrent task creations for a user who can only afford one
      const [res1, res2] = await Promise.all([
        request(app).post('/api/tasks').set(auth(clientUser)).send(taskPayload1),
        request(app).post('/api/tasks').set(auth(clientUser)).send(taskPayload2),
      ]);

      const statuses = [res1.status, res2.status];
      const successCount = statuses.filter(s => s === 201).length;
      const failureCount = statuses.filter(s => s === 400 || s === 409).length;

      expect(successCount).toBe(1);
      expect(failureCount).toBe(1);

      // Verify final wallet balance invariant: deducted exactly once (taskCost - taskCost = 0), never negative
      const updatedWallet = await Wallet.findOne({ userId: clientUser._id });
      expect(updatedWallet.balance).toBe(0);
      expect(updatedWallet.spentCredits).toBe(taskCost);

      // Verify only 1 reservation debit transaction was recorded
      const reservations = await CreditTransaction.find({
        userId: clientUser._id,
        type: 'debit',
        idempotencyKey: { $regex: /^task-submission:/ },
      });
      expect(reservations.length).toBe(1);
    });
  });

  describe('2. Competing Node Allocation Claims', () => {
    it('ensures atomic mutual exclusivity and exact capacity updates for competing nodes', async () => {
      // Create a pending task
      const [competingTask] = await TestingTask.create([{
        clientId: clientUser._id,
        targetUrl: 'https://example.com/compete',
        serviceType: 'performance_testing',
        targetRegion: 'PK',
        status: 'pending',
        executionLimit: 1,
        estimatedCost: 10,
        paymentStatus: 'reserved',
      }]);

      // Reset node active task counters
      await NodeDevice.updateMany(
        { _id: { $in: [nodeDeviceA._id, nodeDeviceB._id] } },
        { $set: { currentActiveTasks: 0, status: 'active', lastSeenAt: new Date() } }
      );

      // Two nodes concurrently attempt to claim the exact same pending task
      const [claimA, claimB] = await Promise.all([
        claimTaskOnNode(competingTask._id, nodeDeviceA._id, 'PK'),
        claimTaskOnNode(competingTask._id, nodeDeviceB._id, 'PK'),
      ]);

      // Exactly one node gets the assignment; the other gets null
      const successfulClaims = [claimA, claimB].filter(Boolean);
      const failedClaims = [claimA, claimB].filter(c => c === null);

      expect(successfulClaims.length).toBe(1);
      expect(failedClaims.length).toBe(1);

      const winningNodeId = successfulClaims[0].node._id.toString();
      const losingNodeId = winningNodeId === nodeDeviceA._id.toString()
        ? nodeDeviceB._id.toString()
        : nodeDeviceA._id.toString();

      // Check task in database
      const taskInDb = await TestingTask.findById(competingTask._id);
      expect(taskInDb.status).toBe('assigned');
      expect(taskInDb.assignedNodeId.toString()).toBe(winningNodeId);

      // Check capacity: winner +1, loser unchanged
      const winningNode = await NodeDevice.findById(winningNodeId);
      const losingNode = await NodeDevice.findById(losingNodeId);
      expect(winningNode.currentActiveTasks).toBe(1);
      expect(losingNode.currentActiveTasks).toBe(0);
    });
  });

  describe('3. Duplicate Settlement Idempotency & Concurrency', () => {
    it('settles a task result exactly once without duplicate rewards or transactions', async () => {
      const [settleTask] = await TestingTask.create([{
        clientId: clientUser._id,
        targetUrl: 'https://example.com/settle-race',
        serviceType: 'performance_testing',
        targetRegion: 'PK',
        status: 'assigned',
        assignedNodeId: nodeDeviceA._id,
        executionLimit: 1,
        estimatedCost: 15,
        paymentStatus: 'reserved',
      }]);

      await NodeDevice.updateOne(
        { _id: nodeDeviceA._id },
        { $set: { currentActiveTasks: 1, status: 'active', usedBandwidthMB: 10 } }
      );

      const routeResult = await createRoutingSession({
        taskId: settleTask._id,
        nodeId: nodeDeviceA._id,
        clientId: clientUser._id,
      });
      const routeId = routeResult.session._id;

      // Set route to negotiating or active so settlement is valid
      await RoutingSession.updateOne({ _id: routeId }, { $set: { status: 'active' } });

      const initialNodeWallet = await Wallet.findOne({ userId: nodeUserA._id });
      const initialNodeBalance = initialNodeWallet.balance;

      const settlementPayload = {
        taskId: settleTask._id,
        routingSessionId: routeId,
        targetRegion: 'PK',
        success: true,
        successRate: 100,
        latencyMs: 85,
        packetLoss: 0,
        bandwidthUsedMB: 1,
        uploadBandwidthMB: 1,
        statusCode: 200,
        resultData: { schemaVersion: 1, ttfbMs: 40, totalTimeMs: 85 },
      };

      // Concurrently submit two settlement requests for the exact same routing session
      const [settle1, settle2] = await Promise.allSettled([
        settleTaskResult(routeId, settlementPayload),
        settleTaskResult(routeId, settlementPayload),
      ]);

      // At least one must succeed; if both resolve, one was the primary settlement and one was idempotent
      const fulfilled = [settle1, settle2].filter(r => r.status === 'fulfilled');
      expect(fulfilled.length).toBeGreaterThanOrEqual(1);

      // Verify only 1 TaskResult exists
      const resultsCount = await TaskResult.countDocuments({ taskId: settleTask._id });
      expect(resultsCount).toBe(1);

      // Verify only 1 reward transaction exists for this task
      const rewardTxCount = await CreditTransaction.countDocuments({
        idempotencyKey: `task-reward:${settleTask._id}`,
      });
      expect(rewardTxCount).toBe(1);

      // Verify node wallet balance increased by the reward amount exactly once
      const updatedNodeWallet = await Wallet.findOne({ userId: nodeUserA._id });
      expect(updatedNodeWallet.balance).toBeGreaterThan(initialNodeBalance);
      const rewardAmount = updatedNodeWallet.balance - initialNodeBalance;

      // Repeat sequential settlement to verify strict idempotency
      const sequentialSettle = await settleTaskResult(routeId, settlementPayload);
      expect(sequentialSettle.settled).toBe(false);

      const finalNodeWallet = await Wallet.findOne({ userId: nodeUserA._id });
      expect(finalNodeWallet.balance - initialNodeBalance).toBe(rewardAmount);
    });
  });

  describe('4. Task Cancellation vs Completion & Refund Idempotency', () => {
    it('prevents completion of cancelled or failed tasks with 409 conflict', async () => {
      const [taskToCancel] = await TestingTask.create([{
        clientId: clientUser._id,
        targetUrl: 'https://example.com/cancel-test',
        serviceType: 'performance_testing',
        targetRegion: 'PK',
        status: 'cancelled',
        assignedNodeId: nodeDeviceA._id,
        executionLimit: 1,
        estimatedCost: 10,
        paymentStatus: 'reserved',
      }]);

      // Attempt to complete a cancelled task
      const completeRes = await request(app)
        .put(`/api/tasks/${taskToCancel._id}/complete`)
        .set(auth(nodeUserA))
        .send({
          successRate: 100,
          statusCode: 200,
        });

      expect(completeRes.status).toBe(409);
      expect(completeRes.body.message).toMatch(/cannot be completed/i);
    });

    it('ensures refundFailedTaskCredits is idempotent across duplicate calls', async () => {
      await Wallet.updateOne({ userId: clientUser._id }, { $set: { balance: 50, spentCredits: 10 } });

      const [failedTask] = await TestingTask.create([{
        clientId: clientUser._id,
        targetUrl: 'https://example.com/refund-test',
        serviceType: 'performance_testing',
        targetRegion: 'PK',
        status: 'failed',
        executionLimit: 1,
        estimatedCost: 10,
        paymentStatus: 'reserved',
      }]);

      // Call refund twice concurrently
      const [ref1, ref2] = await Promise.all([
        refundFailedTaskCredits(failedTask, { reason: 'Test refund race' }),
        refundFailedTaskCredits(failedTask, { reason: 'Test refund race' }),
      ]);

      expect(ref1).toBeTruthy();
      expect(ref2).toBeTruthy();

      // Verify wallet balance: refunded exactly 10 credits once (50 + 10 = 60)
      const wallet = await Wallet.findOne({ userId: clientUser._id });
      expect(wallet.balance).toBe(60);
      expect(wallet.spentCredits).toBe(0);

      // Exactly one refund transaction recorded
      const refundTxs = await CreditTransaction.find({
        idempotencyKey: `task-refund:${failedTask._id}`,
      });
      expect(refundTxs.length).toBe(1);
    });
  });

  describe('5. Authorization Versioning & Session Lifecycle', () => {
    it('normal task creation updates updatedAt without incrementing authorizationVersion', async () => {
      // Ensure user has clean authorizationVersion 0
      await User.updateOne({ _id: clientUser._id }, { $set: { authorizationVersion: 0, status: 'active' } });
      await Wallet.updateOne({ userId: clientUser._id }, { $set: { balance: 100 } });

      const clientToken = generateToken(clientUser);

      // Create a task
      const res = await request(app)
        .post('/api/tasks')
        .set({ Authorization: `Bearer ${clientToken}` })
        .send({
          targetUrl: 'https://example.com/session-check',
          serviceType: 'performance_testing',
          targetRegion: 'PK',
          executionLimit: 1,
        });

      expect(res.status).toBe(201);

      // Verify authorizationVersion is STILL 0
      const refreshedUser = await User.findById(clientUser._id);
      expect(refreshedUser.authorizationVersion).toBe(0);

      // Verify the SAME clientToken continues to work on subsequent calls
      const listRes = await request(app)
        .get('/api/tasks/my-tasks')
        .set({ Authorization: `Bearer ${clientToken}` });

      expect(listRes.status).toBe(200);
    });

    it('rejects unexpected future authorization version claim with 401 INVALID_TOKEN', async () => {
      // User is at authorizationVersion 0, but token claims version 9999
      const futureToken = jwt.sign(
        { id: clientUser._id, authorizationVersion: 9999, jti: 'fake-future-jti' },
        config.jwt.secret,
        { expiresIn: '1h' }
      );

      const res = await request(app)
        .get('/api/tasks/my-tasks')
        .set({ Authorization: `Bearer ${futureToken}` });

      expect(res.status).toBe(401);
      expect(res.body.error?.code).toBe('INVALID_TOKEN');
      expect(res.body.error?.message).toMatch(/future authorization version/i);
    });

    it('rejects older authorization version after password change with 401 TOKEN_REVOKED', async () => {
      // Generate token at version 0
      const oldToken = generateToken(clientUser, 0);

      // Increment authorizationVersion (simulating password change/reset)
      await User.updateOne({ _id: clientUser._id }, { $inc: { authorizationVersion: 1 } });

      // Old token should now be rejected
      const res = await request(app)
        .get('/api/tasks/my-tasks')
        .set({ Authorization: `Bearer ${oldToken}` });

      expect(res.status).toBe(401);
      expect(res.body.error?.code).toBe('TOKEN_REVOKED');
      expect(res.body.error?.message).toMatch(/session invalidated/i);

      // Clean up: reset authorizationVersion back to 0
      await User.updateOne({ _id: clientUser._id }, { $set: { authorizationVersion: 0 } });
    });

    it('rejects missing authorization version in production environment', async () => {
      const origNodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        // Token without authorizationVersion field
        const missingVersionToken = jwt.sign(
          { id: clientUser._id, jti: 'missing-ver-jti' },
          config.jwt.secret,
          { expiresIn: '1h' }
        );

        const res = await request(app)
          .get('/api/tasks/my-tasks')
          .set({ Authorization: `Bearer ${missingVersionToken}` });

        expect(res.status).toBe(401);
        expect(res.body.error?.code).toBe('TOKEN_REVOKED');
      } finally {
        process.env.NODE_ENV = origNodeEnv;
      }
    });

    it('rejects blocked accounts immediately with 403 ACCOUNT_BLOCKED', async () => {
      await User.updateOne({ _id: clientUser._id }, { $set: { status: 'blocked' } });

      const validToken = generateToken(clientUser, 0);

      const res = await request(app)
        .get('/api/tasks/my-tasks')
        .set({ Authorization: `Bearer ${validToken}` });

      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('ACCOUNT_BLOCKED');

      // Restore user status
      await User.updateOne({ _id: clientUser._id }, { $set: { status: 'active' } });
    });
  });

  describe('6. WebRTC Route Abort & Teardown on Node Disconnect', () => {
    it('aborts active routes and refunds client credits when node disconnects', async () => {
      await Wallet.updateOne({ userId: clientUser._id }, { $set: { balance: 30, spentCredits: 10 } });

      const [assignedTask] = await TestingTask.create([{
        clientId: clientUser._id,
        targetUrl: 'https://example.com/abort-test',
        serviceType: 'performance_testing',
        targetRegion: 'PK',
        status: 'assigned',
        assignedNodeId: nodeDeviceA._id,
        executionLimit: 1,
        estimatedCost: 10,
        paymentStatus: 'reserved',
      }]);

      const routeResult = await createRoutingSession({
        taskId: assignedTask._id,
        nodeId: nodeDeviceA._id,
        clientId: clientUser._id,
      });
      const routeId = routeResult.session._id;

      // Abort all routes for nodeDeviceA
      await abortAndroidRoutesForNode(nodeDeviceA._id);

      // Verify route was terminated
      const routeInDb = await RoutingSession.findById(routeId);
      expect(routeInDb.status).toBe('failed');
      expect(routeInDb.closeReason).toBe('node_disconnected');

      // Verify client credits were refunded
      const clientWalletAfter = await Wallet.findOne({ userId: clientUser._id });
      expect(clientWalletAfter.balance).toBe(40); // 30 + 10 = 40
      expect(clientWalletAfter.spentCredits).toBe(0);
    });
  });

});
