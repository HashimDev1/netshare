import mongoose from 'mongoose';
import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import CollectionApproval from '../models/CollectionApproval.js';
import ExportArtifact from '../models/ExportArtifact.js';
import AgentSession from '../models/AgentSession.js';
import TestingTask from '../models/TestingTask.js';
import Notification from '../models/Notification.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import { estimateTaskPrice } from '../services/pricingService.js';
import config from '../config/env.js';
import { createResearchProject, recomputeProjectStats } from '../services/intelligenceCollectionService.js';
import {
  requestCollectionApproval,
  approveCollectionRequest,
  rejectCollectionRequest,
  cancelCollectionRequest,
} from '../services/intelligenceApprovalService.js';
import { generateProjectExport, generateUniversalAgentSessionExport, readExportArtifactBytes } from '../services/intelligenceExportService.js';
import {
  analyzeProjectChanges,
  askResearchAgent,
  cancelAgentRun,
  compareCollectedSources,
  createCrossServiceWorkflowPlan,
  createResearchPlanForObjective,
  generateProjectAiAnalysis,
  invokeAgentTool,
  listWorkflowTemplates,
  resumeAgentSessionAfterCollection,
  searchCollectionDocuments,
  stripInternalToolMeta,
  updateAgentSessionPlan,
} from '../services/intelligenceAgentService.js';
import { getIntelligenceObjectStore } from '../services/storageAdapterService.js';
import { sanitizeOriginalHtmlSnapshot } from '../services/intelligenceExportService.js';
import { checkAiProviderConnection, getAiProviderHealth } from '../services/aiProviderService.js';

const assertValidObjectId = (value, label = 'id') => {
  if (!value || !mongoose.isValidObjectId(String(value))) {
    const err = new Error(`Invalid ${label}.`);
    err.status = 400;
    err.statusCode = 400;
    err.code = 'INVALID_ID';
    err.isOperational = true;
    throw err;
  }
  return String(value);
};
import { getToolCatalog } from '../services/intelligenceToolRegistry.js';
import { getServiceCatalogWithAvailability } from '../services/intelligenceServiceRegistry.js';
import { buildProjectEvidence, deriveResearchRunState } from '../services/intelligenceEvidenceService.js';
import { getStorageCapabilityStatus } from '../services/storageAdapterService.js';
import { generateClientServiceInsight, getClientPublicFetchLibrary, saveServiceResultToProject } from '../services/serviceInsightService.js';
import {
  PROJECT_CATEGORIES,
  enrichProjectsForDashboard,
  resolveAuthorizedImportedProjects,
  suggestProjectsForObjective,
} from '../services/universalAgentContextService.js';

export const getIntelligenceDashboard = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const [
      projects,
      exportsCount,
      pendingApprovals,
      recentProjects,
      recentExports,
      sessions,
      unreadAlertsCount,
      uptimeActive,
      contentActive,
      ecommerceActive,
      sslActive,
    ] = await Promise.all([
      ResearchProject.find({ clientId, deletedAt: null, purpose: { $ne: 'website_data' } }).sort({ updatedAt: -1 }).lean(),
      ExportArtifact.countDocuments({ clientId }),
      CollectionApproval.find({ clientId, status: 'pending' }).sort({ expiresAt: 1 }).lean(),
      ResearchProject.find({ clientId, deletedAt: null, purpose: { $ne: 'website_data' } }).sort({ updatedAt: -1 }).limit(8).lean(),
      ExportArtifact.find({ clientId }).sort({ createdAt: -1 }).limit(8).lean(),
      AgentSession.find({ clientId }).select('usageSummary').lean(),
      Notification.countDocuments({ userId: clientId, status: 'unread' }),
      RegionalUptimeMonitor.countDocuments({ clientId, status: 'active' }),
      ContentChangeMonitor.countDocuments({ clientId, status: 'active' }),
      EcommerceMonitor.countDocuments({ clientId, status: 'active' }),
      SslCertificateMonitor.countDocuments({ clientId, status: 'active' }),
    ]);

    const activeMonitorsCount = uptimeActive + contentActive + ecommerceActive + sslActive;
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
      activeMonitorsCount,
    };

    const enrichedRecent = await enrichProjectsForDashboard({ clientId, projects: recentProjects });

    return res.json({
      summary: { ...summary, unreadAlertsCount },
      aiHealth: getAiProviderHealth(),
      storageStatus: getStorageCapabilityStatus(),
      pendingApprovals,
      recentProjects: enrichedRecent,
      recentExports,
    });
  } catch (err) {
    return next(err);
  }
};

