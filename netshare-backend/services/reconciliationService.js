import mongoose from 'mongoose';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import CreditTransaction from '../models/CreditTransaction.js';
import ExecutionSettlement from '../models/ExecutionSettlement.js';
import Wallet from '../models/Wallet.js';
import AdminLog from '../models/AdminLog.js';
import { addCredits } from './walletService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { fromSubunits, splitRevenueSubunits, toSubunits } from './creditPrecision.js';
import config from '../config/env.js';

/**
 * Audits historical settled task rewards without modifying any ledger rows.
 * Identifies tasks where the participant received materially below fair share
 * (including legacy 1-credit bandwidth-only payouts on 12-credit client charges).
 */
export const auditUnderpaidHistoricalRewards = async ({
  targetTaskIds = null,
  maxPaidSharePercent = 50,
  targetRevenueSharePercent = config.billing.nodeRevenueSharePercent,
  limit = 200,
} = {}) => {
  const safeThreshold = Math.min(99, Math.max(1, Number(maxPaidSharePercent) || 50));
  const safeTargetShare = Math.min(100, Math.max(1, Number(targetRevenueSharePercent) || 70));

  const taskFilter = {
    status: 'settled',
    estimatedCost: { $gt: 0 },
  };
  if (Array.isArray(targetTaskIds) && targetTaskIds.length > 0) {
    taskFilter._id = {
      $in: targetTaskIds
        .filter((id) => mongoose.isValidObjectId(id))
        .map((id) => new mongoose.Types.ObjectId(id)),
    };
  }

  const tasks = await TestingTask.find(taskFilter)
    .sort({ createdAt: -1 })
    .limit(Math.min(500, Math.max(1, Number(limit) || 200)))
    .lean();

  if (tasks.length === 0) {
    return {
      mode: 'dry_run',
      generatedAt: new Date().toISOString(),
      targetRevenueSharePercent: safeTargetShare,
      maxPaidShareThresholdPercent: safeThreshold,
      auditedTasksCount: 0,
      underpaidCount: 0,
      totalProposedAdjustmentCredits: 0,
      items: [],
    };
  }

  const taskIds = tasks.map((t) => t._id);
  const [results, rewardTxs, reconciliationTxs] = await Promise.all([
    TaskResult.find({ taskId: { $in: taskIds } })
      .select('taskId nodeId nodeUserId statusCode latencyMs observedExitCountry')
      .lean(),
    CreditTransaction.find({
      taskId: { $in: taskIds },
      type: 'credit',
      category: { $in: ['node_reward', 'other'] },
      idempotencyKey: /^task-reward:/,
    })
      .select('taskId userId amount balanceBefore balanceAfter idempotencyKey createdAt')
      .lean(),
    CreditTransaction.find({
      taskId: { $in: taskIds },
      category: 'reconciliation_adjustment',
    })
      .select('taskId amount idempotencyKey createdAt')
      .lean(),
  ]);

  const resultByTask = new Map(results.map((r) => [String(r.taskId), r]));
  const rewardByTask = new Map();
  for (const tx of rewardTxs) {
    const key = String(tx.taskId);
    rewardByTask.set(key, (rewardByTask.get(key) || 0) + Number(tx.amount || 0));
  }
  const rewardUserByTask = new Map(rewardTxs.map((tx) => [String(tx.taskId), String(tx.userId)]));
  const reconciledByTask = new Map();
  for (const rtx of reconciliationTxs) {
    const key = String(rtx.taskId);
    reconciledByTask.set(key, (reconciledByTask.get(key) || 0) + Number(rtx.amount || 0));
  }

  const affectedUserIds = [
    ...new Set(
      [...results.map((r) => String(r.nodeUserId)), ...rewardUserByTask.values()].filter((id) =>
        mongoose.isValidObjectId(id)
      )
    ),
  ];
  const wallets = await Wallet.find({ userId: { $in: affectedUserIds } })
    .select('_id userId balance withdrawableCredits')
    .lean();
  const walletByUser = new Map(wallets.map((w) => [String(w.userId), w]));

  const items = [];
  let totalProposedAdjustmentSubunits = 0;

  for (const task of tasks) {
    const key = String(task._id);
    const res = resultByTask.get(key);
    const originalCharge = Number(
      task.regionalUptimeRunCost ??
        task.contentChangeRunCost ??
        task.ecommerceObservationCost ??
        task.sslCertificateRunCost ??
        task.intelligenceRunCost ??
        task.estimatedCost ??
        0
    );
    const originalPaid = Number(rewardByTask.get(key) ?? 0);
    if (originalCharge <= 0) continue;

    const paidSharePct = Number(((originalPaid / originalCharge) * 100).toFixed(2));
    if (paidSharePct >= safeThreshold) continue;

    const nodeUserId = rewardUserByTask.get(key) || (res?.nodeUserId ? String(res.nodeUserId) : null);
    if (!nodeUserId) continue;
    const isSelfFunded = String(nodeUserId) === String(task.clientId);

    const split = splitRevenueSubunits(originalCharge, safeTargetShare);
    const alreadyReconciledAmount = Number(reconciledByTask.get(key) || 0);
    const originalPaidSub = toSubunits(originalPaid);
    const alreadyReconciledSub = toSubunits(alreadyReconciledAmount);
    const proposedAdjustmentSub = Math.max(0, split.nodeRewardSubunits - originalPaidSub - alreadyReconciledSub);
    const wallet = walletByUser.get(nodeUserId) || null;

    if (proposedAdjustmentSub > 0) {
      totalProposedAdjustmentSubunits += proposedAdjustmentSub;
    }

    items.push({
      taskId: key,
      serviceType: task.serviceType,
      targetUrl: task.targetUrl,
      completedAt: task.updatedAt || task.createdAt,
      originalClientCharge: originalCharge,
      originalNodeReward: originalPaid,
      originalPaidSharePercent: paidSharePct,
      originalPolicyVersion: task.pricingSnapshot?.version || 'rule-v1 (legacy bandwidth-only)',
      proposedCorrectedNodeReward: split.nodeRewardCredits,
      alreadyReconciledCredits: alreadyReconciledAmount,
      proposedAdjustment: fromSubunits(proposedAdjustmentSub),
      alreadyReconciled: proposedAdjustmentSub === 0 && alreadyReconciledSub > 0,
      fundingSource: 'platform_reconciliation_reserve',
      affectedUserId: nodeUserId,
      affectedWalletId: wallet ? String(wallet._id) : null,
      selfFunded: isSelfFunded,
      requiresExplicitAuthorization: true,
    });
  }

  return {
    mode: 'dry_run',
    generatedAt: new Date().toISOString(),
    targetRevenueSharePercent: safeTargetShare,
    maxPaidShareThresholdPercent: safeThreshold,
    auditedTasksCount: tasks.length,
    underpaidCount: items.length,
    totalProposedAdjustmentCredits: fromSubunits(totalProposedAdjustmentSubunits),
    note: 'Dry-run only. Historical transactions are preserved unmodified; any compensation requires explicit admin authorization and uses separate compensating ledger entries without recharging customers.',
    items,
  };
};

