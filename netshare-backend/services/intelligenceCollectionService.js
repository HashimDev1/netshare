import crypto from 'node:crypto';
import mongoose from 'mongoose';
import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import AgentSession from '../models/AgentSession.js';
import TestingTask from '../models/TestingTask.js';
import RoutingSession from '../models/RoutingSession.js';
import TaskResult from '../models/TaskResult.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { deductCredits, refundCredits, canAfford, isCreditDeductionEnabled } from './walletService.js';
import { estimateTaskPrice } from './pricingService.js';
import { resolveSupportedCountry } from './geoIpService.js';
import { ensureRegionAvailable } from './regionAvailabilityService.js';
import { resolveExecutionRegionAndSource } from './unifiedExecutionService.js';
import { enqueueTask } from './taskQueueService.js';
import { PUBLIC_DATA_FETCH } from './publicDataFetchService.js';
import {
  BROWSER_PAGE_INSPECT,
  BROWSER_PAGE_INSPECT_DEFAULTS,
  isBrowserPageInspectAvailable,
  validateBrowserPageInspectTarget,
} from './browserPageInspectService.js';
import { SSL_CERTIFICATE_CHECK, validateSslCheckTarget } from './sslCheckService.js';
import { INTELLIGENCE_DOCUMENT_FETCH } from './intelligenceDocumentFetchService.js';
import config from '../config/env.js';
import { readDocumentArtifact } from './documentArtifactService.js';
import { getIntelligenceObjectStore } from './storageAdapterService.js';
import { extractCollectedDocument, inferObjectiveType, prioritizeLinksForObjective } from './intelligenceExtractionService.js';
import {
  canonicalizeUrl,
  categorizeDiscoveredLink,
  isDomainAllowed,
  isUrlAllowedByRobots,
  matchesExcludedPattern,
  normalizeDomainRule,
  parseRobotsTxt,
  parseSitemapUrls,
  validatePublicCollectionUrl,
} from './intelligenceUrlService.js';
import { notifyAndPush, emitUserEvent } from './notificationService.js';
import logger from '../lib/logger.js';

export const COLLECTION_LIMITS = Object.freeze({
  minPages: 1,
  maxPages: 100,
  minDepth: 0,
  maxDepth: 10,
  defaultMaxPages: 10,
  defaultCrawlDepth: 2,
  minBytes: 1024,
  maxBytes: 4 * 1024 * 1024,
  maxBudgetCredits: 100000,
  maxFrontierItemsPerProject: 400,
  maxExcludedPatterns: 30,
  maxAllowedDomains: 15,
  maxSeedUrls: 25,
  freshnessWindowMs: 24 * 60 * 60 * 1000,
  /** Pages of one project that the cloud reads at the same time. A phone reads one at a time. */
  cloudSlotsPerProject: 3,
});

const fail = (message, status = 400, code = 'INVALID_INTELLIGENCE_PROJECT') =>
  Object.assign(new Error(message), { status, statusCode: status, code, isOperational: true });

