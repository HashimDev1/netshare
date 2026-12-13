import crypto from "node:crypto";
import mongoose from "mongoose";
import { Buffer } from "node:buffer";
import Wallet from "../models/Wallet.js";
import CreditTransaction from "../models/CreditTransaction.js";
import TopUpRequest from "../models/TopUpRequest.js";
import TopUpQuote from "../models/TopUpQuote.js";
import WithdrawalRequest from "../models/WithdrawalRequest.js";
import AdminLog from "../models/AdminLog.js";
import { statusNotification, emitUserEvent, buildNotificationLink, dispatchNotificationByEventKey, notifyAndPush } from './notificationService.js';
import { addCredits } from "./walletService.js";
import { computeTopUpQuoteBreakdown, resolveAuthorizedTopUpQuote } from "./topUpPricingService.js";
import { dispatchTopUpEmailOnce, sanitizeTopUpForResponse } from "./safepayTopUpService.js";
import { fromSubunits, normalizeCredits, toSubunits } from "./creditPrecision.js";

const methods = new Set(["bank_transfer", "easypaisa", "jazzcash"]);
const MAX_PROOF_BYTES = 2 * 1024 * 1024;
const paymentError = (status, message) => Object.assign(new Error(message), { status });

export const eligibleWithdrawalBalance = (wallet) => {
  if (!wallet) return 0;
  const minSub = Math.max(0, Math.min(toSubunits(wallet.balance || 0), toSubunits(wallet.withdrawableCredits || 0)));
  return fromSubunits(minSub);
};

const validAmount = (amount) => {
  const num = Number(amount);
  if (!Number.isFinite(num) || num < 1 || num > 1_000_000) return false;
  const sub = toSubunits(num);
  return Number.isSafeInteger(sub) && sub >= 100 && Math.abs(num * 100 - sub) < 1e-6;
};

export const validateProof = (mime, encoded) => {
  if (typeof encoded !== "string" || encoded.length === 0 || encoded.length > Math.ceil(MAX_PROOF_BYTES * 4 / 3) + 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw paymentError(400, "Payment proof must be a file of at most 2 MB");
  }
  const data = Buffer.from(encoded, "base64");
  if (!data.length || data.length > MAX_PROOF_BYTES || data.toString("base64") !== encoded) {
    throw paymentError(400, "Invalid payment proof encoding or size");
  }
  const isPng = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg = data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const isPdf = data.subarray(0, 5).toString("ascii") === "%PDF-";
  if (!((mime === "image/png" && isPng) || (mime === "image/jpeg" && isJpeg) ||
      (mime === "application/pdf" && isPdf))) {
    throw paymentError(400, "Payment proof must be a PNG, JPEG, or PDF matching its file type");
  }
  return data;
};

