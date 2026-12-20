import mongoose from 'mongoose';

const pricingPolicySchema = new mongoose.Schema(
  {
    version: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    nodeRevenueSharePercent: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
      default: 70,
    },
    platformRevenueSharePercent: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
      default: 30,
    },
    pkrPerCredit: {
      type: Number,
      required: true,
      min: 0.01,
      default: 1,
    },
    serviceBaseCredits: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({
        PUBLIC_DATA_FETCH: 8,
        performance_testing: 8,
        performance_testing_pageload: 14,
        accessibility_testing: 9,
        localization_testing: 9,
        SSL_CERTIFICATE_CHECK: 6,
        BROWSER_PAGE_INSPECT: 12,
        INTELLIGENCE_DOCUMENT_FETCH: 10,
      }),
    },
    regionMultipliers: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({
        pakistan: 1,
        india: 0.98,
        uae: 1.15,
        usa: 1.2,
        uk: 1.18,
      }),
    },
    defaultRegionMultiplier: {
      type: Number,
      min: 0.1,
      max: 10,
      default: 1.1,
    },
    bandwidthCreditsPerMB: {
      type: Number,
      min: 0,
      max: 100,
      default: 0.5,
    },
    limits: {
      minCreditsPerExecution: { type: Number, min: 1, default: 1 },
      maxCreditsPerExecution: { type: Number, min: 1, default: 500 },
      maxExecutionsPerTask: { type: Number, min: 1, max: 100, default: 100 },
    },
    topUpSettings: {
      pkrPerPurchasedCredit: { type: Number, min: 0.01, default: 1 },
      minTopUpCredits: { type: Number, min: 1, default: 50 },
      maxTopUpCredits: { type: Number, min: 1, default: 100000 },
      creditPackages: {
        type: [
          {
            credits: { type: Number, required: true, min: 1 },
            bonusCredits: { type: Number, default: 0, min: 0 },
            label: { type: String, trim: true, default: '' },
            _id: false,
          },
        ],
        default: () => [
          { credits: 100, bonusCredits: 0, label: 'Starter' },
          { credits: 500, bonusCredits: 0, label: 'Standard' },
          { credits: 1000, bonusCredits: 0, label: 'Growth' },
          { credits: 2500, bonusCredits: 0, label: 'Team' },
          { credits: 5000, bonusCredits: 0, label: 'Scale' },
          { credits: 10000, bonusCredits: 0, label: 'Enterprise' },
        ],
      },
      safepayEnabled: { type: Boolean, default: true },
      manualTransferEnabled: { type: Boolean, default: true },
      fees: {
        safepayPercent: { type: Number, min: 0, max: 50, default: 0 },
        safepayFixedPkr: { type: Number, min: 0, default: 0 },
        manualPercent: { type: Number, min: 0, max: 50, default: 0 },
        manualFixedPkr: { type: Number, min: 0, default: 0 },
      },
      bankDestination: {
        bankName: { type: String, trim: true, maxlength: 120, default: '' },
        accountTitle: { type: String, trim: true, maxlength: 120, default: '' },
        accountNumber: { type: String, trim: true, maxlength: 64, default: '' },
        iban: { type: String, trim: true, maxlength: 64, default: '' },
        branchCode: { type: String, trim: true, maxlength: 32, default: '' },
        instructions: { type: String, trim: true, maxlength: 500, default: '' },
      },
    },
    changeNote: {
      type: String,
      trim: true,
      maxlength: 500,
      default: 'Initial configurable revenue-sharing pricing policy',
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  { timestamps: true }
);

export default mongoose.model('PricingPolicy', pricingPolicySchema);
