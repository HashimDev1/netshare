import { Worker } from "bullmq";
import config from "../config/env.js";
import TestingTask from "../models/TestingTask.js";
import TaskSession from "../models/TaskSession.js";
import NodeDevice from "../models/NodeDevice.js";
import User from "../models/User.js";
import generateSessionToken from "../utils/generateSessionToken.js";
import { rankEligibleNodes } from "../services/taskAllocationService.js";
import { getIO } from "../services/socketService.js";
import {
  startAndroidSecureRouting,
  abortAndroidSecureRouting,
} from "../services/secureTaskRoutingService.js";
import {
  getRedisConnection,
  getIsRedisAvailable,
  getMemoryQueue,
  getQueue,
  getQueueDiagnostics,
  getRedisRuntimeSettings,
  enqueueTask,
  markTaskSettledInQueue,
  setTaskWorkerStatus,
  registerOnEnqueueHook,
  invalidateDiagnosticsCache,
} from "../services/taskQueueService.js";
import { isNodeConnected } from "../services/socketService.js";
import { HEALTH_CONFIG } from "../lib/nodeHealth.js";
import { claimTaskOnNode, releaseUnstartedAssignment } from '../services/allocationClaimService.js';
import { handleTaskFailure } from '../services/secureTaskRoutingService.js';
import { markRegionalUptimeRunStarted } from '../services/regionalUptimeMonitorService.js';
import { markContentChangeRunStarted } from '../services/contentChangeMonitorService.js';
import { markEcommerceObservationStarted } from '../services/ecommerceMonitorService.js';
import { markSslCertificateRunStarted } from '../services/sslCertificateMonitorService.js';
import { notifyAndPush, emitUserEvent } from '../services/notificationService.js';
import { executeNonNodeTask } from '../services/unifiedExecutionService.js';
import { emitMonitorActivity } from '../services/monitorLiveEvents.js';
import {
  ALLOCATION_STRATEGIES,
  MULTI_NODE_LIMITS,
  getSiblingGroupConstraints,
} from '../services/multiNodeExecutionService.js';

let bullWorker = null;
let workerStartPromise = null;
let workerClosePromise = null;
let idleShutdownTimer = null;
let delayedWakeupTimer = null;
let unregisterEnqueueHook = null;
let activeJobsCount = 0;

/**
 * Core Task Allocation & Dispatch Handler
 */
