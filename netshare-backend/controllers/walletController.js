import mongoose from "mongoose";
import Wallet from "../models/Wallet.js";
import CreditTransaction from "../models/CreditTransaction.js";
import WithdrawalRequest from "../models/WithdrawalRequest.js";
import ExecutionSettlement from "../models/ExecutionSettlement.js";
import { addCredits, isCreditDeductionEnabled } from "../services/walletService.js";
import { eligibleWithdrawalBalance } from "../services/paymentService.js";
import { getActivePricingPolicy } from "../services/pricingService.js";
import { buildTopUpPublicConfig } from "../services/topUpPricingService.js";
import { fromSubunits, normalizeCredits, toSubunits } from "../services/creditPrecision.js";

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const getWallet = async (req, res) => {
  try {
    let wallet = await Wallet.findOne({ userId: req.user._id });

    if (!wallet) {
      try {
        wallet = await Wallet.findOneAndUpdate(
          { userId: req.user._id },
          {
            $setOnInsert: {
              userId: req.user._id,
              balance: 0,
              earnedCredits: 0,
              withdrawableCredits: 0,
              spentCredits: 0,
            },
          },
          { upsert: true, new: true }
        );
      } catch (upsertError) {
        if (upsertError.code === 11000) {
          wallet = await Wallet.findOne({ userId: req.user._id });
        } else {
          throw upsertError;
        }
      }
    }

    const payoutStats = await WithdrawalRequest.aggregate([
      { $match: { userId: req.user._id } },
      {
        $group: {
          _id: "$status",
          total: { $sum: "$amount" },
        },
      },
    ]);

    let pendingWithdrawalCredits = 0;
    let processedWithdrawalCredits = 0;
    for (const row of payoutStats) {
      if (row._id === "pending" || row._id === "approved") {
        pendingWithdrawalCredits += row.total || 0;
      } else if (row._id === "processed") {
        processedWithdrawalCredits += row.total || 0;
      }
    }

    const walletObj = typeof wallet.toObject === "function" ? wallet.toObject() : { ...wallet };
    walletObj.balance = normalizeCredits(walletObj.balance || 0);
    walletObj.earnedCredits = normalizeCredits(walletObj.earnedCredits || 0);
    walletObj.withdrawableCredits = normalizeCredits(walletObj.withdrawableCredits || 0);
    walletObj.spentCredits = normalizeCredits(walletObj.spentCredits || 0);
    walletObj.purchasedCredits = normalizeCredits(walletObj.purchasedCredits || 0);
    walletObj.promotionalCredits = normalizeCredits(walletObj.promotionalCredits || 0);
    walletObj.pendingWithdrawalCredits = normalizeCredits(pendingWithdrawalCredits);
    walletObj.processedWithdrawalCredits = normalizeCredits(processedWithdrawalCredits);
    walletObj.reservedCredits = walletObj.pendingWithdrawalCredits;

    const eligibleBalance = eligibleWithdrawalBalance(wallet);
    const activePolicy = await getActivePricingPolicy();
    const pkrPerCredit = Number(activePolicy.pkrPerCredit || 1);
    const topUpConfig = await buildTopUpPublicConfig().catch(() => null);

    return res.json({
      wallet: walletObj,
      creditDeductionEnabled: isCreditDeductionEnabled(),
      eligibleWithdrawalBalance: eligibleBalance,
      reservedCredits: walletObj.pendingWithdrawalCredits,
      pendingWithdrawalCredits: walletObj.pendingWithdrawalCredits,
      processedWithdrawalCredits: walletObj.processedWithdrawalCredits,
      purchasedCredits: walletObj.purchasedCredits,
      promotionalCredits: walletObj.promotionalCredits,
      pkrPerCredit,
      estimatedPkrValue: fromSubunits(toSubunits(eligibleBalance * pkrPerCredit)),
      ...(topUpConfig ? { topUpConfig } : {}),
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch wallet",
      error: error.message,
    });
  }
};

export const getTransactions = async (req, res) => {
  try {
    const {
      page: rawPage,
      limit: rawLimit,
      type,
      category,
      status,
      search,
      from,
      to,
    } = req.query || {};

    const query = { userId: req.user._id };

    if (type === "credit" || type === "debit") {
      query.type = type;
    }
    if (typeof category === "string" && category.trim() && category !== "all") {
      query.category = category.trim();
    }
    if (["completed", "pending", "failed"].includes(status)) {
      query.status = status;
    }
    if (typeof search === "string" && search.trim()) {
      query.description = { $regex: escapeRegex(search.trim().slice(0, 80)), $options: "i" };
    }
    if (from || to) {
      const createdAtFilter = {};
      const fromDate = from ? new Date(String(from)) : null;
      const toDate = to ? new Date(String(to)) : null;
      if (fromDate && !Number.isNaN(fromDate.getTime())) {
        createdAtFilter.$gte = fromDate;
      }
      if (toDate && !Number.isNaN(toDate.getTime())) {
        createdAtFilter.$lte = toDate;
      }
      if (Object.keys(createdAtFilter).length > 0) {
        query.createdAt = createdAtFilter;
      }
    }

    const isPaginated = rawPage !== undefined || rawLimit !== undefined;
    const page = isPaginated ? Math.max(1, Number.parseInt(String(rawPage || "1"), 10) || 1) : 1;
    const limit = isPaginated
      ? Math.min(50, Math.max(1, Number.parseInt(String(rawLimit || "10"), 10) || 10))
      : 0;

    const total = await CreditTransaction.countDocuments(query);
    let cursor = CreditTransaction.find(query).sort({ createdAt: -1, _id: -1 });
    if (isPaginated) {
      cursor = cursor.skip((page - 1) * limit).limit(limit);
    }

    const transactions = await cursor.lean();
    const hasMore = isPaginated ? page * limit < total : false;

    return res.json({
      transactions,
      total,
      page,
      limit: isPaginated ? limit : transactions.length,
      hasMore,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch transactions",
      error: error.message,
    });
  }
};

