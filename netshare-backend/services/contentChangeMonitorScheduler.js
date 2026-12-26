/**
 * contentChangeMonitorScheduler.js — Phase 14A
 *
 * Durable polling scheduler for content change monitor runs.
 *
 * - Operates only when BOTH contentChangeMonitorEnabled AND
 *   publicDataFetchEnabled are true (Task 12 of the spec).
 * - Uses the same tick → claim → enqueue → reconcile pattern as
 *   the regional uptime scheduler to guarantee at-most-once
 *   task creation across multi-instance deployments.
 */

import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import TestingTask from '../models/TestingTask.js';
import config from '../config/env.js';
import logger from '../lib/logger.js';
import { enqueueTask } from './taskQueueService.js';
import { emitMonitorActivity } from './monitorLiveEvents.js';
import { sendMorningEmails } from './morningEmailService.js';
import {
  dispatchPendingContentChangeAlerts,
  scheduleNextContentChangeRun,
  isContentChangeMonitorExecutable,
  recoverStaleContentChangeRuns,
} from './contentChangeMonitorService.js';

const BATCH_SIZE      = 25;
const RECONCILE_LIMIT = 100;
let schedulerTimer    = null;

export const runContentChangeSchedulerTick = async (now = new Date()) => {
  if (!isContentChangeMonitorExecutable()) return { scheduled: 0, enqueued: 0 };
  let scheduled = 0;
  let enqueued  = 0;
  try {
    await recoverStaleContentChangeRuns(now, 10);
  } catch (error) {
    logger.warn({ err: error }, 'Content change stale recovery check failed');
  }
  try {
    await dispatchPendingContentChangeAlerts();
  } catch (error) {
    logger.warn({ err: error }, 'Content change alert delivery check failed');
  }
  try {
    await sendMorningEmails(now);
  } catch (error) {
    logger.warn({ err: error }, 'Morning email check failed');
  }
  const enqueuedTaskIds = new Set();

  const due = await ContentChangeMonitor.find({
    status: 'active',
    deletedAt: null,
    nextRunAt: { $lte: now },
    inFlightRuns: 0,
  }).sort({ nextRunAt: 1 }).limit(BATCH_SIZE).select('_id targetUrl').lean();

  const seenHostsThisTick = new Set();
  for (const candidate of due) {
    try {
      let hostKey = '';
      try { hostKey = new URL(candidate.targetUrl).hostname.toLowerCase(); } catch {}
      if (hostKey && seenHostsThisTick.has(hostKey)) {
        // Per-domain burst throttling: defer same host to next tick rather than spiking target
        continue;
      }
      if (hostKey) seenHostsThisTick.add(hostKey);
      const claimed = await scheduleNextContentChangeRun(candidate._id, now);
      if (!claimed) continue;
      scheduled += 1;
      emitMonitorActivity(claimed.task, 'queued');
      await enqueueTask(claimed.task);
      enqueued  += 1;
      enqueuedTaskIds.add(String(claimed.task._id));
    } catch (error) {
      logger.error({ err: error, monitorId: String(candidate._id) }, 'Content change run scheduling failed');
    }
  }

  // Reconcile queued runs that were persisted but not yet enqueued
  // (e.g. process crashed between transaction commit and queue insert).
  const queuedRuns = await ContentChangeRun.find({ status: 'queued' })
    .sort({ scheduledAt: 1 }).limit(RECONCILE_LIMIT).select('taskId').lean();
  for (const run of queuedRuns) {
    if (enqueuedTaskIds.has(String(run.taskId))) continue;
    const task = await TestingTask.findOne({ _id: run.taskId, status: 'pending', assignedNodeId: null });
    if (!task) continue;
    try { await enqueueTask(task); enqueued += 1; }
    catch (error) { logger.warn({ err: error, taskId: String(task._id) }, 'Queued content change run remains pending'); }
  }
  return { scheduled, enqueued };
};

export const startContentChangeScheduler = () => {
  if (!isContentChangeMonitorExecutable()) {
    logger.info('Content change monitor scheduler remains disabled (contentChangeMonitor or publicDataFetch flag is off)');
    return () => {};
  }
  let running = false;
  const tick = async () => {
    if (running || !isContentChangeMonitorExecutable()) return;
    running = true;
    try { await runContentChangeSchedulerTick(); }
    catch (error) { logger.error({ err: error }, 'Content change scheduler tick failed'); }
    finally { running = false; }
  };
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(tick, config.contentChangeMonitorSchedulerIntervalMs);
  schedulerTimer.unref?.();
  void tick();
  return stopContentChangeScheduler;
};

export const stopContentChangeScheduler = () => {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
};

export default { runContentChangeSchedulerTick, startContentChangeScheduler, stopContentChangeScheduler };
