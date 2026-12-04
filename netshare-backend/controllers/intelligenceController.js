import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import CollectionApproval from '../models/CollectionApproval.js';
import ExportArtifact from '../models/ExportArtifact.js';
import AgentSession from '../models/AgentSession.js';
import TestingTask from '../models/TestingTask.js';
import { estimateTaskPrice } from '../services/pricingService.js';
import config from '../config/env.js';
import { createResearchProject, recomputeProjectStats } from '../services/intelligenceCollectionService.js';
import {
  requestCollectionApproval,
  approveCollectionRequest,
  rejectCollectionRequest,
  cancelCollectionRequest,
} from '../services/intelligenceApprovalService.js';
import { generateProjectExport, readExportArtifactBytes } from '../services/intelligenceExportService.js';
import {
  analyzeProjectChanges,
  askResearchAgent,
  cancelAgentRun,
  compareCollectedSources,
  createResearchPlanForObjective,
  invokeAgentTool,
  resumeAgentSessionAfterCollection,
  searchCollectionDocuments,
} from '../services/intelligenceAgentService.js';
import { getAiProviderHealth } from '../services/aiProviderService.js';
import { getToolCatalog } from '../services/intelligenceToolRegistry.js';
import { buildProjectEvidence, deriveResearchRunState } from '../services/intelligenceEvidenceService.js';
import { getStorageCapabilityStatus } from '../services/storageAdapterService.js';
import { generateClientServiceInsight, getClientPublicFetchLibrary } from '../services/serviceInsightService.js';

export const getIntelligenceDashboard = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const [projects, exportsCount, pendingApprovals, recentProjects, recentExports, sessions] = await Promise.all([
      ResearchProject.find({ clientId, deletedAt: null }).sort({ updatedAt: -1 }).lean(),
      ExportArtifact.countDocuments({ clientId }),
      CollectionApproval.find({ clientId, status: 'pending' }).sort({ expiresAt: 1 }).lean(),
      ResearchProject.find({ clientId, deletedAt: null }).sort({ updatedAt: -1 }).limit(8).lean(),
      ExportArtifact.find({ clientId }).sort({ createdAt: -1 }).limit(8).lean(),
      AgentSession.find({ clientId }).select('usageSummary').lean(),
    ]);

    const summary = {
      activeProjects: projects.filter(p => !['completed', 'cancelled', 'failed'].includes(p.status)).length,
      completedCollections: projects.filter(p => p.status === 'completed').length,
      totalProjects: projects.length,
      pagesCollected: projects.reduce((a, p) => a + (p.stats?.collectedPages || 0), 0),
      discoveredLinks: projects.reduce((a, p) => a + (p.stats?.discoveredLinks || 0), 0),
      reportsGenerated: exportsCount,
      agentUsage: sessions.reduce((a, s) => a + (s.usageSummary?.totalCalls || 0), 0),
      creditsSpent: projects.reduce((a, p) => a + (p.spentCredits || 0), 0),
      creditsReserved: projects.reduce((a, p) => a + (p.reservedCredits || 0), 0),
      activeScheduled: projects.filter(p => p.collectionFrequencyMinutes && p.status !== 'cancelled').length,
    };

    return res.json({
      summary,
      aiHealth: getAiProviderHealth(),
      storageStatus: getStorageCapabilityStatus(),
      pendingApprovals,
      recentProjects,
      recentExports,
    });
  } catch (err) {
    return next(err);
  }
};

export const listProjects = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const filter = { clientId, deletedAt: null };
    if (req.query.status && req.query.status !== 'all') {
      filter.status = String(req.query.status);
    }
    if (req.query.q) {
      const rx = new RegExp(String(req.query.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ title: rx }, { startUrl: rx }, { objective: rx }, { seedDomain: rx }];
    }
    const projects = await ResearchProject.find(filter).sort({ updatedAt: -1 }).limit(100).lean();
    return res.json({ projects });
  } catch (err) {
    return next(err);
  }
};

export const createProjectHandler = async (req, res, next) => {
  try {
    const { project, perPageEstimatedCredits } = await createResearchProject({
      clientId: req.user._id,
      body: req.body,
    });
    const plan = await createResearchPlanForObjective({ projectId: project._id, clientId: req.user._id });
    return res.status(201).json({ project, perPageEstimatedCredits, agentSession: plan });
  } catch (err) {
    return next(err);
  }
};

