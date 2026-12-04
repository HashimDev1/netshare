/** Durable scheduler for Phase 16A commerce observations. */
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import TestingTask from '../models/TestingTask.js';
import config from '../config/env.js';
import logger from '../lib/logger.js';
import { enqueueTask } from './taskQueueService.js';
import { isEcommerceMonitorExecutable, scheduleNextEcommerceObservation } from './ecommerceMonitorService.js';

const BATCH_SIZE = 25;
const RECONCILE_LIMIT = 100;
let schedulerTimer = null;

export const runEcommerceMonitorSchedulerTick = async (now = new Date()) => {
  if (!isEcommerceMonitorExecutable()) return { scheduled: 0, enqueued: 0 };
  let scheduled = 0;
  let enqueued = 0;
  const enqueuedTaskIds = new Set();
  const due = await EcommerceMonitor.find({ status: 'active', nextRunAt: { $lte: now }, inFlightRuns: 0 })
    .sort({ nextRunAt: 1 }).limit(BATCH_SIZE).select('_id').lean();
  for (const candidate of due) {
    try {
      const claimed = await scheduleNextEcommerceObservation(candidate._id, now);
      if (!claimed) continue;
      scheduled += 1;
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
  return { scheduled, enqueued };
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
