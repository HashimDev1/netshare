import User from "../models/User.js";
import NodeDevice from "../models/NodeDevice.js";
import TestingTask from "../models/TestingTask.js";
import CreditTransaction from "../models/CreditTransaction.js";
import AdminLog from "../models/AdminLog.js";
import BandwidthUsage from '../models/BandwidthUsage.js';
import NodeTelemetry from '../models/NodeTelemetry.js';
import MlShadowEvaluation from '../models/MlShadowEvaluation.js';
import Wallet from '../models/Wallet.js';
import mongoose from 'mongoose';
import { publicUser } from '../utils/publicUser.js';
import { restrictAccount } from '../services/accountControlService.js';
import operationalMetrics from '../lib/operationalMetrics.js';
import config from '../config/env.js';
import {
  getGeoIpMetadata,
  reloadGeoIpDatabase,
  isCountryVerificationFresh,
} from '../services/geoIpService.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';
import ResearchProject from '../models/ResearchProject.js';
import CollectedDocument from '../models/CollectedDocument.js';
import MarketplaceOrder from '../models/MarketplaceOrder.js';
import {
  cancelRegionalUptimeMonitor,
  pauseRegionalUptimeMonitor,
  resumeRegionalUptimeMonitor,
} from '../services/regionalUptimeMonitorService.js';
import {
  cancelContentChangeMonitor,
  pauseContentChangeMonitor,
  resumeContentChangeMonitor,
} from '../services/contentChangeMonitorService.js';
import {
  cancelEcommerceMonitor,
  pauseEcommerceMonitor,
  resumeEcommerceMonitor,
} from '../services/ecommerceMonitorService.js';
import {
  cancelSslCertificateMonitor,
  pauseSslCertificateMonitor,
  resumeSslCertificateMonitor,
} from '../services/sslCertificateMonitorService.js';
import { emitToNode, updateConnectedNodeSnapshot, broadcastNodeStatus } from '../services/socketService.js';
import { buildInfrastructureStatus } from '../services/infrastructureStatusService.js';
import { verifyTurnConnectivity } from '../services/webrtcTurnService.js';
import { getQueueDiagnostics } from '../services/taskQueueService.js';
import { testMlRankingService } from '../services/taskAllocationService.js';
import { sendAdminTestEmail, sendSecurityNotificationEmail, verifySmtpConnection } from '../services/emailService.js';