export const getProjectDetail = async (req, res, next) => {
  try {
    const project = await ResearchProject.findOne({ _id: req.params.id, clientId: req.user._id, deletedAt: null }).lean();
    if (!project) return res.status(404).json({ message: 'Research project not found.' });

    const includeRobots = req.query.includeRobots === '1';
    const requestedSessionId = req.query.sessionId ? String(req.query.sessionId) : null;
    const [frontier, documents, approvals, exportsList, allSessions, priceQuote, tasks] = await Promise.all([
      CrawlFrontierItem.find({
        projectId: project._id,
        ...(includeRobots ? {} : { isRobotsFile: { $ne: true } }),
      }).sort({ depth: 1, createdAt: 1 }).lean(),
      CollectedDocument.find({ projectId: project._id })
        .select('-rawInlineExcerpt')
        .sort({ createdAt: 1 })
        .lean(),
      CollectionApproval.find({ projectId: project._id }).sort({ createdAt: -1 }).limit(30).lean(),
      ExportArtifact.find({ projectId: project._id }).sort({ createdAt: -1 }).limit(30).lean(),
      AgentSession.find({ projectId: project._id, clientId: req.user._id }).sort({ updatedAt: -1 }).limit(15).lean(),
      estimateTaskPrice({ targetRegion: project.targetRegion, executionLimit: 1 }).catch(() => ({ quote: { totalCredits: 8 } })),
      TestingTask.find({ intelligenceProjectId: project._id })
        .select('targetUrl serviceType status estimatedCost createdAt updatedAt assignedNodeId resultSummary')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
    ]);

    const agentSession = (requestedSessionId
      ? allSessions.find(s => String(s._id) === requestedSessionId)
      : allSessions[0]) || allSessions[0] || null;
    const agentSessions = allSessions.map(s => ({
      _id: s._id,
      title: s.title,
      objective: s.objective,
      runStatus: s.runStatus,
      messageCount: (s.messages || []).length,
      usageSummary: s.usageSummary,
      updatedAt: s.updatedAt,
    }));

    return res.json({
      project,
      perPageEstimatedCredits: Math.max(1, Number(priceQuote?.quote?.totalCredits ?? 8)),
      frontier,
      documents,
      approvals,
      exports: exportsList,
      agentSession,
      agentSessions,
      tasks,
      aiHealth: getAiProviderHealth(),
      researchState: deriveResearchRunState({
        project,
        session: agentSession,
        approvals,
        tasks,
        docs: documents,
      }),
      researchLimits: {
        ...config.intelligenceLimits,
        maxToolRounds: config.aiProvider?.maxToolRounds || 8,
        maxRunDurationMs: config.aiProvider?.maxRunDurationMs || 90000,
        maxLlmRequestsPerRun: config.aiProvider?.maxLlmRequestsPerRun || 10,
      },
      billingSummary: {
        collectionCreditsSpent: project.spentCredits || 0,
        collectionCreditsReserved: project.reservedCredits || 0,
        analysisNodeCreditsCharged: 0,
        aiUsagePolicy: 'Category B client-data intelligence analysis runs on stored client evidence without dispatching Android nodes or deducting node wallet credits.',
        llmTokensUsed: agentSession?.usageSummary?.totalTokens || 0,
        estimatedLlmCostUsd: agentSession?.usageSummary?.estimatedCostUsd || 0,
      },
    });
  } catch (err) {
    return next(err);
  }
};

export const updateAutoApprovePolicy = async (req, res, next) => {
  try {
    const project = await ResearchProject.findOne({ _id: req.params.id, clientId: req.user._id, deletedAt: null });
    if (!project) return res.status(404).json({ message: 'Research project not found.' });

    const enabled = req.body?.enabled === true;
    const spendingLimitCredits = Math.max(0, Math.min(project.maxCreditBudget, Number(req.body?.spendingLimitCredits ?? 0)));
    const largeSpendThresholdCredits = Math.max(10, Math.min(project.maxCreditBudget || 100, Number(req.body?.largeSpendThresholdCredits ?? 100)));

    project.autoApprovePolicy = {
      enabled,
      spendingLimitCredits,
      largeSpendThresholdCredits,
      updatedAt: new Date(),
    };
    await project.save();
    return res.json({ project });
  } catch (err) {
    return next(err);
  }
};

