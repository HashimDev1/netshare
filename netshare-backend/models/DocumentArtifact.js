import mongoose from 'mongoose';

const documentArtifactSchema = new mongoose.Schema(
  {
    artifactId: {
      type: String,
      required: true,
      unique: true,
      match: /^[a-f0-9]{32}$/,
    },
    taskId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TestingTask',
      required: true,
      index: true,
    },
    routingSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RoutingSession',
      required: true,
      index: true,
    },
    nodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'NodeDevice',
      required: true,
      index: true,
    },
    nodeUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    taskResultId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TaskResult',
      default: null,
      index: true,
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
      max: 4 * 1024 * 1024,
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
      default: 'local_private',
    },
    uploadGrantHash: {
      type: String,
      required: true,
      select: false,
    },
    grantExpiresAt: {
      type: Date,
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'stored', 'registered', 'deleted'],
      default: 'pending',
      index: true,
    },
    uploadedAt: {
      type: Date,
      default: null,
    },
    registeredAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
  },
  { timestamps: true }
);

documentArtifactSchema.index(
  { taskId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['pending', 'stored', 'registered'] } } }
);

const DocumentArtifact = mongoose.model('DocumentArtifact', documentArtifactSchema);
export default DocumentArtifact;