export const processTaskJob = async (job) => {
  const { taskId, targetRegion } = job.data;

  console.log(`[TaskWorker] Processing task allocation for task ${taskId} (Region: ${targetRegion})...`);

  const task = await TestingTask.findById(taskId);
  if (!task) {
    console.warn(`[TaskWorker] Task ${taskId} not found. Skipping.`);
    return { success: false, reason: "Task not found" };
  }

  // If task has already been completed, cancelled, or running, skip
  if (task.status !== "pending") {
    console.log(`[TaskWorker] Task ${taskId} is already in state '${task.status}'.`);
    return { success: true, status: task.status };
  }

  const nowMs = Date.now();
  const settings = getRedisRuntimeSettings(process.env);
  const createdMs = task.createdAt ? +new Date(task.createdAt) : nowMs;
  const isExpired =
    (task.expiresAt && +new Date(task.expiresAt) <= nowMs) ||
    (!task.intelligenceProjectId && (nowMs - createdMs) >= settings.maxPendingAgeMs);

  const clientOwner = await User.findById(task.clientId).select("status").lean();
  if (!clientOwner || clientOwner.status === "blocked") {
    await TestingTask.updateOne(
      { _id: task._id, status: "pending", assignedNodeId: null },
      { $set: { status: "failed", resultSummary: { message: "Task cancelled: owner account unavailable" } } }
    ).catch(() => {});
    markTaskSettledInQueue(task._id);
    return { success: false, status: "failed", reason: "owner_unavailable" };
  }

  if (isExpired) {
    try {
      await handleTaskFailure(
        null,
        task._id,
        "pending_allocation_timeout",
        "Task expired before node allocation",
        { suppressNotifications: (nowMs - createdMs) > 3600_000 }
      );
    } catch {
      await TestingTask.updateOne(
        { _id: task._id, status: "pending", assignedNodeId: null },
        { $set: { status: "failed", resultSummary: { message: "Task expired before node allocation" } } }
      ).catch(() => {});
    }
    markTaskSettledInQueue(task._id);
    return { success: false, status: "failed", reason: "expired" };
  }

  if (task.executionSource === "cloud" || task.executionSource === "external") {
    emitMonitorActivity(task, 'running');
    const nonNodeOutcome = await executeNonNodeTask(task);
    markTaskSettledInQueue(task._id);
    return {
      success: Boolean(nonNodeOutcome.result?.success),
      status: nonNodeOutcome.task?.status || "settled",
      executionSource: task.executionSource,
    };
  }

  const groupConstraints = await getSiblingGroupConstraints(task);
  if (
    task.allocationStrategy === ALLOCATION_STRATEGIES.DISTRIBUTED_WORKLOAD &&
    groupConstraints.sameDomainActiveCount >= MULTI_NODE_LIMITS.maxDomainConcurrentChildren &&
    (job?.attemptsMade || 0) === 0
  ) {
    throw new Error(`Per-domain concurrency limit active for ${task.targetUrl}; delaying child dispatch.`);
  }

  // ML and JS fallback only return nodes that passed the same eligibility gate.
  const ranking = await rankEligibleNodes(task.targetRegion, {
    taskId: task._id,
    serviceType: task.serviceType,
    ...(task.performanceProfile === 'pageload' ? { performanceProfile: 'pageload' } : {}),
    connectionRequirement: task.connectionRequirement,
    excludeNodeIds: groupConstraints.excludeNodeIds,
    avoidNetworkIps: groupConstraints.avoidNetworkIps,
    avoidUserIds: groupConstraints.avoidUserIds,
    preferredNetworkTypes: task.preferredNetworkTypes,
    excludeUserId: (config.isProduction || (config.billing.preventSelfRewardFarming && !config.allowLocalhostTesting))
      ? String(task.clientId)
      : null,
    preferNonOwnerUserId: String(task.clientId),
  });
  if (ranking.nodes.length === 0) {
    console.warn(`[TaskWorker] No available node found for task ${taskId} in region ${targetRegion}. Job will be retried.`);
    throw new Error(`No available active node found in region ${targetRegion}`);
  }

  const io = getIO();
  if (!io) throw new Error("Socket signaling server is unavailable");

  let selectedNode = null;
  let assignedTask = null;
  for (const candidate of ranking.nodes) {
    if (!isNodeConnected(candidate._id)) continue;
    const claimed = await claimTaskOnNode(taskId, candidate._id, task.targetRegion, {
      serviceType: task.serviceType,
      connectionRequirement: task.connectionRequirement,
    });
    if (claimed) {
      assignedTask = claimed.task;
      selectedNode = claimed.node;
      break;
    }
    const current = await TestingTask.findById(taskId).select('status');
    if (current?.status !== 'pending') return { success: true, status: 'already_assigned' };
  }

  if (!selectedNode) throw new Error(`No eligible node capacity remained for task ${taskId}`);
  await markRegionalUptimeRunStarted(assignedTask);
  await markContentChangeRunStarted(assignedTask);
  await markEcommerceObservationStarted(assignedTask);
  await markSslCertificateRunStarted(assignedTask);
  emitMonitorActivity(assignedTask, 'running');
  console.log(`[TaskWorker] Selected node ${selectedNode._id} via ${ranking.source}.`);

  if (!assignedTask.uptimeAlarmId) notifyAndPush({
    userId: assignedTask.clientId,
    eventKey: `task:${assignedTask._id}:assigned`,
    type: "task_status",
    title: "Node Allocated",
    relatedType: "task",
    relatedId: assignedTask._id,
    message: `Assigned task to verified ${selectedNode.region} node (${ranking.source}).`,
  }).catch(() => {});
  emitUserEvent(assignedTask.clientId, "task:status", {
    taskId: String(assignedTask._id),
    status: "assigned",
    nodeRegion: selectedNode.region,
  });

  const allocationEvidence = ranking.allocationMetadata
    ? {
        ...ranking.allocationMetadata,
        selectedNodeId: selectedNode._id.toString(),
      }
    : null;

  // 3. Create or update TaskSession
  let dispatchResult;
  try {
  let session = await TaskSession.findOne({ taskId: assignedTask._id });
  if (!session) {
    session = await TaskSession.create({
      taskId: assignedTask._id,
      clientId: assignedTask.clientId,
      nodeId: selectedNode._id,
      sessionToken: generateSessionToken(),
      status: "created",
      allocationEvidence,
      logs: [
        {
          message: `Allocated to node ${selectedNode.deviceName} (${selectedNode.region}) via ${ranking.source}.`,
        },
      ],
    });
  } else {
    session.nodeId = selectedNode._id;
    session.status = "created";
    session.allocationEvidence = allocationEvidence;
    session.logs.push({
      message: `Reassigned to node ${selectedNode.deviceName} via ${ranking.source}.`,
    });
    await session.save();
  }

  // 4. Create a bound RoutingSession and negotiate a reliable WebRTC
  // DataChannel. Socket.IO carries signaling only; no task payload fallback.
  dispatchResult = await startAndroidSecureRouting({
    taskId: assignedTask._id,
    clientId: assignedTask.clientId,
    nodeId: selectedNode._id,
    emitToNode: (event, payload) => {
      io.to(`node_${selectedNode._id}`).emit(event, payload);
    },
  });
  } catch (error) {
    await handleTaskFailure(null, assignedTask._id, 'allocation_dispatch_failed', error.message);
    throw error;
  }

  console.log(
    `[TaskWorker] Started secure Android route ${dispatchResult.routingSessionId} for task ${assignedTask._id} on node ${selectedNode.deviceName}.`
  );

  // Retry only an assignment that has not started within 45 seconds.
  const assignmentTimer = setTimeout(async () => {
    try {
      const released = await releaseUnstartedAssignment(taskId, selectedNode._id, dispatchResult.routingSessionId);
      if (released) {
        console.warn(
          `[TaskWorker] Node ${selectedNode.deviceName} did not begin task ${taskId} within timeout. Initiating reallocation.`
        );

        await abortAndroidSecureRouting(dispatchResult.routingSessionId, 'datachannel_open_timeout');

        await enqueueTask(released, { force: true });
      }
    } catch (err) {
      console.error("[TaskWorker] Timeout recovery check error:", err.message);
    }
  }, 45000);
  assignmentTimer.unref?.();

  return {
    success: true,
    taskId: assignedTask._id,
    nodeId: selectedNode._id,
    dispatched: true,
    routingSessionId: dispatchResult.routingSessionId,
    selectionSource: ranking.source,
  };
};

