import mongoose from 'mongoose';

const collectedDocumentSchema = new mongoose.Schema(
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
    frontierItemId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CrawlFrontierItem',
      default: null,
      index: true,
    },
    taskId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TestingTask',
      default: null,
      index: true,
    },
    sourceUrl: {
      type: String,
      required: true,
      maxlength: 2048,
    },
    finalUrl: {
      type: String,
      required: true,
      maxlength: 2048,
    },
    canonicalUrl: {
      type: String,
      required: true,
      maxlength: 2048,
    },
    domain: {
      type: String,
      required: true,
      lowercase: true,
      maxlength: 255,
    },
    documentType: {
      type: String,
      enum: ['html', 'pdf', 'plain_text', 'markdown', 'json', 'csv'],
      required: true,
      index: true,
    },
    contentType: {
      type: String,
      default: 'text/html',
      maxlength: 120,
    },
    httpStatus: {
      type: Number,
      default: 200,
    },
    responseSizeBytes: {
      type: Number,
      default: 0,
    },
    contentSha256: {
      type: String,
      match: /^[a-f0-9]{64}$/,
      default: undefined,
    },
    previousContentSha256: {
      type: String,
      default: null,
    },
    changedFromPrevious: {
      type: Boolean,
      default: false,
    },
    rawStorageKey: {
      type: String,
      default: null,
    },
    rawArtifactId: {
      type: String,
      default: null,
    },
    title: {
      type: String,
      default: '',
      maxlength: 512,
    },
    description: {
      type: String,
      default: '',
      maxlength: 2000,
    },
    author: {
      type: String,
      default: null,
      maxlength: 240,
    },
    publishedAt: {
      type: String,
      default: null,
      maxlength: 120,
    },
    siteName: {
      type: String,
      default: '',
      maxlength: 200,
    },
    language: {
      type: String,
      default: null,
      maxlength: 40,
    },
    headings: {
      type: [
        {
          _id: false,
          level: String,
          text: String,
          anchorId: String,
        },
      ],
      default: [],
    },
    paragraphs: {
      type: [
        {
          _id: false,
          headingRef: String,
          text: String,
        },
      ],
      default: [],
    },
    blocks: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    links: {
      type: [
        {
          _id: false,
          url: String,
          label: String,
          category: String,
        },
      ],
      default: [],
    },
    tables: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    images: {
      type: [
        {
          _id: false,
          src: String,
          alt: String,
          caption: String,
        },
      ],
      default: [],
    },
    extractedRecords: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    plainText: {
      type: String,
      default: '',
    },
    wordCount: {
      type: Number,
      default: 0,
    },
    pageCount: {
      type: Number,
      default: null,
    },
    csvHeaders: {
      type: [String],
      default: [],
    },
    csvRowCount: {
      type: Number,
      default: null,
    },
    extractionStatus: {
      type: String,
      enum: ['extracted', 'limited', 'blocked', 'failed'],
      default: 'extracted',
    },
    extractionNote: {
      type: String,
      default: '',
      maxlength: 1000,
    },
    assignedNodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'NodeDevice',
      default: null,
      index: true,
    },
    nodeExecutionStatus: {
      type: String,
      default: 'settled',
      maxlength: 60,
    },
    observedExitCountry: {
      type: String,
      default: 'Unknown',
      maxlength: 100,
    },
    observedExitCountryCode: {
      type: String,
      default: 'UNKNOWN',
      maxlength: 16,
    },
    observedConnectionClass: {
      type: String,
      enum: ['direct', 'vpn', 'proxy', 'hosting', 'unknown'],
      default: 'unknown',
    },
    observedExternalVpn: {
      type: Boolean,
      default: false,
    },
    collectionSource: {
      type: String,
      enum: ['PUBLIC_DATA_FETCH', 'INTELLIGENCE_DOCUMENT_FETCH', 'CACHE_REUSE'],
      default: 'PUBLIC_DATA_FETCH',
    },
    reusedFromDocumentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CollectedDocument',
      default: null,
    },
    executedAt: {
      type: Date,
      default: Date.now,
    },
    freshUntil: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
    failureReason: {
      type: String,
      default: null,
      maxlength: 1000,
    },
  },
  { timestamps: true }
);

collectedDocumentSchema.index({ projectId: 1, canonicalUrl: 1 }, { unique: true });
collectedDocumentSchema.index({ projectId: 1, contentSha256: 1 });
collectedDocumentSchema.index({ clientId: 1, canonicalUrl: 1, executedAt: -1 });
collectedDocumentSchema.index(
  { projectId: 1, title: 'text', plainText: 'text' },
  { name: 'intel_doc_text_search', default_language: 'none', language_override: 'mongoTextLangIgnore' }
);

const CollectedDocument = mongoose.model('CollectedDocument', collectedDocumentSchema);
export default CollectedDocument;
