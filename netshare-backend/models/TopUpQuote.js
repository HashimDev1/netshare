import mongoose from "mongoose";

const topUpQuoteSchema = new mongoose.Schema(
  {
    quoteReference: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    paymentMethod: {
      type: String,
      enum: ["safepay", "bank_transfer", "easypaisa", "jazzcash"],
      required: true,
    },
    requestedCredits: {
      type: Number,
      required: true,
      min: 1,
    },
    bonusCredits: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalCreditsToReceive: {
      type: Number,
      required: true,
      min: 1,
    },
    conversionRatePkrPerCredit: {
      type: Number,
      required: true,
      min: 0.01,
    },
    subtotalPkr: {
      type: Number,
      required: true,
      min: 0,
    },
    subtotalMinor: {
      type: Number,
      required: true,
      min: 0,
    },
    feePkr: {
      type: Number,
      default: 0,
      min: 0,
    },
    feeMinor: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalPayablePkr: {
      type: Number,
      required: true,
      min: 0,
    },
    totalPayableMinor: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      default: "PKR",
      trim: true,
      uppercase: true,
    },
    policyVersion: {
      type: String,
      required: true,
      trim: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    topUpRequestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "TopUpRequest",
      default: null,
    },
  },
  { timestamps: true }
);

export default mongoose.model("TopUpQuote", topUpQuoteSchema);
