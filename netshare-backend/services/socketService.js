import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import NodeDevice from "../models/NodeDevice.js";
import User from "../models/User.js";
import TestingTask from "../models/TestingTask.js";
import TaskResult from "../models/TaskResult.js";
import TaskSession from "../models/TaskSession.js";
import NodeHeartbeat from "../models/NodeHeartbeat.js";
import NodeTelemetry from "../models/NodeTelemetry.js";
import BandwidthUsage from "../models/BandwidthUsage.js";
import ParticipationSession from "../models/ParticipationSession.js";
import { calculateReward } from "./rewardService.js";
import { formatCredits } from "./creditPrecision.js";
import { getActivePricingPolicy } from "./pricingService.js";
import ExecutionSettlement from "../models/ExecutionSettlement.js";
import CreditTransaction from "../models/CreditTransaction.js";
import { addCredits } from "./walletService.js";
import logger from '../lib/logger.js';
import config from '../config/env.js';
import { isTokenRevoked, hashToken } from "./tokenRevocationService.js";
import { registerSignalingHandlers } from './webrtcSignalingService.js';
import { startSessionCleanup } from './routingSessionService.js';
import {
  acceptAndroidSecureAnswer,
  acceptAndroidSecureIceCandidate,
  abortAndroidRoutesForNode,
} from './secureTaskRoutingService.js';
import operationalMetrics from '../lib/operationalMetrics.js';
import { resolveTrustedNodeProvenance, resolveTrustedTaskProvenance } from '../lib/dataProvenance.js';
import {
  extractClientIp,
  resolveIpLocation,
  anonymizeIp,
  isPrivateOrLocalIp,
  isCountryVerificationFresh,
  normalizeCountry,
  getGeoIpMetadata,
} from './geoIpService.js';

// In-memory tracking of active node connections: Map<nodeIdString, { socketId, socket, node, connectedAt, lastHeartbeatAt }>
const connectedNodes = new Map();
// Monotonic bandwidth tracking cache across connections: Map<nodeIdString, number>
const nodeLastBandwidthMap = new Map();
// Map<socketId, { type: 'node'|'client'|'admin', id: string, user: Object, node: Object }>
export const socketRegistry = new Map();

export const disconnectAccountSockets = (userId) => {
  if (!ioInstance) return;
  for (const [socketId, meta] of socketRegistry) {
    if (String(meta.user?._id) === String(userId)) {
      const sock = ioInstance.sockets?.sockets?.get(socketId);
      if (sock) {
        sock.emit('auth_revoked', { message: 'Session terminated: account security update' });
        sock.disconnect(true);
      }
    }
  }
};

export const disconnectTokenSockets = (token) => {
  const tokenHash = hashToken(token);
  if (!tokenHash || !ioInstance) return;
  for (const [socketId, meta] of socketRegistry) {
    if (meta.tokenHash === tokenHash) {
      const sock = ioInstance.sockets?.sockets?.get(socketId);
      if (sock) {
        sock.emit('auth_revoked', { message: 'Session terminated: token has been revoked' });
        sock.disconnect(true);
      }
    }
  }
};

let ioInstance = null;
export const getIoInstance = () => ioInstance;
let heartbeatCheckInterval = null;

// Handshake `auth` is arbitrary client JSON. Credentials must be plain strings of a
// bounded, credential-safe shape before they reach a Mongo filter; otherwise an
// object such as { $ne: null } or { $regex: '^nsk' } becomes a query operator.
const NODE_API_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;
const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

export const normalizeNodeApiKey = (value) =>
  typeof value === "string" && NODE_API_KEY_RE.test(value) ? value : null;

export const normalizeRequestedNodeId = (value) =>
  typeof value === "string" && OBJECT_ID_RE.test(value) ? value : null;

// Read-only observer room for an owner's web dashboard. Kept separate from the
// `node_<id>` room, which carries task dispatch / WebRTC control traffic meant
// only for the device itself.
export const nodeWatchRoom = (nodeId) => `node_watch_${nodeId}`;

export const joinOwnedNodeWatchRooms = async (socket) => {
  if (!socket.user?._id || !["node_participant", "both"].includes(socket.user.role)) return [];
  const owned = await NodeDevice.find({ userId: socket.user._id }).select("_id").lean();
  const rooms = owned.map((n) => nodeWatchRoom(n._id.toString()));
  if (rooms.length) socket.join(rooms);
  return rooms;
};

/**
 * Validates handshake credentials for nodes, clients, and admins
 */
