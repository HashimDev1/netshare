import config from "../config/env.js";
import { fromSubunits, splitRevenueSubunits, toSubunits } from "./creditPrecision.js";

/**
 * Authoritative Node Reward & Platform Revenue Distribution Engine.
 *
 * Replaces the legacy bandwidth-only formula (MB * 1 * quality * region) with
 * policy-bound revenue sharing over verified billable execution charges.
 */

export const REGION_FACTORS = {
  "us-east": 1.2,
  "us-west": 1.2,
  "north america": 1.2,
  "united states": 1.2,
  canada: 1.2,
  europe: 1.15,
  "eu-central": 1.15,
  "united kingdom": 1.15,
  germany: 1.15,
  france: 1.15,
  netherlands: 1.15,
  "asia-pacific": 1.1,
  asia: 1.1,
  pakistan: 1.1,
  india: 1.1,
  singapore: 1.15,
  japan: 1.15,
  australia: 1.15,
  "united arab emirates": 1.15,
  uae: 1.15,
  latam: 1.05,
  africa: 1.05,
  global: 1.0,
};

export const getRegionFactor = (region) => {
  if (!region) return 1.0;
  const normalized = region.trim().toLowerCase();
  return REGION_FACTORS[normalized] || 1.0;
};

export const calculateQualityScore = ({
  reliabilityScore = 100,
  successRate = 100,
  latencyMs = 50,
}) => {
  const normReliability = Math.max(0, Math.min(100, reliabilityScore)) / 100;
  const normSuccess = Math.max(0, Math.min(100, successRate)) / 100;

  let latencyScore = 1.0;
  if (latencyMs <= 60) latencyScore = 1.05;
  else if (latencyMs <= 150) latencyScore = 1.0;
  else if (latencyMs <= 300) latencyScore = 0.9;
  else latencyScore = 0.75;

  const quality = 0.5 * normReliability + 0.3 * normSuccess + 0.2 * latencyScore;
  return parseFloat(Math.max(0.1, Math.min(1.5, quality)).toFixed(3));
};

/**
 * Resolves the authoritative revenue share configuration from a task's locked
 * pricingSnapshot (or active policy defaults when absent).
 */
export const resolveRevenuePolicyForTask = (task = {}, activePolicy = null) => {
  const snap = task?.pricingSnapshot && typeof task.pricingSnapshot === "object"
    ? task.pricingSnapshot
    : null;
  const alloc = snap?.revenueAllocation && typeof snap.revenueAllocation === "object"
    ? snap.revenueAllocation
    : null;

  const rawNodeShare =
    alloc?.nodeRevenueSharePercent ??
    snap?.nodeRevenueSharePercent ??
    activePolicy?.nodeRevenueSharePercent ??
    config.billing.nodeRevenueSharePercent;

  const nodeShare = Number(rawNodeShare);
  const safeNodeShare = Number.isFinite(nodeShare) && nodeShare >= 0 && nodeShare <= 100
    ? nodeShare
    : config.billing.nodeRevenueSharePercent;

  return {
    policyVersion: String(snap?.version || activePolicy?.version || "rule-v1"),
    nodeRevenueSharePercent: safeNodeShare,
    platformRevenueSharePercent: Number((100 - safeNodeShare).toFixed(2)),
  };
};

/**
 * Computes authoritative billable execution settlement using integer centicredit subunits.
 * Ensures clientCharge = nodeReward + platformAllocation and never uses unverified
 * node/client-submitted bandwidth to inflate payouts above the authorized budget.
 */
