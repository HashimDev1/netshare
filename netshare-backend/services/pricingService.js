import TestingTask from "../models/TestingTask.js";
import PricingPolicy from "../models/PricingPolicy.js";
import config from "../config/env.js";
import {
  getRegionAvailability,
  normalizeRegion,
} from "./regionAvailabilityService.js";
import {
  fromSubunits,
  normalizeCredits,
  splitRevenueSubunits,
  toSubunits,
} from "./creditPrecision.js";

export const PRICING_VERSION = "rule-v1";

export const DEFAULT_SERVICE_BASE_CREDITS = Object.freeze({
  PUBLIC_DATA_FETCH: 8,
  performance_testing: 8,
  // Real-device page load on an opted-in Android node (performanceProfile 'pageload').
  performance_testing_pageload: 14,
  accessibility_testing: 9,
  localization_testing: 9,
  SSL_CERTIFICATE_CHECK: 6,
  BROWSER_PAGE_INSPECT: 12,
  INTELLIGENCE_DOCUMENT_FETCH: 10,
  ECOMMERCE_MONITOR: 10,
  REGIONAL_UPTIME_MONITOR: 8,
  CONTENT_CHANGE_MONITOR: 9,
  SSL_CERTIFICATE_MONITOR: 6,
});

export const PAGE_LOAD_PRICE_KEY = 'performance_testing_pageload';
export const PAGE_LOAD_DEFAULT_BANDWIDTH_MB = 3;

export const PRICING_CONFIG = Object.freeze({
  baseCreditsPerExecution: 8,
  serviceBaseCredits: DEFAULT_SERVICE_BASE_CREDITS,
  regionMultipliers: Object.freeze({
    pakistan: 1,
    india: 0.98,
    uae: 1.15,
    usa: 1.2,
    uk: 1.18,
  }),
  defaultRegionMultiplier: 1.1,
  bandwidthCreditsPerMB: 0.5,
  nodeRevenueSharePercent: config.billing.nodeRevenueSharePercent,
  platformRevenueSharePercent: config.billing.platformRevenueSharePercent,
  pkrPerCredit: config.billing.pkrPerCredit,
  limits: Object.freeze({
    minCreditsPerExecution: 1,
    maxCreditsPerExecution: 500,
    maxExecutionsPerTask: 100,
  }),
});

let cachedPolicy = null;
let cachedAtMs = 0;
const POLICY_CACHE_TTL_MS = 5000;

export const invalidatePricingPolicyCache = () => {
  cachedPolicy = null;
  cachedAtMs = 0;
};

export const DEFAULT_TOPUP_PACKAGES = Object.freeze([
  { credits: 100, bonusCredits: 0, label: 'Starter' },
  { credits: 500, bonusCredits: 0, label: 'Standard' },
  { credits: 1000, bonusCredits: 0, label: 'Growth' },
  { credits: 2500, bonusCredits: 0, label: 'Team' },
  { credits: 5000, bonusCredits: 0, label: 'Scale' },
  { credits: 10000, bonusCredits: 0, label: 'Enterprise' },
]);

const buildDefaultTopUpSettings = () => {
  const rate = Number(process.env.TOPUP_PKR_PER_CREDIT ?? config.billing.pkrPerCredit ?? 1);
  return {
    pkrPerPurchasedCredit: Number.isFinite(rate) && rate > 0 ? rate : 1,
    minTopUpCredits: 50,
    maxTopUpCredits: 100000,
    creditPackages: DEFAULT_TOPUP_PACKAGES.map((pkg) => ({ ...pkg })),
    safepayEnabled: true,
    manualTransferEnabled: true,
    fees: {
      safepayPercent: 0,
      safepayFixedPkr: 0,
      manualPercent: 0,
      manualFixedPkr: 0,
    },
    bankDestination: {
      bankName: String(process.env.MANUAL_BANK_NAME || '').trim(),
      accountTitle: String(process.env.MANUAL_BANK_ACCOUNT_TITLE || '').trim(),
      accountNumber: String(process.env.MANUAL_BANK_ACCOUNT_NUMBER || '').trim(),
      iban: String(process.env.MANUAL_BANK_IBAN || '').trim(),
      branchCode: String(process.env.MANUAL_BANK_BRANCH_CODE || '').trim(),
      instructions: String(process.env.MANUAL_BANK_INSTRUCTIONS || '').trim(),
    },
  };
};

