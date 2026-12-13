import crypto from "node:crypto";
import mongoose from "mongoose";
import User from "../models/User.js";
import Wallet from "../models/Wallet.js";
import TopUpRequest from "../models/TopUpRequest.js";
import TopUpQuote from "../models/TopUpQuote.js";
import CreditTransaction from "../models/CreditTransaction.js";
import AdminLog from "../models/AdminLog.js";
import { runTransaction } from "../lib/mongoTransaction.js";
import { addCredits } from "./walletService.js";
import { fromSubunits, normalizeCredits, toSubunits } from "./creditPrecision.js";
import { resolveAuthorizedTopUpQuote } from "./topUpPricingService.js";
import { fromMinorUnits, safepayProvider, toMinorUnits } from "./paymentProviders/safepayProvider.js";
import { notifyAndPush, emitUserEvent } from "./notificationService.js";
import { sendWalletTopUpEmail } from "./emailService.js";
import config from "../config/env.js";

const topUpErr = (status, message, code = "TOPUP_ERROR") =>
  Object.assign(new Error(message), { status, code });

export const CANONICAL_STATUS_MAP = Object.freeze({
  pending: "pending_verification",
  approved: "completed",
  pending_payment: "pending_payment",
  pending_verification: "pending_verification",
  processing: "processing",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  rejected: "rejected",
  refunded: "refunded",
});

export const canonicalTopUpStatus = (status) => CANONICAL_STATUS_MAP[status] || status || "pending_verification";

export const sanitizeTopUpForResponse = (doc) => {
  if (!doc) return null;
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  delete obj.proofData;
  obj.canonicalStatus = canonicalTopUpStatus(obj.status);
  obj.creditsRequested = obj.creditsRequested ?? obj.amount;
  obj.totalCreditsToReceive = obj.totalCreditsToReceive ?? obj.amount;
  return obj;
};

const generateTopUpReference = () => {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `NS-TOP-${datePart}-${rand}`;
};

export const dispatchTopUpEmailOnce = async (topUpDoc, eventKind, extraMessage = "") => {
  if (!topUpDoc?._id) return null;
  try {
    const claimed = await TopUpRequest.findOneAndUpdate(
      { _id: topUpDoc._id, emailSentEvents: { $ne: eventKind } },
      { $addToSet: { emailSentEvents: eventKind } },
      { new: true }
    );
    if (!claimed) return null;
    const owner = await User.findById(claimed.userId).select("email").lean().catch(() => null);
    if (!owner?.email) return null;
    return await sendWalletTopUpEmail(owner.email, { eventKind, topUp: claimed, extraMessage }).catch(() => null);
  } catch {
    return null;
  }
};

