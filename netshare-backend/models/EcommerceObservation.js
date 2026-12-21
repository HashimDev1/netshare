import mongoose from 'mongoose';
import { PUBLIC_DATA_FETCH_MAX_BYTES } from '../services/publicDataFetchService.js';

const ecommerceObservationSchema = new mongoose.Schema({
  monitorId: { type: mongoose.Schema.Types.ObjectId, ref: 'EcommerceMonitor', required: true, index: true },
  sequence: { type: Number, required: true, min: 1 },
  taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'TestingTask', required: true, unique: true },
  region: { type: String, required: true, maxlength: 80 },
  nodeRegion: { type: String, default: null, maxlength: 80 },
  observedExitCountryCode: { type: String, maxlength: 16, default: 'UNKNOWN' },
  observedConnectionClass: { type: String, enum: ['direct', 'vpn', 'proxy', 'hosting', 'cloud', 'external_probe', 'external_lighthouse', 'unknown'], default: 'unknown' },
  observedExternalVpn: { type: Boolean, default: false },
  costCredits: { type: Number, required: true, min: 1 },
  scheduledAt: { type: Date, required: true },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },

  status: { type: String, enum: ['queued', 'running', 'observed', 'failed', 'cancelled'], default: 'queued', index: true },
  currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
  currencyFractionDigits: { type: Number, required: true, min: 0, max: 4 },
  detectedCurrency: { type: String, default: null, match: /^[A-Z]{3}$/ },
  // Price text as printed on the page. Kept for a currency mismatch, where no comparable price is stored.
  detectedPriceText: { type: String, default: null, maxlength: 80 },
  executionSource: { type: String, enum: ['node', 'cloud', 'external', null], default: null },
  cloudFallbackAt: { type: Date, default: null },
  priceMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  previousPriceMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  originalPriceMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  discountPercent: { type: Number, default: null, min: 0, max: 100 },
  promotionText: { type: String, default: null, maxlength: 160 },
  priceDirection: { type: String, enum: ['initial', 'increase', 'decrease', 'unchanged'], default: null },
  priceChangeBasisPoints: { type: Number, default: null, min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER },
  stockAvailable: { type: Boolean, default: null },
  stockQuantity: { type: Number, default: null, min: 0 },
  stockChanged: { type: Boolean, default: false },
  extractedTitle: { type: String, default: null, maxlength: 240 },
  productImageUrl: { type: String, default: null, maxlength: 1024 },
  productDescription: { type: String, default: null, maxlength: 600 },
  brand: { type: String, default: null, maxlength: 120 },
  model: { type: String, default: null, maxlength: 120 },
  variant: { type: String, default: null, maxlength: 160 },
  seller: { type: String, default: null, maxlength: 160 },
  warrantyInfo: { type: String, default: null, maxlength: 240 },
  deliveryInfo: { type: String, default: null, maxlength: 240 },
  shippingMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  totalDeliveredMinorUnits: { type: Number, default: null, min: 0, max: Number.MAX_SAFE_INTEGER },
  deliveryPricingStatus: { type: String, enum: ['included', 'free', 'unknown', 'listed_only'], default: 'unknown' },
  condition: { type: String, enum: ['new', 'used', 'refurbished', 'open_box', 'unknown'], default: 'unknown' },
  identifiers: { type: mongoose.Schema.Types.Mixed, default: null },
  sourceEvidence: { type: mongoose.Schema.Types.Mixed, default: null },
  triggeredAlerts: { type: [String], default: [] },
  // Cloud results settle without sending; the scheduler delivers these alerts once and clears the flag.
  alertsPending: { type: Boolean, default: false },
  specifications: { type: mongoose.Schema.Types.Mixed, default: null },
  descriptionChanged: { type: Boolean, default: false },
  promotionChanged: { type: Boolean, default: false },
  httpStatus: { type: Number, default: null, min: 0, max: 599 },
  responseLatencyMs: { type: Number, default: null, min: 0, max: 300000 },
  responseSizeBytes: { type: Number, default: null, min: 0, max: PUBLIC_DATA_FETCH_MAX_BYTES },
  failureCategory: { type: String, default: null, maxlength: 64 },
  errorReason: { type: String, default: null, maxlength: 1000 },
}, { timestamps: true });

ecommerceObservationSchema.index({ monitorId: 1, sequence: 1 }, { unique: true });
ecommerceObservationSchema.index({ monitorId: 1, completedAt: -1 });
ecommerceObservationSchema.index({ alertsPending: 1 }, { partialFilterExpression: { alertsPending: true } });

export default mongoose.model('EcommerceObservation', ecommerceObservationSchema);
