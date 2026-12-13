import mongoose from 'mongoose';
import ResearchProject from '../models/ResearchProject.js';
import CollectedDocument from '../models/CollectedDocument.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import AgentSession from '../models/AgentSession.js';
import ExportArtifact from '../models/ExportArtifact.js';
import CollectionApproval from '../models/CollectionApproval.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import { sanitizeUntrustedWebContent } from './aiProviderService.js';

export const PROJECT_CATEGORIES = Object.freeze([
  'general',
  'competitor_intelligence',
  'market_pricing',
  'security_audit',
  'technical_diagnostics',
  'content_monitoring',
]);

const normalizeHost = (rawUrl) => {
  try {
    return new URL(String(rawUrl || '')).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return String(rawUrl || '').toLowerCase().replace(/^www\./, '');
  }
};

export const deriveProjectCategory = (project) => {
  const existing = String(project?.category || '').trim();
  if (existing && existing !== 'general' && PROJECT_CATEGORIES.includes(existing)) {
    return existing;
  }
  const text = `${project?.title || ''} ${project?.objective || ''}`.toLowerCase();
  if (/\b(?:ssl|tls|certificate|security|https)\b/i.test(text)) return 'security_audit';
  if (/\b(?:price|pricing|product|ecommerce|laptop|store|shop|discount|stock)\b/i.test(text)) return 'market_pricing';
  if (/\b(?:competitor|comparison|market|compare)\b/i.test(text)) return 'competitor_intelligence';
  if (/\b(?:performance|speed|uptime|latency|accessibility|a11y|localization|l10n|seo|inspect)\b/i.test(text)) return 'technical_diagnostics';
  if (/\b(?:change|monitor|diff|track)\b/i.test(text)) return 'content_monitoring';
  return 'general';
};

/**
 * Map internal project/session/approval/monitor states onto uniform customer-facing statuses:
 * Draft | Planning | Awaiting Approval | Collecting | Analyzing | Completed | Monitoring | Failed
 */
export const mapProjectDisplayStatus = (project, { pendingApprovalsCount = 0, activeSessionStatus = null, activeMonitorsCount = 0 } = {}) => {
  const raw = String(project?.status || 'draft');
  if (raw === 'failed' || raw === 'cancelled') return 'Failed';
  if (pendingApprovalsCount > 0 || raw === 'awaiting_approval') return 'Awaiting Approval';
  if (activeSessionStatus === 'running') return 'Analyzing';
  if ((project?.stats?.agentQueries || 0) > 0 && raw === 'collecting') return 'Analyzing';
  if (raw === 'collecting') return 'Collecting';
  if (raw === 'discovering') return 'Planning';
  if (project?.collectionFrequencyMinutes && raw !== 'paused' && raw !== 'failed') return 'Monitoring';
  if (activeMonitorsCount > 0 && raw === 'completed') return 'Monitoring';
  if (raw === 'completed' || (project?.stats?.collectedPages || 0) > 0) return 'Completed';
  if (raw === 'awaiting_selection') return 'Planning';
  return 'Draft';
};

/**
 * Batch-enrich client projects with real persisted stats (documents, evidence, exports, findings summary,
 * linked services, monitoring state, latest activity timestamp) without synthetic placeholder metrics.
 */
