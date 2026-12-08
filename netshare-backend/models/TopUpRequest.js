import mongoose from "mongoose";

const topUpRequestSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    topUpReference: { type: String, trim: true, default: undefined },
    paymentPurpose: { type: String, enum: ["wallet_topup"], default: "wallet_topup" },
    quoteReference: { type: String, trim: true, default: null, index: true },
    policyVersion: { type: String, trim: true, default: "rule-v1" },
    amount: { type: Number, required: true, min: 1 },
    creditsRequested: { type: Number, min: 1, default: null },
    bonusCredits: { type: Number, min: 0, default: 0 },
    totalCreditsToReceive: { type: Number, min: 1, default: null },
    currency: { type: String, default: "PKR", trim: true, uppercase: true },
    conversionRatePkrPerCredit: { type: Number, min: 0.01, default: 1 },
    subtotalPkr: { type: Number, min: 0, default: null },
    subtotalMinor: { type: Number, min: 0, default: null },
    feePkr: { type: Number, min: 0, default: 0 },
    feeMinor: { type: Number, min: 0, default: 0 },
    expectedAmountPkr: { type: Number, min: 0, default: null },
    expectedAmountMinor: { type: Number, min: 0, default: null },
    verifiedAmountPkr: { type: Number, min: 0, default: null },
    verifiedAmountMinor: { type: Number, min: 0, default: null },
    paymentMethod: {
      type: String,
      enum: ["safepay", "bank_transfer", "easypaisa", "jazzcash"],
      required: true,
    },
    paymentProvider: {
      type: String,
      enum: ["safepay", "manual_bank"],
      default: "manual_bank",
      index: true,
    },
    referenceNumber: { type: String, required: true, trim: true },
    referenceKey: { type: String, required: true },
    proofMime: { type: String, enum: ["image/jpeg", "image/png", "application/pdf"], default: undefined },
    proofSize: { type: Number, default: 0 },
    proofData: { type: Buffer, default: undefined, select: false },
    proofHash: { type: String, trim: true, default: null, index: true },
    duplicateProofDetected: { type: Boolean, default: false },
    safepayTrackerToken: { type: String, trim: true, default: null, index: true },
    safepayEnvironment: { type: String, enum: ["sandbox", "production"], default: "sandbox" },
    safepayCheckoutUrl: { type: String, default: null },
    safepayLastState: { type: String, default: null },
    safepayLastCheckedAt: { type: Date, default: null },
    isSandbox: { type: Boolean, default: false },
    reconciliationMismatch: { type: Boolean, default: false },
    reconciliationNote: { type: String, default: "" },
    status: {
      type: String,
      enum: [
        "pending_payment",
        "pending_verification",
        "processing",
        "completed",
        "failed",
        "cancelled",
        "rejected",
        "refunded",
        "pending",
        "approved",
      ],
      default: "pending_verification",
      index: true,
    },
    needsAdditionalInfo: { type: Boolean, default: false },
    requestedInfoNote: { type: String, default: "" },
    requestedInfoAt: { type: Date, default: null },
    adminNote: { type: String, default: "" },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reviewedAt: { type: Date, default: null },
    submittedAt: { type: Date, default: Date.now },
    verifiedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null },
    creditTransactionId: { type: mongoose.Schema.Types.ObjectId, ref: "CreditTransaction", default: null },
    bonusTransactionId: { type: mongoose.Schema.Types.ObjectId, ref: "CreditTransaction", default: null },
    idempotencyKey: { type: String, trim: true, default: undefined },
    requestHash: { type: String, trim: true, default: null },
    emailSentEvents: { type: [String], default: [] },
  },
  { timestamps: true }
);

topUpRequestSchema.index({ referenceKey: 1 }, { unique: true });
topUpRequestSchema.index(
  { topUpReference: 1 },
  { name: "topUpReference_1", unique: true, partialFilterExpression: { topUpReference: { $type: "string" } } }
);
topUpRequestSchema.index(
  { userId: 1, idempotencyKey: 1 },
  { name: "userId_1_idempotencyKey_1", unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }
);

export default mongoose.model("TopUpRequest", topUpRequestSchema);
