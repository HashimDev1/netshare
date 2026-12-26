import crypto from "node:crypto";
import { analysePageLoad } from '../services/pageLoadAnalysis.js';
import mongoose from "mongoose";
import TestingTask from "../models/TestingTask.js";
import TaskSession from "../models/TaskSession.js";
import RoutingSession from "../models/RoutingSession.js";
import TaskResult from "../models/TaskResult.js";
import NodeDevice from "../models/NodeDevice.js";
import ParticipationSession from "../models/ParticipationSession.js";
import Wallet from "../models/Wallet.js";
import User from "../models/User.js";
import AdminLog from "../models/AdminLog.js";
import CreditTransaction from "../models/CreditTransaction.js";
import ExecutionSettlement from "../models/ExecutionSettlement.js";
import Notification from "../models/Notification.js";
import RegionalUptimeMonitor from "../models/RegionalUptimeMonitor.js";
import ContentChangeMonitor from "../models/ContentChangeMonitor.js";
import EcommerceMonitor from "../models/EcommerceMonitor.js";
import { failRegionalUptimeRun } from "../services/regionalUptimeMonitorService.js";
import { failContentChangeRun } from "../services/contentChangeMonitorService.js";
import { failEcommerceObservation } from "../services/ecommerceMonitorService.js";
import { failSslCertificateRun } from "../services/sslCertificateMonitorService.js";
import generateSessionToken from "../utils/generateSessionToken.js";
import { findAvailableNode } from "../services/taskAllocationService.js";
import { deductCredits, addCredits, refundFailedTaskCredits, canAfford } from "../services/walletService.js";
import { enqueueTask } from "../services/taskQueueService.js";
import { buildInfrastructureStatus } from "../services/infrastructureStatusService.js";
import { getConnectedNodesList } from "../services/socketService.js";
import { getGeoIpMetadata, resolveSupportedCountry } from "../services/geoIpService.js";
import { getDevLocalhostDeviceRegion, isEligibleDevLocalhostNode } from "../config/localhostDevHelper.js";
import { getGlobalAvailabilitySummary } from "../services/regionAvailabilityService.js";
import { calculateReward } from "../services/rewardService.js";
import BandwidthUsage from "../models/BandwidthUsage.js";
import { estimateTaskPrice, PRICING_VERSION } from "../services/pricingService.js";
import { getAiProviderHealth } from "../services/aiProviderService.js";
import { runTransaction, supportsMongoTransactions } from '../lib/mongoTransaction.js';
import { validateTarget } from '../services/targetValidationService.js';
import logger from '../lib/logger.js';
import config from '../config/env.js';
import { summarizeResult } from '../services/resultEvidenceService.js';
import { notifyAndPush, emitUserEvent } from '../services/notificationService.js';
import { PUBLIC_DATA_FETCH, validatePublicDataFetchSubmission, validatePublicDataFetchTarget } from '../services/publicDataFetchService.js';
import {
  BROWSER_PAGE_INSPECT, isBrowserPageInspectAvailable, validateBrowserPageInspectSubmission,
  validateBrowserPageInspectTarget, getBrowserInspectCapabilities, compareBrowserInspections,
} from '../services/browserPageInspectService.js';
import SslCertificateMonitor from "../models/SslCertificateMonitor.js";
import { SSL_CERTIFICATE_CHECK, validateSslCheckSubmission, validateSslCheckTarget } from "../services/sslCheckService.js";
import {
  analyzeSinglePerformanceTask,
  summarizePerformanceGroup,
  buildPerformanceReportExport,
} from "../services/performanceAnalysisService.js";
import {
  buildAccessibilityReportExport,
  buildAccessibilityReportFromTaskResult,
  compareAccessibilityReports,
} from "../services/accessibilityAnalysisService.js";
import {
  EXECUTION_MODES,
  getExecutionArchitectureCapabilities,
  normalizeExecutionSource,
} from "../services/unifiedExecutionService.js";
import { isCloudLighthouseRun } from "../services/cloudPerformanceService.js";
import {
  buildExecutionPlan,
  getServiceAvailabilitySnapshot,
  getServiceCapabilityRegistry,
} from "../services/executionPlannerService.js";
import {
  ALLOCATION_STRATEGIES,
  createGroupExecutions,
  getExecutionGroupSummary,
  normalizeAllocationStrategy,
} from "../services/multiNodeExecutionService.js";
import {
  buildGroupObservations,
  normalizeTaskObservations,
} from "../services/unifiedObservationService.js";
import {
  buildConsolidatedReport,
  buildConsolidatedReportExport,
} from "../services/consolidatedReportService.js";

const TRANSACTIONS_UNAVAILABLE_MESSAGE =
  'Task submission is unavailable until MongoDB is configured as a replica set.';

const isValidUrl = (url) => {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
};

const buildBasicCapabilitiesPayload = () => ({
  publicDataFetchEnabled: config.publicDataFetchEnabled === true,
  browserPageInspectEnabled: isBrowserPageInspectAvailable(config.browserPageInspectEnabled),
  browserInspectCapabilities: getBrowserInspectCapabilities(),
  regionalUptimeMonitorEnabled: config.regionalUptimeMonitorEnabled === true,
  contentChangeMonitorEnabled: config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled === true,
  ecommerceMonitorEnabled: config.ecommerceMonitorEnabled === true && config.publicDataFetchEnabled === true,
  sslCertificateMonitorEnabled: config.sslCertificateMonitorEnabled === true,
  sslCertificateCheckEnabled: config.sslCertificateMonitorEnabled === true,
  intelligenceEnabled: config.intelligenceEnabled === true,
  executionArchitecture: getExecutionArchitectureCapabilities(),
  serviceRegistry: getServiceCapabilityRegistry(),
});

const buildCapabilitiesPayload = () => ({
  publicDataFetchEnabled: config.publicDataFetchEnabled === true,
  browserPageInspectEnabled: isBrowserPageInspectAvailable(config.browserPageInspectEnabled),
  browserInspectCapabilities: getBrowserInspectCapabilities(),
  regionalUptimeMonitorEnabled: config.regionalUptimeMonitorEnabled === true,
  contentChangeMonitorEnabled: config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled === true,
  ecommerceMonitorEnabled: config.ecommerceMonitorEnabled === true && config.publicDataFetchEnabled === true,
  sslCertificateMonitorEnabled: config.sslCertificateMonitorEnabled === true,
  sslCertificateCheckEnabled: config.sslCertificateMonitorEnabled === true,
  performanceTestingEnabled: true,
  accessibilityTestingEnabled: true,
  localizationTestingEnabled: true,
  intelligenceEnabled: config.intelligenceEnabled === true,
  allocationMode: config.enableMlAllocation === true ? "ml_primary" : "analytical_fallback",
  mlAllocationEnabled: config.enableMlAllocation === true,
  mlShadowEvaluationEnabled: config.enableMlShadowEvaluation === true,
  mlReadyForProduction: false,
  pricingVersion: PRICING_VERSION,
  executionArchitecture: getExecutionArchitectureCapabilities(),
  serviceRegistry: getServiceCapabilityRegistry(),
});

