import mongoose from "mongoose";
import NodeDevice from "../models/NodeDevice.js";
import NodeTelemetry from "../models/NodeTelemetry.js";
import MlShadowEvaluation from "../models/MlShadowEvaluation.js";
import mlCircuitBreaker from "../lib/mlCircuitBreaker.js";
import { isNodeConnected } from "./socketService.js";
import { HEALTH_CONFIG } from "../lib/nodeHealth.js";
import logger from "../lib/logger.js";
import config from "../config/env.js";
import { refreshDailyBudgets } from './trafficPolicyService.js';
import { isCountryVerificationFresh, normalizeCountry } from './geoIpService.js';

const MAX_HEARTBEAT_AGE_MS = HEALTH_CONFIG.LIMITS.MAX_HEARTBEAT_AGE_MS;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finiteOr = (value, fallback) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const normalizedRegion = (value) => String(value || "").trim().toLowerCase();

const getEffectiveCountrySource = (node) => {
  if (!node) return '';
  if (node.egressVerified === true && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN') {
    return node.egressCountryCode;
  }
  if (node.countryCode && node.countryCode !== 'UNKNOWN') {
    return node.countryCode;
  }
  if (node.countryName && normalizedRegion(node.countryName) !== 'unknown') {
    return node.countryName;
  }
  // Only fall back to legacy `region` if GeoIP wasn't explicitly failed/unverified/UNKNOWN
  if (
    node.egressDetectionMethod !== 'failed' &&
    node.geoDetectionMethod !== 'local_loopback' &&
    node.geoDetectionMethod !== 'unverified_registration' &&
    node.geoDetectionMethod !== 'declared_region' &&
    node.geoDetectionMethod !== 'geoip_database' &&
    normalizedRegion(node.region) !== '' &&
    normalizedRegion(node.region) !== 'unknown'
  ) {
    return node.region;
  }
  return '';
};

export const matchesCountry = (node, targetRegion) => {
  if (!targetRegion || !node) return false;
  const effectiveSource = getEffectiveCountrySource(node);
  if (!effectiveSource) return false;

  const targetNorm = normalizeCountry(targetRegion);
  const nodeNorm = normalizeCountry(effectiveSource);

  if (targetNorm.countryCode !== 'UNKNOWN' && nodeNorm.countryCode !== 'UNKNOWN') {
    return targetNorm.countryCode === nodeNorm.countryCode;
  }
  const tStr = normalizedRegion(targetRegion);
  if (!tStr || tStr === 'unknown') return false;
  if (node.countryCode && node.countryCode !== 'UNKNOWN' && normalizedRegion(node.countryCode) === tStr) {
    return true;
  }
  if (node.egressCountryName && node.egressVerified === true && normalizedRegion(node.egressCountryName) === tStr) {
    return true;
  }
  if (node.countryName && normalizedRegion(node.countryName) !== 'unknown' && normalizedRegion(node.countryName) === tStr) {
    return true;
  }
  return (
    node.egressDetectionMethod !== 'failed' &&
    node.geoDetectionMethod !== 'local_loopback' &&
    node.geoDetectionMethod !== 'unverified_registration' &&
    node.geoDetectionMethod !== 'declared_region' &&
    node.geoDetectionMethod !== 'geoip_database' &&
    normalizedRegion(node.region) !== 'unknown' &&
    normalizedRegion(node.region) === tStr
  );
};