export const enrichProjectsForDashboard = async ({ clientId, projects = [] }) => {
  if (!Array.isArray(projects) || projects.length === 0) return [];
  const projectIds = projects.map(p => p._id);

  const [
    docCounts,
    taskRows,
    exportRows,
    sessionRows,
    approvalRows,
    uptimeMons,
    contentMons,
    ecomMons,
    sslMons,
  ] = await Promise.all([
    CollectedDocument.aggregate([
      { $match: { projectId: { $in: projectIds }, clientId } },
      { $sort: { executedAt: -1, createdAt: -1 } },
      { $group: { _id: '$projectId', count: { $sum: 1 }, latestAt: { $max: '$executedAt' }, latestTitle: { $first: '$title' } } },
    ]),
    TestingTask.find({ intelligenceProjectId: { $in: projectIds }, clientId })
      .select('intelligenceProjectId serviceType status completedAt updatedAt')
      .lean(),
    ExportArtifact.find({ projectId: { $in: projectIds }, clientId })
      .sort({ createdAt: -1 })
      .select('projectId exportId format filename sizeBytes createdAt')
      .lean(),
    AgentSession.find({ projectId: { $in: projectIds }, clientId, archivedAt: null })
      .sort({ updatedAt: -1 })
      .select({ projectId: 1, title: 1, runStatus: 1, updatedAt: 1, messages: { $slice: -2 } })
      .lean(),
    CollectionApproval.aggregate([
      { $match: { projectId: { $in: projectIds }, clientId, status: 'pending' } },
      { $group: { _id: '$projectId', count: { $sum: 1 } } },
    ]),
    RegionalUptimeMonitor.find({ clientId, status: 'active' }).select('targetUrl lastRunAt').lean(),
    ContentChangeMonitor.find({ clientId, status: 'active' }).select('targetUrl changeStatus lastRunAt').lean(),
    EcommerceMonitor.find({ clientId, deletedAt: null, status: 'active' }).select('productUrl priceDirection stockAvailable lastRunAt').lean(),
    SslCertificateMonitor.find({ clientId, status: 'active' }).select('targetUrl hostname lastCertificateStatus lastRunAt').lean(),
  ]);

  const docCountMap = new Map(docCounts.map(d => [String(d._id), d]));
  const pendingApprovalMap = new Map(approvalRows.map(a => [String(a._id), a.count]));

  const tasksByProject = new Map();
  for (const t of taskRows) {
    const key = String(t.intelligenceProjectId);
    if (!tasksByProject.has(key)) tasksByProject.set(key, []);
    tasksByProject.get(key).push(t);
  }

  const exportsByProject = new Map();
  for (const e of exportRows) {
    const key = String(e.projectId);
    if (!exportsByProject.has(key)) exportsByProject.set(key, []);
    exportsByProject.get(key).push(e);
  }

  const sessionsByProject = new Map();
  for (const s of sessionRows) {
    const key = String(s.projectId);
    if (!sessionsByProject.has(key)) sessionsByProject.set(key, []);
    sessionsByProject.get(key).push(s);
  }

  const allActiveMonitors = [
    ...uptimeMons.map(m => ({ kind: 'uptime', host: normalizeHost(m.targetUrl), status: 'active', lastRunAt: m.lastRunAt })),
    ...contentMons.map(m => ({ kind: 'content_change', host: normalizeHost(m.targetUrl), status: m.changeStatus || 'active', lastRunAt: m.lastRunAt })),
    ...ecomMons.map(m => ({ kind: 'ecommerce', host: normalizeHost(m.productUrl), status: m.priceDirection || 'active', lastRunAt: m.lastRunAt })),
    ...sslMons.map(m => ({ kind: 'ssl', host: normalizeHost(m.targetUrl || `https://${m.hostname}`), status: m.lastCertificateStatus || 'active', lastRunAt: m.lastRunAt })),
  ];

  return projects.map((p) => {
    const idStr = String(p._id);
    const seedHost = normalizeHost(p.seedDomain || p.startUrl);
    const dStats = docCountMap.get(idStr);
    const pTasks = tasksByProject.get(idStr) || [];
    const pExports = exportsByProject.get(idStr) || [];
    const pSessions = sessionsByProject.get(idStr) || [];
    const latestSession = pSessions[0] || null;
    const pendingCount = pendingApprovalMap.get(idStr) || 0;

    const servicesSet = new Set();
    if ((dStats?.count || 0) > 0 || (p.stats?.collectedPages || 0) > 0) servicesSet.add('public_data_fetch');
    for (const t of pTasks) {
      if (t.serviceType) servicesSet.add(t.serviceType);
    }

    const matchingMonitors = seedHost
      ? allActiveMonitors.filter(m => m.host && (m.host === seedHost || m.host.endsWith(`.${seedHost}`) || seedHost.endsWith(`.${m.host}`)))
      : [];
    for (const m of matchingMonitors) servicesSet.add(`monitor:${m.kind}`);

    let keyFindingsSummary = '';
    for (const s of pSessions) {
      const assistantMsgs = (s.messages || []).filter(m => m.role === 'assistant');
      const lastA = assistantMsgs[assistantMsgs.length - 1];
      if (lastA?.structuredAnalysis?.executiveSummary) {
        keyFindingsSummary = String(lastA.structuredAnalysis.executiveSummary).slice(0, 260);
        break;
      }
      if (lastA?.structuredAnalysis?.keyFindings?.length > 0) {
        keyFindingsSummary = String(lastA.structuredAnalysis.keyFindings[0]?.finding || '').slice(0, 260);
        break;
      }
    }
    if (!keyFindingsSummary && dStats?.latestTitle) {
      keyFindingsSummary = `${dStats.count} collected source(s), latest: ${String(dStats.latestTitle).slice(0, 180)}`;
    }

    const timestamps = [
      p.lastActivityAt,
      p.updatedAt,
      p.lastCollectionAt,
      dStats?.latestAt,
      latestSession?.updatedAt,
      pExports[0]?.createdAt,
    ].filter(Boolean).map(t => new Date(t).getTime());
    const lastActivityAt = timestamps.length ? new Date(Math.max(...timestamps)).toISOString() : p.updatedAt;

    const collectedDocumentsCount = dStats?.count ?? (p.stats?.collectedPages || 0);
    const completedTasksCount = pTasks.filter(t => ['completed', 'settled'].includes(t.status)).length;
    const evidenceCount = collectedDocumentsCount + completedTasksCount;

    const monitoringStatus = p.collectionFrequencyMinutes
      ? `Scheduled (${p.collectionFrequencyMinutes}m)`
      : matchingMonitors.length > 0
        ? `${matchingMonitors.length} Active Monitor(s)`
        : 'On-Demand';

    return {
      ...p,
      category: deriveProjectCategory(p),
      displayStatus: mapProjectDisplayStatus(p, {
        pendingApprovalsCount: pendingCount,
        activeSessionStatus: latestSession?.runStatus,
        activeMonitorsCount: matchingMonitors.length,
      }),
      servicesUsed: Array.from(servicesSet),
      collectedDocumentsCount,
      evidenceCount,
      keyFindingsSummary,
      lastActivityAt,
      monitoringStatus,
      activeMonitorsCount: matchingMonitors.length,
      pendingApprovalsCount: pendingCount,
      availableReportsCount: pExports.length,
      availableReports: pExports.slice(0, 6).map(e => ({
        exportId: e.exportId,
        format: e.format,
        filename: e.filename,
        createdAt: e.createdAt,
      })),
      sessionCount: pSessions.length,
      latestSessionId: latestSession?._id ? String(latestSession._id) : null,
    };
  });
};