export const createTopUp = async (userId, input, { enforceConfiguredBank = false } = {}) => {
  const {
    amount,
    creditsRequested,
    paymentMethod,
    referenceNumber,
    proofMime,
    proofBase64,
    quoteReference = null,
    expectedAmountPkr = null,
  } = input || {};
  const requestedAmount = creditsRequested ?? amount;
  if (!validAmount(requestedAmount) || !methods.has(paymentMethod)) {
    throw paymentError(400, "Invalid amount or payment method");
  }
  const reference = typeof referenceNumber === "string" ? referenceNumber.trim() : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_\/-]{5,63}$/.test(reference)) {
    throw paymentError(400, "Invalid payment reference");
  }
  const proofData = validateProof(proofMime, proofBase64);
  const proofHash = crypto.createHash("sha256").update(proofData).digest("hex");
  const duplicateProofDetected = Boolean(await TopUpRequest.exists({ proofHash }));

  const strictMode = Boolean(
    enforceConfiguredBank ||
    quoteReference ||
    process.env.NODE_ENV !== "test"
  );

  let quoteSummary = null;
  let quoteDoc = null;
  if (strictMode) {
    const resolved = await resolveAuthorizedTopUpQuote(userId, {
      quoteReference,
      creditsRequested: Number(requestedAmount),
      paymentMethod,
      clientExpectedPayablePkr: expectedAmountPkr,
    });
    quoteDoc = resolved.quoteDoc;
    if (!resolved.publicConfig.methods.manualBank.available) {
      throw paymentError(
        400,
        resolved.publicConfig.methods.manualBank.unavailableReason ||
          "Manual bank transfer destination is not configured"
      );
    }
    quoteSummary = quoteDoc;
  } else {
    quoteSummary = await computeTopUpQuoteBreakdown({
      creditsRequested: Math.max(50, Math.round(Number(requestedAmount))),
      paymentMethod,
    }).catch(() => null);
  }

  const cleanCredits = Number(requestedAmount);
  const bonusCredits = quoteSummary && quoteSummary.requestedCredits === cleanCredits
    ? Number(quoteSummary.bonusCredits || 0)
    : 0;
  const totalCreditsToReceive = fromSubunits(toSubunits(cleanCredits + bonusCredits));
  const rate = quoteSummary?.conversionRatePkrPerCredit || 1;
  const subtotalPkr = quoteSummary && quoteSummary.requestedCredits === cleanCredits
    ? quoteSummary.subtotalPkr
    : Number((cleanCredits * rate).toFixed(2));
  const subtotalMinor = quoteSummary && quoteSummary.requestedCredits === cleanCredits
    ? quoteSummary.subtotalMinor
    : Math.round(subtotalPkr * 100);
  const feePkr = quoteSummary && quoteSummary.requestedCredits === cleanCredits ? quoteSummary.feePkr : 0;
  const feeMinor = quoteSummary && quoteSummary.requestedCredits === cleanCredits ? quoteSummary.feeMinor : 0;
  const expectedPkr = quoteSummary && quoteSummary.requestedCredits === cleanCredits
    ? quoteSummary.totalPayablePkr
    : Number((subtotalPkr + feePkr).toFixed(2));
  const expectedMinor = quoteSummary && quoteSummary.requestedCredits === cleanCredits
    ? quoteSummary.totalPayableMinor
    : subtotalMinor + feeMinor;

  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  const topUpReference = `NS-TOP-${datePart}-${rand}`;

  try {
    const request = await TopUpRequest.create({
      userId,
      topUpReference,
      paymentPurpose: "wallet_topup",
      quoteReference: quoteDoc?.quoteReference || quoteReference || null,
      policyVersion: quoteSummary?.policyVersion || "rule-v1",
      amount: cleanCredits,
      creditsRequested: cleanCredits,
      bonusCredits,
      totalCreditsToReceive,
      currency: "PKR",
      conversionRatePkrPerCredit: rate,
      subtotalPkr,
      subtotalMinor,
      feePkr,
      feeMinor,
      expectedAmountPkr: expectedPkr,
      expectedAmountMinor: expectedMinor,
      paymentMethod,
      paymentProvider: "manual_bank",
      referenceNumber: reference,
      referenceKey: reference.toUpperCase(),
      proofMime,
      proofSize: proofData.length,
      proofData,
      proofHash,
      duplicateProofDetected,
      status: quoteReference ? "pending_verification" : "pending",
      submittedAt: new Date(),
    });

    if (quoteDoc?._id) {
      await TopUpQuote.updateOne(
        { _id: quoteDoc._id },
        { $set: { consumedAt: new Date(), topUpRequestId: request._id } }
      ).catch(() => {});
    }

    emitUserEvent(userId, "wallet:updated", { reason: "topup_submitted", topUpId: String(request._id) });
    if (quoteReference) {
      await notifyAndPush({
        userId,
        type: "topup_status",
        title: "Top-up submitted for verification",
        message: `Manual transfer (${request.topUpReference}, ${expectedPkr} PKR for ${totalCreditsToReceive} credits) submitted for administrator review.`,
        link: "/client/wallet",
        relatedType: "topup",
        relatedId: request._id,
        skipEmail: true,
        eventKey: `topup:${request._id}:submitted`,
      }).catch(() => {});
      void dispatchTopUpEmailOnce(request, "manual_submitted");
    }
    return request;
  } catch (error) {
    if (error.code === 11000) throw paymentError(409, "Payment reference already submitted");
    throw error;
  }
};

const transactionsAvailable = () => {
  const type = mongoose.connection?.client?.topology?.description?.type;
  return type === "ReplicaSetWithPrimary" || type === "Sharded";
};

