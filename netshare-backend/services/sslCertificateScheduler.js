import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';
import TestingTask from '../models/TestingTask.js';
import config from '../config/env.js';
import logger from '../lib/logger.js';
import { enqueueTask } from './taskQueueService.js';
import {
  scheduleNextSslCertificateRun,
  recoverStaleSslCertificateRuns,
} from './sslCertificateMonitorService.js';

const BATCH_SIZE = 25;
const RECONCILE_LIMIT = 100;
const MAX_PER_HOST_PER_TICK = 2;
let schedulerTimer = null;

export const runSslCertificateSchedulerTick = async (now = new Date()) => {
  if (config.sslCertificateMonitorEnabled !== true) return { scheduled: 0, enqueued: 0 };
  await recoverStaleSslCertificateRuns(now).catch(() => {});

  let scheduled = 0;
  let enqueued = 0;
  const enqueuedTaskIds = new Set();
  const hostCounts = new Map();
  const due = await SslCertificateMonitor.find({ status: 'active', deletedAt: null, nextRunAt: { $lte: now }, inFlightRuns: 0 })
    .sort({ nextRunAt: 1 }).limit(BATCH_SIZE).select('_id hostname targetUrl').lean();

  for (const candidate of due) {
    const hostKey = String(candidate.hostname || '').toLowerCase() || String(candidate._id);
    const seen = hostCounts.get(hostKey) || 0;
    if (seen >= MAX_PER_HOST_PER_TICK) continue;
    hostCounts.set(hostKey, seen + 1);
    try {
      const claimed = await scheduleNextSslCertificateRun(candidate._id, now);
      if (!claimed) continue;
      scheduled += 1;
      await enqueueTask(claimed.task);
      enqueued += 1;
      enqueuedTaskIds.add(String(claimed.task._id));
    } catch (error) {
      logger.error({ err: error, monitorId: String(candidate._id) }, 'SSL certificate run scheduling failed');
    }
  }

  const queuedRuns = await SslCertificateRun.find({ status: 'queued' })
    .sort({ scheduledAt: 1 }).limit(RECONCILE_LIMIT).select('taskId').lean();
  for (const run of queuedRuns) {
    if (enqueuedTaskIds.has(String(run.taskId))) continue;
    const task = await TestingTask.findOne({ _id: run.taskId, status: 'pending', assignedNodeId: null });
    if (!task) continue;
    try { await enqueueTask(task); enqueued += 1; }
    catch (error) { logger.warn({ err: error, taskId: String(task._id) }, 'Queued SSL check run remains pending'); }
  }
  return { scheduled, enqueued };
};

export const startSslCertificateScheduler = () => {
  if (config.sslCertificateMonitorEnabled !== true) {
    logger.info('SSL certificate scheduler remains disabled by feature flag');
    return () => {};
  }
  let running = false;
  const tick = async () => {
    if (running || config.sslCertificateMonitorEnabled !== true) return;
    running = true;
    try { await runSslCertificateSchedulerTick(); }
    catch (error) { logger.error({ err: error }, 'SSL certificate scheduler tick failed'); }
    finally { running = false; }
  };
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(tick, config.sslCertificateMonitorSchedulerIntervalMs);
  schedulerTimer.unref?.();
  void tick();
  return stopSslCertificateScheduler;
};

export const stopSslCertificateScheduler = () => {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
};