export const listProjects = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const filter = { clientId, deletedAt: null, purpose: { $ne: 'website_data' } };
    if (req.query.q) {
      const rx = new RegExp(String(req.query.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ title: rx }, { startUrl: rx }, { objective: rx }, { seedDomain: rx }];
    }
    const rawProjects = await ResearchProject.find(filter).sort({ lastActivityAt: -1, updatedAt: -1 }).limit(100).lean();
    let enriched = await enrichProjectsForDashboard({ clientId, projects: rawProjects });
    if (req.query.status && req.query.status !== 'all') {
      const targetStatus = String(req.query.status).toLowerCase();
      enriched = enriched.filter(p =>
        String(p.status || '').toLowerCase() === targetStatus ||
        String(p.displayStatus || '').toLowerCase() === targetStatus
      );
    }
    if (req.query.category && req.query.category !== 'all') {
      const targetCat = String(req.query.category).toLowerCase();
      enriched = enriched.filter(p => String(p.category || 'general').toLowerCase() === targetCat);
    }
    const sortBy = String(req.query.sort || 'activity').toLowerCase();
    if (sortBy === 'documents') {
      enriched.sort((a, b) => (b.collectedDocumentsCount || 0) - (a.collectedDocumentsCount || 0));
    } else if (sortBy === 'title') {
      enriched.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    } else {
      enriched.sort((a, b) => new Date(b.lastActivityAt || b.updatedAt || 0) - new Date(a.lastActivityAt || a.updatedAt || 0));
    }
    return res.json({ projects: enriched });
  } catch (err) {
    return next(err);
  }
};

export const updateProjectHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.id, 'projectId');
    const clientId = req.user._id;
    const project = await ResearchProject.findOne({ _id: req.params.id, clientId, deletedAt: null });
    if (!project) return res.status(404).json({ message: 'Research project not found.' });

    if (req.body?.title !== undefined) {
      const cleanTitle = String(req.body.title || '').trim();
      if (!cleanTitle) return res.status(400).json({ message: 'Project title cannot be empty.' });
      project.title = cleanTitle.slice(0, 140);
    }
    if (req.body?.objective !== undefined) {
      const cleanObj = String(req.body.objective || '').trim();
      if (cleanObj) project.objective = cleanObj.slice(0, 2500);
    }
    if (req.body?.category !== undefined) {
      const cat = String(req.body.category || '').trim();
      if (!PROJECT_CATEGORIES.includes(cat)) {
        return res.status(400).json({ message: `Category must be one of: ${PROJECT_CATEGORIES.join(', ')}` });
      }
      project.category = cat;
    }
    project.lastActivityAt = new Date();
    await project.save();
    const [enriched] = await enrichProjectsForDashboard({ clientId, projects: [project.toObject()] });
    return res.json({ project: enriched });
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
        ...(includeRobots ? {} : { isRobotsFile: { $ne: true }, isSitemapFile: { $ne: true } }),
      }).sort({ depth: 1, relevanceScore: -1, createdAt: 1 }).lean(),
      CollectedDocument.find({ projectId: project._id })
        .select('-rawInlineExcerpt -plainText -blocks')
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
    assertValidObjectId(req.params.id, 'projectId');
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
      const itemIds = Array.isArray(req.body?.itemIds) ? req.body.itemIds : [];
      const selectIds = [
        ...(Array.isArray(req.body?.selectIds) ? req.body.selectIds : []),
        ...(req.body?.selected === true ? itemIds : []),
      ].filter(id => mongoose.isValidObjectId(String(id)));
      const deselectIds = [
        ...(Array.isArray(req.body?.deselectIds) ? req.body.deselectIds : []),
        ...(req.body?.selected === false ? itemIds : []),
      ].filter(id => mongoose.isValidObjectId(String(id)));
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

    if (
      doc.rawStorageKey &&
      req.query.includeRaw !== '0' &&
      /html/i.test(String(doc.contentType || ''))
    ) {
      try {
        const stored = await getIntelligenceObjectStore().get(doc.rawStorageKey);
        if (stored?.bytes && stored.bytes.length <= 512 * 1024) {
          doc.rawHtmlSnapshot = sanitizeOriginalHtmlSnapshot(stored.bytes.toString('utf8'));
        }
      } catch {
        // Optional snapshot fallback: reader still works with blocks/headings/paragraphs
      }
    }
    return res.json({ document: doc });
  } catch (err) {
    return next(err);
  }
};

export const analyzeProjectHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.id, 'projectId');
    const force = req.body?.force === true || req.query?.force === '1';
    const result = await generateProjectAiAnalysis({
      projectId: req.params.id,
      clientId: req.user._id,
      force,
    });
    return res.json(result);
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
    assertValidObjectId(req.params.id, 'projectId');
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

