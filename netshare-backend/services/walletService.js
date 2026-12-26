import mongoose from 'mongoose';
import Wallet from '../models/Wallet.js';
import CreditTransaction from '../models/CreditTransaction.js';
import logger from '../lib/logger.js';
import config from '../config/env.js';
import { fromSubunits, toSubunits } from './creditPrecision.js';

/**
 * Services are not charged while NetShare is in development. Set CREDIT_DEDUCTION_ENABLED=true to
 * charge again. Marketplace purchases, top-ups, rewards and withdrawals work the same either way.
 */
export const isCreditDeductionEnabled = (envVars = process.env) =>
  String(envVars.CREDIT_DEDUCTION_ENABLED || '').trim().toLowerCase() === 'true';

/** True when the wallet can start a service that costs this much. */
export const canAfford = (wallet, credits) =>
  Boolean(wallet) && (!isCreditDeductionEnabled() || wallet.balance >= credits);

const supportsTransactions = () => {
  try {
    const topology = mongoose.connection?.client?.topology;
    if (!topology) return false;
    const description = topology.description || topology.s?.description;
    if (!description) return false;
    return description.type === 'ReplicaSetWithPrimary' || description.type === 'Sharded';
  } catch {
    return false;
  }
};

const readWalletSubunits = (wallet) => ({
  balance: toSubunits(wallet.balance || 0),
  earned: toSubunits(wallet.earnedCredits || 0),
  withdrawable: toSubunits(wallet.withdrawableCredits || 0),
  spent: toSubunits(wallet.spentCredits || 0),
  purchased: toSubunits(wallet.purchasedCredits || 0),
  promotional: toSubunits(wallet.promotionalCredits || 0),
});

const applyWalletMutation = (wallet, mode, amountSubunits, { withdrawable = false, category = 'other' } = {}) => {
  const current = readWalletSubunits(wallet);
  let nextBalance = current.balance;
  let nextEarned = current.earned;
  let nextWithdrawable = current.withdrawable;
  let nextSpent = current.spent;
  let nextPurchased = current.purchased;
  let nextPromotional = current.promotional;

  if (mode === 'debit') {
    if (current.balance < amountSubunits) {
      throw Object.assign(new Error('Insufficient wallet balance'), {
        status: 400,
        code: 'INSUFFICIENT_FUNDS',
      });
    }
    nextBalance = current.balance - amountSubunits;
    nextSpent = current.spent + amountSubunits;
    nextWithdrawable = Math.min(nextBalance, current.withdrawable);
  } else if (mode === 'credit') {
    nextBalance = current.balance + amountSubunits;
    if (category === 'topup' || category === 'client_payment') {
      // Top-ups never inflate node task earnings or withdrawable payout balances.
      nextPurchased = current.purchased + amountSubunits;
    } else if (category === 'promotional_bonus') {
      nextPromotional = current.promotional + amountSubunits;
    } else {
      nextEarned = current.earned + amountSubunits;
      if (withdrawable) {
        nextWithdrawable = current.withdrawable + amountSubunits;
      }
    }
  } else if (mode === 'refund') {
    nextBalance = current.balance + amountSubunits;
    nextSpent = Math.max(0, current.spent - amountSubunits);
  }

  wallet.balanceSubunits = nextBalance;
  wallet.earnedSubunits = nextEarned;
  wallet.withdrawableSubunits = Math.max(0, Math.min(nextBalance, nextWithdrawable));
  wallet.spentSubunits = nextSpent;
  wallet.purchasedSubunits = nextPurchased;
  wallet.promotionalSubunits = nextPromotional;

  wallet.balance = fromSubunits(wallet.balanceSubunits);
  wallet.earnedCredits = fromSubunits(wallet.earnedSubunits);
  wallet.withdrawableCredits = fromSubunits(wallet.withdrawableSubunits);
  wallet.spentCredits = fromSubunits(wallet.spentSubunits);
  wallet.purchasedCredits = fromSubunits(wallet.purchasedSubunits);
  wallet.promotionalCredits = fromSubunits(wallet.promotionalSubunits);

  return {
    balanceBefore: fromSubunits(current.balance),
    balanceBeforeSubunits: current.balance,
    balanceAfter: wallet.balance,
    balanceAfterSubunits: wallet.balanceSubunits,
  };
};

