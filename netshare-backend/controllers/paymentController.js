import mongoose from "mongoose";
import TopUpRequest from "../models/TopUpRequest.js";
import WithdrawalRequest from "../models/WithdrawalRequest.js";
import User from "../models/User.js";
import { createTopUp, createWithdrawal } from "../services/paymentService.js";
import { buildTopUpPublicConfig, createAuthorizedTopUpQuote } from "../services/topUpPricingService.js";
import {
  cancelSafepayTopUp,
  generateTopUpReceiptText,
  initiateSafepayTopUp,
  sanitizeTopUpForResponse,
  verifyAndConfirmSafepayTopUp,
} from "../services/safepayTopUpService.js";

const fail = (res, error) => res.status(error.status || 500).json({
  message: error.status ? error.message : "Payment operation failed",
  ...(error.code ? { code: error.code } : {}),
});

export const getTopUpConfig = async (req, res) => {
  try {
    const configPayload = await buildTopUpPublicConfig();
    return res.json(configPayload);
  } catch (error) {
    return fail(res, error);
  }
};

export const createTopUpQuote = async (req, res) => {
  try {
    const { creditsRequested, amount, paymentMethod = "safepay" } = req.body || {};
    const result = await createAuthorizedTopUpQuote(req.user._id, {
      creditsRequested: creditsRequested ?? amount,
      paymentMethod,
    });
    return res.json(result);
  } catch (error) {
    return fail(res, error);
  }
};

export const initiateSafepayWalletTopUp = async (req, res) => {
  try {
    const {
      quoteReference = null,
      creditsRequested = null,
      amount = null,
      expectedAmountPkr = null,
      successUrl = null,
      cancelUrl = null,
    } = req.body || {};
    const idempotencyKey = req.headers["idempotency-key"] || req.body?.idempotencyKey || null;
    const result = await initiateSafepayTopUp(req.user._id, {
      quoteReference,
      creditsRequested: creditsRequested ?? amount,
      clientExpectedPayablePkr: expectedAmountPkr,
      idempotencyKey,
      successUrl,
      cancelUrl,
    });
    return res.status(result.deduplicated ? 200 : 201).json({
      message: result.deduplicated
        ? "Existing Safepay wallet checkout returned"
        : "Safepay wallet checkout session created",
      ...result,
    });
  } catch (error) {
    return fail(res, error);
  }
};

export const submitTopUp = async (req, res) => {
  try {
    const request = await createTopUp(req.user._id, req.body);
    return res.status(201).json({ request: sanitizeTopUpForResponse(request) });
  } catch (error) { return fail(res, error); }
};

export const myTopUps = async (req, res) => {
  try {
    const requests = await TopUpRequest.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .limit(100);
    return res.json({ requests: requests.map((r) => sanitizeTopUpForResponse(r)) });
  } catch (error) { return fail(res, error); }
};

export const getMyTopUpById = async (req, res) => {
  try {
    const idOrRef = String(req.params.id || "").trim();
    const query = mongoose.isValidObjectId(idOrRef)
      ? { _id: idOrRef }
      : { topUpReference: idOrRef };
    const doc = await TopUpRequest.findOne(query);
    if (!doc) return res.status(404).json({ message: "Top-up request not found" });
    if (req.user.role !== "admin" && String(doc.userId) !== String(req.user._id)) {
      return res.status(403).json({ message: "Forbidden: top-up belongs to another user" });
    }
    return res.json({ request: sanitizeTopUpForResponse(doc) });
  } catch (error) { return fail(res, error); }
};

export const verifyMyTopUpPayment = async (req, res) => {
  try {
    const result = await verifyAndConfirmSafepayTopUp(req.params.id, {
      actorUserId: req.user._id,
      isAdmin: req.user.role === "admin",
      source: "client_verify",
    });
    return res.json({
      message: result.verified ? "Payment verified and credits settled" : "Payment not yet paid at gateway",
      ...result,
    });
  } catch (error) { return fail(res, error); }
};

export const cancelMyTopUpPayment = async (req, res) => {
  try {
    const topUp = await cancelSafepayTopUp(req.user._id, req.params.id);
    return res.json({ message: "Top-up payment cancelled", topUp });
  } catch (error) { return fail(res, error); }
};

export const downloadMyTopUpReceipt = async (req, res) => {
  try {
    const idOrRef = String(req.params.id || "").trim();
    const query = mongoose.isValidObjectId(idOrRef)
      ? { _id: idOrRef }
      : { topUpReference: idOrRef };
    const doc = await TopUpRequest.findOne(query);
    if (!doc) return res.status(404).json({ message: "Top-up request not found" });
    if (req.user.role !== "admin" && String(doc.userId) !== String(req.user._id)) {
      return res.status(403).json({ message: "Forbidden: receipt belongs to another user" });
    }
    const owner = await User.findById(doc.userId).select("email name").lean().catch(() => null);
    const content = generateTopUpReceiptText(doc, owner || {});
    res.set("Content-Type", "text/plain; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="topup-receipt-${doc.topUpReference || doc._id}.txt"`);
    res.set("Cache-Control", "no-store");
    return res.send(content);
  } catch (error) { return fail(res, error); }
};

export const submitWithdrawal = async (req, res) => {
  try {
    if (!["node_participant", "both"].includes(req.user.role)) {
      return res.status(403).json({ message: "Node participant role required" });
    }
    const request = await createWithdrawal(req.user._id, req.body);
    const body = request.toObject();
    delete body.accountDetails;
    return res.status(201).json({ request: body });
  } catch (error) { return fail(res, error); }
};

export const myWithdrawals = async (req, res) => {
  try {
    const requests = await WithdrawalRequest.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(100);
    return res.json({ requests, withdrawals: requests });
  } catch (error) { return fail(res, error); }
};