export const planUniversalAgentHandler = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const projectId = req.body?.projectId ? assertValidObjectId(req.body.projectId, 'projectId') : null;
    const sessionId = req.body?.sessionId ? assertValidObjectId(req.body.sessionId, 'sessionId') : null;
    const importedIds = req.body?.importedProjectIds !== undefined
      ? await assertOwnedProjectIds(clientId, req.body.importedProjectIds || [])
      : [];
    const session = await createResearchPlanForObjective({
      projectId,
      clientId,
      sessionId,
      importedProjectIds: importedIds,
      objectiveOverride: req.body?.objective || req.body?.question || '',
      createNew: req.body?.createNew === true,
    });
    return res.json({ session, aiHealth: getAiProviderHealth() });
  } catch (err) {
    return next(err);
  }
};

export const askAgentHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.id, 'projectId');
    if (req.body?.sessionId) assertValidObjectId(req.body.sessionId, 'sessionId');
    const out = await askResearchAgent({
      projectId: req.params.id,
      clientId: req.user._id,
      question: req.body?.question,
      sessionId: req.body?.sessionId || null,
      preferredProvider: req.body?.provider || null,
      preferredModel: req.body?.model || null,
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
};

export const askAgentStreamHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.id, 'projectId');
    if (req.body?.sessionId) assertValidObjectId(req.body.sessionId, 'sessionId');

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let closed = false;
    const streamAbortController = new AbortController();
    const writeEvent = (event, data) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    res.on('close', () => {
      if (!closed && !res.writableEnded) {
        closed = true;
        streamAbortController.abort(new Error('Client disconnected from SSE stream.'));
        cancelAgentRun({
          projectId: req.params.id,
          clientId: req.user._id,
          sessionId: req.body?.sessionId || null,
        }).catch(() => {});
      }
    });

    const out = await askResearchAgent({
      projectId: req.params.id,
      clientId: req.user._id,
      question: req.body?.question,
      sessionId: req.body?.sessionId || null,
      preferredProvider: req.body?.provider || null,
      preferredModel: req.body?.model || null,
      abortSignal: streamAbortController.signal,
      onStreamEvent: (event, data) => writeEvent(event, data),
    });

    if (!closed && !res.writableEnded) {
      closed = true;
      res.end();
    }
    return out;
  } catch (err) {
    if (res.headersSent) {
      if (!res.writableEnded) {
        res.write(`event: error\n`);
        res.write(`data: ${JSON.stringify({ message: err.message || 'Agent stream failed', code: err.code || 'AGENT_STREAM_ERROR' })}\n\n`);
        res.end();
      }
      return undefined;
    }
    return next(err);
  }
};

export const getAiProviderHealthHandler = async (req, res, next) => {
  try {
    return res.json({ aiHealth: getAiProviderHealth() });
  } catch (err) {
    return next(err);
  }
};

export const verifyAiProviderHandler = async (req, res, next) => {
  try {
    const provider = req.body?.provider ? String(req.body.provider).trim().toLowerCase() : null;
    const model = req.body?.model ? String(req.body.model).trim() : null;
    const verification = await checkAiProviderConnection({ provider, model });
    return res.json({ verification, aiHealth: getAiProviderHealth() });
  } catch (err) {
    return next(err);
  }
};

const CONTROL_BODY_KEYS = new Set(['sessionId', 'projectId', 'clientId', 'userId', 'toolName', 'params']);

export const extractIsolatedToolParams = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  if (body.params !== undefined) {
    if (!body.params || typeof body.params !== 'object' || Array.isArray(body.params)) {
      const err = new Error('Tool params must be a plain JSON object.');
      err.status = 400;
      err.statusCode = 400;
      err.code = 'INVALID_TOOL_ARGUMENTS';
      err.isOperational = true;
      throw err;
    }
    return { ...body.params };
  }
  const isolated = {};
  for (const [k, v] of Object.entries(body)) {
    if (!CONTROL_BODY_KEYS.has(k)) {
      isolated[k] = v;
    }
  }
  return isolated;
};

export const invokeAgentToolHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.id, 'projectId');
    if (req.body?.sessionId) assertValidObjectId(req.body.sessionId, 'sessionId');
    const params = extractIsolatedToolParams(req.body);
    const result = await invokeAgentTool({
      projectId: req.params.id,
      clientId: req.user._id,
      sessionId: req.body?.sessionId || null,
      toolName: req.params.toolName,
      params,
    });
    return res.json({ result: stripInternalToolMeta(result) });
  } catch (err) {
    return next(err);
  }
};

export const createAgentSessionHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.id, 'projectId');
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
    assertValidObjectId(req.params.id, 'projectId');
    if (req.body?.sessionId) assertValidObjectId(req.body.sessionId, 'sessionId');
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
    assertValidObjectId(req.params.id, 'projectId');
    if (req.body?.sessionId) assertValidObjectId(req.body.sessionId, 'sessionId');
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
    return res.status(201).json({ exportArtifact: artifact, export: artifact });
  } catch (err) {
    return next(err);
  }
};

