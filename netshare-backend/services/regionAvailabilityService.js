import NodeDevice from "../models/NodeDevice.js";
import { isAllocationEligible, matchesCountry } from "./taskAllocationService.js";
import { refreshDailyBudgets } from './trafficPolicyService.js';
import { isCountryVerificationFresh, normalizeCountry } from './geoIpService.js';
import { isNodeConnected } from './socketService.js';
import { HEALTH_CONFIG } from '../lib/nodeHealth.js';
import config from '../config/env.js';

// Kept only as an empty export for backward module import compatibility;
// live availability never falls back to a fixed/hardcoded list of countries.
export const DEFAULT_CLIENT_REGIONS = Object.freeze([]);

export const normalizeRegion = (region) => String(region || "").trim().toLowerCase();

const emptyRegion = (region) => {
  const norm = normalizeCountry(region);
  return {
    region,
    countryCode: norm.countryCode !== 'UNKNOWN' ? norm.countryCode : '',
    countryName: norm.countryName !== 'Unknown' ? norm.countryName : region,
    available: false,
    onlineNodes: 0,
    eligibleNodes: 0,
    availableSlots: 0,
    averageLatencyMs: null,
    averageReliability: null,
    status: 'unavailable',
  };
};

/**
 * Returns aggregate capacity and global metrics for live nodes.
 * Counts unique node devices, strictly verifies eligibility and observed public-IP geography.
 */
