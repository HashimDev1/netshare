import crypto from "crypto";
import NodeDevice from "../models/NodeDevice.js";
import ParticipationSession from "../models/ParticipationSession.js";
import TaskSession from "../models/TaskSession.js";
import CreditTransaction from "../models/CreditTransaction.js";
import Wallet from "../models/Wallet.js";
import NodeTelemetry from "../models/NodeTelemetry.js";
import NodeHeartbeat from "../models/NodeHeartbeat.js";
import BandwidthUsage from "../models/BandwidthUsage.js";
import {
  DEFAULT_CLIENT_REGIONS,
  getRegionAvailability,
  getGlobalAvailabilitySummary,
} from "../services/regionAvailabilityService.js";
import {
  extractClientIp,
  resolveIpLocation,
  resolveEgressFromRequest,
  resolveDeviceObservedIp,
  isPrivateOrLocalIp,
  normalizeCountry,
  anonymizeIp,
  getCountryFlag,
  classifyEgressConnection,
  issueEgressChallenge,
  verifyEgressChallenge,
} from "../services/geoIpService.js";
import { abortAndroidRoutesForNode } from "../services/secureTaskRoutingService.js";
import { broadcastNodeStatus, updateConnectedNodeSnapshot } from "../services/socketService.js";
import logger from '../lib/logger.js';
import config from '../config/env.js';
import TaskResult from '../models/TaskResult.js';
import { fromSubunits, normalizeCredits, toSubunits } from '../services/creditPrecision.js';
import { getActivePricingPolicy } from '../services/pricingService.js';

// A configured/default node score is not a measured task outcome rate.
const recordedOutcomeRate = async nodeId => {
  const [row] = await TaskResult.aggregate([{ $match: { nodeId } }, { $group: {
    _id: null, samples: { $sum: 1 }, successes: { $sum: { $cond: [{ $eq: ['$success', true] }, 1, 0] } },
  } }]);
  return { samples: row?.samples ?? 0, rate: row?.samples ? Number((row.successes / row.samples * 100).toFixed(2)) : null };
};