export const calculateExecutionSettlement = ({
  task = {},
  completedExecutions = 1,
  activePolicy = null,
  bandwidthUsedMB = 0,
}) => {
  const requestedExecutions = Math.max(1, Number(task?.executionLimit || 1));
  const verifiedCompleted = Math.max(
    0,
    Math.min(requestedExecutions, Math.trunc(Number(completedExecutions) || 0))
  );

  const authorizedTotalCredits = Math.max(
    0,
    Number(
      task?.regionalUptimeRunCost ??
        task?.contentChangeRunCost ??
        task?.ecommerceObservationCost ??
        task?.sslCertificateRunCost ??
        task?.intelligenceRunCost ??
        task?.estimatedCost ??
        task?.pricingSnapshot?.totalCredits ??
        0
    )
  );
  const authorizedTotalSubunits = toSubunits(authorizedTotalCredits);

  const perExecChargeSubunits = Math.floor(authorizedTotalSubunits / requestedExecutions);
  const remainderSubunits = authorizedTotalSubunits - perExecChargeSubunits * requestedExecutions;
  const eligibleChargeSubunits =
    verifiedCompleted === requestedExecutions
      ? authorizedTotalSubunits
      : perExecChargeSubunits * verifiedCompleted + (verifiedCompleted > 0 ? Math.min(remainderSubunits, verifiedCompleted) : 0);
  const cappedEligibleSubunits = Math.min(authorizedTotalSubunits, Math.max(0, eligibleChargeSubunits));
  const refundSubunits = Math.max(0, authorizedTotalSubunits - cappedEligibleSubunits);

  const policy = resolveRevenuePolicyForTask(task, activePolicy);
  const split = splitRevenueSubunits(fromSubunits(cappedEligibleSubunits), policy.nodeRevenueSharePercent);

  const perExecutionShares = [];
  let remainingEligibleSub = cappedEligibleSubunits;
  for (let i = 0; i < verifiedCompleted; i++) {
    const slotSub =
      i === verifiedCompleted - 1
        ? remainingEligibleSub
        : Math.min(remainingEligibleSub, Math.floor(cappedEligibleSubunits / verifiedCompleted));
    remainingEligibleSub -= slotSub;
    const slotSplit = splitRevenueSubunits(fromSubunits(slotSub), policy.nodeRevenueSharePercent);
    perExecutionShares.push({
      executionIndex: i + 1,
      eligibleChargeCredits: slotSplit.eligibleChargeCredits,
      eligibleChargeSubunits: slotSplit.eligibleChargeSubunits,
      nodeRewardCredits: slotSplit.nodeRewardCredits,
      nodeRewardSubunits: slotSplit.nodeRewardSubunits,
      platformAllocationCredits: slotSplit.platformAllocationCredits,
      platformAllocationSubunits: slotSplit.platformAllocationSubunits,
    });
  }

  return {
    authorizedQuoteCredits: fromSubunits(authorizedTotalSubunits),
    authorizedQuoteSubunits: authorizedTotalSubunits,
    requestedExecutions,
    completedExecutions: verifiedCompleted,
    eligibleChargeCredits: split.eligibleChargeCredits,
    eligibleChargeSubunits: split.eligibleChargeSubunits,
    nodeRewardCredits: split.nodeRewardCredits,
    nodeRewardSubunits: split.nodeRewardSubunits,
    platformAllocationCredits: split.platformAllocationCredits,
    platformAllocationSubunits: split.platformAllocationSubunits,
    refundCredits: fromSubunits(refundSubunits),
    refundSubunits,
    nodeRevenueSharePercent: policy.nodeRevenueSharePercent,
    platformRevenueSharePercent: policy.platformRevenueSharePercent,
    policyVersion: policy.policyVersion,
    perExecutionShares,
    verifiedBandwidthMB: Math.max(0, Number(bandwidthUsedMB) || 0),
  };
};

/**
 * Legacy-compatible wrapper delegating to the revenue-sharing settlement engine
 * when task/charge inputs are provided.
 */
export const calculateReward = ({
  task = null,
  eligibleChargeCredits = null,
  completedExecutions = 1,
  activePolicy = null,
  bandwidthUsedMB = 0,
  node = {},
  nodeQualityScore,
  targetRegion,
} = {}) => {
  const effectiveTask = task || {
    estimatedCost: Number(eligibleChargeCredits) > 0 ? Number(eligibleChargeCredits) : 12,
    executionLimit: 1,
    targetRegion: targetRegion || node?.region || "global",
  };
  const settlement = calculateExecutionSettlement({
    task: effectiveTask,
    completedExecutions,
    activePolicy,
    bandwidthUsedMB,
  });
  const qualityScore =
    typeof nodeQualityScore === "number"
      ? nodeQualityScore
      : calculateQualityScore({
          reliabilityScore: node.reliabilityScore ?? 100,
          successRate: node.successRate ?? 100,
          latencyMs: node.latencyMs ?? 50,
        });

  return {
    reward: settlement.nodeRewardCredits,
    platformAllocation: settlement.platformAllocationCredits,
    eligibleCharge: settlement.eligibleChargeCredits,
    settlement,
    breakdown: {
      eligibleChargeCredits: settlement.eligibleChargeCredits,
      nodeRewardCredits: settlement.nodeRewardCredits,
      platformAllocationCredits: settlement.platformAllocationCredits,
      nodeRevenueSharePercent: settlement.nodeRevenueSharePercent,
      platformRevenueSharePercent: settlement.platformRevenueSharePercent,
      policyVersion: settlement.policyVersion,
      bandwidthUsedMB: settlement.verifiedBandwidthMB,
      qualityScore,
      region: targetRegion || node.region || "global",
      formula: `${settlement.eligibleChargeCredits} credits × ${settlement.nodeRevenueSharePercent}% = ${settlement.nodeRewardCredits} node / ${settlement.platformAllocationCredits} platform`,
    },
  };
};

export default {
  calculateExecutionSettlement,
  resolveRevenuePolicyForTask,
  calculateReward,
  calculateQualityScore,
  getRegionFactor,
  REGION_FACTORS,
};
