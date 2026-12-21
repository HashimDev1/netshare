import mongoose from 'mongoose';

const crawlFrontierItemSchema = new mongoose.Schema(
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
    url: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    canonicalUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    domain: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 255,
    },
    title: {
      type: String,
      default: '',
      trim: true,
      maxlength: 300,
    },
    category: {
      type: String,
      enum: ['internal', 'external', 'pdf', 'document', 'product', 'article', 'docs', 'download'],
      default: 'internal',
    },
    depth: {
      type: Number,
      default: 0,
      min: 0,
      max: 10,
    },
    parentUrl: {
      type: String,
      default: null,
      maxlength: 2048,
    },
    selected: {
      type: Boolean,
      default: false,
    },
    preferDocumentFetch: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ['discovered', 'selected', 'queued', 'collecting', 'collected', 'failed', 'skipped', 'blocked'],
      default: 'discovered',
      index: true,
    },
    robotsAllowed: {
      type: Boolean,
      default: true,
    },
    isRobotsFile: {
      type: Boolean,
      default: false,
    },
    isSitemapFile: {
      type: Boolean,
      default: false,
    },
    relevanceScore: {
      type: Number,
      default: 0,
      index: true,
    },
    linkPurpose: {
      type: String,
      default: 'page',
      maxlength: 64,
    },
    relevanceReason: {
      type: String,
      default: null,
      maxlength: 240,
    },
    skipReason: {
      type: String,
      default: null,
      maxlength: 500,
    },
    failureReason: {
      type: String,
      default: null,
      maxlength: 1000,
    },
    estimatedCredits: {
      type: Number,
      default: 0,
      min: 0,
    },
    creditCost: {
      type: Number,
      default: 0,
      min: 0,
    },
    taskId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TestingTask',
      default: null,
      index: true,
    },
    collectedDocumentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CollectedDocument',
      default: null,
    },
    approvalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CollectionApproval',
      default: null,
      index: true,
    },
    dispatchedToQueueAt: {
      type: Date,
      default: null,
      index: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    httpStatus: {
      type: Number,
      default: null,
    },
    contentType: {
      type: String,
      default: null,
      maxlength: 120,
    },
    responseSizeBytes: {
      type: Number,
      default: null,
    },
    discoveredAt: {
      type: Date,
      default: Date.now,
    },
    collectedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

crawlFrontierItemSchema.index({ projectId: 1, canonicalUrl: 1 }, { unique: true });
crawlFrontierItemSchema.index({ projectId: 1, status: 1, depth: 1 });
crawlFrontierItemSchema.index({ projectId: 1, status: 1, relevanceScore: -1, depth: 1, createdAt: 1 });

const CrawlFrontierItem = mongoose.model('CrawlFrontierItem', crawlFrontierItemSchema);
export default CrawlFrontierItem;