export const getAdminDashboard = async (req, res) => {
  try {
    const sampledAt = new Date();
    const freshnessCutoff = new Date(sampledAt.getTime() - 120_000);
    const totalUsers = await User.countDocuments();
    const totalNodes = await NodeDevice.countDocuments();
    const activeNodes = await NodeDevice.countDocuments({
      status: { $in: ["active", "busy"] },
      lastSeenAt: { $gte: freshnessCutoff },
    });

    const totalTasks = await TestingTask.countDocuments();
    const activeTasks = await TestingTask.countDocuments({
      status: { $in: ["pending", "assigned", "running"] },
    });
    const completedTasks = await TestingTask.countDocuments({
      status: { $in: ['completed', 'settled'] },
    });
    const failedTasks = await TestingTask.countDocuments({ status: 'failed' });
    const totalTransactions = await CreditTransaction.countDocuments();

    const [
      uptimeActive,
      uptimeTotal,
      contentActive,
      contentTotal,
      ecomActive,
      ecomTotal,
      sslActive,
      sslTotal,
      intelligenceTotal,
      collectedDocuments,
      totalOrders,
      paidOrdersCount,
      recentUsers,
      recentTasks,
    ] = await Promise.all([
      RegionalUptimeMonitor.countDocuments({ status: 'active' }),
      RegionalUptimeMonitor.countDocuments({ status: { $ne: 'cancelled' } }),
      ContentChangeMonitor.countDocuments({ status: 'active' }),
      ContentChangeMonitor.countDocuments({ status: { $ne: 'cancelled' } }),
      EcommerceMonitor.countDocuments({ status: 'active' }),
      EcommerceMonitor.countDocuments({ status: { $ne: 'cancelled' } }),
      SslCertificateMonitor.countDocuments({ status: 'active' }),
      SslCertificateMonitor.countDocuments({ status: { $ne: 'cancelled' } }),
      ResearchProject.countDocuments({ deletedAt: null }),
      CollectedDocument.countDocuments(),
      MarketplaceOrder.countDocuments(),
      MarketplaceOrder.countDocuments({ paymentStatus: 'paid' }),
      User.find().select('name email role status createdAt').sort({ createdAt: -1 }).limit(8).lean(),
      TestingTask.find().select('targetUrl serviceType targetRegion status estimatedCost createdAt').populate('clientId', 'name email').sort({ createdAt: -1 }).limit(10).lean(),
    ]);

    const creditTransactions = await CreditTransaction.find({
      type: "credit",
      currency: { $ne: "PKR" },
    });

    const totalCreditsIssued = creditTransactions.reduce(
      (sum, tx) => sum + tx.amount,
      0
    );

    const [usage] = await BandwidthUsage.aggregate([{ $group: { _id: null,
      totalMB: { $sum: '$totalBandwidthMB' }, uploadMB: { $sum: '$uploadBandwidthMB' },
      downloadMB: { $sum: '$downloadBandwidthMB' } } }]);
    const [network] = await NodeDevice.aggregate([
      { $match: { status: { $in: ['active', 'busy'] }, lastSeenAt: { $gte: new Date(sampledAt - 60000) } } },
      { $group: { _id: null, freshNodes: { $sum: 1 }, latencyMs: { $avg: '$latencyMs' },
        activeAssignments: { $sum: '$currentActiveTasks' },
        capacity: { $sum: '$maxConcurrentTasks' } } },
    ]);
    const settledPlusFailed = completedTasks + failedTasks;
    const observedReliabilityPercent = settledPlusFailed > 0
      ? Number(((completedTasks / settledPlusFailed) * 100).toFixed(1))
      : null;
    const totalMonitors = uptimeTotal + contentTotal + ecomTotal + sslTotal;
    return res.json({
      bandwidth: usage || { totalMB: 0, uploadMB: 0, downloadMB: 0 },
      network: { sampledAt, freshnessSeconds: 60, freshNodes: 0, latencyMs: null,
        activeAssignments: 0, capacity: 0, ...network, reliabilityPercent: observedReliabilityPercent },
      totalUsers,
      totalNodes,
      activeNodes,
      totalTasks,
      activeTasks,
      completedTasks,
      failedTasks,
      totalTransactions,
      totalCreditsIssued,
      monitorsSummary: {
        uptimeActive,
        contentActive,
        ecomActive,
        sslActive,
        totalActive: uptimeActive + contentActive + ecomActive + sslActive,
        totalMonitors,
      },
      intelligenceSummary: { totalProjects: intelligenceTotal, collectedDocuments },
      marketplaceSummary: { totalOrders, paidOrdersCount },
      recentUsers: recentUsers.map(u => ({ ...publicUser(u), createdAt: u.createdAt })),
      recentTasks,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch admin dashboard",
      error: error.message,
    });
  }
};

export const getAllUsers = async (req, res) => {
  try {
    const { search, role, status, isVerified, page = 1, limit = 50 } = req.query;
    const query = {};

    if (search) {
      query.$or = [
        { name: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } }
      ];
    }
    if (role) query.role = role;
    if (status) query.status = status;
    if (isVerified !== undefined) query.isVerified = isVerified === 'true';

    const users = await User.find(query)
      .select("-password")
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(Number(limit));

    const total = await User.countDocuments(query);

    return res.json({ users: users.map(publicUser), total, page: Number(page), pages: Math.ceil(total / limit) });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch users", error: error.message });
  }
};

const withEffectiveCountry = (doc, now = new Date()) => {
  const obj = typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc };
  const egressFresh = isCountryVerificationFresh(obj, now, config.egressCountryMaxAgeMs);
  return {
    ...obj,
    egressFresh,
    effectiveCountryCode: egressFresh ? obj.egressCountryCode : 'UNKNOWN',
    effectiveCountryName: egressFresh ? obj.egressCountryName : 'Unknown',
  };
};