/**
 * Applies idempotent compensating ledger entries for explicitly selected underpaid
 * historical tasks. Never mutates original transactions or recharges clients.
 */
export const applyHistoricalRewardReconciliation = async ({
  adminId,
  targetTaskIds = [],
  reason = '',
  confirmApply = false,
  targetRevenueSharePercent = config.billing.nodeRevenueSharePercent,
} = {}) => {
  if (confirmApply !== true) {
    throw Object.assign(new Error('Explicit confirmApply: true authorization is required'), { status: 400 });
  }
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (cleanReason.length < 5) {
    throw Object.assign(new Error('Authorization reason (min 5 characters) is required'), { status: 400 });
  }
  if (!Array.isArray(targetTaskIds) || targetTaskIds.length === 0) {
    throw Object.assign(new Error('At least one target taskId must be specified'), { status: 400 });
  }

  const dryRun = await auditUnderpaidHistoricalRewards({
    targetTaskIds,
    targetRevenueSharePercent,
    limit: targetTaskIds.length,
  });

  const applied = [];
  const skipped = [];

  for (const item of dryRun.items) {
    if (item.proposedAdjustment <= 0 || item.alreadyReconciled) {
      skipped.push({ taskId: item.taskId, reason: 'No adjustment remaining' });
      continue;
    }
    const idempotencyKey = `reconciliation:${item.taskId}`;
    const outcome = await runTransaction(async (session) => {
      if (await CreditTransaction.exists({ idempotencyKey }).session(session)) {
        return { skipped: true };
      }
      const withdrawable = !item.selfFunded;
      await addCredits({
        userId: item.affectedUserId,
        taskId: new mongoose.Types.ObjectId(item.taskId),
        category: 'reconciliation_adjustment',
        amount: item.proposedAdjustment,
        description: `Authorized historical reward compensation (${item.originalNodeReward} -> ${item.proposedCorrectedNodeReward} cr) for task ${item.taskId}: ${cleanReason}`,
        idempotencyKey,
        withdrawable,
        metadata: {
          fundingSource: item.fundingSource,
          originalNodeReward: item.originalNodeReward,
          proposedCorrectedNodeReward: item.proposedCorrectedNodeReward,
          reason: cleanReason,
          authorizedBy: String(adminId),
        },
        session,
      });
      const tx = await CreditTransaction.findOne({ idempotencyKey }).select('_id').session(session);
      const resultDoc = await TaskResult.findOne({ taskId: item.taskId }).select('nodeId _id').session(session);
      if (resultDoc?.nodeId) {
        const settleKey = `settlement:reconciliation:${item.taskId}`;
        if (!(await ExecutionSettlement.exists({ idempotencyKey: settleKey }).session(session))) {
          const adjSub = toSubunits(item.proposedAdjustment);
          await ExecutionSettlement.create([{
            taskId: new mongoose.Types.ObjectId(item.taskId),
            executionId: `reconciliation:${item.taskId}`,
            executionIndex: 1,
            clientId: new mongoose.Types.ObjectId(item.affectedUserId),
            nodeUserId: new mongoose.Types.ObjectId(item.affectedUserId),
            nodeId: resultDoc.nodeId,
            taskResultId: resultDoc._id,
            rewardTransactionId: tx?._id || null,
            serviceType: item.serviceType,
            targetRegion: '',
            observedExitCountry: 'Historical',
            originalQuoteCredits: item.originalClientCharge,
            eligibleExecutionChargeCredits: 0,
            clientDebitCredits: 0,
            nodeRewardCredits: item.proposedAdjustment,
            platformAllocationCredits: 0,
            eligibleExecutionChargeSubunits: 0,
            nodeRewardSubunits: adjSub,
            platformAllocationSubunits: 0,
            nodeRevenueSharePercent: targetRevenueSharePercent,
            platformRevenueSharePercent: Number((100 - targetRevenueSharePercent).toFixed(2)),
            policyVersion: `reconciliation-${targetRevenueSharePercent}`,
            settlementKind: 'reconciliation_adjustment',
            settlementStatus: 'settled',
            withdrawable,
            selfFunded: item.selfFunded,
            settledAt: new Date(),
            idempotencyKey: settleKey,
          }], { session });
        }
      }
      await AdminLog.create([{
        adminId,
        action: 'REWARD_RECONCILIATION_APPLIED',
        targetType: 'task',
        targetId: new mongoose.Types.ObjectId(item.taskId),
        details: `Compensated ${item.proposedAdjustment} cr to user ${item.affectedUserId} (original ${item.originalNodeReward} / ${item.originalClientCharge}): ${cleanReason}`,
      }], { session });
      return { skipped: false, adjustment: item.proposedAdjustment };
    });

    if (outcome.skipped) {
      skipped.push({ taskId: item.taskId, reason: 'Already reconciled' });
    } else {
      applied.push({
        taskId: item.taskId,
        affectedUserId: item.affectedUserId,
        adjustmentCredits: outcome.adjustment,
      });
    }
  }

  return {
    appliedCount: applied.length,
    skippedCount: skipped.length,
    applied,
    skipped,
  };
};

export default {
  auditUnderpaidHistoricalRewards,
  applyHistoricalRewardReconciliation,
};