export const authenticateSocketHandshake = async (socket, next) => {
  try {
    const auth = socket.handshake.auth || {};
    const query = socket.handshake.query || {};
    const headers = socket.handshake.headers || {};

    const token =
      auth.token ||
      query.token ||
      (headers.authorization?.startsWith("Bearer ") ? headers.authorization.split(" ")[1] : null);

    const rawApiKey =
      auth.apiKey ||
      auth.nodeApiKey ||
      query.apiKey ||
      query.nodeApiKey ||
      headers["x-node-api-key"] ||
      headers["x-api-key"];

    // 1. Authenticate via Node API Key
    if (rawApiKey) {
      const apiKey = normalizeNodeApiKey(rawApiKey);
      if (!apiKey) {
        return next(new Error("Invalid Node API Key"));
      }
      const node = await NodeDevice.findOne({ apiKey }).populate("userId");
      if (!node) {
        return next(new Error("Invalid Node API Key"));
      }
      if (!node.userId?.isVerified || node.userId.status !== 'active' ||
        !['node_participant', 'both'].includes(node.userId.role)) {
        return next(new Error('Node account is not authorized'));
      }
      if (config.isProduction && !await ParticipationSession.exists({ deviceId: node._id, status: 'active' })) {
        return next(new Error('Start participation before connecting a node'));
      }
      socket.socketType = "node";
      socket.node = node;
      socket.user = node.userId;
      return next();
    }

    // 2. Authenticate via JWT Token
    if (token) {
      const decoded = jwt.verify(token, config.jwt.secret || process.env.JWT_SECRET, { algorithms: ['HS256'] });
      if (!decoded?.id || (decoded.purpose && decoded.purpose !== 'access')) {
        return next(new Error("Authentication failed: invalid session token"));
      }
      if (await isTokenRevoked(token)) {
        return next(new Error("Authentication failed: token has been revoked"));
      }
      const user = await User.findById(decoded.id).select("-password");

      if (!user) {
        return next(new Error("Authenticated user not found"));
      }

      if (user.status === "blocked") {
        return next(new Error("Account is blocked"));
      }
      if (user.status !== "active") {
        return next(new Error("Account is not active"));
      }
      if (user.isVerified !== true) {
        return next(new Error('EMAIL_VERIFICATION_REQUIRED: Verify your email before connecting'));
      }

      const currentAuthVersion = typeof user.authorizationVersion === 'number' ? user.authorizationVersion : 0;
      const tokenAuthVersion = typeof decoded.authorizationVersion === 'number' ? decoded.authorizationVersion : null;
      const isProd = config.isProduction || process.env.NODE_ENV === 'production';

      if (tokenAuthVersion === null) {
        if (isProd) {
          return next(new Error("Authentication failed: session invalidated due to security update"));
        }
      } else {
        if (tokenAuthVersion < currentAuthVersion) {
          return next(new Error("Authentication failed: session invalidated due to security update"));
        }
        if (tokenAuthVersion > currentAuthVersion) {
          return next(new Error("Authentication failed: invalid token authorization version claim"));
        }
      }

      socket.user = user;
      socket.token = token;
      socket.tokenHash = hashToken(token);
      socket.authorizationVersion = typeof decoded.authorizationVersion === 'number' ? decoded.authorizationVersion : null;

      // Identify if connection is representing a node
      const rawRequestedNodeId = auth.nodeId || query.nodeId;
      const requestedNodeId = normalizeRequestedNodeId(rawRequestedNodeId);
      if (rawRequestedNodeId && !requestedNodeId) {
        return next(new Error("Authentication failed: invalid node id"));
      }
      // Bind as a node only when the device explicitly asks to (Flutter app and
      // netshare-agent send role 'node'). A participant's web dashboard must stay a
      // client socket; otherwise connectNode() evicts the phone's live node socket.
      if (requestedNodeId || auth.role === "node") {
        const queryFilter = requestedNodeId
          ? { _id: requestedNodeId, userId: user._id }
          : { userId: user._id };
        const node = await NodeDevice.findOne(queryFilter);

        if (node) {
          if (!['node_participant', 'both'].includes(user.role)) return next(new Error('Node role required'));
          if (config.isProduction && !await ParticipationSession.exists({ deviceId: node._id, status: 'active' })) {
            return next(new Error('Start participation before connecting a node'));
          }
          socket.socketType = "node";
          socket.node = node;
          return next();
        }
      }

      // If user is admin or client
      if (user.role === "admin") {
        socket.socketType = "admin";
      } else {
        socket.socketType = "client";
      }

      return next();
    }

    // Anonymous or unauthenticated connections are denied
    return next(new Error("Authentication required: provide a valid token or node API key"));
  } catch (error) {
    return next(new Error(`Socket authentication failed: ${error.message}`));
  }
};

/**
 * Connect a node and register state
 */
export const connectNode = async (socket, node) => {
  const nodeId = node._id.toString();

  // If node was previously connected via another socket, clean up old socket
  if (connectedNodes.has(nodeId)) {
    const prev = connectedNodes.get(nodeId);
    if (prev.socketId !== socket.id) {
      try {
        prev.socket.disconnect(true);
      } catch (_) { }
    }
  }

  socketRegistry.set(socket.id, {
    type: "node",
    id: nodeId,
    user: socket.user,
    token: socket.token,
    tokenHash: socket.tokenHash,
    authorizationVersion: socket.authorizationVersion,
    node,
  });

  socket.join(`node_${nodeId}`);
  socket.join("nodes_room");

  // Observe Socket.IO signaling connection address strictly as informational metadata.
  // Never treat Socket.IO signaling IP as verified task egress or availability country.
  const clientIp = extractClientIp(socket, config.trustProxy, config.trustedProxyIps);
  const geo = resolveIpLocation(clientIp);
  const maskedConnectionIp = clientIp ? anonymizeIp(clientIp) : '';
  const now = new Date();
  const updateFields = {
    status: "active",
    lastSeenAt: now,
    connectionIp: maskedConnectionIp,
    connectionCountryCode: geo.countryCode,
    connectionCountryName: geo.countryName,
    ...(clientIp ? { connectionDetectedAt: now } : {}),
  };
  if (maskedConnectionIp) {
    updateFields.observedIp = maskedConnectionIp;
  }

  // Only preserve an unexpired backend-verified HTTP egress lease when connected from a public peer.
  // Reconnecting over localhost / ADB reverse (private or loopback IP) always clears verified egress.
  const egressFresh = isCountryVerificationFresh(node, now, config.egressCountryMaxAgeMs);
  const connectedFromLocalOrPrivate = Boolean(clientIp && isPrivateOrLocalIp(clientIp));
  if (clientIp && (!egressFresh || connectedFromLocalOrPrivate)) {
    updateFields.egressVerified = false;
    updateFields.egressCountryCode = 'UNKNOWN';
    updateFields.egressCountryName = 'Unknown';
    updateFields.egressExpiresAt = null;
    updateFields.egressDetectionMethod = isPrivateOrLocalIp(clientIp) ? 'local_loopback' : 'none';
    updateFields.countryCode = 'UNKNOWN';
    updateFields.countryName = 'Unknown';
    updateFields.region = 'UNKNOWN';
    updateFields.geoConfidence = 'none';
    updateFields.geoDetectionMethod = isPrivateOrLocalIp(clientIp) ? 'local_loopback' : 'none';
    updateFields.geoProvider = '';
    updateFields.geoDatabaseVersion = '';
    node.egressVerified = false;
    node.egressCountryCode = 'UNKNOWN';
    node.egressCountryName = 'Unknown';
    node.countryCode = 'UNKNOWN';
    node.countryName = 'Unknown';
    node.region = 'UNKNOWN';
  } else if (!clientIp && node.egressExpiresAt && new Date(node.egressExpiresAt).getTime() <= now.getTime()) {
    updateFields.egressVerified = false;
    updateFields.egressCountryCode = 'UNKNOWN';
    updateFields.egressCountryName = 'Unknown';
    updateFields.egressExpiresAt = null;
    updateFields.countryCode = 'UNKNOWN';
    updateFields.countryName = 'Unknown';
    updateFields.region = 'UNKNOWN';
    updateFields.geoConfidence = 'none';
    node.egressVerified = false;
    node.countryCode = 'UNKNOWN';
    node.region = 'UNKNOWN';
  }

  // Update DB device status before advertising socket readiness to allocators
  await NodeDevice.findByIdAndUpdate(nodeId, updateFields);

  if (socket.connected === false) {
    socketRegistry.delete(socket.id);
    return;
  }

  // Emit node_connect_ack BEFORE marking node eligible in connectedNodes so
  // Socket.IO delivers verified nodeId prior to any secure_route:offer dispatch.
  socket.emit("node_connect_ack", {
    success: true,
    message: "Node successfully connected to NetShare Real-Time Execution Plane",
    nodeId,
    deviceName: node.deviceName,
    region: node.region,
    countryCode: node.egressVerified ? node.egressCountryCode : 'UNKNOWN',
    countryName: node.egressVerified ? node.egressCountryName : 'Unknown',
    egressVerified: Boolean(node.egressVerified),
    connectionCountryCode: geo.countryCode,
    observedIp: updateFields.observedIp || '',
    timestamp: now.toISOString(),
  });

  connectedNodes.set(nodeId, {
    socketId: socket.id,
    socket,
    node,
    connectedAt: now,
    lastHeartbeatAt: now,
  });

  broadcastNodeStatus(nodeId, {
    status: "active",
    online: true,
    countryCode: node.egressVerified ? node.egressCountryCode : 'UNKNOWN',
    countryName: node.egressVerified ? node.egressCountryName : 'Unknown',
    egressVerified: Boolean(node.egressVerified),
    connectionCountryCode: geo.countryCode,
    region: node.region,
    observedIp: updateFields.observedIp || '',
    lastSeenAt: now,
  });

  operationalMetrics.recordConnection();
};

