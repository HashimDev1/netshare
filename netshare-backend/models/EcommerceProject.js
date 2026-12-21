import mongoose from 'mongoose';

const alertRulesSchema = new mongoose.Schema({
  priceBelowMinorUnits: { type: Number, min: 0, default: null },
  priceDropPercent: { type: Number, min: 0.1, max: 99, default: null },
  priceIncreaseEnabled: { type: Boolean, default: false },
  restockAlert: { type: Boolean, default: true },
  outOfStockAlert: { type: Boolean, default: true },
  cooldownMinutes: { type: Number, min: 0, max: 10080, default: 60 },
}, { _id: false });

const ecommerceProjectSchema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 1000, default: null },
  targetRegion: { type: String, trim: true, default: 'Pakistan' },
  // null = same as the page: each monitor uses the currency its own page shows.
  currency: { type: String, uppercase: true, trim: true, maxlength: 3, default: null },
  intervalMinutes: { type: Number, min: 5, max: 1440, default: 60 },
  maxRunsPerMonitor: { type: Number, min: 1, max: 500, default: 24 },
  maxCreditBudget: { type: Number, min: 0, max: 500000, default: 0 },
  defaultAlertRules: { type: alertRulesSchema, default: () => ({}) },
  status: {
    type: String,
    enum: ['active', 'paused', 'archived'],
    default: 'active',
    index: true,
  },
  deletedAt: { type: Date, default: null },
}, { timestamps: true });

ecommerceProjectSchema.index({ clientId: 1, deletedAt: 1, updatedAt: -1 });
ecommerceProjectSchema.index({ clientId: 1, status: 1, createdAt: -1 });

export default mongoose.model('EcommerceProject', ecommerceProjectSchema);