export const buildDefaultPolicySnapshot = () => ({
  version: PRICING_VERSION,
  nodeRevenueSharePercent: config.billing.nodeRevenueSharePercent,
  platformRevenueSharePercent: config.billing.platformRevenueSharePercent,
  pkrPerCredit: config.billing.pkrPerCredit,
  serviceBaseCredits: { ...DEFAULT_SERVICE_BASE_CREDITS },
  regionMultipliers: { ...PRICING_CONFIG.regionMultipliers },
  defaultRegionMultiplier: PRICING_CONFIG.defaultRegionMultiplier,
  bandwidthCreditsPerMB: PRICING_CONFIG.bandwidthCreditsPerMB,
  limits: { ...PRICING_CONFIG.limits },
  topUpSettings: buildDefaultTopUpSettings(),
  isDefault: true,
});

export const getActivePricingPolicy = async ({ bypassCache = false } = {}) => {
  const now = Date.now();
  if (!bypassCache && cachedPolicy && now - cachedAtMs < POLICY_CACHE_TTL_MS) {
    return cachedPolicy;
  }
  try {
    const doc = await PricingPolicy.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    if (doc) {
      const defaults = buildDefaultPolicySnapshot();
      const docTopUp = doc.topUpSettings && typeof doc.topUpSettings === "object" ? doc.topUpSettings : {};
      const docBank = docTopUp.bankDestination && typeof docTopUp.bankDestination === "object" ? docTopUp.bankDestination : {};
      const docFees = docTopUp.fees && typeof docTopUp.fees === "object" ? docTopUp.fees : {};
      const mergedTopUpPackages = Array.isArray(docTopUp.creditPackages) && docTopUp.creditPackages.length > 0
        ? docTopUp.creditPackages
        : defaults.topUpSettings.creditPackages;
      const merged = {
        ...defaults,
        version: doc.version || PRICING_VERSION,
        nodeRevenueSharePercent: Number(doc.nodeRevenueSharePercent ?? defaults.nodeRevenueSharePercent),
        platformRevenueSharePercent: Number(doc.platformRevenueSharePercent ?? defaults.platformRevenueSharePercent),
        pkrPerCredit: Number(doc.pkrPerCredit ?? defaults.pkrPerCredit),
        serviceBaseCredits: {
          ...defaults.serviceBaseCredits,
          ...(doc.serviceBaseCredits && typeof doc.serviceBaseCredits === "object" ? doc.serviceBaseCredits : {}),
        },
        regionMultipliers: {
          ...defaults.regionMultipliers,
          ...(doc.regionMultipliers && typeof doc.regionMultipliers === "object" ? doc.regionMultipliers : {}),
        },
        defaultRegionMultiplier: Number(doc.defaultRegionMultiplier ?? defaults.defaultRegionMultiplier),
        bandwidthCreditsPerMB: Number(doc.bandwidthCreditsPerMB ?? defaults.bandwidthCreditsPerMB),
        limits: {
          ...defaults.limits,
          ...(doc.limits && typeof doc.limits === "object" ? doc.limits : {}),
        },
        topUpSettings: {
          pkrPerPurchasedCredit: Number(docTopUp.pkrPerPurchasedCredit ?? doc.pkrPerCredit ?? defaults.topUpSettings.pkrPerPurchasedCredit),
          minTopUpCredits: Number(docTopUp.minTopUpCredits ?? defaults.topUpSettings.minTopUpCredits),
          maxTopUpCredits: Number(docTopUp.maxTopUpCredits ?? defaults.topUpSettings.maxTopUpCredits),
          creditPackages: mergedTopUpPackages.map((pkg) => ({
            credits: Number(pkg.credits),
            bonusCredits: Number(pkg.bonusCredits || 0),
            label: String(pkg.label || ''),
          })),
          safepayEnabled: docTopUp.safepayEnabled !== undefined ? Boolean(docTopUp.safepayEnabled) : defaults.topUpSettings.safepayEnabled,
          manualTransferEnabled: docTopUp.manualTransferEnabled !== undefined ? Boolean(docTopUp.manualTransferEnabled) : defaults.topUpSettings.manualTransferEnabled,
          fees: {
            safepayPercent: Number(docFees.safepayPercent ?? defaults.topUpSettings.fees.safepayPercent),
            safepayFixedPkr: Number(docFees.safepayFixedPkr ?? defaults.topUpSettings.fees.safepayFixedPkr),
            manualPercent: Number(docFees.manualPercent ?? defaults.topUpSettings.fees.manualPercent),
            manualFixedPkr: Number(docFees.manualFixedPkr ?? defaults.topUpSettings.fees.manualFixedPkr),
          },
          bankDestination: {
            bankName: String(docBank.bankName ?? defaults.topUpSettings.bankDestination.bankName ?? '').trim(),
            accountTitle: String(docBank.accountTitle ?? defaults.topUpSettings.bankDestination.accountTitle ?? '').trim(),
            accountNumber: String(docBank.accountNumber ?? defaults.topUpSettings.bankDestination.accountNumber ?? '').trim(),
            iban: String(docBank.iban ?? defaults.topUpSettings.bankDestination.iban ?? '').trim(),
            branchCode: String(docBank.branchCode ?? defaults.topUpSettings.bankDestination.branchCode ?? '').trim(),
            instructions: String(docBank.instructions ?? defaults.topUpSettings.bankDestination.instructions ?? '').trim(),
          },
        },
        updatedAt: doc.updatedAt || doc.createdAt || null,
        changeNote: doc.changeNote || null,
        isDefault: false,
      };
      cachedPolicy = merged;
      cachedAtMs = now;
      return merged;
    }
  } catch {
    // Non-fatal fallback to default immutable policy when DB is not connected yet
  }
  return buildDefaultPolicySnapshot();
};