const assertOwnedProjectIds = async (clientId, rawIds = []) => {
  if (!Array.isArray(rawIds) || rawIds.length === 0) return [];
  const cleanIds = [];
  for (const id of rawIds) {
    cleanIds.push(assertValidObjectId(id, 'importedProjectId'));
  }
  const uniqueIds = [...new Set(cleanIds)].slice(0, 12);
  const owned = await resolveAuthorizedImportedProjects({ clientId, projectIds: uniqueIds });
  if (owned.length !== uniqueIds.length) {
    const err = new Error('One or more imported projects were not found or belong to another account.');
    err.status = 404;
    err.statusCode = 404;
    err.code = 'PROJECT_NOT_FOUND';
    err.isOperational = true;
    throw err;
  }
  return owned.map(p => String(p._id));
};

export const listUniversalAgentSessionsHandler = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const matchFilter = {
      clientId: new mongoose.Types.ObjectId(String(clientId)),
      archivedAt: null,
    };
    if (req.query.q) {
      const rx = new RegExp(String(req.query.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      matchFilter.$or = [{ title: rx }, { objective: rx }];
    }
    const sessions = await AgentSession.aggregate([
      { $match: matchFilter },
      { $sort: { updatedAt: -1 } },
      { $limit: 40 },
      {
        $project: {
          title: 1,
          objective: 1,
          scope: 1,
          projectId: 1,
          importedProjectIds: 1,
          runStatus: 1,
          usageSummary: 1,
          preferredProvider: 1,
          preferredModel: 1,
          updatedAt: 1,
          createdAt: 1,
          messageCount: { $size: { $ifNull: ['$messages', []] } },
          lastMessagePreview: {
            $substrCP: [
              { $ifNull: [{ $arrayElemAt: ['$messages.content', -1] }, ''] },
              0,
              120,
            ],
          },
        },
      },
    ]);
    const projIdSet = new Set();
    for (const s of sessions) {
      if (s.projectId) projIdSet.add(String(s.projectId));
      for (const ip of (s.importedProjectIds || [])) projIdSet.add(String(ip));
    }
    const ownedProjects = projIdSet.size > 0
      ? await ResearchProject.find({ _id: { $in: [...projIdSet] }, clientId, deletedAt: null })
          .select('title startUrl status category')
          .lean()
      : [];
    const projMap = new Map(ownedProjects.map(p => [String(p._id), p]));

    const items = sessions.map(s => ({
      _id: s._id,
      title: s.title,
      objective: s.objective,
      scope: s.scope || (s.projectId ? 'project' : 'global'),
      projectId: s.projectId || null,
      projectTitle: s.projectId ? (projMap.get(String(s.projectId))?.title || 'Project') : null,
      importedProjectIds: (s.importedProjectIds || []).map(String),
      importedProjects: (s.importedProjectIds || [])
        .map(id => projMap.get(String(id)))
        .filter(Boolean)
        .map(p => ({ _id: p._id, title: p.title, startUrl: p.startUrl })),
      runStatus: s.runStatus,
      messageCount: Number(s.messageCount || 0),
      lastMessagePreview: String(s.lastMessagePreview || ''),
      preferredProvider: s.preferredProvider || 'auto',
      preferredModel: s.preferredModel || 'auto',
      usageSummary: s.usageSummary,
      updatedAt: s.updatedAt,
      createdAt: s.createdAt,
    }));

    return res.json({ sessions: items, aiHealth: getAiProviderHealth() });
  } catch (err) {
    return next(err);
  }
};

export const createUniversalAgentSessionHandler = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    let projectId = null;
    if (req.body?.projectId) {
      projectId = assertValidObjectId(req.body.projectId, 'projectId');
      const owned = await ResearchProject.findOne({ _id: projectId, clientId, deletedAt: null }).select('_id title objective').lean();
      if (!owned) return res.status(404).json({ message: 'Research project not found.' });
    }
    const importedIds = await assertOwnedProjectIds(clientId, req.body?.importedProjectIds || []);
    const title = String(req.body?.title || '').trim().slice(0, 140) || 'New Universal AI Conversation';
    const objective = String(req.body?.objective || '').trim().slice(0, 500);
    const rawAttached = req.body?.attachedResult;
    const attachedResult = rawAttached?.serviceType && rawAttached?.targetId
      ? {
          serviceType: String(rawAttached.serviceType).trim().toUpperCase().slice(0, 80),
          targetId: String(assertValidObjectId(rawAttached.targetId, 'attachedResult.targetId')),
          label: String(rawAttached.label || '').trim().slice(0, 200),
        }
      : undefined;

    const session = await AgentSession.create({
      projectId: projectId || null,
      scope: projectId ? 'project' : 'global',
      clientId,
      title,
      objective,
      importedProjectIds: importedIds,
      ...(req.body?.preferredProvider ? { preferredProvider: String(req.body.preferredProvider).trim().slice(0, 40) } : {}),
      ...(req.body?.preferredModel ? { preferredModel: String(req.body.preferredModel).trim().slice(0, 120) } : {}),
      ...(attachedResult ? { attachedResult } : {}),
      researchPlan: [],
    });
    return res.status(201).json({ session, aiHealth: getAiProviderHealth() });
  } catch (err) {
    return next(err);
  }
};