export const getAllNodes = async (req, res) => {
  try {
    const { status, region, search } = req.query;
    const query = {};

    if (status) query.status = status;
    if (region) query.region = region;
    if (search) query.deviceName = { $regex: search, $options: "i" };

    const nodes = await NodeDevice.find(query)
      .populate("userId", "name email role")
      .sort({ createdAt: -1 });

    const now = new Date();
    const enrichedNodes = nodes.map((doc) => withEffectiveCountry(doc, now));

    return res.json({
      nodes: enrichedNodes,
      geoipMetadata: getGeoIpMetadata(),
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch nodes", error: error.message });
  }
};

/**
 * POST /api/admin/nodes/geoip-reload
 * Reloads the offline GeoIP MMDB database, invalidates legacy geoip-lite or older MMDB
 * country leases, and prompts connected nodes to re-verify egress against the new dataset.
 */
export const reloadAdminGeoIp = async (req, res) => {
  try {
    const metadata = reloadGeoIpDatabase();
    const activeVersion = metadata.versionId;

    const staleFilter = activeVersion
      ? {
          $or: [
            { geoDetectionMethod: 'geoip_database' },
            { geoProvider: 'geoip-lite' },
            { geoDatabaseVersion: { $nin: ['', activeVersion] } },
          ],
        }
      : {
          $or: [
            { geoDetectionMethod: 'geoip_database' },
            { geoProvider: 'geoip-lite' },
          ],
        };

    const staleNodes = await NodeDevice.find(staleFilter).select('_id status');
    let invalidatedCount = 0;

    if (staleNodes.length > 0) {
      const result = await NodeDevice.updateMany(staleFilter, {
        $set: {
          egressVerified: false,
          egressCountryCode: 'UNKNOWN',
          egressCountryName: 'Unknown',
          egressExpiresAt: null,
          egressDetectionMethod: 'failed',
          countryCode: 'UNKNOWN',
          countryName: 'Unknown',
          region: 'UNKNOWN',
          geoConfidence: 'none',
          geoDetectionMethod: 'stale_geoip_invalidated',
          geoDatabaseVersion: '',
        },
      });
      invalidatedCount = result.modifiedCount ?? staleNodes.length;

      for (const stale of staleNodes) {
        const nodeId = stale._id.toString();
        updateConnectedNodeSnapshot({
          _id: stale._id,
          status: stale.status,
          egressVerified: false,
          egressCountryCode: 'UNKNOWN',
          egressCountryName: 'Unknown',
          countryCode: 'UNKNOWN',
          countryName: 'Unknown',
          region: 'UNKNOWN',
          geoConfidence: 'none',
        });
        broadcastNodeStatus(nodeId, {
          status: stale.status,
          online: stale.status === 'active',
          countryCode: 'UNKNOWN',
          countryName: 'Unknown',
          egressVerified: false,
          reason: 'geoip_database_updated',
          lastSeenAt: new Date(),
        });
        emitToNode(nodeId, 'node:egress_reverify_required', {
          reason: 'geoip_database_updated',
          databaseVersion: activeVersion || null,
        });
      }
    }

    return res.json({
      reloaded: Boolean(metadata.available),
      metadata,
      invalidatedCount,
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to reload GeoIP database", error: error.message });
  }
};

export const getAllTasks = async (req, res) => {
  try {
    const { status, serviceType, region, q } = req.query;
    const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.max(1, Math.min(200, Number.parseInt(req.query.limit, 10) || 100));
    const query = {};

    if (status && status !== 'all') query.status = status;
    if (serviceType && serviceType !== 'all') query.serviceType = serviceType;
    if (region && region !== 'all') query.targetRegion = region;
    if (typeof q === 'string' && q.trim()) {
      const cleanQ = q.trim().slice(0, 200);
      const escaped = cleanQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = /^[a-f\d]{24}$/i.test(cleanQ)
        ? [{ _id: cleanQ }, { targetUrl: { $regex: escaped, $options: 'i' } }]
        : [{ targetUrl: { $regex: escaped, $options: 'i' } }];
    }

    const total = await TestingTask.countDocuments(query);
    let findQuery = TestingTask.find(query)
      .populate("clientId", "name email")
      .populate("assignedNodeId")
      .sort({ createdAt: -1, _id: -1 });
    if (hasPagination) {
      findQuery = findQuery.skip((page - 1) * limit).limit(limit);
    } else {
      findQuery = findQuery.limit(250);
    }
    const tasks = await findQuery;

    return res.json({
      tasks,
      total,
      ...(hasPagination ? { page, limit, pages: Math.ceil(total / limit) } : {}),
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch tasks", error: error.message });
  }
};

export const getAllTransactions = async (req, res) => {
  try {
    const { type, userId } = req.query;
    const query = {};

    if (type) query.type = type;
    if (userId) query.userId = userId;

    const transactions = await CreditTransaction.find(query)
      .populate("userId", "name email role")
      .populate("taskId")
      .sort({ createdAt: -1 });

    return res.json({ transactions });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch transactions", error: error.message });
  }
};

export const blockUser = async (req, res) => {
  try {
    if (req.user._id.toString() === req.params.id) {
      return res.status(400).json({ message: "Admin cannot block themselves" });
    }

    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    user.status = "blocked";
    user.authorizationVersion = (user.authorizationVersion || 0) + 1;
    await user.save();

    try {
      const { disconnectAccountSockets } = await import('../services/socketService.js');
      disconnectAccountSockets(user._id);
    } catch {}

    await AdminLog.create({
      adminId: req.user._id,
      action: "BLOCK_USER",
      details: `Admin blocked user ${user.email}`,
      targetType: "user",
      targetId: user._id,
    });

    try {
      await sendSecurityNotificationEmail(user.email, {
        title: 'Account Suspended',
        message: 'Your NetShare account has been suspended by an administrator. Active sessions have been disconnected.',
        eventType: 'account_suspended',
      });
    } catch {}

    return res.json({
      message: "User blocked successfully",
      user: publicUser(user),
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to block user",
      error: error.message,
    });
  }
};

export const unblockUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    user.status = "active";
    await user.save();

    await AdminLog.create({
      adminId: req.user._id,
      action: "UNBLOCK_USER",
      details: `Admin unblocked user ${user.email}`,
      targetType: "user",
      targetId: user._id,
    });

    try {
      await sendSecurityNotificationEmail(user.email, {
        title: 'Account Access Restored',
        message: 'Your NetShare account suspension has been lifted by an administrator. You may now sign in normally.',
        eventType: 'account_restored',
      });
    } catch {}

    return res.json({
      message: "User unblocked successfully",
      user: publicUser(user),
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to unblock user",
      error: error.message,
    });
  }
};

export const getAdminLogs = async (req, res) => {
  try {
    const logs = await AdminLog.find()
      .populate("adminId", "name email")
      .sort({ createdAt: -1 });

    return res.json({ logs });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch admin logs", error: error.message });
  }
};

export const getUserDetails = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid user ID' });
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    const [wallet, nodes, tasks, audit] = await Promise.all([
      Wallet.findOne({ userId: user._id }),
      NodeDevice.find({ userId: user._id }).select('-apiKey').limit(100),
      TestingTask.find({ clientId: user._id }).select('targetUrl status createdAt estimatedCost').sort({ createdAt: -1 }).limit(50),
      AdminLog.find({ targetType: 'user', targetId: user._id }).sort({ createdAt: -1 }).limit(50),
    ]);
    return res.json({
      user: publicUser(user),
      wallet,
      nodes: nodes.map((doc) => withEffectiveCountry(doc)),
      tasks,
      audit,
    });
  } catch { return res.status(500).json({ message: 'Unable to load user details' }); }
};

export const restrictUser = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid user ID' });
  try {
    const user = await restrictAccount(req.user._id, req.params.id, req.body?.note);
    const { disconnectAccountSockets } = await import('../services/socketService.js');
    disconnectAccountSockets(user._id);
    try {
      await sendSecurityNotificationEmail(user.email, {
        title: 'Account Placed in Restricted Mode',
        message: 'An administrator placed your NetShare account in read-only restricted mode. Task creation and withdrawals are temporarily paused.',
        eventType: 'account_restricted',
      });
    } catch {}
    return res.json({ user: publicUser(user), message: 'Account restricted to read-only access' });
  } catch (error) { return res.status(error.status || 500).json({ message: error.status ? error.message : 'Restriction failed' }); }
};

export const getTelemetryObservability = async (req, res) => {
  try {
    const dbReadyState = mongoose.connection.readyState;
    const summary = operationalMetrics.getMetricsSummary({ dbReadyState });

    if (dbReadyState !== 1) {
      return res.status(503).json({
        ...summary,
        message: "Database service degraded or disconnected",
        databaseMetrics: null,
      });
    }

    const [realNodes, fixtureNodes, totalTelemetry, nullLatencyTelemetry, validLatencyTelemetry, shadowCount] = await Promise.all([
      NodeDevice.countDocuments({ provenance: 'physical_device' }),
      NodeDevice.countDocuments({ provenance: { $in: ['automated_test', 'simulated_dev'] } }),
      NodeTelemetry.countDocuments(),
      NodeTelemetry.countDocuments({ latency: null }),
      NodeTelemetry.countDocuments({ latency: { $ne: null } }),
      MlShadowEvaluation.countDocuments(),
    ]);

    return res.json({
      ...summary,
      databaseMetrics: {
        nodes: {
          physicalDeviceCount: realNodes,
          fixtureCount: fixtureNodes,
        },
        telemetry: {
          totalRecords: totalTelemetry,
          nullLatencyCount: nullLatencyTelemetry,
          measuredLatencyCount: validLatencyTelemetry,
          nullLatencyPercentage: totalTelemetry > 0 ? Number(((nullLatencyTelemetry / totalTelemetry) * 100).toFixed(1)) : 0,
        },
        shadowEvaluations: {
          totalCount: shadowCount,
          retentionDays: 30,
        },
      },
    });
  } catch (error) {
    const dbReadyState = mongoose.connection?.readyState ?? 0;
    const summary = operationalMetrics.getMetricsSummary({ dbReadyState });
    return res.status(500).json({
      ...summary,
      message: "Failed to fetch telemetry observability",
      error: error.message,
    });
  }
};

export const getAdminMonitors = async (req, res) => {
  try {
    const kindFilter = String(req.query.kind || '').trim();
    const statusFilter = String(req.query.status || '').trim();
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const query = statusFilter ? { status: statusFilter } : {};

    const specs = [
      { kind: 'ssl', model: SslCertificateMonitor, serviceType: 'SSL_CERTIFICATE_MONITOR', urlField: 'targetUrl', label: (m) => m.hostname || m.targetUrl },
      { kind: 'uptime', model: RegionalUptimeMonitor, serviceType: 'REGIONAL_UPTIME_MONITOR', urlField: 'targetUrl', label: (m) => m.targetUrl },
      { kind: 'content_change', model: ContentChangeMonitor, serviceType: 'CONTENT_CHANGE_MONITOR', urlField: 'targetUrl', label: (m) => m.targetUrl },
      { kind: 'ecommerce', model: EcommerceMonitor, serviceType: 'ECOMMERCE_MONITOR', urlField: 'productUrl', label: (m) => m.productName || m.productUrl },
    ].filter((spec) => !kindFilter || spec.kind === kindFilter);

    const batches = await Promise.all(
      specs.map(async (spec) => {
        const docs = await spec.model
          .find(query)
          .populate('clientId', 'name email role')
          .sort({ createdAt: -1 })
          .limit(limit)
          .lean();
        return docs.map((doc) => ({
          _id: String(doc._id),
          kind: spec.kind,
          serviceType: spec.serviceType,
          title: spec.label(doc),
          targetUrl: doc[spec.urlField] || '',
          targetRegion: doc.targetRegion || '',
          client: doc.clientId ? {
            _id: String(doc.clientId._id || doc.clientId),
            name: doc.clientId.name || '',
            email: doc.clientId.email || '',
          } : null,
          status: doc.status,
          scheduledRuns: doc.scheduledRuns ?? 0,
          maxRuns: doc.maxRuns ?? 0,
          completedRuns: doc.completedRuns ?? 0,
          failedRuns: doc.failedRuns ?? 0,
          creditBudget: doc.creditBudget ?? 0,
          spentCredits: doc.spentCredits ?? 0,
          refundedCredits: doc.refundedCredits ?? 0,
          lastCertificateStatus: doc.lastCertificateStatus || null,
          lastDaysRemaining: doc.lastDaysRemaining ?? null,
          lastFailureCategory: doc.lastFailureCategory || null,
          lastErrorReason: doc.lastErrorReason || null,
          lastRunAt: doc.lastRunAt || doc.lastObservedAt || null,
          nextRunAt: doc.nextRunAt || null,
          createdAt: doc.createdAt,
        }));
      })
    );

    const monitors = batches.flat().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, limit);
    return res.json({ monitors, total: monitors.length });
  } catch (error) {
    return res.status(500).json({ message: 'Failed to load monitors', error: error.message });
  }
};