/**
 * Strictly resolve client-owned non-deleted project IDs for project import (tenant isolation guard).
 */
export const resolveAuthorizedImportedProjects = async ({ clientId, projectIds = [] }) => {
  const uniqueIds = Array.from(new Set(
    (Array.isArray(projectIds) ? projectIds : [])
      .map(id => String(id || '').trim())
      .filter(id => mongoose.isValidObjectId(id))
  )).slice(0, 12);
  if (!uniqueIds.length) return [];
  return ResearchProject.find({
    _id: { $in: uniqueIds },
    clientId,
    deletedAt: null,
  }).lean();
};

/**
 * Suggest existing owned projects relevant to an objective or URL to avoid duplicate project creation.
 */
export const suggestProjectsForObjective = async ({
  clientId,
  objective = '',
  question = '',
  url = '',
  targetUrl = '',
}) => {
  const projects = await ResearchProject.find({ clientId, deletedAt: null })
    .sort({ lastActivityAt: -1, updatedAt: -1 })
    .limit(40)
    .lean();
  if (!projects.length) return [];

  const textQuery = String(objective || question || '').trim();
  const effectiveUrl = String(url || targetUrl || '').trim();
  const targetHost = effectiveUrl ? normalizeHost(effectiveUrl) : '';
  const urlMatch = textQuery.match(/https?:\/\/[^\s"'<>]+/i);
  const questionHost = urlMatch ? normalizeHost(urlMatch[0]) : '';
  const queryTerms = textQuery
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 3);

  const scored = [];
  for (const p of projects) {
    let score = 0;
    const pHost = normalizeHost(p.seedDomain || p.startUrl);
    if (targetHost && pHost && (pHost === targetHost || targetHost.endsWith(pHost))) score += 10;
    if (questionHost && pHost && (pHost === questionHost || questionHost.endsWith(pHost))) score += 10;
    const hay = `${p.title} ${p.objective} ${p.seedDomain}`.toLowerCase();
    for (const term of queryTerms) {
      if (hay.includes(term)) score += 2;
    }
    if (score > 0) {
      scored.push({
        _id: String(p._id),
        projectId: String(p._id),
        title: p.title,
        objective: p.objective,
        startUrl: p.startUrl,
        seedDomain: p.seedDomain,
        status: p.status,
        collectedDocumentsCount: p.stats?.collectedPages || 0,
        collectedPages: p.stats?.collectedPages || 0,
        score,
      });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 4);
};

/**
 * Compact metadata summary for imported projects (safe to inject in system prompt without bloating tokens).
 */
export const buildImportedProjectsSummary = async ({ clientId, projects: passedProjects = null, importedProjectIds = [] }) => {
  const projects = Array.isArray(passedProjects) && passedProjects.length > 0
    ? passedProjects
    : await resolveAuthorizedImportedProjects({ clientId, projectIds: importedProjectIds });
  if (!projects.length) return [];
  const ids = projects.map(p => p._id);

  const [docCounts, recentDocs, sessions] = await Promise.all([
    CollectedDocument.aggregate([
      { $match: { projectId: { $in: ids }, clientId } },
      { $group: { _id: '$projectId', count: { $sum: 1 } } },
    ]),
    CollectedDocument.find({ projectId: { $in: ids }, clientId })
      .sort({ executedAt: -1, createdAt: -1 })
      .select('projectId title finalUrl')
      .limit(30)
      .lean(),
    AgentSession.find({ projectId: { $in: ids }, clientId, archivedAt: null })
      .sort({ updatedAt: -1 })
      .select('projectId messages.role messages.structuredAnalysis.executiveSummary')
      .lean(),
  ]);

  const docCountMap = new Map(docCounts.map(d => [String(d._id), d.count]));
  const titlesByProject = new Map();
  for (const d of recentDocs) {
    const pid = String(d.projectId);
    if (!titlesByProject.has(pid)) titlesByProject.set(pid, []);
    const arr = titlesByProject.get(pid);
    if (arr.length < 5) arr.push(d.title || d.finalUrl || 'Document');
  }
  const summaryByProject = new Map();
  for (const s of sessions) {
    const pid = String(s.projectId);
    if (summaryByProject.has(pid)) continue;
    const assistant = (s.messages || []).filter(m => m.role === 'assistant');
    const last = assistant[assistant.length - 1];
    if (last?.structuredAnalysis?.executiveSummary) {
      summaryByProject.set(pid, String(last.structuredAnalysis.executiveSummary).slice(0, 320));
    }
  }

  return projects.map(p => ({
    projectId: String(p._id),
    title: p.title,
    objective: p.objective,
    startUrl: p.startUrl,
    seedDomain: p.seedDomain,
    targetRegion: p.targetRegion,
    status: p.status,
    category: deriveProjectCategory(p),
    collectedDocumentsCount: docCountMap.get(String(p._id)) ?? (p.stats?.collectedPages || 0),
    recentDocumentTitles: titlesByProject.get(String(p._id)) || [],
    latestFindingsSummary: summaryByProject.get(String(p._id)) || null,
  }));
};

/**
 * Bounded keyword/record retrieval across authorized imported projects (strictly scoped by clientId).
 */
export const searchImportedProjectsEvidence = async ({
  clientId,
  projectIds: passedProjectIds = [],
  importedProjectIds = [],
  query = '',
  limit = 12,
}) => {
  const resolvedIds = (Array.isArray(passedProjectIds) && passedProjectIds.length > 0) ? passedProjectIds : importedProjectIds;
  const projects = await resolveAuthorizedImportedProjects({ clientId, projectIds: resolvedIds });
  if (!projects.length) {
    return { projectsChecked: 0, matchCount: 0, matches: [], summary: 'No authorized imported projects provided.' };
  }
  const projectMap = new Map(projects.map(p => [String(p._id), p]));
  const projectIds = projects.map(p => p._id);
  const cap = Math.max(1, Math.min(25, Number(limit || 12)));

  const docs = await CollectedDocument.find({
    projectId: { $in: projectIds },
    clientId,
  })
    .select('projectId sourceUrl finalUrl domain documentType httpStatus title description plainText extractedText chunks wordCount extractedRecords executedAt createdAt')
    .sort({ executedAt: -1, createdAt: -1 })
    .limit(120)
    .lean();

  const rawTerms = String(query || '')
    .toLowerCase()
    .replace(/[^a-z0-9.\-_/\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2);

  const scored = docs.map((d) => {
    const bodyText = d.plainText || d.extractedText || (Array.isArray(d.chunks) ? d.chunks.map(c => c.content).join(' ') : '') || d.description || '';
    const titleL = String(d.title || '').toLowerCase();
    const textL = String(bodyText).toLowerCase();
    const recStr = JSON.stringify(d.extractedRecords || []).toLowerCase();
    let score = 0;
    for (const term of rawTerms) {
      if (titleL.includes(term)) score += 5;
      if (String(d.finalUrl || '').toLowerCase().includes(term)) score += 4;
      if (recStr.includes(term)) score += 4;
      if (textL.includes(term)) score += 2;
    }
    if (!rawTerms.length) score = 1;
    const excerpt = bodyText.slice(0, 550);
    return { doc: d, score, excerpt };
  })
    .filter(item => item.score > 0 || !rawTerms.length)
    .sort((a, b) => b.score - a.score)
    .slice(0, cap);

  const matches = scored.map(({ doc, score, excerpt }, idx) => {
    const proj = projectMap.get(String(doc.projectId));
    return {
      ref: `IMP-${idx + 1}`,
      documentId: String(doc._id),
      projectId: String(doc.projectId),
      projectTitle: proj?.title || 'Imported Project',
      url: doc.finalUrl || doc.sourceUrl,
      domain: doc.domain,
      title: doc.title || doc.finalUrl,
      section: `Imported: ${proj?.title || 'Project'}`,
      documentType: doc.documentType,
      httpStatus: doc.httpStatus,
      wordCount: doc.wordCount,
      extractedRecords: (doc.extractedRecords || []).slice(0, 8),
      excerpt: sanitizeUntrustedWebContent(doc.finalUrl || doc.sourceUrl || 'imported_doc', excerpt, 550),
      relevanceScore: score,
      collectedAt: doc.executedAt || doc.createdAt ? new Date(doc.executedAt || doc.createdAt).toISOString() : '',
    };
  });

  return {
    projectsChecked: projects.length,
    matchCount: matches.length,
    importedProjects: projects.map(p => ({ projectId: String(p._id), title: p.title, seedDomain: p.seedDomain })),
    totalIndexedDocs: docs.length,
    matches,
  };
};

/**
 * Cross-project comparison across 2+ owned projects (pricing, products, evidence coverage, technical signals).
 */
export const compareImportedProjects = async ({ clientId, projectIds = [] }) => {
  const projects = await resolveAuthorizedImportedProjects({ clientId, projectIds });
  if (projects.length < 2) {
    return {
      comparable: false,
      projectsFound: projects.length,
      message: 'Select or import at least 2 authorized projects to run cross-project comparison.',
    };
  }

  const ids = projects.map(p => p._id);
  const [docs, tasks, sessions] = await Promise.all([
    CollectedDocument.find({ projectId: { $in: ids }, clientId })
      .select('projectId finalUrl sourceUrl domain title contentSha256 changedFromPrevious extractedRecords wordCount executedAt')
      .lean(),
    TestingTask.find({ intelligenceProjectId: { $in: ids }, clientId })
      .select('intelligenceProjectId serviceType status targetUrl completedAt')
      .lean(),
    AgentSession.find({ projectId: { $in: ids }, clientId, archivedAt: null })
      .sort({ updatedAt: -1 })
      .select('projectId messages.role messages.structuredAnalysis.executiveSummary messages.structuredAnalysis.numericMetrics')
      .lean(),
  ]);

  const rows = [];
  const allProducts = [];
  const domainMatrix = new Map();

  for (const p of projects) {
    const pid = String(p._id);
    const pDocs = docs.filter(d => String(d.projectId) === pid);
    const pTasks = tasks.filter(t => String(t.intelligenceProjectId) === pid);
    const pSess = sessions.find(s => String(s.projectId) === pid);
    const assistant = (pSess?.messages || []).filter(m => m.role === 'assistant');
    const lastA = assistant[assistant.length - 1];
    const recordsCount = pDocs.reduce((acc, d) => acc + (d.extractedRecords?.length || 0), 0);

    for (const d of pDocs) {
      for (const r of d.extractedRecords || []) {
        allProducts.push({
          projectId: pid,
          projectTitle: p.title,
          name: r.name || r.title || d.title,
          price: r.price ?? null,
          currency: r.currency || '',
          availability: r.availability || '',
          url: r.url || d.finalUrl,
        });
      }
      const key = String(d.finalUrl || d.sourceUrl || '').toLowerCase();
      if (key) {
        if (!domainMatrix.has(key)) domainMatrix.set(key, []);
        domainMatrix.get(key).push({ projectId: pid, projectTitle: p.title, sha256: d.contentSha256, wordCount: d.wordCount, executedAt: d.executedAt });
      }
    }

    rows.push([
      p.title,
      p.seedDomain,
      p.targetRegion,
      String(pDocs.length),
      String(recordsCount),
      String(pTasks.length),
      pDocs.filter(d => d.changedFromPrevious).length > 0 ? 'Content changes detected' : 'Baseline/stable',
      lastA?.structuredAnalysis?.executiveSummary ? String(lastA.structuredAnalysis.executiveSummary).slice(0, 140) : (p.objective || '').slice(0, 140),
    ]);
  }

  const sharedUrlDeltas = [];
  for (const [url, snapshots] of domainMatrix.entries()) {
    if (snapshots.length >= 2) {
      const uniqueHashes = new Set(snapshots.map(s => s.sha256).filter(Boolean));
      sharedUrlDeltas.push({
        url,
        projectCount: snapshots.length,
        contentChangedAcrossProjects: uniqueHashes.size > 1,
        snapshots,
      });
    }
  }

  return {
    comparable: true,
    projectCount: projects.length,
    projectsCompared: projects.map(p => ({ projectId: String(p._id), title: p.title, seedDomain: p.seedDomain, status: p.status })),
    comparisonTable: {
      title: 'Cross-Project Intelligence Matrix',
      columns: ['Project', 'Domain', 'Region', 'Docs', 'Structured Items', 'Service Tasks', 'Change Signal', 'Summary'],
      rows,
    },
    extractedProductsSample: allProducts.slice(0, 30),
    sharedUrlDeltas,
  };
};

/**
 * Category B free retrieval of client-owned performance_testing, accessibility_testing,
 * and localization_testing results (includes both project-linked AND standalone client tasks).
 */
export const getTechnicalServiceResultsForClient = async ({
  clientId,
  projectIds = [],
  serviceType = null,
  serviceTypes = ['performance_testing', 'accessibility_testing', 'localization_testing'],
  url = '',
  targetUrl = '',
  limit = 12,
}) => {
  const allowed = ['performance_testing', 'accessibility_testing', 'localization_testing'];
  const incomingList = serviceType && serviceType !== 'all'
    ? [serviceType]
    : (Array.isArray(serviceTypes) ? serviceTypes : [serviceTypes]);
  const requestedTypes = incomingList.filter(s => allowed.includes(s));
  const finalTypes = requestedTypes.length ? requestedTypes : allowed;
  const cap = Math.max(1, Math.min(25, Number(limit || 12)));
  const urlFilter = String(url || targetUrl || '').trim();

  const query = {
    clientId,
    serviceType: { $in: finalTypes },
    status: { $in: ['completed', 'settled', 'failed'] },
  };
  const validProjIds = (Array.isArray(projectIds) ? projectIds : []).filter(id => mongoose.isValidObjectId(String(id)));
  if (urlFilter) {
    query.targetUrl = { $regex: urlFilter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  }

  const tasks = await TestingTask.find(query).sort({ createdAt: -1 }).limit(cap).lean();
  const taskIds = tasks.map(t => t._id);
  const results = taskIds.length
    ? await TaskResult.find({ taskId: { $in: taskIds }, clientId }).lean()
    : [];
  const resultByTask = new Map(results.map(r => [String(r.taskId), r]));

  const performance = [];
  const accessibility = [];
  const localization = [];

  const items = tasks.map((t) => {
    const res = resultByTask.get(String(t._id)) || null;
    const execs = Array.isArray(res?.resultData?.executions) ? res.resultData.executions : [];
    const firstExec = execs[0] || {};
    const serviceEvidence = firstExec?.serviceEvidence || res?.resultData?.serviceEvidence || null;
    const isLinkedProject = validProjIds.some(pid => String(pid) === String(t.intelligenceProjectId));
    const collectedAt = res?.executedAt || res?.completedAt || t.updatedAt || t.createdAt;

    if (t.serviceType === 'performance_testing') {
      const pm = res?.performanceMetrics || serviceEvidence || {};
      performance.push({
        taskId: String(t._id),
        targetUrl: t.targetUrl,
        region: res?.observedExitCountry || t.targetRegion,
        collectedAt,
        metrics: {
          averageLatencyMs: pm.averageLatencyMs ?? res?.latencyMs ?? firstExec?.latencyMs ?? null,
          p95LatencyMs: pm.p95LatencyMs ?? null,
          averageTtfbMs: pm.averageTtfbMs ?? null,
          throughputBytesPerSec: pm.throughputBytesPerSec ?? null,
          successRate: pm.successRate ?? res?.successRate ?? null,
        },
      });
    } else if (t.serviceType === 'accessibility_testing') {
      const aa = res?.accessibilityAudit || serviceEvidence || {};
      accessibility.push({
        taskId: String(t._id),
        targetUrl: t.targetUrl,
        region: res?.observedExitCountry || t.targetRegion,
        collectedAt,
        summary: {
          issues: Array.isArray(aa.issues) ? aa.issues : [],
          imagesMissingAlt: aa.imagesMissingAlt ?? 0,
          unlabeledFormFields: aa.unlabeledFormFields ?? 0,
          hasLangAttribute: aa.hasLangAttribute ?? null,
          hasMainLandmark: aa.hasMainLandmark ?? null,
          hasViewportMeta: aa.hasViewportMeta ?? null,
        },
      });
    } else if (t.serviceType === 'localization_testing') {
      const la = res?.localizationAudit || serviceEvidence || {};
      localization.push({
        taskId: String(t._id),
        targetUrl: t.targetUrl,
        region: res?.observedExitCountry || t.targetRegion,
        collectedAt,
        summary: {
          htmlLanguages: Array.isArray(la.htmlLanguages) ? la.htmlLanguages : [],
          contentLanguages: Array.isArray(la.contentLanguages) ? la.contentLanguages : [],
          hreflangCount: la.hreflangCount ?? 0,
          textDirection: la.textDirection || null,
          localeMatch: la.localeMatch ?? null,
        },
      });
    }

    return {
      taskId: String(t._id),
      serviceType: t.serviceType,
      targetUrl: t.targetUrl,
      targetRegion: t.targetRegion,
      observedExitCountry: res?.observedExitCountry || null,
      observedExitCountryCode: res?.observedExitCountryCode || null,
      observedConnectionClass: res?.observedConnectionClass || 'unknown',
      observedNetworkType: res?.observedNetworkType || 'unknown',
      observedExternalVpn: Boolean(res?.observedExternalVpn),
      status: t.status,
      success: res?.executionSuccess ?? res?.success ?? null,
      latencyMs: res?.latencyMs ?? firstExec?.latencyMs ?? null,
      successRate: res?.successRate ?? null,
      statusCode: res?.statusCode ?? firstExec?.statusCode ?? null,
      executionsCount: execs.length || (t.executionLimit || 1),
      serviceEvidence,
      projectId: t.intelligenceProjectId ? String(t.intelligenceProjectId) : null,
      linkedToActiveScope: isLinkedProject,
      completedAt: collectedAt,
    };
  });

  return {
    totalFound: items.length,
    totalCount: items.length,
    serviceTypesQueried: finalTypes,
    performance,
    accessibility,
    localization,
    results: items,
  };
};
