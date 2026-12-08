import mongoose from "mongoose";

const walletSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },

    balance: {
      type: Number,
      default: 0,
    },

    earnedCredits: {
      type: Number,
      default: 0,
    },

    // Earned node rewards available for payout; excludes top-ups/demo credits.
    withdrawableCredits: {
      type: Number,
      default: 0,
      min: 0,
    },

    spentCredits: {
      type: Number,
      default: 0,
    },

    purchasedCredits: {
      type: Number,
      default: 0,
      min: 0,
    },

    promotionalCredits: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Exact integer centicredit subunits (1 credit = 100 subunits) to eliminate floating-point drift.
    balanceSubunits: {
      type: Number,
      default: null,
    },

    earnedSubunits: {
      type: Number,
      default: null,
    },

    withdrawableSubunits: {
      type: Number,
      default: null,
      min: 0,
    },

    spentSubunits: {
      type: Number,
      default: null,
    },

    purchasedSubunits: {
      type: Number,
      default: null,
      min: 0,
    },

    promotionalSubunits: {
      type: Number,
      default: null,
      min: 0,
    },
  },
  { timestamps: true }
);

export default mongoose.model("Wallet", walletSchema);