export const getUniversalAgentSessionHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.sessionId, 'sessionId');
    const clientId = req.user._id;
    const session = await AgentSession.findOne({ _id: req.params.sessionId, clientId, archivedAt: null }).lean();
    if (!session) return res.status(404).json({ message: 'Agent conversation not found.' });

    const projIdsToLoad = [
      ...(session.projectId ? [String(session.projectId)] : []),
      ...((session.importedProjectIds || []).map(String)),
    ];
    const uniqueProjIds = [...new Set(projIdsToLoad)];
    const rawProjects = uniqueProjIds.length > 0
      ? await ResearchProject.find({ _id: { $in: uniqueProjIds }, clientId, deletedAt: null }).lean()
      : [];
    const enrichedProjects = await enrichProjectsForDashboard({ clientId, projects: rawProjects });

    const pendingApprovals = uniqueProjIds.length > 0
      ? await CollectionApproval.find({ projectId: { $in: uniqueProjIds }, clientId, status: 'pending' }).sort({ expiresAt: 1 }).lean()
      : [];

    return res.json({
      session,
      importedProjects: enrichedProjects,
      pendingApprovals,
      aiHealth: getAiProviderHealth(),
    });
  } catch (err) {
    return next(err);
  }
};

export const updateUniversalAgentSessionHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.sessionId, 'sessionId');
    const clientId = req.user._id;
    const session = await AgentSession.findOne({ _id: req.params.sessionId, clientId, archivedAt: null });
    if (!session) return res.status(404).json({ message: 'Agent conversation not found.' });

    if (req.body?.title !== undefined) {
      const clean = String(req.body.title || '').trim();
      if (!clean) return res.status(400).json({ message: 'Session title cannot be empty.' });
      session.title = clean.slice(0, 140);
    }
    if (req.body?.importedProjectIds !== undefined) {
      session.importedProjectIds = await assertOwnedProjectIds(clientId, req.body.importedProjectIds || []);
    }
    if (req.body?.attachedResult !== undefined) {
      const r = req.body.attachedResult;
      if (r && r.serviceType && r.targetId) {
        session.attachedResult = {
          serviceType: String(r.serviceType).trim().toUpperCase().slice(0, 80),
          targetId: String(assertValidObjectId(r.targetId, 'attachedResult.targetId')),
          label: String(r.label || '').trim().slice(0, 200),
        };
      } else {
        session.attachedResult = { serviceType: '', targetId: '', label: '' };
      }
    }
    if (req.body?.archived === true) {
      session.archivedAt = new Date();
    }
    if (req.body?.preferredProvider !== undefined) {
      session.preferredProvider = String(req.body.preferredProvider || 'auto').trim().slice(0, 40) || 'auto';
    }
    if (req.body?.preferredModel !== undefined) {
      session.preferredModel = String(req.body.preferredModel || 'auto').trim().slice(0, 120) || 'auto';
    }
    await session.save();
    return res.json({ session });
  } catch (err) {
    return next(err);
  }
};

export const deleteUniversalAgentSessionHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.sessionId, 'sessionId');
    const session = await AgentSession.findOneAndUpdate(
      { _id: req.params.sessionId, clientId: req.user._id, archivedAt: null },
      { $set: { archivedAt: new Date() } },
      { new: true }
    );
    if (!session) return res.status(404).json({ message: 'Agent conversation not found.' });
    return res.json({ deleted: true, sessionId: String(session._id) });
  } catch (err) {
    return next(err);
  }
};