export const getRegionAvailability = async (requestedRegions = []) => {
  await refreshDailyBudgets();
  const now = Date.now();
  const maxHeartbeatAge = HEALTH_CONFIG.LIMITS.MAX_HEARTBEAT_AGE_MS;

  const allDevices = await NodeDevice.find({})
    .select(
      "userId status region countryCode countryName observedIp egressIp egressCountryCode egressCountryName egressVerified egressDetectedAt egressExpiresAt egressDetectionMethod geoConfidence geoDetectionMethod geoProvider geoDatabaseVersion geoDetectedAt externalVpnDetected bandwidthLimitMB usedBandwidthMB maxConcurrentTasks currentActiveTasks latencyMs reliabilityScore ratingCount healthScore lastSeenAt"
    )
    .populate("userId", "status isVerified role")
    .lean();

  const candidates = allDevices.filter(
    (n) => n.status === "active" && Number(n.currentActiveTasks) < Number(n.maxConcurrentTasks)
  );

  // Group by canonical country
  const grouped = new Map();

  // Only expose countries that have at least one currently connected, active/online,
  // verified-owner node with fresh verified public-IP geography (no historical/offline countries).
  const activeVerifiedCountries = new Map();
  for (const node of allDevices) {
    const seenAt = new Date(node.lastSeenAt).getTime();
    const isOnline =
      node.status === "active" &&
      Number.isFinite(seenAt) &&
      seenAt <= now &&
      now - seenAt <= maxHeartbeatAge &&
      isNodeConnected(node._id);
    if (!isOnline) continue;

    const owner = node.userId;
    const ownerAuthorized =
      owner &&
      owner.status === "active" &&
      owner.isVerified === true &&
      ["node_participant", "both"].includes(owner.role);
    if (!ownerAuthorized) continue;

    if (!isCountryVerificationFresh(node, now, config.egressCountryMaxAgeMs)) continue;

    const rawCountry = (node.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
      ? node.egressCountryCode
      : node.countryCode;
    const norm = normalizeCountry(rawCountry || node.egressCountryName || node.countryName);
    if (norm.countryCode === 'UNKNOWN' || !norm.countryName || norm.countryName === 'Unknown') continue;

    if (!activeVerifiedCountries.has(norm.countryCode)) {
      activeVerifiedCountries.set(norm.countryCode, {
        countryCode: norm.countryCode,
        countryName: norm.countryName,
        region: norm.countryName,
      });
    }
  }

  // Determine which regions to process
  let regionKeys = [];
  if (requestedRegions.length > 0) {
    regionKeys = requestedRegions;
  } else if (activeVerifiedCountries.size > 0) {
    regionKeys = Array.from(activeVerifiedCountries.values()).map(c => c.countryName);
  } else {
    regionKeys = [];
  }

  for (const region of regionKeys) {
    const norm = normalizeCountry(region);
    const key = norm.countryCode !== 'UNKNOWN' ? norm.countryCode : norm.countryName.toLowerCase();
    if (!key) continue;

    // Filter devices in this country
    const countryDevices = allDevices.filter(node => matchesCountry(node, region));
    const onlineInCountry = countryDevices.filter(node => {
      const seenAt = new Date(node.lastSeenAt).getTime();
      return (
        node.status === "active" &&
        Number.isFinite(seenAt) &&
        seenAt <= now &&
        now - seenAt <= maxHeartbeatAge &&
        isNodeConnected(node._id) &&
        isCountryVerificationFresh(node, now, config.egressCountryMaxAgeMs)
      );
    });

    const eligibleNodes = candidates.filter((node) => {
      const owner = node.userId;
      const ownerCanParticipate =
        owner &&
        owner.status === "active" &&
        owner.isVerified === true &&
        ["node_participant", "both"].includes(owner.role);
      return (
        ownerCanParticipate &&
        matchesCountry(node, region) &&
        isCountryVerificationFresh(node, now, config.egressCountryMaxAgeMs) &&
        isAllocationEligible(node, region, now)
      );
    });

    const displayName = norm.countryName !== 'Unknown' ? norm.countryName : (countryDevices[0]?.countryName || countryDevices[0]?.region || region);
    const displayCode = norm.countryCode !== 'UNKNOWN' ? norm.countryCode : (countryDevices[0]?.countryCode || '');

    const current = {
      countryCode: displayCode,
      countryName: displayName,
      region: displayName,
      onlineNodes: onlineInCountry.length,
      eligibleNodes: eligibleNodes.length,
      availableSlots: 0,
      latencyTotal: 0,
      latencySamples: 0,
      reliabilityTotal: 0,
      reliabilitySamples: 0,
    };

    for (const node of eligibleNodes) {
      current.availableSlots += Number(node.maxConcurrentTasks) - Number(node.currentActiveTasks);
      if (Number.isFinite(node.latencyMs) && node.latencyMs >= 0) {
        current.latencyTotal += node.latencyMs;
        current.latencySamples += 1;
      }
      if (Number(node.ratingCount) > 0 && Number.isFinite(node.reliabilityScore)) {
        current.reliabilityTotal += node.reliabilityScore;
        current.reliabilitySamples += 1;
      }
    }
    grouped.set(normalizeRegion(region), current);
    grouped.set(key.toLowerCase(), current);
  }

  const results = regionKeys.map((region) => {
    const norm = normalizeCountry(region);
    const key = norm.countryCode !== 'UNKNOWN' ? norm.countryCode : norm.countryName.toLowerCase();
    const current = grouped.get(key.toLowerCase()) || grouped.get(normalizeRegion(region));
    if (!current) return emptyRegion(region);

    const isAvailable = current.eligibleNodes > 0 && current.availableSlots > 0;
    const isBusy = current.onlineNodes > 0 && current.availableSlots === 0;

    return {
      countryCode: current.countryCode,
      countryName: current.countryName,
      region: current.region,
      available: isAvailable,
      status: isAvailable ? 'available' : isBusy ? 'busy' : 'unavailable',
      onlineNodes: current.onlineNodes,
      eligibleNodes: current.eligibleNodes,
      availableSlots: current.availableSlots,
      averageLatencyMs:
        current.latencySamples > 0
          ? Math.round(current.latencyTotal / current.latencySamples)
          : null,
      averageReliability: current.reliabilitySamples > 0
        ? Number((current.reliabilityTotal / current.reliabilitySamples).toFixed(2))
        : null,
    };
  });

  return results;
};

/**
 * Ensures at least one currently active, connected, fresh
 * backend-egress-verified eligible node exists in `targetRegion`.
 */
export const ensureRegionAvailable = async (targetRegion) => {
  const [availability] = await getRegionAvailability([targetRegion]);
  if (!availability || availability.available !== true || Number(availability.eligibleNodes) < 1) {
    const label = availability?.countryName || targetRegion;
    throw Object.assign(
      new Error(`No active verified nodes are currently available in ${label}`),
      { status: 400, code: 'REGION_UNAVAILABLE' }
    );
  }
  return availability;
};

/**
 * Returns overall platform availability summary for unique devices.
 */
export const getGlobalAvailabilitySummary = async () => {
  const now = Date.now();
  const maxHeartbeatAge = HEALTH_CONFIG.LIMITS.MAX_HEARTBEAT_AGE_MS;

  const allDevices = await NodeDevice.find({})
    .select("userId status region countryCode countryName egressCountryCode egressCountryName egressVerified egressDetectedAt egressExpiresAt egressDetectionMethod geoConfidence geoDetectionMethod geoProvider geoDatabaseVersion geoDetectedAt externalVpnDetected bandwidthLimitMB usedBandwidthMB maxConcurrentTasks currentActiveTasks latencyMs reliabilityScore healthScore lastSeenAt")
    .populate("userId", "status isVerified role")
    .lean();

  let totalOnlineNodes = 0;
  let totalEligibleNodes = 0;
  let totalBusyNodes = 0;
  let totalOfflineNodes = 0;

  for (const node of allDevices) {
    const seenAt = new Date(node.lastSeenAt).getTime();
    const isOnline =
      node.status === "active" &&
      Number.isFinite(seenAt) &&
      seenAt <= now &&
      now - seenAt <= maxHeartbeatAge &&
      isNodeConnected(node._id);

    if (isOnline) {
      totalOnlineNodes += 1;
      const isBusy = Number(node.currentActiveTasks) >= Number(node.maxConcurrentTasks);
      if (isBusy) {
        totalBusyNodes += 1;
      }
      const owner = node.userId;
      const ownerAuthorized =
        owner &&
        owner.status === "active" &&
        owner.isVerified === true &&
        ["node_participant", "both"].includes(owner.role);

      const targetCountry = (node.egressVerified && node.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
        ? node.egressCountryCode
        : (node.countryCode && node.countryCode !== 'UNKNOWN' ? node.countryCode : (node.countryName || node.region));
      if (ownerAuthorized && isAllocationEligible(node, targetCountry, now)) {
        totalEligibleNodes += 1;
      }
    } else {
      totalOfflineNodes += 1;
    }
  }

  const countryRegions = await getRegionAvailability([]);
  const countriesWithAvailableNodes = countryRegions.filter((c) => c.available).length;

  return {
    totalOnlineNodes,
    totalEligibleNodes,
    totalBusyNodes,
    totalOfflineNodes,
    countriesWithAvailableNodes,
    countries: countryRegions,
    lastRefreshedAt: new Date().toISOString(),
  };
};

export default {
  DEFAULT_CLIENT_REGIONS,
  getRegionAvailability,
  ensureRegionAvailable,
  getGlobalAvailabilitySummary,
  normalizeRegion,
};
