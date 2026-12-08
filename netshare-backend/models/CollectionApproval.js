import mongoose from 'mongoose';

const collectionApprovalSchema = new mongoose.Schema(
  {
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ResearchProject',
      required: true,
      index: true,
    },
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    agentSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AgentSession',
      default: null,
    },
    requestedBy: {
      type: String,
      enum: ['client', 'ai_agent'],
      default: 'client',
    },
    actionType: {
      type: String,
      enum: ['discover_links', 'collect_page', 'collect_selected_links', 'automatic_crawl', 'create_monitor', 'page_inspect', 'ssl_check', 'service_audit'],
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    summary: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    targetUrls: {
      type: [String],
      default: [],
    },
    frontierItemIds: {
      type: [mongoose.Schema.Types.ObjectId],
      ref: 'CrawlFrontierItem',
      default: [],
    },
    monitorConfig: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    itemCount: {
      type: Number,
      required: true,
      min: 1,
    },
    unitEstimatedCredits: {
      type: Number,
      required: true,
      min: 0,
    },
    estimatedCredits: {
      type: Number,
      required: true,
      min: 0,
    },
    largeSpendRequired: {
      type: Boolean,
      default: false,
    },
    autoApproveEligible: {
      type: Boolean,
      default: false,
    },
    requestedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'auto_approved', 'rejected', 'expired', 'cancelled', 'superseded', 'failed'],
      default: 'pending',
      index: true,
    },
    decidedBy: {
      type: String,
      enum: ['client', 'auto_timeout', 'system', null],
      default: null,
    },
    decidedAt: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      default: null,
      maxlength: 500,
    },
    executionDispatchedAt: {
      type: Date,
      default: null,
    },
    executionSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    executionError: {
      type: String,
      default: null,
      maxlength: 1000,
    },
    executionIdempotencyKey: {
      type: String,
      required: true,
      unique: true,
    },
  },
  { timestamps: true }
);

collectionApprovalSchema.index({ projectId: 1, status: 1, expiresAt: 1 });

const CollectionApproval = mongoose.model('CollectionApproval', collectionApprovalSchema);
export default CollectionApproval;