export const askUniversalAgentHandler = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const projectId = req.body?.projectId ? assertValidObjectId(req.body.projectId, 'projectId') : null;
    const sessionId = req.body?.sessionId ? assertValidObjectId(req.body.sessionId, 'sessionId') : null;
    const importedProjectIds = req.body?.importedProjectIds !== undefined
      ? await assertOwnedProjectIds(clientId, req.body.importedProjectIds || [])
      : null;
    const rawAttached = req.body?.attachedResult;
    const attachedResult = rawAttached === null
      ? null
      : (rawAttached?.serviceType && rawAttached?.targetId
          ? {
              serviceType: String(rawAttached.serviceType).trim().toUpperCase().slice(0, 80),
              targetId: String(assertValidObjectId(rawAttached.targetId, 'attachedResult.targetId')),
              label: String(rawAttached.label || '').trim().slice(0, 200),
            }
          : undefined);

    const out = await askResearchAgent({
      projectId,
      clientId,
      question: req.body?.question,
      sessionId,
      importedProjectIds,
      attachedResult,
      preferredProvider: req.body?.provider || null,
      preferredModel: req.body?.model || null,
      requestId: req.body?.requestId || req.headers['x-request-id'] || null,
      allowGlobal: true,
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
};

export const askUniversalAgentStreamHandler = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const projectId = req.body?.projectId ? assertValidObjectId(req.body.projectId, 'projectId') : null;
    const sessionId = req.body?.sessionId ? assertValidObjectId(req.body.sessionId, 'sessionId') : null;
    const importedProjectIds = req.body?.importedProjectIds !== undefined
      ? await assertOwnedProjectIds(clientId, req.body.importedProjectIds || [])
      : null;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let closed = false;
    const streamAbortController = new AbortController();
    const writeEvent = (event, data) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const onDisconnect = () => {
      if (!closed && !res.writableEnded) {
        closed = true;
        streamAbortController.abort(new Error('Client disconnected from SSE stream.'));
        cancelAgentRun({
          projectId,
          clientId,
          sessionId,
        }).catch(() => {});
      }
    };
    req.on('aborted', onDisconnect);
    res.on('close', onDisconnect);

    const out = await askResearchAgent({
      projectId,
      clientId,
      question: req.body?.question,
      sessionId,
      importedProjectIds,
      attachedResult: (() => {
        const r = req.body?.attachedResult;
        if (r === null) return null;
        if (r?.serviceType && r?.targetId) {
          return {
            serviceType: String(r.serviceType).trim().toUpperCase().slice(0, 80),
            targetId: String(assertValidObjectId(r.targetId, 'attachedResult.targetId')),
            label: String(r.label || '').trim().slice(0, 200),
          };
        }
        return undefined;
      })(),
      allowGlobal: true,
      preferredProvider: req.body?.provider || null,
      preferredModel: req.body?.model || null,
      requestId: req.body?.requestId || req.headers['x-request-id'] || null,
      abortSignal: streamAbortController.signal,
      onStreamEvent: (event, data) => writeEvent(event, data),
    });

    if (!closed && !res.writableEnded) {
      closed = true;
      res.end();
    }
    return out;
  } catch (err) {
    if (res.headersSent) {
      if (!res.writableEnded) {
        res.write(`event: error\n`);
        res.write(`data: ${JSON.stringify({ message: err.message || 'Agent stream failed', code: err.code || 'AGENT_STREAM_ERROR' })}\n\n`);
        res.end();
      }
      return undefined;
    }
    return next(err);
  }
};