export const initiateSafepayTopUp = async (
  userId,
  {
    quoteReference = null,
    creditsRequested = null,
    clientExpectedPayablePkr = null,
    idempotencyKey = null,
    successUrl = null,
    cancelUrl = null,
  } = {}
) => {
  const user = await User.findById(userId).select("name email status role").lean();
  if (!user) throw topUpErr(404, "Account not found");

  const { quoteDoc, publicConfig } = await resolveAuthorizedTopUpQuote(userId, {
    quoteReference,
    creditsRequested,
    paymentMethod: "safepay",
    clientExpectedPayablePkr,
  });

  if (!publicConfig.methods.safepay.available) {
    throw topUpErr(503, publicConfig.methods.safepay.unavailableReason || "Safepay top-ups are currently unavailable", "SAFEPAY_UNAVAILABLE");
  }

  const cleanIdemKey =
    typeof idempotencyKey === "string" && idempotencyKey.trim()
      ? idempotencyKey.trim().slice(0, 128)
      : undefined;

  const requestHash = crypto
    .createHash("sha256")
    .update(JSON.stringify({ userId: String(userId), method: "safepay", credits: quoteDoc.requestedCredits, minor: quoteDoc.totalPayableMinor, policy: quoteDoc.policyVersion }))
    .digest("hex");

  if (cleanIdemKey) {
    const existing = await TopUpRequest.findOne({ userId, idempotencyKey: cleanIdemKey });
    if (existing) {
      if (existing.completedAt || existing.status === "completed") {
        return {
          topUp: sanitizeTopUpForResponse(existing),
          checkoutUrl: existing.safepayCheckoutUrl,
          trackerToken: existing.safepayTrackerToken,
          deduplicated: true,
        };
      }
      if (["pending_payment", "processing"].includes(existing.status) && existing.safepayCheckoutUrl) {
        return {
          topUp: sanitizeTopUpForResponse(existing),
          checkoutUrl: existing.safepayCheckoutUrl,
          trackerToken: existing.safepayTrackerToken,
          deduplicated: true,
        };
      }
    }
  }

  const topUpId = new mongoose.Types.ObjectId();
  const topUpReference = generateTopUpReference();
  const cfgBase = String(config.frontendUrl || "http://localhost:5173").replace(/\/+$/, "");
  const routePrefix = user.role === "node_participant" ? "/node" : "/client";
  const finalSuccessUrl = successUrl || `${cfgBase}${routePrefix}/wallet/topup/result?topup=${encodeURIComponent(topUpReference)}&mode=success`;
  const finalCancelUrl = cancelUrl || `${cfgBase}${routePrefix}/wallet/topup/result?topup=${encodeURIComponent(topUpReference)}&mode=cancel`;

  const session = await safepayProvider.createPaymentSession({
    orderId: topUpId,
    orderNumber: topUpReference,
    amountMinor: quoteDoc.totalPayableMinor,
    currency: "PKR",
    metadata: {
      purpose: "wallet_topup",
      client_id: String(userId),
      quote_ref: quoteDoc.quoteReference,
    },
  });

  const checkoutUrl = safepayProvider.createCheckoutUrl({
    trackerToken: session.trackerToken,
    tbt: session.tbt,
    orderNumber: topUpReference,
    successUrl: finalSuccessUrl,
    cancelUrl: finalCancelUrl,
  });

  try {
    const topUp = await TopUpRequest.create({
      _id: topUpId,
      userId,
      topUpReference,
      paymentPurpose: "wallet_topup",
      quoteReference: quoteDoc.quoteReference,
      policyVersion: quoteDoc.policyVersion,
      amount: quoteDoc.requestedCredits,
      creditsRequested: quoteDoc.requestedCredits,
      bonusCredits: quoteDoc.bonusCredits,
      totalCreditsToReceive: quoteDoc.totalCreditsToReceive,
      currency: "PKR",
      conversionRatePkrPerCredit: quoteDoc.conversionRatePkrPerCredit,
      subtotalPkr: quoteDoc.subtotalPkr,
      subtotalMinor: quoteDoc.subtotalMinor,
      feePkr: quoteDoc.feePkr,
      feeMinor: quoteDoc.feeMinor,
      expectedAmountPkr: quoteDoc.totalPayablePkr,
      expectedAmountMinor: quoteDoc.totalPayableMinor,
      paymentMethod: "safepay",
      paymentProvider: "safepay",
      referenceNumber: topUpReference,
      referenceKey: topUpReference,
      safepayTrackerToken: session.trackerToken,
      safepayEnvironment: session.environment,
      safepayCheckoutUrl: checkoutUrl,
      safepayLastState: session.trackerState,
      isSandbox: session.environment !== "production",
      status: "pending_payment",
      submittedAt: new Date(),
      idempotencyKey: cleanIdemKey,
      requestHash,
    });

    await TopUpQuote.updateOne(
      { _id: quoteDoc._id },
      { $set: { consumedAt: new Date(), topUpRequestId: topUp._id } }
    ).catch(() => {});

    return {
      topUp: sanitizeTopUpForResponse(topUp),
      checkoutUrl,
      trackerToken: session.trackerToken,
      deduplicated: false,
    };
  } catch (err) {
    if (err.code === 11000 && cleanIdemKey) {
      const concurrent = await TopUpRequest.findOne({ userId, idempotencyKey: cleanIdemKey });
      if (concurrent) {
        return {
          topUp: sanitizeTopUpForResponse(concurrent),
          checkoutUrl: concurrent.safepayCheckoutUrl,
          trackerToken: concurrent.safepayTrackerToken,
          deduplicated: true,
        };
      }
    }
    throw err;
  }
};