export const cancelAdminMonitor = async (req, res) => {
  const { kind, id } = req.params;
  if (!mongoose.isValidObjectId(id)) return res.status(400).json({ message: 'Invalid monitor ID' });
  try {
    let outcome = null;
    if (kind === 'ssl') {
      outcome = await cancelSslCertificateMonitor({ monitorId: id, adminOverride: true });
    } else if (kind === 'uptime') {
      const doc = await RegionalUptimeMonitor.findById(id).select('clientId').lean();
      if (doc) outcome = await cancelRegionalUptimeMonitor({ monitorId: id, clientId: doc.clientId, adminOverride: true });
    } else if (kind === 'content_change') {
      const doc = await ContentChangeMonitor.findById(id).select('clientId').lean();
      if (doc) outcome = await cancelContentChangeMonitor({ monitorId: id, clientId: doc.clientId, adminOverride: true });
    } else if (kind === 'ecommerce') {
      const doc = await EcommerceMonitor.findById(id).select('clientId').lean();
      if (doc) outcome = await cancelEcommerceMonitor({ monitorId: id, clientId: doc.clientId, adminOverride: true });
    } else {
      return res.status(400).json({ message: 'Unsupported monitor type' });
    }
    if (!outcome) return res.status(404).json({ message: 'Monitor not found' });

    await AdminLog.create({
      adminId: req.user._id,
      action: 'CANCEL_MONITOR',
      details: `Admin cancelled ${kind} monitor ${id}`,
      targetType: 'system',
      targetId: id,
    }).catch(() => {});

    return res.json({ message: 'Monitor cancellation processed', ...outcome });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.status ? error.message : 'Failed to cancel monitor',
    });
  }
};

