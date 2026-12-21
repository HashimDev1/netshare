import { isUptimeCheckError } from './uptimeCheckErrors.js';
import ResearchProject from '../models/ResearchProject.js';
import CollectedDocument from '../models/CollectedDocument.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import ScreenshotArtifact from '../models/ScreenshotArtifact.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';
import { extractStructuredRecordsFromDocs } from './intelligenceAgentTools.js';
import { summarizeResult } from './resultEvidenceService.js';

export const QUALITY_DEFINITIONS = Object.freeze({
  high: 'HTTP 2xx / verified observation with rich structured fields and title.',
  medium: 'HTTP 2xx / completed check with moderate extracted content (>= 80 words or structured metrics).',
  low: 'Non-2xx HTTP status, blocked/limited extraction, failed probe, or minimal text (< 80 words).',
  meaning: 'Extraction completeness indicator only — not a measure of factual accuracy.',
});

export const maskNodeRef = (id) => (id ? `node…${String(id).slice(-6)}` : null);

const collapseSafeText = (text, maxLen = 600) => {
  const clean = String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk-|AIza)[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
};

const safeDomainFromUrl = (rawUrl) => {
  try {
    return new URL(String(rawUrl || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
};

const formatMinorMoney = (minor, digits = 2, currency = '') => {
  if (minor === null || minor === undefined || !Number.isFinite(Number(minor))) return null;
  const exp = Number.isInteger(digits) ? digits : 2;
  const major = Number(minor) / (10 ** exp);
  return {
    major: Number(major.toFixed(exp)),
    formatted: `${currency ? `${currency} ` : ''}${major.toFixed(exp)}`,
  };
};

const parseInlineDiscountPercent = (text) => {
  const str = String(text || '');
  const m = str.match(/(\d{1,2}(?:\.\d+)?)\s*%\s*(?:off|discount|save|saving|deal)/i)
    || str.match(/(?:discount|off|save)\s*:?\s*(\d{1,2}(?:\.\d+)?)\s*%/i);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 && val <= 99 ? val : null;
};

const classifyDocumentQuality = (doc) => {
  const status = Number(doc?.httpStatus ?? 200);
  const words = Number(doc?.wordCount ?? 0);
  const hasTitle = Boolean(String(doc?.title || '').trim());
  const is2xx = status >= 200 && status < 300;
  let level = 'low';
  if (is2xx && words >= 300 && hasTitle && doc?.extractionStatus !== 'blocked' && doc?.extractionStatus !== 'failed') {
    level = 'high';
  } else if (is2xx && words >= 80 && doc?.extractionStatus !== 'blocked' && doc?.extractionStatus !== 'failed') {
    level = 'medium';
  }
  return { level, meaning: QUALITY_DEFINITIONS.meaning };
};

/**
 * Builds the unified, tenant-isolated Client-Owned Research Dataset for a project.
 * Strictly filters every collection by `{ clientId }` and preserves original evidence references
 * without modifying or destroying source documents/monitors.
 * Works 100% offline when all Android nodes are disconnected.
 */
export const buildClientResearchDataset = async ({
  projectId,
  clientId,
  includeClientMonitors = true,
  limit = 200,
}) => {
  const project = await ResearchProject.findOne({ _id: projectId, clientId, deletedAt: null }).lean();
  if (!project) {
    const err = new Error('Research project not found.');
    err.status = 404;
    err.statusCode = 404;
    err.code = 'PROJECT_NOT_FOUND';
    err.isOperational = true;
    throw err;
  }

  const maxItems = Math.max(1, Math.min(500, Number(limit || 200)));
  const ownerIdStr = String(project.clientId);
  const projIdStr = String(project._id);

  const normalizeHost = (d) => String(d || '').toLowerCase().replace(/^www\./, '').trim();
  const scopedHosts = [...new Set([
    project.seedDomain,
    ...(Array.isArray(project.allowedDomains) ? project.allowedDomains : []),
  ].map(normalizeHost).filter(Boolean))];
  const domainHostVariants = [...new Set(scopedHosts.flatMap(h => [h, `www.${h}`]))];
  const urlDomainRegex = domainHostVariants.length > 0
    ? new RegExp(`^https?:\\/\\/(?:${domainHostVariants.map(h => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?:[:\\/]|$)`, 'i')
    : null;

  const [
    docs,
    projectTasks,
    ecommerceMonitors,
    contentMonitors,
    uptimeMonitors,
    sslMonitors,
  ] = await Promise.all([
    CollectedDocument.find({ projectId: project._id, clientId })
      .select('-rawInlineExcerpt -plainText -blocks')
      .sort({ createdAt: -1 })
      .lean(),
    TestingTask.find({ intelligenceProjectId: project._id, clientId })
      .select('targetUrl serviceType status assignedNodeId targetRegion estimatedCost createdAt updatedAt resultSummary browserPageInspect')
      .sort({ createdAt: -1 })
      .lean(),
    includeClientMonitors && urlDomainRegex
      ? EcommerceMonitor.find({
          clientId,
          deletedAt: null,
          $or: [
            { websiteDomain: { $in: domainHostVariants } },
            { productUrl: urlDomainRegex },
          ],
        }).sort({ updatedAt: -1 }).limit(30).lean()
      : Promise.resolve([]),
    includeClientMonitors && urlDomainRegex
      ? ContentChangeMonitor.find({
          clientId,
          $or: [
            { domain: { $in: domainHostVariants } },
            { targetUrl: urlDomainRegex },
            { url: urlDomainRegex },
          ],
        }).sort({ updatedAt: -1 }).limit(30).lean()
      : Promise.resolve([]),
    includeClientMonitors && urlDomainRegex
      ? RegionalUptimeMonitor.find({
          clientId,
          $or: [
            { domain: { $in: domainHostVariants } },
            { targetUrl: urlDomainRegex },
            { url: urlDomainRegex },
          ],
        }).sort({ updatedAt: -1 }).limit(30).lean()
      : Promise.resolve([]),
    includeClientMonitors && domainHostVariants.length > 0
      ? SslCertificateMonitor.find({
          clientId,
          $or: [
            { hostname: { $in: domainHostVariants } },
            ...(urlDomainRegex ? [{ targetUrl: urlDomainRegex }] : []),
          ],
        }).sort({ updatedAt: -1 }).limit(30).lean()
      : Promise.resolve([]),
  ]);

  const taskById = new Map(projectTasks.map(t => [String(t._id), t]));
  const specialTasks = projectTasks.filter(
    t => [
      'BROWSER_PAGE_INSPECT',
      'SSL_CERTIFICATE_CHECK',
      'performance_testing',
      'accessibility_testing',
      'localization_testing',
    ].includes(t.serviceType) && ['completed', 'settled', 'failed'].includes(t.status)
  );
  const specialTaskIds = specialTasks.map(t => t._id);

  const [
    artifacts,
    specialTaskResults,
    ecommerceObservations,
    contentRuns,
    uptimeRuns,
    sslRuns,
  ] = await Promise.all([
    specialTaskIds.length > 0
      ? ScreenshotArtifact.find({ taskId: { $in: specialTaskIds } }).select('taskId artifactId contentType sizeBytes').lean()
      : Promise.resolve([]),
    specialTaskIds.length > 0
      ? TaskResult.find({ taskId: { $in: specialTaskIds } })
          .select('taskId browserPageInspect sslCheck sslCertificateCheck summaryMetrics resultData observedExitCountry observedExitCountryCode observedConnectionClass observedNetworkType observedExternalVpn provenance completedAt success')
          .lean()
      : Promise.resolve([]),
    ecommerceMonitors.length > 0
      ? EcommerceObservation.find({ monitorId: { $in: ecommerceMonitors.map(m => m._id) } })
          .sort({ completedAt: -1, scheduledAt: -1 }).limit(80).lean()
      : Promise.resolve([]),
    contentMonitors.length > 0
      ? ContentChangeRun.find({ monitorId: { $in: contentMonitors.map(m => m._id) } })
          .sort({ completedAt: -1, scheduledAt: -1 }).limit(60).lean()
      : Promise.resolve([]),
    uptimeMonitors.length > 0
      ? RegionalUptimeRun.find({ monitorId: { $in: uptimeMonitors.map(m => m._id) } })
          .sort({ completedAt: -1, scheduledAt: -1 }).limit(100).lean()
      : Promise.resolve([]),
    sslMonitors.length > 0
      ? SslCertificateRun.find({ monitorId: { $in: sslMonitors.map(m => m._id) }, clientId })
          .sort({ completedAt: -1, scheduledAt: -1 }).limit(60).lean()
      : Promise.resolve([]),
  ]);

  const artifactByTaskId = new Map(artifacts.map(a => [String(a.taskId), a]));
  const resultByTaskId = new Map(specialTaskResults.map(r => [String(r.taskId), r]));

  // 1. Normalized Document Records + Product Extraction from CollectedDocuments
  const normalizedProducts = [];
  const docEvidenceItems = docs.map((doc) => {
    const task = doc.taskId ? taskById.get(String(doc.taskId)) : null;
    const rawExcerptSource = doc.description
      || (Array.isArray(doc.paragraphs) ? doc.paragraphs.slice(0, 3).map(p => p?.text || '').join(' ') : '');

    let collectionMethod = 'unattributed';
    if (doc.taskId) {
      collectionMethod = doc.collectionSource === 'INTELLIGENCE_DOCUMENT_FETCH'
        ? 'android_node_document_fetch'
        : 'android_node_public_data_fetch';
    } else if (doc.collectionSource) {
      collectionMethod = String(doc.collectionSource).toLowerCase();
    }

    const warnings = [];
    if (doc.extractionNote) warnings.push(String(doc.extractionNote));
    if (Number(doc.httpStatus ?? 200) < 200 || Number(doc.httpStatus ?? 200) >= 300) warnings.push('non_2xx_http_status');
    if (Number(doc.wordCount ?? 0) < 80) warnings.push('low_word_count');
    if (doc.extractionStatus && doc.extractionStatus !== 'extracted') warnings.push(`extraction_${doc.extractionStatus}`);

    const nodeId = task?.assignedNodeId || doc.assignedNodeId || null;
    const region = task?.targetRegion
      || (doc.observedExitCountry && doc.observedExitCountry !== 'Unknown' ? doc.observedExitCountry : null);

    let docRecords = [];
    try {
      docRecords = extractStructuredRecordsFromDocs([doc]);
    } catch {
      docRecords = [];
    }

    for (const rec of docRecords) {
      const rawDiscount = rec.raw?.discountPercent ?? rec.raw?.discount ?? parseInlineDiscountPercent(`${rec.item || ''} ${rec.excerpt || ''}`);
      let discountPercent = rawDiscount != null && Number.isFinite(Number(rawDiscount)) ? Number(rawDiscount) : null;
      if (discountPercent === null && rec.raw?.originalPrice && rec.numericPrice && Number(rec.raw.originalPrice) > rec.numericPrice) {
        discountPercent = Number((((Number(rec.raw.originalPrice) - rec.numericPrice) / Number(rec.raw.originalPrice)) * 100).toFixed(2));
      }
      if (rec.numericPrice != null || discountPercent != null || rec.raw?.name) {
        normalizedProducts.push({
          productId: `DOCPROD-${String(doc._id).slice(-6)}-${normalizedProducts.length + 1}`,
          sourceKind: 'collected_document',
          documentId: String(doc._id),
          monitorId: null,
          productName: String(rec.raw?.name || rec.raw?.title || rec.item || doc.title || 'Extracted Product').slice(0, 160),
          sourceUrl: doc.finalUrl || doc.sourceUrl,
          website: doc.domain,
          numericPrice: rec.numericPrice ?? null,
          formattedPrice: rec.price || (rec.numericPrice != null ? `${rec.currency ? `${rec.currency} ` : ''}${rec.numericPrice}` : null),
          currency: rec.currency || '',
          discountPercent,
          stockStatus: rec.availability || null,
          collectedAt: doc.executedAt || doc.createdAt,
        });
      }
    }

    const collectedTs = doc.executedAt || doc.createdAt;
    const nodeProvenance = {
      nodeRef: maskNodeRef(nodeId),
      region,
      exitCountryCode: doc.observedExitCountryCode || null,
      detectionMethod: doc.taskId ? 'backend_http_egress' : 'cached_or_stored',
      taskStatus: task?.status || doc.nodeExecutionStatus || null,
    };
    const serviceType = doc.collectionSource === 'INTELLIGENCE_DOCUMENT_FETCH'
      ? 'INTELLIGENCE_DOCUMENT_FETCH'
      : 'PUBLIC_DATA_FETCH';

    return {
      evidenceId: `EV-${String(doc._id).slice(-8).toUpperCase()}`,
      clientId: ownerIdStr,
      projectId: projIdStr,
      kind: 'collected_document',
      documentId: String(doc._id),
      sourceUrl: doc.finalUrl || doc.sourceUrl,
      website: doc.domain,
      title: doc.title || doc.finalUrl || doc.sourceUrl,
      collectedAt: collectedTs,
      collectionTimestamp: collectedTs,
      collectionMethod,
      service: serviceType,
      serviceType,
      taskId: doc.taskId ? String(doc.taskId) : null,
      collectionTaskId: doc.taskId ? String(doc.taskId) : null,
      provenance: {
        nodeRef: nodeProvenance.nodeRef,
        region: nodeProvenance.region,
        taskStatus: nodeProvenance.taskStatus,
      },
      nodeProvenance,
      excerpt: collapseSafeText(rawExcerptSource, 600),
      structuredData: {
        documentType: doc.documentType,
        wordCount: doc.wordCount ?? 0,
        httpStatus: doc.httpStatus ?? 200,
        headingsCount: Array.isArray(doc.headings) ? doc.headings.length : 0,
        tablesCount: Array.isArray(doc.tables) ? doc.tables.length : 0,
        linksCount: Array.isArray(doc.links) ? doc.links.length : 0,
        records: docRecords.slice(0, 10),
      },
      originalEvidenceRef: {
        collection: 'CollectedDocument',
        recordId: String(doc._id),
        taskId: doc.taskId ? String(doc.taskId) : null,
        artifactId: doc.rawArtifactId || null,
        rawStorageKey: doc.rawStorageKey || null,
        screenshotEndpoint: null,
      },
      screenshotRef: null,
      processingStatus: doc.extractionStatus || 'extracted',
      warnings: Array.from(new Set(warnings)),
      extractionWarnings: Array.from(new Set(warnings)),
      quality: classifyDocumentQuality(doc),
    };
  });

  // 2. Project-linked Browser Page Inspection, SSL & Quality/Performance Tasks
  const performanceSummaries = [];
  const accessibilityAudits = [];
  const localizationAudits = [];
  const taskEvidenceItems = specialTasks.map((task) => {
    const isInspect = task.serviceType === 'BROWSER_PAGE_INSPECT';
    const isSsl = task.serviceType === 'SSL_CERTIFICATE_CHECK';
    const isPerf = task.serviceType === 'performance_testing';
    const isA11y = task.serviceType === 'accessibility_testing';
    const isL10n = task.serviceType === 'localization_testing';
    const artifact = isInspect ? artifactByTaskId.get(String(task._id)) : null;
    const tr = resultByTaskId.get(String(task._id)) || null;
    const sslObj = tr?.sslCheck || tr?.sslCertificateCheck || null;
    const bpi = tr?.browserPageInspect || null;
    const summaryEvidence = (!isInspect && !isSsl && tr) ? summarizeResult(task, tr) : null;

    if (isPerf && summaryEvidence) {
      performanceSummaries.push({
        taskId: String(task._id),
        targetUrl: task.targetUrl,
        region: summaryEvidence.observedExitCountry || task.targetRegion || null,
        collectedAt: summaryEvidence.recordedAt || task.updatedAt,
        metrics: summaryEvidence.metrics,
        httpStatus: summaryEvidence.httpStatus,
        standardContract: summaryEvidence.standardContract,
      });
    } else if (isA11y && summaryEvidence) {
      accessibilityAudits.push({
        taskId: String(task._id),
        targetUrl: task.targetUrl,
        region: summaryEvidence.observedExitCountry || task.targetRegion || null,
        collectedAt: summaryEvidence.recordedAt || task.updatedAt,
        summary: summaryEvidence.accessibilitySummary,
        httpStatus: summaryEvidence.httpStatus,
        standardContract: summaryEvidence.standardContract,
      });
    } else if (isL10n && summaryEvidence) {
      localizationAudits.push({
        taskId: String(task._id),
        targetUrl: task.targetUrl,
        region: summaryEvidence.observedExitCountry || task.targetRegion || null,
        collectedAt: summaryEvidence.recordedAt || task.updatedAt,
        summary: summaryEvidence.localizationSummary,
        httpStatus: summaryEvidence.httpStatus,
        standardContract: summaryEvidence.standardContract,
      });
    }

    const summaryRaw = isInspect
      ? (bpi?.textContent || task.resultSummary?.notes || `Browser inspection completed for ${task.targetUrl}`)
      : isSsl
        ? (sslObj
            ? `SSL status: ${sslObj.trusted ? 'trusted' : 'untrusted'}, issuer: ${sslObj.issuer || 'unknown'}, daysRemaining: ${sslObj.daysRemaining ?? 'n/a'}`
            : (task.resultSummary?.notes || `SSL check completed for ${task.targetUrl}`))
        : isPerf
          ? `Performance test (${task.targetUrl}): avg ${summaryEvidence?.metrics?.averageLatencyMs ?? 'n/a'}ms, p95 ${summaryEvidence?.metrics?.p95LatencyMs ?? 'n/a'}ms, HTTP ${summaryEvidence?.httpStatus ?? 'n/a'}`
          : isA11y
            ? `Accessibility scan (${task.targetUrl}): ${summaryEvidence?.accessibilitySummary?.issues?.length ?? 0} static HTML issue(s), missing alt=${summaryEvidence?.accessibilitySummary?.imagesMissingAlt ?? 'n/a'}`
            : `Localization scan (${task.targetUrl}): htmlLang=${summaryEvidence?.localizationSummary?.htmlLanguages?.[0] || 'n/a'}, contentLang=${summaryEvidence?.localizationSummary?.contentLanguages?.[0] || 'n/a'}, hreflang=${summaryEvidence?.localizationSummary?.hreflangCount ?? 0}`;

    const website = safeDomainFromUrl(task.targetUrl);
    const collectedTs = tr?.completedAt || task.updatedAt || task.createdAt;
    const screenshotRef = artifact?.artifactId
      ? {
          artifactId: artifact.artifactId,
          endpointPath: `/api/tasks/${String(task._id)}/browser-artifacts/${artifact.artifactId}`,
          contentType: artifact.contentType || 'image/png',
          sizeBytes: artifact.sizeBytes ?? null,
        }
      : null;

    const warnings = isInspect && Array.isArray(bpi?.pageInspection?.technical?.warnings)
      ? bpi.pageInspection.technical.warnings.slice(0, 6)
      : (Array.isArray(summaryEvidence?.standardContract?.warnings) ? summaryEvidence.standardContract.warnings.slice(0, 6) : []);

    const kind = isInspect
      ? 'page_inspection'
      : isSsl
        ? 'ssl_check'
        : task.serviceType;
    const collectionMethod = isInspect
      ? 'android_node_browser_inspect'
      : isSsl
        ? 'android_node_ssl_check'
        : `android_node_${task.serviceType}`;

    return {
      evidenceId: `EV-${String(task._id).slice(-8).toUpperCase()}`,
      clientId: ownerIdStr,
      projectId: projIdStr,
      kind,
      documentId: null,
      sourceUrl: task.targetUrl,
      website,
      title: bpi?.pageTitle || task.targetUrl,
      collectedAt: collectedTs,
      collectionTimestamp: collectedTs,
      collectionMethod,
      service: task.serviceType,
      serviceType: task.serviceType,
      taskId: String(task._id),
      collectionTaskId: String(task._id),
      provenance: {
        nodeRef: maskNodeRef(task.assignedNodeId),
        requestedRegion: task.targetRegion || null,
        region: tr?.observedExitCountry && tr.observedExitCountry !== 'Unknown'
          ? tr.observedExitCountry
          : (task.targetRegion || null),
        connectionClass: tr?.observedConnectionClass || 'unknown',
        networkType: tr?.observedNetworkType || 'unknown',
        externalVpn: Boolean(tr?.observedExternalVpn),
        recordProvenance: tr?.provenance || null,
        taskStatus: task.status,
      },
      nodeProvenance: {
        nodeRef: maskNodeRef(task.assignedNodeId),
        requestedRegion: task.targetRegion || null,
        region: tr?.observedExitCountry && tr.observedExitCountry !== 'Unknown'
          ? tr.observedExitCountry
          : (task.targetRegion || null),
        exitCountryCode: tr?.observedExitCountryCode && tr.observedExitCountryCode !== 'UNKNOWN'
          ? tr.observedExitCountryCode
          : null,
        connectionClass: tr?.observedConnectionClass || 'unknown',
        networkType: tr?.observedNetworkType || 'unknown',
        externalVpn: Boolean(tr?.observedExternalVpn),
        detectionMethod: tr?.provenance || null,
        taskStatus: task.status,
      },
      excerpt: collapseSafeText(summaryRaw, 600),
      structuredData: isInspect
        ? {
            httpStatus: bpi?.httpStatus ?? null,
            pageLoadTimeMs: bpi?.pageLoadTimeMs ?? null,
            ttfbMs: bpi?.ttfbMs ?? null,
            resourceCount: bpi?.resourceCount ?? null,
            seo: bpi?.pageInspection?.seo || null,
            headingsCount: Array.isArray(bpi?.pageInspection?.content?.headings)
              ? bpi.pageInspection.content.headings.length
              : (Array.isArray(bpi?.pageInspection?.structure?.headingOutline) ? bpi.pageInspection.structure.headingOutline.length : 0),
            tablesCount: Array.isArray(bpi?.pageInspection?.content?.tables) ? bpi.pageInspection.content.tables.length : 0,
            linksCount: Number(bpi?.pageInspection?.structure?.totalLinks ?? 0),
            records: [],
          }
        : isSsl
          ? {
              trusted: sslObj?.trusted ?? null,
              issuer: sslObj?.issuer || null,
              subject: sslObj?.subject || null,
              daysRemaining: sslObj?.daysRemaining ?? null,
              tlsProtocol: sslObj?.tlsProtocol || null,
              headingsCount: 0,
              tablesCount: 0,
              linksCount: 0,
              records: [],
            }
          : {
              httpStatus: summaryEvidence?.httpStatus ?? null,
              metrics: summaryEvidence?.metrics || null,
              accessibilitySummary: summaryEvidence?.accessibilitySummary || null,
              localizationSummary: summaryEvidence?.localizationSummary || null,
              standardContract: summaryEvidence?.standardContract || null,
              headingsCount: 0,
              tablesCount: 0,
              linksCount: 0,
              records: [],
            },
      standardContract: summaryEvidence?.standardContract || null,
      originalEvidenceRef: {
        collection: 'TaskResult',
        recordId: tr?._id ? String(tr._id) : String(task._id),
        taskId: String(task._id),
        artifactId: screenshotRef?.artifactId || null,
        rawStorageKey: null,
        screenshotEndpoint: screenshotRef?.endpointPath || null,
      },
      screenshotRef,
      processingStatus: task.status === 'failed' ? 'failed' : 'verified',
      warnings,
      extractionWarnings: warnings,
      quality: { level: tr ? 'high' : 'low', meaning: QUALITY_DEFINITIONS.meaning },
    };
  });

  // 3. Client-owned E-commerce Monitors & Observations
  const obsByMonitor = new Map();
  for (const obs of ecommerceObservations) {
    const k = String(obs.monitorId);
    if (!obsByMonitor.has(k)) obsByMonitor.set(k, []);
    obsByMonitor.get(k).push(obs);
  }

  const ecommerceEvidenceItems = ecommerceMonitors.map((mon) => {
    const curPrice = formatMinorMoney(mon.currentPriceMinorUnits, mon.currencyFractionDigits, mon.currency);
    const prevPrice = formatMinorMoney(mon.previousPriceMinorUnits, mon.currencyFractionDigits, mon.currency);
    const origPrice = formatMinorMoney(mon.originalPriceMinorUnits, mon.currencyFractionDigits, mon.currency);
    const obsList = obsByMonitor.get(String(mon._id)) || [];
    const latestObs = obsList.find(o => o.status === 'observed') || obsList[0] || null;

    let discountPct = mon.discountPercent != null ? Number(mon.discountPercent) : (latestObs?.discountPercent ?? null);
    if (discountPct === null && origPrice && curPrice && origPrice.major > curPrice.major) {
      discountPct = Number((((origPrice.major - curPrice.major) / origPrice.major) * 100).toFixed(2));
    }

    const stockStr = mon.stockAvailable === true ? 'In stock' : (mon.stockAvailable === false ? 'Out of stock' : 'Unknown');
    normalizedProducts.push({
      productId: `ECOM-${String(mon._id).slice(-8).toUpperCase()}`,
      sourceKind: 'ecommerce_monitor',
      documentId: null,
      monitorId: String(mon._id),
      productName: mon.productName,
      sourceUrl: mon.productUrl,
      website: mon.websiteDomain || safeDomainFromUrl(mon.productUrl),
      numericPrice: curPrice?.major ?? null,
      formattedPrice: curPrice?.formatted || null,
      previousPrice: prevPrice?.formatted || null,
      originalPrice: origPrice?.formatted || null,
      currency: mon.currency,
      discountPercent: discountPct,
      promotionText: mon.promotionText || latestObs?.promotionText || null,
      priceDirection: mon.priceDirection || null,
      stockAvailable: mon.stockAvailable,
      stockStatus: stockStr,
      collectedAt: mon.lastObservedAt || mon.updatedAt || mon.createdAt,
      historyPoints: obsList
        .filter(o => o.status === 'observed' && o.priceMinorUnits != null)
        .slice(0, 12)
        .map(o => ({
          price: formatMinorMoney(o.priceMinorUnits, o.currencyFractionDigits, o.currency)?.major ?? null,
          formattedPrice: formatMinorMoney(o.priceMinorUnits, o.currencyFractionDigits, o.currency)?.formatted ?? null,
          discountPercent: o.discountPercent ?? null,
          stockAvailable: o.stockAvailable,
          completedAt: o.completedAt || o.scheduledAt,
        })),
    });

    const warnings = [];
    if (mon.lastFailureCategory) warnings.push(`failure_${mon.lastFailureCategory}`);
    if (curPrice === null) warnings.push('no_observed_price_yet');
    const collectedTs = mon.lastObservedAt || latestObs?.completedAt || mon.updatedAt || mon.createdAt;
    const latestTaskId = latestObs?.taskId ? String(latestObs.taskId) : null;

    return {
      evidenceId: `EV-EC${String(mon._id).slice(-6).toUpperCase()}`,
      clientId: ownerIdStr,
      projectId: projIdStr,
      kind: 'ecommerce_product',
      documentId: null,
      sourceUrl: mon.productUrl,
      website: mon.websiteDomain || safeDomainFromUrl(mon.productUrl),
      title: mon.productName,
      collectedAt: collectedTs,
      collectionTimestamp: collectedTs,
      collectionMethod: 'android_node_ecommerce_monitor',
      service: 'ECOMMERCE_MONITOR',
      serviceType: 'ECOMMERCE_MONITOR',
      taskId: latestTaskId,
      collectionTaskId: latestTaskId,
      provenance: {
        nodeRef: null,
        region: latestObs?.nodeRegion || mon.targetRegion || null,
        taskStatus: latestObs?.status || mon.status,
      },
      nodeProvenance: {
        nodeRef: null,
        region: latestObs?.nodeRegion || mon.targetRegion || null,
        exitCountryCode: null,
        detectionMethod: 'android_node_monitor',
        taskStatus: latestObs?.status || mon.status,
      },
      excerpt: collapseSafeText(
        `${mon.productName}: ${curPrice?.formatted || 'Price pending'}${discountPct != null ? ` (${discountPct}% discount)` : ''} · Stock: ${stockStr}${mon.promotionText ? ` · Offer: ${mon.promotionText}` : ''}`,
        600
      ),
      structuredData: {
        productName: mon.productName,
        currency: mon.currency,
        currentPrice: curPrice?.formatted || null,
        numericPrice: curPrice?.major ?? null,
        previousPrice: prevPrice?.formatted || null,
        originalPrice: origPrice?.formatted || null,
        discountPercent: discountPct,
        priceDirection: mon.priceDirection,
        stockAvailable: mon.stockAvailable,
        stockStatus: stockStr,
        completedRuns: mon.completedRuns ?? 0,
      },
      originalEvidenceRef: {
        collection: 'EcommerceMonitor',
        recordId: String(mon._id),
        monitorId: String(mon._id),
        taskId: latestTaskId,
        artifactId: null,
        rawStorageKey: null,
        screenshotEndpoint: null,
      },
      screenshotRef: null,
      processingStatus: curPrice ? 'observed' : mon.status,
      warnings,
      extractionWarnings: warnings,
      quality: { level: curPrice ? 'high' : 'low', meaning: QUALITY_DEFINITIONS.meaning },
    };
  });

  // 4. Client-owned Content Change Monitors
  const runsByContentMon = new Map();
  for (const r of contentRuns) {
    const k = String(r.monitorId);
    if (!runsByContentMon.has(k)) runsByContentMon.set(k, []);
    runsByContentMon.get(k).push(r);
  }

  const contentEvidenceItems = contentMonitors.map((mon) => {
    const runs = runsByContentMon.get(String(mon._id)) || [];
    const latestRun = runs[0] || null;
    const collectedTs = mon.lastRunAt || latestRun?.completedAt || mon.updatedAt || mon.createdAt;
    const latestTaskId = latestRun?.taskId ? String(latestRun.taskId) : null;
    const warnings = [];
    if (latestRun?.errorReason) warnings.push('latest_run_error');

    return {
      evidenceId: `EV-CC${String(mon._id).slice(-6).toUpperCase()}`,
      clientId: ownerIdStr,
      projectId: projIdStr,
      kind: 'content_change',
      documentId: null,
      sourceUrl: mon.targetUrl,
      website: safeDomainFromUrl(mon.targetUrl),
      title: `Content Version Monitor — ${safeDomainFromUrl(mon.targetUrl) || mon.targetUrl}`,
      collectedAt: collectedTs,
      collectionTimestamp: collectedTs,
      collectionMethod: 'android_node_content_change_monitor',
      service: 'CONTENT_CHANGE_MONITOR',
      serviceType: 'CONTENT_CHANGE_MONITOR',
      taskId: latestTaskId,
      collectionTaskId: latestTaskId,
      provenance: {
        nodeRef: null,
        region: latestRun?.nodeRegion || mon.targetRegion || null,
        taskStatus: latestRun?.status || mon.status,
      },
      nodeProvenance: {
        nodeRef: null,
        region: latestRun?.nodeRegion || mon.targetRegion || null,
        exitCountryCode: null,
        detectionMethod: 'android_node_monitor',
        taskStatus: latestRun?.status || mon.status,
      },
      excerpt: collapseSafeText(
        `Change status: ${mon.changeStatus || 'pending_baseline'} (${mon.totalChanges ?? 0} total change(s) across ${mon.completedRuns ?? 0} run(s)). ${mon.lastContentPreview || ''}`,
        600
      ),
      structuredData: {
        changeStatus: mon.changeStatus,
        totalChanges: mon.totalChanges ?? 0,
        completedRuns: mon.completedRuns ?? 0,
        baselineContentHash: mon.baselineContentHash,
        lastContentHash: mon.lastContentHash,
        baselinePreview: collapseSafeText(mon.baselineContentPreview || '', 300),
        latestPreview: collapseSafeText(mon.lastContentPreview || '', 300),
      },
      originalEvidenceRef: {
        collection: 'ContentChangeMonitor',
        recordId: String(mon._id),
        monitorId: String(mon._id),
        taskId: latestTaskId,
        artifactId: null,
        rawStorageKey: null,
        screenshotEndpoint: null,
      },
      screenshotRef: null,
      processingStatus: mon.completedRuns > 0 ? 'verified' : mon.status,
      warnings,
      extractionWarnings: warnings,
      quality: { level: mon.completedRuns > 0 ? 'high' : 'low', meaning: QUALITY_DEFINITIONS.meaning },
    };
  });

  // 5. Client-owned Regional Uptime Monitors
  const runsByUptimeMon = new Map();
  for (const r of uptimeRuns) {
    const k = String(r.monitorId);
    if (!runsByUptimeMon.has(k)) runsByUptimeMon.set(k, []);
    runsByUptimeMon.get(k).push(r);
  }

  const uptimeSummaries = [];
  const uptimeEvidenceItems = uptimeMonitors.map((mon) => {
    const runs = runsByUptimeMon.get(String(mon._id)) || [];
    const measured = runs.filter(r => (r.status === 'completed' || r.status === 'failed') && !isUptimeCheckError(r));
    const upCount = measured.filter(r => r.availabilitySuccess === true).length;
    const uptimePct = measured.length > 0 ? Number(((upCount / measured.length) * 100).toFixed(2)) : null;
    const latencies = measured.map(r => r.responseLatencyMs).filter(v => typeof v === 'number' && Number.isFinite(v));
    const avgLatencyMs = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;
    const incidents = measured.filter(r => r.availabilitySuccess === false);
    const latestRun = runs[0] || null;
    const latestTaskId = latestRun?.taskId ? String(latestRun.taskId) : null;
    const collectedTs = mon.lastRunAt || latestRun?.completedAt || mon.updatedAt || mon.createdAt;

    const summaryObj = {
      monitorId: String(mon._id),
      targetUrl: mon.targetUrl,
      targetRegion: mon.targetRegion,
      expectedStatusCode: mon.expectedStatusCode,
      uptimePercentage: uptimePct,
      averageLatencyMs: avgLatencyMs,
      measuredRuns: measured.length,
      incidentCount: incidents.length,
      recentIncidents: incidents.slice(0, 5).map(inc => ({
        sequence: inc.sequence,
        httpStatus: inc.httpStatus,
        errorReason: inc.errorReason || 'Status mismatch or unreachable',
        completedAt: inc.completedAt || inc.scheduledAt,
      })),
    };
    uptimeSummaries.push(summaryObj);

    const warnings = incidents.length > 0 ? [`${incidents.length}_downtime_incident(s)`] : [];
    return {
      evidenceId: `EV-UP${String(mon._id).slice(-6).toUpperCase()}`,
      clientId: ownerIdStr,
      projectId: projIdStr,
      kind: 'uptime_history',
      documentId: null,
      sourceUrl: mon.targetUrl,
      website: safeDomainFromUrl(mon.targetUrl),
      title: `Regional Uptime (${mon.targetRegion}) — ${safeDomainFromUrl(mon.targetUrl) || mon.targetUrl}`,
      collectedAt: collectedTs,
      collectionTimestamp: collectedTs,
      collectionMethod: 'android_node_uptime_monitor',
      service: 'REGIONAL_UPTIME_MONITOR',
      serviceType: 'REGIONAL_UPTIME_MONITOR',
      taskId: latestTaskId,
      collectionTaskId: latestTaskId,
      provenance: {
        nodeRef: null,
        region: latestRun?.nodeRegion || mon.targetRegion || null,
        taskStatus: latestRun?.status || mon.status,
      },
      nodeProvenance: {
        nodeRef: null,
        region: latestRun?.nodeRegion || mon.targetRegion || null,
        exitCountryCode: null,
        detectionMethod: 'android_node_monitor',
        taskStatus: latestRun?.status || mon.status,
      },
      excerpt: collapseSafeText(
        `Region ${mon.targetRegion}: Uptime ${uptimePct != null ? `${uptimePct}%` : 'pending'} across ${measured.length} measured probe(s), avg latency ${avgLatencyMs != null ? `${avgLatencyMs}ms` : 'n/a'}, incidents: ${incidents.length}.`,
        600
      ),
      structuredData: summaryObj,
      originalEvidenceRef: {
        collection: 'RegionalUptimeMonitor',
        recordId: String(mon._id),
        monitorId: String(mon._id),
        taskId: latestTaskId,
        artifactId: null,
        rawStorageKey: null,
        screenshotEndpoint: null,
      },
      screenshotRef: null,
      processingStatus: measured.length > 0 ? 'verified' : mon.status,
      warnings,
      extractionWarnings: warnings,
      quality: { level: measured.length > 0 ? 'high' : 'low', meaning: QUALITY_DEFINITIONS.meaning },
    };
  });

  // 6. Client-owned SSL Certificate Monitors
  const runsBySslMon = new Map();
  for (const r of sslRuns) {
    const k = String(r.monitorId);
    if (!runsBySslMon.has(k)) runsBySslMon.set(k, []);
    runsBySslMon.get(k).push(r);
  }

  const sslEvidenceItems = sslMonitors.map((mon) => {
    const runs = runsBySslMon.get(String(mon._id)) || [];
    const latestRun = runs[0] || null;
    const latestTaskId = latestRun?.taskId ? String(latestRun.taskId) : null;
    const collectedTs = mon.lastRunAt || latestRun?.completedAt || mon.updatedAt || mon.createdAt;
    const warnings = [];
    if (mon.lastTrusted === false) warnings.push('untrusted_certificate');
    if (typeof mon.lastDaysRemaining === 'number' && mon.lastDaysRemaining <= mon.warningDays) {
      warnings.push(`expiring_within_${mon.warningDays}_days`);
    }
    if (mon.certificateChanged) warnings.push('certificate_fingerprint_changed');

    return {
      evidenceId: `EV-SL${String(mon._id).slice(-6).toUpperCase()}`,
      clientId: ownerIdStr,
      projectId: projIdStr,
      kind: 'ssl_certificate',
      documentId: null,
      sourceUrl: mon.targetUrl,
      website: mon.hostname || safeDomainFromUrl(mon.targetUrl),
      title: `SSL Certificate — ${mon.hostname}`,
      collectedAt: collectedTs,
      collectionTimestamp: collectedTs,
      collectionMethod: 'android_node_ssl_monitor',
      service: 'SSL_CERTIFICATE_CHECK',
      serviceType: 'SSL_CERTIFICATE_CHECK',
      taskId: latestTaskId,
      collectionTaskId: latestTaskId,
      provenance: {
        nodeRef: null,
        region: latestRun?.nodeRegion || mon.targetRegion || null,
        taskStatus: latestRun?.status || mon.status,
      },
      nodeProvenance: {
        nodeRef: null,
        region: latestRun?.nodeRegion || mon.targetRegion || null,
        exitCountryCode: null,
        detectionMethod: 'android_node_monitor',
        taskStatus: latestRun?.status || mon.status,
      },
      excerpt: collapseSafeText(
        `Host ${mon.hostname}: status=${mon.lastCertificateStatus || 'pending'}, trusted=${mon.lastTrusted ?? 'n/a'}, daysRemaining=${mon.lastDaysRemaining ?? 'n/a'}, issuer=${mon.lastIssuer || 'n/a'}, protocol=${mon.lastTlsProtocol || 'n/a'}.`,
        600
      ),
      structuredData: {
        hostname: mon.hostname,
        certificateStatus: mon.lastCertificateStatus,
        trusted: mon.lastTrusted,
        daysRemaining: mon.lastDaysRemaining,
        issuer: mon.lastIssuer,
        subject: mon.lastSubject,
        tlsProtocol: mon.lastTlsProtocol,
        certificateChanged: mon.certificateChanged,
        completedRuns: mon.completedRuns ?? 0,
      },
      originalEvidenceRef: {
        collection: 'SslCertificateMonitor',
        recordId: String(mon._id),
        monitorId: String(mon._id),
        taskId: latestTaskId,
        artifactId: null,
        rawStorageKey: null,
        screenshotEndpoint: null,
      },
      screenshotRef: null,
      processingStatus: mon.completedRuns > 0 ? 'verified' : mon.status,
      warnings,
      extractionWarnings: warnings,
      quality: { level: mon.completedRuns > 0 ? 'high' : 'low', meaning: QUALITY_DEFINITIONS.meaning },
    };
  });

  const allItems = [
    ...docEvidenceItems,
    ...taskEvidenceItems,
    ...ecommerceEvidenceItems,
    ...contentEvidenceItems,
    ...uptimeEvidenceItems,
    ...sslEvidenceItems,
  ]
    .sort((a, b) => new Date(b.collectedAt || 0).getTime() - new Date(a.collectedAt || 0).getTime())
    .slice(0, maxItems);

  return {
    clientId: ownerIdStr,
    projectId: projIdStr,
    generatedAt: new Date().toISOString(),
    evidence: allItems,
    products: normalizedProducts,
    uptimeSummaries,
    performanceSummaries,
    accessibilityAudits,
    localizationAudits,
    documents: docs,
    projectTasks,
    qualityDefinitions: QUALITY_DEFINITIONS,
    counts: {
      evidence: allItems.length,
      documents: docs.length,
      products: normalizedProducts.length,
      ecommerceMonitors: ecommerceMonitors.length,
      contentChangeMonitors: contentMonitors.length,
      uptimeMonitors: uptimeMonitors.length,
      sslMonitors: sslMonitors.length,
      performanceTasks: performanceSummaries.length,
      accessibilityTasks: accessibilityAudits.length,
      localizationTasks: localizationAudits.length,
      nodeTasks: projectTasks.length,
      failedTasks: projectTasks.filter(t => t.status === 'failed').length,
    },
  };
};