const round = (value, digits = 3) => Number(Number(value).toFixed(digits));
const clamp = (value, minimum, maximum) =>
  Math.min(maximum, Math.max(minimum, value));

export const calculatePrice = ({
  executionLimit,
  region,
  availability,
  activeDemand,
  serviceType = null,
  estimatedBandwidthMB = 0,
  executionMode = 'node',
  performanceProfile = null,
  policy = null,
}) => {
  const activePolicy = policy || buildDefaultPolicySnapshot();
  const maxExec = Number(activePolicy?.limits?.maxExecutionsPerTask || 100);
  const limit = Number(executionLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > maxExec) {
    throw new Error(`Execution limit must be an integer between 1 and ${maxExec}`);
  }

  const serviceBaseMap = activePolicy.serviceBaseCredits || DEFAULT_SERVICE_BASE_CREDITS;
  const modeKey = String(executionMode || 'node').trim().toLowerCase();
  const isPageLoad = String(serviceType || '').trim() === 'performance_testing' &&
    performanceProfile === 'pageload' && !['cloud', 'external'].includes(modeKey);
  const serviceKey = isPageLoad ? PAGE_LOAD_PRICE_KEY : (serviceType ? String(serviceType).trim() : "");
  const baseCreditsPerExecution = Number(
    (serviceKey && serviceBaseMap[serviceKey] !== undefined
      ? serviceBaseMap[serviceKey]
      // Policies saved before the page-load line existed fall back to its default, not the generic base.
      : (isPageLoad ? DEFAULT_SERVICE_BASE_CREDITS[PAGE_LOAD_PRICE_KEY]
        : activePolicy.baseCreditsPerExecution ?? PRICING_CONFIG.baseCreditsPerExecution))
  );

  const availableNodes = Number(availability?.eligibleNodes || 0);
  const availableSlots = Number(availability?.availableSlots || 0);
  const averageReliability = clamp(
    Number(availability?.averageReliability ?? 80),
    0,
    100
  );
  const averageLatencyMs = Math.max(
    0,
    Number(availability?.averageLatencyMs ?? 250)
  );

  const availabilityMultiplier =
    availableNodes === 0
      ? 1.5
      : availableNodes === 1
        ? 1.35
        : availableNodes <= 3
          ? 1.2
          : availableNodes <= 7
            ? 1.05
            : 0.95;

  const demandRatio =
    availableSlots > 0
      ? Number(activeDemand || 0) / availableSlots
      : Number(activeDemand || 0) + 1;
  const demandMultiplier = 1 + clamp(demandRatio * 0.25, 0, 0.5);

  // Better, more dependable nodes command a small, bounded quality premium.
  const latencyQuality = 1 - clamp(averageLatencyMs / 1000, 0, 1);
  const qualityMultiplier =
    0.9 + 0.1 * (averageReliability / 100) + 0.1 * latencyQuality;

  const regionMap = activePolicy.regionMultipliers || PRICING_CONFIG.regionMultipliers;
  const regionKey = normalizeRegion(region);
  const regionMultiplier = Number(
    regionMap[regionKey] ??
      activePolicy.defaultRegionMultiplier ??
      PRICING_CONFIG.defaultRegionMultiplier
  );

  // A full page load transfers the whole page (capped at 15 MiB on the device); unless the
  // caller has a better estimate, price it at a typical mobile page weight.
  const requestedBandwidthMB = Number(estimatedBandwidthMB) || 0;
  const safeEstBandwidthMB = Math.max(0, Math.min(50,
    isPageLoad ? Math.max(requestedBandwidthMB, PAGE_LOAD_DEFAULT_BANDWIDTH_MB) : requestedBandwidthMB));
  const bwRate = Math.max(0, Number(activePolicy.bandwidthCreditsPerMB ?? PRICING_CONFIG.bandwidthCreditsPerMB));
  const boundedBandwidthCredits = round(safeEstBandwidthMB * bwRate, 2);

  const minPerExec = Math.max(1, Number(activePolicy?.limits?.minCreditsPerExecution ?? 1));
  const maxPerExec = Math.max(minPerExec, Number(activePolicy?.limits?.maxCreditsPerExecution ?? 500));

  const rawPerExecution =
    baseCreditsPerExecution *
      availabilityMultiplier *
      demandMultiplier *
      qualityMultiplier *
      regionMultiplier +
    boundedBandwidthCredits;

  const perExecutionCredits = Math.ceil(clamp(rawPerExecution, minPerExec, maxPerExec));
  const totalCredits = Math.max(1, perExecutionCredits * limit);

  const normalizedMode = String(executionMode || 'node').trim().toLowerCase();
  const isNonNodeExecution = ['cloud', 'external'].includes(normalizedMode);
  const nodeSharePercent = isNonNodeExecution
    ? 0
    : Number(activePolicy.nodeRevenueSharePercent ?? config.billing.nodeRevenueSharePercent);
  const perExecSplit = splitRevenueSubunits(perExecutionCredits, nodeSharePercent);
  const totalSplit = {
    eligibleChargeSubunits: perExecSplit.eligibleChargeSubunits * limit,
    eligibleChargeCredits: fromSubunits(perExecSplit.eligibleChargeSubunits * limit),
    nodeRewardSubunits: perExecSplit.nodeRewardSubunits * limit,
    nodeRewardCredits: fromSubunits(perExecSplit.nodeRewardSubunits * limit),
    platformAllocationSubunits: perExecSplit.platformAllocationSubunits * limit,
    platformAllocationCredits: fromSubunits(perExecSplit.platformAllocationSubunits * limit),
    nodeRevenueSharePercent: perExecSplit.nodeRevenueSharePercent,
    platformRevenueSharePercent: perExecSplit.platformRevenueSharePercent,
  };

  return {
    version: activePolicy.version || PRICING_VERSION,
    currency: "credits",
    executionMode: normalizedMode,
    totalCredits,
    executionLimit: limit,
    perExecutionCredits: normalizeCredits(fromSubunits(toSubunits(totalCredits / limit))),
    formula:
      "ceil(base × availability × demand × quality × region + bandwidth) × executions",
    revenueAllocation: {
      nodeRevenueSharePercent: totalSplit.nodeRevenueSharePercent,
      platformRevenueSharePercent: totalSplit.platformRevenueSharePercent,
      eligibleExecutionCharge: totalSplit.eligibleChargeCredits,
      perExecutionNodeReward: perExecSplit.nodeRewardCredits,
      perExecutionPlatformAllocation: perExecSplit.platformAllocationCredits,
      totalNodeRewardPool: totalSplit.nodeRewardCredits,
      totalPlatformAllocation: totalSplit.platformAllocationCredits,
      pkrPerCredit: Number(activePolicy.pkrPerCredit ?? config.billing.pkrPerCredit),
      nonExecutionShareApplied: isNonNodeExecution,
    },
    factors: {
      serviceType: serviceKey || null,
      ...(isPageLoad ? { performanceProfile: 'pageload' } : {}),
      baseCreditsPerExecution,
      boundedBandwidthCredits,
      availabilityMultiplier: round(availabilityMultiplier),
      demandMultiplier: round(demandMultiplier),
      qualityMultiplier: round(qualityMultiplier),
      regionMultiplier: round(regionMultiplier),
      eligibleNodes: availableNodes,
      availableSlots,
      activeDemand: Number(activeDemand || 0),
      averageLatencyMs:
        availability?.averageLatencyMs === null ||
        availability?.averageReliability === undefined
          ? null
          : averageLatencyMs,
      averageReliability:
        availability?.averageReliability === null ||
        availability?.averageReliability === undefined
          ? null
          : averageReliability,
    },
  };
};

export const estimateTaskPrice = async ({
  targetRegion,
  executionLimit,
  serviceType = null,
  estimatedBandwidthMB = 0,
  executionMode = 'node',
  performanceProfile = null,
}) => {
  const [availabilityList, policy] = await Promise.all([
    getRegionAvailability([targetRegion]),
    getActivePricingPolicy(),
  ]);
  const [availability] = availabilityList;
  const escapedRegion = String(targetRegion).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const activeDemand = await TestingTask.countDocuments({
    targetRegion: { $regex: `^${escapedRegion}$`, $options: "i" },
    status: { $in: ["pending", "assigned", "running"] },
  });

  return {
    availability,
    quote: calculatePrice({
      executionLimit,
      region: targetRegion,
      availability,
      activeDemand,
      serviceType,
      estimatedBandwidthMB,
      executionMode,
      performanceProfile,
      policy,
    }),
  };
};

export default {
  calculatePrice,
  estimateTaskPrice,
  getActivePricingPolicy,
  invalidatePricingPolicyCache,
  buildDefaultPolicySnapshot,
  PRICING_CONFIG,
  PRICING_VERSION,
};
