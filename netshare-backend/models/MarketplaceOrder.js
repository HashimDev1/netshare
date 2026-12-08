import mongoose from "mongoose";

const deliveredItemSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MarketplaceProduct",
      default: null,
    },
    lineItemIndex: {
      type: Number,
      default: 0,
    },
    productName: {
      type: String,
      default: "",
    },
    deliveryType: {
      type: String,
      enum: ["voucher_code", "account_login", "license_key", "access_link"],
      default: "voucher_code",
    },
    label: {
      type: String,
      default: "",
    },
    code: {
      type: String,
      default: "",
    },
    loginEmail: {
      type: String,
      default: "",
    },
    loginPassword: {
      type: String,
      default: "",
    },
    accessUrl: {
      type: String,
      default: "",
    },
    notes: {
      type: String,
      default: "",
    },
    expiryDate: {
      type: Date,
      default: null,
    },
    licenseTerms: {
      type: String,
      default: "",
    },
    subscriptionReference: {
      type: String,
      default: undefined,
    },
    activationTimestamp: {
      type: Date,
      default: null,
    },
    generatedTokenHash: {
      type: String,
      default: undefined,
    },
    isDemo: {
      type: Boolean,
      default: false,
    },
    source: {
      type: String,
      enum: ["inventory_vault", "admin_fulfillment", "demo_auto_generator"],
      default: "admin_fulfillment",
    },
    deliveredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    deliveredAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const orderLineItemSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MarketplaceProduct",
      required: true,
    },
    name: {
      type: String,
      required: true,
    },
    description: {
      type: String,
      default: "",
    },
    category: {
      type: String,
      default: "other",
    },
    fulfillmentType: {
      type: String,
      enum: ["digital_good", "credit_topup", "task_service", "monitor_service"],
      default: "digital_good",
    },
    serviceType: {
      type: String,
      default: null,
    },
    creditGrant: {
      type: Number,
      default: 0,
    },
    allowsQuantity: {
      type: Boolean,
      default: true,
    },
    configSnapshot: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    configKey: {
      type: String,
      default: "default",
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
    },
    unitPricePkr: {
      type: Number,
      required: true,
      min: 0,
    },
    unitPriceMinor: {
      type: Number,
      required: true,
      min: 0,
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
    commissionBps: {
      type: Number,
      default: 1500,
    },
    commissionMinor: {
      type: Number,
      default: 0,
    },
    nodeRewardPoolMinor: {
      type: Number,
      default: 0,
    },
  },
  { _id: false }
);

