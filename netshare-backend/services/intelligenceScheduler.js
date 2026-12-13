import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import TestingTask from '../models/TestingTask.js';
import ExportArtifact from '../models/ExportArtifact.js';
import DocumentArtifact from '../models/DocumentArtifact.js';
import CollectionApproval from '../models/CollectionApproval.js';
import {
  advanceAutomaticCollectionIfReady,
  checkProjectCompletionStatus,
  dispatchPendingIntelligenceTasks,
} from './intelligenceCollectionService.js';
import {
  processDueCollectionApprovals,
  requestCollectionApproval,
} from './intelligenceApprovalService.js';
import { recoverStaleAgentSessions } from './intelligenceAgentService.js';
import { getIntelligenceObjectStore } from './storageAdapterService.js';
import logger from '../lib/logger.js';

let timer = null;
let ticking = false;
let cleanupCounter = 0;

export const runIntelligenceSchedulerTick = async () => {
  if (ticking) return;
  ticking = true;
  try {
    const now = new Date();

    // 0. Process authoritative 3-minute approval timeouts and recover orphaned running agent sessions
    await processDueCollectionApprovals(now);
    await recoverStaleAgentSessions(now).catch(() => {});

    // 1. Reclaim orphaned Intelligence frontier dispatches after backend/Redis interruptions (>90s still pending)
    const staleDispatchCutoff = new Date(Date.now() - 90 * 1000);
    const staleFrontier = await CrawlFrontierItem.find({
      status: 'queued',
      dispatchedToQueueAt: { $ne: null, $lt: staleDispatchCutoff },
      taskId: { $ne: null },
    }).limit(15);
    for (const item of staleFrontier) {
      const pendingTask = await TestingTask.findOne({ _id: item.taskId, status: 'pending', assignedNodeId: null }).select('_id');
      if (pendingTask) {
        await CrawlFrontierItem.updateOne({ _id: item._id, status: 'queued' }, { $set: { dispatchedToQueueAt: null } });
      }
    }

    // 2. Advance collecting projects (both serialized approved controlled tasks and automatic crawls)
    const activeProjects = await ResearchProject.find({
      status: 'collecting',
      deletedAt: null,
    }).limit(15);

    for (const project of activeProjects) {
      await dispatchPendingIntelligenceTasks(project._id, {
        respectPerOriginDelay: project.collectionMode === 'automatic',
      }).catch(err => logger.warn({ err: err.message, projectId: project._id }, 'Intelligence queue dispatch warning'));

      if (project.collectionMode === 'automatic') {
        await advanceAutomaticCollectionIfReady(project._id)
          .catch(err => logger.warn({ err: err.message, projectId: project._id }, 'Automatic crawl dispatch warning'));
      }
      await checkProjectCompletionStatus(project._id)
        .catch(err => logger.warn({ err: err.message, projectId: project._id }, 'Project completion check warning'));
    }

    // 3. Trigger due recurring scheduled collections (always creates manual approval request — never silent auto-charge)
    const dueScheduled = await ResearchProject.find({
      collectionFrequencyMinutes: { $ne: null },
      nextScheduledRunAt: { $lte: now },
      status: { $in: ['completed', 'awaiting_selection'] },
      deletedAt: null,
    }).limit(5);

    for (const schedProj of dueScheduled) {
      schedProj.nextScheduledRunAt = new Date(now.getTime() + schedProj.collectionFrequencyMinutes * 60000);
      await schedProj.save();
      const hasPending = await CollectionApproval.exists({ projectId: schedProj._id, status: 'pending' });
      if (hasPending) continue;
      const seedItem = await CrawlFrontierItem.findOne({
        projectId: schedProj._id,
        canonicalUrl: schedProj.canonicalStartUrl,
      }).select('_id status');
      if (seedItem) {
        await CrawlFrontierItem.updateOne({ _id: seedItem._id }, { $set: { status: 'selected', selected: true } });
        await requestCollectionApproval({
          projectId: schedProj._id,
          clientId: schedProj.clientId,
          requestedBy: 'client',
          actionType: 'collect_page',
          title: `Scheduled Refresh: ${schedProj.seedDomain}`,
          summary: `Recurring refresh every ${schedProj.collectionFrequencyMinutes}m (requires manual approval before credit reservation).`,
          frontierItemIds: [seedItem._id],
        }).catch(err => logger.warn({ err: err.message, projectId: schedProj._id }, 'Scheduled approval creation skipped'));
      }
    }

    // 4. Periodic expired export/document artifact object cleanup (every ~5 minutes)
    cleanupCounter += 1;
    if (cleanupCounter % 60 === 0) {
      const expiredExports = await ExportArtifact.find({ expiresAt: { $lte: now } }).limit(20);
      for (const ex of expiredExports) {
        await getIntelligenceObjectStore().delete(ex.storageKey).catch(() => {});
        await ExportArtifact.deleteOne({ _id: ex._id });
      }
      const expiredDocs = await DocumentArtifact.find({ expiresAt: { $lte: now }, status: { $ne: 'deleted' } }).limit(20);
      for (const da of expiredDocs) {
        await getIntelligenceObjectStore().delete(da.storageKey).catch(() => {});
        da.status = 'deleted';
        await da.save();
      }
    }
  } catch (error) {
    logger.error({ err: error.message }, 'Intelligence scheduler tick failed');
  } finally {
    ticking = false;
  }
};

export const startIntelligenceScheduler = (intervalMs = 5000) => {
  if (timer) return timer;
  timer = setInterval(runIntelligenceSchedulerTick, Math.max(2000, intervalMs));
  timer.unref?.();
  return timer;
};

export const stopIntelligenceScheduler = () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
};
