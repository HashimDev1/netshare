import mongoose from 'mongoose';

/**
 * ContentChangeRun
 *
 * Records the result of one scheduled fetch execution for a
 * ContentChangeMonitor. Outcomes are one of:
 *
 *   first_observation  – First valid response; sets the baseline hash.
 *   no_change          – Valid response; content hash matches baseline.
 *   changed            – Valid response; content hash differs from baseline.
 *   failed             – Fetch or WebRTC execution failed (no content hash).
 *   cancelled          – Cancelled before dispatch; no network attempt made.
 *
 * Failures are kept entirely separate from change detection. An HTTP
 * error or transport timeout does NOT update the baseline or
 * changeStatus of the parent monitor.
 */
const contentChangeRunSchema = new mongoose.Schema({
  monitorId:  { type: mongoose.Schema.Types.ObjectId, ref: 'ContentChangeMonitor', required: true, index: true },
  sequence:   { type: Number, required: true, min: 1 },
  taskId:     { type: mongoose.Schema.Types.ObjectId, ref: 'TestingTask', required: true, unique: true },
  region:     { type: String, required: true, maxlength: 80 },
  costCredits:{ type: Number, required: true, min: 1 },
  scheduledAt:{ type: Date, required: true },
  startedAt:  { type: Date, default: null },
  completedAt:{ type: Date, default: null },

  status: {
    type: String,
    enum: ['queued', 'running', 'first_observation', 'no_change', 'changed', 'failed', 'cancelled'],
    default: 'queued',
    index: true,
  },

  // Content snapshot (present only when status is first_observation, no_change, or changed)
  contentHash:      { type: String, match: /^[a-f0-9]{64}$/, default: null },
  normalizedContentHash: { type: String, match: /^[a-f0-9]{64}$/, default: null },
  contentPreview:   { type: String, maxlength: 2048, default: null },
  normalizedPreview:{ type: String, maxlength: 8192, default: null },
  sectionExtracted: { type: Boolean, default: false },
  visualOrNoiseOnly:{ type: Boolean, default: false },
  contentType:      { type: String, maxlength: 100, default: null },
  responseSizeBytes:{ type: Number, min: 0, default: null },
  httpStatus:       { type: Number, min: 0, max: 599, default: null },
  responseLatencyMs:{ type: Number, min: 0, max: 300000, default: null },

  // Set to the baseline hash in use at time of comparison (null for first_observation / failures)
  comparedAgainstHash: { type: String, match: /^[a-f0-9]{64}$/, default: null },
  changeCategory:      { type: String, maxlength: 64, default: null },
  changeImportance:    { type: String, enum: ['low', 'medium', 'high', 'critical', null], default: null },
  meaningfulSummary:   { type: String, maxlength: 500, default: null },
  headline:            { type: String, maxlength: 300, default: null },
  relevanceReason:     { type: String, maxlength: 500, default: null },
  recommendedAction:   { type: String, maxlength: 500, default: null },
  matchedKeywords:     { type: [String], default: [] },
  priceDelta:          { type: mongoose.Schema.Types.Mixed, default: null },
  diffHunks:           { type: [mongoose.Schema.Types.Mixed], default: [] },
  addedLinesCount:     { type: Number, min: 0, default: null },
  removedLinesCount:   { type: Number, min: 0, default: null },

  // Every edit of this change is in a section the client muted (see contentChangeReviewService.js).
  muted:        { type: Boolean, default: false },
  reviewedAt:   { type: Date, default: null },

  errorReason:  { type: String, maxlength: 1000, default: null },
  failureCategory: { type: String, maxlength: 64, default: null },
  // Cloud results settle without sending; the scheduler delivers this alert once and clears it.
  pendingAlert: { type: mongoose.Schema.Types.Mixed, default: undefined },
  nodeRegion:   { type: String, maxlength: 80, default: null },
  observedExitCountryCode: { type: String, maxlength: 16, default: 'UNKNOWN' },
  observedConnectionClass: { type: String, enum: ['direct', 'vpn', 'proxy', 'hosting', 'cloud', 'external_probe', 'external_lighthouse', 'unknown'], default: 'unknown' },
  observedExternalVpn: { type: Boolean, default: false },
}, { timestamps: true });

contentChangeRunSchema.index({ monitorId: 1, sequence: 1 }, { unique: true });
contentChangeRunSchema.index({ monitorId: 1, scheduledAt: -1 });
contentChangeRunSchema.index({ 'pendingAlert.eventKey': 1 }, { sparse: true });

export default mongoose.model('ContentChangeRun', contentChangeRunSchema);