const generateSessionId = () =>
  `sess_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;

const invalidSettings = (body) => {
  for (const key of ['bandwidthLimitMB', 'bandwidthLimit', 'uploadSpeedCapMbps', 'downloadSpeedCapMbps', 'speedCapMbps', 'maxConcurrentTasks']) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!['number', 'string'].includes(typeof body[key]) || !Number.isFinite(value) || value <= 0 ||
        (key === 'maxConcurrentTasks' && !Number.isSafeInteger(value))) return key;
  }
  if (body.region !== undefined && (typeof body.region !== 'string' || !body.region.trim() || body.region.length > 100)) return 'region';
  return null;
};

/**
 * GET /api/node/availability
 * Live client-facing region capacity derived from nodes that can receive work now.
 */
export const getAvailableRegions = async (req, res) => {
  try {
    const hasExplicit = typeof req.query.regions === "string" && req.query.regions.trim().length > 0;
    const requested = hasExplicit
      ? req.query.regions
          .split(",")
          .map((region) => region.trim())
          .filter(Boolean)
          .slice(0, 50)
      : [];

    const [regions, summary] = await Promise.all([
      getRegionAvailability(requested),
      getGlobalAvailabilitySummary(),
    ]);

    res.set("Cache-Control", "no-store");
    return res.json({
      generatedAt: new Date().toISOString(),
      eligibility:
        "active + connected + fresh heartbeat + healthy + free task slot + remaining bandwidth + authorized owner",
      summary: {
        totalOnlineNodes: summary.totalOnlineNodes,
        totalEligibleNodes: summary.totalEligibleNodes,
        totalBusyNodes: summary.totalBusyNodes,
        totalOfflineNodes: summary.totalOfflineNodes,
        countriesWithAvailableNodes: summary.countriesWithAvailableNodes,
        devLocalhostTestingActive: Boolean(summary.devLocalhostTestingActive),
        lastRefreshedAt: summary.lastRefreshedAt,
      },
      countries: regions,
      regions,
    });
  } catch (error) {
    logger.error({ err: error }, "Region availability lookup failed");
    return res.status(500).json({
      message: "Failed to fetch region availability",
    });
  }
};

/**
 * Register a new node device for the authenticated user
 */
export const registerNode = async (req, res) => {
  try {
    const invalid = invalidSettings(req.body);
    if (invalid) return res.status(400).json({ message: `Invalid ${invalid}` });
    const {
      deviceName,
      deviceId,
      deviceFingerprint,
      region,
      bandwidthLimitMB = 2048,
      uploadSpeedCapMbps = 5,
      downloadSpeedCapMbps = 10,
      speedCapMbps,
      maxConcurrentTasks = 1,
    } = req.body;

    if (!deviceName) {
      return res.status(400).json({
        message: "deviceName is required",
      });
    }

    const existingNode = await NodeDevice.findOne({ userId: req.user._id });

    if (existingNode) {
      return res.status(400).json({
        message: "A node device is already registered for this account",
        node: existingNode,
      });
    }

    const clientIp = extractClientIp(req, config.trustProxy, config.trustedProxyIps);
    const geo = resolveIpLocation(clientIp);
    const maskedIp = anonymizeIp(clientIp);
    const now = new Date();

    const node = await NodeDevice.create({
      userId: req.user._id,
      deviceName,
      deviceId: deviceId || deviceFingerprint || `dev_${Date.now().toString(36)}`,
      deviceFingerprint: deviceFingerprint || deviceId || "",
      // Never treat registration headers or client-supplied region as verified task egress
      region: 'UNKNOWN',
      countryCode: 'UNKNOWN',
      countryName: 'Unknown',
      observedIp: maskedIp,
      connectionIp: maskedIp,
      connectionCountryCode: geo.countryCode,
      connectionCountryName: geo.countryName,
      connectionDetectedAt: now,
      egressIp: "",
      egressCountryCode: 'UNKNOWN',
      egressCountryName: 'Unknown',
      egressDetectedAt: null,
      egressExpiresAt: null,
      egressDetectionMethod: 'none',
      egressVerified: false,
      taskEgressVerified: false,
      geoDetectedAt: now,
      geoDetectionMethod: clientIp && isPrivateOrLocalIp(clientIp) ? 'local_loopback' : 'unverified_registration',
      geoConfidence: 'none',
      bandwidthLimitMB: Number(bandwidthLimitMB),
      uploadSpeedCapMbps: Number(req.body.uploadSpeedCapMbps ?? speedCapMbps ?? uploadSpeedCapMbps),
      downloadSpeedCapMbps: Number(req.body.downloadSpeedCapMbps ?? speedCapMbps ?? downloadSpeedCapMbps),
      speedCapMbps: Number(req.body.downloadSpeedCapMbps ?? speedCapMbps ?? downloadSpeedCapMbps),
      maxConcurrentTasks: Number(maxConcurrentTasks) || 1,
      status: "inactive",
      reliabilityScore: 100,
      successRate: 100,
      lastSeenAt: new Date(),
    });

    return res.status(201).json({
      message: "Node device registered successfully",
      node,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Node registration failed",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/dashboard
 * Aggregated metrics for node participant dashboard
 */
export const getNodeDashboard = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });

    if (!node) {
      return res.status(404).json({
        message: "No node registered for this user",
        isRegistered: false,
      });
    }

    // Viewing a dashboard is not evidence of a live participant device.

    // Calculate credits earned today
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const todayTransactions = await CreditTransaction.find({
      userId: req.user._id,
      type: "credit",
      status: 'completed',
      $or: [{ idempotencyKey: /^task-reward:/ }, { category: "node_reward" }],
      createdAt: { $gte: startOfToday },
    });

    const creditsEarnedToday = fromSubunits(
      todayTransactions.reduce((sum, tx) => sum + toSubunits(tx.amount || 0), 0)
    );

    // Fetch active session if any
    const activeSession = await ParticipationSession.findOne({
      deviceId: node._id,
      status: "active",
    }).sort({ createdAt: -1 });

    const [wallet, outcome, activePolicy] = await Promise.all([
      Wallet.findOne({ userId: req.user._id }),
      recordedOutcomeRate(node._id),
      getActivePricingPolicy(),
    ]);

    return res.json({
      status: node.status,
      bandwidthUsed: node.usedBandwidthMB || 0,
      bandwidthLimit: node.bandwidthLimitMB || 2048,
      uploadSpeedCap: node.uploadSpeedCapMbps || 5,
      downloadSpeedCap: node.downloadSpeedCapMbps || 10,
      activeTasks: node.currentActiveTasks || 0,
      creditsEarned: creditsEarnedToday,
      lifetimeCredits: normalizeCredits(wallet?.earnedCredits ?? wallet?.balance ?? 0),
      walletBalance: normalizeCredits(wallet?.balance ?? 0),
      withdrawableCredits: normalizeCredits(Math.min(wallet?.balance ?? 0, wallet?.withdrawableCredits ?? 0)),
      pkrPerCredit: Number(activePolicy.pkrPerCredit || 1),
      reliabilityScore: outcome.rate,
      successRate: outcome.rate,
      reliabilitySampleCount: outcome.samples,
      latencyMs: node.latencyMs ?? null,
      device: {
        id: node._id,
        deviceName: node.deviceName,
        deviceId: node.deviceId,
        deviceFingerprint: node.deviceFingerprint,
        region: node.region,
        countryCode: node.egressCountryCode || node.countryCode || 'UNKNOWN',
        countryName: node.egressCountryName || node.countryName || 'Unknown',
        flag: getCountryFlag(node.egressCountryCode || node.countryCode),
        egressVerified: Boolean(node.egressVerified),
        verificationStatus: node.verificationStatus || (node.egressVerified ? 'verified' : 'unverified'),
        egressConnectionClass: node.egressConnectionClass || 'unknown',
        externalVpnDetected: Boolean(node.externalVpnDetected),
        vpnRouted: Boolean(node.vpnRouted),
        splitTunnelDetected: Boolean(node.splitTunnelDetected),
        networkType: node.lastNetworkType || 'unknown',
        networkRevision: node.networkRevision || 0,
        egressDetectedAt: node.egressDetectedAt || null,
        maxConcurrentTasks: node.maxConcurrentTasks,
        lastSeenAt: node.lastSeenAt,
      },
      currentSession: activeSession
        ? {
            sessionId: activeSession.sessionId,
            startTime: activeSession.startTime || activeSession.startedAt,
            bandwidthUsed: activeSession.bandwidthUsed || activeSession.bandwidthUsedMB || 0,
            creditsEarned: activeSession.creditsEarned || 0,
          }
        : null,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch node dashboard data",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/my-node
 */
export const getMyNode = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });

    if (!node) {
      return res.status(404).json({ message: "Node not found" });
    }

    return res.json({ node });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch node",
      error: error.message,
    });
  }
};

/**
 * PUT /api/node/settings
 */
export const updateNodeSettings = async (req, res) => {
  try {
    const invalid = invalidSettings(req.body);
    if (invalid) return res.status(400).json({ message: `Invalid ${invalid}` });
    const {
      region,
      bandwidthLimitMB,
      bandwidthLimit,
      uploadSpeedCapMbps,
      downloadSpeedCapMbps,
      speedCapMbps,
      maxConcurrentTasks,
    } = req.body;

    const node = await NodeDevice.findOne({ userId: req.user._id });

    if (!node) {
      return res.status(404).json({ message: "Node not found" });
    }

    if (req.body?.nodeId && String(req.body.nodeId) !== String(node._id)) {
      return res.status(403).json({ message: "Forbidden: cannot modify another node's settings" });
    }

    // Client-supplied region/country fields are intentionally ignored to prevent country spoofing.
    // Country availability is updated strictly from verified public-IP egress detection.
    if (bandwidthLimitMB !== undefined || bandwidthLimit !== undefined) {
      node.bandwidthLimitMB = Number(bandwidthLimitMB ?? bandwidthLimit);
    }
    if (uploadSpeedCapMbps !== undefined) {
      node.uploadSpeedCapMbps = Number(uploadSpeedCapMbps);
    } else if (speedCapMbps !== undefined) {
      node.uploadSpeedCapMbps = Number(speedCapMbps);
    }
    if (downloadSpeedCapMbps !== undefined) {
      node.downloadSpeedCapMbps = Number(downloadSpeedCapMbps);
      node.speedCapMbps = Number(downloadSpeedCapMbps);
    } else if (speedCapMbps !== undefined) {
      node.speedCapMbps = Number(speedCapMbps);
      node.downloadSpeedCapMbps = Number(speedCapMbps);
    }
    if (maxConcurrentTasks !== undefined) {
      node.maxConcurrentTasks = Math.max(1, Number(maxConcurrentTasks));
    }

    // Atomic with allocation claims: an in-flight task retains its immutable policy.
    const changes = Object.fromEntries(node.modifiedPaths().map(key => [key, node.get(key)]));
    const updated = await NodeDevice.findOneAndUpdate(
      { _id: node._id, currentActiveTasks: 0 }, { $set: changes }, { new: true, runValidators: true }
    );
    if (!updated) return res.status(409).json({ message: 'Wait for active tasks to finish before changing routing limits' });
    // A settings request is not a device heartbeat.
    return res.json({ message: "Node settings updated successfully", node: updated });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to update node settings",
      error: error.message,
    });
  }
};

const closeActiveParticipationSessions = async (deviceId, reason = 'user_requested') => {
  const now = new Date();
  await ParticipationSession.updateMany(
    { deviceId, status: 'active' },
    {
      $set: {
        status: 'stopped',
        endTime: now,
        stoppedAt: now,
        stopReason: reason,
      },
    }
  );
  return ParticipationSession.findOne({ deviceId })
    .sort({ stoppedAt: -1, createdAt: -1 });
};

/**
 * POST or PUT /api/node/start
 * Starts a new participation session
 */
export const startParticipation = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });

    if (!node) {
      return res.status(404).json({
        message: "No registered node found. Please register your device first.",
      });
    }

    node.status = "active";
    node.lastSeenAt = new Date();
    await node.save();

    // Close any orphaned previous active sessions cleanly before starting a new one
    await closeActiveParticipationSessions(node._id, 'superseded_by_new_start');

    const sessionId = generateSessionId();

    const session = await ParticipationSession.create({
      sessionId,
      userId: req.user._id,
      deviceId: node._id,
      nodeId: node._id,
      startTime: new Date(),
      startedAt: new Date(),
      bandwidthUsed: 0,
      bandwidthUsedMB: 0,
      latency: node.latencyMs || null,
      packetLoss: null,
      networkQuality: "Not measured",
      activeTasksCount: node.currentActiveTasks || 0,
      creditsEarned: 0,
      status: "active",
    });

    return res.json({
      message: "Participation session started successfully",
      node,
      session,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to start participation",
      error: error.message,
    });
  }
};

/**
 * POST or PUT /api/node/stop
 * Closes current participation session
 */
export const stopParticipation = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });

    if (!node) {
      return res.status(404).json({ message: "Node not found" });
    }

    // Even if socket disconnect already flipped node.status to 'inactive',
    // guarantee any remaining active ParticipationSession is closed cleanly.
    if (node.status === 'inactive') {
      const stopReason = req.body?.reason || 'user_requested';
      const session = await closeActiveParticipationSessions(node._id, stopReason);
      return res.json({ message: "Node is already inactive", node, session });
    }

    // If draining and tasks completed, finish the drain
    if (node.status === 'draining') {
      const activeTasks = node.currentActiveTasks || 0;
      if (activeTasks === 0) {
        node.status = 'inactive';
        node.currentActiveTasks = 0;
        node.egressVerified = false;
        node.egressCountryCode = 'UNKNOWN';
        node.egressCountryName = 'Unknown';
        node.egressExpiresAt = null;
        node.countryCode = 'UNKNOWN';
        node.countryName = 'Unknown';
        node.region = 'UNKNOWN';
        node.geoConfidence = 'none';
        node.geoDatabaseVersion = '';
        node.lastSeenAt = new Date();
        await node.save();
        updateConnectedNodeSnapshot(node);
        broadcastNodeStatus(node._id.toString(), {
          status: 'inactive',
          online: false,
          countryCode: 'UNKNOWN',
          countryName: 'Unknown',
          egressVerified: false,
          lastSeenAt: node.lastSeenAt,
        });

        const session = await closeActiveParticipationSessions(
          node._id,
          req.body?.reason || 'drain_completed'
        );

        logger.info({
          nodeId: node._id.toString(),
          event: 'NODE_STOPPED',
          reason: 'drain_completed',
          sessionId: session?.sessionId,
        }, 'Node drain completed — stopped');

        return res.json({
          message: "Drain completed. Participation stopped.",
          status: 'inactive',
          node,
          session,
        });
      }

      // Still draining with active tasks
      return res.json({
        message: `Node is still draining with ${activeTasks} active task(s).`,
        status: 'draining',
        activeTasks,
        node,
      });
    }

    const activeTasks = node.currentActiveTasks || 0;

    if (activeTasks > 0) {
      // Enter draining state — no new tasks, wait for active to finish
      node.status = 'draining';
      node.lastSeenAt = new Date();
      await node.save();

      logger.info({
        nodeId: node._id.toString(),
        activeTasks,
        event: 'NODE_DRAINING',
      }, `Node entering draining state with ${activeTasks} active task(s)`);

      return res.json({
        message: `Stop requested. Node is draining ${activeTasks} active task(s). Node will stop after tasks complete or timeout.`,
        status: 'draining',
        activeTasks,
        node,
      });
    }

    // No active tasks — stop immediately
    node.status = 'inactive';
    node.currentActiveTasks = 0;
    node.egressVerified = false;
    node.egressCountryCode = 'UNKNOWN';
    node.egressCountryName = 'Unknown';
    node.egressExpiresAt = null;
    node.countryCode = 'UNKNOWN';
    node.countryName = 'Unknown';
    node.region = 'UNKNOWN';
    node.geoConfidence = 'none';
    node.geoDetectionMethod = 'none';
    node.geoDatabaseVersion = '';
    node.lastSeenAt = new Date();
    await node.save();
    updateConnectedNodeSnapshot(node);
    broadcastNodeStatus(node._id.toString(), {
      status: 'inactive',
      online: false,
      countryCode: 'UNKNOWN',
      countryName: 'Unknown',
      egressVerified: false,
      lastSeenAt: node.lastSeenAt,
    });

    const session = await closeActiveParticipationSessions(
      node._id,
      req.body?.reason || 'user_requested'
    );

    logger.info({
      nodeId: node._id.toString(),
      event: 'NODE_STOPPED',
      sessionId: session?.sessionId,
    }, 'Node participation stopped');

    return res.json({
      message: "Participation stopped successfully",
      status: 'inactive',
      node,
      session,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to stop participation",
      error: error.message,
    });
  }
};

/**
 * PUT /api/node/pause
 * Pauses participation — prevents new task assignments but keeps connection and heartbeats
 */
export const pauseParticipation = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });
    if (!node) {
      return res.status(404).json({ message: "Node not found" });
    }

    if (!['active', 'busy'].includes(node.status)) {
      return res.status(400).json({
        message: `Cannot pause node in '${node.status}' state. Node must be active or busy.`,
      });
    }

    node.status = 'paused';
    node.lastSeenAt = new Date();
    await node.save();

    logger.info({
      nodeId: node._id.toString(),
      event: 'NODE_PAUSED',
      activeTasks: node.currentActiveTasks,
    }, 'Node participation paused');

    return res.json({
      message: "Participation paused. Node will not receive new tasks. Heartbeats continue.",
      status: 'paused',
      node,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to pause participation",
      error: error.message,
    });
  }
};

/**
 * PUT /api/node/resume
 * Resumes participation after pause
 */
export const resumeParticipation = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });
    if (!node) {
      return res.status(404).json({ message: "Node not found" });
    }

    if (node.status !== 'paused') {
      return res.status(400).json({
        message: `Cannot resume node in '${node.status}' state. Node must be paused.`,
      });
    }

    // Check bandwidth limit before resuming
    const limitMB = node.bandwidthLimitMB || 2048;
    const usedMB = node.usedBandwidthMB || 0;
    if (usedMB >= limitMB) {
      return res.status(400).json({
        message: "Cannot resume: bandwidth limit exhausted. Reset or increase limit.",
        usedMB,
        limitMB,
      });
    }

    // Resume to active (or busy if tasks are running)
    node.status = (node.currentActiveTasks || 0) > 0 ? 'busy' : 'active';
    node.lastSeenAt = new Date();
    await node.save();

    logger.info({
      nodeId: node._id.toString(),
      event: 'NODE_RESUMED',
      newStatus: node.status,
    }, 'Node participation resumed');

    return res.json({
      message: "Participation resumed.",
      status: node.status,
      node,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to resume participation",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/session/current
 * Real-time monitoring metrics for the active session
 */
export const getCurrentSession = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });

    if (!node) {
      return res.status(404).json({ message: "Node not found" });
    }

    let session = await ParticipationSession.findOne({
      deviceId: node._id,
      status: "active",
    }).sort({ createdAt: -1 });

    // If node is active but no session record exists, create one seamlessly
    if (!config.isProduction && !session && node.status === "active") {
      session = await ParticipationSession.create({
        sessionId: generateSessionId(),
        userId: req.user._id,
        deviceId: node._id,
        nodeId: node._id,
        startTime: new Date(),
        bandwidthUsed: 0,
        latency: node.latencyMs || null,
        packetLoss: null,
        networkQuality: "Not measured",
        activeTasksCount: node.currentActiveTasks || 0,
        creditsEarned: 0,
        status: "active",
      });
    }

    if (!session) {
      return res.json({
        active: false,
        message: "No active participation session running",
        session: null,
      });
    }

    // Calculate duration in seconds
    const start = session.startTime || session.startedAt || session.createdAt;
    const connectedDurationSec = Math.max(
      0,
      Math.floor((Date.now() - new Date(start).getTime()) / 1000)
    );

    // Fetch active task if assigned
    const assignedTaskSession = await TaskSession.findOne({
      nodeId: node._id,
      status: { $in: ["created", "running"] },
    })
      .populate("taskId")
      .populate("clientId", "name email");

    // Use actual stored latency from telemetry — no simulated noise
    const recentHeartbeat = await NodeHeartbeat.findOne({ nodeId: node._id, timestamp: { $gte: new Date(Date.now() - 60000) } }).sort({ timestamp: -1 });
    const currentLatency = recentHeartbeat?.networkStatus?.latencyMs ?? node.latencyMs ?? null;
    const outcome = await recordedOutcomeRate(node._id);

    // Assess network quality based on latency & packet loss
    let quality = "Not measured";
    if (currentLatency == null) quality = "Not measured";
    else if (currentLatency < 40) quality = "Excellent";
    else if (currentLatency <= 90) quality = "Good";
    else if (currentLatency <= 140) quality = "Fair";
    else quality = "Poor";

    return res.json({
      active: true,
      sessionId: session.sessionId,
      status: session.status,
      startTime: session.startTime || session.startedAt,
      connectedDurationSec,
      assignedTasksCount: node.currentActiveTasks || 0,
      assignedTask: assignedTaskSession || null,
      bandwidthConsumedMB: session.bandwidthUsed || session.bandwidthUsedMB || 0,
      latency: currentLatency,
      packetLoss: recentHeartbeat?.networkStatus?.packetLoss ?? null,
      packetLossSource: recentHeartbeat?.networkStatus?.packetLossSource ?? null,
      stabilityJitterMs: recentHeartbeat?.networkStatus?.stabilityJitterMs ?? null,
      uploadSpeedMbps: recentHeartbeat?.networkStatus?.uploadSpeedMbps ?? null,
      downloadSpeedMbps: recentHeartbeat?.networkStatus?.downloadSpeedMbps ?? null,
      networkQuality: quality,
      creditsGenerated: session.creditsEarned || 0,
      node: {
        deviceName: node.deviceName,
        region: node.region,
        uploadSpeedCap: node.uploadSpeedCapMbps,
        downloadSpeedCap: node.downloadSpeedCapMbps,
        reliabilityScore: outcome.rate,
        reliabilitySampleCount: outcome.samples,
      },
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch current session",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/transactions
 * Node participant earning history
 */
export const getNodeTransactions = async (req, res) => {
  try {
    const transactions = await CreditTransaction.find({
      userId: req.user._id,
    })
      .sort({ createdAt: -1 })
      .limit(50);

    const wallet = await Wallet.findOne({ userId: req.user._id });

    return res.json({
      balance: wallet?.balance || 0,
      earnedCredits: wallet?.earnedCredits || 0,
      transactions,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch node transactions",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/assigned-task
 */
export const getAssignedTask = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });

    if (!node) {
      return res.status(404).json({ message: "Node not found" });
    }

    const session = await TaskSession.findOne({
      nodeId: node._id,
      status: { $in: ["created", "running"] },
    })
      .populate("taskId")
      .populate("clientId", "name email");

    if (!session) {
      return res.json({
        message: "No assigned task found",
        assignedTask: null,
      });
    }

    return res.json({
      assignedTask: session,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch assigned task",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/api-key
 * Returns current API key or generates one if not yet created
 */
export const getNodeApiKey = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });
    if (!node) {
      return res.status(404).json({ message: "Node device not found" });
    }

    if (!node.apiKey) {
      node.apiKey = `nsk_live_${crypto.randomBytes(24).toString("hex")}`;
      await node.save();
    }

    return res.json({
      nodeId: node._id,
      deviceName: node.deviceName,
      apiKey: node.apiKey,
      message: "Keep this API Key confidential. It is used by netshare-agent and mobile background workers to authenticate.",
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to retrieve node API key",
      error: error.message,
    });
  }
};

/**
 * POST /api/node/api-key/regenerate
 * Rolls a fresh API key for the node device
 */
export const regenerateNodeApiKey = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });
    if (!node) {
      return res.status(404).json({ message: "Node device not found" });
    }

    node.apiKey = `nsk_live_${crypto.randomBytes(24).toString("hex")}`;
    await node.save();

    return res.json({
      nodeId: node._id,
      deviceName: node.deviceName,
      apiKey: node.apiKey,
      message: "New Node API Key generated. Previous key has been invalidated.",
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to regenerate node API key",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/telemetry
 * Fetches recent historical telemetry for graph rendering
 */
export const getNodeTelemetryHistory = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });
    if (!node) {
      return res.status(404).json({ message: "Node device not found" });
    }

    const limit = Math.min(100, Math.max(10, parseInt(req.query.limit || "30", 10)));
    const telemetry = await NodeTelemetry.find({ nodeId: node._id })
      .sort({ timestamp: -1 })
      .limit(limit);

    return res.json({
      nodeId: node._id,
      count: telemetry.length,
      telemetry: telemetry.reverse(), // Ascending chronological order for charts
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch node telemetry",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/heartbeats
 * Returns recent heartbeats
 */
export const getNodeHeartbeats = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });
    if (!node) {
      return res.status(404).json({ message: "Node device not found" });
    }

    const limit = Math.min(50, Math.max(5, parseInt(req.query.limit || "20", 10)));
    const heartbeats = await NodeHeartbeat.find({ nodeId: node._id })
      .sort({ timestamp: -1 })
      .limit(limit);

    return res.json({
      nodeId: node._id,
      count: heartbeats.length,
      heartbeats,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch node heartbeats",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/bandwidth-usage
 * Returns bandwidth usage breakdown
 */
export const getNodeBandwidthHistory = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });
    if (!node) {
      return res.status(404).json({ message: "Node device not found" });
    }

    const usages = await BandwidthUsage.find({ nodeId: node._id })
      .populate("taskId", "serviceType targetUrl estimatedCost")
      .sort({ timestamp: -1 })
      .limit(50);

    return res.json({
      nodeId: node._id,
      totalUsedMB: node.usedBandwidthMB || 0,
      bandwidthLimitMB: node.bandwidthLimitMB || 2048,
      usages,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch bandwidth usage",
      error: error.message,
    });
  }
};

/**
 * GET /api/node/egress-echo
 * Returns the server-observed direct peer IP classification for this node request.
 * Never returns client-supplied country claims or raw full IPs over unverified channels.
 */
export const getEgressEcho = async (req, res) => {
  try {
    const directIp = extractClientIp(req, config.trustProxy, config.trustedProxyIps);
    const geo = resolveIpLocation(directIp);
    const ipVerified = !geo.isPrivate;
    const countryResolved = ipVerified && geo.countryCode !== 'UNKNOWN' && geo.confidence === 'high';
    const countryCode = countryResolved ? geo.countryCode : 'UNKNOWN';
    const egressChallengeToken = issueEgressChallenge({
      userId: req.user._id,
      observedIp: directIp || '',
    });
    res.set("Cache-Control", "no-store");
    return res.json({
      isPrivate: geo.isPrivate,
      verified: ipVerified,
      ipVerified,
      countryResolved,
      countryCode,
      countryName: countryResolved ? geo.countryName : 'Unknown',
      flag: getCountryFlag(countryCode),
      confidence: countryResolved ? geo.confidence : 'none',
      maskedIp: anonymizeIp(directIp),
      detectionMethod: ipVerified ? 'backend_http_egress' : (geo.detectionMethod || 'local_loopback'),
      geoDetectionMethod: geo.detectionMethod || 'none',
      geoProvider: geo.provider || null,
      geoDatabaseVersion: geo.databaseVersion || null,
      egressChallengeToken,
      observedAt: new Date().toISOString(),
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to inspect HTTP egress",
      error: error.message,
    });
  }
};

/**
 * POST /api/node/verify-egress
 * Resolves the node's public HTTP egress IP strictly from the server-observed peer
 * (or explicitly configured trusted proxy chain). Never trusts client-claimed
 * IP addresses, countries, region strings, or egressVerified flags.
 */
export const verifyNodeEgress = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });
    if (!node) {
      return res.status(404).json({ message: "Node device not found" });
    }

    const claimedNodeId = req.body?.nodeId ?? req.body?.targetNodeId;
    if (claimedNodeId && String(claimedNodeId) !== String(node._id)) {
      return res.status(403).json({
        message: "Forbidden: cannot modify another node's egress verification state",
      });
    }
    if (req.body?.userId && String(req.body.userId) !== String(req.user._id)) {
      return res.status(403).json({
        message: "Forbidden: user identity mismatch on egress verification",
      });
    }

    const directIp = extractClientIp(req, config.trustProxy, config.trustedProxyIps);

    // Reject replayed, expired, cross-user, or IP-mismatched challenge tokens when supplied.
    const challengeToken = typeof req.body?.egressChallengeToken === 'string'
      ? req.body.egressChallengeToken.trim()
      : '';
    if (challengeToken) {
      const challengeCheck = verifyEgressChallenge(challengeToken, {
        userId: req.user._id,
        nodeId: node._id,
        currentIp: directIp || '',
      });
      if (!challengeCheck.valid) {
        return res.status(403).json({
          message: `Egress challenge rejected: ${challengeCheck.reason}`,
          code: 'EGRESS_CHALLENGE_REJECTED',
        });
      }
    }

    // Reject stale verification updates carrying an older networkRevision.
    const submittedRevision = Number(req.body?.networkRevision);
    if (Number.isInteger(submittedRevision) && submittedRevision < (node.networkRevision || 0)) {
      return res.status(409).json({
        message: 'Stale network revision; fresh re-verification is required',
        code: 'STALE_NETWORK_REVISION',
        currentNetworkRevision: node.networkRevision || 0,
      });
    }

    const egress = resolveEgressFromRequest({ directIp });

    // Log rejected spoofing attempts without ever trusting client-claimed country/region fields
    if (req.body?.countryCode || req.body?.countryName || req.body?.region || req.body?.egressVerified !== undefined) {
      logger.warn({
        nodeId: node._id,
        userId: req.user._id,
        claimedCountryCode: req.body?.countryCode || null,
        claimedRegion: req.body?.region || null,
      }, 'Ignored untrusted client-supplied region/country fields in verify-egress');
    }

    // Optional unverified device-side diagnostic IP (stored strictly apart; never authoritative)
    const reportedProbeIp = typeof req.body?.observedPublicIp === 'string' ? req.body.observedPublicIp.trim() : null;
    const deviceObserved = resolveDeviceObservedIp(reportedProbeIp);

    const networkType = typeof req.body?.networkType === 'string'
      ? req.body.networkType.trim().slice(0, 32) || 'unknown'
      : 'unknown';
    const externalVpnDetected = Boolean(req.body?.externalVpnActive);
    const hasVpnRoutedField = typeof req.body?.vpnRouted === 'boolean';
    const vpnRouted = hasVpnRoutedField ? req.body.vpnRouted : externalVpnDetected;

    // Detect split tunneling:
    // 1. OS reports external VPN app active, yet default app route lacks TRANSPORT_VPN; OR
    // 2. Both backend HTTP peer and device task HTTP probe are resolved to DIFFERENT countries.
    const crossPathCountryConflict = Boolean(
      egress.verified &&
      egress.countryResolved &&
      deviceObserved.countryCode &&
      deviceObserved.countryCode !== 'UNKNOWN' &&
      deviceObserved.countryCode !== egress.countryCode
    );
    const splitTunnelDetected = Boolean(
      (externalVpnDetected && hasVpnRoutedField && req.body.vpnRouted === false) ||
      crossPathCountryConflict
    );

    const now = new Date();
    const countryResolved = Boolean(egress.verified && egress.countryResolved && !splitTunnelDetected);
    const expiresAt = countryResolved
      ? new Date(now.getTime() + config.egressCountryMaxAgeMs)
      : null;

    const prevRevision = Number(node.networkRevision || 0);
    const prevEgressVerified = Boolean(node.egressVerified);
    const prevCountryCode = String(node.egressCountryCode || 'UNKNOWN').toUpperCase();
    const prevDeviceCountryCode = String(node.deviceObservedCountryCode || 'UNKNOWN').toUpperCase();
    const prevExternalVpn = Boolean(node.externalVpnDetected);
    const prevVpnRouted = Boolean(node.vpnRouted);
    const nextCountryCode = countryResolved ? egress.countryCode : 'UNKNOWN';
    const nextDeviceCountryCode = deviceObserved.maskedIp
      ? String(deviceObserved.countryCode || 'UNKNOWN').toUpperCase()
      : prevDeviceCountryCode;

    const countryTransitioned = Boolean(
      (prevEgressVerified && (!countryResolved || (prevCountryCode !== 'UNKNOWN' && nextCountryCode !== prevCountryCode))) ||
      (prevCountryCode !== 'UNKNOWN' && nextCountryCode !== 'UNKNOWN' && prevCountryCode !== nextCountryCode) ||
      (prevDeviceCountryCode !== 'UNKNOWN' && nextDeviceCountryCode !== 'UNKNOWN' && prevDeviceCountryCode !== nextDeviceCountryCode)
    );
    const vpnTransitioned = prevExternalVpn !== externalVpnDetected || prevVpnRouted !== vpnRouted;

    if (deviceObserved.maskedIp) {
      node.deviceObservedIp = deviceObserved.maskedIp;
      node.deviceObservedCountryCode = deviceObserved.countryCode;
      node.deviceObservedCountryName = deviceObserved.countryName;
      node.deviceObservedAt = now;
    }

    node.egressIp = egress.verified ? egress.maskedIp : "";
    node.observedIp = egress.maskedIp || node.observedIp;
    node.egressCountryCode = countryResolved ? egress.countryCode : 'UNKNOWN';
    node.egressCountryName = countryResolved ? egress.countryName : 'Unknown';
    node.egressDetectedAt = now;
    node.egressExpiresAt = expiresAt;
    node.egressDetectionMethod = egress.method;
    node.egressVerified = Boolean(countryResolved);
    node.taskEgressVerified = Boolean(countryResolved);
    node.externalVpnDetected = externalVpnDetected;
    node.vpnRouted = vpnRouted;
    node.splitTunnelDetected = splitTunnelDetected;
    node.egressConnectionClass = classifyEgressConnection({
      externalVpnDetected,
      vpnRouted,
      splitTunnelDetected,
      verified: countryResolved,
    });
    node.verificationStatus = countryResolved ? 'verified' : (egress.isPrivate ? 'unverified' : 'failed');
    node.verificationError = splitTunnelDetected
      ? 'Split-tunnel routing mismatch detected between VPN and task HTTP path'
      : (countryResolved ? '' : (egress.isPrivate ? 'Backend saw local/private peer' : 'GeoIP lookup did not resolve country'));
    node.networkRevision = prevRevision === 0
      ? 1
      : (countryTransitioned || vpnTransitioned ? prevRevision + 1 : prevRevision);
    node.lastNetworkType = networkType;
    node.lastSeenAt = now;

    if (countryResolved) {
      node.countryCode = egress.countryCode;
      node.countryName = egress.countryName;
      node.region = egress.countryName;
      node.geoConfidence = 'high';
      node.geoDetectionMethod = egress.geoDetectionMethod || 'geoip_mmdb';
      node.geoProvider = egress.geoProvider || '';
      node.geoDatabaseVersion = egress.geoDatabaseVersion || '';
      node.geoDetectedAt = now;
    } else {
      node.countryCode = 'UNKNOWN';
      node.countryName = 'Unknown';
      node.region = 'UNKNOWN';
      node.geoConfidence = 'none';
      node.geoDetectionMethod = splitTunnelDetected
        ? 'split_tunnel_rejected'
        : (egress.isPrivate ? 'local_loopback' : (egress.geoDetectionMethod || 'geoip_unmapped'));
      node.geoProvider = egress.geoProvider || '';
      node.geoDatabaseVersion = egress.geoDatabaseVersion || '';
      node.geoDetectedAt = now;
    }

    await node.save();
    updateConnectedNodeSnapshot(node);

    const flag = getCountryFlag(node.egressCountryCode);
    broadcastNodeStatus(node._id.toString(), {
      status: node.status,
      online: node.status === 'active',
      countryCode: node.egressCountryCode,
      countryName: node.egressCountryName,
      flag,
      egressVerified: node.egressVerified,
      verificationStatus: node.verificationStatus,
      egressConnectionClass: node.egressConnectionClass,
      countryResolved,
      geoConfidence: node.geoConfidence,
      externalVpnDetected: node.externalVpnDetected,
      vpnRouted: node.vpnRouted,
      splitTunnelDetected: node.splitTunnelDetected,
      networkType: node.lastNetworkType,
      networkRevision: node.networkRevision,
      observedIp: node.egressIp,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
      lastSeenAt: now,
    });

    res.set("Cache-Control", "no-store");
    return res.json({
      verified: node.egressVerified,
      ipVerified: egress.verified,
      countryResolved,
      confidence: node.geoConfidence,
      countryCode: node.egressCountryCode,
      countryName: node.egressCountryName,
      flag,
      verificationStatus: node.verificationStatus,
      verificationError: node.verificationError || null,
      egressConnectionClass: node.egressConnectionClass,
      maskedIp: node.egressIp,
      deviceObservedIp: node.deviceObservedIp || '',
      deviceObservedCountryCode: node.deviceObservedCountryCode || 'UNKNOWN',
      detectionMethod: node.egressDetectionMethod,
      geoDetectionMethod: node.geoDetectionMethod,
      geoProvider: node.geoProvider || null,
      geoDatabaseVersion: node.geoDatabaseVersion || null,
      source: egress.source,
      externalVpnDetected: node.externalVpnDetected,
      vpnRouted: node.vpnRouted,
      splitTunnelDetected: node.splitTunnelDetected,
      networkType: node.lastNetworkType,
      networkRevision: node.networkRevision,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
      node,
    });
  } catch (error) {
    logger.error({ err: error }, "Failed to verify node egress");
    return res.status(500).json({
      message: "Failed to verify node egress",
      error: error.message,
    });
  }
};

/**
 * POST /api/node/network-state
 * Always invalidates stale verified country immediately when a device switches networks or VPNs.
 */
export const reportNetworkState = async (req, res) => {
  try {
    const node = await NodeDevice.findOne({ userId: req.user._id });
    if (!node) {
      return res.status(404).json({ message: "Node device not found" });
    }

    const claimedNodeId = req.body?.nodeId ?? req.body?.targetNodeId;
    if (claimedNodeId && String(claimedNodeId) !== String(node._id)) {
      return res.status(403).json({
        message: "Forbidden: cannot modify another node's network state",
      });
    }
    if (req.body?.userId && String(req.body.userId) !== String(req.user._id)) {
      return res.status(403).json({
        message: "Forbidden: user identity mismatch on network state",
      });
    }

    const networkType = typeof req.body?.networkType === 'string'
      ? req.body.networkType.trim().slice(0, 32) || 'unknown'
      : 'unknown';
    const externalVpnDetected = Boolean(req.body?.externalVpnActive);
    const vpnRouted = Boolean(req.body?.vpnRouted ?? externalVpnDetected);
    const now = new Date();
    const vpnStateChanged =
      Boolean(node.externalVpnDetected) !== externalVpnDetected ||
      Boolean(node.vpnRouted) !== vpnRouted ||
      networkType === 'vpn';

    node.lastNetworkType = networkType;
    node.externalVpnDetected = externalVpnDetected;
    node.vpnRouted = vpnRouted;
    node.splitTunnelDetected = false;
    node.egressConnectionClass = 'unknown';
    node.verificationStatus = 'verifying';
    node.verificationError = '';
    if (vpnStateChanged) {
      node.networkRevision = (node.networkRevision || 0) + 1;
    } else if (!node.networkRevision) {
      node.networkRevision = 1;
    }
    node.lastSeenAt = now;

    // Clear previously verified egress state across network/VPN transitions for fresh allocation
    node.egressVerified = false;
    node.taskEgressVerified = false;
    node.egressIp = '';
    node.egressCountryCode = 'UNKNOWN';
    node.egressCountryName = 'Unknown';
    node.egressExpiresAt = null;
    node.egressDetectionMethod = 'none';
    node.countryCode = 'UNKNOWN';
    node.countryName = 'Unknown';
    node.region = 'UNKNOWN';
    node.geoConfidence = 'none';
    node.geoDetectionMethod = 'none';
    node.geoDatabaseVersion = '';

    await node.save();
    updateConnectedNodeSnapshot(node);

    if (vpnStateChanged) {
      await abortAndroidRoutesForNode(node._id.toString(), 'network_changed_during_task').catch(() => {});
    }

    broadcastNodeStatus(node._id.toString(), {
      status: node.status,
      online: node.status === 'active',
      countryCode: node.countryCode,
      countryName: node.countryName,
      flag: '',
      egressVerified: node.egressVerified,
      verificationStatus: node.verificationStatus,
      egressConnectionClass: node.egressConnectionClass,
      externalVpnDetected: node.externalVpnDetected,
      vpnRouted: node.vpnRouted,
      networkType: node.lastNetworkType,
      networkRevision: node.networkRevision,
      lastSeenAt: now,
    });

    return res.json({
      invalidated: true,
      egressVerified: node.egressVerified,
      verificationStatus: node.verificationStatus,
      countryCode: node.countryCode,
      countryName: node.countryName,
      externalVpnDetected: node.externalVpnDetected,
      vpnRouted: node.vpnRouted,
      networkType: node.lastNetworkType,
      networkRevision: node.networkRevision,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to report network state",
      error: error.message,
    });
  }
};