const withFinancialTransaction = async (operation) => {
  if (!transactionsAvailable()) throw paymentError(503, "Financial actions require a MongoDB replica set");
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => { result = await operation(session); }, {
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });
    return result;
  } catch (error) {
    if (error.code === 11000 || error.code === 112 || error.hasErrorLabel?.("TransientTransactionError")) {
      throw paymentError(409, "Payment state changed; refresh and retry");
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

const adminNote = (value, required = false) => {
  const note = typeof value === "string" ? value.trim() : "";
  if (note.length > 500 || (required && note.length < 3)) throw paymentError(400, "Valid admin note is required");
  return note;
};

const audit = async (session, adminId, action, targetId, details) => {
  await AdminLog.create([{ adminId, action, targetType: "wallet", targetId, details }], { session });
};

export const reviewTopUp = async (id, adminId, decision, noteInput) => {
  const request = await withFinancialTransaction(async (session) => {
    if (!mongoose.isValidObjectId(id)) throw paymentError(400, "Invalid top-up ID");
    if (!new Set(["approved", "rejected", "info_requested"]).has(decision)) throw paymentError(400, "Invalid decision");
    const note = adminNote(noteInput, decision === "rejected" || decision === "info_requested");
    const reqDoc = await TopUpRequest.findById(id).session(session);
    if (!reqDoc) throw paymentError(404, "Top-up request not found");
    if (!["pending", "pending_verification"].includes(reqDoc.status)) {
      throw paymentError(409, "Top-up already reviewed");
    }

    if (decision === "info_requested") {
      reqDoc.needsAdditionalInfo = true;
      reqDoc.requestedInfoNote = note;
      reqDoc.requestedInfoAt = new Date();
      reqDoc.adminNote = note;
      reqDoc.reviewedBy = adminId;
      reqDoc.reviewedAt = new Date();
      await reqDoc.save({ session });
      await audit(session, adminId, "TOPUP_INFO_REQUESTED", reqDoc._id,
        `Top-up ${reqDoc._id} info requested; ${note}`);
      return reqDoc;
    }

    if (decision === "approved") {
      const creditsToAdd = Number(reqDoc.creditsRequested ?? reqDoc.amount);
      const bonusToAdd = Number(reqDoc.bonusCredits || 0);
      const wallet = await Wallet.findOne({ userId: reqDoc.userId }).session(session);
      if (!wallet) throw paymentError(404, "Wallet not found");

      await addCredits({
        userId: reqDoc.userId,
        topUpId: reqDoc._id,
        category: "topup",
        amount: creditsToAdd,
        description: reqDoc.quoteReference
          ? `Credit purchase — Bank transfer (${reqDoc.topUpReference || reqDoc._id})`
          : `Verified top-up ${reqDoc._id}`,
        idempotencyKey: `topup:${reqDoc._id}`,
        withdrawable: false,
        metadata: {
          topUpId: String(reqDoc._id),
          topUpReference: reqDoc.topUpReference || null,
          paymentProvider: "manual_bank",
          paymentMethod: reqDoc.paymentMethod,
          referenceNumber: reqDoc.referenceNumber,
          quoteReference: reqDoc.quoteReference || null,
          policyVersion: reqDoc.policyVersion || "rule-v1",
          verifiedAmountPkr: reqDoc.expectedAmountPkr ?? null,
          creditsPurchased: creditsToAdd,
          bonusCredits: bonusToAdd,
          approvedBy: String(adminId),
        },
        session,
      });

      const purchaseTx = await CreditTransaction.findOne({ idempotencyKey: `topup:${reqDoc._id}` })
        .select("_id")
        .session(session);

      let bonusTxId = null;
      if (bonusToAdd > 0) {
        await addCredits({
          userId: reqDoc.userId,
          topUpId: reqDoc._id,
          category: "promotional_bonus",
          amount: bonusToAdd,
          description: `Promotional credit bonus — Bank transfer (${reqDoc.topUpReference || reqDoc._id})`,
          idempotencyKey: `topup-bonus:${reqDoc._id}`,
          withdrawable: false,
          metadata: {
            topUpId: String(reqDoc._id),
            topUpReference: reqDoc.topUpReference || null,
            bonusCredits: bonusToAdd,
            policyVersion: reqDoc.policyVersion || "rule-v1",
          },
          session,
        });
        const bonusTx = await CreditTransaction.findOne({ idempotencyKey: `topup-bonus:${reqDoc._id}` })
          .select("_id")
          .session(session);
        bonusTxId = bonusTx?._id || null;
      }

      const now = new Date();
      reqDoc.creditTransactionId = purchaseTx?._id || null;
      reqDoc.bonusTransactionId = bonusTxId;
      reqDoc.verifiedAt = now;
      reqDoc.completedAt = now;
      reqDoc.verifiedAmountPkr = reqDoc.expectedAmountPkr ?? null;
      reqDoc.verifiedAmountMinor = reqDoc.expectedAmountMinor ?? null;
      reqDoc.needsAdditionalInfo = false;
    }

    reqDoc.status = decision === "approved" && reqDoc.quoteReference ? "completed" : decision;
    reqDoc.adminNote = note;
    reqDoc.reviewedBy = adminId;
    reqDoc.reviewedAt = new Date();
    await reqDoc.save({ session });
    await audit(session, adminId, `TOPUP_${decision.toUpperCase()}`, reqDoc._id,
      `Top-up ${reqDoc._id} ${decision}; ${note}`);
    await statusNotification('topup', reqDoc, session, { skipEmail: true });
    return reqDoc;
  });

  emitUserEvent(request.userId, 'wallet:updated', { reason: `topup_${decision}`, topUpId: String(request._id) });
  if (decision === "info_requested") {
    await notifyAndPush({
      userId: request.userId,
      type: 'topup_status',
      title: 'Additional details requested for top-up',
      message: `Top-up ${request.topUpReference || request._id}: ${request.requestedInfoNote}`,
      link: '/client/wallet',
      relatedType: 'topup',
      relatedId: request._id,
      skipEmail: true,
      eventKey: `topup:${request._id}:info:${Date.now()}`,
    }).catch(() => {});
    void dispatchTopUpEmailOnce(request, 'manual_info_requested', request.requestedInfoNote);
  } else {
    if (decision === 'approved') {
      void dispatchTopUpEmailOnce(request, 'manual_approved', request.adminNote);
    } else if (decision === 'rejected') {
      void dispatchTopUpEmailOnce(request, 'manual_rejected', request.adminNote);
    } else {
      void dispatchNotificationByEventKey(request.userId, `topup:${request._id}:${request.status}`);
    }
    emitUserEvent(request.userId, 'notification:new', {
      type: 'topup_status',
      title: `Top-up ${decision}`,
      message: `Top-up ${request.topUpReference || request._id}: ${request.status}.`,
      link: buildNotificationLink('topup', request._id),
      relatedType: 'topup',
      relatedId: request._id,
    });
  }
  return sanitizeTopUpForResponse(request);
};

export const createWithdrawal = async (userId, input) => {
  const request = await withFinancialTransaction(async (session) => {
    const { amount, method, accountDetails, requestId } = input || {};
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(requestId))) {
      throw paymentError(400, 'Invalid withdrawal request ID');
    }
    const requestKey = requestId ? `${userId}:${requestId}` : undefined;
    if (!validAmount(amount) || !methods.has(method)) throw paymentError(400, "Invalid amount or withdrawal method");
    const account = typeof accountDetails === "string" ? accountDetails.trim() : "";
    if (account.length < 5 || account.length > 120 || /[\r\n<>]/.test(account)) {
      throw paymentError(400, "Valid withdrawal account details are required");
    }
    const normalizedAmount = normalizeCredits(amount);
    const amountSubunits = toSubunits(normalizedAmount);
    // Reserve only net earned credits. Demo/top-up credits cannot be cashed out.
    if (requestKey) {
      const existing = await WithdrawalRequest.findOne({ requestKey }).select('+accountDetails').session(session);
      if (existing) {
        if (toSubunits(existing.amount) !== amountSubunits || existing.method !== method || existing.accountDetails !== account) {
          throw paymentError(409, 'Request ID already used for different withdrawal details');
        }
        return existing;
      }
    }
    const wallet = await Wallet.findOneAndUpdate({
      userId, balance: { $gte: normalizedAmount }, withdrawableCredits: { $gte: normalizedAmount },
    }, { $inc: { balance: -normalizedAmount, withdrawableCredits: -normalizedAmount } }, { new: true, session });
    if (!wallet) throw paymentError(409, "Insufficient eligible withdrawal balance");
    const nextBalSub = toSubunits(wallet.balance);
    const nextWithdrawSub = toSubunits(wallet.withdrawableCredits);
    wallet.balanceSubunits = nextBalSub;
    wallet.withdrawableSubunits = nextWithdrawSub;
    wallet.balance = fromSubunits(nextBalSub);
    wallet.withdrawableCredits = fromSubunits(nextWithdrawSub);
    await wallet.save({ session });

    const created = new WithdrawalRequest({ userId, amount: normalizedAmount, method, accountDetails: account, requestKey });
    await created.save({ session });
    await CreditTransaction.create([{
      userId,
      category: "withdrawal",
      type: "debit",
      amount: normalizedAmount,
      amountSubunits,
      balanceBefore: fromSubunits(nextBalSub + amountSubunits),
      balanceBeforeSubunits: nextBalSub + amountSubunits,
      balanceAfter: wallet.balance,
      balanceAfterSubunits: nextBalSub,
      description: `Withdrawal reserved ${created._id}`,
      status: "completed",
      idempotencyKey: `withdrawal:reserve:${created._id}`,
    }], { session });
    await statusNotification('withdrawal', created, session);
    return created;
  });
  void dispatchNotificationByEventKey(request.userId, `withdrawal:${request._id}:${request.status}`);
  return request;
};

