import mongoose from 'mongoose';

const regionalUptimeMonitorSchema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'UptimeProject', default: null, index: true },
  name: { type: String, trim: true, maxlength: 120, default: null },
  clientRequestKey: { type: String, maxlength: 100, default: undefined },
  requestHash: { type: String, match: /^[a-f0-9]{64}$/, default: undefined },
  targetUrl: { type: String, required: true, maxlength: 2048 },
  targetRegion: { type: String, required: true, trim: true, maxlength: 80 },
  executionMode: { type: String, enum: ['auto', 'cloud', 'node'], default: 'auto' },
  expectedStatusCode: { type: Number, required: true, min: 100, max: 599 },
  expectedContent: { type: String, trim: true, maxlength: 200, default: null },
  latencyThresholdMs: { type: Number, default: null, min: 50, max: 120000 },
  intervalMinutes: { type: Number, required: true, min: 5, max: 1440 },
  maxRuns: { type: Number, required: true, min: 1, max: 500 },
  alertPreferences: {
    notifyOnDown: { type: Boolean, default: true },
    notifyOnDegraded: { type: Boolean, default: true },
    notifyOnRecovery: { type: Boolean, default: true },
    emailEnabled: { type: Boolean, default: true },
    consecutiveFailuresThreshold: { type: Number, min: 1, max: 10, default: 1 },
    cooldownMinutes: { type: Number, min: 0, max: 1440, default: 15 },
    // Other places look at the page before an alarm is sent.
    confirmFirst: { type: Boolean, default: true },
  },
  consecutiveFailures: { type: Number, default: 0, min: 0 },
  // The alarm of the outage that is going on, so one outage gives one alarm.
  openAlarmId: { type: mongoose.Schema.Types.ObjectId, ref: 'UptimeAlarm', default: null },
  lastAlertedAt: { type: Date, default: null },
  deletedAt: { type: Date, default: null },
  scheduledRuns: { type: Number, default: 0, min: 0 },
  inFlightRuns: { type: Number, default: 0, min: 0, max: 1 },
  completedRuns: { type: Number, default: 0, min: 0 },
  failedRuns: { type: Number, default: 0, min: 0 },
  perRunCredits: { type: Number, required: true, min: 1 },
  creditBudget: { type: Number, required: true, min: 1 },
  availableCredits: { type: Number, required: true, min: 0 },
  inFlightCredits: { type: Number, default: 0, min: 0 },
  spentCredits: { type: Number, default: 0, min: 0 },
  refundedCredits: { type: Number, default: 0, min: 0 },
  pricingSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  status: { type: String, enum: ['active', 'paused', 'completed', 'budget_exhausted', 'cancelled'], default: 'active', index: true },
  pausedAt: { type: Date, default: null },
  nextRunAt: { type: Date, default: null, index: true },
  lastRunAt: { type: Date, default: null },
  terminalAt: { type: Date, default: null },
}, { timestamps: true });

regionalUptimeMonitorSchema.index({ status: 1, nextRunAt: 1 });
regionalUptimeMonitorSchema.index({ clientId: 1, deletedAt: 1, createdAt: -1 });
regionalUptimeMonitorSchema.index({ projectId: 1, deletedAt: 1 });
regionalUptimeMonitorSchema.index({ clientId: 1, clientRequestKey: 1 }, {
  unique: true,
  partialFilterExpression: { clientRequestKey: { $type: 'string' } },
});

export default mongoose.model('RegionalUptimeMonitor', regionalUptimeMonitorSchema);