export const confirmPaidTopUpTransaction = async (
  topUpId,
  source = "safepay_verify",
  verifiedDetails = {}
) => {
  const outcome = await runTransaction(async (session) => {
    const claimed = await TopUpRequest.findOneAndUpdate(
      {
        _id: topUpId,
        completedAt: null,
        status: { $in: ["pending_payment", "processing", "failed", "cancelled"] },
      },
      {
        $set: {
          status: "processing",
          safepayLastCheckedAt: new Date(),
        },
      },
      { new: true, session }
    );

    if (!claimed) {
      const current = await TopUpRequest.findById(topUpId).session(session);
      if (!current) throw topUpErr(404, "Top-up request not found");
      return { topUp: current, newlySettled: false };
    }

    const expectedMinor = Number(claimed.expectedAmountMinor ?? toMinorUnits(claimed.expectedAmountPkr || 0, "PKR"));
    const verifiedMinor = Number.isInteger(verifiedDetails.amountMinor) ? verifiedDetails.amountMinor : expectedMinor;
    const verifiedCurrency = String(verifiedDetails.currency || claimed.currency || "PKR").toUpperCase();

    if (verifiedCurrency !== (claimed.currency || "PKR") || verifiedMinor !== expectedMinor) {
      claimed.reconciliationMismatch = true;
      claimed.reconciliationNote = `Amount/currency mismatch: expected ${expectedMinor} ${claimed.currency}, got ${verifiedMinor} ${verifiedCurrency}`;
      claimed.status = "failed";
      claimed.failedAt = new Date();
      await claimed.save({ session });
      throw topUpErr(409, claimed.reconciliationNote, "TOPUP_AMOUNT_MISMATCH");
    }

    // Ensure wallet exists cleanly before crediting
    let wallet = await Wallet.findOne({ userId: claimed.userId }).session(session);
    if (!wallet) {
      [wallet] = await Wallet.create([{ userId: claimed.userId, balance: 0 }], { session });
    }

    const creditsToCredit = Number(claimed.creditsRequested ?? claimed.amount);
    const bonusToCredit = Number(claimed.bonusCredits || 0);
    const verifiedPkr = fromMinorUnits(verifiedMinor, "PKR");
    const sandboxSuffix = claimed.isSandbox ? " (Sandbox)" : "";

    await addCredits({
      userId: claimed.userId,
      topUpId: claimed._id,
      category: "topup",
      amount: creditsToCredit,
      description: `Credit purchase — Safepay (${claimed.topUpReference})${sandboxSuffix}`,
      idempotencyKey: `topup:${claimed._id}`,
      withdrawable: false,
      metadata: {
        topUpId: String(claimed._id),
        topUpReference: claimed.topUpReference,
        paymentProvider: "safepay",
        paymentMethod: "safepay",
        trackerToken: claimed.safepayTrackerToken,
        quoteReference: claimed.quoteReference,
        policyVersion: claimed.policyVersion,
        verifiedAmountPkr: verifiedPkr,
        verifiedAmountMinor: verifiedMinor,
        currency: verifiedCurrency,
        creditsPurchased: creditsToCredit,
        bonusCredits: bonusToCredit,
        isSandbox: Boolean(claimed.isSandbox),
        source,
      },
      session,
    });

    const purchaseTx = await CreditTransaction.findOne({ idempotencyKey: `topup:${claimed._id}` })
      .select("_id")
      .session(session);

    let bonusTxId = null;
    if (bonusToCredit > 0) {
      await addCredits({
        userId: claimed.userId,
        topUpId: claimed._id,
        category: "promotional_bonus",
        amount: bonusToCredit,
        description: `Promotional credit bonus — Safepay top-up (${claimed.topUpReference})${sandboxSuffix}`,
        idempotencyKey: `topup-bonus:${claimed._id}`,
        withdrawable: false,
        metadata: {
          topUpId: String(claimed._id),
          topUpReference: claimed.topUpReference,
          paymentProvider: "safepay",
          bonusCredits: bonusToCredit,
          policyVersion: claimed.policyVersion,
          isSandbox: Boolean(claimed.isSandbox),
        },
        session,
      });
      const bonusTx = await CreditTransaction.findOne({ idempotencyKey: `topup-bonus:${claimed._id}` })
        .select("_id")
        .session(session);
      bonusTxId = bonusTx?._id || null;
    }

    const now = new Date();
    claimed.status = "completed";
    claimed.verifiedAt = now;
    claimed.completedAt = now;
    claimed.verifiedAmountMinor = verifiedMinor;
    claimed.verifiedAmountPkr = verifiedPkr;
    claimed.safepayLastState = verifiedDetails.state || "PAID";
    claimed.safepayLastCheckedAt = now;
    claimed.creditTransactionId = purchaseTx?._id || null;
    claimed.bonusTransactionId = bonusTxId;
    await claimed.save({ session });

    return { topUp: claimed, newlySettled: true };
  });

  if (outcome.newlySettled) {
    const settled = outcome.topUp;
    const totalCredited = normalizeCredits(settled.totalCreditsToReceive ?? settled.creditsRequested ?? settled.amount);
    emitUserEvent(settled.userId, "wallet:updated", {
      reason: "safepay_topup_completed",
      topUpId: String(settled._id),
      topUpReference: settled.topUpReference,
    });
    await notifyAndPush({
      userId: settled.userId,
      type: "topup_status",
      title: "Funds added to your wallet",
      message: `${totalCredited} credits added via Safepay (${settled.verifiedAmountPkr ?? settled.expectedAmountPkr} PKR, ref ${settled.topUpReference}).`,
      link: `/client/wallet`,
      relatedType: "topup",
      relatedId: settled._id,
      skipEmail: true,
      eventKey: `topup:${settled._id}:completed`,
    }).catch(() => {});

    void dispatchTopUpEmailOnce(settled, "safepay_completed");
  }

  return sanitizeTopUpForResponse(outcome.topUp);
};

