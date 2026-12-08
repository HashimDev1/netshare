import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import CollectionApproval from '../models/CollectionApproval.js';
import ExportArtifact from '../models/ExportArtifact.js';
import DocumentArtifact from '../models/DocumentArtifact.js';
import AgentSession from '../models/AgentSession.js';
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import AnomalyAlert from '../models/AnomalyAlert.js';
import AdminLog from '../models/AdminLog.js';
import config from '../config/env.js';
import { checkAiProviderConnection, getAiProviderHealth } from '../services/aiProviderService.js';
import { getToolCatalog } from '../services/intelligenceToolRegistry.js';
import { getStorageCapabilityStatus } from '../services/storageAdapterService.js';
import { getIsRedisAvailable, getQueue, getMemoryQueue } from '../services/taskQueueService.js';
import { dispatchPendingIntelligenceTasks } from '../services/intelligenceCollectionService.js';
import { cancelAgentRun } from '../services/intelligenceAgentService.js';
import { emitUserEvent } from '../services/notificationService.js';

const readQueueStatus = async () => {
  const isRedis = getIsRedisAvailable();
  if (!isRedis) {
    const mq = getMemoryQueue();
    return {
      mode: 'in-memory',
      isRedisAvailable: false,
      waiting: Array.isArray(mq?.jobs) ? mq.jobs.length : 0,
      active: mq?.isProcessing ? 1 : 0,
      delayed: 0,
      failed: 0,
    };
  }
  try {
    const q = getQueue();
    const counts = typeof q?.getJobCounts === 'function'
      ? await q.getJobCounts('waiting', 'active', 'delayed', 'failed')
      : {};
    return {
      mode: 'redis-bullmq',
      isRedisAvailable: true,
      waiting: counts.waiting ?? counts.wait ?? 0,
      active: counts.active ?? 0,
      delayed: counts.delayed ?? 0,
      failed: counts.failed ?? 0,
    };
  } catch {
    return { mode: 'redis-bullmq', isRedisAvailable: true, waiting: 0, active: 0, delayed: 0, failed: 0 };
  }
};

