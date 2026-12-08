import mongoose from 'mongoose';

/**
 * ContentChangeMonitor
 *
 * Stores configuration and live state for a single client-initiated
 * content change monitoring task. Each monitor polls one public HTTPS
 * URL on a scheduled interval via the existing Android WebRTC/VpnService
 * execution pipeline and records whether page content has changed since
 * the previous valid baseline observation.
 *
 * Credit accounting mirrors the regional uptime monitor approach:
 * the full budget is reserved atomically at creation time and unused
 * budget is refunded upon cancellation or terminal status transition.
 */
const contentChangeMonitorSchema = new mongoose.Schema({
  clientId:         { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  clientRequestKey: { type: String, maxlength: 100, default: undefined },
  requestHash:      { type: String, match: /^[a-f0-9]{64}$/, default: undefined },

  // Target configuration
  targetUrl:        { type: String, required: true, maxlength: 2048 },
  targetRegion:     { type: String, required: true, trim: true, maxlength: 80 },
  objective:        { type: String, default: null, trim: true, maxlength: 500 },
  alertOnCategories:{ type: [String], default: undefined },

  // Scheduling configuration
  intervalMinutes:  { type: Number, required: true, min: 5, max: 1440 },
  maxRuns:          { type: Number, required: true, min: 1, max: 500 },

  // Credit accounting
  perRunCredits:      { type: Number, required: true, min: 1 },
  creditBudget:       { type: Number, required: true, min: 1 },
  availableCredits:   { type: Number, required: true, min: 0 },
  inFlightCredits:    { type: Number, default: 0, min: 0 },
  spentCredits:       { type: Number, default: 0, min: 0 },
  refundedCredits:    { type: Number, default: 0, min: 0 },
  pricingSnapshot:    { type: mongoose.Schema.Types.Mixed, default: null },

  // Run counters
  scheduledRuns:    { type: Number, default: 0, min: 0 },
  inFlightRuns:     { type: Number, default: 0, min: 0, max: 1 },
  completedRuns:    { type: Number, default: 0, min: 0 },
  failedRuns:       { type: Number, default: 0, min: 0 },

  // Content change tracking
  //   null  → no valid baseline yet (0 completed runs)
  //   'no_change' → current content matches baseline
  //   'changed'   → content hash differs from baseline
  changeStatus:       { type: String, enum: ['no_change', 'changed'], default: null },
  baselineContentHash: { type: String, match: /^[a-f0-9]{64}$/, default: null },
  baselineContentPreview: { type: String, maxlength: 2048, default: null },
  baselineObservedAt:  { type: Date, default: null },
  lastContentHash:     { type: String, match: /^[a-f0-9]{64}$/, default: null },
  lastContentPreview:  { type: String, maxlength: 2048, default: null },
  lastContentType:     { type: String, maxlength: 100, default: null },
  lastChangeCategory:  { type: String, maxlength: 64, default: null },
  lastChangeImportance:{ type: String, enum: ['low', 'medium', 'high', 'critical', null], default: null },
  lastMeaningfulSummary:{ type: String, maxlength: 500, default: null },
  totalChanges:        { type: Number, default: 0, min: 0 },

  // Lifecycle
  status:     { type: String, enum: ['active', 'paused', 'completed', 'budget_exhausted', 'cancelled'], default: 'active', index: true },
  pausedAt:   { type: Date, default: null },
  nextRunAt:  { type: Date, default: null, index: true },
  lastRunAt:  { type: Date, default: null },
  terminalAt: { type: Date, default: null },
}, { timestamps: true });

contentChangeMonitorSchema.index({ status: 1, nextRunAt: 1 });
contentChangeMonitorSchema.index({ clientId: 1, createdAt: -1 });
contentChangeMonitorSchema.index({ clientId: 1, clientRequestKey: 1 }, {
  unique: true,
  partialFilterExpression: { clientRequestKey: { $type: 'string' } },
});

export default mongoose.model('ContentChangeMonitor', contentChangeMonitorSchema);