export const verifyAndConfirmSafepayTopUp = async (
  topUpIdOrRef,
  { actorUserId = null, isAdmin = false, source = "manual_verify" } = {}
) => {
  const query = mongoose.isValidObjectId(topUpIdOrRef)
    ? { _id: topUpIdOrRef }
    : { topUpReference: String(topUpIdOrRef).trim() };
  const topUp = await TopUpRequest.findOne(query);
  if (!topUp) throw topUpErr(404, "Top-up request not found");
  if (!isAdmin && actorUserId && String(topUp.userId) !== String(actorUserId)) {
    throw topUpErr(403, "Forbidden: top-up belongs to another user");
  }
  if (topUp.paymentProvider !== "safepay") {
    return { verified: topUp.status === "completed" || topUp.status === "approved", topUp: sanitizeTopUpForResponse(topUp) };
  }
  if (topUp.completedAt || topUp.status === "completed") {
    return { verified: true, state: topUp.safepayLastState || "PAID", topUp: sanitizeTopUpForResponse(topUp) };
  }
  if (!topUp.safepayTrackerToken) {
    throw topUpErr(400, "No Safepay tracker token attached to top-up request");
  }

  const gateway = await safepayProvider.fetchPaymentStatus(topUp.safepayTrackerToken);
  const state = String(gateway.state || "").toUpperCase();
  const isPaid = state === "PAID" || state === "TRACKER_ENDED" || state === "SUCCEEDED";

  topUp.safepayLastState = state || topUp.safepayLastState;
  topUp.safepayLastCheckedAt = new Date();

  if (isPaid) {
    const updated = await confirmPaidTopUpTransaction(topUp._id, source, {
      state,
      currency: gateway.currency || topUp.currency,
      amountMinor: gateway.amountMinor,
    });
    return { verified: true, state, topUp: updated };
  }

  if (["FAILED", "DECLINED", "EXPIRED"].includes(state)) {
    topUp.status = "failed";
    topUp.failedAt = topUp.failedAt || new Date();
  }
  await topUp.save();
  return { verified: false, state, topUp: sanitizeTopUpForResponse(topUp) };
};

export const cancelSafepayTopUp = async (userId, topUpIdOrRef) => {
  const query = mongoose.isValidObjectId(topUpIdOrRef)
    ? { _id: topUpIdOrRef, userId }
    : { topUpReference: String(topUpIdOrRef).trim(), userId };
  const topUp = await TopUpRequest.findOne(query);
  if (!topUp) throw topUpErr(404, "Top-up request not found");
  if (topUp.completedAt || topUp.status === "completed") {
    throw topUpErr(409, "Completed top-ups cannot be cancelled");
  }
  topUp.status = "cancelled";
  topUp.cancelledAt = new Date();
  await topUp.save();
  return sanitizeTopUpForResponse(topUp);
};

