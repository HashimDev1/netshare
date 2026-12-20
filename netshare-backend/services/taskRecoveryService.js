import TestingTask from '../models/TestingTask.js';
import RoutingSession from '../models/RoutingSession.js';
import User from '../models/User.js';
import { handleTaskFailure } from './secureTaskRoutingService.js';
import {
  enqueueTask,
  getRedisRuntimeSettings,
  markTaskSettledInQueue,
} from './taskQueueService.js';
import logger from '../lib/logger.js';
import config from '../config/env.js';
import { supportsMongoTransactions } from '../lib/mongoTransaction.js';

const MAX_RECOVERY_TRACKING_ENTRIES = 2000;
const pendingRecoveryState = new Map();

const pruneRecoveryState = (nowMs) => {
  for (const [id, entry] of pendingRecoveryState.entries()) {
    if (nowMs - entry.lastSeenAt > 3600000) {
      pendingRecoveryState.delete(id);
    }
  }
  while (pendingRecoveryState.size > MAX_RECOVERY_TRACKING_ENTRIES) {
    const oldest = pendingRecoveryState.keys().next().value;
    if (oldest === undefined) break;
    pendingRecoveryState.delete(oldest);
  }
};

export const resetRecoveryTrackingForTesting = () => {
  pendingRecoveryState.clear();
};