const executeWalletOperation = async ({
  mode,
  userId,
  taskId = null,
  orderId = null,
  topUpId = null,
  category = 'other',
  amount,
  description,
  idempotencyKey = null,
  withdrawable = false,
  metadata = null,
  session: externalSession = null,
}) => {
  const amountSubunits = toSubunits(amount);
  if (!Number.isSafeInteger(amountSubunits) || amountSubunits < 1) {
    throw new Error('Amount must be greater than zero');
  }
  const normalizedAmount = fromSubunits(amountSubunits);
  const txType = mode === 'debit' ? 'debit' : 'credit';

  const performStep = async (session) => {
    if (idempotencyKey) {
      const existsQuery = CreditTransaction.exists(
        session && externalSession ? { userId, idempotencyKey } : { idempotencyKey }
      );
      if (session) existsQuery.session(session);
      if (await existsQuery) {
        const walletQuery = Wallet.findOne({ userId });
        if (session) walletQuery.session(session);
        return walletQuery;
      }
    }

    const walletQuery = Wallet.findOne({ userId });
    if (session) walletQuery.session(session);
    const wallet = await walletQuery;
    if (!wallet) throw new Error('Wallet not found');

    // The charge is still written, with an amount of 0, so that its later refunds pay nothing back.
    const waived = mode === 'debit' && category !== 'marketplace_order' && !isCreditDeductionEnabled();
    if (mode === 'refund' && taskId) {
      const waivedQuery = CreditTransaction.exists({ userId, taskId, type: 'debit', 'metadata.waived': true });
      if (session) waivedQuery.session(session);
      if (await waivedQuery) return wallet;
    }
    if (waived) {
      const balanceSubunits = toSubunits(wallet.balance || 0);
      const payload = {
        userId, taskId, orderId, category, type: 'debit',
        amount: 0, amountSubunits: 0,
        balanceBefore: fromSubunits(balanceSubunits), balanceBeforeSubunits: balanceSubunits,
        balanceAfter: fromSubunits(balanceSubunits), balanceAfterSubunits: balanceSubunits,
        description: `${description} (not charged during development)`,
        status: 'completed',
        metadata: { ...metadata, waived: true, waivedCredits: normalizedAmount },
        ...(idempotencyKey && { idempotencyKey }),
      };
      await CreditTransaction.create([payload], session ? { session } : undefined);
      return wallet;
    }

    const balances = applyWalletMutation(wallet, mode, amountSubunits, { withdrawable, category });
    await wallet.save(session ? { session } : undefined);

    const txPayload = {
      userId,
      taskId,
      orderId,
      ...(topUpId && { topUpId }),
      category,
      type: txType,
      amount: normalizedAmount,
      amountSubunits,
      balanceBefore: balances.balanceBefore,
      balanceBeforeSubunits: balances.balanceBeforeSubunits,
      balanceAfter: balances.balanceAfter,
      balanceAfterSubunits: balances.balanceAfterSubunits,
      description,
      status: 'completed',
      ...(metadata != null && { metadata }),
      ...(idempotencyKey && { idempotencyKey }),
    };
    if (session) {
      await CreditTransaction.create([txPayload], { session });
    } else {
      await CreditTransaction.create(txPayload);
    }
    return wallet;
  };

  if (externalSession) {
    return performStep(externalSession);
  }

  if (idempotencyKey) {
    const existing = await CreditTransaction.findOne({ idempotencyKey });
    if (existing) {
      logger.warn({ idempotencyKey, userId }, `Duplicate ${mode} operation prevented`);
      return Wallet.findOne({ userId });
    }
  }

  if (supportsTransactions()) {
    const session = await mongoose.startSession();
    try {
      let resultWallet;
      await session.withTransaction(async () => {
        resultWallet = await performStep(session);
      });
      session.endSession();
      return resultWallet;
    } catch (err) {
      session.endSession();
      if ((err.code === 11000 || err.message?.includes('E11000')) && idempotencyKey) {
        logger.warn({ idempotencyKey, userId }, `Concurrent duplicate ${mode} prevented by unique constraint`);
        return Wallet.findOne({ userId });
      }
      throw err;
    }
  }

  if (config.isProduction) {
    logger.error({ userId, amount }, 'CRITICAL: MongoDB transactions unavailable in production — refusing financial operation');
    throw new Error('Financial operations require MongoDB transaction support. Configure a replica set.');
  }
  logger.warn({ userId, amount }, 'MongoDB transactions not available — using non-atomic wallet operation (dev only)');
  return performStep(null);
};

export const deductCredits = (opts) => executeWalletOperation({ ...opts, mode: 'debit' });

export const addCredits = (opts) => executeWalletOperation({ ...opts, mode: 'credit' });

export const refundCredits = ({ category = 'refund', ...opts }) =>
  executeWalletOperation({ ...opts, category, mode: 'refund' });

/**
 * Refunds client tokens/credits for a failed TestingTask if:
 * 1. The task has a valid clientId and positive estimatedCost.
 * 2. The task is not a recurring monitor probe (which manages its own budget lifecycle).
 * 3. A refund transaction has not already been created for this task (enforced via idempotency key).
 */
export const refundFailedTaskCredits = async (task, { reason = 'Task execution failed', session = null } = {}) => {
  if (!task || !task.clientId || !task.estimatedCost || task.estimatedCost <= 0) {
    return null;
  }

  const isMonitorTask = Boolean(
    task.regionalUptimeRunId ||
    task.regionalUptimeMonitorId ||
    task.contentChangeRunId ||
    task.contentChangeMonitorId ||
    task.ecommerceObservationId ||
    task.ecommerceMonitorId ||
    task.sslCertificateRunId ||
    task.sslCertificateMonitorId
  );
  if (isMonitorTask) {
    return null;
  }

  const idempotencyKey = `task-refund:${task._id}`;
  const description = `Refund for failed task ${task._id}: ${reason}`;

  return refundCredits({
    userId: task.clientId,
    taskId: task._id,
    amount: task.estimatedCost,
    description,
    idempotencyKey,
    session,
  });
};

export default { deductCredits, addCredits, refundCredits, refundFailedTaskCredits };
