import mongoose from 'mongoose';

const ecommerceMonitorSchema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  clientRequestKey: { type: String, maxlength: 100, default: undefined },
  requestHash: { type: String, match: /^[a-f0-9]{64}$/, default: undefined },
  productName: { type: String, required: true, trim: true, maxlength: 120 },
  productUrl: { type: String, required: true, maxlength: 2048 },
  targetRegion: { type: String, required: true, trim: true, maxlength: 80 },
  priceFieldPath: { type: String, required: true, maxlength: 256 },
  stockFieldPath: { type: String, default: null, maxlength: 256 },
  currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
  currencyFractionDigits: { type: Number, required: true, min: 0, max: 4 },

  intervalMinutes: { type: Number, required: true, min: 5, max: 1440 },
  maxRuns: { type: Number, required: true, min: 1, max: 500 },

  perRunCredits: { type: Number, required: true, min: 1 },
  creditBudget: { type: Number, required: true, min: 1 },
  availableCredits: { type: Number, required: true, min: 0 },
  inFlightCredits: { type: Number, default: 0, min: 0 },
  spentCredits: { type: Number, default: 0, min: 0 },
  refundedCredits: { type: Number, default: 0, min: 0 },
  pricingSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },

  scheduledRuns: { type: Number, default: 0, min: 0 },
  inFlightRuns: { type: Number, default: 0, min: 0, max: 1 },
  completedRuns: { type: Number, default: 0, min: 0 },
  failedRuns: { type: Number, default: 0, min: 0 },

  currentPriceMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  previousPriceMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  originalPriceMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  discountPercent: { type: Number, default: null, min: 0, max: 100 },
  promotionText: { type: String, default: null, maxlength: 160 },
  priceDirection: { type: String, enum: ['initial', 'increase', 'decrease', 'unchanged'], default: null },
  priceChangeBasisPoints: { type: Number, default: null, min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER },
  stockAvailable: { type: Boolean, default: null },
  previousStockAvailable: { type: Boolean, default: null },
  websiteDomain: { type: String, default: null, maxlength: 255 },
  extractedTitle: { type: String, default: null, maxlength: 240 },
  productImageUrl: { type: String, default: null, maxlength: 1024 },
  productDescription: { type: String, default: null, maxlength: 600 },
  brand: { type: String, default: null, maxlength: 120 },
  model: { type: String, default: null, maxlength: 120 },
  variant: { type: String, default: null, maxlength: 160 },
  seller: { type: String, default: null, maxlength: 160 },
  warrantyInfo: { type: String, default: null, maxlength: 240 },
  deliveryInfo: { type: String, default: null, maxlength: 240 },
  specifications: { type: mongoose.Schema.Types.Mixed, default: null },
  lastDescriptionHash: { type: String, default: null, match: /^[a-f0-9]{64}$/ },
  descriptionChanged: { type: Boolean, default: false },
  lastFailureCategory: { type: String, default: null, maxlength: 64 },
  lastErrorReason: { type: String, default: null, maxlength: 1000 },
  lastObservedAt: { type: Date, default: null },
  lastRunAt: { type: Date, default: null },

  status: { type: String, enum: ['active', 'paused', 'completed', 'budget_exhausted', 'cancelled'], default: 'active', index: true },
  pausedAt: { type: Date, default: null },
  nextRunAt: { type: Date, default: null, index: true },
  terminalAt: { type: Date, default: null },
}, { timestamps: true });

ecommerceMonitorSchema.index({ status: 1, nextRunAt: 1 });
ecommerceMonitorSchema.index({ clientId: 1, createdAt: -1 });
ecommerceMonitorSchema.index({ clientId: 1, clientRequestKey: 1 }, {
  unique: true,
  partialFilterExpression: { clientRequestKey: { $type: 'string' } },
});

export default mongoose.model('EcommerceMonitor', ecommerceMonitorSchema);