// Mongo is the durable source of pending work, even when Redis or the process
// disappears. Never replay running HTTP traffic: expired work fails safely.
export const recoverPersistedTasks = async (now = new Date()) => {
  const settings = getRedisRuntimeSettings(process.env);
  const nowMs = +now;
  pruneRecoveryState(nowMs);

  let failed = 0;
  for await (const task of TestingTask.find({ status: { $in: ['assigned', 'running'] } }).cursor()) {
    const isNonNode = ['cloud', 'external'].includes(String(task.executionSource || '').toLowerCase());
    if (isNonNode) {
      const nonNodeDeadline = new Date(+task.updatedAt + Math.max(settings.maxPendingAgeMs, 60000));
      if (nonNodeDeadline <= now) {
        try {
          await handleTaskFailure(null, task._id, 'cloud_execution_timeout', 'Cloud or external task timed out during processing');
        } catch (err) {
          logger.warn({ err: err?.message, taskId: String(task._id) }, 'handleTaskFailure failed during non-node running cleanup');
          continue;
        }
        pendingRecoveryState.delete(String(task._id));
        markTaskSettledInQueue(task._id);
        failed++;
      }
      continue;
    }
    const route = await RoutingSession.findOne({ taskId: task._id, nodeId: task.assignedNodeId }).sort({ createdAt: -1 });
    const deadline = route
      ? (route.status === 'active'
          ? new Date(+route.startedAt + route.maxActiveDurationMs)
          : route.expiresAt)
      : new Date(+task.updatedAt + 60000);
    if (['failed', 'expired'].includes(route?.status) || deadline <= now) {
      try {
        await handleTaskFailure(route?._id, task._id, 'backend_recovery_timeout', 'Persisted task could not resume safely');
      } catch (err) {
        logger.warn({ err: err?.message, taskId: String(task._id) }, 'handleTaskFailure failed during assigned/running task recovery; marking orphaned task failed');
        if (/Wallet not found|User not found/i.test(String(err?.message || ''))) {
          await TestingTask.updateOne(
            { _id: task._id, status: { $in: ['assigned', 'running'] } },
            { $set: { status: 'failed', resultSummary: { message: 'Task failed: recovery_orphan_cleanup' } } }
          ).catch(() => {});
        } else {
          continue;
        }
      }
      pendingRecoveryState.delete(String(task._id));
      markTaskSettledInQueue(task._id);
      failed++;
    }
  }

  let queued = 0;
  let skippedCooldown = 0;
  for await (const task of TestingTask.find({ status: 'pending', assignedNodeId: null }).cursor()) {
    const id = String(task._id);
    const createdMs = task.createdAt ? +new Date(task.createdAt) : nowMs;
    const prev = pendingRecoveryState.get(id);

    const effectiveMaxAgeMs = task.intelligenceProjectId
      ? Math.max(settings.maxPendingAgeMs, 60 * 60 * 1000)
      : settings.maxPendingAgeMs;
    const exceededExplicitExpiry = Boolean(task.expiresAt && +new Date(task.expiresAt) <= nowMs);
    const exceededMaxAge = exceededExplicitExpiry || (nowMs - createdMs) >= effectiveMaxAgeMs;
    const exceededMaxAttempts =
      (prev && prev.attempts >= settings.maxRecoveryAttempts) ||
      ((task.recoveryAttempts || 0) >= Math.min(task.maxRecoveryAttempts ?? settings.maxRecoveryAttempts, settings.maxRecoveryAttempts));

    const ownerUser = await User.findById(task.clientId).select('status').lean();
    const ownerMissingOrBlocked = !ownerUser || ownerUser.status === 'blocked';

    const isNonNode = ['cloud', 'external'].includes(String(task.executionSource || '').toLowerCase());
    if (ownerMissingOrBlocked || exceededMaxAge || exceededMaxAttempts) {
      const isHistoricalBacklog = (nowMs - createdMs) > 60 * 60 * 1000;
      const reasonCode = ownerMissingOrBlocked
        ? 'owner_unavailable'
        : (isNonNode ? 'cloud_execution_timeout' : 'pending_allocation_timeout');
      const detailText = ownerMissingOrBlocked
        ? 'Task owner account no longer exists or is blocked'
        : (isNonNode
          ? 'Cloud or external execution exceeded its processing deadline'
          : 'No eligible active node became available before allocation deadline');
      try {
        if (ownerMissingOrBlocked) {
          await TestingTask.updateOne(
            { _id: task._id, status: 'pending' },
            { $set: { status: 'failed', resultSummary: { message: `Task failed: ${reasonCode}. ${detailText}` } } }
          );
        } else {
          await handleTaskFailure(null, task._id, reasonCode, detailText, {
            suppressNotifications: isHistoricalBacklog,
          });
        }
      } catch (err) {
        logger.warn({ err: err?.message, taskId: id }, 'handleTaskFailure failed during pending task expiration; marking orphaned task failed');
        if (/Wallet not found|User not found/i.test(String(err?.message || ''))) {
          await TestingTask.updateOne(
            { _id: task._id, status: 'pending' },
            { $set: { status: 'failed', resultSummary: { message: 'Task failed: pending_orphan_cleanup' } } }
          ).catch(() => {});
        } else {
          continue;
        }
      }
      pendingRecoveryState.delete(id);
      markTaskSettledInQueue(task._id);
      failed++;
      continue;
    }

    // Intelligence collection tasks are dispatched with slot caps by intelligenceScheduler
    if (task.intelligenceProjectId) {
      continue;
    }

    if (prev && nowMs < prev.nextRetryAt) {
      skippedCooldown++;
      continue;
    }

    const attemptsBefore = prev?.attempts || 0;
    const enqueueResult = await enqueueTask(task, { fromRecovery: attemptsBefore > 0 });

    if (enqueueResult?.skippedCooldown) {
      skippedCooldown++;
      continue;
    }

    const nextAttempts = attemptsBefore + 1;
    const backoffMs = Math.min(
      settings.enqueueCooldownMs * Math.pow(2, nextAttempts - 1),
      600000
    );
    pendingRecoveryState.set(id, {
      attempts: nextAttempts,
      nextRetryAt: nowMs + backoffMs,
      lastSeenAt: nowMs,
    });
    queued++;
  }

  return { failed, queued, skippedCooldown };
};

export const startTaskRecovery = () => {
  if (!supportsMongoTransactions()) {
    const error = new Error(
      'Persistent recovery requires MongoDB transactions. Configure a replica set or sharded cluster.'
    );
    if (config.isProduction) {
      error.code = 'TRANSACTIONS_REQUIRED';
      throw error;
    }
    logger.warn({
      topology: mongooseTopology(),
      transactionDependentApis: 'unavailable',
    }, 'Persistent task recovery disabled in standalone development mode');
    return () => {};
  }

  const settings = getRedisRuntimeSettings(process.env);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await recoverPersistedTasks(); }
    catch (error) { logger.error({ err: error }, 'Persistent task recovery failed'); }
    finally { running = false; }
  };
  const timer = setInterval(tick, settings.recoveryIntervalMs);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
};

const mongooseTopology = () => {
  const type = TestingTask.db?.client?.topology?.description?.type;
  return type || 'unknown';
};
