import crypto from "node:crypto";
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
import { deductCredits, addCredits, refundFailedTaskCredits } from "../services/walletService.js";
import { enqueueTask, getIsRedisAvailable } from "../services/taskQueueService.js";
import { getConnectedNodesList } from "../services/socketService.js";
import { getCircuitBreakerState } from "../lib/mlCircuitBreaker.js";
import { getGeoIpMetadata } from "../services/geoIpService.js";
import { calculateReward } from "../services/rewardService.js";
import BandwidthUsage from "../models/BandwidthUsage.js";
import { estimateTaskPrice, PRICING_VERSION } from "../services/pricingService.js";
import { runTransaction, supportsMongoTransactions } from '../lib/mongoTransaction.js';
import { validateTarget } from '../services/targetValidationService.js';
import logger from '../lib/logger.js';
import config from '../config/env.js';
import { summarizeResult } from '../services/resultEvidenceService.js';
import { notifyAndPush, emitUserEvent } from '../services/notificationService.js';
import { PUBLIC_DATA_FETCH, validatePublicDataFetchSubmission, validatePublicDataFetchTarget } from '../services/publicDataFetchService.js';
import { safepayProvider } from '../services/paymentProviders/safepayProvider.js';
import {
  BROWSER_PAGE_INSPECT, isBrowserPageInspectAvailable, validateBrowserPageInspectSubmission,
  validateBrowserPageInspectTarget,
} from '../services/browserPageInspectService.js';
import SslCertificateMonitor from "../models/SslCertificateMonitor.js";
import { SSL_CERTIFICATE_CHECK, validateSslCheckSubmission, validateSslCheckTarget } from "../services/sslCheckService.js";

/**
 * Probes the local ML ranking microservice /ready endpoint with a tight timeout
 * so service status reporting reflects live model readiness without blocking.
 */
const probeMlReadiness = async (mlServiceUrl) => {
  if (!mlServiceUrl) return { reachable: false, ready: false, modelVersion: null };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.min(500, config.mlTimeoutMs || 500));
  try {
    const base = String(mlServiceUrl).replace(/\/+$/, "");
    const response = await fetch(`${base}/ready`, { signal: controller.signal });
    if (!response.ok) return { reachable: true, ready: false, modelVersion: null };
    const payload = await response.json();
    return {
      reachable: true,
      ready: payload?.ready === true && payload?.modelLoaded === true,
      modelVersion: payload?.modelVersion || null,
    };
  } catch {
    return { reachable: false, ready: false, modelVersion: null };
  } finally {
    clearTimeout(timeout);
  }
};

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
  regionalUptimeMonitorEnabled: config.regionalUptimeMonitorEnabled === true,
  contentChangeMonitorEnabled: config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled === true,
  ecommerceMonitorEnabled: config.ecommerceMonitorEnabled === true && config.publicDataFetchEnabled === true,
  sslCertificateMonitorEnabled: config.sslCertificateMonitorEnabled === true,
  sslCertificateCheckEnabled: config.sslCertificateMonitorEnabled === true,
});