export const getTransactionById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ message: "Invalid transaction ID" });
    }

    const tx = await CreditTransaction.findById(id)
      .populate(
        "orderId",
        "_id orderNumber productName productId creditsSpent totalPkr currency paymentProvider paymentStatus orderStatus deliveryStatus createdAt"
      )
      .populate(
        "topUpId",
        "_id topUpReference quoteReference creditsRequested bonusCredits totalCreditsToReceive conversionRatePkrPerCredit expectedAmountPkr verifiedAmountPkr feePkr currency paymentMethod paymentProvider referenceNumber safepayTrackerToken isSandbox status completedAt createdAt"
      )
      .lean();

    if (!tx) {
      return res.status(404).json({ message: "Transaction not found" });
    }

    if (String(tx.userId) !== String(req.user._id)) {
      return res.status(403).json({ message: "Forbidden: you do not own this transaction" });
    }

    let relatedWithdrawal = null;
    if (typeof tx.idempotencyKey === "string" && tx.idempotencyKey.startsWith("withdrawal:")) {
      const parts = tx.idempotencyKey.split(":");
      const wdId = parts[2];
      if (wdId && mongoose.isValidObjectId(wdId)) {
        relatedWithdrawal = await WithdrawalRequest.findOne({
          _id: wdId,
          userId: req.user._id,
        })
          .select("_id amount method status adminNote createdAt reviewedAt processedAt")
          .lean();
      }
    }

    let relatedSettlement = null;
    if (tx.taskId && ["node_reward", "reconciliation_adjustment"].includes(tx.category)) {
      const settlements = await ExecutionSettlement.find({
        taskId: tx.taskId,
        nodeUserId: req.user._id,
      })
        .select("executionIndex eligibleExecutionChargeCredits nodeRewardCredits platformAllocationCredits nodeRevenueSharePercent platformRevenueSharePercent policyVersion settlementStatus settledAt observedExitCountry serviceType evidenceSummary")
        .sort({ executionIndex: 1 })
        .lean();
      if (settlements.length > 0) {
        const first = settlements[0];
        relatedSettlement = {
          eligibleExecutionChargeCredits: fromSubunits(settlements.reduce((s, x) => s + toSubunits(x.eligibleExecutionChargeCredits), 0)),
          nodeRewardCredits: fromSubunits(settlements.reduce((s, x) => s + toSubunits(x.nodeRewardCredits), 0)),
          platformAllocationCredits: fromSubunits(settlements.reduce((s, x) => s + toSubunits(x.platformAllocationCredits), 0)),
          nodeRevenueSharePercent: first.nodeRevenueSharePercent,
          platformRevenueSharePercent: first.platformRevenueSharePercent,
          policyVersion: first.policyVersion,
          settlementStatus: first.settlementStatus,
          settledAt: first.settledAt,
          verifiedRegion: first.observedExitCountry,
          serviceType: first.serviceType,
          dataConsumedMB: first.evidenceSummary?.bandwidthUsedMB ?? null,
        };
      }
    }

    // Never expose private client task payloads; return safe opaque task reference only.
    const safeOrder = tx.orderId && typeof tx.orderId === "object" ? tx.orderId : null;
    const safeTopUp = tx.topUpId && typeof tx.topUpId === "object" ? tx.topUpId : null;
    const responseTx = {
      ...tx,
      order: safeOrder,
      orderId: safeOrder ? safeOrder._id : tx.orderId,
      relatedTopUp: safeTopUp,
      topUpId: safeTopUp ? safeTopUp._id : tx.topUpId,
      relatedWithdrawal,
      settlement: relatedSettlement,
      taskReference: tx.taskId ? String(tx.taskId) : null,
      taskId: tx.taskId ? String(tx.taskId) : null,
    };

    return res.json({ transaction: responseTx });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to fetch transaction details",
      error: error.message,
    });
  }
};

export const addDemoCredit = async (req, res) => {
  try {
    const { userId, amount } = req.body;

    if (!userId || !amount) {
      return res.status(400).json({
        message: "userId and amount are required",
      });
    }

    const wallet = await addCredits({
      userId,
      amount,
      description: "Demo credit added by admin",
    });

    return res.json({
      message: "Demo credits added successfully",
      wallet,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to add demo credits",
      error: error.message,
    });
  }
};