export const pickCollectionServiceType = ({ url, category, maxPageBytes = 1048576, preferDocumentFetch = false }) => {
  const lower = String(url || '').toLowerCase();
  const isHttp = lower.startsWith('http://');
  const needsExtendedFormat =
    preferDocumentFetch ||
    isHttp ||
    Number(maxPageBytes) > 1024 * 1024 ||
    ['pdf', 'download', 'document'].includes(category) ||
    /\.(?:pdf|csv|md|markdown)(?:[?#]|$)/i.test(lower);
  return needsExtendedFormat ? INTELLIGENCE_DOCUMENT_FETCH : PUBLIC_DATA_FETCH;
};

export const recomputeProjectStats = async (projectId, session = null) => {
  const q = CrawlFrontierItem.aggregate([
    { $match: { projectId: new mongoose.Types.ObjectId(projectId), isRobotsFile: { $ne: true }, isSitemapFile: { $ne: true } } },
    { $group: { _id: '$status', count: { $sum: 1 }, bytes: { $sum: { $ifNull: ['$responseSizeBytes', 0] } } } },
  ]);
  if (session) q.session(session);
  const grouped = await q;
  const counts = Object.fromEntries(grouped.map(g => [g._id, g.count]));
  const totalBytes = grouped.reduce((acc, g) => acc + (g.bytes || 0), 0);
  const discoveredLinks = grouped.reduce((acc, g) => acc + (g.count || 0), 0);
  const selectedLinks = await CrawlFrontierItem.countDocuments({
    projectId,
    isRobotsFile: { $ne: true },
    isSitemapFile: { $ne: true },
    selected: true,
  }).session(session);
  const reusedPages = await CollectedDocument.countDocuments({
    projectId,
    collectionSource: 'CACHE_REUSE',
  }).session(session);

  const stats = {
    discoveredLinks,
    selectedLinks,
    queuedPages: (counts.queued || 0) + (counts.collecting || 0),
    collectedPages: counts.collected || 0,
    failedPages: counts.failed || 0,
    skippedPages: counts.skipped || 0,
    blockedPages: counts.blocked || 0,
    reusedPages,
    totalBytes,
  };

  await ResearchProject.updateOne(
    { _id: projectId },
    {
      $set: {
        'stats.discoveredLinks': stats.discoveredLinks,
        'stats.selectedLinks': stats.selectedLinks,
        'stats.queuedPages': stats.queuedPages,
        'stats.collectedPages': stats.collectedPages,
        'stats.failedPages': stats.failedPages,
        'stats.skippedPages': stats.skippedPages,
        'stats.blockedPages': stats.blockedPages,
        'stats.reusedPages': stats.reusedPages,
        'stats.totalBytes': stats.totalBytes,
      },
    },
    { session }
  );
  return stats;
};

export const createResearchProject = async ({ clientId, body }) => {
  const title = String(body?.title || '').trim();
  const objective = String(body?.objective || '').trim();
  if (!title || title.length < 3 || title.length > 180) {
    throw fail('Project title must be between 3 and 180 characters.');
  }
  if (!objective || objective.length < 10 || objective.length > 2500) {
    throw fail('Research objective must be between 10 and 2500 characters.');
  }

  const rawSeedsInput = [
    ...(Array.isArray(body?.seedUrls)
      ? body.seedUrls
      : (typeof body?.seedUrls === 'string' ? body.seedUrls.split(/[\r\n,]+/) : [])),
    ...(body?.startUrl ? [body.startUrl] : []),
  ]
    .map(u => String(u || '').trim())
    .filter(Boolean);

  if (rawSeedsInput.length === 0) {
    throw fail('At least one valid public starting URL is required.', 400, 'SECURITY_REJECTED');
  }
  if (rawSeedsInput.length > COLLECTION_LIMITS.maxSeedUrls) {
    throw fail(`No more than ${COLLECTION_LIMITS.maxSeedUrls} starting URLs may be supplied per project.`);
  }

  const validatedSeeds = [];
  const seenSeedCanon = new Set();
  for (const rawSeed of rawSeedsInput) {
    const check = await validatePublicCollectionUrl(rawSeed, { allowHttp: true });
    if (!check.valid) {
      throw fail(check.reason || `Invalid or unsafe starting URL: ${rawSeed}`, 400, 'SECURITY_REJECTED');
    }
    if (!seenSeedCanon.has(check.canonicalUrl)) {
      seenSeedCanon.add(check.canonicalUrl);
      validatedSeeds.push(check);
    }
  }
  const urlCheck = validatedSeeds[0];

  const rawRegionInput = String(body?.targetRegion || '').trim();
  const executionMode = ['auto', 'cloud', 'node'].includes(String(body?.executionMode || 'auto').trim().toLowerCase())
    ? String(body?.executionMode || 'auto').trim().toLowerCase()
    : 'auto';
  let regionName = 'Cloud';
  if (rawRegionInput && rawRegionInput.toLowerCase() !== 'cloud') {
    const country = resolveSupportedCountry(rawRegionInput);
    if (!country) throw fail('A supported execution region is required.');
    regionName = country.countryName;
  } else if (!rawRegionInput && (!config.hybrid?.cloudExecutionEnabled || executionMode === 'node')) {
    const fallbackCountry = resolveSupportedCountry('Pakistan');
    if (!fallbackCountry) throw fail('A supported execution region is required.');
    regionName = fallbackCountry.countryName;
  }

  const researchMode = ['single_page', 'multi_url', 'objective_research'].includes(body?.researchMode)
    ? body.researchMode
    : (validatedSeeds.length > 1 ? 'multi_url' : 'objective_research');

  const collectionMode = body?.collectionMode === 'automatic' ? 'automatic' : 'controlled';
  const defaultMaxPages = researchMode === 'single_page'
    ? 1
    : (researchMode === 'multi_url' ? validatedSeeds.length : COLLECTION_LIMITS.defaultMaxPages);
  const defaultCrawlDepth = researchMode === 'objective_research' ? COLLECTION_LIMITS.defaultCrawlDepth : 0;

  let maxPages = body?.maxPages != null && body.maxPages !== ''
    ? Number.parseInt(body.maxPages, 10)
    : defaultMaxPages;
  let crawlDepth = body?.crawlDepth != null && body.crawlDepth !== ''
    ? Number.parseInt(body.crawlDepth, 10)
    : defaultCrawlDepth;
  if (researchMode === 'single_page') {
    crawlDepth = 0;
    if (body?.maxPages == null) maxPages = 1;
  }

  const maxPageBytes = Number.isInteger(body?.maxPageBytes) ? body.maxPageBytes : Number.parseInt(body?.maxPageBytes ?? (1024 * 1024), 10);
  const maxCreditBudget = Number(body?.maxCreditBudget ?? 200);
  const freqRaw = body?.collectionFrequencyMinutes;
  const collectionFrequencyMinutes = freqRaw == null || freqRaw === ''
    ? null
    : Number.parseInt(freqRaw, 10);

  if (!Number.isInteger(maxPages) || maxPages < COLLECTION_LIMITS.minPages || maxPages > COLLECTION_LIMITS.maxPages) {
    throw fail(`maxPages must be an integer between ${COLLECTION_LIMITS.minPages} and ${COLLECTION_LIMITS.maxPages}.`);
  }
  if (!Number.isInteger(crawlDepth) || crawlDepth < COLLECTION_LIMITS.minDepth || crawlDepth > COLLECTION_LIMITS.maxDepth) {
    throw fail(`crawlDepth must be an integer between ${COLLECTION_LIMITS.minDepth} and ${COLLECTION_LIMITS.maxDepth}.`);
  }
  if (!Number.isInteger(maxPageBytes) || maxPageBytes < COLLECTION_LIMITS.minBytes || maxPageBytes > COLLECTION_LIMITS.maxBytes) {
    throw fail(`maxPageBytes must be between ${COLLECTION_LIMITS.minBytes} and ${COLLECTION_LIMITS.maxBytes} bytes.`);
  }
  if (!Number.isFinite(maxCreditBudget) || maxCreditBudget < 0 || maxCreditBudget > COLLECTION_LIMITS.maxBudgetCredits) {
    throw fail(`maxCreditBudget must be between 0 and ${COLLECTION_LIMITS.maxBudgetCredits} credits.`);
  }
  if (collectionFrequencyMinutes != null && (!Number.isInteger(collectionFrequencyMinutes) || collectionFrequencyMinutes < 15 || collectionFrequencyMinutes > 10080)) {
    throw fail('collectionFrequencyMinutes must be between 15 and 10080 minutes.');
  }

  const allowedDomains = [...new Set(
    [
      ...validatedSeeds.map(s => s.domain),
      ...(Array.isArray(body?.allowedDomains) ? body.allowedDomains : String(body?.allowedDomains || '').split(','))
        .map(normalizeDomainRule)
        .filter(Boolean),
    ]
  )].slice(0, COLLECTION_LIMITS.maxAllowedDomains);

  const excludedPatterns = (Array.isArray(body?.excludedPatterns)
    ? body.excludedPatterns
    : String(body?.excludedPatterns || '').split('\n'))
    .map(p => String(p || '').trim())
    .filter(Boolean)
    .slice(0, COLLECTION_LIMITS.maxExcludedPatterns);

  const requestedInfo = (Array.isArray(body?.requestedInfo)
    ? body.requestedInfo
    : String(body?.requestedInfo || '').split(','))
    .map(x => String(x || '').trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 12);

  const objectiveType = ['general', 'ecommerce', 'documentation', 'company', 'news_article', 'custom'].includes(body?.objectiveType)
    ? body.objectiveType
    : inferObjectiveType({
        objective,
        projectCategory: body?.category || 'general',
        finalUrl: urlCheck.url,
        title,
      });

  const perPageQuote = await estimateTaskPrice({
    targetRegion: regionName,
    executionLimit: 1,
    executionMode: regionName === 'Cloud' || executionMode === 'cloud' ? 'cloud' : executionMode,
  });
  const perPageCredits = Math.max(1, Number(perPageQuote?.quote?.totalCredits ?? 8));

  const project = await runTransaction(async (session) => {
    const [created] = await ResearchProject.create([{
      clientId,
      title,
      objective,
      startUrl: urlCheck.url,
      canonicalStartUrl: urlCheck.canonicalUrl,
      seedDomain: urlCheck.domain,
      seedUrls: validatedSeeds.map(s => s.canonicalUrl),
      allowedDomains,
      excludedPatterns,
      targetRegion: regionName,
      executionMode,
      collectionMode,
      researchMode,
      objectiveType,
      requestedInfo,
      category: ['general', 'competitor_intelligence', 'market_pricing', 'security_audit', 'technical_diagnostics', 'content_monitoring'].includes(body?.category)
        ? body.category
        : 'general',
      maxPages,
      crawlDepth,
      maxPageBytes,
      allowPdfDocuments: body?.allowPdfDocuments !== false,
      reuseCachedDocuments: body?.reuseCachedDocuments !== false,
      maxCreditBudget,
      collectionFrequencyMinutes,
      nextScheduledRunAt: collectionFrequencyMinutes ? new Date(Date.now() + collectionFrequencyMinutes * 60000) : null,
      status: 'draft',
      autoApprovePolicy: {
        enabled: body?.autoApproveEnabled === true,
        spendingLimitCredits: Math.max(0, Math.min(maxCreditBudget, Number(body?.autoApproveSpendingLimit ?? 50))),
        largeSpendThresholdCredits: Math.max(10, Math.min(maxCreditBudget || 100, Number(body?.largeSpendThresholdCredits ?? 100))),
        updatedAt: body?.autoApproveEnabled ? new Date() : null,
      },
    }], { session });

    const robotsUrl = new URL('/robots.txt', urlCheck.url).toString();
    const seedItems = validatedSeeds.map((seed, idx) => ({
      projectId: created._id,
      clientId,
      url: seed.url,
      canonicalUrl: seed.canonicalUrl,
      domain: seed.domain,
      title: validatedSeeds.length > 1 ? `${title} (${idx + 1})` : title,
      category: categorizeDiscoveredLink(seed.url, title, {
        seedDomain: urlCheck.domain,
        allowedDomains,
      }),
      depth: 0,
      selected: true,
      isRobotsFile: false,
      relevanceScore: 100 - idx,
      linkPurpose: 'seed_target',
      relevanceReason: 'Client starting URL',
      status: 'selected',
      estimatedCredits: perPageCredits,
    }));

    const optionalSitemap = (researchMode === 'objective_research' && body?.discoverSitemap === true && crawlDepth >= 1)
      ? [{
          projectId: created._id,
          clientId,
          url: new URL('/sitemap.xml', urlCheck.url).toString(),
          canonicalUrl: new URL('/sitemap.xml', urlCheck.url).toString(),
          domain: urlCheck.domain,
          title: `sitemap.xml (${urlCheck.domain})`,
          category: 'document',
          depth: 0,
          selected: true,
          isRobotsFile: false,
          isSitemapFile: true,
          relevanceScore: 95,
          linkPurpose: 'sitemap',
          relevanceReason: 'XML sitemap link discovery',
          status: 'selected',
          estimatedCredits: perPageCredits,
        }]
      : [];

    await CrawlFrontierItem.create([
      {
        projectId: created._id,
        clientId,
        url: robotsUrl,
        canonicalUrl: robotsUrl,
        domain: urlCheck.domain,
        title: `robots.txt (${urlCheck.domain})`,
        category: 'document',
        depth: 0,
        selected: true,
        isRobotsFile: true,
        status: 'selected',
        estimatedCredits: perPageCredits,
      },
      ...optionalSitemap,
      ...seedItems,
    ], { session, ordered: true });

    await recomputeProjectStats(created._id, session);
    return created;
  });

  return {
    project: await ResearchProject.findById(project._id),
    perPageEstimatedCredits: perPageCredits,
  };
};

/**
 * Atomically checks project/wallet budgets, reuses fresh historical documents if allowed,
 * reserves credits via existing WalletService, and enqueues real TestingTask jobs.
 */
export const queueAndDispatchFrontierItems = async ({
  projectId,
  clientId,
  frontierItemIds = null,
  approvalId = null,
  respectPerOriginDelay = false,
  preferDocumentFetch = false,
  forceRefresh = false,
}) => {
  const project = await ResearchProject.findOne({ _id: projectId, clientId, deletedAt: null });
  if (!project) throw fail('Research project not found.', 404, 'PROJECT_NOT_FOUND');

  const resolvedExec = await resolveExecutionRegionAndSource({
    targetRegion: project.targetRegion || 'Cloud',
    executionMode: project.executionMode || 'auto',
    serviceType: PUBLIC_DATA_FETCH,
  });

  const priceRes = await estimateTaskPrice({
    targetRegion: resolvedExec.targetRegion,
    executionLimit: 1,
    executionMode: resolvedExec.executionSource,
  });
  const unitCost = Math.max(1, Number(priceRes?.quote?.totalCredits ?? 8));
  const pricingVersion = priceRes?.quote?.version || 'rule-v1';

  const query = {
    projectId: project._id,
    status: { $in: ['discovered', 'selected'] },
  };
  if (Array.isArray(frontierItemIds) && frontierItemIds.length > 0) {
    query._id = { $in: frontierItemIds };
  } else {
    query.selected = true;
  }

  let candidates = await CrawlFrontierItem.find(query).sort({ isRobotsFile: -1, isSitemapFile: -1, relevanceScore: -1, depth: 1, createdAt: 1 });
  if (candidates.length === 0) {
    return { dispatchedTasks: [], reusedCount: 0, skippedCount: 0, unitCost };
  }

  const remainingPageCap = Math.max(0, project.maxPages - project.stats.collectedPages - project.stats.queuedPages);
  const nonRobotCandidates = [];
  const robotCandidates = [];
  for (const item of candidates) {
    if (item.isRobotsFile || item.isSitemapFile) robotCandidates.push(item);
    else nonRobotCandidates.push(item);
  }
  candidates = [...robotCandidates, ...nonRobotCandidates.slice(0, remainingPageCap)];

  // Cloud pages are spaced out when they are sent, so they don't have to wait here.
  if (respectPerOriginDelay && project.targetRegion !== 'Cloud' && project.robotsPolicy?.crawlDelayMs) {
    const delayMs = project.robotsPolicy.crawlDelayMs;
    const now = Date.now();
    const originEntries = Array.isArray(project.lastOriginRequestAt) ? project.lastOriginRequestAt : [];
    candidates = candidates.filter(item => {
      if (item.isRobotsFile) return true;
      const entry = originEntries.find(e => e.domain === item.domain);
      return !entry?.at || (now - new Date(entry.at).getTime() >= delayMs);
    });
    if (candidates.length === 0) {
      return { dispatchedTasks: [], reusedCount: 0, skippedCount: 0, unitCost, deferredForPoliteness: true };
    }
  }

  const reusedDocs = [];
  const skippedItems = [];
  const tasksToEnqueue = [];

  await runTransaction(async (session) => {
    const lockedProject = await ResearchProject.findOne({ _id: project._id, clientId, deletedAt: null }).session(session);
    if (!lockedProject) throw fail('Research project not found.', 404, 'PROJECT_NOT_FOUND');
    const wallet = await Wallet.findOne({ userId: clientId }).session(session);
    if (!wallet) throw fail('Wallet not found.', 404, 'WALLET_NOT_FOUND');

    let remainingBudget = Math.max(0, lockedProject.maxCreditBudget - lockedProject.spentCredits - lockedProject.reservedCredits);
    let remainingWallet = isCreditDeductionEnabled() ? wallet.balance : Infinity;
    let regionChecked = false;
    // Counted again here, because pages that finish at the same moment each ask for the next ones.
    let remainingPages = lockedProject.maxPages - lockedProject.stats.collectedPages - lockedProject.stats.queuedPages;

    for (const candidate of candidates) {
      if (!candidate.isRobotsFile && !candidate.isSitemapFile && remainingPages <= 0) break;
      const item = await CrawlFrontierItem.findOne({
        _id: candidate._id,
        projectId: lockedProject._id,
        status: { $in: ['discovered', 'selected'] },
      }).session(session);
      if (!item) continue;

      if (!item.isRobotsFile && !isUrlAllowedByRobots(lockedProject.robotsPolicy, item.url)) {
        item.robotsAllowed = false;
        item.status = 'blocked';
        item.skipReason = 'Disallowed by site robots.txt directive';
        await item.save({ session });
        skippedItems.push(item);
        continue;
      }

      const excludedMatch = matchesExcludedPattern(item.url, lockedProject.excludedPatterns);
      if (!item.isRobotsFile && excludedMatch) {
        item.status = 'skipped';
        item.skipReason = `Matched excluded pattern '${excludedMatch}'`;
        await item.save({ session });
        skippedItems.push(item);
        continue;
      }

      if (!item.isRobotsFile && item.depth > lockedProject.crawlDepth) {
        item.status = 'skipped';
        item.skipReason = `Exceeds configured crawl depth (${lockedProject.crawlDepth})`;
        await item.save({ session });
        skippedItems.push(item);
        continue;
      }

      // Reusable collection deduplication across prior completed snapshots
      if (!forceRefresh && !item.isRobotsFile && lockedProject.reuseCachedDocuments) {
        const cached = await CollectedDocument.findOne({
          clientId,
          canonicalUrl: item.canonicalUrl,
          extractionStatus: { $in: ['extracted', 'limited'] },
          freshUntil: { $gt: new Date() },
        }).sort({ executedAt: -1 }).session(session);

        if (cached && String(cached.projectId) !== String(lockedProject._id)) {
          const [cloned] = await CollectedDocument.create([{
            projectId: lockedProject._id,
            clientId,
            frontierItemId: item._id,
            taskId: cached.taskId,
            sourceUrl: cached.sourceUrl,
            finalUrl: cached.finalUrl,
            canonicalUrl: cached.canonicalUrl,
            domain: cached.domain,
            documentType: cached.documentType,
            contentType: cached.contentType,
            httpStatus: cached.httpStatus,
            responseSizeBytes: cached.responseSizeBytes,
            contentSha256: cached.contentSha256,
            rawStorageKey: cached.rawStorageKey,
            title: cached.title,
            description: cached.description,
            author: cached.author,
            publishedAt: cached.publishedAt,
            siteName: cached.siteName,
            language: cached.language,
            headings: cached.headings,
            paragraphs: cached.paragraphs,
            blocks: cached.blocks,
            links: cached.links,
            tables: cached.tables,
            images: cached.images,
            extractedRecords: cached.extractedRecords,
            plainText: cached.plainText,
            wordCount: cached.wordCount,
            pageCount: cached.pageCount,
            csvHeaders: cached.csvHeaders,
            csvRowCount: cached.csvRowCount,
            extractionStatus: cached.extractionStatus,
            extractionNote: `Reused fresh snapshot collected at ${new Date(cached.executedAt).toISOString()} without duplicate billing.`,
            assignedNodeId: cached.assignedNodeId,
            nodeExecutionStatus: cached.nodeExecutionStatus,
            observedExitCountry: cached.observedExitCountry,
            observedExitCountryCode: cached.observedExitCountryCode,
            collectionSource: 'CACHE_REUSE',
            reusedFromDocumentId: cached._id,
            executedAt: cached.executedAt,
            freshUntil: cached.freshUntil,
          }], { session });

          item.status = 'collected';
          item.collectedDocumentId = cloned._id;
          item.creditCost = 0;
          item.httpStatus = cloned.httpStatus;
          item.contentType = cloned.contentType;
          item.responseSizeBytes = cloned.responseSizeBytes;
          item.collectedAt = new Date();
          await item.save({ session });
          reusedDocs.push(cloned);
          remainingPages -= 1;
          continue;
        }
      }

      if (remainingBudget < unitCost) {
        if (lockedProject.collectionMode === 'automatic') {
          await CrawlFrontierItem.updateMany(
            { projectId: lockedProject._id, isRobotsFile: { $ne: true }, status: 'selected' },
            { $set: { status: 'skipped', skipReason: `Project credit budget (${lockedProject.maxCreditBudget} credits) exhausted` } },
            { session }
          );
          break;
        }
        item.status = 'skipped';
        item.skipReason = `Project credit budget (${lockedProject.maxCreditBudget} credits) exhausted`;
        await item.save({ session });
        skippedItems.push(item);
        continue;
      }
      if (remainingWallet < unitCost) {
        throw fail(`Insufficient wallet balance (${remainingWallet} credits) to reserve collection task (${unitCost} credits).`, 400, 'INSUFFICIENT_CREDITS');
      }

      const urlCheck = await validatePublicCollectionUrl(item.url, { allowHttp: true });
      if (!urlCheck.valid) {
        item.status = 'blocked';
        item.failureReason = `SSRF / security validation rejected target: ${urlCheck.reason}`;
        await item.save({ session });
        skippedItems.push(item);
        continue;
      }

      const serviceType = item.isRobotsFile
        ? (item.url.startsWith('https://') ? PUBLIC_DATA_FETCH : INTELLIGENCE_DOCUMENT_FETCH)
        : pickCollectionServiceType({
            url: item.url,
            category: item.category,
            maxPageBytes: lockedProject.maxPageBytes,
            preferDocumentFetch: Boolean(item.preferDocumentFetch || preferDocumentFetch),
          });

      if (!regionChecked) {
        regionChecked = true;
      }

      const taskId = new mongoose.Types.ObjectId();
      await deductCredits({
        userId: clientId,
        taskId,
        amount: unitCost,
        description: `NetShare Intelligence collection: ${item.url}`,
        idempotencyKey: `task-submission:${taskId}`,
        category: 'task_charge',
        session,
      });

      const [task] = await TestingTask.create([{
        _id: taskId,
        clientId,
        targetUrl: item.url,
        method: 'GET',
        serviceType,
        targetRegion: resolvedExec.targetRegion,
        executionSource: resolvedExec.executionSource,
        requestedExecutionMode: lockedProject.executionMode || 'auto',
        executionLimit: 1,
        maxPageBytes: lockedProject.maxPageBytes,
        estimatedCost: unitCost,
        pricingSnapshot: { version: pricingVersion, unitCost, projectId: String(lockedProject._id) },
        intelligenceProjectId: lockedProject._id,
        intelligenceFrontierItemId: item._id,
        intelligenceRunCost: unitCost,
        status: 'pending',
      }], { session });

      if (!item.isRobotsFile && !item.isSitemapFile) remainingPages -= 1;
      remainingBudget -= unitCost;
      remainingWallet -= unitCost;
      lockedProject.reservedCredits += unitCost;
      if (!Array.isArray(lockedProject.lastOriginRequestAt)) lockedProject.lastOriginRequestAt = [];
      const existingOriginIdx = lockedProject.lastOriginRequestAt.findIndex(e => e.domain === item.domain);
      if (existingOriginIdx >= 0) lockedProject.lastOriginRequestAt[existingOriginIdx].at = new Date(Math.max(Date.now(), new Date(lockedProject.lastOriginRequestAt[existingOriginIdx].at).getTime()));
      else lockedProject.lastOriginRequestAt.push({ domain: item.domain, at: new Date() });

      item.selected = true;
      item.status = 'queued';
      item.taskId = task._id;
      item.approvalId = approvalId || item.approvalId;
      item.dispatchedToQueueAt = null;
      item.estimatedCredits = unitCost;
      item.attempts += 1;
      await item.save({ session });

      tasksToEnqueue.push(task);
    }

    if (tasksToEnqueue.length > 0 || reusedDocs.length > 0) {
      lockedProject.status = tasksToEnqueue.length > 0 ? 'collecting' : (lockedProject.collectionMode === 'controlled' ? 'awaiting_selection' : 'collecting');
      lockedProject.lastCollectionAt = new Date();
    }
    await lockedProject.save({ session });
    await recomputeProjectStats(lockedProject._id, session);
  });

  if (tasksToEnqueue.length > 0) {
    await dispatchPendingIntelligenceTasks(project._id, { respectPerOriginDelay });
  } else if (reusedDocs.length > 0 || skippedItems.length > 0) {
    await checkProjectCompletionStatus(project._id);
  }

  emitUserEvent(String(clientId), 'intelligence:updated', { projectId: String(projectId) });
  return {
    dispatchedTasks: tasksToEnqueue.map(t => ({ _id: t._id, targetUrl: t.targetUrl, serviceType: t.serviceType, estimatedCost: t.estimatedCost })),
    reusedCount: reusedDocs.length,
    skippedCount: skippedItems.length,
    unitCost,
  };
};

/** Free phones in the project's country, so that one phone never gets two collection tasks at once. */
const freePhoneSlots = async (project, staleThreshold) => {
  let regionSlotCap = 1;
  try {
    const regionAvail = await ensureRegionAvailable(project.targetRegion);
    regionSlotCap = Math.max(1, Math.min(3, Number(regionAvail?.eligibleNodes || regionAvail?.onlineNodes || 1)));
  } catch {
    regionSlotCap = 1;
  }

  const regionProjectIds = await ResearchProject.find({
    targetRegion: project.targetRegion,
    deletedAt: null,
  }).distinct('_id');

  const regionNodeIds = await NodeDevice.find({
    status: 'active',
    egressVerified: true,
    $or: [{ egressCountryName: project.targetRegion }, { region: project.targetRegion }],
  }).distinct('_id');

  const [inFlightTasksCount, pendingDispatchedCount, activeRoutesCount] = await Promise.all([
    // A pending task still waits here for its turn. Counting it as busy would stop the project for good.
    TestingTask.countDocuments({
      intelligenceProjectId: { $ne: null },
      targetRegion: project.targetRegion,
      status: { $in: ['assigned', 'running'] },
    }),
    CrawlFrontierItem.countDocuments({
      projectId: { $in: regionProjectIds },
      dispatchedToQueueAt: { $ne: null, $gt: staleThreshold },
      status: { $in: ['queued', 'collecting'] },
    }),
    regionNodeIds.length > 0
      ? RoutingSession.countDocuments({
          nodeId: { $in: regionNodeIds },
          status: { $in: ['created', 'negotiating', 'active'] },
        })
      : Promise.resolve(0),
  ]);

  return Math.max(0, regionSlotCap - Math.max(inFlightTasksCount, pendingDispatchedCount, activeRoutesCount));
};

/**
 * Dispatches queued frontier tasks cleanly in robots-first order while respecting
 * per-region Android VPN node slot capacity (preventing single-node VPN task collisions).
 */
export const dispatchPendingIntelligenceTasks = async (
  projectId,
  { delayMs = 0, respectPerOriginDelay = false } = {}
) => {
  const project = await ResearchProject.findById(projectId);
  if (!project || ['cancelled', 'failed', 'paused'].includes(project.status)) {
    return { dispatchedCount: 0 };
  }
  // The pause lets a phone settle between two tasks. The cloud doesn't need it.
  if (project.targetRegion === 'Cloud') delayMs = 0;

  // Wait for in-flight robots.txt before releasing sibling URLs on the same project
  const queuedOrActiveRobots = await CrawlFrontierItem.findOne({
    projectId: project._id,
    isRobotsFile: true,
    status: { $in: ['queued', 'collecting'] },
  }).sort({ createdAt: 1 });

  if (queuedOrActiveRobots) {
    if (queuedOrActiveRobots.dispatchedToQueueAt || !queuedOrActiveRobots.taskId) {
      return { dispatchedCount: 0, waitingForRobots: true };
    }
    const claimedRobot = await CrawlFrontierItem.findOneAndUpdate(
      { _id: queuedOrActiveRobots._id, status: 'queued', dispatchedToQueueAt: null },
      { $set: { dispatchedToQueueAt: new Date() } },
      { new: true }
    );
    if (claimedRobot?.taskId) {
      const robotTask = await TestingTask.findById(claimedRobot.taskId);
      if (robotTask && robotTask.status === 'pending') {
        enqueueTask(robotTask, { delayMs }).catch(err =>
          logger.error({ err: err.message, taskId: robotTask._id }, 'Failed enqueueing intelligence robots task')
        );
        return { dispatchedCount: 1, waitingForRobots: true };
      }
    }
    return { dispatchedCount: 0, waitingForRobots: true };
  }

  const staleThreshold = new Date(Date.now() - 3 * 60 * 1000);
  let availableSlots;
  if (project.targetRegion === 'Cloud') {
    // The cloud has no phone to protect, so a project only waits for its own pages.
    const reading = await CrawlFrontierItem.countDocuments({
      projectId: project._id,
      dispatchedToQueueAt: { $ne: null, $gt: staleThreshold },
      status: { $in: ['queued', 'collecting'] },
    });
    availableSlots = Math.max(0, COLLECTION_LIMITS.cloudSlotsPerProject - reading);
  } else {
    availableSlots = await freePhoneSlots(project, staleThreshold);
  }
  if (availableSlots <= 0) {
    return { dispatchedCount: 0, deferredForCapacity: true };
  }

  const waitingItems = await CrawlFrontierItem.find({
    projectId: project._id,
    status: 'queued',
    dispatchedToQueueAt: null,
    taskId: { $ne: null },
  }).sort({ isRobotsFile: -1, isSitemapFile: -1, relevanceScore: -1, depth: 1, createdAt: 1 }).limit(availableSlots * 2);

  let dispatchedCount = 0;
  const crawlDelayMs = Math.min(15000, project.robotsPolicy?.crawlDelayMs || 0);
  const nextRequestAt = new Map((project.lastOriginRequestAt || []).map(entry => [entry.domain, new Date(entry.at).getTime() + crawlDelayMs]));
  for (const item of waitingItems) {
    if (availableSlots <= 0) break;

    // Re-evaluate robots.txt directive if robots policy landed after pre-queuing
    if (!item.isRobotsFile && project.robotsPolicy?.fetched && !isUrlAllowedByRobots(project.robotsPolicy, item.url)) {
      await runTransaction(async (session) => {
        const lockedItem = await CrawlFrontierItem.findOne({ _id: item._id, status: 'queued', dispatchedToQueueAt: null }).session(session);
        const lockedTask = lockedItem?.taskId ? await TestingTask.findById(lockedItem.taskId).session(session) : null;
        const lockedProj = await ResearchProject.findById(project._id).session(session);
        if (!lockedItem || !lockedTask || !lockedProj) return;
        const refundAmt = Math.max(0, Number(lockedTask.intelligenceRunCost ?? lockedTask.estimatedCost ?? 0));
        if (refundAmt > 0 && lockedTask.status === 'pending') {
          await refundCredits({
            userId: lockedProj.clientId,
            taskId: lockedTask._id,
            amount: refundAmt,
            description: `Robots.txt blocked before dispatch: ${lockedItem.url}`,
            idempotencyKey: `intelligence-robots-refund:${lockedTask._id}`,
            session,
          });
        }
        lockedTask.status = 'cancelled';
        lockedTask.failureReason = 'Disallowed by site robots.txt directive';
        await lockedTask.save({ session });
        lockedProj.reservedCredits = Math.max(0, lockedProj.reservedCredits - refundAmt);
        lockedItem.robotsAllowed = false;
        lockedItem.status = 'blocked';
        lockedItem.skipReason = 'Disallowed by site robots.txt directive';
        await lockedProj.save({ session });
        await lockedItem.save({ session });
        await recomputeProjectStats(lockedProj._id, session);
      });
      continue;
    }

    let effectiveDelay = delayMs;
    const spaced = (respectPerOriginDelay || project.collectionMode === 'automatic') && crawlDelayMs > 0;
    // Pages of one site start one after the other, never all at the same moment.
    if (spaced) effectiveDelay = Math.max(effectiveDelay, Math.min(60000, (nextRequestAt.get(item.domain) || 0) - Date.now()));
    const requestAt = Date.now() + effectiveDelay;

    const claimed = await CrawlFrontierItem.findOneAndUpdate(
      { _id: item._id, status: 'queued', dispatchedToQueueAt: null },
      { $set: { dispatchedToQueueAt: new Date() } },
      { new: true }
    );
    if (!claimed?.taskId) continue;

    const task = await TestingTask.findById(claimed.taskId);
    if (!task || task.status !== 'pending') continue;

    await ResearchProject.updateOne(
      { _id: project._id, 'lastOriginRequestAt.domain': claimed.domain },
      { $set: { 'lastOriginRequestAt.$.at': new Date(requestAt) } }
    );
    nextRequestAt.set(claimed.domain, requestAt + crawlDelayMs);
    enqueueTask(task, { delayMs: effectiveDelay }).catch(err =>
      logger.error({ err: err.message, taskId: task._id }, 'Failed enqueueing intelligence collection task')
    );
    dispatchedCount += 1;
    availableSlots -= 1;
  }

  return { dispatchedCount };
};

/**
 * Queues and dispatches a single project-linked NetShare service task (Page Inspection or SSL Check)
 * through the standard credit reservation, TestingTask, BullMQ, and Android WebRTC pipeline.
 */
export const queueAndDispatchProjectServiceTask = async ({
  projectId,
  clientId,
  serviceType,
  targetUrl,
  targetRegion = null,
  executionMode = null,
  browserPageInspect = null,
}) => {
  const ALLOWED_SERVICE_AUDIT_TYPES = ['performance_testing', 'accessibility_testing', 'localization_testing'];
  if (![BROWSER_PAGE_INSPECT, SSL_CERTIFICATE_CHECK, ...ALLOWED_SERVICE_AUDIT_TYPES].includes(serviceType)) {
    const err = new Error(`Unsupported project service task type '${serviceType}'.`);
    err.status = 400;
    err.code = 'UNSUPPORTED_SERVICE_TYPE';
    throw err;
  }

  let project = null;
  if (projectId) {
    project = await ResearchProject.findOne({ _id: projectId, clientId, deletedAt: null });
    if (!project) {
      const err = new Error('Research project not found.');
      err.status = 404;
      err.code = 'PROJECT_NOT_FOUND';
      throw err;
    }
    if (['cancelled', 'failed', 'paused'].includes(project.status)) {
      const err = new Error(`Cannot dispatch task on ${project.status} project.`);
      err.status = 409;
      err.code = 'PROJECT_INACTIVE';
      throw err;
    }
  }

  const urlCheck = await validatePublicCollectionUrl(targetUrl || project?.startUrl, {
    allowHttp: ALLOWED_SERVICE_AUDIT_TYPES.includes(serviceType),
  });
  if (!urlCheck.valid) {
    const err = new Error(urlCheck.reason || 'Target URL rejected.');
    err.status = 400;
    err.code = 'SECURITY_REJECTED';
    throw err;
  }

  if (serviceType === BROWSER_PAGE_INSPECT) {
    if (!isBrowserPageInspectAvailable(config.browserPageInspectEnabled)) {
      const err = new Error('Browser Page Inspection service is currently disabled on this deployment.');
      err.status = 404;
      err.code = 'SERVICE_UNAVAILABLE';
      throw err;
    }
    await validateBrowserPageInspectTarget(urlCheck.url);
  } else if (serviceType === SSL_CERTIFICATE_CHECK) {
    if (config.sslCertificateMonitorEnabled !== true) {
      const err = new Error('SSL Certificate Verification service is currently disabled on this deployment.');
      err.status = 404;
      err.code = 'SERVICE_UNAVAILABLE';
      throw err;
    }
    await validateSslCheckTarget(urlCheck.url);
  }

  const resolvedExec = await resolveExecutionRegionAndSource({
    targetRegion: targetRegion || project?.targetRegion || 'Cloud',
    executionMode: executionMode || project?.executionMode || 'auto',
    serviceType,
  });
  const effectiveRegion = resolvedExec.targetRegion;

  const pricingRes = await estimateTaskPrice({
    targetRegion: effectiveRegion,
    executionLimit: 1,
    serviceType,
    executionMode: resolvedExec.executionSource,
  });
  const unitCost = Math.max(1, Number(pricingRes?.quote?.totalCredits ?? 8));
  const pricingVersion = pricingRes?.quote?.pricingVersion || 'pricing-v1';

  const rawVp = browserPageInspect?.viewport;
  const safeWidth = Number.isInteger(rawVp?.width) ? Math.min(1920, Math.max(320, rawVp.width)) : BROWSER_PAGE_INSPECT_DEFAULTS.viewport.width;
  const safeHeight = Number.isInteger(rawVp?.height) ? Math.min(2160, Math.max(320, rawVp.height)) : BROWSER_PAGE_INSPECT_DEFAULTS.viewport.height;
  const safeDpr = [1, 1.5, 2].includes(Number(rawVp?.deviceScaleFactor)) ? Number(rawVp.deviceScaleFactor) : BROWSER_PAGE_INSPECT_DEFAULTS.viewport.deviceScaleFactor;

  const normalizedInspectOptions = serviceType === BROWSER_PAGE_INSPECT
    ? {
        contractVersion: 1,
        viewport: { width: safeWidth, height: safeHeight, deviceScaleFactor: safeDpr },
        pageLoadTimeoutMs: BROWSER_PAGE_INSPECT_DEFAULTS.pageLoadTimeoutMs,
        maxTextBytes: BROWSER_PAGE_INSPECT_DEFAULTS.maxTextBytes,
        captureScreenshot: browserPageInspect?.captureScreenshot !== false,
      }
    : undefined;

  let dispatchedTask = null;
  await runTransaction(async (session) => {
    let lockedProject = null;
    if (project) {
      lockedProject = await ResearchProject.findOne({ _id: project._id, clientId, deletedAt: null }).session(session);
      const remainingBudget = Math.max(0, lockedProject.maxCreditBudget - lockedProject.spentCredits - lockedProject.reservedCredits);
      if (remainingBudget < unitCost) {
        const err = new Error(`Remaining project budget (${remainingBudget} credits) is below required cost (${unitCost} credits).`);
        err.status = 400;
        err.code = 'BUDGET_EXCEEDED';
        throw err;
      }
    }
    const wallet = await Wallet.findOne({ userId: clientId }).session(session);
    if (!canAfford(wallet, unitCost)) {
      const err = new Error('Insufficient wallet credits for execution.');
      err.status = 400;
      err.code = 'INSUFFICIENT_CREDITS';
      throw err;
    }

    const taskId = new mongoose.Types.ObjectId();
    await deductCredits({
      userId: clientId,
      taskId,
      amount: unitCost,
      description: `NetShare Intelligence ${serviceType}: ${urlCheck.url}`,
      idempotencyKey: `task-submission:${taskId}`,
      category: 'task_charge',
      session,
    });

    const [createdTask] = await TestingTask.create([{
      _id: taskId,
      clientId,
      targetUrl: urlCheck.url,
      method: 'GET',
      serviceType,
      ...(normalizedInspectOptions ? { browserPageInspect: normalizedInspectOptions } : {}),
      targetRegion: effectiveRegion,
      executionSource: resolvedExec.executionSource,
      requestedExecutionMode: resolvedExec.executionMode,
      executionLimit: 1,
      estimatedCost: unitCost,
      pricingSnapshot: { version: pricingVersion, unitCost, ...(lockedProject ? { projectId: String(lockedProject._id) } : {}) },
      intelligenceProjectId: lockedProject ? lockedProject._id : null,
      intelligenceRunCost: unitCost,
      status: 'pending',
    }], { session });

    if (lockedProject) {
      lockedProject.reservedCredits += unitCost;
      lockedProject.status = 'collecting';
      lockedProject.lastCollectionAt = new Date();
      await lockedProject.save({ session });
    }
    dispatchedTask = createdTask;
  });

  if (dispatchedTask) {
    enqueueTask(dispatchedTask).catch(err =>
      logger.error({ err: err.message, taskId: dispatchedTask._id }, 'Failed enqueueing project service task')
    );
    emitUserEvent(String(clientId), 'intelligence:updated', { projectId: project ? String(project._id) : null });
  }

  return {
    dispatchedTasks: dispatchedTask
      ? [{ _id: dispatchedTask._id, targetUrl: dispatchedTask.targetUrl, serviceType: dispatchedTask.serviceType, estimatedCost: dispatchedTask.estimatedCost }]
      : [],
    reusedCount: 0,
    skippedCount: 0,
    unitCost,
  };
};

/**
 * Transactional settlement accounting inside taskSettlementService.settleTaskResult.
 */
export const settleIntelligenceTaskTransaction = async ({ task, taskWorkCompleted, session }) => {
  if (!task?.intelligenceProjectId) return null;
  const project = await ResearchProject.findById(task.intelligenceProjectId).session(session);
  if (!project) return null;

  const reserved = Math.max(0, Number(task.intelligenceRunCost ?? task.estimatedCost ?? 0));
  project.reservedCredits = Math.max(0, project.reservedCredits - reserved);

  if (!task.intelligenceFrontierItemId) {
    if (taskWorkCompleted) project.spentCredits += reserved;
    await project.save({ session });
    return {
      projectId: String(project._id),
      frontierItemId: null,
      serviceType: task.serviceType,
      taskWorkCompleted,
    };
  }

  const item = await CrawlFrontierItem.findById(task.intelligenceFrontierItemId).session(session);
  if (!item) return null;

  if (taskWorkCompleted) {
    project.spentCredits += reserved;
    item.creditCost = reserved;
    item.status = 'collecting';
  } else {
    const msg = String(task.resultSummary?.message || 'Node execution failed');
    const isTransient = /(?:ICE_TIMEOUT|serving another authorized task|ROUTE_EXPIRED|node went offline)/i.test(msg);
    if (isTransient && (item.attempts || 0) < 2) {
      item.status = 'selected';
      item.taskId = null;
      item.dispatchedToQueueAt = null;
      item.failureReason = `Scheduled automatic retry after transient node collision (${msg.slice(0, 180)})`;
    } else {
      item.status = 'failed';
      item.failureReason = msg;
    }
  }
  await project.save({ session });
  await item.save({ session });
  await recomputeProjectStats(project._id, session);

  return {
    projectId: String(project._id),
    frontierItemId: String(item._id),
    taskWorkCompleted,
  };
};

/**
 * Transactional failure cleanup when a route/task fails before TaskResult settlement.
 */
export const failIntelligenceTaskTransaction = async ({ task, reason, session }) => {
  if (!task?.intelligenceProjectId) return null;
  const project = await ResearchProject.findById(task.intelligenceProjectId).session(session);
  if (!project) return null;

  const reserved = Math.max(0, Number(task.intelligenceRunCost ?? task.estimatedCost ?? 0));
  project.reservedCredits = Math.max(0, project.reservedCredits - reserved);

  if (!task.intelligenceFrontierItemId) {
    await project.save({ session });
    return { projectId: String(project._id), frontierItemId: null, serviceType: task.serviceType };
  }

  const item = await CrawlFrontierItem.findById(task.intelligenceFrontierItemId).session(session);
  if (!item) return null;
  const isTransientRouteError = /(?:ICE_TIMEOUT|serving another authorized task|ROUTE_EXPIRED|node went offline)/i.test(String(reason || ''));
  if (isTransientRouteError && (item.attempts || 0) < 2) {
    item.status = 'selected';
    item.taskId = null;
    item.dispatchedToQueueAt = null;
    item.failureReason = `Scheduled automatic retry after transient transport interruption (${String(reason).slice(0, 180)})`;
  } else {
    item.status = 'failed';
    item.failureReason = String(reason || 'Collection task failed').slice(0, 1000);
  }
  await item.save({ session });
  await project.save({ session });
  await recomputeProjectStats(project._id, session);
  return { projectId: String(project._id), frontierItemId: String(item._id) };
};

export const handleIntelligenceRouteFailurePostCommit = async (projectId) => {
  try {
    const project = await ResearchProject.findById(projectId);
    if (!project || ['cancelled', 'failed', 'paused'].includes(project.status)) return;
    await dispatchPendingIntelligenceTasks(project._id, {
      delayMs: 2500,
      respectPerOriginDelay: project.collectionMode === 'automatic',
    });
    const retryItems = await CrawlFrontierItem.find({
      projectId: project._id,
      status: 'selected',
      taskId: null,
      attempts: { $gt: 0, $lt: 2 },
    }).select('_id').limit(2);
    if (retryItems.length > 0) {
      await queueAndDispatchFrontierItems({
        projectId: project._id,
        clientId: project.clientId,
        frontierItemIds: retryItems.map(r => r._id),
        respectPerOriginDelay: project.collectionMode === 'automatic',
      }).catch(err => logger.warn({ err: err.message, projectId }, 'Transient intelligence retry enqueue failed'));
    }
    await checkProjectCompletionStatus(project._id);
    const waitingSession = await AgentSession.exists({
      projectId: project._id,
      'pendingResume.status': 'waiting_collection',
    });
    if (waitingSession) {
      import('./intelligenceAgentService.js')
        .then(({ resumeAgentSessionAfterCollection }) =>
          resumeAgentSessionAfterCollection({ projectId: project._id })
        )
        .catch(() => {});
    }
  } catch (err) {
    logger.warn({ err: err.message, projectId }, 'Intelligence post-failure continuation warning');
  }
};

export const finalizeSettledProjectServiceTask = async ({ taskId, projectId, taskWorkCompleted }) => {
  try {
    const project = await ResearchProject.findById(projectId);
    if (!project) return;
    await checkProjectCompletionStatus(project._id);
    if (project.status === 'collecting') {
      const [activeFrontier, activeProjectTasks] = await Promise.all([
        CrawlFrontierItem.countDocuments({ projectId: project._id, status: { $in: ['queued', 'collecting'] } }),
        TestingTask.countDocuments({ intelligenceProjectId: project._id, status: { $in: ['pending', 'assigned', 'running'] } }),
      ]);
      if (activeFrontier === 0 && activeProjectTasks === 0) {
        const refreshed = await ResearchProject.findById(project._id);
        if (refreshed && refreshed.status === 'collecting') {
          refreshed.status = (refreshed.stats?.collectedPages > 0 || taskWorkCompleted) ? 'completed' : 'awaiting_selection';
          await refreshed.save();
        }
      }
    }
    emitUserEvent(String(project.clientId), 'intelligence:updated', {
      projectId: String(project._id),
      taskId: String(taskId),
    });

    const waitingSession = await AgentSession.exists({
      projectId: project._id,
      'pendingResume.status': 'waiting_collection',
    });
    if (waitingSession) {
      import('./intelligenceAgentService.js')
        .then(({ resumeAgentSessionAfterCollection }) =>
          resumeAgentSessionAfterCollection({ projectId: project._id })
        )
        .catch((err) => logger.warn({ err: err?.message, projectId: project._id }, 'Post-service-task agent resume failed'));
    }
  } catch (err) {
    logger.warn({ err: err.message, taskId, projectId }, 'Intelligence project service task finalization warning');
  }
};

export const advanceAutomaticCollectionIfReady = async (projectId) => {
  const project = await ResearchProject.findById(projectId);
  if (!project || project.collectionMode !== 'automatic' || project.status !== 'collecting' || project.deletedAt) {
    return;
  }
  const activeCount = await CrawlFrontierItem.countDocuments({
    projectId: project._id,
    status: { $in: ['queued', 'collecting'] },
  });
  const slots = project.targetRegion === 'Cloud' ? COLLECTION_LIMITS.cloudSlotsPerProject : 1;
  if (activeCount >= slots) {
    await dispatchPendingIntelligenceTasks(project._id, { delayMs: 2500, respectPerOriginDelay: true });
    return;
  }
  const pendingSelected = await CrawlFrontierItem.find({
    projectId: project._id,
    status: 'selected',
  }).sort({ isRobotsFile: -1, depth: 1, createdAt: 1 }).limit(slots - activeCount).select('_id');
  if (pendingSelected.length > 0) {
    await queueAndDispatchFrontierItems({
      projectId: project._id,
      clientId: project.clientId,
      frontierItemIds: pendingSelected.map(i => i._id),
      respectPerOriginDelay: true,
    }).catch(err => logger.warn({ err: err.message, projectId }, 'Automatic crawl next-hop warning'));
  }
};

/**
 * Post-commit extraction, raw storage separation, link discovery, and project status progression.
 */
export const finalizeSettledIntelligenceDocument = async ({ taskId, projectId, frontierItemId, taskWorkCompleted }) => {
  try {
    const [project, item, task, taskResult] = await Promise.all([
      ResearchProject.findById(projectId),
      CrawlFrontierItem.findById(frontierItemId),
      TestingTask.findById(taskId),
      TaskResult.findOne({ taskId }),
    ]);
    if (!project || !item || !task) return;

    if (!taskWorkCompleted || !taskResult) {
      // Missing optional /sitemap.xml should not fail a project
      if (item.isSitemapFile) {
        item.status = 'skipped';
        item.httpStatus = taskResult?.statusCode || null;
        item.skipReason = `Sitemap unavailable (${taskResult?.statusCode || 'fetch skipped'})`;
        item.collectedAt = new Date();
        await item.save();
        await recomputeProjectStats(project._id);
        await dispatchPendingIntelligenceTasks(project._id, { delayMs: 2000 });
        await advanceAutomaticCollectionIfReady(project._id);
        await checkProjectCompletionStatus(project._id);
        emitUserEvent(String(project.clientId), 'intelligence:updated', { projectId: String(project._id) });
        return;
      }
      // Per RFC 9309, missing /robots.txt (4xx except 429) means allow all rather than failing crawl
      if (item.isRobotsFile && taskResult?.statusCode >= 400 && taskResult?.statusCode < 500 && taskResult?.statusCode !== 429) {
        project.robotsPolicy = {
          fetched: true,
          status: `HTTP ${taskResult.statusCode} (no robots.txt; allow all)`,
          crawlDelayMs: 0,
          rules: [],
          fetchedAt: new Date(),
        };
        item.status = 'collected';
        item.httpStatus = taskResult.statusCode;
        item.failureReason = null;
        item.collectedAt = new Date();
        await item.save();
        await project.save();
        await recomputeProjectStats(project._id);
        await dispatchPendingIntelligenceTasks(project._id, { delayMs: 2500 });
        await advanceAutomaticCollectionIfReady(project._id);
        await checkProjectCompletionStatus(project._id);
        emitUserEvent(String(project.clientId), 'intelligence:updated', { projectId: String(project._id) });
        return;
      }

      if (item.status === 'selected') {
        await handleIntelligenceRouteFailurePostCommit(project._id);
        emitUserEvent(String(project.clientId), 'intelligence:updated', { projectId: String(project._id) });
        return;
      }

      const concreteErr =
        taskResult?.resultData?.error ||
        taskResult?.intelligenceFetch?.error ||
        taskResult?.publicFetch?.error ||
        task.resultSummary?.message;
      if (concreteErr && item.status === 'failed') {
        item.failureReason = String(concreteErr).slice(0, 1000);
        await item.save();
        await recomputeProjectStats(project._id);
      }
      await dispatchPendingIntelligenceTasks(project._id, { delayMs: 2500 });
      await advanceAutomaticCollectionIfReady(project._id);
      await checkProjectCompletionStatus(project._id);
      emitUserEvent(String(project.clientId), 'intelligence:updated', { projectId: String(project._id) });
      return;
    }

    const fetchData = taskResult.intelligenceFetch?.httpStatus ? taskResult.intelligenceFetch : taskResult.publicFetch;
    if (!fetchData) {
      item.status = 'failed';
      item.failureReason = 'No fetch payload stored in TaskResult';
      await item.save();
      await recomputeProjectStats(project._id);
      await checkProjectCompletionStatus(project._id);
      return;
    }

    let rawBuffer = null;
    let rawText = fetchData.content || null;
    let rawArtifactId = fetchData.documentArtifact?.artifactId || null;

    if (rawArtifactId) {
      const artifact = await readDocumentArtifact({ taskId: task._id, artifactId: rawArtifactId, userId: project.clientId, isAdmin: true });
      rawBuffer = artifact.bytes;
    } else if (typeof rawText === 'string') {
      rawBuffer = Buffer.from(rawText, 'utf8');
    } else {
      rawBuffer = Buffer.alloc(0);
    }

    // Special path for robots.txt policy file
    if (item.isRobotsFile) {
      const text = rawBuffer.toString('utf8');
      const parsedPolicy = parseRobotsTxt(text);
      project.robotsPolicy = {
        fetched: true,
        status: `HTTP ${fetchData.httpStatus}`,
        crawlDelayMs: parsedPolicy.crawlDelayMs,
        rules: parsedPolicy.rules,
        fetchedAt: new Date(),
      };
      item.status = 'collected';
      item.httpStatus = fetchData.httpStatus;
      item.contentType = fetchData.contentType;
      item.responseSizeBytes = rawBuffer.length;
      item.collectedAt = new Date();
      await item.save();
      await project.save();
      await recomputeProjectStats(project._id);
      await dispatchPendingIntelligenceTasks(project._id, { delayMs: 2500 });
      await advanceAutomaticCollectionIfReady(project._id);
      await checkProjectCompletionStatus(project._id);
      emitUserEvent(String(project.clientId), 'intelligence:updated', { projectId: String(project._id) });
      return;
    }

    // Special path for XML sitemap discovery file
    if (item.isSitemapFile) {
      const xmlText = rawBuffer.toString('utf8');
      const sitemapLinks = parseSitemapUrls(xmlText, {
        baseUrl: fetchData.finalUrl || item.url,
        seedDomain: project.seedDomain,
        allowedDomains: project.allowedDomains,
        maxUrls: 60,
      });
      const prioritized = prioritizeLinksForObjective(
        sitemapLinks,
        project.objective || project.title || '',
        project.category || 'general',
        project.objectiveType || 'general'
      );
      const existingCount = await CrawlFrontierItem.countDocuments({
        projectId: project._id,
        isRobotsFile: { $ne: true },
        isSitemapFile: { $ne: true },
      });
      let room = Math.max(0, COLLECTION_LIMITS.maxFrontierItemsPerProject - existingCount);
      const quoteRes = await estimateTaskPrice({ targetRegion: project.targetRegion, executionLimit: 1 }).catch(() => ({ quote: { totalCredits: 8 } }));
      const unitCost = Math.max(1, Number(quoteRes?.quote?.totalCredits ?? 8));

      for (const link of prioritized) {
        if (room <= 0) break;
        const excl = matchesExcludedPattern(link.canonicalUrl, project.excludedPatterns);
        if (excl) continue;
        const robotsAllowed = isUrlAllowedByRobots(project.robotsPolicy, link.canonicalUrl);
        try {
          await CrawlFrontierItem.create({
            projectId: project._id,
            clientId: project.clientId,
            url: link.canonicalUrl,
            canonicalUrl: link.canonicalUrl,
            domain: new URL(link.canonicalUrl).hostname.toLowerCase(),
            title: String(link.label || '').slice(0, 300),
            category: link.category,
            depth: 1,
            parentUrl: item.url,
            selected: project.collectionMode === 'automatic' && robotsAllowed,
            robotsAllowed,
            relevanceScore: link.relevanceScore ?? 0,
            linkPurpose: link.linkPurpose || link.category || 'page',
            relevanceReason: link.relevanceReason || 'Sitemap entry',
            status: robotsAllowed ? (project.collectionMode === 'automatic' ? 'selected' : 'discovered') : 'blocked',
            skipReason: robotsAllowed ? null : 'Disallowed by site robots.txt',
            estimatedCredits: unitCost,
          });
          room -= 1;
        } catch (dupErr) {
          if (dupErr?.code !== 11000) logger.warn({ err: dupErr.message }, 'Sitemap frontier insert error');
        }
      }
      item.status = 'collected';
      item.httpStatus = fetchData.httpStatus;
      item.contentType = fetchData.contentType;
      item.responseSizeBytes = rawBuffer.length;
      item.collectedAt = new Date();
      await item.save();
      await recomputeProjectStats(project._id);
      await dispatchPendingIntelligenceTasks(project._id, { delayMs: 2500 });
      await advanceAutomaticCollectionIfReady(project._id);
      await checkProjectCompletionStatus(project._id);
      emitUserEvent(String(project.clientId), 'intelligence:updated', { projectId: String(project._id) });
      return;
    }

    // Store raw original bytes separately via StorageAdapter before cleaned extraction
    let rawStorageKey = null;
    try {
      const rawHash = crypto.createHash('sha256').update(rawBuffer).digest('hex').slice(0, 24);
      const ext = String(fetchData.contentType || '').includes('pdf') ? 'pdf' : 'raw';
      const key = `raw/${project._id}/${item._id}-${rawHash}.${ext}`;
      await getIntelligenceObjectStore().put(key, rawBuffer, {
        projectId: String(project._id),
        frontierItemId: String(item._id),
        contentType: fetchData.contentType,
      });
      rawStorageKey = key;
    } catch (storageErr) {
      logger.warn({ err: storageErr.message, projectId: project._id }, 'Raw storage persistence warning; continuing extraction');
    }

    const effectiveFinalUrl = fetchData.finalUrl || item.url;
    const resolvedCanonicalUrl = canonicalizeUrl(effectiveFinalUrl) || item.canonicalUrl;

    const extracted = await extractCollectedDocument({
      rawBuffer,
      rawText,
      contentType: fetchData.contentType,
      finalUrl: effectiveFinalUrl,
      domain: item.domain,
      allowedDomains: project.allowedDomains,
      excludedPatterns: project.excludedPatterns,
      allowExternalLinks: true,
    });

    // Deduplicate across canonicalized redirect targets and identical project content hashes
    const duplicateFilter = extracted.contentSha256
      ? {
          projectId: project._id,
          $or: [
            { canonicalUrl: resolvedCanonicalUrl },
            { canonicalUrl: item.canonicalUrl },
            { contentSha256: extracted.contentSha256 },
          ],
        }
      : {
          projectId: project._id,
          $or: [{ canonicalUrl: resolvedCanonicalUrl }, { canonicalUrl: item.canonicalUrl }],
        };
    const prevDoc = await CollectedDocument.findOne(duplicateFilter);
    const targetCanonicalKey = prevDoc?.canonicalUrl || resolvedCanonicalUrl;

    const docUpdate = {
      projectId: project._id,
      clientId: project.clientId,
      frontierItemId: item._id,
      taskId: task._id,
      sourceUrl: item.url,
      finalUrl: effectiveFinalUrl,
      canonicalUrl: targetCanonicalKey,
      domain: (() => {
        try { return new URL(effectiveFinalUrl).hostname.toLowerCase(); } catch { return item.domain; }
      })(),
      ...extracted,
      contentType: fetchData.contentType || 'text/html',
      httpStatus: fetchData.httpStatus || 200,
      rawStorageKey,
      rawArtifactId,
      previousContentSha256: prevDoc?.contentSha256 || null,
      changedFromPrevious: Boolean(prevDoc?.contentSha256 && prevDoc.contentSha256 !== extracted.contentSha256),
      assignedNodeId: taskResult.nodeId || task.assignedNodeId || null,
      nodeExecutionStatus: task.status || 'settled',
      observedExitCountry: taskResult.observedExitCountry || 'Unknown',
      observedExitCountryCode: taskResult.observedExitCountryCode || 'UNKNOWN',
      observedConnectionClass: taskResult.observedConnectionClass || 'unknown',
      observedExternalVpn: Boolean(taskResult.observedExternalVpn),
      collectionSource: task.serviceType === INTELLIGENCE_DOCUMENT_FETCH ? 'INTELLIGENCE_DOCUMENT_FETCH' : 'PUBLIC_DATA_FETCH',
      executedAt: fetchData.executedAt || taskResult.completedAt || new Date(),
      freshUntil: new Date(Date.now() + COLLECTION_LIMITS.freshnessWindowMs),
      failureReason: extracted.extractionStatus === 'blocked' ? extracted.extractionNote : null,
    };

    const collectedDoc = await CollectedDocument.findOneAndUpdate(
      { projectId: project._id, canonicalUrl: targetCanonicalKey },
      { $set: docUpdate },
      { upsert: true, new: true }
    );

    item.status = extracted.extractionStatus === 'blocked' ? 'blocked' : 'collected';
    item.title = extracted.title || item.title;
    item.collectedDocumentId = collectedDoc._id;
    item.httpStatus = fetchData.httpStatus || 200;
    item.contentType = fetchData.contentType || null;
    item.responseSizeBytes = rawBuffer.length;
    item.failureReason = extracted.extractionStatus === 'blocked' ? extracted.extractionNote : null;
    item.collectedAt = new Date();
    await item.save();

    if (project.objectiveType === 'general') {
      const inferredType = inferObjectiveType({
        objective: project.objective,
        projectCategory: project.category,
        finalUrl: effectiveFinalUrl,
        title: extracted.title,
        extractedRecords: extracted.extractedRecords,
      });
      if (inferredType && inferredType !== project.objectiveType) {
        await ResearchProject.updateOne({ _id: project._id }, { $set: { objectiveType: inferredType } });
        project.objectiveType = inferredType;
      }
    }

    // Link Discovery Engine — enqueue new unique links within configured depth
    if (item.depth < project.crawlDepth && extracted.links?.length > 0) {
      const existingCount = await CrawlFrontierItem.countDocuments({
        projectId: project._id,
        isRobotsFile: { $ne: true },
        isSitemapFile: { $ne: true },
      });
      let room = Math.max(0, COLLECTION_LIMITS.maxFrontierItemsPerProject - existingCount);
      const quoteRes = await estimateTaskPrice({ targetRegion: project.targetRegion, executionLimit: 1 }).catch(() => ({ quote: { totalCredits: 8 } }));
      const discoveredUnitCost = Math.max(1, Number(quoteRes?.quote?.totalCredits ?? 8));

      const prioritizedLinks = prioritizeLinksForObjective(
        extracted.links,
        project.objective || project.title || '',
        project.category || 'general',
        project.objectiveType || 'general'
      );

      for (const link of prioritizedLinks) {
        if (room <= 0) break;
        const canon = canonicalizeUrl(link.url, effectiveFinalUrl);
        if (!canon) continue;
        let domain;
        try { domain = new URL(canon).hostname.toLowerCase(); } catch { continue; }
        const allowedDomain = isDomainAllowed(domain, project.allowedDomains, project.seedDomain);
        const category = categorizeDiscoveredLink(canon, link.label, {
          seedDomain: project.seedDomain,
          allowedDomains: project.allowedDomains,
        });
        if (!allowedDomain && category === 'external') continue;
        if (category === 'pdf' && !project.allowPdfDocuments) continue;
        const excl = matchesExcludedPattern(canon, project.excludedPatterns);
        if (excl) continue;

        const robotsAllowed = isUrlAllowedByRobots(project.robotsPolicy, canon);
        try {
          await CrawlFrontierItem.create({
            projectId: project._id,
            clientId: project.clientId,
            url: canon,
            canonicalUrl: canon,
            domain,
            title: String(link.label || '').slice(0, 300),
            category,
            depth: item.depth + 1,
            parentUrl: item.url,
            selected: project.collectionMode === 'automatic' && robotsAllowed,
            robotsAllowed,
            relevanceScore: link.relevanceScore ?? 0,
            linkPurpose: link.linkPurpose || category || 'page',
            relevanceReason: link.relevanceReason || null,
            status: robotsAllowed ? (project.collectionMode === 'automatic' ? 'selected' : 'discovered') : 'blocked',
            skipReason: robotsAllowed ? null : 'Disallowed by site robots.txt',
            estimatedCredits: discoveredUnitCost,
          });
          room -= 1;
        } catch (dupErr) {
          if (dupErr?.code !== 11000) logger.warn({ err: dupErr.message }, 'Frontier insert error');
        }
      }
    }

    await recomputeProjectStats(project._id);
    await dispatchPendingIntelligenceTasks(project._id, { delayMs: 2500 });
    await advanceAutomaticCollectionIfReady(project._id);
    await checkProjectCompletionStatus(project._id);
    emitUserEvent(String(project.clientId), 'intelligence:updated', {
      projectId: String(project._id),
      documentId: String(collectedDoc._id),
    });
  } catch (err) {
    logger.error({ err: err.message, taskId, projectId }, 'Intelligence post-settlement document processing failed');
  }
};

export const checkProjectCompletionStatus = async (projectId) => {
  const project = await ResearchProject.findById(projectId);
  if (!project || ['cancelled', 'failed'].includes(project.status)) return project;

  const activeCount = await CrawlFrontierItem.countDocuments({
    projectId: project._id,
    status: { $in: ['queued', 'collecting'] },
  });
  if (activeCount > 0) return project;

  const selectedCount = await CrawlFrontierItem.countDocuments({
    projectId: project._id,
    isRobotsFile: { $ne: true },
    status: 'selected',
  });
  const totalCollected = await CollectedDocument.countDocuments({ projectId: project._id });
  const failedCount = await CrawlFrontierItem.countDocuments({
    projectId: project._id,
    isRobotsFile: { $ne: true },
    status: 'failed',
  });

  if (project.collectionMode === 'automatic') {
    const collectedNonRobots = await CrawlFrontierItem.countDocuments({
      projectId: project._id,
      isRobotsFile: { $ne: true },
      status: 'collected',
    });
    const unitEstimateRes = await estimateTaskPrice({ targetRegion: project.targetRegion, executionLimit: 1 }).catch(() => ({ quote: { totalCredits: 8 } }));
    const minUnitCost = Math.max(1, Number(unitEstimateRes?.quote?.totalCredits ?? 8));
    const remainingBudget = Math.max(0, project.maxCreditBudget - project.spentCredits - project.reservedCredits);
    const hitCapOrBudget = collectedNonRobots >= project.maxPages || remainingBudget < minUnitCost;
    if (selectedCount > 0 && !hitCapOrBudget) {
      return project;
    }
    if (selectedCount > 0 && hitCapOrBudget) {
      await CrawlFrontierItem.updateMany(
        { projectId: project._id, isRobotsFile: { $ne: true }, status: 'selected' },
        {
          $set: {
            status: 'skipped',
            skipReason: collectedNonRobots >= project.maxPages
              ? `Reached project maxPages limit (${project.maxPages})`
              : `Project credit budget (${project.maxCreditBudget}) reached`,
          },
        }
      );
      await recomputeProjectStats(project._id);
    }
    project.status = totalCollected === 0 && failedCount > 0 ? 'failed' : 'completed';
  } else {
    const discoveredRemaining = await CrawlFrontierItem.countDocuments({
      projectId: project._id,
      isRobotsFile: { $ne: true },
      status: { $in: ['discovered', 'selected'] },
    });
    const collectedNonRobots = await CrawlFrontierItem.countDocuments({
      projectId: project._id,
      isRobotsFile: { $ne: true },
      status: 'collected',
    });
    if (totalCollected === 0 && failedCount > 0 && discoveredRemaining === 0) {
      project.status = 'failed';
    } else if (collectedNonRobots >= project.maxPages || discoveredRemaining === 0) {
      project.status = totalCollected > 0 ? 'completed' : 'awaiting_selection';
    } else {
      project.status = 'awaiting_selection';
    }
  }
  await project.save();

  emitUserEvent(String(project.clientId), 'intelligence:updated', {
    projectId: String(project._id),
    status: project.status,
    collectedPages: totalCollected,
  });

  if (project.status === 'completed') {
    notifyAndPush({
      userId: project.clientId,
      eventKey: `intelligence:${project._id}:completed:${project.stats.collectedPages}`,
      type: 'intelligence_completed',
      title: 'Research Collection Complete',
      relatedType: 'intelligence_project',
      relatedId: project._id,
      message: `Collected ${project.stats.collectedPages} document(s) for "${project.title}".`,
    }).catch(() => {});
  }

  // Resume any AgentSession paused waiting for this collection batch
  try {
    const waitingSession = await AgentSession.exists({
      projectId: project._id,
      'pendingResume.status': 'waiting_collection',
    });
    if (waitingSession) {
      import('./intelligenceAgentService.js')
        .then(({ resumeAgentSessionAfterCollection }) =>
          resumeAgentSessionAfterCollection({ projectId: project._id })
        )
        .catch((err) => logger.warn({ err: err?.message, projectId: project._id }, 'Post-collection agent resume failed'));
    }
  } catch (err) {
    logger.warn({ err: err?.message, projectId: project._id }, 'Agent waiting session lookup failed');
  }

  return project;
};
