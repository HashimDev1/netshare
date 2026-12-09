import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import EventEmitter from "events";

const REDIS_URL = (process.env.REDIS_URL || "").trim();
const REDIS_TLS = process.env.REDIS_TLS === "true" || REDIS_URL.toLowerCase().startsWith("rediss://");
const REDIS_HOST = process.env.REDIS_HOST || "127.0.0.1";
const REDIS_PORT = parseInt(process.env.REDIS_PORT || "6379", 10);
const REDIS_PASSWORD = process.env.REDIS_PASSWORD || undefined;

const buildRedisConnectionOptions = () => {
  const baseOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectTimeout: REDIS_URL ? 5000 : 2500,
    lazyConnect: true,
    ...(REDIS_TLS ? { tls: { rejectUnauthorized: true } } : {}),
  };
  if (REDIS_URL) {
    return { ...baseOptions, url: REDIS_URL };
  }
  return {
    ...baseOptions,
    host: REDIS_HOST,
    port: REDIS_PORT,
    password: REDIS_PASSWORD,
  };
};

let redisConnection = null;
let taskQueue = null;
let isRedisAvailable = false;
let lastHealthyCheckAt = null;
let lastQueueError = null;
let workerRunningState = false;

const isMultiWorkerStrictMode = () =>
  process.env.NODE_ENV === "production" &&
  (process.env.MULTI_WORKER_PRODUCTION === "true" || process.env.REQUIRE_REDIS === "true");

// Resilient in-memory fallback queue when Redis is offline in single-instance scenarios
class InMemoryQueue extends EventEmitter {
  constructor(name) {
    super();
    this.name = name;
    this.jobs = [];
    this.isProcessing = false;
    this.handlers = [];
  }

  async add(jobName, data, options = {}) {
    const existing = this.jobs.find(job => String(job.data.taskId) === String(data.taskId));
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
    };
    this.jobs.push(job);
    this.jobs.sort((a, b) => a.priority - b.priority || a.timestamp - b.timestamp);
    setImmediate(() => this.processNext());
    return job;
  }

  async removeByTaskId(taskId) {
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((job) => String(job.data?.taskId) !== String(taskId));
    return this.jobs.length < before;
  }

  getCounts() {
    return {
      pending: this.jobs.length,
      active: this.isProcessing ? 1 : 0,
      delayed: 0,
      failed: 0,
      completed: 0,
    };
  }

  registerHandler(handler) {
    this.handlers.push(handler);
    setImmediate(() => this.processNext());
  }

  async processNext() {
    if (this.isProcessing || this.jobs.length === 0 || this.handlers.length === 0) {
      return;
    }

    this.isProcessing = true;
    const job = this.jobs.shift();

    try {
      for (const handler of this.handlers) {
        await handler(job);
      }
    } catch (err) {
      console.error(`[InMemoryQueue] Error processing job ${job.id}:`, err.message);
      job.attemptsMade++;
      if (job.attemptsMade < job.maxAttempts) {
        console.log(`[InMemoryQueue] Retrying job ${job.id} (attempt ${job.attemptsMade + 1}/${job.maxAttempts})`);
        this.jobs.push(job);
        this.jobs.sort((a, b) => a.priority - b.priority || a.timestamp - b.timestamp);
      }
    } finally {
      this.isProcessing = false;
      if (this.jobs.length > 0) {
        setImmediate(() => this.processNext());
      }
    }
  }
}

const memoryQueue = new InMemoryQueue("task-queue");

/**
 * Initializes Redis connection and BullMQ queue
 */
export const initTaskQueue = async () => {
  const isTestRuntime =
    (process.env.NODE_ENV === "test" || process.env.VITEST === "true") &&
    process.env.ALLOW_REDIS_IN_TESTS !== "true";
  if (isTestRuntime) {
    isRedisAvailable = false;
    lastQueueError = null;
    return { isRedis: false, queue: memoryQueue };
  }
  try {
    let everConnected = false;
    const connOpts = buildRedisConnectionOptions();
    const retryStrategy = (times) => {
      if (!everConnected && times > 2) return null;
      return Math.min(times * 1000, 5000);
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
      lastQueueError = err?.message || "Redis connection error";
    });

    await redisClient.connect();
    everConnected = true;
    redisConnection = redisClient;
    isRedisAvailable = true;
    lastQueueError = null;
    lastHealthyCheckAt = new Date().toISOString();
    redisClient.on('close', () => {
      isRedisAvailable = false;
    });
    redisClient.on('ready', () => {
      isRedisAvailable = true;
      lastQueueError = null;
      lastHealthyCheckAt = new Date().toISOString();
    });

    taskQueue = new Queue("task-queue", {
      connection: redisConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 2000,
        },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    });

    const displayEndpoint = REDIS_URL
      ? REDIS_URL.replace(/\/\/([^:@/]+:)?[^@/]+@/, "//***@")
      : `${REDIS_HOST}:${REDIS_PORT}`;
    console.log(`[TaskQueueService] Connected to Redis BullMQ at ${displayEndpoint}`);
    return { isRedis: true, queue: taskQueue };
  } catch (error) {
    isRedisAvailable = false;
    lastQueueError = error?.message || "Redis unavailable";
    if (isMultiWorkerStrictMode()) {
      const strictError = new Error(
        `Redis is required in multi-worker production mode (${lastQueueError}). Silent in-memory fallback is disabled.`
      );
      strictError.code = "REDIS_REQUIRED_IN_MULTI_WORKER_MODE";
      throw strictError;
    }
    console.log("[TaskQueueService] Redis not detected on localhost; active in Resilient In-Memory Task Queue mode.");
    return { isRedis: false, queue: memoryQueue };
  }
};

/**
 * Enqueue a task for dynamic allocation and real-time execution
 */
