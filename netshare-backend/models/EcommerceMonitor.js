import mongoose from 'mongoose';

const identifiersSchema = new mongoose.Schema({
  sku: { type: String, default: null, maxlength: 80 },
  mpn: { type: String, default: null, maxlength: 80 },
  gtin: { type: String, default: null, maxlength: 32 },
  upc: { type: String, default: null, maxlength: 32 },
  ean: { type: String, default: null, maxlength: 32 },
  asin: { type: String, default: null, maxlength: 32 },
  isbn: { type: String, default: null, maxlength: 32 },
}, { _id: false });

const monitorAlertRulesSchema = new mongoose.Schema({
  priceBelowMinorUnits: { type: Number, min: 0, max: Number.MAX_SAFE_INTEGER, default: null },
  priceDropPercent: { type: Number, min: 0.1, max: 99, default: null },
  priceIncreaseEnabled: { type: Boolean, default: false },
  restockAlert: { type: Boolean, default: true },
  outOfStockAlert: { type: Boolean, default: true },
  cooldownMinutes: { type: Number, min: 0, max: 10080, default: 60 },
}, { _id: false });

// Set on the page of the client's own shop. Every other shop of the product is then a rival.
const pricePlanSchema = new mongoose.Schema({
  costMinorUnits: { type: Number, min: 0, max: Number.MAX_SAFE_INTEGER, default: null },
  marginPercent: { type: Number, min: 0, max: 90, default: null },
  strategy: { type: String, enum: ['match', 'beat', 'keep', null], default: null },
  // The price the client says they set, until a check has seen it (see priceDecisionService.js).
  expected: {
    type: new mongoose.Schema({ priceMinorUnits: { type: Number, required: true }, setAt: { type: Date, required: true } }, { _id: false }),
    default: null,
  },
}, { _id: false });

// Read from the shop's category page when the client chose the product. It is shown until the first check
// and never counts as a check: alerts, history and comparisons do not use it.
const listingSchema = new mongoose.Schema({
  priceMinorUnits: { type: Number, min: 0, max: Number.MAX_SAFE_INTEGER, default: null },
  currency: { type: String, default: null, match: /^[A-Z]{3}$/ },
  inStock: { type: Boolean, default: null },
  imageUrl: { type: String, default: null, maxlength: 1024 },
  seenAt: { type: Date, required: true },
}, { _id: false });

const ecommerceMonitorSchema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'EcommerceProject', default: null, index: true },
  clientRequestKey: { type: String, maxlength: 100, default: undefined },
  requestHash: { type: String, match: /^[a-f0-9]{64}$/, default: undefined },
  productName: { type: String, required: true, trim: true, maxlength: 120 },
  productGroupName: { type: String, trim: true, maxlength: 120, default: null },
  productKey: { type: String, trim: true, maxlength: 180, default: null },
  productUrl: { type: String, required: true, maxlength: 2048 },
  targetRegion: { type: String, required: true, trim: true, maxlength: 80 },
  executionMode: { type: String, enum: ['auto', 'cloud', 'node'], default: 'auto' },
  priceFieldPath: { type: String, required: true, maxlength: 256 },
  stockFieldPath: { type: String, default: null, maxlength: 256 },
  currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
  currencyFractionDigits: { type: Number, required: true, min: 0, max: 4 },
  // 'pending': the client left the currency open, so the first check adopts the page's own currency.
  currencySource: { type: String, enum: ['user', 'pending', 'detected'], default: 'user' },
  lastDetectedCurrency: { type: String, default: null, match: /^[A-Z]{3}$/ },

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
  stockQuantity: { type: Number, default: null, min: 0 },
  websiteDomain: { type: String, default: null, maxlength: 255 },
  extractedTitle: { type: String, default: null, maxlength: 240 },
  productImageUrl: { type: String, default: null, maxlength: 1024 },
  productDescription: { type: String, default: null, maxlength: 600 },
  brand: { type: String, default: null, maxlength: 120 },
  model: { type: String, default: null, maxlength: 120 },
  variant: { type: String, default: null, maxlength: 160 },
  seller: { type: String, default: null, maxlength: 160 },
  condition: { type: String, enum: ['new', 'used', 'refurbished', 'open_box', 'unknown'], default: 'unknown' },
  identifiers: { type: identifiersSchema, default: () => ({}) },
  shippingMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  totalDeliveredMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  deliveryPricingStatus: { type: String, enum: ['included', 'free', 'unknown', 'listed_only'], default: 'unknown' },
  matchStatus: { type: String, enum: ['verified', 'probable', 'unconfirmed', 'different'], default: 'unconfirmed' },
  matchConfidence: { type: Number, default: null, min: 0, max: 100 },
  matchReason: { type: String, default: null, maxlength: 300 },
  matchReviewedByClient: { type: Boolean, default: false },
  matchEvidence: { type: mongoose.Schema.Types.Mixed, default: null },
  alertRules: { type: monitorAlertRulesSchema, default: () => ({}) },
  pricePlan: { type: pricePlanSchema, default: undefined },
  listing: { type: listingSchema, default: null },
  lastAlertedAt: { type: mongoose.Schema.Types.Mixed, default: null },
  lowestObservedPriceMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  lowestObservedAt: { type: Date, default: null },
  highestObservedPriceMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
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
  deletedAt: { type: Date, default: null },
}, { timestamps: true });

ecommerceMonitorSchema.index({ status: 1, nextRunAt: 1 });
ecommerceMonitorSchema.index({ clientId: 1, createdAt: -1 });
ecommerceMonitorSchema.index({ clientId: 1, projectId: 1, deletedAt: 1, createdAt: -1 });
ecommerceMonitorSchema.index({ websiteDomain: 1, lastRunAt: -1 });
ecommerceMonitorSchema.index({ clientId: 1, clientRequestKey: 1 }, {
  unique: true,
  partialFilterExpression: { clientRequestKey: { $type: 'string' } },
});

export default mongoose.model('EcommerceMonitor', ecommerceMonitorSchema);