export const handleTopUpWebhookEvent = async ({
  topUp,
  outcome,
  state,
  currency,
  amountMinor,
  eventType,
  eventId,
  paymentEvent,
}) => {
  paymentEvent.topUpId = topUp._id;
  paymentEvent.purpose = "wallet_topup";

  if (outcome === "succeeded") {
    const expectedMinor = Number(topUp.expectedAmountMinor ?? toMinorUnits(topUp.expectedAmountPkr || 0, "PKR"));
    if (
      !currency ||
      currency !== (topUp.currency || "PKR") ||
      !Number.isInteger(amountMinor) ||
      amountMinor !== expectedMinor
    ) {
      paymentEvent.processingStatus = "mismatch";
      paymentEvent.processingError = `Top-up amount/currency mismatch: expected ${expectedMinor} ${topUp.currency || "PKR"}, got ${amountMinor} ${currency}`;
      paymentEvent.processedAt = new Date();
      await paymentEvent.save();

      topUp.reconciliationMismatch = true;
      topUp.reconciliationNote = paymentEvent.processingError;
      await topUp.save();

      await AdminLog.create({
        adminId: topUp.userId,
        action: "SAFEPAY_TOPUP_MISMATCH",
        targetType: "wallet",
        targetId: topUp._id,
        details: paymentEvent.processingError,
      });

      return { duplicate: false, event: paymentEvent, topUp: sanitizeTopUpForResponse(topUp) };
    }

    const updated = await confirmPaidTopUpTransaction(topUp._id, "safepay_webhook", {
      state: String(state || "PAID"),
      currency,
      amountMinor,
    });
    paymentEvent.processingStatus = "processed";
    paymentEvent.processedAt = new Date();
    await paymentEvent.save();
    return { duplicate: false, event: paymentEvent, topUp: updated };
  }

  if (outcome === "failed") {
    if (topUp.status !== "completed") {
      topUp.status = "failed";
      topUp.failedAt = topUp.failedAt || new Date();
      topUp.safepayLastState = String(state || "FAILED");
      topUp.safepayLastCheckedAt = new Date();
      await topUp.save();
      emitUserEvent(topUp.userId, "wallet:updated", { reason: "topup_failed", topUpId: String(topUp._id) });
      await notifyAndPush({
        userId: topUp.userId,
        type: "topup_status",
        title: "Top-up payment failed",
        message: `Safepay payment failed for top-up ${topUp.topUpReference}. No funds were added.`,
        link: "/client/wallet",
        relatedType: "topup",
        relatedId: topUp._id,
        eventKey: `topup:${topUp._id}:failed:${eventId}`,
      }).catch(() => {});
    }
    paymentEvent.processingStatus = "processed";
    paymentEvent.processedAt = new Date();
    await paymentEvent.save();
    return { duplicate: false, event: paymentEvent, topUp: sanitizeTopUpForResponse(topUp) };
  }

  if (outcome === "refunded") {
    topUp.status = "refunded";
    topUp.refundedAt = topUp.refundedAt || new Date();
    topUp.safepayLastState = String(state || eventType.toUpperCase());
    topUp.safepayLastCheckedAt = new Date();
    await topUp.save();
    void dispatchTopUpEmailOnce(topUp, "topup_refunded");
    paymentEvent.processingStatus = "processed";
    paymentEvent.processedAt = new Date();
    await paymentEvent.save();
    return { duplicate: false, event: paymentEvent, topUp: sanitizeTopUpForResponse(topUp) };
  }

  paymentEvent.processingStatus = "ignored";
  paymentEvent.processedAt = new Date();
  await paymentEvent.save();
  return { duplicate: false, event: paymentEvent, topUp: sanitizeTopUpForResponse(topUp) };
};

export const generateTopUpReceiptText = (topUp, user = {}) => {
  const safe = sanitizeTopUpForResponse(topUp);
  return [
    "NETSHARE WALLET TOP-UP RECEIPT",
    "===============================",
    `Top-Up Reference : ${safe.topUpReference || safe._id}`,
    `Customer Email   : ${user.email || safe.userId}`,
    `Status           : ${safe.canonicalStatus.toUpperCase()}`,
    `Payment Method   : ${safe.paymentMethod}`,
    `Payment Provider : ${safe.paymentProvider}`,
    `Environment      : ${safe.isSandbox ? "Safepay Sandbox (Demo)" : safe.safepayEnvironment || "Standard"}`,
    `Quote Reference  : ${safe.quoteReference || "N/A"}`,
    `Policy Version   : ${safe.policyVersion || "N/A"}`,
    `Conversion Rate  : ${safe.conversionRatePkrPerCredit || 1} PKR / credit`,
    `Credits Requested: ${safe.creditsRequested ?? safe.amount} credits`,
    `Bonus Credits    : ${safe.bonusCredits || 0} credits`,
    `Total Credits    : ${safe.totalCreditsToReceive ?? safe.amount} credits`,
    `Subtotal PKR     : ${safe.subtotalPkr ?? safe.expectedAmountPkr ?? "N/A"} PKR`,
    `Applicable Fees  : ${safe.feePkr ?? 0} PKR`,
    `Verified Paid PKR: ${safe.verifiedAmountPkr ?? safe.expectedAmountPkr ?? "N/A"} PKR`,
    `Payment Ref      : ${safe.referenceNumber || "N/A"}`,
    ...(safe.safepayTrackerToken ? [`Safepay Tracker  : ${safe.safepayTrackerToken}`] : []),
    `Submitted At     : ${safe.submittedAt ? new Date(safe.submittedAt).toISOString() : new Date(safe.createdAt).toISOString()}`,
    ...(safe.completedAt ? [`Completed At     : ${new Date(safe.completedAt).toISOString()}`] : []),
    "",
    "Notes:",
    "- Purchased credits are usable for NetShare tasks & marketplace services and are non-withdrawable as node payout earnings.",
  ].join("\n");
};
