import mongoose from "mongoose";

const creditTransactionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    taskId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "TestingTask",
      default: null,
    },

    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MarketplaceOrder",
      default: null,
    },

    category: {
      type: String,
      enum: [
        "client_payment",
        "marketplace_order",
        "task_charge",
        "node_reward",
        "platform_commission",
        "refund",
        "withdrawal",
        "topup",
        "other",
      ],
      default: "other",
    },

    currency: {
      type: String,
      default: "CREDITS",
    },

    amountMinor: {
      type: Number,
      default: null,
    },

    provider: {
      type: String,
      default: "internal",
    },

    type: {
      type: String,
      enum: ["credit", "debit"],
      required: true,
    },

    amount: {
      type: Number,
      required: true,
    },

    description: {
      type: String,
      required: true,
    },

    status: {
      type: String,
      enum: ["completed", "pending", "failed"],
      default: "completed",
    },
    idempotencyKey: {
      type: String,
      default: undefined,
    },
  },
  { timestamps: true }
);

// Only string keys participate, so legacy/null transactions remain valid while
// duplicate financial operations are rejected at the database boundary.
creditTransactionSchema.index(
  { idempotencyKey: 1 },
  { name: "idempotencyKey_1", unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }
);

export default mongoose.model("CreditTransaction", creditTransactionSchema);
