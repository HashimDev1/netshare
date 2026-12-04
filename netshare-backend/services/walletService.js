import mongoose from 'mongoose';
import Wallet from '../models/Wallet.js';
import CreditTransaction from '../models/CreditTransaction.js';
import logger from '../lib/logger.js';
import config from '../config/env.js';

/**
 * Checks if the current MongoDB connection supports transactions (replica set).
 */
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

/**
 * Deduct credits from user wallet with atomic transaction.
 * Creates a CreditTransaction record in the same atomic operation.
 */
export const deductCredits = async ({ userId, taskId = null, orderId = null, category = 'other', amount, description, idempotencyKey = null, session: externalSession = null }) => {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Amount must be greater than zero');
  }

  if (externalSession) {
    if (idempotencyKey && await CreditTransaction.exists({ userId, idempotencyKey }).session(externalSession)) {
      return Wallet.findOne({ userId }).session(externalSession);
    }
    const wallet = await Wallet.findOne({ userId }).session(externalSession);
    if (!wallet) throw new Error('Wallet not found');
    if (wallet.balance < amount) throw Object.assign(new Error('Insufficient wallet balance'), { status: 400, code: 'INSUFFICIENT_FUNDS' });
    wallet.balance -= amount;
    wallet.spentCredits += amount;
    wallet.withdrawableCredits = Math.max(0, (wallet.withdrawableCredits || 0) - amount);
    await wallet.save({ session: externalSession });
    await CreditTransaction.create([{ userId, taskId, orderId, category, type: 'debit', amount, description,
      status: 'completed', ...(idempotencyKey && { idempotencyKey }) }], { session: externalSession });
    return wallet;
  }

  // Idempotency check
  if (idempotencyKey) {
    const existing = await CreditTransaction.findOne({ idempotencyKey });
    if (existing) {
      logger.warn({ idempotencyKey, userId }, 'Duplicate debit operation prevented');
      const wallet = await Wallet.findOne({ userId });
      return wallet;
    }
  }

  if (supportsTransactions()) {
    const session = await mongoose.startSession();
    try {
      let resultWallet;
      await session.withTransaction(async () => {
        if (idempotencyKey && await CreditTransaction.exists({ idempotencyKey }).session(session)) {
          resultWallet = await Wallet.findOne({ userId }).session(session);
          return;
        }
        const wallet = await Wallet.findOne({ userId }).session(session);
        if (!wallet) throw new Error('Wallet not found');
        if (wallet.balance < amount) throw Object.assign(new Error('Insufficient wallet balance'), { status: 400, code: 'INSUFFICIENT_FUNDS' });

        wallet.balance -= amount;
        wallet.spentCredits += amount;
        wallet.withdrawableCredits = Math.max(0, (wallet.withdrawableCredits || 0) - amount);
        await wallet.save({ session });

        await CreditTransaction.create([{
          userId,
          taskId,
          orderId,
          category,
          type: 'debit',
          amount,
          description,
          status: 'completed',
          ...(idempotencyKey && { idempotencyKey }),
        }], { session });

        resultWallet = wallet;
      });
      session.endSession();
      return resultWallet;
    } catch (err) {
      session.endSession();
      if ((err.code === 11000 || err.message?.includes('E11000')) && idempotencyKey) {
        logger.warn({ idempotencyKey, userId }, 'Concurrent duplicate debit prevented by unique constraint');
        return await Wallet.findOne({ userId });
      }
      throw err;
    }
  } else {
    // Fallback: non-transactional (standalone MongoDB)
    if (config.isProduction) {
      logger.error({ userId, amount }, 'CRITICAL: MongoDB transactions unavailable in production — refusing financial operation');
      throw new Error('Financial operations require MongoDB transaction support. Configure a replica set.');
    }
    logger.warn({ userId, amount }, 'MongoDB transactions not available — using non-atomic wallet operation (dev only)');
    const wallet = await Wallet.findOne({ userId });
    if (!wallet) throw new Error('Wallet not found');
    if (wallet.balance < amount) throw new Error('Insufficient wallet balance');

    wallet.balance -= amount;
    wallet.spentCredits += amount;
    wallet.withdrawableCredits = Math.max(0, (wallet.withdrawableCredits || 0) - amount);
    await wallet.save();

    await CreditTransaction.create({
      userId,
      taskId,
      orderId,
      category,
      type: 'debit',
      amount,
      description,
      status: 'completed',
      ...(idempotencyKey && { idempotencyKey }),
    });

    return wallet;
  }
};