export const isAllocationEligible = (node, targetRegion, now = Date.now()) => {
  const limit = finiteOr(node.bandwidthLimitMB, 0);
  const used = finiteOr(node.usedBandwidthMB, 0);
  const activeTasks = finiteOr(node.currentActiveTasks, 0);
  const maxTasks = finiteOr(node.maxConcurrentTasks, 1);
  const seenAt = new Date(node.lastSeenAt).getTime();

  // Enforce strict egress verification & expiry checks on all network-connected nodes
  if (node.egressExpiresAt && new Date(node.egressExpiresAt).getTime() <= now) {
    return false;
  }
  if (node.externalVpnDetected === true && node.egressVerified !== true) {
    return false;
  }
  if (
    node.egressVerified !== true &&
    (
      Boolean(node.connectionIp) ||
      Boolean(node.connectionDetectedAt) ||
      node.egressDetectionMethod === 'failed' ||
      node.egressDetectionMethod === 'declared_region' ||
      node.geoDetectionMethod === 'local_loopback' ||
      node.geoDetectionMethod === 'unverified_registration' ||
      node.geoDetectionMethod === 'declared_region' ||
      node.geoDetectionMethod === 'geoip_database' ||
      (node.countryCode === 'UNKNOWN' && (!node.region || normalizedRegion(node.region) === 'unknown'))
    )
  ) {
    return false;
  }
  if (node.egressVerified === true && !isCountryVerificationFresh(node, now, config.egressCountryMaxAgeMs)) {
    return false;
  }

  return (
    node.status === "active" &&
    normalizedRegion(targetRegion) !== "" &&
    matchesCountry(node, targetRegion) &&
    limit > 0 && used >= 0 && used < limit &&
    maxTasks > 0 && activeTasks >= 0 && activeTasks < maxTasks &&
    finiteOr(node.healthScore, 0) >= HEALTH_CONFIG.THRESHOLDS.HEALTHY &&
    Number.isFinite(seenAt) && seenAt <= now && now - seenAt <= MAX_HEARTBEAT_AGE_MS &&
    isNodeConnected(node._id)
  );
};

/** The Python ranker reads precisely these four numeric features. */
export const toMlNode = (node, telemetry = null) => ({
  id: node._id.toString(),
  latency: clamp(finiteOr(telemetry?.latency, finiteOr(node.latencyMs, 250)), 0, 2000),
  bandwidth: Math.max(0, finiteOr(node.bandwidthLimitMB, 0) - finiteOr(node.usedBandwidthMB, 0)),
  reliability: clamp(finiteOr(node.reliabilityScore, 100), 0, 100),
  successRate: clamp(finiteOr(node.successRate, 100), 0, 100),
});

export const calculateNodeScore = async (node, targetRegion, liveTelemetryMap = null) => {
  const nodeId = node._id.toString();
  const live = liveTelemetryMap?.get(nodeId);
  let liveLatency = node.latencyMs || 50;
  if (typeof live?.latency === "number" && live.latency > 0) liveLatency = live.latency;

  const heartbeatRecencySec = node.lastSeenAt
    ? Math.max(0, Math.floor((Date.now() - new Date(node.lastSeenAt).getTime()) / 1000))
    : 0;
  let heartbeatFactor = 1;
  if (heartbeatRecencySec > 40) heartbeatFactor = 0.5;
  else if (heartbeatRecencySec > 20) heartbeatFactor = 0.85;

  const baseReliability = (typeof node.reliabilityScore === "number" ? node.reliabilityScore : 100) / 100;
  const successRatio = (typeof node.successRate === "number" ? node.successRate : 100) / 100;
  const reliabilityScore = clamp((0.6 * baseReliability + 0.4 * successRatio) * heartbeatFactor, 0, 1);
  const latencyScore = Math.max(0, 1 - clamp(liveLatency / 500, 0, 1));
  const limitMB = node.bandwidthLimitMB || 2048;
  const usedMB = node.usedBandwidthMB || 0;
  const availableMB = Math.max(0, limitMB - usedMB);
  const bandwidthAvailability = limitMB > 0 ? Math.min(1, availableMB / limitMB) : 0;

  let regionMatch = 0.2;
  if (targetRegion) {
    if (matchesCountry(node, targetRegion)) regionMatch = 1;
    else if (normalizedRegion(node.region) === "global" || normalizedRegion(targetRegion) === "global") regionMatch = 0.7;
  } else {
    regionMatch = 0.6;
  }

  const socketConnected = isNodeConnected(node._id);
  const connectionMultiplier = socketConnected ? 1 : 0.8;
  const score = (0.4 * reliabilityScore + 0.25 * latencyScore +
    0.2 * bandwidthAvailability + 0.15 * regionMatch) * connectionMultiplier;

  return {
    nodeId: node._id,
    node,
    score: Number(score.toFixed(4)),
    socketConnected,
    metrics: {
      reliabilityScore: Number(reliabilityScore.toFixed(4)),
      latencyScore: Number(latencyScore.toFixed(4)),
      bandwidthAvailability: Number(bandwidthAvailability.toFixed(4)),
      regionMatch: Number(regionMatch.toFixed(4)),
      liveLatency,
      heartbeatRecencySec,
    },
  };
};

