import mongoose from "mongoose";

const digitalInventoryItemSchema = new mongoose.Schema(
  {
    deliveryType: {
      type: String,
      enum: ["voucher_code", "account_login", "license_key", "access_link"],
      default: "voucher_code",
    },
    label: {
      type: String,
      default: "",
      trim: true,
    },
    code: {
      type: String,
      default: "",
      trim: true,
    },
    loginEmail: {
      type: String,
      default: "",
      trim: true,
    },
    loginPassword: {
      type: String,
      default: "",
    },
    accessUrl: {
      type: String,
      default: "",
      trim: true,
    },
    notes: {
      type: String,
      default: "",
      trim: true,
    },
    expiryDate: {
      type: Date,
      default: null,
    },
    licenseTerms: {
      type: String,
      default: "",
      trim: true,
    },
    isDemo: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ["available", "reserved", "assigned", "disabled", "revoked"],
      default: "available",
    },
    assignedOrderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MarketplaceOrder",
      default: null,
    },
    assignedUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    assignedAt: {
      type: Date,
      default: null,
    },
  },
  { _id: true, timestamps: true }
);

const marketplaceProductSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    description: {
      type: String,
      required: true,
    },

    category: {
      type: String,
      enum: [
        "subscription",
        "digital_tool",
        "voucher",
        "software",
        "testing_service",
        "monitoring_plan",
        "credit_pack",
        "other",
      ],
      default: "other",
    },

    requiredCredits: {
      type: Number,
      required: true,
      min: 1,
    },

    pricePkr: {
      type: Number,
      default: null,
      min: 1,
    },

    currency: {
      type: String,
      enum: ["PKR"],
      default: "PKR",
    },

    fulfillmentType: {
      type: String,
      enum: ["digital_good", "credit_topup", "task_service", "monitor_service"],
      default: "digital_good",
    },

    creditGrant: {
      type: Number,
      default: 0,
      min: 0,
    },

    serviceType: {
      type: String,
      default: null,
    },

    allowsQuantity: {
      type: Boolean,
      default: true,
    },

    maxQuantity: {
      type: Number,
      default: 20,
      min: 1,
      max: 100,
    },

    requiresTargetConfig: {
      type: Boolean,
      default: false,
    },

    commissionBps: {
      type: Number,
      default: 1500,
      min: 0,
      max: 10000,
    },

    imageUrl: {
      type: String,
      default: "",
    },

    stock: {
      type: Number,
      default: 10,
    },

    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
    },

    deliveryInstructions: {
      type: String,
      default: "",
      trim: true,
    },

    isDemo: {
      type: Boolean,
      default: false,
    },

    digitalInventory: {
      type: [digitalInventoryItemSchema],
      default: [],
      select: false,
    },
  },
  { timestamps: true }
);

export default mongoose.model(
  "MarketplaceProduct",
  marketplaceProductSchema
);