const marketplaceOrderSchema = new mongoose.Schema(
  {
    orderNumber: {
      type: String,
      default: undefined,
    },

    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    // Legacy single-item credit purchase fields (kept for full compatibility)
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MarketplaceProduct",
      default: null,
    },

    productName: {
      type: String,
      default: "",
    },

    creditsSpent: {
      type: Number,
      default: 0,
    },

    // Unified multi-item service/product checkout fields
    items: {
      type: [orderLineItemSchema],
      default: [],
    },

    currency: {
      type: String,
      enum: ["PKR", "CREDITS"],
      default: "PKR",
    },

    subtotalPkr: {
      type: Number,
      default: 0,
    },

    subtotalMinor: {
      type: Number,
      default: 0,
    },

    discountPkr: {
      type: Number,
      default: 0,
    },

    discountMinor: {
      type: Number,
      default: 0,
    },

    totalPkr: {
      type: Number,
      default: 0,
    },

    totalMinor: {
      type: Number,
      default: 0,
    },

    paymentProvider: {
      type: String,
      enum: ["credits", "safepay"],
      default: "credits",
    },

    safepayTrackerToken: {
      type: String,
      default: null,
      index: true,
    },

    safepayEnvironment: {
      type: String,
      enum: ["sandbox", "production", null],
      default: null,
    },

    safepayCheckoutUrl: {
      type: String,
      default: null,
    },

    safepayIntent: {
      type: String,
      default: null,
    },

    safepayLastCheckedAt: {
      type: Date,
      default: null,
    },

    safepayLastState: {
      type: String,
      default: null,
    },

    paymentStatus: {
      type: String,
      enum: ["pending", "processing", "paid", "failed", "cancelled", "refunded"],
      default: "pending",
    },

    orderStatus: {
      type: String,
      enum: [
        "pending_payment",
        "confirmed",
        "processing",
        "completed",
        "partially_completed",
        "cancelled",
        "refunded",
      ],
      default: "confirmed",
    },

    status: {
      type: String,
      enum: [
        "pending",
        "pending_payment",
        "confirmed",
        "processing",
        "fulfilled",
        "completed",
        "partially_completed",
        "cancelled",
        "rejected",
        "refunded",
      ],
      default: "pending",
    },

    idempotencyKey: {
      type: String,
      default: undefined,
    },

    requestHash: {
      type: String,
      default: null,
    },

    customerSnapshot: {
      name: { type: String, default: "" },
      email: { type: String, default: "" },
    },

    reconciliationMismatch: {
      type: Boolean,
      default: false,
    },

    reconciliationNote: {
      type: String,
      default: "",
    },

    paidAt: {
      type: Date,
      default: null,
    },

    activatedAt: {
      type: Date,
      default: null,
    },

    activatedTasks: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "TestingTask",
      },
    ],

    ledgerRecordedAt: {
      type: Date,
      default: null,
    },

    paymentTransactionIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "CreditTransaction",
      },
    ],

    platformCommissionMinor: {
      type: Number,
      default: 0,
    },

    nodeRewardPoolMinor: {
      type: Number,
      default: 0,
    },

    fulfilmentNote: {
      type: String,
      default: "",
    },

    deliveryStatus: {
      type: String,
      enum: ["not_applicable", "pending_delivery", "partially_delivered", "delivered", "fulfillment_failed"],
      default: "not_applicable",
    },

    deliveredItems: {
      type: [deliveredItemSchema],
      default: [],
    },

    fulfillmentEmailSentAt: {
      type: Date,
      default: null,
    },

    digitalDeliveredEmailSentAt: {
      type: Date,
      default: null,
    },

    fulfilledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    fulfilledAt: {
      type: Date,
      default: null,
    },

    checkoutSource: {
      type: String,
      enum: ["cart", "direct_buy_now"],
      default: "cart",
    },

    purchasedCartItemIds: {
      type: [String],
      default: [],
    },

    isDemoOrder: {
      type: Boolean,
      default: false,
    },

    refundedAt: {
      type: Date,
      default: null,
    },

    refundedCredits: {
      type: Number,
      default: 0,
    },

    refundTransactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CreditTransaction",
      default: null,
    },
  },
  { timestamps: true }
);

marketplaceOrderSchema.index(
  { orderNumber: 1 },
  {
    name: "orderNumber_unique_1",
    unique: true,
    partialFilterExpression: { orderNumber: { $type: "string" } },
  }
);

marketplaceOrderSchema.index(
  { userId: 1, idempotencyKey: 1 },
  {
    name: "order_user_idempotency_unique_1",
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  }
);

marketplaceOrderSchema.index(
  { "deliveredItems.subscriptionReference": 1 },
  {
    name: "order_delivered_subref_unique_1",
    unique: true,
    partialFilterExpression: { "deliveredItems.subscriptionReference": { $type: "string" } },
  }
);

marketplaceOrderSchema.index(
  { "deliveredItems.generatedTokenHash": 1 },
  {
    name: "order_delivered_tokenhash_unique_1",
    unique: true,
    partialFilterExpression: { "deliveredItems.generatedTokenHash": { $type: "string" } },
  }
);

export default mongoose.model("MarketplaceOrder", marketplaceOrderSchema);