const validateMlResponse = (body, candidateIds) => {
  if (body?.status !== "success" || !Array.isArray(body.rankedNodes) ||
    body.count !== candidateIds.size || body.rankedNodes.length !== candidateIds.size) {
    throw new Error("ML response has invalid shape or count");
  }

  const seen = new Set();
  for (const row of body.rankedNodes) {
    if (typeof row?.id !== "string" || !candidateIds.has(row.id) || seen.has(row.id) ||
      typeof row.nodeScore !== "number" || !Number.isFinite(row.nodeScore) ||
      row.nodeScore < 0 || row.nodeScore > 1) {
      throw new Error("ML response contains unknown, duplicate, or invalid node score");
    }
    seen.add(row.id);
  }

  const sorted = [...body.rankedNodes].sort((a, b) =>
    b.nodeScore - a.nodeScore || a.id.localeCompare(b.id));
  sorted.modelVersion = body.modelVersion || "1.0.0";
  sorted.schemaVersion = body.schemaVersion || "1.0.0";
  return sorted;
};

export const requestMlRanking = async (features, options = {}) => {
  if (!options.bypassCircuitBreaker && !mlCircuitBreaker.canAttempt()) {
    const status = mlCircuitBreaker.getStatus();
    const err = new Error(`ML Circuit Breaker is OPEN (tripped after ${status.consecutiveFailures} consecutive failures)`);
    err.code = "CIRCUIT_OPEN";
    throw err;
  }

  const serviceUrl = options.mlServiceUrl || config.mlServiceUrl;
  const endpoint = new URL("rank-nodes", `${serviceUrl.replace(/\/$/, "")}/`);
  let response;
  try {
    response = await (options.fetchImpl || fetch)(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodes: features }),
      signal: AbortSignal.timeout(options.timeoutMs || config.mlTimeoutMs),
    });
  } catch (netErr) {
    mlCircuitBreaker.recordFailure(netErr);
    throw netErr;
  }

  if (!response.ok) {
    const err = new Error(`ML service returned HTTP ${response.status}`);
    mlCircuitBreaker.recordFailure(err);
    throw err;
  }

  let body;
  try {
    body = await response.json();
  } catch (jsonErr) {
    mlCircuitBreaker.recordFailure(jsonErr);
    throw jsonErr;
  }

  try {
    const validated = validateMlResponse(body, new Set(features.map((node) => node.id)));
    mlCircuitBreaker.recordSuccess();
    return validated;
  } catch (valErr) {
    mlCircuitBreaker.recordFailure(valErr);
    throw valErr;
  }
};

