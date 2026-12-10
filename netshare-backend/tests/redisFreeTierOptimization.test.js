import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import config, { resolveRedisQueueConfig } from '../config/env.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import adminRoutes from '../routes/adminRoutes.js';
import healthRoutes from '../routes/healthRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import {
  initTaskQueue,
  enqueueTask,
  cancelQueuedTask,
  getQueueDiagnostics,
  getMemoryQueue,
  getIsRedisAvailable,
  resetTaskQueueStateForTesting,
} from '../services/taskQueueService.js';
import {
  recoverPersistedTasks,
  resetRecoveryTrackingForTesting,
} from '../services/taskRecoveryService.js';
import { startTaskWorker, stopTaskWorker } from '../workers/taskWorker.js';
import { deductCredits } from '../services/walletService.js';

const signToken = (user) =>
  jwt.sign({ id: user._id.toString(), role: user.role, authV: user.authorizationVersion || 0 }, config.jwt.secret, {
    expiresIn: '1h',
  });

describe('Redis Free-Tier Optimization & Single-Instance Mode', () => {
  let app;
  let clientUser;
  let adminUser;
  let adminToken;
  const createdUserIds = [];
  const createdTaskIds = [];
  const envSnapshot = {};

  const trackEnv = (keys) => {
    for (const k of keys) {
      if (!(k in envSnapshot)) {
        envSnapshot[k] = process.env[k];
      }
    }
  };

  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    for (const model of [User, Wallet, TestingTask, CreditTransaction]) {
      await model.init();
    }

    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    clientUser = await User.create({
      name: 'Redis Test Client',
      email: `redis_client_${suffix}@test.local`,
      password: 'Password123!',
      role: 'both',
      isVerified: true,
    });
    adminUser = await User.create({
      name: 'Redis Test Admin',
      email: `redis_admin_${suffix}@test.local`,
      password: 'Password123!',
      role: 'admin',
      isVerified: true,
    });
    createdUserIds.push(clientUser._id, adminUser._id);

    await Wallet.create({
      userId: clientUser._id,
      balance: 200,
      purchasedCredits: 200,
    });

    adminToken = signToken(adminUser);

    app = express();
    app.use(express.json());
    app.use('/health', healthRoutes);
    app.use('/api/admin', adminRoutes);
    app.use(errorHandler);
  });

  beforeEach(async () => {
    await stopTaskWorker();
    await resetTaskQueueStateForTesting();
    resetRecoveryTrackingForTesting();
  });

  afterEach(async () => {
    await stopTaskWorker();
    await resetTaskQueueStateForTesting();
    resetRecoveryTrackingForTesting();
    for (const [k, v] of Object.entries(envSnapshot)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  afterAll(async () => {
    if (createdTaskIds.length > 0) {
      await CreditTransaction.deleteMany({ taskId: { $in: createdTaskIds } });
      await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
    }
    if (createdUserIds.length > 0) {
      await CreditTransaction.deleteMany({ userId: { $in: createdUserIds } });
      await Wallet.deleteMany({ userId: { $in: createdUserIds } });
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
  });

  it('computes safe free-tier optimization defaults and respects single-instance overrides', () => {
    const prodFree = resolveRedisQueueConfig({
      NODE_ENV: 'production',
      REDIS_URL: 'rediss://default:secret@example.upstash.io:6379',
      MULTI_WORKER_PRODUCTION: 'false',
    });
    expect(prodFree.freeTierMode).toBe(true);
    expect(prodFree.onDemandWorker).toBe(true);
    expect(prodFree.drainDelaySec).toBe(60);
    expect(prodFree.stalledIntervalMs).toBe(300000);
    expect(prodFree.diagnosticsCacheTtlMs).toBe(60000);
    expect(prodFree.maxJobAttempts).toBe(2);
    expect(prodFree.recoveryIntervalMs).toBe(60000);
    expect(prodFree.enqueueCooldownMs).toBe(60000);
    expect(prodFree.singleInstanceMode).toBe(false);

    const singleInstance = resolveRedisQueueConfig({
      NODE_ENV: 'production',
      SINGLE_INSTANCE_MODE: 'true',
      MULTI_WORKER_PRODUCTION: 'false',
    });
    expect(singleInstance.singleInstanceMode).toBe(true);
    expect(singleInstance.queueMode).toBe('in_memory');
    expect(singleInstance.redisEnabled).toBe(false);

    const multiStrict = resolveRedisQueueConfig({
      NODE_ENV: 'production',
      SINGLE_INSTANCE_MODE: 'true',
      MULTI_WORKER_PRODUCTION: 'true',
    });
    expect(multiStrict.singleInstanceMode).toBe(false);
    expect(multiStrict.multiWorkerStrict).toBe(true);
  });

  it('supports explicit single-instance mode cleanly with zero Redis dependency and healthy readiness diagnostics', async () => {
    trackEnv(['SINGLE_INSTANCE_MODE', 'QUEUE_MODE', 'NODE_ENV', 'MULTI_WORKER_PRODUCTION', 'ALLOW_REDIS_IN_TESTS']);
    process.env.SINGLE_INSTANCE_MODE = 'true';
    process.env.QUEUE_MODE = 'in_memory';
    process.env.MULTI_WORKER_PRODUCTION = 'false';

    const initRes = await initTaskQueue();
    expect(initRes.isRedis).toBe(false);
    expect(initRes.singleInstanceMode).toBe(true);
    expect(getIsRedisAvailable()).toBe(false);

    startTaskWorker();
    const diag = await getQueueDiagnostics({ refreshPing: true, force: true });
    expect(diag.singleInstanceMode).toBe(true);
    expect(diag.intentionallyDisabled).toBe(true);
    expect(diag.provider).toBe('in-memory-queue');
    expect(diag.mode).toBe('single_instance_in_memory');
    expect(diag.error).toBeNull();

    const readyRes = await request(app).get('/health/ready');
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.optional.redis).toBe('single_instance_in_memory');
    expect(readyRes.body.integrations.redis).toBe('healthy');

    const adminRes = await request(app)
      .get('/api/admin/infrastructure')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    const queueCard = adminRes.body.infrastructure.find((i) => i.id === 'task_queue');
    expect(queueCard.health).toBe('healthy');
    expect(queueCard.statusLabel).toBe('Single-Instance Mode (In-Memory)');

    // Reject single-instance bypass when multi-worker production strict mode is enabled
    process.env.NODE_ENV = 'production';
    process.env.MULTI_WORKER_PRODUCTION = 'true';
    await expect(initTaskQueue()).rejects.toThrow(/Redis is required in multi-worker production mode/i);
    process.env.ALLOW_REDIS_IN_TESTS = 'true';
    process.env.SINGLE_INSTANCE_MODE = 'false';
    process.env.QUEUE_MODE = 'auto';
    process.env.REDIS_HOST = '127.0.0.1';
    process.env.REDIS_PORT = '19999';
    await expect(initTaskQueue({ force: true })).rejects.toThrow(/Redis is required in multi-worker production mode/i);
  });

  it('deduplicates repeated enqueueTask calls during cooldown and allows re-enqueue after cancelQueuedTask', async () => {
    trackEnv(['REDIS_FREE_TIER_MODE', 'TASK_ENQUEUE_COOLDOWN_MS', 'SINGLE_INSTANCE_MODE']);
    process.env.SINGLE_INSTANCE_MODE = 'true';
    process.env.REDIS_FREE_TIER_MODE = 'true';
    process.env.TASK_ENQUEUE_COOLDOWN_MS = '60000';
    await initTaskQueue();

    const taskId = new mongoose.Types.ObjectId().toString();
    const first = await enqueueTask({
      _id: taskId,
      targetUrl: 'https://example.com',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'PK',
      executionLimit: 1,
      status: 'pending',
    });
    expect(first.queueType).toBe('in-memory-queue');
    expect(first.deduplicated).toBeUndefined();

    const duplicate = await enqueueTask({
      _id: taskId,
      targetUrl: 'https://example.com',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'PK',
      executionLimit: 1,
      status: 'pending',
    });
    expect(duplicate.deduplicated).toBe(true);
    expect(duplicate.skippedCooldown).toBe(true);
    expect(getMemoryQueue().jobs.filter((j) => String(j.data.taskId) === taskId)).toHaveLength(1);

    const cancelled = await cancelQueuedTask(taskId);
    expect(cancelled.removed).toBe(true);

    const afterCancel = await enqueueTask({
      _id: taskId,
      targetUrl: 'https://example.com',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'PK',
      executionLimit: 1,
      status: 'pending',
    });
    expect(afterCancel.deduplicated).toBeUndefined();
    expect(getMemoryQueue().jobs.filter((j) => String(j.data.taskId) === taskId)).toHaveLength(1);
  });

  it('bounds persistent task recovery retries and settles timed-out pending tasks with idempotent credit refunds', async () => {
    trackEnv([
      'SINGLE_INSTANCE_MODE',
      'REDIS_FREE_TIER_MODE',
      'TASK_ENQUEUE_COOLDOWN_MS',
      'TASK_MAX_RECOVERY_ATTEMPTS',
      'TASK_MAX_PENDING_AGE_MS',
    ]);
    process.env.SINGLE_INSTANCE_MODE = 'true';
    process.env.REDIS_FREE_TIER_MODE = 'true';
    process.env.TASK_ENQUEUE_COOLDOWN_MS = '500';
    process.env.TASK_MAX_RECOVERY_ATTEMPTS = '2';
    process.env.TASK_MAX_PENDING_AGE_MS = '600000';
    await initTaskQueue();

    const beforeBalance = (await Wallet.findOne({ userId: clientUser._id })).balance;
    const task = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: 'https://example.com',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'PK',
      executionLimit: 1,
      estimatedCost: 12,
      status: 'pending',
    });
    createdTaskIds.push(task._id);

    await deductCredits({
      userId: clientUser._id,
      taskId: task._id,
      amount: 12,
      description: 'Reserve credits for pending recovery test',
      idempotencyKey: `task-debit:${task._id}`,
    });

    const baseTime = Date.now();
    // Tick 1: enqueues fresh pending task
    const r1 = await recoverPersistedTasks(new Date(baseTime));
    expect(r1.queued).toBe(1);
    expect(r1.failed).toBe(0);

    // Tick 2 immediately (+100ms): skipped cleanly by cooldown/backoff with 0 redundant enqueues
    const r2 = await recoverPersistedTasks(new Date(baseTime + 100));
    expect(r2.queued).toBe(0);
    expect(r2.skippedCooldown).toBeGreaterThanOrEqual(1);

    // Tick 3 after cooldown expires (+700ms): attempt 2
    await cancelQueuedTask(task._id);
    const r3 = await recoverPersistedTasks(new Date(baseTime + 700));
    expect(r3.queued).toBe(1);
    expect(r3.failed).toBe(0);

    // Tick 4 after attempt 2: exceeds TASK_MAX_RECOVERY_ATTEMPTS=2 -> terminates task safely & refunds credits ONCE
    const r4 = await recoverPersistedTasks(new Date(baseTime + 2500));
    expect(r4.failed).toBe(1);

    const updatedTask = await TestingTask.findById(task._id);
    expect(updatedTask.status).toBe('failed');

    const walletAfter = await Wallet.findOne({ userId: clientUser._id });
    expect(walletAfter.balance).toBe(beforeBalance);

    // Re-running recovery does not issue duplicate refunds
    const r5 = await recoverPersistedTasks(new Date(baseTime + 5000));
    expect(r5.failed).toBe(0);
    expect(r5.queued).toBe(0);

    const refundTxs = await CreditTransaction.find({
      userId: clientUser._id,
      idempotencyKey: `task-refund:${task._id}`,
    });
    expect(refundTxs).toHaveLength(1);
  });

  it('prevents infinite Redis failure loops and falls back cleanly on Redis unavailability without strict mode', async () => {
    trackEnv(['SINGLE_INSTANCE_MODE', 'QUEUE_MODE', 'ALLOW_REDIS_IN_TESTS', 'REDIS_HOST', 'REDIS_PORT', 'MULTI_WORKER_PRODUCTION']);
    process.env.SINGLE_INSTANCE_MODE = 'false';
    process.env.QUEUE_MODE = 'auto';
    process.env.MULTI_WORKER_PRODUCTION = 'false';
    process.env.ALLOW_REDIS_IN_TESTS = 'true';
    process.env.REDIS_HOST = '127.0.0.1';
    process.env.REDIS_PORT = '19999'; // unreachable port

    const initRes = await initTaskQueue({ force: true });
    expect(initRes.isRedis).toBe(false);
    expect(getIsRedisAvailable()).toBe(false);

    const fallbackTaskId = new mongoose.Types.ObjectId().toString();
    const enqueueRes = await enqueueTask({
      _id: fallbackTaskId,
      targetUrl: 'https://example.com',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'PK',
      executionLimit: 1,
      status: 'pending',
    });
    expect(enqueueRes.queueType).toBe('in-memory-queue');
  });
});