const clearWorkerTimers = () => {
  if (idleShutdownTimer) {
    clearTimeout(idleShutdownTimer);
    idleShutdownTimer = null;
  }
  if (delayedWakeupTimer) {
    clearTimeout(delayedWakeupTimer);
    delayedWakeupTimer = null;
  }
};

const closeWorkerQuietly = async (standby = true) => {
  if (workerClosePromise) return workerClosePromise;
  workerClosePromise = (async () => {
    clearWorkerTimers();
    if (bullWorker) {
      const closing = bullWorker;
      bullWorker = null;
      try {
        await closing.close();
      } catch (err) {
        console.warn("[TaskWorker] Worker close warning:", err?.message || err);
      }
    }
    setTaskWorkerStatus(false, { standby });
  })().finally(() => {
    workerClosePromise = null;
  });
  return workerClosePromise;
};

const scheduleIdleWorkerShutdown = () => {
  const settings = getRedisRuntimeSettings(process.env);
  if (!settings.onDemandWorker || !bullWorker || settings.workerIdleTimeoutMs <= 0) {
    return;
  }
  if (idleShutdownTimer) clearTimeout(idleShutdownTimer);
  idleShutdownTimer = setTimeout(async () => {
    idleShutdownTimer = null;
    if (!bullWorker || activeJobsCount > 0) {
      if (bullWorker && activeJobsCount > 0) scheduleIdleWorkerShutdown();
      return;
    }
    try {
      const q = getQueue();
      if (!q || typeof q.getJobCounts !== "function") {
        await closeWorkerQuietly(true);
        return;
      }
      const counts = await q.getJobCounts("waiting", "active", "delayed");
      const waiting = counts?.waiting ?? 0;
      const active = counts?.active ?? 0;
      const delayed = counts?.delayed ?? 0;
      if (waiting > 0 || active > 0) {
        scheduleIdleWorkerShutdown();
        return;
      }
      if (delayed > 0 && typeof q.getDelayed === "function") {
        const delayedJobs = await q.getDelayed(0, 0).catch(() => []);
        const nextJob = Array.isArray(delayedJobs) ? delayedJobs[0] : null;
        const wakeAtMs = nextJob
          ? (Number(nextJob.timestamp || Date.now()) + Number(nextJob.delay || settings.backoffDelayMs))
          : (Date.now() + settings.backoffDelayMs);
        const wakeInMs = Math.min(Math.max(500, wakeAtMs - Date.now()), 300000);
        await closeWorkerQuietly(true);
        delayedWakeupTimer = setTimeout(() => {
          delayedWakeupTimer = null;
          void ensureTaskWorkerRunning();
        }, wakeInMs);
        delayedWakeupTimer.unref?.();
        console.log(`[TaskWorker] BullMQ worker entered standby with delayed wakeup in ${Math.round(wakeInMs / 1000)}s.`);
        return;
      }
      await closeWorkerQuietly(true);
      console.log("[TaskWorker] BullMQ worker entered idle standby (0 idle Redis commands).");
    } catch (err) {
      console.warn("[TaskWorker] Idle shutdown check failed:", err?.message || err);
    }
  }, settings.workerIdleTimeoutMs);
  idleShutdownTimer.unref?.();
};

