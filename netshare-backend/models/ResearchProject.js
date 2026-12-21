import mongoose from 'mongoose';

const researchProjectSchema = new mongoose.Schema(
  {
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180,
    },
    objective: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2500,
    },
    startUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    canonicalStartUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    seedDomain: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 255,
    },
    allowedDomains: {
      type: [String],
      default: [],
    },
    excludedPatterns: {
      type: [String],
      default: [],
    },
    targetRegion: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    executionMode: {
      type: String,
      enum: ['auto', 'cloud', 'node'],
      default: 'auto',
    },
    collectionMode: {
      type: String,
      enum: ['controlled', 'automatic'],
      default: 'controlled',
    },
    researchMode: {
      type: String,
      enum: ['single_page', 'multi_url', 'objective_research'],
      default: 'objective_research',
    },
    objectiveType: {
      type: String,
      enum: ['general', 'ecommerce', 'documentation', 'company', 'news_article', 'custom'],
      default: 'general',
    },
    seedUrls: {
      type: [String],
      default: [],
    },
    requestedInfo: {
      type: [String],
      default: [],
    },
    maxPages: {
      type: Number,
      default: 10,
      min: 1,
      max: 100,
    },
    crawlDepth: {
      type: Number,
      default: 2,
      min: 0,
      max: 10,
    },
    maxPageBytes: {
      type: Number,
      default: 1024 * 1024,
      min: 1024,
      max: 4 * 1024 * 1024,
    },
    allowPdfDocuments: {
      type: Boolean,
      default: true,
    },
    reuseCachedDocuments: {
      type: Boolean,
      default: true,
    },
    maxCreditBudget: {
      type: Number,
      required: true,
      min: 0,
      max: 100000,
    },
    spentCredits: {
      type: Number,
      default: 0,
      min: 0,
    },
    reservedCredits: {
      type: Number,
      default: 0,
      min: 0,
    },
    autoApprovePolicy: {
      enabled: { type: Boolean, default: false },
      spendingLimitCredits: { type: Number, default: 0, min: 0, max: 10000 },
      largeSpendThresholdCredits: { type: Number, default: 100, min: 1 },
      updatedAt: { type: Date, default: null },
    },
    collectionFrequencyMinutes: {
      type: Number,
      default: null,
      min: 15,
      max: 10080,
    },
    nextScheduledRunAt: {
      type: Date,
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: [
        'draft',
        'discovering',
        'awaiting_selection',
        'awaiting_approval',
        'collecting',
        'paused',
        'completed',
        'failed',
        'cancelled',
      ],
      default: 'draft',
      index: true,
    },
    robotsPolicy: {
      fetched: { type: Boolean, default: false },
      status: { type: String, default: 'unchecked' },
      crawlDelayMs: { type: Number, default: 1000 },
      rules: { type: [mongoose.Schema.Types.Mixed], default: [] },
      fetchedAt: { type: Date, default: null },
    },
    lastOriginRequestAt: {
      type: [
        {
          _id: false,
          domain: { type: String, required: true },
          at: { type: Date, required: true },
        },
      ],
      default: [],
    },
    stats: {
      discoveredLinks: { type: Number, default: 0 },
      selectedLinks: { type: Number, default: 0 },
      queuedPages: { type: Number, default: 0 },
      collectedPages: { type: Number, default: 0 },
      failedPages: { type: Number, default: 0 },
      skippedPages: { type: Number, default: 0 },
      blockedPages: { type: Number, default: 0 },
      reusedPages: { type: Number, default: 0 },
      totalBytes: { type: Number, default: 0 },
      reportsGenerated: { type: Number, default: 0 },
      agentQueries: { type: Number, default: 0 },
    },
    lastError: {
      type: String,
      default: null,
    },
    category: {
      type: String,
      enum: ['general', 'competitor_intelligence', 'market_pricing', 'security_audit', 'technical_diagnostics', 'content_monitoring'],
      default: 'general',
      index: true,
    },
    // Website data has its own simple page and is left out of the research project list.
    purpose: {
      type: String,
      enum: ['research', 'website_data'],
      default: 'research',
    },
    lastActivityAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    lastCollectionAt: {
      type: Date,
      default: null,
    },
    aiAnalysisCache: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    deletedAt: {
      type: Date,
      default: null,
      index: true,
    },
  },
  { timestamps: true }
);

researchProjectSchema.index({ clientId: 1, createdAt: -1 });
researchProjectSchema.index({ clientId: 1, status: 1, deletedAt: 1 });

const ResearchProject = mongoose.model('ResearchProject', researchProjectSchema);
export default ResearchProject;