const MONITOR_ADMIN_SPECS = {
  ssl: {
    model: SslCertificateMonitor,
    runModel: SslCertificateRun,
    taskKey: 'sslCertificateMonitorId',
    pause: pauseSslCertificateMonitor,
    resume: resumeSslCertificateMonitor,
  },
  uptime: {
    model: RegionalUptimeMonitor,
    runModel: RegionalUptimeRun,
    taskKey: 'regionalUptimeMonitorId',
    pause: pauseRegionalUptimeMonitor,
    resume: resumeRegionalUptimeMonitor,
  },
  content_change: {
    model: ContentChangeMonitor,
    runModel: ContentChangeRun,
    taskKey: 'contentChangeMonitorId',
    pause: pauseContentChangeMonitor,
    resume: resumeContentChangeMonitor,
  },
  ecommerce: {
    model: EcommerceMonitor,
    runModel: EcommerceObservation,
    taskKey: 'ecommerceMonitorId',
    pause: pauseEcommerceMonitor,
    resume: resumeEcommerceMonitor,
  },
};

export const getAdminMonitorDetails = async (req, res) => {
  const { kind, id } = req.params;
  const spec = MONITOR_ADMIN_SPECS[kind];
  if (!spec) return res.status(400).json({ message: 'Unsupported monitor type' });
  if (!mongoose.isValidObjectId(id)) return res.status(400).json({ message: 'Invalid monitor ID' });

  try {
    const monitor = await spec.model.findById(id).populate('clientId', 'name email role').lean();
    if (!monitor) return res.status(404).json({ message: 'Monitor not found' });

    const [runs, tasks] = await Promise.all([
      spec.runModel.find({ monitorId: id }).sort({ sequence: -1 }).limit(100).lean(),
      TestingTask.find({ [spec.taskKey]: id })
        .populate('assignedNodeId', 'deviceName region countryCode countryName status reliabilityScore')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
    ]);

    const txTaskIds = [monitor._id, ...tasks.map((t) => t._id)];
    const transactions = await CreditTransaction.find({ taskId: { $in: txTaskIds } })
      .populate('userId', 'name email role')
      .sort({ createdAt: -1 })
      .limit(150)
      .lean();

    return res.json({
      kind,
      monitor,
      runs,
      tasks,
      transactions,
    });
  } catch (error) {
    return res.status(500).json({ message: 'Failed to load monitor details', error: error.message });
  }
};

