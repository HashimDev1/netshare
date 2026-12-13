import { Queue } from "bullmq";
import IORedis from "ioredis";
import EventEmitter from "events";
import { resolveRedisQueueConfig } from "../config/env.js";

const MAX_RECENT_ENQUEUE_CACHE = 5000;
const QUOTA_ERROR_REGEX = /max daily request limit|max requests? limit|NOPERM|max number of clients|READONLY/i;

export const getRedisRuntimeSettings = (envVars = process.env) => resolveRedisQueueConfig(envVars);

const buildRedisConnectionOptions = (settings) => {
  const baseOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectTimeout: settings.url ? 5000 : 2500,
    lazyConnect: true,
    ...(settings.tls ? { tls: { rejectUnauthorized: true } } : {}),
  };
  if (settings.url) {
    return { ...baseOptions, url: settings.url };
  }
  return {
    ...baseOptions,
    host: settings.host,
    port: settings.port,
    password: settings.password,
  };
};

let redisConnection = null;
let connectedEndpointSignature = null;
let taskQueue = null;
let isRedisAvailable = false;
let lastHealthyCheckAt = null;
let lastHealthyCheckMs = 0;
let lastQueueError = null;
let workerRunningState = false;
let workerStandbyState = false;
let cachedMemoryPolicy;
let cachedCounts = null;
let cachedCountsAt = 0;
let reconnectCircuitUntil = 0;
let quotaExhaustedDetected = false;
const onEnqueueHooks = new Set();
const recentEnqueueMap = new Map();

const isMultiWorkerStrictMode = () =>
  process.env.NODE_ENV === "production" &&
  (process.env.MULTI_WORKER_PRODUCTION === "true" || process.env.REQUIRE_REDIS === "true");

const getEndpointSignature = (settings) =>
  settings.url ? `url:${settings.url}` : `tcp:${settings.host}:${settings.port}:${settings.tls}`;

const pruneRecentEnqueueCache = (now = Date.now()) => {
  if (recentEnqueueMap.size === 0) return;
  for (const [k, v] of recentEnqueueMap.entries()) {
    if (now >= v.expiresAt) {
      recentEnqueueMap.delete(k);
    }
  }
  while (recentEnqueueMap.size > MAX_RECENT_ENQUEUE_CACHE) {
    const oldestKey = recentEnqueueMap.keys().next().value;
    if (oldestKey === undefined) break;
    recentEnqueueMap.delete(oldestKey);
  }
};

export const invalidateDiagnosticsCache = () => {
  cachedCounts = null;
  cachedCountsAt = 0;
};

export const markTaskSettledInQueue = (taskId) => {
  const id = String(taskId || "");
  if (id) {
    recentEnqueueMap.delete(id);
  }
  invalidateDiagnosticsCache();
};

export const registerOnEnqueueHook = (hookFn) => {
  if (typeof hookFn === "function") {
    onEnqueueHooks.add(hookFn);
    return () => onEnqueueHooks.delete(hookFn);
  }
  return () => {};
};

const notifyEnqueueHooks = () => {
  for (const fn of onEnqueueHooks) {
    try {
      const res = fn();
      if (res && typeof res.catch === "function") {
        res.catch(() => {});
      }
    } catch (_) {}
  }
};

const safeCloseConnection = async (client, queue) => {
  try {
    if (queue) await queue.close();
  } catch (_) {}
  try {
    if (client) {
      await Promise.race([
        client.quit(),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]);
      if (client.status && client.status !== "end") {
        client.disconnect(false);
      }
    }
  } catch (_) {
    try {
      client?.disconnect(false);
    } catch (_) {}
  }
};

// Resilient in-memory fallback / single-instance queue when Redis is intentionally disabled or offline
class InMemoryQueue extends EventEmitter {
  constructor(name) {
    super();
    this.name = name;
    this.jobs = [];
    this.delayedTimers = new Map();
    this.activeTaskIds = new Set();
    this.isProcessing = false;
    this.handlers = [];
  }

