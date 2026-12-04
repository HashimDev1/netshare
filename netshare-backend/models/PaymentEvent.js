import mongoose from "mongoose";

const paymentEventSchema = new mongoose.Schema(
  {
    eventId: {
      type: String,
      required: true,
      unique: true,
    },
    provider: {
      type: String,
      enum: ["safepay"],
      default: "safepay",
    },
    eventType: {
      type: String,
      required: true,
    },
    trackerToken: {
      type: String,
      default: null,
      index: true,
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MarketplaceOrder",
      default: null,
      index: true,
    },
    signatureValid: {
      type: Boolean,
      required: true,
      default: false,
    },
    amountMinor: {
      type: Number,
      default: null,
    },
    currency: {
      type: String,
      default: null,
    },
    rawPayloadHash: {
      type: String,
      default: null,
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    processingStatus: {
      type: String,
      enum: ["received", "processed", "ignored", "mismatch", "failed"],
      default: "received",
    },
    processingError: {
      type: String,
      default: null,
    },
    deliveryAttempts: {
      type: Number,
      default: 1,
    },
    processedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

export default mongoose.model("PaymentEvent", paymentEventSchema);