export const getAdminIntelligenceOverview = async (req, res, next) => {
  try {
    const [
      projects,
      recentTasks,
      failedOrBlockedUrls,
      approvals,
      exportsList,
      docArtifacts,
      agentUsageAgg,
      securityAlerts,
    ] = await Promise.all([
      ResearchProject.find({ deletedAt: null })
        .populate('clientId', 'name email role')
        .sort({ updatedAt: -1 })
        .limit(60)
        .lean(),
      TestingTask.find({ intelligenceProjectId: { $ne: null } })
        .populate('assignedNodeId', 'deviceName region egressCountryName egressCountryCode provenance')
        .select('clientId intelligenceProjectId targetUrl serviceType status estimatedCost createdAt updatedAt assignedNodeId resultSummary')
        .sort({ createdAt: -1 })
        .limit(60)
        .lean(),
      CrawlFrontierItem.find({ status: { $in: ['failed', 'blocked'] }, isRobotsFile: { $ne: true } })
        .select('projectId url domain category depth status failureReason skipReason httpStatus updatedAt')
        .sort({ updatedAt: -1 })
        .limit(60)
        .lean(),
      CollectionApproval.find({})
        .sort({ createdAt: -1 })
        .limit(60)
        .lean(),
      ExportArtifact.find({})
        .select('exportId projectId clientId format variant filename sizeBytes createdAt storageProvider')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
      DocumentArtifact.find({ status: { $in: ['stored', 'registered'] } })
        .select('sizeBytes contentType')
        .lean(),
      AgentSession.aggregate([
        {
          $group: {
            _id: null,
            sessions: { $sum: 1 },
            totalCalls: { $sum: '$usageSummary.totalCalls' },
            externalAiCalls: { $sum: '$usageSummary.externalAiCalls' },
            localFallbackCalls: { $sum: '$usageSummary.localFallbackCalls' },
            totalTokens: { $sum: '$usageSummary.totalTokens' },
            estimatedCostUsd: { $sum: '$usageSummary.estimatedCostUsd' },
          },
        },
      ]),
      AnomalyAlert.find({ alertType: { $in: ['settlement_failure', 'ssrf_attempt', 'rate_limit'] } })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean(),
    ]);

    const taskIds = recentTasks.map(t => t._id);
    const transactions = taskIds.length
      ? await CreditTransaction.find({ taskId: { $in: taskIds } })
          .select('userId taskId type category amount status idempotencyKey description createdAt')
          .sort({ createdAt: -1 })
          .limit(80)
          .lean()
      : [];

    const [totalCollectedPages, activeAgentSessions, expiredApprovalsCount, queueStatus] = await Promise.all([
      CollectedDocument.countDocuments({}),
      AgentSession.countDocuments({ runStatus: { $in: ['running', 'collecting', 'awaiting_approval'] } }),
      CollectionApproval.countDocuments({ status: 'expired' }),
      readQueueStatus(),
    ]);
    const exportStorageBytes = exportsList.reduce((acc, e) => acc + (e.sizeBytes || 0), 0);
    const docArtifactBytes = docArtifacts.reduce((acc, a) => acc + (a.sizeBytes || 0), 0);
    const approvalCounts = approvals.reduce((acc, a) => {
      acc[a.status] = (acc[a.status] || 0) + 1;
      return acc;
    }, {});

    return res.json({
      metrics: {
        totalProjects: projects.length,
        activeCollecting: projects.filter(p => p.status === 'collecting').length,
        pausedProjects: projects.filter(p => p.status === 'paused').length,
        completedProjects: projects.filter(p => p.status === 'completed').length,
        activeAgentSessions,
        expiredApprovals: Math.max(expiredApprovalsCount, approvalCounts.expired || 0),
        totalCollectedPages,
        totalCollectionTasks: recentTasks.length,
        totalReservedCredits: projects.reduce((a, p) => a + (p.reservedCredits || 0), 0),
        totalSpentCredits: projects.reduce((a, p) => a + (p.spentCredits || 0), 0),
        exportsGenerated: exportsList.length,
        storageBytes: exportStorageBytes + docArtifactBytes,
        approvalCounts,
        agentUsage: agentUsageAgg[0] || {
          sessions: 0,
          totalCalls: 0,
          externalAiCalls: 0,
          localFallbackCalls: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        },
      },
      aiHealth: getAiProviderHealth({ includeDiagnostics: true }),
      storageStatus: getStorageCapabilityStatus(),
      queueStatus,
      projects,
      recentTasks,
      failedOrBlockedUrls,
      approvals,
      exports: exportsList,
      transactions,
      securityAlerts,
    });
  } catch (err) {
    return next(err);
  }
};

export const getAdminIntelligenceProjectInspect = async (req, res, next) => {
  try {
    const project = await ResearchProject.findById(req.params.id)
      .populate('clientId', 'name email role')
      .lean();
    if (!project) return res.status(404).json({ message: 'Research project not found.' });

    const [frontier, docsMeta, tasks, approvals, exportsList] = await Promise.all([
      CrawlFrontierItem.find({ projectId: project._id }).sort({ depth: 1, createdAt: 1 }).lean(),
      CollectedDocument.find({ projectId: project._id })
        .select('title finalUrl domain documentType httpStatus responseSizeBytes extractionStatus extractionNote assignedNodeId observedExitCountry observedExitCountryCode collectionSource executedAt')
        .populate('assignedNodeId', 'deviceName region egressCountryName provenance')
        .lean(),
      TestingTask.find({ intelligenceProjectId: project._id })
        .populate('assignedNodeId', 'deviceName region egressCountryName provenance')
        .sort({ createdAt: -1 })
        .lean(),
      CollectionApproval.find({ projectId: project._id }).sort({ createdAt: -1 }).lean(),
      ExportArtifact.find({ projectId: project._id }).sort({ createdAt: -1 }).lean(),
    ]);

    const taskIds = tasks.map(t => t._id);
    const transactions = taskIds.length
      ? await CreditTransaction.find({ taskId: { $in: taskIds } }).sort({ createdAt: -1 }).lean()
      : [];

    return res.json({
      project,
      frontier,
      documents: docsMeta,
      tasks,
      approvals,
      exports: exportsList,
      transactions,
    });
  } catch (err) {
    return next(err);
  }
};