const buildCapabilitiesPayload = () => ({
  publicDataFetchEnabled: config.publicDataFetchEnabled === true,
  browserPageInspectEnabled: isBrowserPageInspectAvailable(config.browserPageInspectEnabled),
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
  req?.query?.includeMeta === "1" ? buildCapabilitiesPayload() : buildBasicCapabilitiesPayload()
);

export const getServiceStatus = async (req, res) => {
  try {
    const turnConfigured =
      config.webrtc?.turnCapabilities?.configured === true ||
      config.turnCapabilities?.configured === true;
    const redisActive = getIsRedisAvailable() === true;
    const smtpEnabled = process.env.SMTP_ENABLED === "true";
    const smtpConfigured = Boolean(smtpEnabled && config.smtp?.host && config.smtp?.user);
    const connectedNodesCount = getConnectedNodesList().length;
    const mlEnabled = config.enableMlAllocation === true;
    const mlBreaker = getCircuitBreakerState();
    const mlProbe = mlEnabled
      ? await probeMlReadiness(config.mlServiceUrl)
      : { reachable: false, ready: false, modelVersion: null };
    const mlLiveActive = mlEnabled && mlProbe.ready && mlBreaker.state !== "OPEN";
    const safepayStatus = safepayProvider.getConfigStatus();
    const geoMeta = getGeoIpMetadata();

    const coreExecStatus = connectedNodesCount > 0 ? "available" : "operational_limited";
    const coreExecLabel = connectedNodesCount > 0 ? "Available" : "Awaiting Live Node";
    const coreExecDetail = connectedNodesCount > 0
      ? `Active with ${connectedNodesCount} live connected node(s). ${turnConfigured ? "TURN relay configured." : "Direct/STUN peers active (external TURN not configured)."}`
      : "Ready in control plane; 0 live Android nodes connected right now (connect mobile app via USB/Wi-Fi to execute tasks).";

    const browserInspectAvailable = isBrowserPageInspectAvailable(config.browserPageInspectEnabled);
    const services = [
      {
        id: "performance_testing",
        name: "Performance Testing",
        status: coreExecStatus,
        statusLabel: coreExecLabel,
        summary: "Real HTTP GET timing (latency, TTFB, response size, verified TUN counters) over WebRTC DataChannel.",
        limitation: connectedNodesCount > 0 && turnConfigured ? null : coreExecDetail,
      },
      {
        id: "accessibility_testing",
        name: "Accessibility Testing",
        status: coreExecStatus,
        statusLabel: coreExecLabel,
        summary: "Audits regional HTTP reachability and real HTML structural checks (<html lang>, <title>, <main>, <h1>, viewport meta, <img alt>).",
        limitation: connectedNodesCount > 0
          ? null
          : coreExecDetail,
      },
      {
        id: "localization_testing",
        name: "Localization Testing",
        status: coreExecStatus,
        statusLabel: coreExecLabel,
        summary: "Audits regional HTTP Content-Language, HTML lang/dir attributes, hreflang links, and localization headers from verified exit countries.",
        limitation: connectedNodesCount > 0
          ? (browserInspectAvailable ? null : "Evaluates HTTP headers and HTML lang attributes (visual UI screenshots require browser inspection).")
          : coreExecDetail,
      },
      {
        id: "PUBLIC_DATA_FETCH",
        name: "Public Data Fetching",
        status: config.publicDataFetchEnabled === true ? "available" : "temporarily_unavailable",
        statusLabel: config.publicDataFetchEnabled === true ? "Available" : "Temporarily unavailable",
        summary: "Single-request HTTPS (port 443, <= 1 MiB JSON/HTML/text) with SSRF protection and TUN IPv4 pinning.",
        limitation: config.publicDataFetchEnabled === true
          ? (turnConfigured ? null : "Direct/STUN peers only unless an external TURN server is configured.")
          : "Disabled by backend feature flag (PUBLIC_DATA_FETCH_ENABLED=false).",
      },
      {
        id: "REGIONAL_UPTIME_MONITOR",
        name: "Regional Uptime Monitoring",
        status: config.regionalUptimeMonitorEnabled === true ? "available" : "configuration_required",
        statusLabel: config.regionalUptimeMonitorEnabled === true ? "Available" : "Configuration required",
        summary: "Scheduled HTTPS uptime checks, latency percentiles, outage/recovery incident tracking, pause/resume/cancel.",
        limitation: config.regionalUptimeMonitorEnabled === true ? null : "Disabled in backend environment (REGIONAL_UPTIME_MONITOR_ENABLED=false).",
      },
      {
        id: "CONTENT_CHANGE_MONITOR",
        name: "Content Change Monitoring",
        status: config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled === true ? "available" : "configuration_required",
        statusLabel: config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled === true ? "Available" : "Configuration required",
        summary: "Scheduled SHA-256 content change tracking with bounded baseline/latest snippet comparison.",
        limitation: config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled === true
          ? null
          : "Requires both CONTENT_CHANGE_MONITOR_ENABLED=true and PUBLIC_DATA_FETCH_ENABLED=true.",
      },
      {
        id: "ECOMMERCE_MONITOR",
        name: "E-Commerce Monitoring",
        status: config.ecommerceMonitorEnabled === true && config.publicDataFetchEnabled === true ? "available" : "configuration_required",
        statusLabel: config.ecommerceMonitorEnabled === true && config.publicDataFetchEnabled === true ? "Available" : "Configuration required",
        summary: "Scheduled price & stock tracking for public HTTPS JSON APIs and HTML product pages (JSON-LD, OpenGraph/meta, CSS selectors).",
        limitation: config.ecommerceMonitorEnabled === true && config.publicDataFetchEnabled === true
          ? null
          : "Requires both ECOMMERCE_MONITOR_ENABLED=true and PUBLIC_DATA_FETCH_ENABLED=true.",
      },
      {
        id: "BROWSER_PAGE_INSPECT",
        name: "Browser Page Inspection",
        status: browserInspectAvailable ? "available" : "coming_soon",
        statusLabel: browserInspectAvailable ? "Available" : "Coming soon",
        summary: "Full rendered DOM inspection, same-origin TUN-pinned subresource auditing, and PNG screenshot capture.",
        limitation: browserInspectAvailable
          ? null
          : "Disabled in backend environment (BROWSER_PAGE_INSPECT_ENABLED=false).",
      },
      {
        id: "SSL_CERTIFICATE_MONITOR",
        name: "SSL Certificate & TLS Monitoring",
        status: config.sslCertificateMonitorEnabled === true ? "available" : "configuration_required",
        statusLabel: config.sslCertificateMonitorEnabled === true ? "Available" : "Configuration required",
        summary: "Inspects live X.509 certificate chains, SHA-256 fingerprints, expiry countdowns, and TLS handshake latency from regional Android exits.",
        limitation: config.sslCertificateMonitorEnabled === true
          ? null
          : "Disabled in backend environment (SSL_CERTIFICATE_MONITOR_ENABLED=false).",
      },
      {
        id: "NETSHARE_INTELLIGENCE",
        name: "NetShare Intelligence & AI Research",
        status: config.intelligenceEnabled === true ? "available" : "configuration_required",
        statusLabel: config.intelligenceEnabled === true ? "Available" : "Configuration required",
        summary: "Multi-page collection, document extraction (HTML, PDF, CSV, JSON, Markdown), multi-format exports, and cited AI/deterministic analysis.",
        limitation: config.aiProvider?.apiKey
          ? null
          : "External LLM provider key is not configured; local deterministic search, extraction, comparison, and planning are active.",
      },
    ];

    const infrastructure = [
      {
        id: "webrtc_turn",
        name: "WebRTC TURN Relay",
        status: turnConfigured ? "available" : "configuration_required",
        statusLabel: turnConfigured ? "Available (UDP)" : "Configuration required",
        detail: turnConfigured
          ? "TURN UDP relay configured (note: backend libjuice is UDP-only)."
          : "STUN/TURN parsing implemented (same-Wi-Fi/STUN works without TURN; external TURN credentials optional for strict CGNAT).",
      },
      {
        id: "task_queue",
        name: "Task Queue",
        status: redisActive ? "available" : "operational_limited",
        statusLabel: redisActive ? "Available (Redis BullMQ)" : "Operational (In-Memory Queue)",
        detail: redisActive
          ? "Connected to Redis BullMQ distributed queue."
          : "Redis is not running locally; resilient in-memory queue fallback is active for single-node execution.",
      },
      {
        id: "ml_allocation",
        name: "Node Ranking / ML",
        status: mlLiveActive ? "available" : "operational_limited",
        statusLabel: mlLiveActive ? "Available (ML Model Connected)" : "Operational (Analytical Fallback)",
        detail: mlLiveActive
          ? `Python ML ranking service connected (${mlProbe.modelVersion || "active"}, circuit breaker: ${mlBreaker.state}).`
          : mlEnabled
            ? `ML allocation enabled but microservice readiness is ${mlProbe.reachable ? "not ready" : "unreachable"} (circuit breaker: ${mlBreaker.state}); deterministic analytical JS fallback active.`
            : "External ML ranking is inactive; deterministic weighted analytical JS fallback selects verified eligible nodes.",
      },
      {
        id: "email_smtp",
        name: "Email Delivery (SMTP)",
        status: smtpConfigured ? "available" : "operational_limited",
        statusLabel: smtpConfigured ? "Available" : "Disabled (Until Production)",
        detail: smtpConfigured
          ? "SMTP email transport enabled and configured."
          : "Email SMTP is disabled until enabled for production (SMTP_ENABLED=false).",
      },
      {
        id: "payments",
        name: "Payment & Checkout Gateway",
        status: safepayStatus.configured ? "available" : "operational_limited",
        statusLabel: safepayStatus.configured
          ? `Available (Safepay ${safepayStatus.environment === "production" ? "Live" : "Sandbox"} + Manual)`
          : "Manual Verification Only",
        detail: safepayStatus.configured
          ? `Safepay ${safepayStatus.environment} hosted checkout is active for Marketplace orders, alongside manual wallet top-up review.`
          : "Bank Transfer, EasyPaisa, and JazzCash top-ups require receipt upload and admin approval. No live payment gateway connected.",
      },
    ];

    return res.json({
      source: "live_backend_config",
      connectedNodesCount,
      geoIpDatabase: {
        provider: geoMeta?.provider || "Unknown",
        versionId: geoMeta?.versionId || "",
      },
      capabilities: buildCapabilitiesPayload(),
      services,
      infrastructure,
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to inspect service availability", error: error.message });
  }
};

export const createTask = async (req, res) => {
  try {
    const { targetUrl, serviceType, targetRegion, executionLimit } = req.body;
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
          targetRegion,
          executionLimit: Number(executionLimit),
          browserPageInspect: serviceType === BROWSER_PAGE_INSPECT ? (req.body?.browserPageInspect || null) : null,
        }))
        .digest("hex");
    }

    if (!targetUrl || !serviceType || !targetRegion || !executionLimit) {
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
    const targetCheck = await validateTarget(targetUrl);
    if (!targetCheck.valid) return res.status(400).json({ message: `Target rejected: ${targetCheck.reason}` });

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

    const pricing = await estimateTaskPrice({
      targetRegion,
      executionLimit: Number(executionLimit),
    });
    const estimatedCost = pricing.quote.totalCredits;

    const wallet = await Wallet.findOne({ userId: req.user._id });

    if (!wallet || wallet.balance < estimatedCost) {
      return res.status(400).json({
        message: "Insufficient credits. Please add credits to your wallet.",
      });
    }

    const task = await runTransaction(async session => {
    const owner = await User.findOneAndUpdate({ _id: req.user._id, status: 'active', isVerified: true,
      role: { $in: ['platform_client', 'both'] } }, { $set: { updatedAt: new Date() } }, { session });
    if (!owner) throw Object.assign(new Error('Account cannot submit tasks'), { status: 403 });
    const [task] = await TestingTask.create([{
      clientId: req.user._id,
      ...(clientRequestKey ? { clientRequestKey, requestHash } : {}),
      targetUrl,
      method: 'GET',
      serviceType,
      ...(serviceType === BROWSER_PAGE_INSPECT ? { browserPageInspect: browserOptions } : {}),
      targetRegion,
      executionLimit,
      estimatedCost,
      pricingSnapshot: pricing.quote,
      status: "pending",
    }], { session });
    await deductCredits({
      userId: req.user._id,
      taskId: task._id,
      category: "task_charge",
      amount: estimatedCost,
      description: `Task submission cost deducted for ${serviceType}`,
      idempotencyKey: `task-submission:${task._id}`,
      session,
    });
    return task;
    });

    // Enqueue task into Redis/in-memory Task Queue for real-time allocation
    let queueResult;
    try { queueResult = await enqueueTask(task); }
    catch { queueResult = { queueType: 'persistent-pending', jobId: null }; }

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
    }).catch(() => {});
    emitUserEvent(req.user._id, "task:status", { taskId: String(task._id), status: "pending", serviceType: task.serviceType, targetRegion: task.targetRegion });
    emitUserEvent(req.user._id, "wallet:updated", { reason: "task_reserved" });

    return res.status(201).json({
      message: "Task submitted and queued for real-time edge node execution",
      task,
      queue: queueResult,
      pricing,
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

export const estimateTaskCost = async (req, res) => {
  try {
    const { targetRegion, executionLimit } = req.body;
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
      executionLimit: limit,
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

export const getTaskById = async (req, res) => {
  try {
    const task = await TestingTask.findById(req.params.id)
      .populate("clientId", "name email")
      .populate("assignedNodeId", "userId deviceName region egressCountryName egressCountryCode status ratingAverage ratingCount");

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

    const [resultDoc, sessionDoc, routingSessionDoc, billingTransactions] = await Promise.all([
      TaskResult.findOne({ taskId: task._id }).lean(),
      TaskSession.findOne({ taskId: task._id }).select("status bandwidthUsedMB latencyMs logs createdAt updatedAt").lean(),
      RoutingSession.findOne({ taskId: task._id }).select("status startedAt endedAt closeReason failureDetail stateHistory createdAt updatedAt").sort({ createdAt: -1 }).lean(),
      (isOwner || isAdmin)
        ? CreditTransaction.find({ userId: task.clientId._id, taskId: task._id }).select("type amount description status createdAt").sort({ createdAt: 1 }).lean()
        : Promise.resolve([]),
    ]);

    const includeObservedNodeIp = isAdmin || isNode;
    const result = resultDoc && !includeObservedNodeIp
      ? (({ observedNodeIp: _omit, ...rest }) => rest)(resultDoc)
      : resultDoc;

    return res.json({
      task,
      result,
      evidence: summarizeResult(task, result, { includeObservedNodeIp }),
      timeline: {
        taskCreatedAt: task.createdAt,
        taskUpdatedAt: task.updatedAt,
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
      { new: true }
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
      ).catch(() => {});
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
      await task.save().catch(() => {});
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
        }).catch(() => {});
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