export const ensureTaskWorkerRunning = async () => {
  const settings = getRedisRuntimeSettings(process.env);
  const isRedis = getIsRedisAvailable();
  const redisConnection = getRedisConnection();

  if (settings.singleInstanceMode || !isRedis || !redisConnection) {
    return { started: false, mode: "in-memory" };
  }
  if (workerClosePromise) {
    await workerClosePromise;
  }
  if (bullWorker) {
    scheduleIdleWorkerShutdown();
    return { started: true, alreadyRunning: true };
  }
  if (workerStartPromise) {
    return workerStartPromise;
  }

  workerStartPromise = (async () => {
    try {
      clearWorkerTimers();
      const worker = new Worker(
        "task-queue",
        async (job) => {
          activeJobsCount++;
          try {
            return await processTaskJob(job);
          } finally {
            activeJobsCount = Math.max(0, activeJobsCount - 1);
          }
        },
        {
          connection: redisConnection,
          concurrency: settings.workerConcurrency,
          drainDelay: settings.drainDelaySec,
          stalledInterval: settings.stalledIntervalMs,
          lockDuration: settings.lockDurationMs,
        }
      );

      worker.on("completed", (job) => {
        console.log(`[TaskWorker] BullMQ Job ${job.id} completed successfully.`);
        invalidateDiagnosticsCache();
        scheduleIdleWorkerShutdown();
      });

      worker.on("failed", (job, err) => {
        console.error(`[TaskWorker] BullMQ Job ${job?.id} failed:`, err.message);
        invalidateDiagnosticsCache();
        scheduleIdleWorkerShutdown();
      });

      bullWorker = worker;
      setTaskWorkerStatus(true, { standby: false });
      scheduleIdleWorkerShutdown();
      console.log(
        `[TaskWorker] BullMQ worker active (concurrency=${settings.workerConcurrency}, drainDelay=${settings.drainDelaySec}s, stalledInterval=${Math.round(settings.stalledIntervalMs / 1000)}s, onDemand=${settings.onDemandWorker}).`
      );
      return { started: true, alreadyRunning: false };
    } catch (error) {
      console.error("[TaskWorker] Failed to start BullMQ worker, attaching to in-memory queue:", error.message);
      setTaskWorkerStatus(false, { standby: false });
      return { started: false, error: error.message };
    }
  })().finally(() => {
    workerStartPromise = null;
  });

  return workerStartPromise;
};

/**
 * Initializes and starts the background task worker (or arms on-demand standby in free-tier mode)
 */
export const startTaskWorker = () => {
  const settings = getRedisRuntimeSettings(process.env);
  const isRedis = getIsRedisAvailable();
  const redisConnection = getRedisConnection();
  // Always keep in-memory handler attached for single-instance / Redis fallback operation.
  const memoryQueue = getMemoryQueue();
  if (!memoryQueue.handlers.includes(processTaskJob)) memoryQueue.registerHandler(processTaskJob);

  if (!unregisterEnqueueHook) {
    unregisterEnqueueHook = registerOnEnqueueHook(() => ensureTaskWorkerRunning());
  }

  if (isRedis && redisConnection && !settings.singleInstanceMode) {
    if (!settings.onDemandWorker) {
      void ensureTaskWorkerRunning();
      return;
    }

    setTaskWorkerStatus(false, { standby: true });
    console.log("[TaskWorker] BullMQ worker armed in on-demand standby (wakes automatically on enqueue).");
    // Probe once asynchronously in case persisted Redis jobs exist from before restart.
    void getQueueDiagnostics({ refreshPing: false })
      .then((diag) => {
        const pendingWork = (diag?.counts?.pending || 0) + (diag?.counts?.active || 0) + (diag?.counts?.delayed || 0);
        if (pendingWork > 0) {
          void ensureTaskWorkerRunning();
        }
      })
      .catch(() => {});
  } else {
    setTaskWorkerStatus(true, { standby: false });
    console.log("[TaskWorker] Attaching worker to Resilient In-Memory Task Queue.");
  }
};

export const stopTaskWorker = async () => {
  if (unregisterEnqueueHook) {
    unregisterEnqueueHook();
    unregisterEnqueueHook = null;
  }
  if (workerStartPromise) {
    await workerStartPromise.catch(() => null);
  }
  await closeWorkerQuietly(false);
};

export default {
  startTaskWorker,
  stopTaskWorker,
  ensureTaskWorkerRunning,
  processTaskJob,
};
