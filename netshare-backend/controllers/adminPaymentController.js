import mongoose from "mongoose";
import TopUpRequest from "../models/TopUpRequest.js";
import WithdrawalRequest from "../models/WithdrawalRequest.js";
import { reviewTopUp, reviewWithdrawal } from "../services/paymentService.js";
import { sanitizeTopUpForResponse, verifyAndConfirmSafepayTopUp } from "../services/safepayTopUpService.js";

const fail = (res, error) => res.status(error.status || 500).json({
  message: error.status ? error.message : "Payment review failed",
});

const statusFilter = (value, allowed) => allowed.includes(value) ? value : "pending";

const buildTopUpAdminQuery = (rawStatus) => {
  if (!rawStatus || rawStatus === "all") return {};
  if (rawStatus === "pending" || rawStatus === "pending_verification") {
    return { status: { $in: ["pending", "pending_verification"] } };
  }
  if (rawStatus === "approved" || rawStatus === "completed") {
    return { status: { $in: ["approved", "completed"] } };
  }
  if (["pending_payment", "processing", "failed", "cancelled", "rejected", "refunded"].includes(rawStatus)) {
    return { status: rawStatus };
  }
  return { status: { $in: ["pending", "pending_verification"] } };
};

export const listTopUps = async (req, res) => {
  try {
    const query = buildTopUpAdminQuery(req.query.status);
    const docs = await TopUpRequest.find(query)
      .populate("userId", "name email")
      .populate("reviewedBy", "name email")
      .sort({ createdAt: -1 })
      .limit(150);

    const proofHashes = docs.map((d) => d.proofHash).filter(Boolean);
    const hashCounts = new Map();
    if (proofHashes.length > 0) {
      const agg = await TopUpRequest.aggregate([
        { $match: { proofHash: { $in: proofHashes } } },
        { $group: { _id: "$proofHash", count: { $sum: 1 } } },
      ]);
      for (const row of agg) {
        hashCounts.set(String(row._id), Number(row.count || 0));
      }
    }

    const requests = docs.map((doc) => {
      const safe = sanitizeTopUpForResponse(doc);
      const count = doc.proofHash ? (hashCounts.get(String(doc.proofHash)) || 1) : 0;
      safe.duplicateProofCount = count;
      safe.suspiciousDuplicateReceipt = Boolean(doc.duplicateProofDetected || count > 1);
      return safe;
    });

    return res.json({ requests });
  } catch (error) { return fail(res, error); }
};

export const listWithdrawals = async (req, res) => {
  try {
    const requests = await WithdrawalRequest.find({ status: statusFilter(req.query.status,
      ["pending", "approved", "rejected", "processed"]) })
      .select("+accountDetails").populate("userId", "name email").sort({ createdAt: -1 }).limit(100);
    return res.json({ requests });
  } catch (error) { return fail(res, error); }
};

export const getTopUpProof = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid top-up request ID" });
    }
    const request = await TopUpRequest.findById(req.params.id).select("+proofData");
    if (!request) return res.status(404).json({ message: "Top-up request not found" });
    if (!request.proofData || !request.proofMime) {
      return res.status(404).json({ message: "No manual proof attached for this top-up" });
    }
    res.set("Content-Type", request.proofMime);
    res.set("Content-Length", String(request.proofSize));
    res.set("Content-Disposition", `attachment; filename="topup-${request._id}.${request.proofMime === "application/pdf" ? "pdf" : request.proofMime === "image/png" ? "png" : "jpg"}"`);
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "no-store");
    return res.send(request.proofData);
  } catch (error) { return fail(res, error); }
};

export const decideTopUp = (decision) => async (req, res) => {
  try {
    const request = await reviewTopUp(req.params.id, req.user._id, decision, req.body?.adminNote);
    return res.json({ request });
  } catch (error) { return fail(res, error); }
};

export const reconcileTopUpPayment = async (req, res) => {
  try {
    const result = await verifyAndConfirmSafepayTopUp(req.params.id, {
      actorUserId: req.user._id,
      isAdmin: true,
      source: "admin_reconcile",
    });
    return res.json(result);
  } catch (error) { return fail(res, error); }
};

export const decideWithdrawal = (decision) => async (req, res) => {
  try {
    const request = await reviewWithdrawal(req.params.id, req.user._id, decision, req.body?.adminNote);
    return res.json({ request });
  } catch (error) { return fail(res, error); }
};