/**
 * Disconnect a node and notify observers
 */
export const disconnectNode = async (socket, reason = 'manual_or_socket_close') => {
  const meta = socketRegistry.get(socket.id);
  socketRegistry.delete(socket.id);

  if (meta && meta.type === "node") {
    const nodeId = meta.id;
    const currentEntry = connectedNodes.get(nodeId);

    if (currentEntry && currentEntry.socketId === socket.id) {
      await abortAndroidRoutesForNode(nodeId, 'node_disconnected');
      connectedNodes.delete(nodeId);
      operationalMetrics.recordDisconnection(reason);

      await NodeDevice.findByIdAndUpdate(nodeId, {
        status: "inactive",
        egressVerified: false,
        egressCountryCode: "UNKNOWN",
        egressCountryName: "Unknown",
        egressExpiresAt: null,
        countryCode: "UNKNOWN",
        countryName: "Unknown",
        region: "UNKNOWN",
        geoConfidence: "none",
        lastSeenAt: new Date(),
      });

      broadcastNodeStatus(nodeId, {
        status: "inactive",
        online: false,
        countryCode: "UNKNOWN",
        countryName: "Unknown",
        egressVerified: false,
        lastSeenAt: new Date(),
      });
    }
  }
};

/**
 * Explicitly disabled legacy task transport. Production callers must create a
 * RoutingSession and use startAndroidSecureRouting; there is no fallback.
 */
export const sendTaskToNode = async () => ({
  success: false,
  reason: 'LEGACY_SOCKET_TASK_TRANSPORT_DISABLED',
});

/**
 * Update in-memory connected node metadata after verified egress updates.
 */
export const updateConnectedNodeSnapshot = (node) => {
  if (!node?._id) return;
  const entry = connectedNodes.get(node._id.toString());
  if (entry) {
    entry.node = node;
  }
};

/**
 * Broadcast node status change to rooms
 */
export const broadcastNodeStatus = (nodeId, statusData) => {
  if (!ioInstance) return;

  const payload = {
    nodeId,
    ...statusData,
    timestamp: new Date().toISOString(),
  };

  ioInstance.to("admin_room").emit("node_status_change", payload);
  ioInstance.to(`node_${nodeId}`).to(nodeWatchRoom(nodeId)).emit("node_status_change", payload);
  ioInstance.emit("global_node_status", payload);
  ioInstance.emit("availability_updated", payload);
};

/**
 * Emit a targeted control event to a specific connected node's room and socket.
 */
export const emitToNode = (nodeId, eventName, payload = {}) => {
  if (!ioInstance || !nodeId || !eventName) return;
  ioInstance.to(`node_${nodeId}`).emit(eventName, payload);
};

/**
 * Validate and sanitize incoming telemetry payload
 */
export const sanitizeTelemetryPayload = (data) => {
  if (!data || typeof data !== 'object') {
    return { isValid: false, sanitized: false, clean: null };
  }

  const parseFiniteOrNull = (val, min = 0, max = Infinity) => {
    if (val == null || val === '') return null;
    const num = Number(val);
    if (!Number.isFinite(num) || num < min || num > max) return null;
    return num;
  };

  const rawCpu = data.cpuUsage;
  const rawMemory = data.memoryUsage;
  const rawBandwidth = data.bandwidthUsedMB ?? data.bandwidthUsed;
  const rawLatency = data.latencyMs ?? data.latency;
  const rawPacketLoss = data.packetLoss;

  const cpuUsage = parseFiniteOrNull(rawCpu, 0, 100);
  const memoryUsage = parseFiniteOrNull(rawMemory, 0, 100);
  const bandwidthUsedMB = Math.max(0, Math.min(1000000, Number(rawBandwidth) || 0));
  const latencyMs = parseFiniteOrNull(rawLatency, 0, 60000);
  const packetLoss = parseFiniteOrNull(rawPacketLoss, 0, 100);

  // Detect if any field had to be sanitized
  const sanitized = (rawCpu != null && cpuUsage === null) ||
    (rawMemory != null && memoryUsage === null) ||
    (rawLatency != null && latencyMs === null) ||
    (rawPacketLoss != null && packetLoss === null) ||
    Number.isNaN(Number(rawBandwidth));

  // Timestamp integrity: validate client timestamp within 5-minute drift window
  let clientTimestamp = null;
  if (data.timestamp) {
    const ts = new Date(data.timestamp).getTime();
    if (Number.isFinite(ts)) {
      const now = Date.now();
      const diff = Math.abs(now - ts);
      if (diff <= 5 * 60 * 1000) {
        clientTimestamp = new Date(ts);
      }
    }
  }

  const allowedStatuses = ["online", "active", "busy", "idle", "paused", "offline"];
  const onlineStatus = allowedStatuses.includes(data.status) ? data.status : "active";

  const parseNumRange = (val, min, max) => {
    if (val === undefined || val === null || val === "") return null;
    const n = Number(val);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  };
  const batteryLevel = parseNumRange(data.batteryLevel, 0, 100);
  const minBatteryPercent = parseNumRange(data.minBatteryPercent, 5, 80);
  const isCharging = typeof data.isCharging === "boolean" ? data.isCharging : null;
  const batterySaverActive = typeof data.batterySaverActive === "boolean" ? data.batterySaverActive : null;
  const wifiOnly = typeof data.wifiOnly === "boolean" ? data.wifiOnly : null;
  const allowBackgroundParticipation = typeof data.allowBackgroundParticipation === "boolean"
    ? data.allowBackgroundParticipation
    : null;
  const appVersion = typeof data.appVersion === "string" && data.appVersion.trim()
    ? data.appVersion.trim().slice(0, 32)
    : null;
  const supportedServices = Array.isArray(data.supportedServices)
    ? data.supportedServices.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 20)
    : null;
  const pageLoadCapability = sanitizePageLoadCapability(data.pageLoadCapability);

  return {
    isValid: true,
    sanitized,
    clean: {
      cpuUsage,
      memoryUsage,
      bandwidthUsedMB,
      latency: latencyMs,
      packetLoss,
      onlineStatus,
      clientTimestamp,
      provenance: data.provenance,
      batteryLevel,
      minBatteryPercent,
      isCharging,
      batterySaverActive,
      wifiOnly,
      allowBackgroundParticipation,
      appVersion,
      supportedServices,
      pageLoadCapability,
    },
  };
};

