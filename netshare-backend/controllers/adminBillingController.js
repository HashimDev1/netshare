import PricingPolicy from '../models/PricingPolicy.js';
import ExecutionSettlement from '../models/ExecutionSettlement.js';
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import Wallet from '../models/Wallet.js';
import AdminLog from '../models/AdminLog.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import {
  getActivePricingPolicy,
  invalidatePricingPolicyCache,
} from '../services/pricingService.js';
import {
  auditUnderpaidHistoricalRewards,
  applyHistoricalRewardReconciliation,
} from '../services/reconciliationService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { fromSubunits, normalizeCredits, toSubunits } from '../services/creditPrecision.js';

const badReq = (message) => Object.assign(new Error(message), { status: 400 });

const parseDateRange = (query = {}) => {
  const fromRaw = query.from ? String(query.from).trim() : '';
  const toRaw = query.to ? String(query.to).trim() : '';
  const now = new Date();
  const endDate = toRaw
    ? new Date(`${toRaw}T00:00:00.000Z`)
    : new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(endDate.getTime())) throw badReq('Invalid to date (expected YYYY-MM-DD)');
  const startDate = fromRaw
    ? new Date(`${fromRaw}T00:00:00.000Z`)
    : new Date(endDate.getTime() - 29 * 86400_000);
  if (Number.isNaN(startDate.getTime())) throw badReq('Invalid from date (expected YYYY-MM-DD)');
  const exclusiveEnd = new Date(endDate.getTime() + 86400_000);
  if (startDate > endDate || exclusiveEnd - startDate > 366 * 86400_000) {
    throw badReq('Date range must be ordered and no more than 366 days');
  }
  return {
    startDate,
    exclusiveEnd,
    from: startDate.toISOString().slice(0, 10),
    to: endDate.toISOString().slice(0, 10),
  };
};

export const getAdminPricingPolicy = async (_req, res) => {
  try {
    const [activePolicy, history] = await Promise.all([
      getActivePricingPolicy({ bypassCache: true }),
      PricingPolicy.find()
        .populate('updatedBy', 'name email')
        .sort({ createdAt: -1 })
        .limit(25)
        .lean(),
    ]);
    return res.json({ activePolicy, history });
  } catch (error) {
    return res.status(500).json({ message: 'Failed to load pricing policy', error: error.message });
  }
};