export const updateLinkSelection = async (req, res, next) => {
  try {
    const project = await ResearchProject.findOne({ _id: req.params.id, clientId: req.user._id, deletedAt: null });
    if (!project) return res.status(404).json({ message: 'Research project not found.' });

    if (req.body?.selectAllEligible === true) {
      await CrawlFrontierItem.updateMany(
        { projectId: project._id, isRobotsFile: { $ne: true }, robotsAllowed: true, status: { $in: ['discovered', 'selected'] } },
        { $set: { selected: true, status: 'selected' } }
      );
    } else if (req.body?.deselectAll === true) {
      await CrawlFrontierItem.updateMany(
        { projectId: project._id, isRobotsFile: { $ne: true }, status: { $in: ['discovered', 'selected'] } },
        { $set: { selected: false, status: 'discovered' } }
      );
    } else {
      const selectIds = Array.isArray(req.body?.selectIds) ? req.body.selectIds : [];
      const deselectIds = Array.isArray(req.body?.deselectIds) ? req.body.deselectIds : [];
      if (selectIds.length) {
        await CrawlFrontierItem.updateMany(
          { _id: { $in: selectIds }, projectId: project._id, robotsAllowed: true, status: { $in: ['discovered', 'selected'] } },
          { $set: { selected: true, status: 'selected' } }
        );
      }
      if (deselectIds.length) {
        await CrawlFrontierItem.updateMany(
          { _id: { $in: deselectIds }, projectId: project._id, status: { $in: ['discovered', 'selected'] } },
          { $set: { selected: false, status: 'discovered' } }
        );
      }
    }

    await recomputeProjectStats(project._id);
    const frontier = await CrawlFrontierItem.find({ projectId: project._id, isRobotsFile: { $ne: true } })
      .sort({ depth: 1, createdAt: 1 }).lean();
    return res.json({ frontier });
  } catch (err) {
    return next(err);
  }
};

export const createProjectApproval = async (req, res, next) => {
  try {
    const actionType = ['discover_links', 'collect_page', 'collect_selected_links', 'automatic_crawl', 'create_monitor']
      .includes(req.body?.actionType)
      ? req.body.actionType
      : 'collect_selected_links';
    const approval = await requestCollectionApproval({
      projectId: req.params.id,
      clientId: req.user._id,
      requestedBy: 'client',
      actionType,
      title: req.body?.title,
      summary: req.body?.summary,
      frontierItemIds: Array.isArray(req.body?.frontierItemIds) ? req.body.frontierItemIds : [],
      monitorConfig: req.body?.monitorConfig || null,
    });
    return res.status(201).json({ approval });
  } catch (err) {
    return next(err);
  }
};