/**
 * Heartbeat `pageLoadCapability` from the node app: { optedIn, wifiOnly, webViewVersion }.
 * Returns null when absent or malformed so the stored capability is left untouched.
 */
export const sanitizePageLoadCapability = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof raw.optedIn !== "boolean") return null;
  const version = typeof raw.webViewVersion === "string" && /^\d{1,5}(\.\d{1,6}){0,4}$/.test(raw.webViewVersion.trim())
    ? raw.webViewVersion.trim()
    : null;
  return {
    optedIn: raw.optedIn,
    wifiOnly: raw.wifiOnly !== false,
    webViewVersion: version,
    webViewMajor: version ? Number(version.split(".")[0]) : null,
  };
};

/**
 * Receive and persist node telemetry and heartbeats
 */
export const receiveNodeTelemetry = async (nodeId, telemetryData) => {
  try {
    const { isValid, sanitized, clean } = sanitizeTelemetryPayload(telemetryData);
    if (!isValid) {
      operationalMetrics.recordTelemetry(false);
      return null;
    }

    operationalMetrics.recordTelemetry(true, sanitized);

    const node = await NodeDevice.findById(nodeId);
    if (!node) return null;

    // Trusted server-controlled provenance resolution (client input is discarded)
    const provenance = resolveTrustedNodeProvenance(node);

    // Monotonic bytes counter check
    const nodeIdStr = nodeId.toString();
    const entry = connectedNodes.get(nodeIdStr);
    const prevMB = entry?.lastBandwidthMB ?? nodeLastBandwidthMap.get(nodeIdStr);
    if (typeof prevMB === 'number' && prevMB > 0 && clean.bandwidthUsedMB < prevMB) {
      operationalMetrics.recordMonotonicCounterReset();
      logger.info({ nodeId, prevMB, newMB: clean.bandwidthUsedMB }, 'Telemetry counter reset detected');
    }
    if (entry) entry.lastBandwidthMB = clean.bandwidthUsedMB;
    nodeLastBandwidthMap.set(nodeIdStr, clean.bandwidthUsedMB);

    // 1. Create historical telemetry record
    const telemetry = await NodeTelemetry.create({
      nodeId,
      cpuUsage: clean.cpuUsage,
      memoryUsage: clean.memoryUsage,
      bandwidthUsed: clean.bandwidthUsedMB,
      latency: clean.latency,
      packetLoss: clean.packetLoss,
      onlineStatus: clean.onlineStatus,
      provenance,
      clientTimestamp: clean.clientTimestamp,
      timestamp: new Date(),
    });

    // 2. Observational snapshot update
    const snapshotSet = {
      lastSeenAt: new Date(),
      latencyMs: clean.latency,
      networkStabilityScore: {
        $min: [100, { $add: [{ $ifNull: ['$networkStabilityScore', 100] }, 1] }],
      },
      status: {
        $cond: [{ $in: ['$status', ['active', 'busy']] },
        { $cond: [{ $gte: ['$currentActiveTasks', '$maxConcurrentTasks'] }, 'busy', 'active'] }, '$status']
      },
    };
    if (clean.batteryLevel !== null) snapshotSet.batteryLevel = clean.batteryLevel;
    if (clean.minBatteryPercent !== null) snapshotSet.minBatteryPercent = clean.minBatteryPercent;
    if (clean.isCharging !== null) snapshotSet.isCharging = clean.isCharging;
    if (clean.batterySaverActive !== null) snapshotSet.batterySaverActive = clean.batterySaverActive;
    if (clean.wifiOnly !== null) snapshotSet.wifiOnly = clean.wifiOnly;
    if (clean.allowBackgroundParticipation !== null) snapshotSet.allowBackgroundParticipation = clean.allowBackgroundParticipation;
    if (clean.appVersion !== null) snapshotSet.appVersion = clean.appVersion;
    if (clean.supportedServices !== null) snapshotSet.supportedServices = clean.supportedServices;
    // $literal: values come from the device and must never be read as aggregation expressions.
    if (clean.pageLoadCapability !== null) {
      snapshotSet.pageLoadCapability = { $literal: { ...clean.pageLoadCapability, reportedAt: new Date() } };
    }

    await NodeDevice.findByIdAndUpdate(nodeId, [
      {
        $set: snapshotSet,
      },
    ], { updatePipeline: true });

    // 3. Stream live update to interested rooms
    if (ioInstance) {
      const payload = {
        nodeId,
        cpuUsage: clean.cpuUsage,
        memoryUsage: clean.memoryUsage,
        bandwidthUsed: clean.bandwidthUsedMB,
        latency: clean.latency,
        packetLoss: clean.packetLoss,
        status: clean.onlineStatus,
        provenance,
        timestamp: telemetry.timestamp,
      };

      ioInstance.to("admin_room").emit("telemetry_update", payload);
      ioInstance.to(`node_${nodeId}`).to(nodeWatchRoom(nodeId)).emit("telemetry_update", payload);
    }

    return telemetry;
  } catch (error) {
    logger.error({ nodeId, err: error }, 'Failed to record node telemetry');
    return null;
  }
};

/**
 * Heartbeat monitor loop: checks every 10s for nodes that haven't sent a heartbeat in 30s
 */