export const getClientDashboard = async (req, res) => {
  try {
    const clientId = req.user._id;
    const [
      statusCounts,
      wallet,
      recentTransactions,
      unreadNotifications,
      recentNotifications,
      uptimeCounts,
      contentCounts,
      ecommerceCounts,
      sslCounts,
    ] = await Promise.all([
      TestingTask.aggregate([
        { $match: { clientId } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Wallet.findOne({ userId: clientId }).lean(),
      CreditTransaction.find({ userId: clientId }).sort({ createdAt: -1, _id: -1 }).limit(8).lean(),
      Notification.countDocuments({ userId: clientId, status: "unread" }),
      Notification.find({ userId: clientId }).sort({ createdAt: -1, _id: -1 }).limit(5).lean(),
      RegionalUptimeMonitor.aggregate([{ $match: { clientId } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
      ContentChangeMonitor.aggregate([{ $match: { clientId } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
      EcommerceMonitor.aggregate([{ $match: { clientId } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
      SslCertificateMonitor.aggregate([{ $match: { clientId } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    ]);

    const taskBreakdown = { totalTasks: 0, pendingTasks: 0, assignedTasks: 0, runningTasks: 0, activeTasks: 0, completedTasks: 0, failedTasks: 0, cancelledTasks: 0 };
    for (const row of statusCounts) {
      taskBreakdown.totalTasks += row.count;
      if (["pending", "assigned", "running"].includes(row._id)) taskBreakdown.activeTasks += row.count;
      if (row._id === "pending") taskBreakdown.pendingTasks += row.count;
      if (row._id === "assigned") taskBreakdown.assignedTasks += row.count;
      if (row._id === "running") taskBreakdown.runningTasks += row.count;
      if (["completed", "settled"].includes(row._id)) taskBreakdown.completedTasks += row.count;
      if (row._id === "failed") taskBreakdown.failedTasks += row.count;
      if (row._id === "cancelled") taskBreakdown.cancelledTasks += row.count;
    }

    const summarizeMonitor = (rows) => {
      const out = { total: 0, active: 0, paused: 0, completed: 0, cancelled: 0 };
      for (const row of rows) {
        out.total += row.count;
        if (row._id === "active") out.active += row.count;
        else if (row._id === "paused") out.paused += row.count;
        else if (["completed", "budget_exhausted"].includes(row._id)) out.completed += row.count;
        else if (row._id === "cancelled") out.cancelled += row.count;
      }
      return out;
    };

    const monitors = {
      uptime: summarizeMonitor(uptimeCounts),
      contentChange: summarizeMonitor(contentCounts),
      ecommerce: summarizeMonitor(ecommerceCounts),
      ssl: summarizeMonitor(sslCounts),
    };
    monitors.totalActive = monitors.uptime.active + monitors.contentChange.active + monitors.ecommerce.active + monitors.ssl.active;

    return res.json({
      activeTasks: taskBreakdown.activeTasks,
      completedTasks: taskBreakdown.completedTasks,
      failedTasks: taskBreakdown.failedTasks,
      cancelledTasks: taskBreakdown.cancelledTasks,
      totalTasks: taskBreakdown.totalTasks,
      taskBreakdown,
      availableCredits: wallet?.balance || 0,
      spentCredits: wallet?.spentCredits || 0,
      recentTransactions,
      monitors,
      unreadNotifications,
      recentNotifications,
      capabilities: buildCapabilitiesPayload(),
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch client dashboard",
      error: error.message,
    });
  }
};

export const getTaskCapabilities = (req, res) => res.json(
  req?.query?.includeMeta === "1" && req.user?.role === "admin"
    ? buildCapabilitiesPayload()
    : buildBasicCapabilitiesPayload()
);

export const getServiceStatus = async (req, res) => {
  try {
    const isAdmin = req.user?.role === "admin";
    const isRestricted = req.user?.status === "restricted";
    const connectedNodesCount = getConnectedNodesList().length;
    const availSummary = await getGlobalAvailabilitySummary();
    const eligibleNodesCount = Number(availSummary?.totalEligibleNodes || 0);
    const services = getServiceAvailabilitySnapshot({
      availSummary,
      connectedNodesCount,
      isRestricted,
    });

    const payload = {
      source: "live_backend_config",
      connectedNodesCount,
      eligibleNodesCount,
      cloudExecutionEnabled: Boolean(config.hybrid?.cloudExecutionEnabled),
      serverBrowserEnabled: Boolean(config.hybrid?.serverBrowserEnabled),
      services,
      serviceRegistry: getServiceCapabilityRegistry(),
      executionArchitecture: getExecutionArchitectureCapabilities(),
    };

    if (isAdmin) {
      const geoMeta = getGeoIpMetadata();
      const infraReport = await buildInfrastructureStatus({
        refresh: true,
        includeDetails: true,
      });
      payload.geoIpDatabase = {
        provider: geoMeta?.provider || "Unknown",
        versionId: geoMeta?.versionId || "",
      };
      payload.capabilities = buildCapabilitiesPayload();
      payload.infrastructure = infraReport.infrastructure;
      payload.infrastructureSummary = infraReport.summary;
    }

    return res.json(payload);
  } catch (error) {
    return res.status(500).json({ message: "Failed to inspect service availability", error: error.message });
  }
};

export const createTask = async (req, res) => {
  try {
    const {
      targetUrl: rawTargetUrl,
      targetUrls,
      serviceType,
      targetRegion,
      targetRegions,
      executionLimit: requestedExecutionLimit,
      nodeCount = 1,
      allocationStrategy: rawAllocationStrategy = null,
      distributionMode = null,
      preferredNetworkTypes = [],
      requireDistinctNetworks = false,
      executionMode: rawExecutionMode,
      executionSource: rawExecutionSourceLegacy,
      externalProvider: rawExternalProvider = null,
      objective = "",
      method = 'GET',
      timeoutMs = 25000,
      repeatIntervalMs = 0,
      maxCreditBudget = null,
      performanceProfile: rawPerformanceProfile = null,
    } = req.body;
    // Reassigned below: cloud performance tasks are a single Lighthouse run (see cloudPerformanceService).
    let executionLimit = requestedExecutionLimit;
    const rawExecutionSource = rawExecutionMode ?? rawExecutionSourceLegacy ?? EXECUTION_MODES.NODE;
    const cleanedUrlsList = Array.isArray(targetUrls) && targetUrls.length > 0
      ? [...new Set(targetUrls.map((u) => String(u || "").trim()).filter(Boolean))].slice(0, 25)
      : (rawTargetUrl ? [String(rawTargetUrl).trim()] : []);
    const targetUrl = cleanedUrlsList[0] || "";
    let requestedMode = String(rawExecutionSource || EXECUTION_MODES.NODE).trim().toLowerCase();
    let plannedExecution = null;
    const normalizedExternalProviderInitial = rawExternalProvider && ["globalping", "pagespeed", "ripe_atlas"].includes(String(rawExternalProvider).toLowerCase())
      ? String(rawExternalProvider).toLowerCase()
      : null;

    if (requestedMode === 'auto') {
      try {
        plannedExecution = await buildExecutionPlan({
          objective,
          serviceType,
          targetUrl,
          targetRegion: targetRegion === 'Auto' ? '' : targetRegion,
          targetRegions,
          executionMode: 'auto',
          externalProvider: normalizedExternalProviderInitial,
          observationCount: executionLimit,
          maxBudgetCredits: maxCreditBudget,
          timeoutMs,
        });
        requestedMode = plannedExecution.approvedMode;
      } catch (planErr) {
        return res.status(planErr.status || 400).json({ message: planErr.message, code: planErr.code });
      }
    }

    const requestedExecutionSource = normalizeExecutionSource(requestedMode);
    if (isCloudLighthouseRun({ serviceType, executionSource: requestedExecutionSource }) && executionLimit) {
      executionLimit = 1; // one PageSpeed Insights / Lighthouse run per task, quoted and charged as one execution
    }
    // Real-device page load is a node sub-option of performance_testing ('network' stays the default).
    if (rawPerformanceProfile !== null && rawPerformanceProfile !== undefined &&
        !['network', 'pageload'].includes(rawPerformanceProfile)) {
      return res.status(400).json({ message: "performanceProfile must be 'network' or 'pageload'" });
    }
    const isPageLoadRequest = serviceType === 'performance_testing' && rawPerformanceProfile === 'pageload';
    if (rawPerformanceProfile === 'pageload' && !isPageLoadRequest) {
      return res.status(400).json({ message: 'Page-load mode is only available for performance testing' });
    }
    if (isPageLoadRequest) {
      if (![EXECUTION_MODES.NODE, EXECUTION_MODES.HYBRID].includes(requestedExecutionSource)) {
        return res.status(400).json({ message: 'Real-device page load runs on an Android node (or hybrid with cloud)' });
      }
      if ((Array.isArray(targetRegions) && new Set(targetRegions).size > 1) || cleanedUrlsList.length > 1 ||
          Number(nodeCount || 1) > 1 || distributionMode === 'multi_node' || rawExternalProvider) {
        return res.status(400).json({ message: 'Real-device page load supports one URL, one region and one node per task' });
      }
      if (String(method || 'GET').toUpperCase() !== 'GET') {
        return res.status(400).json({ message: 'Real-device page load only supports GET' });
      }
      executionLimit = 1; // one cold page load per task
    }
    const performanceProfile = isPageLoadRequest ? 'pageload' : (serviceType === 'performance_testing' ? 'network' : undefined);
    const normalizedExternalProvider =
      plannedExecution?.coverageSummary?.externalProvider || normalizedExternalProviderInitial;
    const registryEntry = getServiceCapabilityRegistry()[serviceType];
    if (registryEntry && !registryEntry.supportedModes.includes(requestedExecutionSource)) {
      return res.status(400).json({
        message: `Execution mode '${requestedExecutionSource}' is not supported for '${serviceType}'.`,
      });
    }
    if (serviceType === BROWSER_PAGE_INSPECT && requestedExecutionSource === EXECUTION_MODES.CLOUD && !config.hybrid?.serverBrowserEnabled) {
      return res.status(400).json({
        message: "Cloud execution is not available for Browser Page Inspection on this deployment; use an Android Node or PageSpeed Insights external mode.",
      });
    }
    const resolvedTargetRegion = (targetRegion && targetRegion !== 'Auto')
      ? String(targetRegion).trim()
      : (plannedExecution?.coverageSummary?.targetRegions?.[0] ||
        (requestedExecutionSource === EXECUTION_MODES.CLOUD ? 'Cloud' : (requestedExecutionSource === EXECUTION_MODES.EXTERNAL ? 'Global' : '')));
    const normalizedRegions = Array.isArray(targetRegions) && targetRegions.length > 0
      ? [...new Set(targetRegions.map((r) => String(r).trim()).filter(Boolean))]
      : (resolvedTargetRegion ? [resolvedTargetRegion] : []);
    const primaryRegion = normalizedRegions[0] || resolvedTargetRegion;
const rawIdemKey = req.get?.("Idempotency-Key") || req.headers?.["idempotency-key"];
let clientRequestKey;
let requestHash;
if (rawIdemKey !== undefined && rawIdemKey !== "") {
  if (typeof rawIdemKey !== "string" || !/^[A-Za-z0-9._:-]{8,100}$/.test(rawIdemKey)) {
    return res.status(400).json({ message: "Invalid Idempotency-Key header" });
  }
  clientRequestKey = rawIdemKey;
  requestHash = crypto
    .createHash("sha256")
    .update(JSON.stringify({
      targetUrl,
      serviceType,
      targetRegion: primaryRegion,
      targetRegions: normalizedRegions,
      executionSource: requestedExecutionSource,
      externalProvider: normalizedExternalProvider,
      method,
      timeoutMs: Number(timeoutMs),
      repeatIntervalMs: Number(repeatIntervalMs),
      executionLimit: Number(executionLimit),
      browserPageInspect: serviceType === BROWSER_PAGE_INSPECT ? (req.body?.browserPageInspect || null) : null,
      ...(isPageLoadRequest ? { performanceProfile } : {}),
    }))
    .digest("hex");
}

if (!targetUrl || !serviceType || !primaryRegion || !executionLimit) {
  return res.status(400).json({
    message:
      "targetUrl, serviceType, targetRegion and executionLimit are required",
  });
}

let browserOptions = null;
if (serviceType === PUBLIC_DATA_FETCH) {
  if (!config.publicDataFetchEnabled) return res.status(404).json({ message: 'Service unavailable' });
  try {
    validatePublicDataFetchSubmission(req.body);
    await validatePublicDataFetchTarget(targetUrl);
  } catch (error) { return res.status(400).json({ message: error.message }); }
} else if (serviceType === BROWSER_PAGE_INSPECT) {
  if (!isBrowserPageInspectAvailable(config.browserPageInspectEnabled)) {
    return res.status(404).json({ message: 'Service unavailable' });
  }
  try {
    browserOptions = validateBrowserPageInspectSubmission(req.body);
    await validateBrowserPageInspectTarget(targetUrl);
  } catch (error) { return res.status(400).json({ message: error.message }); }
} else if (serviceType === SSL_CERTIFICATE_CHECK) {
  if (config.sslCertificateMonitorEnabled !== true) {
    return res.status(404).json({ message: 'Service unavailable' });
  }
  try {
    validateSslCheckSubmission(req.body);
    await validateSslCheckTarget(targetUrl);
  } catch (error) { return res.status(400).json({ message: error.message }); }
}

if (!isValidUrl(targetUrl)) {
  return res.status(400).json({ message: "Invalid target URL" });
}
for (const u of cleanedUrlsList) {
  if (!isValidUrl(u)) return res.status(400).json({ message: `Invalid target URL: ${u}` });
  const check = await validateTarget(u);
  if (!check.valid) return res.status(400).json({ message: `Target rejected: ${check.reason}` });
}

if (!supportsMongoTransactions()) {
  return res.status(503).json({ message: TRANSACTIONS_UNAVAILABLE_MESSAGE });
}

if (clientRequestKey) {
  const priorTask = await TestingTask.findOne({ clientId: req.user._id, clientRequestKey });
  if (priorTask) {
    if (priorTask.requestHash !== requestHash) {
      return res.status(409).json({ message: "Idempotency-Key already used for a different task submission" });
    }
    return res.status(200).json({
      message: "Existing task returned for idempotent submission",
      task: priorTask,
      deduplicated: true,
    });
  }
}

const normalizedStrategy = normalizeAllocationStrategy({
  allocationStrategy: rawAllocationStrategy,
  distributionMode,
  nodeCount,
  targetUrls: cleanedUrlsList,
  targetRegions: normalizedRegions,
});
const isGroupStrategy =
  requestedExecutionSource !== EXECUTION_MODES.HYBRID &&
  normalizedStrategy !== ALLOCATION_STRATEGIES.SINGLE_NODE &&
  (cleanedUrlsList.length > 1 || Number(nodeCount) > 1 || normalizedRegions.length > 1 || (distributionMode === "multi_node" && Number(executionLimit) > 1));

if (isGroupStrategy) {
  const groupResult = await createGroupExecutions({
    clientId: req.user._id,
    serviceType,
    targetUrl,
    targetUrls: cleanedUrlsList,
    targetRegion: primaryRegion,
    targetRegions: normalizedRegions,
    allocationStrategy: normalizedStrategy,
    nodeCount: Number(nodeCount || 1),
    executionLimit: Number(executionLimit || 1),
    method: serviceType === 'performance_testing' ? String(method || 'GET').toUpperCase() : 'GET',
    timeoutMs: serviceType === 'performance_testing' ? Math.min(30000, Math.max(1000, Number(timeoutMs || 25000))) : 25000,
    repeatIntervalMs: serviceType === 'performance_testing' ? Math.min(10000, Math.max(0, Number(repeatIntervalMs || 0))) : 0,
    executionSource: requestedExecutionSource,
    externalProvider: normalizedExternalProvider,
    preferredNetworkTypes,
    requireDistinctNetworks,
    maxCreditBudget,
    browserOptions: serviceType === BROWSER_PAGE_INSPECT ? browserOptions : null,
    clientRequestKey,
    requestHash,
  });

  emitUserEvent(req.user._id, "wallet:updated", { reason: "task_reserved" });
  return res.status(201).json({
    message: `Submitted ${groupResult.tasks.length} ${normalizedStrategy.replace(/_/g, " ")} child task(s)`,
    task: groupResult.tasks[0],
    tasks: groupResult.tasks,
    executionGroupId: groupResult.executionGroupId,
    allocationStrategy: normalizedStrategy,
    queue: groupResult.queueResults[0],
    pricing: {
      ...groupResult.primaryQuote,
      quote: {
        ...groupResult.primaryQuote?.quote,
        totalCredits: groupResult.totalCost,
        childCount: groupResult.tasks.length,
      },
    },
  });
}

const regionQuotes = await Promise.all(
  normalizedRegions.map((reg) =>
    estimateTaskPrice({
      targetRegion: reg,
      executionLimit: Number(executionLimit),
      serviceType,
      estimatedBandwidthMB: Number(req.body?.estimatedBandwidthMB || 0),
      // Page load on a node is its own price line; in hybrid the node branch is priced as a node run.
      executionMode: isPageLoadRequest ? EXECUTION_MODES.NODE : requestedExecutionSource,
      performanceProfile,
    })
  )
);
const pricing = regionQuotes[0];
const isHybridMode = requestedExecutionSource === EXECUTION_MODES.HYBRID;
// Hybrid page load = node page-load branch + one cloud Lighthouse branch, each at its own price.
const hybridCloudPricing = isHybridMode && isPageLoadRequest
  ? await estimateTaskPrice({
    targetRegion: 'Cloud', executionLimit: 1, serviceType, executionMode: EXECUTION_MODES.CLOUD,
  })
  : null;
const isMultiRegionBatch = !isHybridMode && serviceType === 'performance_testing' && normalizedRegions.length > 1;
const estimatedCost = isMultiRegionBatch
  ? regionQuotes.reduce((sum, q) => sum + q.quote.totalCredits, 0)
  : (isHybridMode
    ? (hybridCloudPricing
      ? pricing.quote.totalCredits + hybridCloudPricing.quote.totalCredits
      : pricing.quote.totalCredits * (normalizedExternalProvider ? 3 : 2))
    : pricing.quote.totalCredits);
if (maxCreditBudget !== null && maxCreditBudget !== undefined && Number(maxCreditBudget) < estimatedCost) {
  return res.status(400).json({
    message: `Estimated cost (${estimatedCost} credits) exceeds your maximum budget (${maxCreditBudget} credits).`,
  });
}
const isMultiNodePool =
  !isHybridMode &&
  !isMultiRegionBatch &&
  req.body?.distributionMode === "multi_node" &&
  Number(executionLimit) > 1 &&
  ["performance_testing", "accessibility_testing", "localization_testing"].includes(serviceType);
const executionGroupId = (isHybridMode || isMultiNodePool || isMultiRegionBatch) ? new mongoose.Types.ObjectId() : null;

const wallet = await Wallet.findOne({ userId: req.user._id });

if (!canAfford(wallet, estimatedCost)) {
  return res.status(400).json({
    message: "Insufficient credits. Please add credits to your wallet.",
  });
}

const normalizedMethod = serviceType === 'performance_testing'
  ? String(method || 'GET').toUpperCase()
  : 'GET';
const safeTimeoutMs = serviceType === 'performance_testing'
  ? Math.min(30000, Math.max(1000, Number(timeoutMs || 25000)))
  : 25000;
const safeRepeatIntervalMs = serviceType === 'performance_testing'
  ? Math.min(10000, Math.max(0, Number(repeatIntervalMs || 0)))
  : 0;

const createdTasks = await runTransaction(async session => {
  const owner = await User.findOneAndUpdate({
    _id: req.user._id, status: 'active', isVerified: true,
    role: { $in: ['platform_client', 'both'] }
  }, { $set: { updatedAt: new Date() } }, { session });
  if (!owner) throw Object.assign(new Error('Account cannot submit tasks'), { status: 403 });

  if (isHybridMode) {
    const hybridSpecs = [
      {
        source: EXECUTION_MODES.CLOUD,
        region: 'Cloud',
        provider: null,
      },
      {
        source: EXECUTION_MODES.NODE,
        region: primaryRegion,
        provider: null,
      },
      ...(normalizedExternalProvider
        ? [{
          source: EXECUTION_MODES.EXTERNAL,
          region: primaryRegion || 'Global',
          provider: normalizedExternalProvider,
        }]
        : []),
    ];
    const children = [];
    for (let idx = 0; idx < hybridSpecs.length; idx++) {
      const spec = hybridSpecs[idx];
      const branchQuote = hybridCloudPricing && spec.source === EXECUTION_MODES.CLOUD
        ? hybridCloudPricing.quote : pricing.quote;
      const perBranchCost = branchQuote.totalCredits;
      const branchProfile = spec.source === EXECUTION_MODES.NODE ? performanceProfile : (performanceProfile && 'network');
      const [child] = await TestingTask.create([{
        clientId: req.user._id,
        ...(idx === 0 && clientRequestKey ? { clientRequestKey, requestHash } : {}),
        targetUrl,
        method: normalizedMethod,
        timeoutMs: safeTimeoutMs,
        repeatIntervalMs: safeRepeatIntervalMs,
        serviceType,
        ...(serviceType === BROWSER_PAGE_INSPECT ? { browserPageInspect: browserOptions } : {}),
        ...(branchProfile ? { performanceProfile: branchProfile } : {}),
        targetRegion: spec.region,
        executionLimit: Number(executionLimit),
        executionGroupId,
        executionSource: spec.source,
        requestedExecutionMode: EXECUTION_MODES.HYBRID,
        externalProvider: spec.provider,
        hybridPlan: {
          sources: hybridSpecs.map((s) => s.source),
          branchIndex: idx + 1,
          branchCount: hybridSpecs.length,
        },
        estimatedCost: perBranchCost,
        pricingSnapshot: {
          ...branchQuote,
          groupTotalCredits: estimatedCost,
          branchSource: spec.source,
        },
        status: "pending",
      }], { session });
      await deductCredits({
        userId: req.user._id,
        taskId: child._id,
        category: "task_charge",
        amount: perBranchCost,
        description: `Hybrid ${spec.source} task reserved for ${serviceType} (${idx + 1}/${hybridSpecs.length})`,
        idempotencyKey: `task-submission:${child._id}`,
        session,
      });
      children.push(child);
    }
    return children;
  }

  if (isMultiRegionBatch) {
    const children = [];
    for (let idx = 0; idx < normalizedRegions.length; idx++) {
      const regionName = normalizedRegions[idx];
      const regionPricing = regionQuotes[idx];
      const regionCost = regionPricing.quote.totalCredits;
      const [child] = await TestingTask.create([{
        clientId: req.user._id,
        ...(idx === 0 && clientRequestKey ? { clientRequestKey, requestHash } : {}),
        targetUrl,
        method: normalizedMethod,
        timeoutMs: safeTimeoutMs,
        repeatIntervalMs: safeRepeatIntervalMs,
        serviceType,
        targetRegion: regionName,
        executionLimit: Number(executionLimit),
        executionGroupId,
        estimatedCost: regionCost,
        pricingSnapshot: {
          ...regionPricing.quote,
          groupTotalCredits: estimatedCost,
          groupRegionCount: normalizedRegions.length,
          regionIndex: idx + 1,
        },
        status: "pending",
      }], { session });
      await deductCredits({
        userId: req.user._id,
        taskId: child._id,
        category: "task_charge",
        amount: regionCost,
        description: `Performance test cost deducted for ${regionName} (${idx + 1}/${normalizedRegions.length})`,
        idempotencyKey: `task-submission:${child._id}`,
        session,
      });
      children.push(child);
    }
    return children;
  }

  if (isMultiNodePool) {
    const limit = Number(executionLimit);
    const perExecCost = pricing.quote.perExecutionCredits;
    const children = [];
    for (let idx = 0; idx < limit; idx++) {
      const childSnapshot = {
        ...pricing.quote,
        executionLimit: 1,
        totalCredits: perExecCost,
        groupTotalCredits: estimatedCost,
        groupExecutionLimit: limit,
        executionIndex: idx + 1,
      };
      const [child] = await TestingTask.create([{
        clientId: req.user._id,
        ...(idx === 0 && clientRequestKey ? { clientRequestKey, requestHash } : {}),
        targetUrl,
        method: normalizedMethod,
        timeoutMs: safeTimeoutMs,
        repeatIntervalMs: safeRepeatIntervalMs,
        serviceType,
        targetRegion: primaryRegion,
        executionLimit: 1,
        executionGroupId,
        estimatedCost: perExecCost,
        pricingSnapshot: childSnapshot,
        status: "pending",
      }], { session });
      await deductCredits({
        userId: req.user._id,
        taskId: child._id,
        category: "task_charge",
        amount: perExecCost,
        description: `Task submission cost deducted for ${serviceType} (${idx + 1}/${limit})`,
        idempotencyKey: `task-submission:${child._id}`,
        session,
      });
      children.push(child);
    }
    return children;
  }

  const [singleTask] = await TestingTask.create([{
    clientId: req.user._id,
    ...(clientRequestKey ? { clientRequestKey, requestHash } : {}),
    targetUrl,
    method: normalizedMethod,
    timeoutMs: safeTimeoutMs,
    repeatIntervalMs: safeRepeatIntervalMs,
    serviceType,
    ...(serviceType === BROWSER_PAGE_INSPECT ? { browserPageInspect: browserOptions } : {}),
    ...(performanceProfile ? { performanceProfile } : {}),
    targetRegion: primaryRegion,
    executionLimit,
    executionSource: requestedExecutionSource,
    requestedExecutionMode: String(rawExecutionSource || requestedExecutionSource).trim().toLowerCase() === 'auto' ? 'auto' : requestedExecutionSource,
    externalProvider: requestedExecutionSource === EXECUTION_MODES.EXTERNAL ? (normalizedExternalProvider || "globalping") : null,
    estimatedCost,
    pricingSnapshot: pricing.quote,
    status: "pending",
  }], { session });
  await deductCredits({
    userId: req.user._id,
    taskId: singleTask._id,
    category: "task_charge",
    amount: estimatedCost,
    description: `Task submission cost deducted for ${serviceType}`,
    idempotencyKey: `task-submission:${singleTask._id}`,
    session,
  });
  return [singleTask];
});
const task = createdTasks[0];

// Enqueue task(s) into Redis/in-memory Task Queue for real-time allocation
let queueResult;
try {
  const enqueued = await Promise.all(createdTasks.map((t) => enqueueTask(t)));
  queueResult = enqueued[0];
} catch { queueResult = { queueType: 'persistent-pending', jobId: null }; }

// Log audit record
try {
  await AdminLog.create({
    adminId: req.user._id,
    action: "CREATE_TASK",
    details: `Task created & queued: ${serviceType} on ${targetUrl} (Cost: ${estimatedCost}, Queue: ${queueResult.queueType})`,
    ipAddress: req.ip || "",
  });
} catch {
  // Non-blocking log failure
}

notifyAndPush({
  userId: req.user._id,
  eventKey: `task:${task._id}:pending`,
  type: "task_status",
  title: "Task Submitted",
  relatedType: "task",
  relatedId: task._id,
  message: `Task queued (${task.serviceType}) for ${task.targetRegion}. Reserved ${estimatedCost} credits.`,
}).catch(() => { });
emitUserEvent(req.user._id, "task:status", { taskId: String(task._id), status: "pending", serviceType: task.serviceType, targetRegion: task.targetRegion });
emitUserEvent(req.user._id, "wallet:updated", { reason: "task_reserved" });

return res.status(201).json({
  message: isHybridMode
    ? `Submitted ${createdTasks.length} hybrid child tasks across ${createdTasks.map((t) => t.executionSource).join(", ")}`
    : isMultiRegionBatch
      ? `Submitted ${createdTasks.length} regional performance tasks in parallel batch`
      : "Task submitted and queued for execution",
  task,
  ...(plannedExecution ? { executionPlan: plannedExecution } : {}),
  ...(isHybridMode || isMultiNodePool || isMultiRegionBatch ? { tasks: createdTasks, executionGroupId } : {}),
  queue: queueResult,
  pricing: isMultiRegionBatch
    ? {
      ...pricing,
      quote: {
        ...pricing.quote,
        totalCredits: estimatedCost,
        regionCount: normalizedRegions.length,
        regions: normalizedRegions,
      },
    }
    : pricing,
});
  } catch (error) {
  if (error.code === 11000 && req.user?._id) {
    const rawKey = req.get?.("Idempotency-Key") || req.headers?.["idempotency-key"];
    if (rawKey) {
      const priorTask = await TestingTask.findOne({ clientId: req.user._id, clientRequestKey: rawKey });
      if (priorTask) {
        return res.status(200).json({
          message: "Existing task returned for idempotent submission",
          task: priorTask,
          deduplicated: true,
        });
      }
    }
  }
  if (error.status === 503) {
    return res.status(503).json({ message: TRANSACTIONS_UNAVAILABLE_MESSAGE });
  }
  logger.error({ err: error }, 'Task creation failed');
  const status = [400, 403, 409].includes(error.status) ? error.status : 500;
  return res.status(status).json({
    message: status === 500 ? 'Task creation failed. Please retry later.' : error.message,
  });
}
};

export const getExecutionGroupDetails = async (req, res) => {
  try {
    const group = await getExecutionGroupSummary(req.params.groupId, req.user);
    if (!group) return res.status(404).json({ message: "Execution group not found" });
    return res.json({ group });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.message || "Failed to load execution group details",
    });
  }
};

export const getTaskObservations = async (req, res) => {
  try {
    const task = await TestingTask.findById(req.params.id)
      .populate("assignedNodeId", "userId region lastNetworkType")
      .lean();
    if (!task) return res.status(404).json({ message: "Task not found" });

    const isOwner = String(task.clientId) === String(req.user._id);
    const isAdmin = req.user.role === "admin";
    const isNode = Boolean(
      task.assignedNodeId?.userId &&
      String(task.assignedNodeId.userId) === String(req.user._id)
    );
    if (!isOwner && !isAdmin && !isNode) {
      return res.status(403).json({ message: "Access denied" });
    }

    const result = await TaskResult.findOne({ taskId: task._id })
      .select("-observedNodeIp -publicFetch.content -browserPageInspect.textContent")
      .lean();
    const observations = normalizeTaskObservations(task, result);

    let groupObservations = null;
    if (task.executionGroupId && (isOwner || isAdmin)) {
      const siblingTasks = await TestingTask.find({
        executionGroupId: task.executionGroupId,
        clientId: task.clientId,
      })
        .sort({ createdAt: 1 })
        .populate("assignedNodeId", "lastNetworkType")
        .lean();
      const siblingResults = await TaskResult.find({
        taskId: { $in: siblingTasks.map((t) => t._id) },
      })
        .select("-observedNodeIp -publicFetch.content -browserPageInspect.textContent")
        .lean();
      const resMap = new Map(siblingResults.map((r) => [String(r.taskId), r]));
      groupObservations = buildGroupObservations(siblingTasks, resMap);
    }

    return res.json({
      taskId: String(task._id),
      executionGroupId: task.executionGroupId || null,
      executionSource: result?.executionSource || task.executionSource || "node",
      observations,
      ...(groupObservations ? { groupObservations } : {}),
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.message || "Failed to load task observations",
    });
  }
};

export const getTaskConsolidatedReport = async (req, res) => {
  try {
    const task = await TestingTask.findById(req.params.id)
      .populate("assignedNodeId", "userId region lastNetworkType")
      .lean();
    if (!task) return res.status(404).json({ message: "Task not found" });

    const isOwner = String(task.clientId) === String(req.user._id);
    const isAdmin = req.user.role === "admin";
    const isNode = Boolean(
      task.assignedNodeId?.userId &&
      String(task.assignedNodeId.userId) === String(req.user._id)
    );
    if (!isOwner && !isAdmin && !isNode) {
      return res.status(403).json({ message: "Access denied" });
    }

    const result = await TaskResult.findOne({ taskId: task._id })
      .select("-observedNodeIp -publicFetch.content -browserPageInspect.textContent")
      .lean();

    let report;
    if (task.executionGroupId && (isOwner || isAdmin) && req.query?.scope !== "single") {
      const siblingTasks = await TestingTask.find({
        executionGroupId: task.executionGroupId,
        clientId: task.clientId,
      })
        .sort({ createdAt: 1 })
        .populate("assignedNodeId", "lastNetworkType")
        .lean();
      const siblingResults = await TaskResult.find({
        taskId: { $in: siblingTasks.map((t) => t._id) },
      })
        .select("-observedNodeIp -publicFetch.content -browserPageInspect.textContent")
        .lean();
      report = buildConsolidatedReport({
        executionGroupId: task.executionGroupId,
        tasks: siblingTasks,
        resultsByTaskId: new Map(siblingResults.map((r) => [String(r.taskId), r])),
      });
    } else {
      report = buildConsolidatedReport({ task, result });
    }

    const fmt = req.query?.format ? String(req.query.format).toLowerCase() : null;
    if (fmt && ["json", "md", "markdown", "html", "csv", "pdf"].includes(fmt)) {
      const exported = await buildConsolidatedReportExport({
        report,
        format: fmt,
        filenameBase: `netshare-consolidated-${task.executionGroupId || task._id}`,
      });
      res.setHeader("Content-Type", exported.contentType);
      res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
      return res.status(200).send(exported.body);
    }

    return res.json({ report });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.message || "Failed to generate consolidated report",
    });
  }
};

export const downloadExecutionGroupReport = async (req, res) => {
  try {
    const group = await getExecutionGroupSummary(req.params.groupId, req.user);
    if (!group) return res.status(404).json({ message: "Execution group not found" });

    const fmt = String(req.query?.format || "json").toLowerCase();
    if (!["json", "md", "markdown", "html", "csv", "pdf"].includes(fmt)) {
      return res.status(400).json({ message: "Unsupported report format" });
    }
    const exported = await buildConsolidatedReportExport({
      report: group.consolidatedReport,
      format: fmt,
      filenameBase: `netshare-group-${req.params.groupId}`,
    });
    res.setHeader("Content-Type", exported.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
    return res.status(200).send(exported.body);
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.message || "Failed to export execution group report",
    });
  }
};

export const planTaskExecution = async (req, res) => {
  try {
    const plan = await buildExecutionPlan(req.body || {});
    const capability = getServiceCapabilityRegistry()[plan.serviceType] || null;
    return res.json({ plan, capability });
  } catch (error) {
    return res.status(error.status || 400).json({
      message: error.message || "Unable to create execution plan",
      code: error.code || "EXECUTION_PLAN_ERROR",
    });
  }
};

export const estimateTaskCost = async (req, res) => {
  try {
    const { targetRegion, executionLimit, serviceType, estimatedBandwidthMB, executionMode, performanceProfile } = req.body;
    const isPageLoadQuote = serviceType === 'performance_testing' && performanceProfile === 'pageload' &&
      !['cloud', 'external'].includes(String(executionMode || 'node').toLowerCase());
    const limit = Number(executionLimit);

    if (typeof targetRegion !== "string" || !targetRegion.trim() || targetRegion.length > 80) {
      return res.status(400).json({
        message: "Target region must be between 1 and 80 characters",
      });
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({
        message: "Execution limit must be an integer between 1 and 100",
      });
    }

    const pricing = await estimateTaskPrice({
      targetRegion: targetRegion.trim(),
      // Cloud performance = one Lighthouse run, so it is quoted as a single execution.
      // Page load on a node = one cold load, quoted as a single execution on its own price line.
      executionLimit: isCloudLighthouseRun({ serviceType, executionSource: executionMode }) || isPageLoadQuote ? 1 : limit,
      serviceType: typeof serviceType === "string" && serviceType.trim() ? serviceType.trim() : null,
      estimatedBandwidthMB: Number(estimatedBandwidthMB || 0),
      executionMode: isPageLoadQuote ? "node" : (typeof executionMode === "string" ? executionMode : "node"),
      performanceProfile: isPageLoadQuote ? 'pageload' : null,
    });
    return res.json(pricing);
  } catch (error) {
    return res.status(500).json({
      message: "Failed to estimate task cost",
      error: error.message,
    });
  }
};

export const getMyTasks = async (req, res) => {
  try {
    const query = { clientId: req.user._id };
    if (req.query.status && req.query.status !== 'all') query.status = String(req.query.status);
    if (req.query.serviceType && req.query.serviceType !== 'all') query.serviceType = String(req.query.serviceType);
    if (req.query.region && req.query.region !== 'all') query.targetRegion = String(req.query.region);
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const cleanQ = req.query.q.trim().slice(0, 200);
      const escaped = cleanQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = /^[a-f\d]{24}$/i.test(cleanQ)
        ? [{ _id: cleanQ }, { targetUrl: { $regex: escaped, $options: 'i' } }]
        : [{ targetUrl: { $regex: escaped, $options: 'i' } }];
    }

    const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.max(1, Math.min(200, Number.parseInt(req.query.limit, 10) || 100));
    const total = await TestingTask.countDocuments(query);

    let findQuery = TestingTask.find(query)
      .populate("assignedNodeId", "userId deviceName region egressCountryName egressCountryCode status ratingAverage ratingCount")
      .sort({ createdAt: -1, _id: -1 });
    if (hasPagination) {
      findQuery = findQuery.skip((page - 1) * limit).limit(limit);
    }
    const tasks = await findQuery;

    return res.json({
      tasks,
      total,
      ...(hasPagination ? { page, limit, pages: Math.ceil(total / limit) } : {}),
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch tasks",
      error: error.message,
    });
  }
};

const loadCloudPerformanceHistory = async ({ clientId, targetUrl, strategy }) => {
  const rows = await TaskResult.find({
    clientId,
    targetUrl,
    serviceType: 'performance_testing',
    executionSource: 'cloud',
    'cloudPerformance.source': 'pagespeed_insights',
    ...(strategy ? { 'cloudPerformance.strategy': strategy } : {}),
  })
    .sort({ completedAt: -1 })
    .limit(20)
    .select('taskId completedAt cloudPerformance.fetchTime cloudPerformance.performanceScore cloudPerformance.metrics.lcpMs cloudPerformance.metrics.tbtMs cloudPerformance.metrics.cls')
    .lean();
  return rows.reverse().map((r) => ({
    taskId: String(r.taskId),
    executedAt: r.cloudPerformance?.fetchTime || r.completedAt || null,
    performanceScore: r.cloudPerformance?.performanceScore ?? null,
    lcpMs: r.cloudPerformance?.metrics?.lcpMs ?? null,
    tbtMs: r.cloudPerformance?.metrics?.tbtMs ?? null,
    cls: r.cloudPerformance?.metrics?.cls ?? null,
  }));
};

export const getTaskById = async (req, res) => {
  try {
    const task = await TestingTask.findById(req.params.id)
      .populate("clientId", "name email")
      .populate(
        "assignedNodeId",
        "userId deviceName region countryName countryCode egressCountryName egressCountryCode deviceObservedCountryName deviceObservedCountryCode geoDetectionMethod egressDetectionMethod verificationStatus egressVerified egressConnectionClass status ratingAverage ratingCount"
      );

    if (!task) {
      return res.status(404).json({ message: "Task not found" });
    }

    const isOwner = task.clientId._id.toString() === req.user._id.toString();
    const isAdmin = req.user.role === "admin";
    const isNode =
      task.assignedNodeId &&
      task.assignedNodeId.userId &&
      task.assignedNodeId.userId.toString() === req.user._id.toString();

    if (!isOwner && !isAdmin && !isNode) {
      return res.status(403).json({ message: "Access denied" });
    }

    const [resultDoc, sessionDoc, routingSessionDoc, billingTransactions, settlements] = await Promise.all([
      TaskResult.findOne({ taskId: task._id }).lean(),
      TaskSession.findOne({ taskId: task._id }).select("status bandwidthUsedMB latencyMs logs createdAt updatedAt").lean(),
      RoutingSession.findOne({ taskId: task._id }).select("status startedAt endedAt closeReason failureDetail stateHistory createdAt updatedAt").sort({ createdAt: -1 }).lean(),
      (isOwner || isAdmin)
        ? CreditTransaction.find({ userId: task.clientId._id, taskId: task._id }).select("type amount category description status createdAt").sort({ createdAt: 1 }).lean()
        : Promise.resolve([]),
      (isOwner || isAdmin || isNode)
        ? ExecutionSettlement.find({ taskId: task._id }).sort({ executionIndex: 1 }).lean()
        : Promise.resolve([]),
    ]);

    const includeObservedNodeIp = isAdmin || isNode;
    const result = resultDoc && !includeObservedNodeIp
      ? (({ observedNodeIp: _omit, ...rest }) => rest)(resultDoc)
      : resultDoc;

    const assignedNode = task.assignedNodeId && typeof task.assignedNodeId === 'object' ? task.assignedNodeId : null;
    let assignedNodeRegion = null;
    if (assignedNode) {
      if (assignedNode.egressVerified && assignedNode.egressCountryName && assignedNode.egressCountryName !== 'Unknown') {
        assignedNodeRegion = assignedNode.egressCountryName;
      } else if (isEligibleDevLocalhostNode(assignedNode)) {
        assignedNodeRegion = (assignedNode.deviceObservedCountryName && assignedNode.deviceObservedCountryName !== 'Unknown')
          ? assignedNode.deviceObservedCountryName
          : getDevLocalhostDeviceRegion(resolveSupportedCountry).countryName;
      } else if (assignedNode.countryName && assignedNode.countryName !== 'Unknown') {
        assignedNodeRegion = assignedNode.countryName;
      } else if (assignedNode.region && assignedNode.region !== 'Unknown') {
        assignedNodeRegion = assignedNode.region;
      } else {
        assignedNodeRegion = 'Unknown';
      }
    }
    const verifiedExitRegion = (result?.observedExitCountry && result.observedExitCountry !== 'Unknown')
      ? result.observedExitCountry
      : null;

    const evidence = summarizeResult(task, result, { includeObservedNodeIp });
    let performanceAnalysis = null;
    let groupComparison = null;
    if (task.serviceType === 'performance_testing') {
      performanceAnalysis = analyzeSinglePerformanceTask(task, result, evidence);
      if (task.executionGroupId) {
        const siblingTasks = await TestingTask.find({
          executionGroupId: task.executionGroupId,
          clientId: task.clientId._id,
        }).sort({ createdAt: 1 }).lean();
        if (siblingTasks.length > 1) {
          const siblingResults = await TaskResult.find({
            taskId: { $in: siblingTasks.map((t) => t._id) },
          }).lean();
          const resMap = new Map(siblingResults.map((r) => [String(r.taskId), r]));
          groupComparison = summarizePerformanceGroup(siblingTasks, resMap);
        }
      }
    }

    // Cloud Lighthouse trend: last 20 runs for this client + URL + strategy (oldest first).
    let performanceHistory = null;
    if (task.serviceType === 'performance_testing' && result?.cloudPerformance) {
      performanceHistory = await loadCloudPerformanceHistory({
        clientId: task.clientId._id,
        targetUrl: task.targetUrl,
        strategy: result.cloudPerformance.strategy,
      });
    }

    // Real-device page load: estimated score + structure checks, recomputed on read.
    const pageLoadAnalysis = task.serviceType === 'performance_testing' && result?.pageLoad
      ? analysePageLoad(result.pageLoad) : null;

    let peerBrowserInspections = null;
    if (task.serviceType === BROWSER_PAGE_INSPECT && result?.browserPageInspect) {
      const peerTasks = await TestingTask.find({
        _id: { $ne: task._id },
        clientId: task.clientId._id,
        serviceType: BROWSER_PAGE_INSPECT,
        status: { $in: ['completed', 'settled'] },
      }).sort({ createdAt: -1 }).limit(12).select('targetUrl targetRegion browserPageInspect createdAt').lean();
      if (peerTasks.length > 0) {
        const peerResults = await TaskResult.find({ taskId: { $in: peerTasks.map((t) => t._id) } })
          .select('taskId browserPageInspect.finalUrl browserPageInspect.viewport browserPageInspect.httpStatus browserPageInspect.pageLoadTimeMs browserPageInspect.screenshotArtifact')
          .lean();
        const pMap = new Map(peerResults.map((r) => [String(r.taskId), r]));
        peerBrowserInspections = peerTasks
          .map((pt) => {
            const pr = pMap.get(String(pt._id))?.browserPageInspect;
            if (!pr) return null;
            return {
              taskId: String(pt._id),
              targetUrl: pr.finalUrl || pt.targetUrl,
              targetRegion: pt.targetRegion,
              viewport: pr.viewport || pt.browserPageInspect?.viewport || null,
              httpStatus: pr.httpStatus,
              pageLoadTimeMs: pr.pageLoadTimeMs,
              hasScreenshot: Boolean(pr.screenshotArtifact?.artifactId),
              createdAt: pt.createdAt,
            };
          })
          .filter(Boolean);
      }
    }

    let accessibilityReport = null;
    let accessibilityHistory = null;
    if (task.serviceType === 'accessibility_testing' || result?.accessibilityAudit) {
      accessibilityReport = evidence?.accessibilityReport || buildAccessibilityReportFromTaskResult(task, result);
      const priorTasks = await TestingTask.find({
        _id: { $ne: task._id },
        clientId: task.clientId._id,
        targetUrl: task.targetUrl,
        serviceType: { $in: ['accessibility_testing', BROWSER_PAGE_INSPECT] },
        status: { $in: ['completed', 'settled'] },
      }).sort({ createdAt: -1 }).limit(8).lean();
      if (priorTasks.length > 0) {
        const priorResults = await TaskResult.find({ taskId: { $in: priorTasks.map((t) => t._id) } })
          .select('taskId statusCode success completedAt resultData accessibilityAudit browserPageInspect')
          .lean();
        const prMap = new Map(priorResults.map((r) => [String(r.taskId), r]));
        const priorScans = priorTasks
          .map((pt) => {
            const pr = prMap.get(String(pt._id));
            if (!pr) return null;
            return {
              taskId: String(pt._id),
              completedAt: pr.completedAt || pt.updatedAt,
              report: buildAccessibilityReportFromTaskResult(pt, pr),
            };
          })
          .filter(Boolean);
        accessibilityHistory = compareAccessibilityReports(accessibilityReport, priorScans);
      }
    }

    const consolidatedReport = buildConsolidatedReport({ task, result });

    return res.json({
      task,
      result,
      evidence,
      observations: evidence?.observations || [],
      consolidatedReport,
      ...(performanceAnalysis ? { performanceAnalysis } : {}),
      ...(groupComparison ? { groupComparison } : {}),
      ...(performanceHistory ? { performanceHistory } : {}),
      ...(pageLoadAnalysis ? { pageLoadAnalysis } : {}),
      ...(peerBrowserInspections ? { peerBrowserInspections } : {}),
      ...(accessibilityReport ? { accessibilityReport } : {}),
      ...(accessibilityHistory ? { accessibilityHistory } : {}),
      ...(result?.accessibilityInsight ? { accessibilityInsight: result.accessibilityInsight } : {}),
      regionAttribution: {
        requestedRegion: task.targetRegion || null,
        assignedNodeRegion,
        verifiedExitRegion,
        connectionClass: result?.observedConnectionClass || assignedNode?.egressConnectionClass || null,
      },
      timeline: {
        taskCreatedAt: task.createdAt,
        taskUpdatedAt: task.updatedAt,
        executionCompletedAt: result?.executedAt || result?.completedAt || null,
        sessionStatus: sessionDoc?.status || null,
        sessionLogs: sessionDoc?.logs || [],
        routingStatus: routingSessionDoc?.status || null,
        routingStartedAt: routingSessionDoc?.startedAt || null,
        routingEndedAt: routingSessionDoc?.endedAt || null,
        closeReason: routingSessionDoc?.closeReason || null,
        failureDetail: routingSessionDoc?.failureDetail || null,
        stateHistory: routingSessionDoc?.stateHistory || [],
      },
      billing: (isOwner || isAdmin)
        ? {
          estimatedCost: task.estimatedCost,
          pricingSnapshot: task.pricingSnapshot || null,
          transactions: billingTransactions,
          settlements,
        }
        : null,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch task",
      error: error.message,
    });
  }
};

export const getTaskGroupComparison = async (req, res) => {
  try {
    const task = await TestingTask.findById(req.params.id).lean();
    if (!task) return res.status(404).json({ message: "Task not found" });

    const isOwner = String(task.clientId) === String(req.user._id);
    if (!isOwner && req.user.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const groupTasks = task.executionGroupId
      ? await TestingTask.find({ executionGroupId: task.executionGroupId, clientId: task.clientId }).sort({ createdAt: 1 }).lean()
      : [task];
    const results = await TaskResult.find({ taskId: { $in: groupTasks.map((t) => t._id) } }).lean();
    const resMap = new Map(results.map((r) => [String(r.taskId), r]));
    const comparison = summarizePerformanceGroup(groupTasks, resMap);
    return res.json({ groupComparison: comparison });
  } catch (error) {
    return res.status(500).json({ message: "Failed to compute group comparison", error: error.message });
  }
};

export const compareBrowserInspectionTasks = async (req, res) => {
  try {
    const compareWithId = req.query?.compareWith;
    if (!compareWithId || !mongoose.isValidObjectId(compareWithId)) {
      return res.status(400).json({ message: "Valid compareWith taskId query parameter is required" });
    }
    const [baseTask, targetTask] = await Promise.all([
      TestingTask.findById(req.params.id).lean(),
      TestingTask.findById(compareWithId).lean(),
    ]);
    if (!baseTask || !targetTask) return res.status(404).json({ message: "Inspection task not found" });
    const isAdmin = req.user.role === "admin";
    const ownsBoth = String(baseTask.clientId) === String(req.user._id) && String(targetTask.clientId) === String(req.user._id);
    if (!isAdmin && !ownsBoth) return res.status(403).json({ message: "Access denied" });
    if (baseTask.serviceType !== BROWSER_PAGE_INSPECT || targetTask.serviceType !== BROWSER_PAGE_INSPECT) {
      return res.status(400).json({ message: "Both tasks must be BROWSER_PAGE_INSPECT tasks" });
    }
    const [baseRes, targetRes] = await Promise.all([
      TaskResult.findOne({ taskId: baseTask._id }).lean(),
      TaskResult.findOne({ taskId: targetTask._id }).lean(),
    ]);
    const comparison = compareBrowserInspections(baseRes, targetRes);
    if (!comparison) return res.status(409).json({ message: "Both inspection tasks must have completed results to compare" });
    return res.json({ comparison, baselineTaskId: String(baseTask._id), targetTaskId: String(targetTask._id) });
  } catch (error) {
    return res.status(500).json({ message: "Failed to compare browser inspections", error: error.message });
  }
};

const csvCell = (value) => {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

export const downloadTaskReport = async (req, res) => {
  try {
    const task = await TestingTask.findById(req.params.id)
      .populate("clientId", "name email")
      .populate("assignedNodeId", "deviceName region ratingAverage ratingCount");

    if (!task) return res.status(404).json({ message: "Task not found" });

    const clientId = task.clientId?._id || task.clientId;
    const isOwner = clientId.toString() === req.user._id.toString();
    if (!isOwner && req.user.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }
    if (!["completed", "settled", "failed"].includes(task.status)) {
      return res.status(409).json({
        message: "Report is available only after the task reaches a final result",
      });
    }

    const result = await TaskResult.findOne({ taskId: task._id });
    if (!result) {
      return res.status(409).json({ message: "Task result is not report-ready" });
    }

    const requestedFormat = String(req.query?.format || 'csv').toLowerCase();
    if ((task.serviceType === 'accessibility_testing' || result.accessibilityAudit) && ['pdf', 'html', 'md', 'markdown', 'json', 'csv'].includes(requestedFormat)) {
      const evidence = summarizeResult(task, result, { includeObservedNodeIp: isOwner || req.user.role === 'admin' });
      const report = evidence?.accessibilityReport || buildAccessibilityReportFromTaskResult(task, result);
      const exported = await buildAccessibilityReportExport({
        task,
        result,
        evidence,
        report,
        format: requestedFormat,
      });
      res.setHeader("Content-Type", exported.contentType);
      res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
      return res.status(200).send(exported.body);
    }
    if (task.serviceType === 'performance_testing' && (['pdf', 'html', 'json'].includes(requestedFormat) || (requestedFormat === 'csv' && (result?.cloudPerformance || result?.pageLoad)))) {
      const evidence = summarizeResult(task, result, { includeObservedNodeIp: isOwner || req.user.role === 'admin' });
      const analysis = analyzeSinglePerformanceTask(task, result, evidence);
      let groupComparison = null;
      if (task.executionGroupId) {
        const siblingTasks = await TestingTask.find({ executionGroupId: task.executionGroupId, clientId }).sort({ createdAt: 1 }).lean();
        if (siblingTasks.length > 1) {
          const siblingResults = await TaskResult.find({ taskId: { $in: siblingTasks.map((t) => t._id) } }).lean();
          groupComparison = summarizePerformanceGroup(siblingTasks, new Map(siblingResults.map((r) => [String(r.taskId), r])));
        }
      }
      const exported = await buildPerformanceReportExport({
        task,
        result,
        evidence,
        analysis,
        groupComparison,
        format: requestedFormat,
      });
      res.setHeader("Content-Type", exported.contentType);
      res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
      return res.status(200).send(exported.body);
    }
    if (["pdf", "html", "md", "markdown", "json"].includes(requestedFormat)) {
      const sanitizedRes = result?.toObject ? result.toObject() : result;
      if (sanitizedRes && !isOwner && req.user.role !== "admin") {
        delete sanitizedRes.observedNodeIp;
      }
      const report = buildConsolidatedReport({ task, result: sanitizedRes });
      const exported = await buildConsolidatedReportExport({
        report,
        format: requestedFormat,
        filenameBase: `netshare-task-${task._id}`,
      });
      res.setHeader("Content-Type", exported.contentType);
      res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
      return res.status(200).send(exported.body);
    }

    const headers = [
      "taskId",
      "serviceType",
      "targetUrl",
      "targetRegion",
      "status",
      "executionLimit",
      "creditsConsumed",
      "pricingVersion",
      "nodeId",
      "nodeName",
      "success",
      "successRate",
      "latencyMs",
      "packetLoss",
      "bandwidthUsedMB",
      "statusCode",
      "completedAt",
      "clientRating",
      "ratingComment",
      "method",
      "nodeRegion",
      "requestedExecutions",
      "attemptedExecutions",
      "completedExecutions",
      "totalDurationMs",
      "execution",
      "executionStartedAt",
      "executionCompletedAt",
      "executionSuccess",
      "executionStatusCode",
      "executionFinalUrl",
      "executionContentType",
      "executionLatencyMs",
      "executionResponseSizeBytes",
      "executionError",
      "averageLatencyMs",
      "totalResponseSizeBytes",
      "resultError",
      "executionDownloadBandwidthMB",
      "executionUploadBandwidthMB",
      "httpReachable",
      "httpSuccess",
      "contentLanguage",
      "htmlLanguage",
      "metaLanguage",
      "textDirection",
      "hreflangCount",
      "hasHtmlLang",
      "hasDocumentTitle",
      "hasMainLandmark",
      "hasViewportMeta",
      "hasH1Heading",
      "imageCount",
      "imagesMissingAlt",
      "executionTtfbMs",
      "typedFinalUrl",
      "typedHttpStatus",
      "typedContentType",
      "typedResponseBytes",
      "typedTtfbMs",
      "typedTotalTimeMs",
      "typedPageTitle",
      "typedResourceCount",
      "typedBlockedResourceCount",
      "typedScreenshotArtifactId",
      "typedTextSizeBytes",
      "sslHostname",
      "sslTrusted",
      "sslIssuer",
      "sslValidTo",
      "sslDaysRemaining",
      "sslFingerprintSha256",
    ];
    const row = [
      task._id,
      task.serviceType,
      task.targetUrl,
      task.targetRegion,
      task.status,
      task.executionLimit,
      task.estimatedCost,
      task.pricingSnapshot?.version || "legacy",
      task.assignedNodeId?._id || "",
      task.assignedNodeId?.deviceName || "",
      result.success,
      result.successRate,
      result.latencyMs,
      result.packetLoss,
      result.bandwidthUsedMB,
      result.statusCode,
      result.completedAt?.toISOString?.() || result.completedAt,
      task.clientRating?.rating || "",
      task.clientRating?.comment || "",
    ];
    const detail = result.resultData || {};
    const pf = result.publicFetch;
    const bp = result.browserPageInspect;
    const ssl = result.sslCheck;
    const intl = result.intelligenceFetch;
    const typed = pf?.contractVersion ? pf : bp?.contractVersion ? bp : ssl?.contractVersion ? ssl : intl?.contractVersion ? intl : null;
    const executions = Array.isArray(detail.executions) && detail.executions.length
      ? detail.executions : [null];
    const csv = `${headers.map(csvCell).join(",")}\r\n${executions.map(execution => [
      ...row,
      task.method || 'GET', detail.nodeRegion || task.assignedNodeId?.region || '',
      detail.requestedExecutions ?? '', detail.attemptedExecutions ?? '',
      detail.completedExecutions ?? '', detail.totalDurationMs ?? '',
      execution?.execution ?? '', execution?.startedAt ?? '', execution?.completedAt ?? '',
      execution?.success ?? '', execution?.statusCode ?? '', execution?.finalUrl ?? '',
      execution?.contentType ?? '', execution?.latencyMs ?? '',
      execution?.responseSizeBytes ?? '', execution?.error ?? '',
      detail.averageLatencyMs ?? '', detail.totalResponseSizeBytes ?? '',
      detail.error ?? '', execution?.downloadBandwidthMB ?? '',
      execution?.uploadBandwidthMB ?? '',
      execution?.serviceEvidence?.httpReachable ?? '',
      execution?.serviceEvidence?.httpSuccess ?? '',
      execution?.serviceEvidence?.contentLanguage ?? '',
      execution?.serviceEvidence?.htmlLanguage ?? '',
      execution?.serviceEvidence?.metaLanguage ?? '',
      execution?.serviceEvidence?.textDirection ?? '',
      execution?.serviceEvidence?.hreflangCount ?? '',
      execution?.serviceEvidence?.hasHtmlLang ?? '',
      execution?.serviceEvidence?.hasDocumentTitle ?? '',
      execution?.serviceEvidence?.hasMainLandmark ?? '',
      execution?.serviceEvidence?.hasViewportMeta ?? '',
      execution?.serviceEvidence?.hasH1Heading ?? '',
      execution?.serviceEvidence?.imageCount ?? '',
      execution?.serviceEvidence?.imagesMissingAlt ?? '',
      execution?.ttfbMs ?? '',
      typed?.finalUrl ?? '',
      typed?.httpStatus ?? '',
      typed?.contentType ?? (bp ? 'text/html' : ''),
      typed?.responseSizeBytes ?? typed?.transferredBytes ?? '',
      typed?.ttfbMs ?? typed?.tlsHandshakeMs ?? '',
      typed?.totalTimeMs ?? '',
      bp?.pageTitle ?? '',
      bp?.resourceCount ?? '',
      bp?.blockedResourceCount ?? '',
      bp?.screenshotArtifact?.artifactId ?? '',
      bp?.textSizeBytes ?? '',
      ssl?.hostname ?? '',
      ssl?.trusted ?? '',
      ssl?.issuer ?? '',
      ssl?.validTo?.toISOString?.() ?? ssl?.validTo ?? '',
      ssl?.daysRemaining ?? '',
      ssl?.fingerprintSha256 ?? '',
    ].map(csvCell).join(',')).join('\r\n')}\r\n`;

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="netshare-task-${task._id}.csv"`
    );
    return res.status(200).send(`\uFEFF${csv}`);
  } catch (error) {
    return res.status(500).json({
      message: "Failed to generate task report",
      error: error.message,
    });
  }
};

export const rateTaskNode = async (req, res) => {
  const rating = Number(req.body.rating);
  const comment = typeof req.body.comment === "string" ? req.body.comment.trim() : "";

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ message: "Rating must be an integer from 1 to 5" });
  }
  if (comment.length > 500) {
    return res.status(400).json({ message: "Rating comment cannot exceed 500 characters" });
  }

  let ratedTask = null;
  try {
    ratedTask = await TestingTask.findOneAndUpdate(
      {
        _id: req.params.id,
        clientId: req.user._id,
        assignedNodeId: { $ne: null },
        status: { $in: ["completed", "settled"] },
        "clientRating.rating": { $exists: false },
      },
      {
        $set: {
          clientRating: { rating, comment, ratedAt: new Date() },
        },
      },
      { new: true }
    );

    if (!ratedTask) {
      const task = await TestingTask.findById(req.params.id);
      if (!task) return res.status(404).json({ message: "Task not found" });
      if (task.clientId.toString() !== req.user._id.toString()) {
        return res.status(403).json({ message: "Only the owning client can rate this task" });
      }
      if (!["completed", "settled"].includes(task.status)) {
        return res.status(409).json({ message: "Only completed tasks can be rated" });
      }
      if (task.clientRating?.rating) {
        return res.status(409).json({ message: "This task has already been rated" });
      }
      return res.status(409).json({ message: "Task cannot be rated" });
    }

    const node = await NodeDevice.findOneAndUpdate(
      { _id: ratedTask.assignedNodeId },
      [
        {
          $set: {
            ratingTotal: { $add: [{ $ifNull: ["$ratingTotal", 0] }, rating] },
            ratingCount: { $add: [{ $ifNull: ["$ratingCount", 0] }, 1] },
            ratingAverage: {
              $round: [
                {
                  $divide: [
                    { $add: [{ $ifNull: ["$ratingTotal", 0] }, rating] },
                    { $add: [{ $ifNull: ["$ratingCount", 0] }, 1] },
                  ],
                },
                2,
              ],
            },
            reliabilityScore: {
              $round: [
                {
                  $min: [
                    100,
                    {
                      $max: [
                        0,
                        {
                          $add: [
                            { $multiply: [{ $ifNull: ["$reliabilityScore", 100] }, 0.98] },
                            rating * 20 * 0.02,
                          ],
                        },
                      ],
                    },
                  ],
                },
                2,
              ],
            },
          },
        },
      ],
      { returnDocument: 'after', updatePipeline: true }
    );

    if (!node) {
      await TestingTask.updateOne(
        { _id: ratedTask._id, "clientRating.ratedAt": ratedTask.clientRating.ratedAt },
        { $unset: { clientRating: 1 } }
      );
      return res.status(404).json({ message: "Assigned node not found" });
    }

    return res.status(201).json({
      message: "Node rating recorded",
      rating: ratedTask.clientRating,
      nodeRating: {
        average: node.ratingAverage,
        count: node.ratingCount,
        reliabilityScore: node.reliabilityScore,
      },
    });
  } catch (error) {
    if (ratedTask) {
      await TestingTask.updateOne(
        { _id: ratedTask._id, "clientRating.ratedAt": ratedTask.clientRating.ratedAt },
        { $unset: { clientRating: 1 } }
      ).catch(() => { });
    }
    return res.status(500).json({
      message: "Failed to record node rating",
      error: error.message,
    });
  }
};

export const startTask = async (req, res) => {
  try {
    const task = await TestingTask.findById(req.params.id);

    if (!task) {
      return res.status(404).json({ message: "Task not found" });
    }

    if (!task.assignedNodeId) {
      return res.status(400).json({ message: "No node assigned to this task" });
    }

    const assignedNode = await NodeDevice.findById(task.assignedNodeId).select("userId").lean();
    if (req.user.role !== "admin" && (!assignedNode || String(assignedNode.userId) !== String(req.user._id))) {
      return res.status(403).json({ message: "Access denied" });
    }

    task.status = "running";
    await task.save();

    const session = await TaskSession.findOne({ taskId: task._id });

    if (session) {
      session.status = "running";
      session.logs.push({
        message: "Controlled task execution started.",
      });
      await session.save();
    }

    return res.json({
      message: "Task started successfully",
      task,
      session,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to start task",
      error: error.message,
    });
  }
};

export const completeTask = async (req, res) => {
  let task = null;
  let node = null;
  let nodeUser = null;
  const initialTaskStatus = "running";

  try {
    const {
      bandwidthUsedMB = 50,
      latencyMs = 120,
      packetLoss = 0,
      successRate = 100,
      statusCode = 200,
      resultData = {},
    } = req.body;

    task = await TestingTask.findById(req.params.id);

    if (!task) {
      return res.status(404).json({ message: "Task not found" });
    }

    if (["failed", "cancelled", "settled", "completed"].includes(task.status)) {
      return res.status(409).json({ message: "Task cannot be completed in its current status" });
    }

    if (!task.assignedNodeId) {
      return res.status(400).json({ message: "No assigned node found" });
    }

    node = await NodeDevice.findById(task.assignedNodeId);

    if (!node) {
      return res.status(404).json({ message: "Assigned node not found" });
    }
    if (req.user.role !== "admin" && String(node.userId) !== String(req.user._id)) {
      return res.status(403).json({ message: "Access denied" });
    }

    nodeUser = await User.findById(node.userId);

    // 1. Create immutable TaskResult
    const taskResult = await TaskResult.create({
      taskId: task._id,
      nodeId: node._id,
      clientId: task.clientId,
      nodeUserId: node.userId,
      serviceType: task.serviceType,
      targetUrl: task.targetUrl,
      success: true,
      successRate: Number(successRate),
      latencyMs: Number(latencyMs),
      packetLoss: Number(packetLoss),
      bandwidthUsedMB: Number(bandwidthUsedMB),
      statusCode: Number(statusCode),
      resultData: resultData || { message: "Task verified successfully" },
      completedAt: new Date(),
    });

    // 2. Update task state -> completed then settled
    task.status = "completed";
    task.resultSummary = {
      successRate: Number(successRate),
      averageResponseTimeMs: Number(latencyMs),
      bandwidthConsumedMB: Number(bandwidthUsedMB),
      message: "Task completed and verified.",
    };
    await task.save();

    // 3. Dynamic reward calculation (Bandwidth * Quality * Region Factor)
    const rewardCalculation = calculateReward({
      bandwidthUsedMB: Number(bandwidthUsedMB),
      node,
      targetRegion: task.targetRegion,
    });
    const nodeReward = Math.max(1, rewardCalculation.reward);

    await addCredits({
      userId: node.userId,
      taskId: task._id,
      amount: nodeReward,
      description: `Node dynamic reward for task ${task._id} (${bandwidthUsedMB}MB processed)`,
      idempotencyKey: `task-reward:${task._id}`,
      withdrawable: true,
    });

    // Record BandwidthUsage
    await BandwidthUsage.create({
      nodeId: node._id,
      taskId: task._id,
      uploadBandwidthMB: 0,
      downloadBandwidthMB: Number(bandwidthUsedMB),
      totalBandwidthMB: Number(bandwidthUsedMB),
      networkAvailability: "available",
      timestamp: new Date(),
    });

    // Mark task settled
    task.status = "settled";
    await task.save();

    // 4. Update TaskSession logs and status
    const session = await TaskSession.findOne({ taskId: task._id });
    if (session) {
      session.status = "completed";
      session.bandwidthUsedMB = Number(bandwidthUsedMB);
      session.latencyMs = Number(latencyMs);
      session.logs.push({
        message: `Task completed successfully. Reward settled: ${nodeReward} credits.`,
      });
      await session.save();
    }

    // 5. Update Node Device telemetry & active task counts
    node.usedBandwidthMB = (node.usedBandwidthMB || 0) + Number(bandwidthUsedMB);
    node.currentActiveTasks = Math.max(0, (node.currentActiveTasks || 1) - 1);
    node.latencyMs = Number(latencyMs);
    node.lastSeenAt = new Date();

    if (node.status === "busy") {
      node.status = "active";
    }
    await node.save();

    // 6. Update active ParticipationSession if present
    const activePartSession = await ParticipationSession.findOne({
      deviceId: node._id,
      status: "active",
    }).sort({ createdAt: -1 });

    if (activePartSession) {
      activePartSession.bandwidthUsed =
        (activePartSession.bandwidthUsed || 0) + Number(bandwidthUsedMB);
      activePartSession.bandwidthUsedMB = activePartSession.bandwidthUsed;
      activePartSession.creditsEarned =
        (activePartSession.creditsEarned || 0) + nodeReward;
      activePartSession.activeTasksCount = node.currentActiveTasks;
      await activePartSession.save();
    }

    // 7. Audit log for settlement
    try {
      await AdminLog.create({
        adminId: req.user._id,
        action: "TASK_SETTLEMENT",
        details: `Task ${task._id} settled. Rewarded Node User ${node.userId} with ${nodeReward} credits.`,
        ipAddress: req.ip || "",
      });
    } catch {
      // Non-blocking
    }

    return res.json({
      message: "Task completed and settled successfully",
      task,
      result: taskResult,
      session,
      settlement: {
        nodeParticipantId: nodeUser?._id,
        nodeParticipantName: nodeUser?.name,
        rewardCredits: nodeReward,
        status: "settled",
      },
    });
  } catch (error) {
    // Safe Error & Rollback Handling
    if (task && task.status !== "settled") {
      task.status = initialTaskStatus;
      await task.save().catch(() => { });
    }

    try {
      await AdminLog.create({
        adminId: req.user?._id,
        action: "TASK_SETTLEMENT_ERROR",
        details: `Settlement failed for task ${req.params.id}: ${error.message}`,
        ipAddress: req.ip || "",
      });
    } catch {
      // Non-blocking
    }

    return res.status(500).json({
      message: "Failed to complete and settle task",
      error: error.message,
    });
  }
};

export const failTask = async (req, res) => {
  try {
    const { reason = "Task failed during execution" } = req.body;

    const task = await TestingTask.findById(req.params.id);

    if (!task) {
      return res.status(404).json({ message: "Task not found" });
    }

    if (["completed", "settled"].includes(task.status)) {
      return res.status(409).json({ message: "Task has already been completed or settled" });
    }

    if (req.user.role !== "admin") {
      const assignedNode = task.assignedNodeId ? await NodeDevice.findById(task.assignedNodeId).select("userId").lean() : null;
      if (!assignedNode || String(assignedNode.userId) !== String(req.user._id)) {
        return res.status(403).json({ message: "Access denied" });
      }
    }

    const wasAlreadyFailed = task.status === "failed";
    task.status = "failed";
    task.resultSummary = {
      successRate: 0,
      averageResponseTimeMs: 0,
      bandwidthConsumedMB: 0,
      message: reason,
    };
    await task.save();

    if (!wasAlreadyFailed) {
      if (task.regionalUptimeRunId || task.contentChangeRunId || task.ecommerceObservationId || task.sslCertificateRunId) {
        await runTransaction(async tx => {
          if (task.regionalUptimeRunId) await failRegionalUptimeRun({ task, reason, session: tx });
          if (task.contentChangeRunId) await failContentChangeRun({ task, reason, session: tx });
          if (task.ecommerceObservationId) await failEcommerceObservation({ task, reason, session: tx });
          if (task.sslCertificateRunId) await failSslCertificateRun({ task, reason, session: tx });
        }).catch(() => { });
      } else {
        await refundFailedTaskCredits(task, { reason });
      }
    }

    // Create a failed TaskResult record
    if (task.assignedNodeId) {
      const node = await NodeDevice.findById(task.assignedNodeId);
      if (node) {
        await TaskResult.create({
          taskId: task._id,
          nodeId: node._id,
          clientId: task.clientId,
          nodeUserId: node.userId,
          serviceType: task.serviceType,
          targetUrl: task.targetUrl,
          success: false,
          successRate: 0,
          latencyMs: 0,
          packetLoss: 100,
          bandwidthUsedMB: 0,
          statusCode: 500,
          resultData: { error: reason },
          completedAt: new Date(),
        });

        node.currentActiveTasks = Math.max(0, (node.currentActiveTasks || 1) - 1);
        if (node.status === "busy") node.status = "active";
        await node.save();
      }
    }

    const session = await TaskSession.findOne({ taskId: task._id });
    if (session) {
      session.status = "failed";
      session.logs.push({
        message: `Task failed: ${reason}`,
      });
      await session.save();
    }

    return res.json({
      message: "Task marked as failed",
      task,
      session,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to mark task as failed",
      error: error.message,
    });
  }
};