export const cancelUniversalAgentHandler = async (req, res, next) => {
  try {
    const projectId = req.body?.projectId ? assertValidObjectId(req.body.projectId, 'projectId') : null;
    const sessionId = req.body?.sessionId ? assertValidObjectId(req.body.sessionId, 'sessionId') : null;
    const out = await cancelAgentRun({
      projectId,
      clientId: req.user._id,
      sessionId,
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
};

export const suggestMatchingProjectsHandler = async (req, res, next) => {
  try {
    const matches = await suggestProjectsForObjective({
      clientId: req.user._id,
      objective: req.body?.objective || req.query?.objective || '',
      url: req.body?.url || req.query?.url || '',
    });
    return res.json({ matches });
  } catch (err) {
    return next(err);
  }
};

export const invokeUniversalToolHandler = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const projectId = req.body?.projectId ? assertValidObjectId(req.body.projectId, 'projectId') : null;
    const sessionId = req.body?.sessionId ? assertValidObjectId(req.body.sessionId, 'sessionId') : null;
    const importedProjectIds = req.body?.importedProjectIds !== undefined
      ? await assertOwnedProjectIds(clientId, req.body.importedProjectIds || [])
      : [];
    const params = extractIsolatedToolParams(req.body);
    const result = await invokeAgentTool({
      projectId,
      clientId,
      sessionId,
      importedProjectIds,
      toolName: req.params.toolName,
      params,
    });
    return res.json({ result: stripInternalToolMeta(result) });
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

export const getServiceRegistryHandler = async (req, res, next) => {
  try {
    const rawRegions = String(req.query.regions || '').trim();
    const regions = rawRegions ? rawRegions.split(',').map(s => s.trim()).filter(Boolean) : [];
    const catalog = await getServiceCatalogWithAvailability({ regions });
    return res.json(catalog);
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
      force: Boolean(req.body?.force),
    });
    if (insight && insight.ready === false) {
      return res.json({
        ready: false,
        pending: Boolean(insight.pending),
        status: insight.status,
        message: insight.message,
        insight: null,
      });
    }
    return res.json({ ready: true, insight });
  } catch (err) {
    return next(err);
  }
};

export const saveServiceResultToProjectHandler = async (req, res, next) => {
  try {
    const out = await saveServiceResultToProject({
      clientId: req.user._id,
      serviceType: req.body?.serviceType,
      targetId: req.body?.targetId,
      title: req.body?.title || null,
      objective: req.body?.objective || null,
    });
    return res.status(201).json(out);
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

export const updateProjectScheduleHandler = async (req, res, next) => {
  try {
    assertValidObjectId(req.params.id, 'projectId');
    const project = await ResearchProject.findOne({ _id: req.params.id, clientId: req.user._id, deletedAt: null });
    if (!project) return res.status(404).json({ message: 'Research project not found.' });
    if (['cancelled', 'failed'].includes(project.status)) {
      return res.status(409).json({ message: `Cannot schedule a ${project.status} project.` });
    }

    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'collectionFrequencyMinutes')) {
      const rawFreq = req.body.collectionFrequencyMinutes;
      if (rawFreq === null || rawFreq === '' || rawFreq === 0) {
        project.collectionFrequencyMinutes = null;
        project.nextScheduledRunAt = null;
      } else {
        const freq = Number(rawFreq);
        if (!Number.isInteger(freq) || freq < 15 || freq > 10080) {
          return res.status(400).json({ message: 'collectionFrequencyMinutes must be an integer between 15 and 10080 (or null to pause).' });
        }
        project.collectionFrequencyMinutes = freq;
        project.nextScheduledRunAt = new Date(Date.now() + freq * 60 * 1000);
      }
    }

    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'maxCreditBudget')) {
      const budget = Number(req.body.maxCreditBudget);
      if (!Number.isInteger(budget) || budget < Math.max(1, project.spentCredits || 0) || budget > 50000) {
        return res.status(400).json({ message: `maxCreditBudget must be an integer between ${Math.max(1, project.spentCredits || 0)} and 50000.` });
      }
      project.maxCreditBudget = budget;
    }

    await project.save();
    return res.json({ project });
  } catch (err) {
    return next(err);
  }
};

export const getClientAlertsHandler = async (req, res, next) => {
  try {
    const clientId = req.user._id;
    const limit = Math.max(1, Math.min(100, Number(req.query.limit || 40)));
    const [notifications, pendingApprovals, sslWarn, uptimeDown, contentChanged, ecomDrops] = await Promise.all([
      Notification.find({ userId: clientId }).sort({ createdAt: -1 }).limit(limit).lean(),
      CollectionApproval.find({ clientId, status: 'pending' }).sort({ expiresAt: 1 }).limit(20).lean(),
      SslCertificateMonitor.find({ clientId, status: 'active', lastCertificateStatus: { $in: ['expiring_soon', 'expired', 'untrusted', 'changed', 'failed'] } })
        .select('targetUrl hostname lastCertificateStatus lastDaysRemaining lastRunAt').limit(15).lean(),
      RegionalUptimeMonitor.find({ clientId, status: 'active', failedRuns: { $gt: 0 } })
        .select('targetUrl targetRegion failedRuns completedRuns expectedStatusCode lastRunAt').limit(15).lean(),
      ContentChangeMonitor.find({ clientId, status: 'active', changeStatus: 'changed' })
        .select('targetUrl targetRegion totalChanges lastRunAt').limit(15).lean(),
      EcommerceMonitor.find({ clientId, status: 'active', $or: [{ stockAvailable: false }, { descriptionChanged: true }, { priceDirection: { $in: ['increase', 'decrease'] } }, { lastErrorReason: { $ne: null } }] })
        .select('productName productUrl currency currentPriceMinorUnits priceDirection stockAvailable descriptionChanged promotionText lastErrorReason lastRunAt').limit(15).lean(),
    ]);

    const signals = [
      ...pendingApprovals.map(a => ({
        id: `approval-${a._id}`,
        kind: 'approval',
        severity: 'warning',
        title: a.title,
        message: `${a.estimatedCredits || 0} credits awaiting authorization before ${new Date(a.expiresAt).toLocaleTimeString()}`,
        link: `/client/intelligence/projects/${a.projectId}`,
        timestamp: a.createdAt,
      })),
      ...sslWarn.map(m => ({
        id: `ssl-${m._id}`,
        kind: 'ssl',
        severity: m.lastCertificateStatus === 'expiring_soon' ? 'warning' : 'danger',
        title: `SSL Alert: ${m.hostname}`,
        message: `Certificate status is ${m.lastCertificateStatus}${m.lastDaysRemaining != null ? ` (${m.lastDaysRemaining} days left)` : ''}.`,
        link: `/client/ssl-monitors/${m._id}`,
        timestamp: m.lastRunAt,
      })),
      ...uptimeDown.map(m => ({
        id: `uptime-${m._id}`,
        kind: 'uptime',
        severity: 'danger',
        title: `Uptime Incident (${m.targetRegion})`,
        message: `${m.targetUrl} recorded ${m.failedRuns} failed health probe(s) (expected HTTP ${m.expectedStatusCode || 200}).`,
        link: `/client/uptime-monitors/${m._id}`,
        timestamp: m.lastRunAt,
      })),
      ...contentChanged.map(m => ({
        id: `content-${m._id}`,
        kind: 'content_change',
        severity: 'info',
        title: `Content Changed: ${m.targetUrl}`,
        message: `${m.totalChanges || 1} detected change(s) from baseline snapshot.`,
        link: `/client/content-monitors/${m._id}`,
        timestamp: m.lastRunAt,
      })),
      ...ecomDrops.map(m => ({
        id: `ecom-${m._id}`,
        kind: 'ecommerce',
        severity: m.stockAvailable === false || m.lastErrorReason ? 'warning' : 'info',
        title: `Product Signal: ${m.productName}`,
        message: m.stockAvailable === false
          ? 'Product reported Out of Stock.'
          : m.lastErrorReason
            ? `Monitor error: ${m.lastErrorReason}`
            : m.descriptionChanged
              ? `Product details updated${m.promotionText ? ` (${m.promotionText})` : ''}.`
              : `Price ${m.priceDirection || 'updated'}.`,
        link: `/client/ecommerce-monitors/${m._id}`,
        timestamp: m.lastRunAt,
      })),
    ].sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));

    return res.json({
      notifications,
      signals,
      unreadCount: notifications.filter(n => (n.status ? n.status === 'unread' : !n.read)).length,
    });
  } catch (err) {
    return next(err);
  }
};