/**
 * Add credits to user wallet with atomic transaction.
 */
export const addCredits = async ({ userId, taskId = null, orderId = null, category = 'other', amount, description, idempotencyKey = null, withdrawable = false, session: externalSession = null }) => {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Amount must be greater than zero');
  }

  if (externalSession) {
    if (idempotencyKey && await CreditTransaction.exists({ userId, idempotencyKey }).session(externalSession)) {
      return Wallet.findOne({ userId }).session(externalSession);
    }
    const wallet = await Wallet.findOne({ userId }).session(externalSession);
    if (!wallet) throw new Error('Wallet not found');
    wallet.balance += amount;
    wallet.earnedCredits += amount;
    if (withdrawable) wallet.withdrawableCredits = (wallet.withdrawableCredits || 0) + amount;
    await wallet.save({ session: externalSession });
    await CreditTransaction.create([{ userId, taskId, orderId, category, type: 'credit', amount, description,
      status: 'completed', ...(idempotencyKey && { idempotencyKey }) }], { session: externalSession });
    return wallet;
  }

  // Idempotency check
  if (idempotencyKey) {
    const existing = await CreditTransaction.findOne({ idempotencyKey });
    if (existing) {
      logger.warn({ idempotencyKey, userId }, 'Duplicate credit operation prevented');
      const wallet = await Wallet.findOne({ userId });
      return wallet;
    }
  }

  if (supportsTransactions()) {
    const session = await mongoose.startSession();
    try {
      let resultWallet;
      await session.withTransaction(async () => {
        if (idempotencyKey && await CreditTransaction.exists({ idempotencyKey }).session(session)) {
          resultWallet = await Wallet.findOne({ userId }).session(session);
          return;
        }
        const wallet = await Wallet.findOne({ userId }).session(session);
        if (!wallet) throw new Error('Wallet not found');

        wallet.balance += amount;
        wallet.earnedCredits += amount;
        if (withdrawable) wallet.withdrawableCredits = (wallet.withdrawableCredits || 0) + amount;
        await wallet.save({ session });

        await CreditTransaction.create([{
          userId,
          taskId,
          orderId,
          category,
          type: 'credit',
          amount,
          description,
          status: 'completed',
          ...(idempotencyKey && { idempotencyKey }),
        }], { session });

        resultWallet = wallet;
      });
      session.endSession();
      return resultWallet;
    } catch (err) {
      session.endSession();
      if ((err.code === 11000 || err.message?.includes('E11000')) && idempotencyKey) {
        logger.warn({ idempotencyKey, userId }, 'Concurrent duplicate credit prevented by unique constraint');
        return await Wallet.findOne({ userId });
      }
      throw err;
    }
  } else {
    if (config.isProduction) {
      logger.error({ userId, amount }, 'CRITICAL: MongoDB transactions unavailable in production — refusing financial operation');
      throw new Error('Financial operations require MongoDB transaction support. Configure a replica set.');
    }
    logger.warn({ userId, amount }, 'MongoDB transactions not available — using non-atomic wallet operation (dev only)');
    const wallet = await Wallet.findOne({ userId });
    if (!wallet) throw new Error('Wallet not found');

    wallet.balance += amount;
    wallet.earnedCredits += amount;
    if (withdrawable) wallet.withdrawableCredits = (wallet.withdrawableCredits || 0) + amount;
    await wallet.save();

    await CreditTransaction.create({
      userId,
      taskId,
      orderId,
      category,
      type: 'credit',
      amount,
      description,
      status: 'completed',
      ...(idempotencyKey && { idempotencyKey }),
    });

    return wallet;
  }
};

