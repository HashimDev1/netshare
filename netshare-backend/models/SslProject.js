import mongoose from 'mongoose';

const sslAlertPreferencesSchema = new mongoose.Schema(
  {
    alertOnExpiring: { type: Boolean, default: true },
    alertOnExpired: { type: Boolean, default: true },
    alertOnUntrusted: { type: Boolean, default: true },
    alertOnChange: { type: Boolean, default: true },
    alertOnRenewal: { type: Boolean, default: false },
    alertOnFailure: { type: Boolean, default: true },
    emailEnabled: { type: Boolean, default: true },
    cooldownMinutes: { type: Number, min: 0, max: 1440, default: 15 },
  },
  { _id: false }
);

const sslProjectSchema = new mongoose.Schema(
  {
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    targetUrls: { type: [String], required: true, default: [] },
    targetRegions: { type: [String], required: true, default: [] },
    warningDays: { type: Number, min: 1, max: 90, default: 30 },
    intervalMinutes: { type: Number, required: true, min: 5, max: 1440, default: 360 },
    maxRunsPerMonitor: { type: Number, default: 20, min: 1, max: 500 },
    creditLimit: { type: Number, required: true, min: 1 },
    alertPreferences: { type: sslAlertPreferencesSchema, default: () => ({}) },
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

sslProjectSchema.index({ clientId: 1, createdAt: -1 });
sslProjectSchema.index({ status: 1, deletedAt: 1 });

export default mongoose.model('SslProject', sslProjectSchema);