export const enqueueTask = async (taskData, options = {}) => {
  const payload = {
    taskId: taskData._id || taskData.taskId,
    targetUrl: taskData.targetUrl,
    serviceType: taskData.serviceType,
    targetRegion: taskData.targetRegion,
    executionLimit: taskData.executionLimit,
    estimatedCost: taskData.estimatedCost,
    clientId: taskData.clientId,
    createdAt: new Date().toISOString(),
  };
  const delayMs = Number(options?.delayMs) > 0 ? Math.min(86400000, Math.round(Number(options.delayMs))) : 0;
  const attempts = Number.isInteger(options?.attempts) ? Math.max(1, Math.min(5, options.attempts)) : 3;
  const priority = Number.isInteger(options?.priority) ? Math.max(1, Math.min(100, options.priority)) : undefined;

  if (isRedisAvailable && taskQueue) {
    try {
    const queued = (async () => {
    const existing = await taskQueue.getJob(String(payload.taskId));
    if (existing) {
      const state = await existing.getState();
      if (['waiting', 'active', 'delayed'].includes(state)) {
        return { queueType: "redis-bullmq", jobId: existing.id, deduplicated: true };
      }
      if (['failed', 'completed'].includes(state)) {
        await existing.remove();
      }
    }
    const job = await taskQueue.add("execute-testing-task", payload, {
      jobId: String(payload.taskId),
      attempts,
      backoff: { type: "exponential", delay: 3000 },
      ...(priority !== undefined ? { priority } : {}),
      ...(delayMs > 0 ? { delay: delayMs } : {}),
    });
    return { queueType: "redis-bullmq", jobId: job.id };
    })();
    let timer;
    try { return await Promise.race([queued, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Redis queue timeout')), 2000);
    })]); } finally { clearTimeout(timer); }
    } catch (err) {
      lastQueueError = err?.message || "Redis enqueue failure";
      isRedisAvailable = false;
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
  {
    const runAdd = () => memoryQueue.add("execute-testing-task", payload, {
      attempts,
      ...(priority !== undefined ? { priority } : {}),
    });
    if (delayMs > 0 && !(process.env.NODE_ENV === 'test' || process.env.VITEST === 'true')) {
      setTimeout(() => { runAdd().catch(() => {}); }, delayMs).unref?.();
      return { queueType: "in-memory-queue", jobId: `delayed_${String(payload.taskId)}` };
    }
    const job = await runAdd();
    return { queueType: "in-memory-queue", jobId: job.id };
  }
};

export const cancelQueuedTask = async (taskId) => {
  const id = String(taskId || "");
  if (!id) return { removed: false };
  let removedFromRedis = false;
  if (isRedisAvailable && taskQueue) {
    try {
      const existing = await taskQueue.getJob(id);
      if (existing) {
        const state = await existing.getState();
        if (['waiting', 'delayed', 'paused'].includes(state)) {
          await existing.remove();
          removedFromRedis = true;
        }
      }
    } catch (_) {}
  }
  const removedFromMem = await memoryQueue.removeByTaskId(id);
  return { removed: removedFromRedis || removedFromMem, removedFromRedis, removedFromMem };
};

export const setTaskWorkerStatus = (running) => {
  workerRunningState = Boolean(running);
};

export const pingQueueRedis = async () => {
  if (!redisConnection) {
    return { ok: false, latencyMs: null, error: lastQueueError || "Redis connection not initialized" };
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
      lastHealthyCheckAt = new Date().toISOString();
      return { ok: true, latencyMs, error: null };
    }
    return { ok: false, latencyMs, error: `Unexpected PING response: ${pong}` };
  } catch (err) {
    isRedisAvailable = false;
    lastQueueError = err?.message || "Redis PING failed";
    return { ok: false, latencyMs: Date.now() - t0, error: lastQueueError };
  }
};

export const getQueueDiagnostics = async ({ refreshPing = false } = {}) => {
  if (refreshPing) {
    if (!redisConnection) {
      await initTaskQueue();
    } else {
      await pingQueueRedis();
    }
  }

  let counts = memoryQueue.getCounts();
  let evictPolicy = null;
  if (isRedisAvailable && taskQueue) {
    try {
      const raw = await taskQueue.getJobCounts("waiting", "active", "delayed", "failed", "completed");
      counts = {
        pending: raw.waiting ?? 0,
        active: raw.active ?? 0,
        delayed: raw.delayed ?? 0,
        failed: raw.failed ?? 0,
        completed: raw.completed ?? 0,
      };
      if (typeof redisConnection?.config === "function") {
        const cfg = await redisConnection.config("GET", "maxmemory-policy").catch(() => null);
        if (Array.isArray(cfg) && cfg.length >= 2) {
          evictPolicy = cfg[1];
        }
      }
    } catch (err) {
      lastQueueError = err?.message || "Failed reading queue counts";
    }
  }

  let reportedHost = REDIS_HOST;
  let reportedPort = REDIS_PORT;
  if (REDIS_URL) {
    try {
      const parsed = new URL(REDIS_URL);
      reportedHost = parsed.hostname || REDIS_HOST;
      reportedPort = Number(parsed.port) || (REDIS_TLS ? 6380 : 6379);
    } catch (_) {}
  }

  return {
    connected: isRedisAvailable,
    provider: isRedisAvailable ? "redis-bullmq" : "in-memory-queue",
    host: reportedHost,
    port: reportedPort,
    tls: REDIS_TLS,
    workerRunning: workerRunningState || (!isRedisAvailable && memoryQueue.handlers.length > 0),
    counts,
    memoryPolicy: evictPolicy,
    lastHealthyCheckAt,
    error: isRedisAvailable ? null : lastQueueError,
    multiWorkerStrict: isMultiWorkerStrictMode(),
  };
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
};