export const pauseAdminIntelligenceProject = async (req, res, next) => {
  try {
    const project = await ResearchProject.findOne({ _id: req.params.id, deletedAt: null });
    if (!project) return res.status(404).json({ message: 'Research project not found.' });
    if (['cancelled', 'failed'].includes(project.status)) {
      return res.status(409).json({ message: `Cannot pause/resume a ${project.status} project.` });
    }

    const shouldResume = req.body?.resume === true && project.status === 'paused';
    const nextStatus = shouldResume ? 'awaiting_selection' : 'paused';
    project.status = nextStatus;
    await project.save();

    if (shouldResume) {
      await dispatchPendingIntelligenceTasks(project._id).catch(() => {});
    }

    await AdminLog.create({
      adminId: req.user._id,
      action: shouldResume ? 'RESUME_INTELLIGENCE_PROJECT' : 'PAUSE_INTELLIGENCE_PROJECT',
      details: `${shouldResume ? 'Resumed' : 'Paused'} intelligence project "${project.title}" (${project._id}).`,
      ipAddress: req.ip || '',
    }).catch(() => {});

    emitUserEvent(String(project.clientId), 'intelligence:updated', {
      projectId: String(project._id),
      status: project.status,
    });

    return res.json({ project, status: project.status });
  } catch (err) {
    return next(err);
  }
};

export const cancelAdminIntelligenceProject = async (req, res, next) => {
  try {
    const project = await ResearchProject.findOne({ _id: req.params.id, deletedAt: null });
    if (!project) return res.status(404).json({ message: 'Research project not found.' });

    project.status = 'cancelled';
    await project.save();

    await CollectionApproval.updateMany(
      { projectId: project._id, status: 'pending' },
      { $set: { status: 'cancelled', decidedBy: 'system', decidedAt: new Date() } }
    );
    await CrawlFrontierItem.updateMany(
      { projectId: project._id, status: { $in: ['discovered', 'selected'] } },
      { $set: { status: 'skipped', skipReason: 'Cancelled by administrator' } }
    );

    const activeSessions = await AgentSession.find({
      projectId: project._id,
      runStatus: 'running',
    }).select('_id').lean();
    await Promise.allSettled(
      activeSessions.map(s => cancelAgentRun({ projectId: project._id, clientId: project.clientId, sessionId: s._id }))
    );

    await AdminLog.create({
      adminId: req.user._id,
      action: 'CANCEL_INTELLIGENCE_PROJECT',
      details: `Cancelled intelligence project "${project.title}" (${project._id}) and cleaned up pending approvals.`,
      ipAddress: req.ip || '',
    }).catch(() => {});

    emitUserEvent(String(project.clientId), 'intelligence:updated', {
      projectId: String(project._id),
      status: 'cancelled',
    });

    return res.json({ cancelled: true, project });
  } catch (err) {
    return next(err);
  }
};

export const getAdminAiProviderHealth = async (req, res, next) => {
  try {
    return res.json({
      health: getAiProviderHealth({ includeDiagnostics: true }),
      tools: getToolCatalog(),
      limits: { ...config.intelligenceLimits },
    });
  } catch (err) {
    return next(err);
  }
};

export const runAdminAiProviderCheck = async (req, res, next) => {
  try {
    const provider = req.body?.provider ? String(req.body.provider).trim().toLowerCase() : null;
    const model = req.body?.model ? String(req.body.model).trim() : null;
    const result = await checkAiProviderConnection({ provider, model });
    return res.json({
      ...result,
      health: getAiProviderHealth({ includeDiagnostics: true }),
    });
  } catch (err) {
    return next(err);
  }
};