  async add(jobName, data, options = {}) {
    const taskIdKey = String(data.taskId);
    if (this.activeTaskIds.has(taskIdKey) || this.delayedTimers.has(taskIdKey)) {
      return { id: `mem_active_${taskIdKey}`, name: jobName, data, opts: options, deduplicated: true };
    }
    const existing = this.jobs.find((job) => String(job.data.taskId) === taskIdKey);
    if (existing) return existing;
    const job = {
      id: `mem_job_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      name: jobName,
      data,
      opts: options,
      priority: Number.isInteger(options.priority) ? options.priority : 50,
      timestamp: Date.now(),
      attemptsMade: 0,
      maxAttempts: options.attempts || 3,
      backoffDelayMs: Number(options?.backoff?.delay || options?.backoffDelayMs || 1500),
    };
    this.jobs.push(job);
    this.jobs.sort((a, b) => a.priority - b.priority || a.timestamp - b.timestamp);
    setImmediate(() => this.processNext());
    return job;
  }

  async removeByTaskId(taskId) {
    const key = String(taskId);
    const timer = this.delayedTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.delayedTimers.delete(key);
    }
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((job) => String(job.data?.taskId) !== key);
    return this.jobs.length < before || Boolean(timer);
  }

  clearAll() {
    for (const timer of this.delayedTimers.values()) {
      clearTimeout(timer);
    }
    this.delayedTimers.clear();
    this.activeTaskIds.clear();
    this.jobs = [];
    this.isProcessing = false;
  }

  getCounts() {
    return {
      pending: this.jobs.length,
      active: this.isProcessing ? 1 : 0,
      delayed: this.delayedTimers.size,
      failed: 0,
      completed: 0,
    };
  }

  registerHandler(handler) {
    if (!this.handlers.includes(handler)) {
      this.handlers.push(handler);
    }
    setImmediate(() => this.processNext());
  }

  async processNext() {
    if (this.isProcessing || this.jobs.length === 0 || this.handlers.length === 0) {
      return;
    }

    this.isProcessing = true;
    const job = this.jobs.shift();
    const taskIdKey = String(job.data?.taskId || '');
    if (taskIdKey) this.activeTaskIds.add(taskIdKey);

    try {
      for (const handler of this.handlers) {
        await handler(job);
      }
    } catch (err) {
      console.error(`[InMemoryQueue] Error processing job ${job.id}:`, err.message);
      job.attemptsMade++;
      if (job.attemptsMade < job.maxAttempts) {
        const retryWaitMs = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'
          ? 25
          : Math.min(Math.max(1000, Number(job.backoffDelayMs || 2000)), 15000);
        console.log(`[InMemoryQueue] Retrying job ${job.id} in ${retryWaitMs}ms (attempt ${job.attemptsMade + 1}/${job.maxAttempts})`);
        const timer = setTimeout(() => {
          this.delayedTimers.delete(taskIdKey);
          this.jobs.push(job);
          this.jobs.sort((a, b) => a.priority - b.priority || a.timestamp - b.timestamp);
          this.processNext();
        }, retryWaitMs);
        timer.unref?.();
        if (taskIdKey) this.delayedTimers.set(taskIdKey, timer);
      }
    } finally {
      if (taskIdKey) this.activeTaskIds.delete(taskIdKey);
      this.isProcessing = false;
      if (this.jobs.length > 0) {
        setImmediate(() => this.processNext());
      }
    }
  }
}

const memoryQueue = new InMemoryQueue("task-queue");

/**
 * Initializes Redis connection and BullMQ queue, or explicitly runs single-instance in-memory mode.
 */
export const initTaskQueue = async (options = {}) => {
  const settings = getRedisRuntimeSettings(process.env);
  const isTestRuntime =
    (process.env.NODE_ENV === "test" || process.env.VITEST === "true") &&
    process.env.ALLOW_REDIS_IN_TESTS !== "true";

  if (settings.requestedSingleInstance && isMultiWorkerStrictMode()) {
    const strictError = new Error(
      "Redis is required in multi-worker production mode. SINGLE_INSTANCE_MODE / QUEUE_MODE=in_memory cannot be used."
    );
    strictError.code = "REDIS_REQUIRED_IN_MULTI_WORKER_MODE";
    throw strictError;
  }

  if (isTestRuntime || settings.singleInstanceMode) {
    if (redisConnection || taskQueue) {
      await safeCloseConnection(redisConnection, taskQueue);
      redisConnection = null;
      taskQueue = null;
      connectedEndpointSignature = null;
    }
    isRedisAvailable = false;
    lastQueueError = null;
    invalidateDiagnosticsCache();
    if (settings.singleInstanceMode) {
      console.log("[TaskQueueService] Running in explicit single-instance in-memory mode (Redis disabled).");
    }
    return {
      isRedis: false,
      singleInstanceMode: settings.singleInstanceMode,
      queue: memoryQueue,
    };
  }

  const endpointSig = getEndpointSignature(settings);
  if (
    !options.force &&
    redisConnection &&
    isRedisAvailable &&
    taskQueue &&
    connectedEndpointSignature === endpointSig
  ) {
    return { isRedis: true, singleInstanceMode: false, queue: taskQueue };
  }

  if (!options.force && reconnectCircuitUntil > Date.now()) {
    isRedisAvailable = false;
    return { isRedis: false, singleInstanceMode: false, queue: memoryQueue };
  }

  if (redisConnection || taskQueue) {
    await safeCloseConnection(redisConnection, taskQueue);
    redisConnection = null;
    taskQueue = null;
    connectedEndpointSignature = null;
  }

  try {
    let everConnected = false;
    const connOpts = buildRedisConnectionOptions(settings);
    const retryStrategy = (times) => {
      if (!everConnected && times > 2) return null;
      if (quotaExhaustedDetected || times > 4) {
        reconnectCircuitUntil = Date.now() + settings.reconnectCircuitCooldownMs;
        return null;
      }
      return Math.min(2000 * Math.pow(2, times - 1), 60000);
    };
    const redisClient = connOpts.url
      ? new IORedis(connOpts.url, {
          maxRetriesPerRequest: connOpts.maxRetriesPerRequest,
          enableReadyCheck: connOpts.enableReadyCheck,
          connectTimeout: connOpts.connectTimeout,
          lazyConnect: connOpts.lazyConnect,
          ...(connOpts.tls ? { tls: connOpts.tls } : {}),
          retryStrategy,
        })
      : new IORedis({
          ...connOpts,
          retryStrategy,
        });

    redisClient.on("error", (err) => {
      const msg = err?.message || "Redis connection error";
      lastQueueError = msg;
      if (QUOTA_ERROR_REGEX.test(msg)) {
        quotaExhaustedDetected = true;
        isRedisAvailable = false;
        reconnectCircuitUntil = Date.now() + settings.reconnectCircuitCooldownMs;
      }
    });

    await redisClient.connect();
    everConnected = true;
    quotaExhaustedDetected = false;
    reconnectCircuitUntil = 0;
    redisConnection = redisClient;
    connectedEndpointSignature = endpointSig;
    isRedisAvailable = true;
    lastQueueError = null;
    cachedMemoryPolicy = undefined;
    lastHealthyCheckMs = Date.now();
    lastHealthyCheckAt = new Date(lastHealthyCheckMs).toISOString();
    invalidateDiagnosticsCache();

    redisClient.on("close", () => {
      isRedisAvailable = false;
    });
    redisClient.on("ready", () => {
      isRedisAvailable = true;
      lastQueueError = null;
      quotaExhaustedDetected = false;
      reconnectCircuitUntil = 0;
      lastHealthyCheckMs = Date.now();
      lastHealthyCheckAt = new Date(lastHealthyCheckMs).toISOString();
    });

    taskQueue = new Queue("task-queue", {
      connection: redisConnection,
      defaultJobOptions: {
        attempts: settings.maxJobAttempts,
        backoff: {
          type: "exponential",
          delay: settings.backoffDelayMs,
        },
        removeOnComplete: { count: 25, age: 3600 },
        removeOnFail: { count: 50, age: 86400 },
      },
    });

    const displayEndpoint = settings.url
      ? settings.url.replace(/\/\/([^:@/]+:)?[^@/]+@/, "//***@")
      : `${settings.host}:${settings.port}`;
    const modeTag = settings.freeTierMode ? " (free-tier optimized)" : "";
    console.log(`[TaskQueueService] Connected to Redis BullMQ at ${displayEndpoint}${modeTag}`);
    return { isRedis: true, singleInstanceMode: false, queue: taskQueue };
  } catch (error) {
    isRedisAvailable = false;
    lastQueueError = error?.message || "Redis unavailable";
    if (QUOTA_ERROR_REGEX.test(lastQueueError)) {
      quotaExhaustedDetected = true;
      reconnectCircuitUntil = Date.now() + settings.reconnectCircuitCooldownMs;
    }
    if (isMultiWorkerStrictMode()) {
      const strictError = new Error(
        `Redis is required in multi-worker production mode (${lastQueueError}). Silent in-memory fallback is disabled.`
      );
      strictError.code = "REDIS_REQUIRED_IN_MULTI_WORKER_MODE";
      throw strictError;
    }
    console.log("[TaskQueueService] Redis unavailable; active in Resilient In-Memory Task Queue mode.");
    return { isRedis: false, singleInstanceMode: false, queue: memoryQueue };
  }
};

/**
 * Enqueue a task for dynamic allocation and real-time execution.
 * Uses bounded cooldown deduplication and BullMQ atomic jobId deduplication
 * to eliminate unnecessary getJob/getState/remove loops against hosted Redis.
 */
export const enqueueTask = async (taskData, options = {}) => {
  const settings = getRedisRuntimeSettings(process.env);
  const taskId = taskData._id || taskData.taskId;
  const id = String(taskId || "");
  if (!id) {
    throw new Error("enqueueTask requires taskData._id or taskData.taskId");
  }

  if (taskData.status && !["pending", "queued", "assigned"].includes(taskData.status)) {
    return {
      queueType: isRedisAvailable && !settings.singleInstanceMode ? "redis-bullmq" : "in-memory-queue",
      jobId: id,
      skippedStatus: taskData.status,
      deduplicated: true,
    };
  }
  if (taskData.expiresAt && +new Date(taskData.expiresAt) <= Date.now()) {
    return {
      queueType: isRedisAvailable && !settings.singleInstanceMode ? "redis-bullmq" : "in-memory-queue",
      jobId: id,
      skippedExpired: true,
      deduplicated: true,
    };
  }

  const now = Date.now();
  const bypassCooldown = Boolean(options.force || options.ignoreCooldown);
  const existingCooldown = recentEnqueueMap.get(id);
  const willUseRedis = !settings.singleInstanceMode && isRedisAvailable && Boolean(taskQueue);

  if (!bypassCooldown && existingCooldown && now < existingCooldown.expiresAt) {
    return {
      queueType: willUseRedis ? "redis-bullmq" : "in-memory-queue",
      jobId: id,
      deduplicated: true,
      skippedCooldown: true,
    };
  }

  const payload = {
    taskId,
    targetUrl: taskData.targetUrl,
    serviceType: taskData.serviceType,
    targetRegion: taskData.targetRegion,
    executionLimit: taskData.executionLimit,
    estimatedCost: taskData.estimatedCost,
    clientId: taskData.clientId,
    createdAt: new Date(now).toISOString(),
  };
  const delayMs = Number(options?.delayMs) > 0 ? Math.min(86400000, Math.round(Number(options.delayMs))) : 0;
  const attempts = Number.isInteger(options?.attempts)
    ? Math.max(1, Math.min(5, options.attempts))
    : settings.maxJobAttempts;
  const backoffDelayMs = Number.isInteger(options?.backoffDelayMs)
    ? Math.max(500, Math.min(300000, options.backoffDelayMs))
    : settings.backoffDelayMs;
  const priority = Number.isInteger(options?.priority) ? Math.max(1, Math.min(100, options.priority)) : undefined;

  const cooldownDuration = Number.isInteger(options?.cooldownMs)
    ? Math.max(250, options.cooldownMs)
    : settings.enqueueCooldownMs;
  pruneRecentEnqueueCache(now);

  if (willUseRedis) {
    try {
      const queued = (async () => {
        // Check existing job state ONLY when recovering stale/failed jobs or forced re-enqueue
        // so normal submissions execute a single atomic BullMQ addJob call.
        if (options.fromRecovery || options.force) {
          const existing = await taskQueue.getJob(id);
          if (existing) {
            const state = await existing.getState();
            if (["waiting", "active", "delayed"].includes(state)) {
              return { queueType: "redis-bullmq", jobId: existing.id, deduplicated: true };
            }
            if (["failed", "completed"].includes(state)) {
              await existing.remove();
            }
          }
        }
        const job = await taskQueue.add("execute-testing-task", payload, {
          jobId: id,
          attempts,
          backoff: { type: "exponential", delay: backoffDelayMs },
          ...(priority !== undefined ? { priority } : {}),
          ...(delayMs > 0 ? { delay: delayMs } : {}),
        });
        return { queueType: "redis-bullmq", jobId: job.id };
      })();

      let timer;
      let result;
      try {
        result = await Promise.race([
          queued,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("Redis queue timeout")), 2500);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }

      recentEnqueueMap.set(id, {
        enqueuedAt: now,
        expiresAt: now + cooldownDuration + delayMs,
      });
      invalidateDiagnosticsCache();
      notifyEnqueueHooks();
      return result;
    } catch (err) {
      lastQueueError = err?.message || "Redis enqueue failure";
      isRedisAvailable = false;
      if (QUOTA_ERROR_REGEX.test(lastQueueError)) {
        quotaExhaustedDetected = true;
        reconnectCircuitUntil = Date.now() + settings.reconnectCircuitCooldownMs;
      }
      if (isMultiWorkerStrictMode()) {
        throw err;
      }
    }
  }

  if (isMultiWorkerStrictMode()) {
    const strictError = new Error("Redis task queue unavailable; unsafe multi-worker in-memory fallback rejected");
    strictError.code = "REDIS_REQUIRED_IN_MULTI_WORKER_MODE";
    throw strictError;
  }

  const runAdd = () =>
    memoryQueue.add("execute-testing-task", payload, {
      attempts,
      ...(priority !== undefined ? { priority } : {}),
    });

  recentEnqueueMap.set(id, {
    enqueuedAt: now,
    expiresAt: now + cooldownDuration + delayMs,
  });
  invalidateDiagnosticsCache();

  if (delayMs > 0 && !(process.env.NODE_ENV === "test" || process.env.VITEST === "true")) {
    const timer = setTimeout(() => {
      memoryQueue.delayedTimers.delete(id);
      runAdd().catch(() => {});
    }, delayMs);
    timer.unref?.();
    memoryQueue.delayedTimers.set(id, timer);
    return { queueType: "in-memory-queue", jobId: `delayed_${id}` };
  }

  const job = await runAdd();
  return { queueType: "in-memory-queue", jobId: job.id };
};

export const cancelQueuedTask = async (taskId) => {
  const id = String(taskId || "");
  if (!id) return { removed: false };
  recentEnqueueMap.delete(id);
  let removedFromRedis = false;
  if (isRedisAvailable && taskQueue) {
    try {
      const existing = await taskQueue.getJob(id);
      if (existing) {
        const state = await existing.getState();
        if (["waiting", "delayed", "paused", "failed"].includes(state)) {
          await existing.remove();
          removedFromRedis = true;
        }
      }
    } catch (_) {}
  }
  const removedFromMem = await memoryQueue.removeByTaskId(id);
  invalidateDiagnosticsCache();
  return { removed: removedFromRedis || removedFromMem, removedFromRedis, removedFromMem };
};

export const setTaskWorkerStatus = (running, { standby } = {}) => {
  workerRunningState = Boolean(running);
  if (standby !== undefined) {
    workerStandbyState = Boolean(standby);
  } else if (running) {
    workerStandbyState = false;
  }
};

export const pingQueueRedis = async ({ force = false } = {}) => {
  const settings = getRedisRuntimeSettings(process.env);
  if (settings.singleInstanceMode) {
    return { ok: false, singleInstanceMode: true, latencyMs: null, error: null };
  }
  if (!redisConnection) {
    return { ok: false, latencyMs: null, error: lastQueueError || "Redis connection not initialized" };
  }
  if (!force && isRedisAvailable && lastHealthyCheckMs > 0 && (Date.now() - lastHealthyCheckMs) < settings.diagnosticsCacheTtlMs) {
    return { ok: true, latencyMs: 0, cached: true, error: null };
  }
  const t0 = Date.now();
  try {
    const pong = await Promise.race([
      redisConnection.ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Redis PING timeout")), 1500)),
    ]);
    const latencyMs = Date.now() - t0;
    if (pong === "PONG") {
      isRedisAvailable = true;
      lastQueueError = null;
      lastHealthyCheckMs = Date.now();
      lastHealthyCheckAt = new Date(lastHealthyCheckMs).toISOString();
      return { ok: true, latencyMs, error: null };
    }
    return { ok: false, latencyMs, error: `Unexpected PING response: ${pong}` };
  } catch (err) {
    isRedisAvailable = false;
    lastQueueError = err?.message || "Redis PING failed";
    if (QUOTA_ERROR_REGEX.test(lastQueueError)) {
      quotaExhaustedDetected = true;
      reconnectCircuitUntil = Date.now() + settings.reconnectCircuitCooldownMs;
    }
    return { ok: false, latencyMs: Date.now() - t0, error: lastQueueError };
  }
};

export const getQueueDiagnostics = async ({ refreshPing = false, force = false } = {}) => {
  const settings = getRedisRuntimeSettings(process.env);

  let reportedHost = settings.host;
  let reportedPort = settings.port;
  if (settings.url) {
    try {
      const parsed = new URL(settings.url);
      reportedHost = parsed.hostname || settings.host;
      reportedPort = Number(parsed.port) || (settings.tls ? 6380 : 6379);
    } catch (_) {}
  }

  if (settings.singleInstanceMode) {
    return {
      connected: false,
      singleInstanceMode: true,
      intentionallyDisabled: true,
      freeTierMode: settings.freeTierMode,
      onDemandWorker: false,
      mode: "single_instance_in_memory",
      provider: "in-memory-queue",
      host: null,
      port: null,
      tls: false,
      workerRunning: memoryQueue.handlers.length > 0,
      workerStandby: false,
      counts: memoryQueue.getCounts(),
      memoryPolicy: null,
      lastHealthyCheckAt: null,
      error: null,
      multiWorkerStrict: false,
    };
  }

  const now = Date.now();
  if (force || (refreshPing && (!isRedisAvailable || (now - lastHealthyCheckMs) >= settings.diagnosticsCacheTtlMs))) {
    if (!redisConnection) {
      await initTaskQueue({ force });
    } else {
      await pingQueueRedis({ force });
    }
  }

  let counts = memoryQueue.getCounts();
  let evictPolicy = cachedMemoryPolicy ?? null;
  let countsFromCache = false;

  if (isRedisAvailable && taskQueue) {
    const cacheFresh = !force && cachedCounts && (Date.now() - cachedCountsAt) < settings.diagnosticsCacheTtlMs;
    if (cacheFresh) {
      counts = cachedCounts;
      countsFromCache = true;
    } else {
      try {
        const raw = await taskQueue.getJobCounts("waiting", "active", "delayed", "failed", "completed");
        counts = {
          pending: raw.waiting ?? 0,
          active: raw.active ?? 0,
          delayed: raw.delayed ?? 0,
          failed: raw.failed ?? 0,
          completed: raw.completed ?? 0,
        };
        cachedCounts = counts;
        cachedCountsAt = Date.now();

        // Only inspect CONFIG GET maxmemory-policy on explicit live verification when not previously resolved
        if (force && cachedMemoryPolicy === undefined && typeof redisConnection?.config === "function") {
          const cfg = await redisConnection.config("GET", "maxmemory-policy").catch(() => null);
          cachedMemoryPolicy = Array.isArray(cfg) && cfg.length >= 2 ? cfg[1] : "managed_or_restricted";
          evictPolicy = cachedMemoryPolicy;
        }
      } catch (err) {
        lastQueueError = err?.message || "Failed reading queue counts";
      }
    }
  }

  return {
    connected: isRedisAvailable,
    singleInstanceMode: false,
    intentionallyDisabled: false,
    freeTierMode: settings.freeTierMode,
    onDemandWorker: settings.onDemandWorker,
    mode: isRedisAvailable
      ? (settings.freeTierMode ? "redis_free_tier" : "redis_standard")
      : "fallback_in_memory",
    provider: isRedisAvailable ? "redis-bullmq" : "in-memory-queue",
    host: reportedHost,
    port: reportedPort,
    tls: settings.tls,
    workerRunning: workerRunningState || (!isRedisAvailable && memoryQueue.handlers.length > 0),
    workerStandby: isRedisAvailable ? (!workerRunningState && workerStandbyState) : false,
    counts,
    cached: countsFromCache,
    memoryPolicy: evictPolicy,
    lastHealthyCheckAt,
    error: isRedisAvailable ? null : lastQueueError,
    multiWorkerStrict: isMultiWorkerStrictMode(),
  };
};

export const shutdownTaskQueue = async () => {
  await safeCloseConnection(redisConnection, taskQueue);
  redisConnection = null;
  taskQueue = null;
  connectedEndpointSignature = null;
  isRedisAvailable = false;
  workerRunningState = false;
  workerStandbyState = false;
  invalidateDiagnosticsCache();
};

export const resetTaskQueueStateForTesting = async () => {
  await shutdownTaskQueue();
  memoryQueue.clearAll();
  recentEnqueueMap.clear();
  onEnqueueHooks.clear();
  lastHealthyCheckAt = null;
  lastHealthyCheckMs = 0;
  lastQueueError = null;
  cachedMemoryPolicy = undefined;
  reconnectCircuitUntil = 0;
  quotaExhaustedDetected = false;
};

export const getQueue = () => (isRedisAvailable && taskQueue ? taskQueue : memoryQueue);
export const getRedisConnection = () => redisConnection;
export const getIsRedisAvailable = () => isRedisAvailable;
export const getMemoryQueue = () => memoryQueue;

export default {
  initTaskQueue,
  enqueueTask,
  cancelQueuedTask,
  setTaskWorkerStatus,
  pingQueueRedis,
  getQueueDiagnostics,
  getQueue,
  getRedisConnection,
  getIsRedisAvailable,
  getMemoryQueue,
  shutdownTaskQueue,
  getRedisRuntimeSettings,
  registerOnEnqueueHook,
  invalidateDiagnosticsCache,
  markTaskSettledInQueue,
};