const startHeartbeatEvictionMonitor = () => {
  if (heartbeatCheckInterval) clearInterval(heartbeatCheckInterval);

  heartbeatCheckInterval = setInterval(async () => {
    const now = Date.now();
    const thresholdMs = 35 * 1000; // 35 seconds timeout (missing >3 heartbeats)

    for (const [nodeId, entry] of connectedNodes.entries()) {
      if (now - new Date(entry.lastHeartbeatAt).getTime() > thresholdMs) {
        operationalMetrics.recordHeartbeatEviction();
        operationalMetrics.recordDisconnection('heartbeat_timeout');
        logger.warn({ nodeId }, 'Node heartbeat timed out. Marking offline.');
        try {
          entry.socket.disconnect(true);
        } catch (_) { }
        connectedNodes.delete(nodeId);

        await NodeDevice.findByIdAndUpdate(nodeId, {
          status: "inactive",
          egressVerified: false,
          egressCountryCode: "UNKNOWN",
          egressCountryName: "Unknown",
          egressExpiresAt: null,
          countryCode: "UNKNOWN",
          countryName: "Unknown",
          region: "UNKNOWN",
          geoConfidence: "none",
          lastSeenAt: new Date(),
        });

        broadcastNodeStatus(nodeId, {
          status: "inactive",
          online: false,
          countryCode: "UNKNOWN",
          countryName: "Unknown",
          egressVerified: false,
          reason: "Heartbeat timeout",
        });
      }
    }
  }, 10000);
};

/**
 * Handle incoming task started confirmation from agent
 */
const handleTaskStarted = async (socket, data) => {
  try {
    const { taskId } = data;
    const task = await TestingTask.findOne({
      _id: taskId,
      assignedNodeId: socket.node?._id,
      status: 'assigned',
    });
    if (!task) {
      logger.warn({ taskId, nodeId: socket.node?._id }, 'Rejected task_started from unassigned node or invalid state');
      return;
    }

    task.status = "running";
    await task.save();

    await TaskSession.findOneAndUpdate(
      { taskId },
      {
        status: "running",
        $push: { logs: { message: `Task execution started on real node agent at ${new Date().toISOString()}` } },
      }
    );

    if (ioInstance) {
      ioInstance.to("admin_room").emit("task_started_event", { taskId, nodeId: socket.node?._id });
      if (task.clientId) {
        ioInstance.to(`client_${task.clientId}`).emit("task_started_event", { taskId, nodeId: socket.node?._id });
      }
    }
  } catch (err) {
    logger.error({ err }, 'Error handling task_started');
  }
};

/**
 * Handle task completion returned by node agent
 */
const handleTaskCompleted = async (socket, data) => {
  try {
    const {
      taskId,
      bandwidthUsedMB = 0,
      latencyMs = null,
      packetLoss = 0,
      success = true,
      successRate = 100,
      statusCode = 200,
      resultData = {},
      uploadBandwidthMB = 0,
      downloadBandwidthMB = 0,
    } = data;

    const task = await TestingTask.findOne({ _id: taskId, assignedNodeId: socket.node?._id });
    if (!task) {
      logger.warn({ taskId, nodeId: socket.node?._id }, 'Rejected task_completed from unassigned node');
      return;
    }

    // Idempotency: if task already completed/settled, do not process again
    if (['completed', 'settled', 'failed'].includes(task.status)) {
      logger.warn({ taskId, status: task.status }, 'Duplicate task_completed event — ignoring');
      return;
    }

    const node = await NodeDevice.findById(socket.node?._id || task.assignedNodeId);
    if (!node) return;

    const safeBandwidth = Number.isFinite(Number(bandwidthUsedMB || downloadBandwidthMB)) && Number(bandwidthUsedMB || downloadBandwidthMB) >= 0
      ? Number(bandwidthUsedMB || downloadBandwidthMB)
      : 5;
    const safeLatency = Number.isFinite(Number(latencyMs)) && Number(latencyMs) >= 0 ? Number(latencyMs) : null;
    const provenance = resolveTrustedTaskProvenance({
      node,
      tunEvidence: resultData?.tunForwarding || (Array.isArray(resultData?.executions) ? resultData.executions.find(e => e.tunForwarding?.confirmed)?.tunForwarding : null),
    });

    // 1. Create immutable TaskResult
    const taskResult = await TaskResult.create({
      taskId: task._id,
      nodeId: node._id,
      clientId: task.clientId,
      nodeUserId: node.userId,
      serviceType: task.serviceType,
      targetUrl: task.targetUrl,
      success: !!success,
      successRate: Number(successRate || (success ? 100 : 0)),
      latencyMs: safeLatency,
      packetLoss: Number.isFinite(Number(packetLoss)) && Number(packetLoss) >= 0 ? Number(packetLoss) : null,
      bandwidthUsedMB: safeBandwidth,
      statusCode: Number(statusCode || 200),
      resultData: resultData || {},
      provenance,
      completedAt: new Date(),
    });

    operationalMetrics.recordTaskCompleted(!!success);

    // 2. Calculate authoritative revenue-sharing settlement
    const activePolicy = await getActivePricingPolicy();
    const rewardCalculation = calculateReward({
      task,
      completedExecutions: 1,
      activePolicy,
      bandwidthUsedMB: safeBandwidth,
      node,
      targetRegion: task.targetRegion,
    });

    const finalNodeReward = rewardCalculation.reward;
    const isSelfFunded = String(node.userId) === String(task.clientId);

    if (finalNodeReward > 0 && !(isSelfFunded && config.isProduction)) {
      await addCredits({
        userId: node.userId,
        taskId: task._id,
        category: "node_reward",
        amount: finalNodeReward,
        description: `Task reward (${rewardCalculation.settlement.nodeRevenueSharePercent}% of ${formatCredits(rewardCalculation.eligibleCharge)} credits): ${task._id}`,
        idempotencyKey: `task-reward:${task._id}`,
        withdrawable: !isSelfFunded,
        metadata: rewardCalculation.breakdown,
      });
      const rewardTx = await CreditTransaction.findOne({ idempotencyKey: `task-reward:${task._id}` }).select('_id').lean();
      const share = rewardCalculation.settlement.perExecutionShares[0];
      if (share && !(await ExecutionSettlement.exists({ idempotencyKey: `settlement:${task._id}:1` }))) {
        await ExecutionSettlement.create({
          taskId: task._id,
          executionId: `socket:${String(task._id)}:1`,
          executionIndex: 1,
          clientId: task.clientId,
          nodeUserId: node.userId,
          nodeId: node._id,
          taskResultId: taskResult._id,
          rewardTransactionId: rewardTx?._id || null,
          serviceType: task.serviceType,
          targetRegion: task.targetRegion,
          observedExitCountry: node.egressCountryName || node.countryName || "Unknown",
          originalQuoteCredits: rewardCalculation.settlement.authorizedQuoteCredits,
          eligibleExecutionChargeCredits: share.eligibleChargeCredits,
          clientDebitCredits: share.eligibleChargeCredits,
          nodeRewardCredits: share.nodeRewardCredits,
          platformAllocationCredits: share.platformAllocationCredits,
          eligibleExecutionChargeSubunits: share.eligibleChargeSubunits,
          nodeRewardSubunits: share.nodeRewardSubunits,
          platformAllocationSubunits: share.platformAllocationSubunits,
          nodeRevenueSharePercent: rewardCalculation.settlement.nodeRevenueSharePercent,
          platformRevenueSharePercent: rewardCalculation.settlement.platformRevenueSharePercent,
          policyVersion: rewardCalculation.settlement.policyVersion,
          settlementKind: "task_execution",
          settlementStatus: "settled",
          withdrawable: !isSelfFunded,
          selfFunded: isSelfFunded,
          evidenceSummary: {
            statusCode: Number(statusCode || 200),
            latencyMs: safeLatency,
            bandwidthUsedMB: safeBandwidth,
            uploadBandwidthMB: Number(uploadBandwidthMB || 0),
            connectionClass: node.egressConnectionClass || "unknown",
            provenance,
          },
          settledAt: new Date(),
          idempotencyKey: `settlement:${task._id}:1`,
        });
      }
    }

    // 4. Record BandwidthUsage
    await BandwidthUsage.create({
      nodeId: node._id,
      taskId: task._id,
      uploadBandwidthMB: Number(uploadBandwidthMB || 0),
      downloadBandwidthMB: safeBandwidth,
      totalBandwidthMB: Number(uploadBandwidthMB || 0) + safeBandwidth,
      networkAvailability: "available",
      timestamp: new Date(),
    });

    // 5. Update task state
    task.status = "completed";
    task.resultSummary = {
      successRate: Number(successRate || 100),
      averageResponseTimeMs: safeLatency,
      bandwidthConsumedMB: safeBandwidth,
      message: `Completed by Node ${node.deviceName}. Reward: ${finalNodeReward} credits.`,
    };
    await task.save();

    // Settle task
    task.status = "settled";
    await task.save();

    // 6. Update TaskSession
    await TaskSession.findOneAndUpdate(
      { taskId: task._id },
      {
        status: "completed",
        bandwidthUsedMB: safeBandwidth,
        latencyMs: safeLatency,
        $push: {
          logs: {
            message: `Real execution completed successfully. Dynamic reward: ${finalNodeReward} credits.`,
          },
        },
      }
    );

    // 7. Update NodeDevice metrics
    node.usedBandwidthMB = (node.usedBandwidthMB || 0) + safeBandwidth;
    node.currentActiveTasks = Math.max(0, (node.currentActiveTasks || 1) - 1);
    node.latencyMs = safeLatency;
    node.lastSeenAt = new Date();
    if (node.status === "busy") node.status = "active";
    await node.save();

    // 8. Update ParticipationSession
    await ParticipationSession.findOneAndUpdate(
      { deviceId: node._id, status: "active" },
      {
        $inc: {
          bandwidthUsed: safeBandwidth,
          bandwidthUsedMB: safeBandwidth,
          creditsEarned: finalNodeReward,
        },
        $set: { activeTasksCount: node.currentActiveTasks },
      }
    );

    // 9. Emit completion events
    socket.emit("task_completed_ack", {
      taskId: task._id,
      rewardEarned: finalNodeReward,
      breakdown: rewardCalculation.breakdown,
    });

    if (ioInstance) {
      const summaryPayload = {
        taskId: task._id,
        nodeId: node._id,
        result: taskResult,
        reward: finalNodeReward,
      };
      ioInstance.to("admin_room").emit("task_completed_event", summaryPayload);
      if (task.clientId) {
        ioInstance.to(`client_${task.clientId}`).emit("task_completed_event", summaryPayload);
      }
    }
  } catch (err) {
    logger.error({ err }, 'Error handling task_completed');
  }
};

