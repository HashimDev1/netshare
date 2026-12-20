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
import { isCountryVerificationFresh, normalizeCountry, resolveSupportedCountry } from './geoIpService.js';
import { getDevLocalhostDeviceRegion, isEligibleDevLocalhostNode } from '../config/localhostDevHelper.js';

const MAX_HEARTBEAT_AGE_MS = HEALTH_CONFIG.LIMITS.MAX_HEARTBEAT_AGE_MS;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finiteOr = (value, fallback) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const normalizedRegion = (value) => String(value || "").trim().toLowerCase();

const parseVersionTuple = (versionStr) => {
  const cleaned = String(versionStr || "").trim().replace(/^v/i, "").split(/[-+]/)[0];
  if (!cleaned || !/^\d+(\.\d+){0,3}$/.test(cleaned)) return null;
  return cleaned.split(".").slice(0, 3).map((part) => parseInt(part, 10) || 0);
};

const isVersionAtLeast = (actualVersion, minVersion) => {
  const actual = parseVersionTuple(actualVersion);
  const minimum = parseVersionTuple(minVersion);
  if (!actual || !minimum) return false;
  for (let i = 0; i < 3; i += 1) {
    const a = actual[i] || 0;
    const b = minimum[i] || 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return true;
};

export const nodeSupportsService = (node, serviceType = null, options = {}) => {
  const minAppVersion = String(options?.minAppVersion || process.env.MIN_NODE_APP_VERSION || "").trim();
  if (minAppVersion) {
    if (!node?.appVersion || !isVersionAtLeast(node.appVersion, minAppVersion)) {
      return false;
    }
  }
  if (!serviceType) return true;
  if (Array.isArray(node?.supportedServices) && node.supportedServices.length > 0) {
    const wanted = String(serviceType).trim().toUpperCase();
    const supportedSet = new Set(
      node.supportedServices.map((item) => String(item || "").trim().toUpperCase()).filter(Boolean)
    );
    return supportedSet.has(wanted);
  }
  return true;
};

// Real-device page load (performance_testing, performanceProfile 'pageload'): only nodes whose
// owner opted in, with a recently reported, modern WebView, and on Wi-Fi when the owner
// restricted page loads to Wi-Fi.
export const PAGE_LOAD_MIN_WEBVIEW_MAJOR = 100;
export const PAGE_LOAD_CAPABILITY_MAX_AGE_MS = 10 * 60 * 1000;
export const passesPageLoadCapability = (node, now = Date.now()) => {
  const capability = node?.pageLoadCapability;
  if (!capability || capability.optedIn !== true) return false;
  const reportedAt = capability.reportedAt ? new Date(capability.reportedAt).getTime() : NaN;
  if (!Number.isFinite(reportedAt) || now - reportedAt > PAGE_LOAD_CAPABILITY_MAX_AGE_MS || reportedAt > now + 60_000) {
    return false;
  }
  if (!Number.isInteger(capability.webViewMajor) || capability.webViewMajor < PAGE_LOAD_MIN_WEBVIEW_MAJOR) return false;
  if (capability.wifiOnly !== false && String(node.lastNetworkType || '').trim().toLowerCase() !== 'wifi') return false;
  if (node.externalVpnDetected === true) return false; // page load needs the NetShare tunnel
  return true;
};

export const passesParticipationRestrictions = (node, options = {}) => {
  if (!node) return false;
  if (node.allowBackgroundParticipation === false) {
    return false;
  }
  const networkType = String(node.lastNetworkType || "").trim().toLowerCase();
  if (
    node.wifiOnly === true &&
    ["cellular", "mobile", "4g", "5g", "3g", "lte", "metered"].includes(networkType)
  ) {
    return false;
  }
  const minBattery = clamp(finiteOr(node.minBatteryPercent, 15), 5, 80);
  if (
    typeof node.batteryLevel === "number" &&
    Number.isFinite(node.batteryLevel) &&
    node.batteryLevel < minBattery &&
    node.isCharging !== true
  ) {
    return false;
  }
  if (
    node.batterySaverActive === true &&
    node.isCharging !== true &&
    String(options?.serviceType || "").trim().toUpperCase() === "BROWSER_PAGE_INSPECT"
  ) {
    return false;
  }
  return true;
};

const mlRuntimeState = {
  lastInferenceLatencyMs: null,
  lastRankingEngine: config.enableMlAllocation ? "pending" : "analytical_js_fallback",
  lastModelVersion: null,
  lastModelType: null,
  lastFallbackReason: null,
  lastCheckedAt: null,
  lastProbe: null,
};

export const probeMlReadiness = async (mlServiceUrl = config.mlServiceUrl, timeoutMs = 800) => {
  const checkedAt = new Date().toISOString();
  if (!mlServiceUrl) {
    const out = { reachable: false, ready: false, modelLoaded: false, schemaValid: false, modelVersion: null, modelType: null, readyForProduction: false, latencyMs: null, checkedAt };
    mlRuntimeState.lastProbe = out;
    mlRuntimeState.lastCheckedAt = checkedAt;
    return out;
  }
  const t0 = Date.now();
  try {
    const base = String(mlServiceUrl).replace(/\/+$/, "");
    const response = await fetch(`${base}/ready`, {
      signal: AbortSignal.timeout(Math.min(2000, Math.max(200, timeoutMs))),
    });
    const latencyMs = Date.now() - t0;
    const payload = await response.json().catch(() => ({}));
    const out = {
      reachable: true,
      ready: response.ok && payload?.ready === true && payload?.modelLoaded === true && payload?.schemaValid !== false,
      modelLoaded: payload?.modelLoaded === true,
      schemaValid: payload?.schemaValid !== false,
      modelVersion: payload?.modelVersion || null,
      modelType: payload?.modelType || null,
      readyForProduction: payload?.readyForProduction === true,
      latencyMs,
      checkedAt,
    };
    mlRuntimeState.lastProbe = out;
    mlRuntimeState.lastCheckedAt = checkedAt;
    if (out.modelVersion) mlRuntimeState.lastModelVersion = out.modelVersion;
    if (out.modelType) mlRuntimeState.lastModelType = out.modelType;
    if (out.ready) mlRuntimeState.lastFallbackReason = null;
    return out;
  } catch (err) {
    const out = {
      reachable: false,
      ready: false,
      modelLoaded: false,
      schemaValid: false,
      modelVersion: null,
      modelType: null,
      readyForProduction: false,
      latencyMs: Date.now() - t0,
      error: err.message,
      checkedAt,
    };
    mlRuntimeState.lastProbe = out;
    mlRuntimeState.lastCheckedAt = checkedAt;
    return out;
  }
};

export const testMlRankingService = async () => {
  const probe = await probeMlReadiness(config.mlServiceUrl, 1500);
  if (!probe.reachable || !probe.ready) {
    return {
      ok: false,
      probe,
      breaker: mlCircuitBreaker.getStatus(),
      error: probe.reachable ? "ML service reachable but model/schema not ready" : (probe.error || "ML microservice unreachable"),
    };
  }
  const sampleNodes = [
    { id: "diag_fast_node", latency: 20, bandwidth: 4000, reliability: 98, successRate: 99 },
    { id: "diag_slow_node", latency: 420, bandwidth: 400, reliability: 72, successRate: 78 },
  ];
  const t0 = Date.now();
  try {
    const ranked = await requestMlRanking(sampleNodes, { timeoutMs: Math.max(1500, config.mlTimeoutMs), bypassCircuitBreaker: false });
    const latencyMs = Date.now() - t0;
    return {
      ok: true,
      probe,
      latencyMs,
      modelVersion: ranked.modelVersion,
      schemaVersion: ranked.schemaVersion,
      rankedTopId: ranked[0]?.id || null,
      rankedTopScore: ranked[0]?.nodeScore ?? null,
      breaker: mlCircuitBreaker.getStatus(),
    };
  } catch (err) {
    return {
      ok: false,
      probe,
      latencyMs: Date.now() - t0,
      error: err.message,
      breaker: mlCircuitBreaker.getStatus(),
    };
  }
};

export const getMlDiagnostics = () => ({
  enabled: config.enableMlAllocation === true,
  shadowEnabled: config.enableMlShadowEvaluation === true,
  serviceUrl: config.mlServiceUrl,
  breaker: mlCircuitBreaker.getStatus(),
  ...mlRuntimeState,
});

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
  if (isEligibleDevLocalhostNode(node)) {
    return getDevLocalhostDeviceRegion(resolveSupportedCountry).countryCode;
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

/**
 * Verifies egress freshness, external-VPN rules, and service/connection policies
 * without checking capacity counters (so it works both pre- and post-atomic claim).
 */
export const passesEgressPolicy = (node, now = Date.now(), options = {}) => {
  if (!node) return false;
  const devLocalhostEligible = isEligibleDevLocalhostNode(node);

  // Respect service/connection requirements before dispatching tasks:
  // - BROWSER_PAGE_INSPECT strictly requires internal NetShare TUN (incompatible with active external VPN)
  // - direct_only tasks never assign VPN/proxy/hosting egress nodes
  if (options?.serviceType === 'BROWSER_PAGE_INSPECT' && node.externalVpnDetected === true) {
    return false;
  }
  if (
    options?.connectionRequirement === 'direct_only' &&
    (node.externalVpnDetected === true ||
      ['vpn', 'proxy', 'hosting'].includes(node.egressConnectionClass))
  ) {
    return false;
  }

  // Enforce strict egress verification & expiry checks on all network-connected nodes
  if (!devLocalhostEligible) {
    if (node.splitTunnelDetected === true) {
      return false;
    }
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
  } else if (node.externalVpnDetected === true) {
    return false;
  }

  return true;
};

export const isAllocationEligible = (node, targetRegion, now = Date.now(), options = {}) => {
  if (options?.excludeUserId && String(node.userId) === String(options.excludeUserId)) {
    return false;
  }
  if (
    Array.isArray(options?.excludeNodeIds) &&
    options.excludeNodeIds.some((id) => String(id) === String(node._id))
  ) {
    return false;
  }
  if (
    options?.requiredNetworkType &&
    String(node.lastNetworkType || '').toLowerCase() !== String(options.requiredNetworkType).toLowerCase()
  ) {
    return false;
  }
  const limit = finiteOr(node.bandwidthLimitMB, 0);
  const used = finiteOr(node.usedBandwidthMB, 0);
  const activeTasks = finiteOr(node.currentActiveTasks, 0);
  const maxTasks = finiteOr(node.maxConcurrentTasks, 1);
  const seenAt = new Date(node.lastSeenAt).getTime();

  if (!passesEgressPolicy(node, now, options)) {
    return false;
  }
  if (!nodeSupportsService(node, options?.serviceType, options)) {
    return false;
  }
  if (!passesParticipationRestrictions(node, options)) {
    return false;
  }
  if (options?.performanceProfile === 'pageload' && !passesPageLoadCapability(node, now)) {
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

  const rawStability = clamp(finiteOr(node.networkStabilityScore, 100), 0, 100) / 100;
  const flapPenalty = Math.min(0.35, Math.max(0, finiteOr(node.recentNetworkChanges, 0) - 2) * 0.05);
  const networkStabilityFactor = clamp(rawStability - flapPenalty, 0.1, 1);

  const activeTasks = Math.max(0, finiteOr(node.currentActiveTasks, 0));
  const maxTasks = Math.max(1, finiteOr(node.maxConcurrentTasks, 1));
  const capacityHeadroom = clamp((maxTasks - activeTasks) / maxTasks, 0, 1);

  let batteryBonus = 0;
  if (node.isCharging === true) batteryBonus = 0.03;
  else if (node.batterySaverActive === true) batteryBonus = -0.04;

  const socketConnected = isNodeConnected(node._id);
  const connectionMultiplier = socketConnected ? 1 : 0.8;
  const baseScore =
    0.32 * reliabilityScore +
    0.22 * latencyScore +
    0.15 * bandwidthAvailability +
    0.12 * networkStabilityFactor +
    0.09 * capacityHeadroom +
    0.10 * regionMatch +
    batteryBonus;
  const score = clamp(baseScore * connectionMultiplier, 0, 1);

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
      networkStabilityScore: Number(networkStabilityFactor.toFixed(4)),
      capacityHeadroom: Number(capacityHeadroom.toFixed(4)),
      batteryBonus,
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

  const t0 = Date.now();
  try {
    const validated = validateMlResponse(body, new Set(features.map((node) => node.id)));
    mlCircuitBreaker.recordSuccess();
    mlRuntimeState.lastInferenceLatencyMs = Date.now() - t0;
    mlRuntimeState.lastModelVersion = validated.modelVersion || null;
    mlRuntimeState.lastRankingEngine = "ml_service";
    mlRuntimeState.lastFallbackReason = null;
    return validated;
  } catch (valErr) {
    mlCircuitBreaker.recordFailure(valErr);
    mlRuntimeState.lastFallbackReason = valErr.message;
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
  const eligible = candidates.filter((node) => isAllocationEligible(node, targetRegion, now, options));
  if (eligible.length === 0) {
    return {
      nodes: [],
      source: "none",
      allocationMetadata: {
        rankingEngine: "none",
        modelVersion: null,
        eligibleCandidateCount: 0,
        selectedNodeId: null,
        rankingScore: null,
        allocatedAt: new Date(now).toISOString(),
        selectionExplanation: `No active verified node matched ${targetRegion} eligibility and capacity criteria.`,
        fallbackReason: null,
      },
    };
  }

  const telemetry = await NodeTelemetry.aggregate([
    { $match: { nodeId: { $in: eligible.map((node) => node._id) }, timestamp: { $gte: new Date(now - MAX_HEARTBEAT_AGE_MS) } } },
    { $sort: { timestamp: -1 } },
    { $group: { _id: "$nodeId", latency: { $first: "$latency" } } },
  ]);
  const telemetryMap = new Map(telemetry.map((row) => [row._id.toString(), row]));
  const features = eligible.map((node) => toMlNode(node, telemetryMap.get(node._id.toString())));
  const featuresById = new Map(features.map((f) => [f.id, f]));
  const nodesById = new Map(eligible.map((node) => [node._id.toString(), node]));

  const minTrainingSamples = Math.max(0, Number(process.env.ML_MIN_TRAINING_SAMPLES ?? 50) || 50);
  const hasSufficientRealSamples =
    options.realTrainingSamples === undefined ||
    Number(options.realTrainingSamples) >= minTrainingSamples;

  const shouldAttemptMl =
    hasSufficientRealSamples &&
    (options.enableMl !== undefined
      ? Boolean(options.enableMl)
      : (Boolean(options.fetchImpl) || (config.enableMlAllocation === true && Boolean(config.mlServiceUrl))));

  let fallbackReason = !hasSufficientRealSamples
    ? "Insufficient real training samples for ML primary ranking"
    : (shouldAttemptMl ? null : "ML allocation disabled by configuration");
  if (shouldAttemptMl) {
    const t0 = Date.now();
    try {
      const ranked = await requestMlRanking(features, options);
      mlRuntimeState.lastInferenceLatencyMs = Date.now() - t0;
      const topRanked = ranked[0];
      const topFeatures = topRanked ? featuresById.get(topRanked.id) : null;
      const explanation = topFeatures
        ? `Ranked ${eligible.length} eligible candidate(s) in ${targetRegion}; selected ${topRanked.id} (score=${topRanked.nodeScore}, latency=${topFeatures.latency}ms, bandwidth=${topFeatures.bandwidth}MB, reliability=${topFeatures.reliability}%, successRate=${topFeatures.successRate}%).`
        : `Ranked ${eligible.length} eligible candidate(s) via ML service.`;
      logger.info({ source: "ML", candidateCount: eligible.length, targetRegion, latencyMs: mlRuntimeState.lastInferenceLatencyMs }, "Node selection ranking used ML");
      return {
        nodes: ranked.map((row) => nodesById.get(row.id)),
        source: "ML",
        allocationMetadata: {
          rankingEngine: "ml_service",
          modelVersion: ranked.modelVersion || mlRuntimeState.lastModelVersion || "1.0.0-synthetic-validated",
          eligibleCandidateCount: eligible.length,
          selectedNodeId: topRanked?.id || null,
          rankingScore: topRanked?.nodeScore ?? null,
          inferenceLatencyMs: mlRuntimeState.lastInferenceLatencyMs,
          allocatedAt: new Date(now).toISOString(),
          selectionExplanation: explanation,
          fallbackReason: null,
        },
      };
    } catch (error) {
      fallbackReason = error.message;
      mlRuntimeState.lastRankingEngine = "analytical_js_fallback";
      mlRuntimeState.lastFallbackReason = fallbackReason;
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

  const topAnalytical = scored[0];
  const topFeatures = topAnalytical ? featuresById.get(topAnalytical.nodeId.toString()) : null;
  const rankedNodes = scored.map((entry) => entry.node);
  const avoidIps = new Set(
    (Array.isArray(options?.avoidNetworkIps) ? options.avoidNetworkIps : [])
      .map((ip) => String(ip || '').trim())
      .filter(Boolean)
  );
  const avoidUsers = new Set(
    (Array.isArray(options?.avoidUserIds) ? options.avoidUserIds : [])
      .map((uid) => String(uid || '').trim())
      .filter(Boolean)
  );
  const preferredNetTypes = new Set(
    (Array.isArray(options?.preferredNetworkTypes) ? options.preferredNetworkTypes : [])
      .map((t) => String(t || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const ownerStr = options?.preferNonOwnerUserId ? String(options.preferNonOwnerUserId) : null;

  if (ownerStr || avoidIps.size > 0 || avoidUsers.size > 0 || preferredNetTypes.size > 0) {
    const scorePenalty = (node) => {
      let penalty = 0;
      if (ownerStr && String(node.userId) === ownerStr) penalty += 100;
      const nodeIp = String(node.egressIp || node.connectionIp || node.observedIp || '').trim();
      if (nodeIp && avoidIps.has(nodeIp)) penalty += 20;
      if (avoidUsers.has(String(node.userId))) penalty += 10;
      if (preferredNetTypes.size > 0) {
        const nt = String(node.lastNetworkType || '').trim().toLowerCase();
        if (!preferredNetTypes.has(nt)) penalty += 5;
      }
      return penalty;
    };
    rankedNodes.sort((a, b) => scorePenalty(a) - scorePenalty(b));
  }
  return {
    nodes: rankedNodes,
    source: "JS fallback",
    allocationMetadata: {
      rankingEngine: "analytical_js_fallback",
      modelVersion: "analytical-fallback",
      eligibleCandidateCount: eligible.length,
      selectedNodeId: topAnalytical?.nodeId?.toString() || null,
      rankingScore: topAnalytical?.score ?? null,
      allocatedAt: new Date(now).toISOString(),
      selectionExplanation: topFeatures
        ? `Analytical ranking over ${eligible.length} eligible candidate(s) in ${targetRegion}; selected ${topAnalytical.nodeId} (score=${topAnalytical.score}, latency=${topFeatures.latency}ms, reliability=${topFeatures.reliability}%, successRate=${topFeatures.successRate}%).`
        : `Analytical ranking over ${eligible.length} eligible candidate(s).`,
      fallbackReason,
    },
  };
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
  getMlDiagnostics,
  mlCircuitBreaker,
  probeMlReadiness,
  rankAllNodes,
  rankEligibleNodes,
  requestMlRanking,
  testMlRankingService,
};
