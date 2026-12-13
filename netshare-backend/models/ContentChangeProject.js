import mongoose from 'mongoose';

const alertPreferencesSchema = new mongoose.Schema(
  {
    notifyOnMeaningfulChange: { type: Boolean, default: true },
    alertOnCategories: { type: [String], default: [] },
    alertOnKeywords: { type: [String], default: [] },
    minSignificance: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'low' },
    emailEnabled: { type: Boolean, default: true },
    cooldownMinutes: { type: Number, min: 0, max: 1440, default: 15 },
  },
  { _id: false }
);

const contentChangeProjectSchema = new mongoose.Schema(
  {
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    targetUrls: { type: [String], required: true, default: [] },
    targetRegions: { type: [String], required: true, default: [] },
    objectiveCategory: {
      type: String,
      enum: [
        'competitor_pricing',
        'product_launches',
        'product_availability',
        'new_articles',
        'documentation_updates',
        'policy_changes',
        'public_announcements',
        'section_monitoring',
        'general',
      ],
      default: 'general',
    },
    objective: { type: String, trim: true, maxlength: 500, default: null },
    sectionSelector: { type: String, trim: true, maxlength: 160, default: null },
    sensitivity: { type: String, enum: ['low', 'medium', 'high'], default: 'medium' },
    watchKeywords: { type: [String], default: [] },
    alertPreferences: { type: alertPreferencesSchema, default: () => ({}) },
    intervalMinutes: { type: Number, required: true, min: 5, max: 1440, default: 60 },
    maxRunsPerMonitor: { type: Number, default: 20, min: 1, max: 500 },
    creditLimit: { type: Number, required: true, min: 1 },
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

contentChangeProjectSchema.index({ clientId: 1, createdAt: -1 });
contentChangeProjectSchema.index({ status: 1, deletedAt: 1 });

export default mongoose.model('ContentChangeProject', contentChangeProjectSchema);