/**
 * Initialize Socket.IO Server with Express HTTP server
 */
export const initSocketServer = async (httpServer) => {
  // Import config for CORS origins
  const { default: config } = await import('../config/env.js');

  const io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => {
        // Allow requests with no origin (mobile apps, agents, server-to-server)
        if (!origin) return callback(null, true);
        if (config.corsOrigins.includes(origin)) return callback(null, true);
        // Allow any localhost/127.0.0.1 development port in non-production
        if (!config.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Socket.IO CORS rejected'));
      },
      methods: ["GET", "POST", "PUT", "DELETE"],
      credentials: true,
    },
    pingInterval: 10000,
    pingTimeout: 5000,
  });

  ioInstance = io;

  // Socket middleware for authentication
  io.use(authenticateSocketHandshake);

  io.on("connection", async (socket) => {
    // Event boundary authorization check: intercepts events if token is revoked or user security version changes
    socket.use(async (packet, next) => {
      try {
        if (socket.token) {
          const revoked = await isTokenRevoked(socket.token);
          if (revoked) {
            socket.emit('auth_revoked', { message: 'Session revoked: token is no longer valid' });
            socket.disconnect(true);
            return next(new Error('Session revoked: token is no longer valid'));
          }
        }
        if (socket.user?._id) {
          const user = await User.findById(socket.user._id).select('status isVerified authorizationVersion');
          if (!user || user.status !== 'active' || !user.isVerified) {
            socket.emit('auth_revoked', { message: 'Account status changed' });
            socket.disconnect(true);
            return next(new Error('Account status changed'));
          }
          const currentAuthVersion = typeof user.authorizationVersion === 'number' ? user.authorizationVersion : 0;
          const tokenAuthVersion = typeof socket.authorizationVersion === 'number' ? socket.authorizationVersion : null;
          const isProd = config.isProduction || process.env.NODE_ENV === 'production';

          if (tokenAuthVersion === null) {
            if (isProd) {
              socket.emit('auth_revoked', { message: 'Session invalidated due to security update' });
              socket.disconnect(true);
              return next(new Error('Session invalidated due to security update'));
            }
          } else {
            if (tokenAuthVersion < currentAuthVersion) {
              socket.emit('auth_revoked', { message: 'Session invalidated due to security update' });
              socket.disconnect(true);
              return next(new Error('Session invalidated due to security update'));
            }
            if (tokenAuthVersion > currentAuthVersion) {
              socket.emit('auth_revoked', { message: 'Invalid authorization version claim' });
              socket.disconnect(true);
              return next(new Error('Invalid authorization version claim'));
            }
          }
        }
        next();
      } catch {
        return next(new Error('Socket authorization check failed'));
      }
    });

    // 1. Node connection
    if (socket.socketType === "node" && socket.node) {
      await connectNode(socket, socket.node);

      // Heartbeat event from node agent (sent every 10s)
      socket.on("heartbeat", async (data) => {
        const nodeId = socket.node._id.toString();
        const entry = connectedNodes.get(nodeId);
        if (entry) {
          entry.lastHeartbeatAt = new Date();
        }
        operationalMetrics.recordHeartbeat();

        const {
          cpuUsage,
          memoryUsage,
          networkStatus = {},
          status = "active",
          timestamp,
        } = data || {};

        const parseFiniteOrNull = (val, min = 0, max = Infinity) => {
          if (val == null || val === '') return null;
          const num = Number(val);
          return (Number.isFinite(num) && num >= min && num <= max) ? num : null;
        };

        const cleanCpu = parseFiniteOrNull(cpuUsage, 0, 100);
        const cleanMemory = parseFiniteOrNull(memoryUsage, 0, 100);
        const cleanLatency = parseFiniteOrNull(networkStatus.latencyMs ?? networkStatus.latency, 0, 60000);
        const cleanUpload = parseFiniteOrNull(networkStatus.uploadSpeedMbps, 0, 10000);
        const cleanDownload = parseFiniteOrNull(networkStatus.downloadSpeedMbps, 0, 10000);
        const cleanLoss = parseFiniteOrNull(networkStatus.packetLoss, 0, 100);
        const cleanJitter = parseFiniteOrNull(networkStatus.stabilityJitterMs, 0, 10000);

        let clientTimestamp = null;
        if (timestamp) {
          const ts = new Date(timestamp).getTime();
          if (Number.isFinite(ts) && Math.abs(Date.now() - ts) <= 5 * 60 * 1000) {
            clientTimestamp = new Date(ts);
          }
        }

        // Trusted server-controlled provenance resolution
        const provenance = resolveTrustedNodeProvenance(socket.node);

        // Persist NodeHeartbeat
        await NodeHeartbeat.create({
          nodeId: socket.node._id,
          status: typeof status === 'string' ? status : 'active',
          cpuUsage: cleanCpu,
          memoryUsage: cleanMemory,
          provenance,
          clientTimestamp,
          networkStatus: {
            latencyMs: cleanLatency,
            uploadSpeedMbps: cleanUpload,
            downloadSpeedMbps: cleanDownload,
            packetLoss: cleanLoss,
            packetLossSource: networkStatus.packetLossSource === 'stun_binding_response_timeout_400ms' ? networkStatus.packetLossSource : null,
            stabilityJitterMs: cleanJitter,
            ipAddress: socket.handshake.address || "",
          },
          timestamp: new Date(),
        });

        // Also record telemetry
        await receiveNodeTelemetry(socket.node._id, {
          cpuUsage: cleanCpu,
          memoryUsage: cleanMemory,
          latency: cleanLatency,
          packetLoss: cleanLoss,
          status,
          provenance,
          timestamp,
          batteryLevel: data?.batteryLevel,
          isCharging: data?.isCharging,
          batterySaverActive: data?.batterySaverActive,
          minBatteryPercent: data?.minBatteryPercent,
          wifiOnly: data?.wifiOnly,
          allowBackgroundParticipation: data?.allowBackgroundParticipation,
          appVersion: data?.appVersion,
          supportedServices: data?.supportedServices,
          pageLoadCapability: data?.pageLoadCapability,
        });

        // Expire stale or outdated-GeoIP egress verification automatically during session heartbeats
        const currentNode = await NodeDevice.findById(socket.node._id).select(
          'egressVerified egressCountryCode egressDetectionMethod egressDetectedAt egressExpiresAt geoConfidence geoDetectionMethod geoProvider geoDatabaseVersion status networkRevision'
        );
        const claimedRevision = Number(data?.networkRevision);
        if (currentNode && Number.isInteger(claimedRevision) && claimedRevision < (currentNode.networkRevision || 0)) {
          socket.emit('node:egress_reverify_required', {
            reason: 'stale_network_revision',
            currentNetworkRevision: currentNode.networkRevision || 0,
          });
        } else if (currentNode?.egressVerified && !isCountryVerificationFresh(currentNode, new Date(), config.egressCountryMaxAgeMs)) {
          const activeMeta = getGeoIpMetadata();
          const isStaleGeoDb =
            currentNode.geoDetectionMethod === 'geoip_database' ||
            currentNode.geoProvider === 'geoip-lite' ||
            Boolean(activeMeta.versionId && currentNode.geoDatabaseVersion && currentNode.geoDatabaseVersion !== activeMeta.versionId);
          const invalidationReason = isStaleGeoDb ? 'geoip_database_updated' : 'egress_expired';

          const expiredNode = await NodeDevice.findByIdAndUpdate(
            socket.node._id,
            {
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
                geoDetectionMethod: isStaleGeoDb ? 'stale_geoip_invalidated' : 'expired',
                geoDatabaseVersion: '',
              },
            },
            { new: true }
          );
          if (expiredNode) {
            updateConnectedNodeSnapshot(expiredNode);
            broadcastNodeStatus(expiredNode._id.toString(), {
              status: expiredNode.status,
              online: true,
              countryCode: 'UNKNOWN',
              countryName: 'Unknown',
              egressVerified: false,
              reason: invalidationReason,
              lastSeenAt: new Date(),
            });
            socket.emit('node:egress_reverify_required', { reason: invalidationReason });
          }
        }

        // Acknowledge heartbeat
        socket.emit("heartbeat_ack", {
          received: true,
          nodeId,
          serverTime: new Date().toISOString(),
        });
      });

      // Telemetry update event
      socket.on("telemetry_update", async (data) => {
        // Node identity binding: verify payload nodeId matches authenticated socket if provided
        if (data?.nodeId && String(data.nodeId) !== String(socket.node._id)) {
          logger.warn({
            claimedNodeId: data.nodeId,
            actualNodeId: socket.node._id
          }, 'Node identity spoofing attempt on telemetry_update — rejected');
          return;
        }
        await receiveNodeTelemetry(socket.node._id, data);
      });

      // Notify backend immediately on network/VPN changes so stale exit country
      // claims are invalidated until a fresh verified egress probe completes.
      socket.on("node:network_changed", async (data) => {
        try {
          if (data?.nodeId && String(data.nodeId) !== String(socket.node._id)) {
            logger.warn({
              claimedNodeId: data.nodeId,
              actualNodeId: socket.node._id,
            }, 'Cross-node node:network_changed spoofing attempt rejected');
            return;
          }
          const networkType = typeof data?.networkType === 'string' ? data.networkType.slice(0, 32) : 'unknown';
          const externalVpnDetected = Boolean(data?.externalVpnActive);
          const vpnRouted = Boolean(data?.vpnRouted ?? externalVpnDetected);
          const prevNode = await NodeDevice.findById(socket.node._id)
            .select('externalVpnDetected vpnRouted networkRevision networkStabilityScore')
            .lean();
          const vpnStateChanged =
            Boolean(prevNode?.externalVpnDetected) !== externalVpnDetected ||
            Boolean(prevNode?.vpnRouted) !== vpnRouted ||
            networkType === 'vpn';
          const nextStabilityScore = Math.max(
            10,
            (typeof prevNode?.networkStabilityScore === 'number' ? prevNode.networkStabilityScore : 100) - (vpnStateChanged ? 12 : 6)
          );
          const updated = await NodeDevice.findByIdAndUpdate(
            socket.node._id,
            {
              $set: {
                egressVerified: false,
                taskEgressVerified: false,
                verificationStatus: 'verifying',
                verificationError: '',
                egressConnectionClass: 'unknown',
                egressCountryCode: 'UNKNOWN',
                egressCountryName: 'Unknown',
                egressDetectionMethod: 'none',
                egressExpiresAt: null,
                countryCode: 'UNKNOWN',
                countryName: 'Unknown',
                region: 'UNKNOWN',
                geoConfidence: 'none',
                geoDetectionMethod: 'none',
                externalVpnDetected,
                vpnRouted,
                splitTunnelDetected: false,
                lastNetworkType: networkType,
                networkStabilityScore: nextStabilityScore,
                lastSeenAt: new Date(),
                ...(!vpnStateChanged && !prevNode?.networkRevision ? { networkRevision: 1 } : {}),
              },
              $inc: {
                recentNetworkChanges: 1,
                ...(vpnStateChanged ? { networkRevision: 1 } : {}),
              },
            },
            { new: true }
          );
          if (vpnStateChanged) {
            await abortAndroidRoutesForNode(socket.node._id.toString(), 'network_changed_during_task').catch(() => {});
          }
          if (updated) {
            updateConnectedNodeSnapshot(updated);
            broadcastNodeStatus(updated._id.toString(), {
              status: updated.status,
              online: updated.status === 'active',
              countryCode: 'UNKNOWN',
              countryName: 'Unknown',
              flag: '',
              egressVerified: false,
              verificationStatus: 'verifying',
              egressConnectionClass: 'unknown',
              externalVpnDetected,
              vpnRouted,
              networkType,
              networkRevision: updated.networkRevision,
              lastSeenAt: updated.lastSeenAt,
            });
          }
          socket.emit('node:egress_reverify_required', {
            reason: 'network_changed',
            networkType,
            externalVpnDetected,
            networkRevision: updated?.networkRevision ?? null,
          });
        } catch (err) {
          logger.error({ err, nodeId: socket.node?._id }, 'Error handling node:network_changed');
        }
      });

      // Production task payloads/results are DataChannel-only. Socket.IO is
      // retained strictly for authenticated WebRTC signaling and telemetry.
      socket.on('secure_route:answer', async (data) => {
        try {
          operationalMetrics.recordSignalingAnswer();
          await acceptAndroidSecureAnswer({
            ...data,
            nodeId: socket.node._id,
          });
        } catch (error) {
          operationalMetrics.recordSignalingError(error.code || 'ANSWER_REJECTED');
          socket.emit('secure_route:error', {
            routingSessionId: data?.routingSessionId,
            code: error.code || 'ANSWER_REJECTED',
            message: error.message,
          });
        }
      });

      socket.on('secure_route:ice_candidate', async (data) => {
        try {
          operationalMetrics.recordSignalingIceCandidate();
          await acceptAndroidSecureIceCandidate({
            ...data,
            nodeId: socket.node._id,
          });
        } catch (error) {
          operationalMetrics.recordSignalingError(error.code || 'ICE_REJECTED');
          socket.emit('secure_route:error', {
            routingSessionId: data?.routingSessionId,
            code: error.code || 'ICE_REJECTED',
            message: error.message,
          });
        }
      });

      // WebRTC signaling events for this node socket
      registerSignalingHandlers(io, socket);
    }

    // 2. Admin connection
    if (socket.socketType === "admin") {
      socket.join("admin_room");
      socketRegistry.set(socket.id, {
        type: "admin",
        user: socket.user,
        token: socket.token,
        tokenHash: socket.tokenHash,
        authorizationVersion: socket.authorizationVersion,
      });

      // Send initial snapshot of connected nodes
      socket.emit("connected_nodes_snapshot", getConnectedNodesList());
    }

    // 3. Client connection (plus universal user notification room for all authenticated users)
    if (socket.user?._id) {
      socket.join(`user_${socket.user._id}`);
    }
    if (socket.socketType === "client" && socket.user) {
      const clientRoom = `client_${socket.user._id}`;
      socket.join(clientRoom);
      socketRegistry.set(socket.id, {
        type: "client",
        id: socket.user._id.toString(),
        user: socket.user,
        token: socket.token,
        tokenHash: socket.tokenHash,
        authorizationVersion: socket.authorizationVersion,
      });

      // Participants' dashboards observe their own nodes' telemetry/status
      // without occupying the node socket slot.
      try {
        await joinOwnedNodeWatchRooms(socket);
      } catch (error) {
        logger.warn({ err: error, userId: String(socket.user._id) }, 'Failed to join node watch rooms');
      }

      // WebRTC signaling events for this client socket
      registerSignalingHandlers(io, socket);
    }

    // Common disconnect handler
    socket.on("disconnect", async (reason) => {
      await disconnectNode(socket, reason);
    });
  });

  startHeartbeatEvictionMonitor();
  startSessionCleanup();

  return io;
};

/**
 * Returns array of currently connected node IDs and metadata
 */
export const getConnectedNodesList = () => {
  const list = [];
  for (const [nodeId, entry] of connectedNodes.entries()) {
    list.push({
      nodeId,
      deviceName: entry.node.deviceName,
      region: entry.node.region,
      status: entry.node.status,
      connectedAt: entry.connectedAt,
      lastHeartbeatAt: entry.lastHeartbeatAt,
      latencyMs: entry.node.latencyMs,
    });
  }
  return list;
};

/**
 * Helper to check if a specific node is connected
 */
export const isNodeConnected = (nodeId) => {
  return connectedNodes.has(nodeId.toString());
};

export const getIO = () => ioInstance;

export default {
  initSocketServer,
  connectNode,
  disconnectNode,
  sendTaskToNode,
  broadcastNodeStatus,
  receiveNodeTelemetry,
  getConnectedNodesList,
  isNodeConnected,
  getIO,
};