export const reviewWithdrawal = async (id, adminId, decision, noteInput) => {
  const request = await withFinancialTransaction(async (session) => {
    if (!mongoose.isValidObjectId(id)) throw paymentError(400, "Invalid withdrawal ID");
    if (!new Set(["approved", "rejected", "processed"]).has(decision)) throw paymentError(400, "Invalid decision");
    const note = adminNote(noteInput, decision === "rejected" || decision === "processed");
    const reqDoc = await WithdrawalRequest.findById(id).session(session);
    if (!reqDoc) throw paymentError(404, "Withdrawal request not found");
    if (decision === "processed" && reqDoc.status !== "approved") throw paymentError(409, "Withdrawal must be approved before processing");
    if (decision !== "processed" && !["pending", "approved"].includes(reqDoc.status)) {
      throw paymentError(409, "Withdrawal already finalized");
    }
    if (decision === "approved" && reqDoc.status !== "pending") throw paymentError(409, "Withdrawal already reviewed");

    if (decision === "rejected") {
      const refundSubunits = toSubunits(reqDoc.amount);
      const wallet = await Wallet.findOne({ userId: reqDoc.userId }).session(session);
      if (!wallet) throw paymentError(409, "Withdrawal refund cannot be applied safely");
      const balBeforeSub = toSubunits(wallet.balance || 0);
      const withdrawBeforeSub = toSubunits(wallet.withdrawableCredits || 0);
      wallet.balanceSubunits = balBeforeSub + refundSubunits;
      wallet.withdrawableSubunits = withdrawBeforeSub + refundSubunits;
      wallet.balance = fromSubunits(wallet.balanceSubunits);
      wallet.withdrawableCredits = fromSubunits(wallet.withdrawableSubunits);
      await wallet.save({ session });
      await CreditTransaction.create([{
        userId: reqDoc.userId,
        category: "withdrawal",
        type: "credit",
        amount: fromSubunits(refundSubunits),
        amountSubunits: refundSubunits,
        balanceBefore: fromSubunits(balBeforeSub),
        balanceBeforeSubunits: balBeforeSub,
        balanceAfter: wallet.balance,
        balanceAfterSubunits: wallet.balanceSubunits,
        description: `Rejected withdrawal refund ${reqDoc._id}`,
        status: "completed",
        idempotencyKey: `withdrawal:refund:${reqDoc._id}`,
      }], { session });
    }

    reqDoc.status = decision;
    reqDoc.adminNote = note;
    if (decision === "processed") {
      reqDoc.processedBy = adminId;
      reqDoc.processedAt = new Date();
    } else {
      reqDoc.reviewedBy = adminId;
      reqDoc.reviewedAt = new Date();
    }
    await reqDoc.save({ session });
    await audit(session, adminId, `WITHDRAWAL_${decision.toUpperCase()}`, reqDoc._id,
      `Withdrawal ${reqDoc._id} ${decision}; ${note}`);
    await statusNotification('withdrawal', reqDoc, session);
    return reqDoc;
  });
  void dispatchNotificationByEventKey(request.userId, `withdrawal:${request._id}:${request.status}`);
  return request;
};