export const approveHandler = async (req, res, next) => {
  try {
    const out = await approveCollectionRequest({
      approvalId: req.params.approvalId,
      clientId: req.user._id,
      isAutoTimeout: false,
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
};

export const rejectHandler = async (req, res, next) => {
  try {
    const approval = await rejectCollectionRequest({
      approvalId: req.params.approvalId,
      clientId: req.user._id,
      reason: req.body?.reason,
    });
    return res.json({ approval });
  } catch (err) {
    return next(err);
  }
};

export const cancelApprovalHandler = async (req, res, next) => {
  try {
    const approval = await cancelCollectionRequest({
      approvalId: req.params.approvalId,
      clientId: req.user._id,
    });
    return res.json({ approval });
  } catch (err) {
    return next(err);
  }
};

export const getDocumentDetail = async (req, res, next) => {
  try {
    const doc = await CollectedDocument.findOne({
      _id: req.params.docId,
      projectId: req.params.id,
      clientId: req.user._id,
    }).populate('assignedNodeId', 'deviceName region egressCountryName egressCountryCode provenance').lean();
    if (!doc) return res.status(404).json({ message: 'Collected document not found.' });
    return res.json({ document: doc });
  } catch (err) {
    return next(err);
  }
};

export const searchCollectionHandler = async (req, res, next) => {
  try {
    const project = await ResearchProject.findOne({ _id: req.params.id, clientId: req.user._id, deletedAt: null });
    if (!project) return res.status(404).json({ message: 'Research project not found.' });
    const docs = await CollectedDocument.find({ projectId: project._id }).lean();
    const matches = searchCollectionDocuments(docs, req.query.q || '', Math.min(30, Number(req.query.limit || 15)));
    return res.json({ matches });
  } catch (err) {
    return next(err);
  }
};

export const compareProjectHandler = async (req, res, next) => {
  try {
    const project = await ResearchProject.findOne({ _id: req.params.id, clientId: req.user._id, deletedAt: null });
    if (!project) return res.status(404).json({ message: 'Research project not found.' });
    const docs = await CollectedDocument.find({ projectId: project._id }).lean();
    const comparison = compareCollectedSources(docs);
    const changes = await analyzeProjectChanges({
      project,
      compareProjectId: req.query.compareProjectId || null,
      clientId: req.user._id,
    });
    return res.json({ comparison, changes });
  } catch (err) {
    return next(err);
  }
};

export const planAgentHandler = async (req, res, next) => {
  try {
    const session = await createResearchPlanForObjective({
      projectId: req.params.id,
      clientId: req.user._id,
      objectiveOverride: req.body?.objective || null,
    });
    return res.json({ session, aiHealth: getAiProviderHealth() });
  } catch (err) {
    return next(err);
  }
};

export const askAgentHandler = async (req, res, next) => {
  try {
    const out = await askResearchAgent({
      projectId: req.params.id,
      clientId: req.user._id,
      question: req.body?.question,
      sessionId: req.body?.sessionId || null,
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
};

export const invokeAgentToolHandler = async (req, res, next) => {
  try {
    const result = await invokeAgentTool({
      projectId: req.params.id,
      clientId: req.user._id,
      sessionId: req.body?.sessionId || null,
      toolName: req.params.toolName,
      params: req.body?.params || req.body || {},
    });
    return res.json({ result });
  } catch (err) {
    return next(err);
  }
};

export const createAgentSessionHandler = async (req, res, next) => {
  try {
    const session = await createResearchPlanForObjective({
      projectId: req.params.id,
      clientId: req.user._id,
      objectiveOverride: req.body?.objective || null,
      createNew: true,
    });
    return res.status(201).json({ session, aiHealth: getAiProviderHealth() });
  } catch (err) {
    return next(err);
  }
};

export const cancelAgentHandler = async (req, res, next) => {
  try {
    const out = await cancelAgentRun({
      projectId: req.params.id,
      clientId: req.user._id,
      sessionId: req.body?.sessionId || null,
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
};

export const resumeAgentHandler = async (req, res, next) => {
  try {
    const out = await resumeAgentSessionAfterCollection({
      projectId: req.params.id,
      clientId: req.user._id,
      sessionId: req.body?.sessionId || null,
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
};

export const createExportHandler = async (req, res, next) => {
  try {
    const artifact = await generateProjectExport({
      projectId: req.params.id,
      clientId: req.user._id,
      format: req.body?.format || 'pdf',
      variant: req.body?.variant || 'default',
      documentId: req.body?.documentId || null,
      includeAiAnalysis: req.body?.includeAiAnalysis !== false,
    });
    return res.status(201).json({ exportArtifact: artifact });
  } catch (err) {
    return next(err);
  }
};

export const listExportsHandler = async (req, res, next) => {
  try {
    const filter = { clientId: req.user._id };
    if (req.query.projectId) filter.projectId = req.query.projectId;
    const exportsList = await ExportArtifact.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    return res.json({ exports: exportsList });
  } catch (err) {
    return next(err);
  }
};

export const downloadExportHandler = async (req, res, next) => {
  try {
    const { artifact, bytes } = await readExportArtifactBytes({
      exportId: req.params.exportId,
      userId: req.user._id,
      isAdmin: req.user.role === 'admin',
    });
    res.set({
      'Content-Type': artifact.contentType,
      'Content-Length': String(artifact.sizeBytes),
      'Content-Disposition': `attachment; filename="${artifact.filename}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, no-store, max-age=0',
    });
    return res.status(200).send(bytes);
  } catch (err) {
    return next(err);
  }
};

export const deleteProjectHandler = async (req, res, next) => {
  try {
    const project = await ResearchProject.findOne({ _id: req.params.id, clientId: req.user._id, deletedAt: null });
    if (!project) return res.status(404).json({ message: 'Research project not found.' });

    project.status = 'cancelled';
    project.deletedAt = new Date();
    await project.save();

    await CollectionApproval.updateMany(
      { projectId: project._id, status: 'pending' },
      { $set: { status: 'cancelled', decidedBy: 'system', decidedAt: new Date() } }
    );
    await CrawlFrontierItem.updateMany(
      { projectId: project._id, status: { $in: ['discovered', 'selected'] } },
      { $set: { status: 'skipped', skipReason: 'Project archived/deleted by client' } }
    );

    return res.json({ deleted: true, projectId: String(project._id), retentionNote: 'Financial ledger records preserved for compliance.' });
  } catch (err) {
    return next(err);
  }
};

export const getToolCatalogHandler = async (req, res, next) => {
  try {
    return res.json({ tools: getToolCatalog() });
  } catch (err) {
    return next(err);
  }
};

export const getProjectEvidenceHandler = async (req, res, next) => {
  try {
    const payload = await buildProjectEvidence({
      projectId: req.params.id,
      clientId: req.user._id,
      includeClientMonitors: req.query.includeMonitors !== '0',
      limit: req.query.limit,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
};

export const generateServiceInsightHandler = async (req, res, next) => {
  try {
    const insight = await generateClientServiceInsight({
      clientId: req.user._id,
      serviceType: req.body?.serviceType,
      targetId: req.body?.targetId,
      question: req.body?.question || null,
    });
    return res.json({ insight });
  } catch (err) {
    return next(err);
  }
};

export const getPublicFetchLibraryHandler = async (req, res, next) => {
  try {
    const library = await getClientPublicFetchLibrary({
      clientId: req.user._id,
      q: req.query.q || '',
      domain: req.query.domain || '',
      contentType: req.query.contentType || '',
      limit: req.query.limit,
    });
    return res.json(library);
  } catch (err) {
    return next(err);
  }
};
