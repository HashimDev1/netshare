import { beforeAll, afterAll, beforeEach, describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import CreditTransaction from '../models/CreditTransaction.js';
import taskRoutes from '../routes/taskRoutes.js';
import generateToken from '../utils/generateToken.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { handleTaskFailure } from '../services/secureTaskRoutingService.js';
import { deductCredits, refundFailedTaskCredits } from '../services/walletService.js';

const app = express();
app.use(express.json());
app.use('/api/tasks', taskRoutes);

let client, contributor, node;
let userIds = [];
const auth = user => ({ Authorization: `Bearer ${generateToken(user._id)}` });

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const model of [User, Wallet, TestingTask, TaskResult, CreditTransaction, RoutingSession]) {
    await model.init();
  }
  [client, contributor] = await User.create([
    { name: 'Refund Client', email: `refund_client_${Date.now()}@test.io`, password: 'hash', role: 'platform_client', isVerified: true },
    { name: 'Refund Node Owner', email: `refund_node_${Date.now()}@test.io`, password: 'hash', role: 'node_participant', isVerified: true },
  ]);
  userIds = [client._id, contributor._id];
  await Wallet.create([
    { userId: client._id, balance: 100, spentCredits: 0, earnedCredits: 0 },
    { userId: contributor._id, balance: 50, spentCredits: 0, earnedCredits: 50, withdrawableCredits: 50 },
  ]);
  node = await NodeDevice.create({
    userId: contributor._id,
    deviceName: 'Refund Test Node',
    region: 'PK',
    status: 'active',
    bandwidthLimitMB: 500,
    healthScore: 100,
    lastSeenAt: new Date(),
    maxConcurrentTasks: 5,
    currentActiveTasks: 0,
  });
});

afterAll(async () => {
  await TestingTask.deleteMany({ clientId: { $in: userIds } });
  await RoutingSession.deleteMany({ clientId: { $in: userIds } });
  await TaskSession.deleteMany({ clientId: { $in: userIds } });
  await TaskResult.deleteMany({ clientId: { $in: userIds } });
  await CreditTransaction.deleteMany({ userId: { $in: userIds } });
  await Wallet.deleteMany({ userId: { $in: userIds } });
  await NodeDevice.deleteMany({ userId: { $in: userIds } });
  await User.deleteMany({ _id: { $in: userIds } });
  await mongoose.disconnect();
});