export const exportUniversalAgentSessionHandler = async (req, res, next) => {
  try {
    const sessionId = assertValidObjectId(req.params.sessionId, 'sessionId');
    const format = String(req.body?.format || 'pdf').toLowerCase();
    const includeAiAnalysis = req.body?.includeAiAnalysis !== false;
    const artifact = await generateUniversalAgentSessionExport({
      sessionId,
      clientId: req.user._id,
      format,
      includeAiAnalysis,
    });
    return res.status(201).json({ exportArtifact: artifact, export: artifact });
  } catch (err) {
    return next(err);
  }
};

export const listWorkflowsHandler = async (req, res, next) => {
  try {
    return res.json({ workflows: listWorkflowTemplates() });
  } catch (err) {
    return next(err);
  }
};

export const launchWorkflowPlanHandler = async (req, res, next) => {
  try {
    const projectId = req.body?.projectId ? assertValidObjectId(req.body.projectId, 'projectId') : null;
    const sessionId = req.body?.sessionId ? assertValidObjectId(req.body.sessionId, 'sessionId') : null;
    const result = await createCrossServiceWorkflowPlan({
      clientId: req.user._id,
      templateId: req.body?.templateId || null,
      objective: req.body?.objective || '',
      targetUrls: req.body?.targetUrls || (req.body?.targetUrl ? [req.body.targetUrl] : []),
      targetRegions: req.body?.targetRegions || (req.body?.targetRegion ? [req.body.targetRegion] : []),
      maxEstimatedCredits: req.body?.maxEstimatedCredits ?? null,
      projectId,
      importedProjectIds: Array.isArray(req.body?.importedProjectIds) ? req.body.importedProjectIds : [],
      sessionId,
      createNew: Boolean(req.body?.createNew),
    });
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
};

export const updateAgentPlanHandler = async (req, res, next) => {
  try {
    const sessionId = assertValidObjectId(req.params.sessionId, 'sessionId');
    const session = await updateAgentSessionPlan({
      sessionId,
      clientId: req.user._id,
      objective: req.body?.objective,
      targetUrls: req.body?.targetUrls,
      targetRegions: req.body?.targetRegions,
      maxEstimatedCredits: req.body?.maxEstimatedCredits,
      steps: req.body?.steps,
      cancelPlan: Boolean(req.body?.cancelPlan),
    });
    return res.json({ session });
  } catch (err) {
    return next(err);
  }
};

export const resumeUniversalAgentHandler = async (req, res, next) => {
  try {
    const sessionId = assertValidObjectId(req.body?.sessionId || req.params?.sessionId, 'sessionId');
    const projectId = req.body?.projectId ? assertValidObjectId(req.body.projectId, 'projectId') : null;
    const out = await resumeAgentSessionAfterCollection({
      projectId,
      clientId: req.user._id,
      sessionId,
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
};