export const toggleAdminMonitorPause = (action) => async (req, res) => {
  const { kind, id } = req.params;
  const spec = MONITOR_ADMIN_SPECS[kind];
  if (!spec) return res.status(400).json({ message: 'Unsupported monitor type' });
  if (!mongoose.isValidObjectId(id)) return res.status(400).json({ message: 'Invalid monitor ID' });

  try {
    const doc = await spec.model.findById(id).select('clientId').lean();
    if (!doc) return res.status(404).json({ message: 'Monitor not found' });
    const fn = action === 'pause' ? spec.pause : spec.resume;
    const outcome = await fn({ monitorId: id, clientId: doc.clientId, adminOverride: true });
    await AdminLog.create({
      adminId: req.user._id,
      action: action === 'pause' ? 'PAUSE_MONITOR' : 'RESUME_MONITOR',
      details: `Admin ${action}d ${kind} monitor ${id}`,
      targetType: 'system',
      targetId: id,
    }).catch(() => {});
    return res.json({ message: `Monitor ${action} processed`, ...outcome });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.status ? error.message : `Failed to ${action} monitor`,
    });
  }
};

export const getAdminInfrastructureStatus = async (_req, res) => {
  try {
    const report = await buildInfrastructureStatus({ refresh: true, includeDetails: true });
    return res.json(report);
  } catch (error) {
    return res.status(500).json({ message: 'Failed to inspect infrastructure status', error: error.message });
  }
};

