/** Durable scheduler for Phase 16A commerce observations. */
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import TestingTask from '../models/TestingTask.js';
import config from '../config/env.js';
import logger from '../lib/logger.js';
import { enqueueTask } from './taskQueueService.js';
import { emitMonitorActivity } from './monitorLiveEvents.js';
import { dispatchPendingEcommerceAlerts, isEcommerceMonitorExecutable, recoverStaleEcommerceObservations, scheduleNextEcommerceObservation } from './ecommerceMonitorService.js';

const BATCH_SIZE = 100;
const RECONCILE_LIMIT = 100;
const MIN_DOMAIN_INTERVAL_MS = 10_000;
// A category puts many products of one shop on the list. NetShare Cloud reads them in small groups with a pause between them.
const DOMAIN_GROUP_SIZE = 5;
const DOMAIN_PAUSE_MS = process.env.NODE_ENV === 'test' ? 0 : 1_000;
let schedulerTimer = null;
const recentDomainDispatch = new Map();

export const runEcommerceMonitorSchedulerTick = async (now = new Date()) => {
  if (!isEcommerceMonitorExecutable()) return { scheduled: 0, enqueued: 0 };
  let scheduled = 0;
  let enqueued = 0;
  let rateLimited = 0;
  let recovered = 0;
  try {
    recovered = await recoverStaleEcommerceObservations(now, 10);
  } catch (error) {
    logger.warn({ err: error }, 'Stale e-commerce observation recovery check failed');
  }
  try {
    await dispatchPendingEcommerceAlerts();
  } catch (error) {
    logger.warn({ err: error }, 'E-commerce alert delivery check failed');
  }
  const enqueuedTaskIds = new Set();
  const due = await EcommerceMonitor.find({
    status: 'active',
    deletedAt: null,
    nextRunAt: { $lte: now },
    inFlightRuns: 0,
  })
    .sort({ nextRunAt: 1 })
    .limit(BATCH_SIZE)
    .select('_id websiteDomain productUrl targetRegion')
    .lean();

  const nowMs = now.getTime();
  const sentNow = new Map();
  for (const candidate of due) {
    try {
      const domain = candidate.websiteDomain || (() => {
        try { return new URL(candidate.productUrl).hostname.toLowerCase(); } catch { return ''; }
      })();
      if (domain) {
        const lastAt = recentDomainDispatch.get(domain) || 0;
        const sent = sentNow.get(domain) || 0;
        if (sent >= (candidate.targetRegion === 'Cloud' ? DOMAIN_GROUP_SIZE : 1) || (!sent && (nowMs - lastAt) < MIN_DOMAIN_INTERVAL_MS)) {
          rateLimited += 1;
          continue;
        }
        if (sent) await new Promise((resolve) => { setTimeout(resolve, DOMAIN_PAUSE_MS); });
      }
      const claimed = await scheduleNextEcommerceObservation(candidate._id, now);
      if (!claimed) continue;
      if (domain) {
        if (recentDomainDispatch.size > 500) recentDomainDispatch.clear();
        recentDomainDispatch.set(domain, nowMs);
        sentNow.set(domain, (sentNow.get(domain) || 0) + 1);
      }
      scheduled += 1;
      emitMonitorActivity(claimed.task, 'queued');
      await enqueueTask(claimed.task);
      enqueued += 1;
      enqueuedTaskIds.add(String(claimed.task._id));
    } catch (error) {
      logger.error({ err: error, monitorId: String(candidate._id) }, 'E-commerce observation scheduling failed');
    }
  }

  // A process may stop after committing task+observation but before queueing it.
  const queued = await EcommerceObservation.find({ status: 'queued' }).sort({ scheduledAt: 1 })
    .limit(RECONCILE_LIMIT).select('taskId').lean();
  for (const observation of queued) {
    if (enqueuedTaskIds.has(String(observation.taskId))) continue;
    const task = await TestingTask.findOne({ _id: observation.taskId, status: 'pending', assignedNodeId: null });
    if (!task) continue;
    try { await enqueueTask(task); enqueued += 1; }
    catch (error) { logger.warn({ err: error, taskId: String(task._id) }, 'Queued e-commerce observation remains pending'); }
  }
  return { scheduled, enqueued, recovered, ...(rateLimited > 0 ? { rateLimited } : {}) };
};

export const startEcommerceMonitorScheduler = () => {
  if (!isEcommerceMonitorExecutable()) {
    logger.info('E-commerce monitor scheduler remains disabled (ecommerceMonitor or publicDataFetch flag is off)');
    return () => {};
  }
  let running = false;
  const tick = async () => {
    if (running || !isEcommerceMonitorExecutable()) return;
    running = true;
    try { await runEcommerceMonitorSchedulerTick(); }
    catch (error) { logger.error({ err: error }, 'E-commerce monitor scheduler tick failed'); }
    finally { running = false; }
  };
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(tick, config.ecommerceMonitorSchedulerIntervalMs);
  schedulerTimer.unref?.();
  void tick();
  return stopEcommerceMonitorScheduler;
};

export const stopEcommerceMonitorScheduler = () => {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
};

export default { runEcommerceMonitorSchedulerTick, startEcommerceMonitorScheduler, stopEcommerceMonitorScheduler };
