import mongoose from 'mongoose';

const alertPreferencesSchema = new mongoose.Schema(
  {
    notifyOnDown: { type: Boolean, default: true },
    notifyOnDegraded: { type: Boolean, default: true },
    notifyOnRecovery: { type: Boolean, default: true },
    emailEnabled: { type: Boolean, default: true },
    consecutiveFailuresThreshold: { type: Number, min: 1, max: 10, default: 1 },
    cooldownMinutes: { type: Number, min: 0, max: 1440, default: 15 },
  },
  { _id: false }
);

const uptimeProjectSchema = new mongoose.Schema(
  {
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    targetUrls: { type: [String], required: true, default: [] },
    targetRegions: { type: [String], required: true, default: [] },
    intervalMinutes: { type: Number, required: true, min: 5, max: 1440, default: 60 },
    expectedStatusCode: { type: Number, min: 100, max: 599, default: 200 },
    latencyThresholdMs: { type: Number, min: 100, max: 60000, default: 2000 },
    expectedContent: { type: String, trim: true, maxlength: 200, default: null },
    alertPreferences: { type: alertPreferencesSchema, default: () => ({}) },
    creditLimit: { type: Number, required: true, min: 0 },
    creditsSpent: { type: Number, default: 0, min: 0 },
    creditsRefunded: { type: Number, default: 0, min: 0 },
    maxRunsPerMonitor: { type: Number, default: 20, min: 1, max: 1000 },
    status: {
      type: String,
      enum: ['active', 'paused', 'completed', 'cancelled', 'budget_exhausted', 'archived'],
      default: 'active',
      index: true,
    },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

uptimeProjectSchema.index({ clientId: 1, createdAt: -1 });
uptimeProjectSchema.index({ status: 1, deletedAt: 1 });

export default mongoose.model('UptimeProject', uptimeProjectSchema);