describe('Task Failure Credit Refund Engine', () => {
  it('refunds client tokens when task fails via handleTaskFailure (e.g. node disconnect/timeout)', async () => {
    // 1. Initial wallet state: reset to 100 balance, 0 spent
    await Wallet.updateOne({ userId: client._id }, { $set: { balance: 100, spentCredits: 0 } });
    await CreditTransaction.deleteMany({ userId: client._id });

    // 2. Client submits task with cost 15 credits
    const taskCost = 15;
    const task = await TestingTask.create({
      clientId: client._id,
      targetUrl: 'https://example.com/test',
      serviceType: 'accessibility_testing',
      targetRegion: 'PK',
      executionLimit: 1,
      estimatedCost: taskCost,
      status: 'assigned',
      assignedNodeId: node._id,
    });
    await deductCredits({
      userId: client._id,
      taskId: task._id,
      amount: taskCost,
      description: `Task submission cost deducted`,
      idempotencyKey: `task-submission:${task._id}`,
    });

    let wallet = await Wallet.findOne({ userId: client._id });
    expect(wallet.balance).toBe(85);
    expect(wallet.spentCredits).toBe(15);

    const { session: route } = await createRoutingSession({
      taskId: task._id,
      nodeId: node._id,
      clientId: client._id,
      serviceType: task.serviceType,
      targetUrl: task.targetUrl,
      targetRegion: task.targetRegion,
    });

    // 3. Node fails or disconnects
    await handleTaskFailure(route._id, task._id, 'node_disconnected', 'Peer connection terminated');

    // 4. Verify task is failed
    const updatedTask = await TestingTask.findById(task._id);
    expect(updatedTask.status).toBe('failed');

    // 5. Verify client wallet has been refunded
    wallet = await Wallet.findOne({ userId: client._id });
    expect(wallet.balance).toBe(100);
    expect(wallet.spentCredits).toBe(0);

    // 6. Verify CreditTransaction records
    const refundTx = await CreditTransaction.findOne({ idempotencyKey: `task-refund:${task._id}` });
    expect(refundTx).toBeDefined();
    expect(refundTx.type).toBe('credit');
    expect(refundTx.amount).toBe(taskCost);
    expect(refundTx.userId.toString()).toBe(client._id.toString());
  });

  it('refunds client tokens when task fails during settlement (execution failure / transport failure)', async () => {
    await Wallet.updateOne({ userId: client._id }, { $set: { balance: 100, spentCredits: 0 } });
    await CreditTransaction.deleteMany({ userId: client._id });

    const taskCost = 20;
    const task = await TestingTask.create({
      clientId: client._id,
      targetUrl: 'https://example.com/test2',
      serviceType: 'performance_testing',
      targetRegion: 'PK',
      executionLimit: 1,
      estimatedCost: taskCost,
      status: 'assigned',
      assignedNodeId: node._id,
    });
    await deductCredits({
      userId: client._id,
      taskId: task._id,
      amount: taskCost,
      description: `Task submission cost deducted`,
      idempotencyKey: `task-submission:${task._id}`,
    });

    const { session: route } = await createRoutingSession({
      taskId: task._id,
      nodeId: node._id,
      clientId: client._id,
      serviceType: task.serviceType,
      targetUrl: task.targetUrl,
      targetRegion: task.targetRegion,
    });

    // Node reports unsuccessful execution (success: false)
    const result = await settleTaskResult(route._id, {
      taskId: String(task._id),
      success: false,
      statusCode: 500,
      latencyMs: 150,
      bandwidthUsedMB: 0.1,
      uploadBandwidthMB: 0,
      successRate: 0,
      packetLoss: 100,
      resultData: { error: 'Target unreachable' },
    });

    expect(result.settled).toBe(false);
    expect((await TestingTask.findById(task._id)).status).toBe('failed');

    // Verify refund
    const wallet = await Wallet.findOne({ userId: client._id });
    expect(wallet.balance).toBe(100);
    expect(wallet.spentCredits).toBe(0);

    const refundTx = await CreditTransaction.findOne({ idempotencyKey: `task-refund:${task._id}` });
    expect(refundTx).toBeDefined();
    expect(refundTx.amount).toBe(taskCost);
  });

  it('refunds client tokens when task is marked failed via failTask endpoint', async () => {
    await Wallet.updateOne({ userId: client._id }, { $set: { balance: 100, spentCredits: 0 } });
    await CreditTransaction.deleteMany({ userId: client._id });

    const taskCost = 12;
    const task = await TestingTask.create({
      clientId: client._id,
      targetUrl: 'https://example.com/test3',
      serviceType: 'accessibility_testing',
      targetRegion: 'PK',
      executionLimit: 1,
      estimatedCost: taskCost,
      status: 'running',
      assignedNodeId: node._id,
    });
    await deductCredits({
      userId: client._id,
      taskId: task._id,
      amount: taskCost,
      description: `Task submission cost deducted`,
      idempotencyKey: `task-submission:${task._id}`,
    });

    // Call PUT /api/tasks/:id/fail
    const res = await request(app)
      .put(`/api/tasks/${task._id}/fail`)
      .set(auth(contributor))
      .send({ reason: 'Manual fail trigger' });

    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('failed');

    // Verify refund
    const wallet = await Wallet.findOne({ userId: client._id });
    expect(wallet.balance).toBe(100);
    expect(wallet.spentCredits).toBe(0);

    const refundTx = await CreditTransaction.findOne({ idempotencyKey: `task-refund:${task._id}` });
    expect(refundTx).toBeDefined();
    expect(refundTx.amount).toBe(taskCost);
  });

  it('guarantees idempotency: multiple failure triggers do not issue double refunds', async () => {
    await Wallet.updateOne({ userId: client._id }, { $set: { balance: 100, spentCredits: 0 } });
    await CreditTransaction.deleteMany({ userId: client._id });

    const taskCost = 25;
    const task = await TestingTask.create({
      clientId: client._id,
      targetUrl: 'https://example.com/test4',
      serviceType: 'accessibility_testing',
      targetRegion: 'PK',
      executionLimit: 1,
      estimatedCost: taskCost,
      status: 'assigned',
      assignedNodeId: node._id,
    });
    await deductCredits({
      userId: client._id,
      taskId: task._id,
      amount: taskCost,
      description: `Task submission cost deducted`,
      idempotencyKey: `task-submission:${task._id}`,
    });

    const { session: route } = await createRoutingSession({
      taskId: task._id,
      nodeId: node._id,
      clientId: client._id,
      serviceType: task.serviceType,
      targetUrl: task.targetUrl,
      targetRegion: task.targetRegion,
    });

    // 8 concurrent failure calls
    await Promise.all(
      Array.from({ length: 8 }, () =>
        handleTaskFailure(route._id, task._id, 'concurrent_failure_test')
      )
    );

    // Call refund helper directly as well
    await refundFailedTaskCredits(task, { reason: 'Late duplicate refund check' });

    // Verify exactly one refund transaction exists
    const refundCount = await CreditTransaction.countDocuments({ idempotencyKey: `task-refund:${task._id}` });
    expect(refundCount).toBe(1);

    // Verify wallet balance is exactly 100 (not 100 + 25 * 8)
    const wallet = await Wallet.findOne({ userId: client._id });
    expect(wallet.balance).toBe(100);
    expect(wallet.spentCredits).toBe(0);
  });

  it('does not refund recurring monitor tasks via refundFailedTaskCredits (monitors handle their own budget)', async () => {
    const monitorTaskId = new mongoose.Types.ObjectId();
    const mockMonitorTask = {
      _id: monitorTaskId,
      clientId: client._id,
      estimatedCost: 10,
      regionalUptimeRunId: new mongoose.Types.ObjectId(),
    };

    const result = await refundFailedTaskCredits(mockMonitorTask, { reason: 'Uptime probe failed' });
    expect(result).toBeNull();

    const refundTx = await CreditTransaction.findOne({ idempotencyKey: `task-refund:${monitorTaskId}` });
    expect(refundTx).toBeNull();
  });
});
