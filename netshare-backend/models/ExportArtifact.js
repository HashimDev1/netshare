import mongoose from 'mongoose';

const exportArtifactSchema = new mongoose.Schema(
  {
    exportId: {
      type: String,
      required: true,
      unique: true,
      match: /^[a-f0-9]{32}$/,
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ResearchProject',
      default: null,
      index: true,
    },
    sessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AgentSession',
      default: null,
      index: true,
    },
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CollectedDocument',
      default: null,
    },
    format: {
      type: String,
      enum: ['pdf', 'html', 'json', 'csv', 'markdown', 'txt'],
      required: true,
      index: true,
    },
    variant: {
      type: String,
      default: 'default',
      maxlength: 40,
    },
    filename: {
      type: String,
      required: true,
      maxlength: 180,
    },
    contentType: {
      type: String,
      required: true,
      maxlength: 120,
    },
    sizeBytes: {
      type: Number,
      required: true,
      min: 1,
      max: 20 * 1024 * 1024,
    },
    sha256: {
      type: String,
      required: true,
      match: /^[a-f0-9]{64}$/,
    },
    storageKey: {
      type: String,
      required: true,
    },
    storageProvider: {
      type: String,
      required: true,
    },
    includeAiAnalysis: {
      type: Boolean,
      default: true,
    },
    documentCount: {
      type: Number,
      default: 0,
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      index: true,
    },
  },
  { timestamps: true }
);

exportArtifactSchema.index({ projectId: 1, createdAt: -1 });

const ExportArtifact = mongoose.model('ExportArtifact', exportArtifactSchema);
export default ExportArtifact;