export const testAdminTurnRelay = async (req, res) => {
  try {
    const relayOnly = req.body?.relayOnly !== false;
    const result = await verifyTurnConnectivity({ relayOnly });
    const report = await buildInfrastructureStatus({ refresh: false, includeDetails: true });
    return res.json({ verification: result, ...report });
  } catch (error) {
    return res.status(500).json({ message: 'TURN verification failed', error: error.message });
  }
};

export const testAdminRedisQueue = async (_req, res) => {
  try {
    const redis = await getQueueDiagnostics({ refreshPing: true, force: true });
    const report = await buildInfrastructureStatus({ refresh: false, includeDetails: true });
    const ok = Boolean(redis.connected || redis.singleInstanceMode);
    return res.json({ verification: { ok, ...redis }, ...report });
  } catch (error) {
    return res.status(500).json({ message: 'Redis queue test failed', error: error.message });
  }
};

export const testAdminMlService = async (_req, res) => {
  try {
    const verification = await testMlRankingService();
    const report = await buildInfrastructureStatus({ refresh: false, includeDetails: true });
    return res.json({ verification, ...report });
  } catch (error) {
    return res.status(500).json({ message: 'ML service test failed', error: error.message });
  }
};

export const testAdminSmtpEmail = async (req, res) => {
  try {
    const adminEmail = req.user?.email;
    if (!adminEmail) {
      return res.status(400).json({ message: 'Signed-in administrator account has no verified email address' });
    }
    const verifyRes = await verifySmtpConnection();
    let dispatchRes = null;
    let dispatchError = null;
    if (verifyRes.ok) {
      try {
        dispatchRes = await sendAdminTestEmail(adminEmail);
      } catch (err) {
        dispatchError = err.message;
      }
    }
    const ok = Boolean(verifyRes.ok && (dispatchRes?.acceptedByEmailProvider ?? dispatchRes?.acceptedBySmtp));
    const report = await buildInfrastructureStatus({ refresh: false, includeDetails: true });
    const acceptedByProvider = Boolean(dispatchRes?.acceptedByEmailProvider ?? dispatchRes?.acceptedBySmtp);
    const payload = {
      verification: {
        ok,
        verify: verifyRes,
        messageId: dispatchRes?.messageId || null,
        acceptedBySmtp: acceptedByProvider,
        acceptedByEmailProvider: acceptedByProvider,
        transportType: verifyRes.transportType || null,
        mode: verifyRes.mode,
        provider: verifyRes.provider || null,
        error: dispatchError || verifyRes.error || null,
      },
      ...report,
    };
    if (!ok) {
      return res.status(503).json({
        message: dispatchError || verifyRes.error || 'Email delivery verification failed',
        ...payload,
      });
    }
    return res.json(payload);
  } catch (error) {
    return res.status(500).json({ message: 'Email delivery test failed', error: error.message });
  }
};