export const updateAdminPricingPolicy = async (req, res) => {
  try {
    const {
      nodeRevenueSharePercent,
      platformRevenueSharePercent,
      pkrPerCredit,
      serviceBaseCredits,
      regionMultipliers,
      defaultRegionMultiplier,
      bandwidthCreditsPerMB,
      limits,
      topUpSettings,
      changeNote,
      confirmChange,
    } = req.body || {};

    if (confirmChange !== true) {
      return res.status(400).json({ message: 'Explicit confirmation (confirmChange: true) is required to publish a pricing policy' });
    }
    const cleanNote = typeof changeNote === 'string' ? changeNote.trim() : '';
    if (cleanNote.length < 5 || cleanNote.length > 500) {
      return res.status(400).json({ message: 'Change note between 5 and 500 characters is required for audit logging' });
    }

    const nodeShare = Number(nodeRevenueSharePercent);
    const platformShare = Number(platformRevenueSharePercent);
    if (
      !Number.isFinite(nodeShare) ||
      !Number.isFinite(platformShare) ||
      nodeShare < 0 ||
      nodeShare > 100 ||
      platformShare < 0 ||
      platformShare > 100 ||
      Math.abs(nodeShare + platformShare - 100) > 0.001
    ) {
      return res.status(400).json({ message: 'Node and platform revenue shares must be non-negative percentages totaling 100%' });
    }

    const current = await getActivePricingPolicy({ bypassCache: true });

    const rate = pkrPerCredit === undefined ? current.pkrPerCredit : Number(pkrPerCredit);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 10000) {
      return res.status(400).json({ message: 'PKR conversion rate per credit must be between 0.01 and 10,000' });
    }

    const bwRate = bandwidthCreditsPerMB === undefined ? current.bandwidthCreditsPerMB : Number(bandwidthCreditsPerMB);
    if (!Number.isFinite(bwRate) || bwRate < 0 || bwRate > 100) {
      return res.status(400).json({ message: 'Bandwidth credits per MB must be between 0 and 100' });
    }

    const defRegionMult = defaultRegionMultiplier === undefined ? current.defaultRegionMultiplier : Number(defaultRegionMultiplier);
    if (!Number.isFinite(defRegionMult) || defRegionMult < 0.1 || defRegionMult > 10) {
      return res.status(400).json({ message: 'Default region multiplier must be between 0.1 and 10' });
    }

    const mergedBaseCredits = { ...current.serviceBaseCredits };
    if (serviceBaseCredits !== undefined) {
      if (!serviceBaseCredits || typeof serviceBaseCredits !== 'object' || Array.isArray(serviceBaseCredits)) {
        return res.status(400).json({ message: 'Invalid serviceBaseCredits map' });
      }
      for (const [k, v] of Object.entries(serviceBaseCredits)) {
        const num = Number(v);
        if (!Number.isFinite(num) || num < 0 || num > 500) {
          return res.status(400).json({ message: `Invalid base pricing for ${k}: must be 0–500` });
        }
        mergedBaseCredits[k] = num;
      }
    }

    const mergedRegionMultipliers = { ...current.regionMultipliers };
    if (regionMultipliers !== undefined) {
      if (!regionMultipliers || typeof regionMultipliers !== 'object' || Array.isArray(regionMultipliers)) {
        return res.status(400).json({ message: 'Invalid regionMultipliers map' });
      }
      for (const [k, v] of Object.entries(regionMultipliers)) {
        const num = Number(v);
        if (!Number.isFinite(num) || num < 0.1 || num > 10) {
          return res.status(400).json({ message: `Invalid region multiplier for ${k}: must be 0.1–10` });
        }
        mergedRegionMultipliers[String(k).trim().toLowerCase()] = num;
      }
    }

    const nextLimits = { ...current.limits };
    if (limits && typeof limits === 'object') {
      if (limits.minCreditsPerExecution !== undefined) {
        const minC = Number(limits.minCreditsPerExecution);
        if (!Number.isFinite(minC) || minC < 1) return res.status(400).json({ message: 'Minimum credits per execution must be >= 1' });
        nextLimits.minCreditsPerExecution = minC;
      }
      if (limits.maxCreditsPerExecution !== undefined) {
        const maxC = Number(limits.maxCreditsPerExecution);
        if (!Number.isFinite(maxC) || maxC < nextLimits.minCreditsPerExecution || maxC > 5000) {
          return res.status(400).json({ message: 'Maximum credits per execution must be >= minimum and <= 5000' });
        }
        nextLimits.maxCreditsPerExecution = maxC;
      }
      if (limits.maxExecutionsPerTask !== undefined) {
        const maxE = Number(limits.maxExecutionsPerTask);
        if (!Number.isInteger(maxE) || maxE < 1 || maxE > 100) {
          return res.status(400).json({ message: 'Max executions per task must be an integer between 1 and 100' });
        }
        nextLimits.maxExecutionsPerTask = maxE;
      }
    }

    const currentTopUp = current.topUpSettings || {};
    const mergedTopUpSettings = {
      pkrPerPurchasedCredit: Number(currentTopUp.pkrPerPurchasedCredit ?? rate),
      minTopUpCredits: Number(currentTopUp.minTopUpCredits ?? 50),
      maxTopUpCredits: Number(currentTopUp.maxTopUpCredits ?? 100000),
      creditPackages: Array.isArray(currentTopUp.creditPackages) ? [...currentTopUp.creditPackages] : [],
      safepayEnabled: currentTopUp.safepayEnabled !== undefined ? Boolean(currentTopUp.safepayEnabled) : true,
      manualTransferEnabled: currentTopUp.manualTransferEnabled !== undefined ? Boolean(currentTopUp.manualTransferEnabled) : true,
      fees: { ...(currentTopUp.fees || { safepayPercent: 0, safepayFixedPkr: 0, manualPercent: 0, manualFixedPkr: 0 }) },
      bankDestination: { ...(currentTopUp.bankDestination || {}) },
    };

    if (topUpSettings !== undefined) {
      if (!topUpSettings || typeof topUpSettings !== 'object' || Array.isArray(topUpSettings)) {
        return res.status(400).json({ message: 'Invalid topUpSettings object' });
      }
      if (topUpSettings.pkrPerPurchasedCredit !== undefined) {
        const purRate = Number(topUpSettings.pkrPerPurchasedCredit);
        if (!Number.isFinite(purRate) || purRate <= 0 || purRate > 10000) {
          return res.status(400).json({ message: 'Credit purchase PKR rate must be between 0.01 and 10,000' });
        }
        mergedTopUpSettings.pkrPerPurchasedCredit = purRate;
      }
      if (topUpSettings.minTopUpCredits !== undefined) {
        const minT = Number(topUpSettings.minTopUpCredits);
        if (!Number.isInteger(minT) || minT < 1 || minT > 100000) {
          return res.status(400).json({ message: 'Minimum top-up credits must be an integer between 1 and 100,000' });
        }
        mergedTopUpSettings.minTopUpCredits = minT;
      }
      if (topUpSettings.maxTopUpCredits !== undefined) {
        const maxT = Number(topUpSettings.maxTopUpCredits);
        if (!Number.isInteger(maxT) || maxT < mergedTopUpSettings.minTopUpCredits || maxT > 1000000) {
          return res.status(400).json({ message: 'Maximum top-up credits must be >= minimum and <= 1,000,000' });
        }
        mergedTopUpSettings.maxTopUpCredits = maxT;
      }
      if (topUpSettings.creditPackages !== undefined) {
        if (!Array.isArray(topUpSettings.creditPackages) || topUpSettings.creditPackages.length === 0 || topUpSettings.creditPackages.length > 12) {
          return res.status(400).json({ message: 'Credit packages must be a list of 1 to 12 tiers' });
        }
        mergedTopUpSettings.creditPackages = topUpSettings.creditPackages.map((pkg) => {
          const credits = Number(pkg?.credits);
          const bonusCredits = Number(pkg?.bonusCredits || 0);
          if (!Number.isInteger(credits) || credits < 1 || !Number.isFinite(bonusCredits) || bonusCredits < 0) {
            throw Object.assign(new Error('Each credit package must specify valid whole credits and non-negative bonus'), { status: 400 });
          }
          return {
            credits,
            bonusCredits,
            label: String(pkg?.label || '').trim().slice(0, 40),
          };
        });
      }
      if (topUpSettings.safepayEnabled !== undefined) {
        mergedTopUpSettings.safepayEnabled = Boolean(topUpSettings.safepayEnabled);
      }
      if (topUpSettings.manualTransferEnabled !== undefined) {
        mergedTopUpSettings.manualTransferEnabled = Boolean(topUpSettings.manualTransferEnabled);
      }
      if (topUpSettings.fees && typeof topUpSettings.fees === 'object') {
        for (const k of ['safepayPercent', 'safepayFixedPkr', 'manualPercent', 'manualFixedPkr']) {
          if (topUpSettings.fees[k] !== undefined) {
            const val = Number(topUpSettings.fees[k]);
            if (!Number.isFinite(val) || val < 0 || (k.endsWith('Percent') && val > 50)) {
              return res.status(400).json({ message: `Invalid fee value for ${k}` });
            }
            mergedTopUpSettings.fees[k] = val;
          }
        }
      }
      if (topUpSettings.bankDestination && typeof topUpSettings.bankDestination === 'object') {
        for (const [k, maxLen] of [['bankName', 120], ['accountTitle', 120], ['accountNumber', 64], ['iban', 64], ['branchCode', 32], ['instructions', 500]]) {
          if (topUpSettings.bankDestination[k] !== undefined) {
            mergedTopUpSettings.bankDestination[k] = String(topUpSettings.bankDestination[k] || '').trim().slice(0, maxLen);
          }
        }
      }
    }

    const existingCount = await PricingPolicy.countDocuments();
    const nextVersion = `rule-v${existingCount + 2}`;

    const created = await runTransaction(async (session) => {
      await PricingPolicy.updateMany({ isActive: true }, { $set: { isActive: false } }, { session });
      const [doc] = await PricingPolicy.create(
        [
          {
            version: nextVersion,
            isActive: true,
            nodeRevenueSharePercent: Number(nodeShare.toFixed(2)),
            platformRevenueSharePercent: Number(platformShare.toFixed(2)),
            pkrPerCredit: rate,
            serviceBaseCredits: mergedBaseCredits,
            regionMultipliers: mergedRegionMultipliers,
            defaultRegionMultiplier: defRegionMult,
            bandwidthCreditsPerMB: bwRate,
            limits: nextLimits,
            topUpSettings: mergedTopUpSettings,
            changeNote: cleanNote,
            updatedBy: req.user._id,
          },
        ],
        { session }
      );
      await AdminLog.create(
        [
          {
            adminId: req.user._id,
            action: 'PRICING_POLICY_UPDATED',
            targetType: 'system',
            targetId: doc._id,
            details: `Published ${nextVersion} (Node ${doc.nodeRevenueSharePercent}% / Platform ${doc.platformRevenueSharePercent}%): ${cleanNote}`,
          },
        ],
        { session }
      );
      return doc;
    });

    invalidatePricingPolicyCache();
    const activePolicy = await getActivePricingPolicy({ bypassCache: true });

    return res.status(201).json({
      message: `Published pricing policy ${created.version}`,
      policy: created,
      activePolicy,
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.message || 'Failed to update pricing policy',
    });
  }
};