export const executeShadowEvaluation = async ({
  targetRegion,
  features,
  eligible,
  scored,
  options = {},
  taskId = null,
}) => {
  const decisionTimestamp = new Date();
  const eligibleCandidateCount = eligible.length;
  const analyticalTop = scored[0];
  const analyticalSelection = {
    nodeId: analyticalTop.nodeId,
    score: analyticalTop.score,
  };

  let mlSelection = {
    nodeId: null,
    score: null,
    status: "service_error",
    errorReason: null,
    modelVersion: "1.0.0",
    schemaVersion: "1.0.0",
    latencyMs: null,
  };

  const t0 = Date.now();
  try {
    const ranked = await requestMlRanking(features, options);
    const latencyMs = Date.now() - t0;
    const topMl = ranked[0];

    mlSelection = {
      nodeId: topMl ? topMl.id : null,
      score: topMl ? topMl.nodeScore : null,
      status: "success",
      errorReason: null,
      modelVersion: ranked.modelVersion || "1.0.0",
      schemaVersion: ranked.schemaVersion || "1.0.0",
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Date.now() - t0;
    const isCircuitOpen = error.code === "CIRCUIT_OPEN";
    const isTimeout = error.name === "TimeoutError" || error.message?.includes("timeout");

    mlSelection = {
      nodeId: null,
      score: null,
      status: isCircuitOpen ? "circuit_open" : (isTimeout ? "timeout" : "service_error"),
      errorReason: error.message,
      modelVersion: "1.0.0",
      schemaVersion: "1.0.0",
      latencyMs,
    };
  }

  const agreement = Boolean(
    mlSelection.nodeId &&
    analyticalSelection.nodeId &&
    mlSelection.nodeId.toString() === analyticalSelection.nodeId.toString()
  );

  const shadowDoc = {
    taskId,
    targetRegion,
    decisionTimestamp,
    eligibleCandidateCount,
    analyticalSelection,
    mlSelection,
    agreement,
    provenance: process.env.NODE_ENV === 'test' ? 'automated_test' : (config.isProduction ? 'production' : 'simulated_dev'),
  };

  if (options.persistShadow !== false && mongoose.connection?.readyState === 1) {
    try {
      return await MlShadowEvaluation.create(shadowDoc);
    } catch (saveErr) {
      logger.warn({ error: saveErr.message }, "Failed to save MlShadowEvaluation telemetry");
    }
  }

  return shadowDoc;
};

export const rankEligibleNodes = async (targetRegion, options = {}) => {
  await refreshDailyBudgets();
  const candidates = await NodeDevice.find({
    status: "active",
    $expr: { $lt: ["$currentActiveTasks", "$maxConcurrentTasks"] },
  });
  const now = Date.now();
  const eligible = candidates.filter((node) => isAllocationEligible(node, targetRegion, now));
  if (eligible.length === 0) return { nodes: [], source: "none" };

  const telemetry = await NodeTelemetry.aggregate([
    { $match: { nodeId: { $in: eligible.map((node) => node._id) }, timestamp: { $gte: new Date(now - MAX_HEARTBEAT_AGE_MS) } } },
    { $sort: { timestamp: -1 } },
    { $group: { _id: "$nodeId", latency: { $first: "$latency" } } },
  ]);
  const telemetryMap = new Map(telemetry.map((row) => [row._id.toString(), row]));
  const features = eligible.map((node) => toMlNode(node, telemetryMap.get(node._id.toString())));
  const nodesById = new Map(eligible.map((node) => [node._id.toString(), node]));

  const shouldAttemptMl = options.enableMl !== undefined
    ? Boolean(options.enableMl)
    : (Boolean(options.fetchImpl) || (config.enableMlAllocation === true && Boolean(config.mlServiceUrl)));

  if (shouldAttemptMl) {
    try {
      const ranked = await requestMlRanking(features, options);
      logger.info({ source: "ML", candidateCount: eligible.length, targetRegion }, "Node selection ranking used ML");
      return { nodes: ranked.map((row) => nodesById.get(row.id)), source: "ML" };
    } catch (error) {
      logger.warn({ source: "JS fallback", candidateCount: eligible.length, targetRegion, reason: error.message }, "Node selection ranking used JS fallback");
    }
  }

  const scored = await Promise.all(eligible.map((node) => calculateNodeScore(node, targetRegion, telemetryMap)));
  scored.sort((a, b) => b.score - a.score || a.nodeId.toString().localeCompare(b.nodeId.toString()));

  const shouldShadow = options.enableShadowMl !== undefined
    ? Boolean(options.enableShadowMl)
    : (config.enableMlShadowEvaluation === true && Boolean(config.mlServiceUrl));

  if (shouldShadow && eligible.length > 0) {
    // Non-blocking fire-and-forget: does NOT delay task dispatch
    Promise.resolve().then(() =>
      executeShadowEvaluation({
        targetRegion,
        features,
        eligible,
        scored,
        options,
        taskId: options.taskId || null,
      }).catch((err) => {
        logger.debug({ reason: err.message }, "ML shadow evaluation execution skipped or failed");
      })
    );
  }

  return { nodes: scored.map((entry) => entry.node), source: "JS fallback" };
};

export const findAvailableNode = async (targetRegion, options = {}) => {
  const result = await rankEligibleNodes(targetRegion, options);
  return result.nodes[0] || null;
};

export const rankAllNodes = async (nodes, targetRegion) => {
  const scored = await Promise.all(nodes.map((node) => calculateNodeScore(node, targetRegion)));
  return scored.sort((a, b) => b.score - a.score);
};

export default {
  calculateNodeScore,
  executeShadowEvaluation,
  findAvailableNode,
  mlCircuitBreaker,
  rankAllNodes,
  rankEligibleNodes,
  requestMlRanking,
};