/**
 * Refund credits to user wallet with atomic transaction.
 * Restores balance and decrements spentCredits without inflating earnedCredits.
 */
export const refundCredits = async ({
  userId,
  taskId = null,
  orderId = null,
  category = 'refund',
  amount,
  description,
  idempotencyKey = null,
  session: externalSession = null,
}) => {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Amount must be greater than zero');
  }

  if (externalSession) {
    if (idempotencyKey && await CreditTransaction.exists({ idempotencyKey }).session(externalSession)) {
      return Wallet.findOne({ userId }).session(externalSession);
    }
    const wallet = await Wallet.findOne({ userId }).session(externalSession);
    if (!wallet) throw new Error('Wallet not found');
    wallet.balance += amount;
    wallet.spentCredits = Math.max(0, (wallet.spentCredits || 0) - amount);
    await wallet.save({ session: externalSession });
    await CreditTransaction.create([{
      userId,
      taskId,
      orderId,
      category,
      type: 'credit',
      amount,
      description,
      status: 'completed',
      ...(idempotencyKey && { idempotencyKey }),
    }], { session: externalSession });
    return wallet;
  }

  // Idempotency check
  if (idempotencyKey) {
    const existing = await CreditTransaction.findOne({ idempotencyKey });
    if (existing) {
      logger.warn({ idempotencyKey, userId }, 'Duplicate refund operation prevented');
      const wallet = await Wallet.findOne({ userId });
      return wallet;
    }
  }

  if (supportsTransactions()) {
    const session = await mongoose.startSession();
    try {
      let resultWallet;
      await session.withTransaction(async () => {
        if (idempotencyKey && await CreditTransaction.exists({ idempotencyKey }).session(session)) {
          resultWallet = await Wallet.findOne({ userId }).session(session);
          return;
        }
        const wallet = await Wallet.findOne({ userId }).session(session);
        if (!wallet) throw new Error('Wallet not found');

        wallet.balance += amount;
        wallet.spentCredits = Math.max(0, (wallet.spentCredits || 0) - amount);
        await wallet.save({ session });

        await CreditTransaction.create([{
          userId,
          taskId,
          orderId,
          category,
          type: 'credit',
          amount,
          description,
          status: 'completed',
          ...(idempotencyKey && { idempotencyKey }),
        }], { session });

        resultWallet = wallet;
      });
      session.endSession();
      return resultWallet;
    } catch (err) {
      session.endSession();
      if ((err.code === 11000 || err.message?.includes('E11000')) && idempotencyKey) {
        logger.warn({ idempotencyKey, userId }, 'Concurrent duplicate refund prevented by unique constraint');
        return await Wallet.findOne({ userId });
      }
      throw err;
    }
  } else {
    if (config.isProduction) {
      logger.error({ userId, amount }, 'CRITICAL: MongoDB transactions unavailable in production — refusing financial operation');
      throw new Error('Financial operations require MongoDB transaction support. Configure a replica set.');
    }
    logger.warn({ userId, amount }, 'MongoDB transactions not available — using non-atomic wallet operation (dev only)');
    const wallet = await Wallet.findOne({ userId });
    if (!wallet) throw new Error('Wallet not found');

    wallet.balance += amount;
    wallet.spentCredits = Math.max(0, (wallet.spentCredits || 0) - amount);
    await wallet.save();

    await CreditTransaction.create({
      userId,
      taskId,
      orderId,
      category,
      type: 'credit',
      amount,
      description,
      status: 'completed',
      ...(idempotencyKey && { idempotencyKey }),
    });

    return wallet;
  }
};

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

  // Skip monitor probe runs which manage in-flight/reserved budgets on the monitor entity itself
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

  return await refundCredits({
    userId: task.clientId,
    taskId: task._id,
    amount: task.estimatedCost,
    description,
    idempotencyKey,
    session,
  });
};

export default { deductCredits, addCredits, refundCredits, refundFailedTaskCredits };