export const getAdminFinancialReport = async (req, res) => {
  try {
    const range = parseDateRange(req.query);
    const serviceFilter =
      typeof req.query?.serviceType === 'string' && req.query.serviceType.trim() && req.query.serviceType !== 'all'
        ? req.query.serviceType.trim()
        : null;

    const settleMatch = {
      settlementStatus: 'settled',
      settlementKind: { $in: ['task_execution', 'monitor_run'] },
      settledAt: { $gte: range.startDate, $lt: range.exclusiveEnd },
      ...(serviceFilter ? { serviceType: serviceFilter } : {}),
    };

    const txDateMatch = {
      status: 'completed',
      currency: { $ne: 'PKR' },
      createdAt: { $gte: range.startDate, $lt: range.exclusiveEnd },
    };

    const taskReservationMatch = {
      status: { $in: ['pending', 'assigned', 'running'] },
      ...(serviceFilter ? { serviceType: serviceFilter } : {}),
    };

    const [
      activePolicy,
      settlementAgg,
      byServiceAgg,
      reconciliationAgg,
      refundAgg,
      activeTaskReservations,
      walletSnapshotAgg,
      uptimeMonitors,
      contentMonitors,
      ecommerceMonitors,
      sslMonitors,
    ] = await Promise.all([
      getActivePricingPolicy(),
      ExecutionSettlement.aggregate([
        { $match: settleMatch },
        {
          $group: {
            _id: null,
            settlementsCount: { $sum: 1 },
            eligibleChargeSubunits: { $sum: '$eligibleExecutionChargeSubunits' },
            nodeRewardSubunits: { $sum: '$nodeRewardSubunits' },
            platformAllocationSubunits: { $sum: '$platformAllocationSubunits' },
          },
        },
      ]),
      ExecutionSettlement.aggregate([
        { $match: settleMatch },
        {
          $group: {
            _id: '$serviceType',
            executionsCount: { $sum: 1 },
            eligibleChargeSubunits: { $sum: '$eligibleExecutionChargeSubunits' },
            nodeRewardSubunits: { $sum: '$nodeRewardSubunits' },
            platformAllocationSubunits: { $sum: '$platformAllocationSubunits' },
          },
        },
        { $sort: { eligibleChargeSubunits: -1 } },
      ]),
      CreditTransaction.aggregate([
        { $match: { ...txDateMatch, category: 'reconciliation_adjustment' } },
        { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$amount' } } },
      ]),
      CreditTransaction.aggregate([
        { $match: { ...txDateMatch, category: 'refund' } },
        { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$amount' } } },
      ]),
      TestingTask.aggregate([
        { $match: taskReservationMatch },
        {
          $group: {
            _id: null,
            pendingCount: { $sum: 1 },
            reservedCredits: { $sum: '$estimatedCost' },
          },
        },
      ]),
      Wallet.aggregate([
        {
          $group: {
            _id: null,
            totalBalance: { $sum: '$balance' },
            withdrawableNodeEarnings: { $sum: '$withdrawableCredits' },
          },
        },
      ]),
      RegionalUptimeMonitor.aggregate([
        { $match: { status: { $in: ['active', 'paused'] } } },
        { $group: { _id: null, available: { $sum: '$availableCredits' }, inFlight: { $sum: '$inFlightCredits' } } },
      ]),
      ContentChangeMonitor.aggregate([
        { $match: { status: { $in: ['active', 'paused'] } } },
        { $group: { _id: null, available: { $sum: '$availableCredits' }, inFlight: { $sum: '$inFlightCredits' } } },
      ]),
      EcommerceMonitor.aggregate([
        { $match: { status: { $in: ['active', 'paused'] } } },
        { $group: { _id: null, available: { $sum: '$availableCredits' }, inFlight: { $sum: '$inFlightCredits' } } },
      ]),
      SslCertificateMonitor.aggregate([
        { $match: { status: { $in: ['active', 'paused'] } } },
        { $group: { _id: null, available: { $sum: '$availableCredits' }, inFlight: { $sum: '$inFlightCredits' } } },
      ]),
    ]);

    const sRow = settlementAgg[0] || {};
    const totalEligibleExecutionCharges = fromSubunits(sRow.eligibleChargeSubunits || 0);
    const totalNodeRewards = fromSubunits(sRow.nodeRewardSubunits || 0);
    const totalPlatformAllocations = fromSubunits(sRow.platformAllocationSubunits || 0);
    const refundedCredits = normalizeCredits(refundAgg[0]?.amount || 0);
    const reconciliationCredits = normalizeCredits(reconciliationAgg[0]?.amount || 0);
    const monitorReserved =
      (uptimeMonitors[0]?.available || 0) +
      (uptimeMonitors[0]?.inFlight || 0) +
      (contentMonitors[0]?.available || 0) +
      (contentMonitors[0]?.inFlight || 0) +
      (ecommerceMonitors[0]?.available || 0) +
      (ecommerceMonitors[0]?.inFlight || 0) +
      (sslMonitors[0]?.available || 0) +
      (sslMonitors[0]?.inFlight || 0);
    const outstandingTaskReservations = normalizeCredits(activeTaskReservations[0]?.reservedCredits || 0);
    const withdrawableNodeEarnings = normalizeCredits(walletSnapshotAgg[0]?.withdrawableNodeEarnings || 0);
    const pkrPerCredit = Number(activePolicy.pkrPerCredit || 1);

    return res.json({
      period: { from: range.from, to: range.to, serviceType: serviceFilter || 'all', timezone: 'UTC' },
      activePolicyVersion: activePolicy.version,
      pkrPerCredit,
      ledgerNote: 'Totals reflect settled credit ledger allocations only. Credit allocations are not realized PKR cash profit.',
      totals: {
        settlementsCount: sRow.settlementsCount || 0,
        totalEligibleExecutionCharges,
        totalNodeRewards,
        totalPlatformAllocations,
        reconciliationAdjustments: reconciliationCredits,
        refundedCredits,
        outstandingReservations: normalizeCredits(outstandingTaskReservations + monitorReserved),
        outstandingTaskReservations,
        outstandingMonitorReservations: normalizeCredits(monitorReserved),
        pendingSettlements: activeTaskReservations[0]?.pendingCount || 0,
        withdrawableNodeEarnings,
      },
      estimatedPkrEquivalents: {
        withdrawableNodeEarningsPkr: normalizeCredits(withdrawableNodeEarnings * pkrPerCredit),
        note: 'Estimated PKR equivalent at configured conversion rate; withdrawable payouts require manual approval.',
      },
      byService: byServiceAgg.map((row) => ({
        serviceType: row._id,
        executionsCount: row.executionsCount,
        eligibleCharges: fromSubunits(row.eligibleChargeSubunits),
        nodeRewards: fromSubunits(row.nodeRewardSubunits),
        platformAllocations: fromSubunits(row.platformAllocationSubunits),
      })),
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.message || 'Failed to build admin financial report',
    });
  }
};

export const getAdminReconciliationDryRun = async (req, res) => {
  try {
    const taskIds = typeof req.query?.taskIds === 'string' && req.query.taskIds.trim()
      ? req.query.taskIds.split(',').map((s) => s.trim()).filter(Boolean)
      : null;
    const report = await auditUnderpaidHistoricalRewards({
      targetTaskIds: taskIds,
      maxPaidShareThresholdPercent: req.query?.maxSharePercent ? Number(req.query.maxSharePercent) : 50,
    });
    return res.json(report);
  } catch (error) {
    return res.status(500).json({ message: 'Reconciliation dry-run failed', error: error.message });
  }
};

export const applyAdminReconciliation = async (req, res) => {
  try {
    const { taskIds, reason, confirmApply, targetRevenueSharePercent } = req.body || {};
    const result = await applyHistoricalRewardReconciliation({
      adminId: req.user._id,
      targetTaskIds: taskIds,
      reason,
      confirmApply: confirmApply === true,
      ...(targetRevenueSharePercent !== undefined ? { targetRevenueSharePercent: Number(targetRevenueSharePercent) } : {}),
    });
    return res.json(result);
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.message || 'Failed to apply historical reward reconciliation',
    });
  }
};

export default {
  getAdminPricingPolicy,
  updateAdminPricingPolicy,
  getAdminFinancialReport,
  getAdminReconciliationDryRun,
  applyAdminReconciliation,
};
