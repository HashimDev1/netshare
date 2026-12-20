import mongoose from "mongoose";
import { PUBLIC_DATA_FETCH_MAX_BYTES } from "../services/publicDataFetchService.js";

const taskResultSchema = new mongoose.Schema(
  {
    taskId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "TestingTask",
      required: true,
      index: true,
    },

    nodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NodeDevice",
      required: function () {
        return !this.executionSource || this.executionSource === "node";
      },
      default: null,
      index: true,
    },

    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    nodeUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: function () {
        return !this.executionSource || this.executionSource === "node";
      },
      default: null,
      index: true,
    },

    executionSource: {
      type: String,
      enum: ["node", "cloud", "external", "hybrid"],
      default: "node",
      index: true,
    },

    providerIdentity: {
      type: String,
      maxlength: 64,
      default: null,
    },

    providerMetadata: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    serviceType: {
      type: String,
      required: true,
    },

    targetUrl: {
      type: String,
      required: true,
    },

    success: {
      type: Boolean,
      default: true,
    },

    successRate: {
      type: Number,
      default: 100,
      min: 0,
      max: 100,
    },

    latencyMs: {
      type: Number,
      default: null, // null if unmeasured, NOT 0ms
    },

    packetLoss: {
      type: Number,
      default: null,
    },

    bandwidthUsedMB: {
      type: Number,
      default: 0,
    },

    statusCode: {
      type: Number,
      default: 200,
    },

    provenance: {
      type: String,
      enum: ['physical_device', 'cloud_executor', 'external_provider', 'automated_test', 'simulated_dev', 'historical_unverified', 'historical_import'],
      default: 'simulated_dev',
      index: true,
    },

    resultData: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },

    targetRegion: {
      type: String,
      default: '',
    },

    observedExitCountry: {
      type: String,
      default: 'Unknown',
    },

    observedExitCountryCode: {
      type: String,
      default: 'UNKNOWN',
    },

    observedNodeIp: {
      type: String,
      default: '',
    },

    observedNetworkType: {
      type: String,
      default: 'unknown',
    },

    observedConnectionClass: {
      type: String,
      enum: ['direct', 'vpn', 'proxy', 'hosting', 'cloud', 'external_probe', 'external_lighthouse', 'unknown'],
      default: 'unknown',
    },

    observedExternalVpn: {
      type: Boolean,
      default: false,
    },

    egressUncertaintyReason: {
      type: String,
      default: null,
    },

    publicFetch: {
      contractVersion: { type: Number },
      content: {
        type: String, validate: {
          validator: value => value == null || Buffer.byteLength(value, 'utf8') <= PUBLIC_DATA_FETCH_MAX_BYTES,
          message: 'Public fetch content exceeds 1 MiB',
        }
      },
      contentType: { type: String, maxlength: 100 },
      httpStatus: { type: Number },
      sourceNodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'NodeDevice' },
      executedAt: { type: Date },
      responseSizeBytes: { type: Number, min: 0, max: PUBLIC_DATA_FETCH_MAX_BYTES },
      ttfbMs: { type: Number, min: 0 },
      totalTimeMs: { type: Number, min: 0 },
      finalUrl: { type: String, maxlength: 2048 },
      error: { type: String, maxlength: 500, default: null },
    },

    browserPageInspect: {
      contractVersion: { type: Number },
      finalUrl: { type: String, maxlength: 2048 },
      httpStatus: { type: Number, min: 0, max: 599 },
      pageTitle: { type: String, maxlength: 512 },
      viewport: {
        width: { type: Number, min: 320, max: 1920 },
        height: { type: Number, min: 320, max: 2160 },
        deviceScaleFactor: { type: Number, enum: [1, 1.5, 2] },
      },
      textContent: {
        type: String, validate: {
          validator: value => value == null || Buffer.byteLength(value, 'utf8') <= 32 * 1024,
          message: 'Browser extracted text exceeds 32 KiB',
        }
      },
      textSizeBytes: { type: Number, min: 0, max: 32 * 1024 },
      screenshotArtifact: {
        artifactId: { type: String, match: /^[a-f0-9]{32}$/ },
        contentType: { type: String, enum: ['image/png'] },
        sizeBytes: { type: Number, min: 1, max: 2 * 1024 * 1024 },
        sha256: { type: String, match: /^[a-f0-9]{64}$/ },
      },
      sourceNodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'NodeDevice' },
      executedAt: { type: Date },
      resourceCount: { type: Number, min: 0, max: 64 },
      blockedResourceCount: { type: Number, min: 0, max: 64 },
      transferredBytes: { type: Number, min: 0, max: 8 * 1024 * 1024 },
      ttfbMs: { type: Number, min: 0 },
      pageLoadTimeMs: { type: Number, min: 0, max: 20000 },
      totalTimeMs: { type: Number, min: 0, max: 30000 },
      pageInspection: { type: mongoose.Schema.Types.Mixed, default: null },
      error: { type: String, maxlength: 500 },
    },

    sslCheck: {
      contractVersion: { type: Number },
      finalUrl: { type: String, maxlength: 2048 },
      hostname: { type: String, maxlength: 255 },
      port: { type: Number, min: 1, max: 65535 },
      trusted: { type: Boolean },
      trustError: { type: String, maxlength: 500 },
      subject: { type: String, maxlength: 500 },
      issuer: { type: String, maxlength: 500 },
      fingerprintSha256: { type: String, match: /^[a-f0-9]{64}$/ },
      validFrom: { type: Date },
      validTo: { type: Date },
      daysRemaining: { type: Number },
      tlsProtocol: { type: String, maxlength: 64 },
      tlsHandshakeMs: { type: Number, min: 0 },
      subjectAltNames: { type: [String], default: [] },
      hostnameMatch: { type: Boolean, default: null },
      chainTrusted: { type: Boolean, default: null },
      isSelfSigned: { type: Boolean, default: null },
      failureCategory: { type: String, maxlength: 64, default: null },
      totalTimeMs: { type: Number, min: 0 },
      sourceNodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'NodeDevice' },
      executedAt: { type: Date },
      error: { type: String, maxlength: 500 },
    },

    intelligenceFetch: {
      contractVersion: { type: Number },
      finalUrl: { type: String, maxlength: 2048 },
      contentType: { type: String, maxlength: 120 },
      httpStatus: { type: Number, min: 0, max: 599 },
      responseSizeBytes: { type: Number, min: 0, max: 4 * 1024 * 1024 },
      content: {
        type: String, validate: {
          validator: value => value == null || Buffer.byteLength(value, 'utf8') <= PUBLIC_DATA_FETCH_MAX_BYTES,
          message: 'Inline intelligence document content exceeds 1 MiB',
        }
      },
      documentArtifact: {
        artifactId: { type: String, match: /^[a-f0-9]{32}$/ },
        contentType: { type: String, maxlength: 120 },
        sizeBytes: { type: Number, min: 1, max: 4 * 1024 * 1024 },
        sha256: { type: String, match: /^[a-f0-9]{64}$/ },
      },
      sourceNodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'NodeDevice' },
      executedAt: { type: Date },
      ttfbMs: { type: Number, min: 0 },
      totalTimeMs: { type: Number, min: 0 },
      error: { type: String, maxlength: 1000 },
    },

    completedAt: {
      type: Date,
      default: Date.now,
    },

    accessibilityAudit: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    // Cloud performance_testing: normalized PageSpeed Insights / Lighthouse report
    // (cloudPerformanceService.normalizeLighthouse, carries its own contractVersion).
    cloudPerformance: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    accessibilityInsight: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    // Real-device page load (performance_testing, performanceProfile 'pageload').
    // Shape and bounds are enforced by pageLoadService.validatePageLoadResult before
    // storage; unsupported metrics are stored as null.
    pageLoad: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  { timestamps: true, autoIndex: false }
);

// Enforce exactly-once result persistence for a task on its assigned node,
// including duplicate delivery handled by different backend processes.
taskResultSchema.index(
  { taskId: 1, nodeId: 1 },
  {
    name: "taskId_1_nodeId_1",
    unique: true,
    partialFilterExpression: { nodeId: { $type: "objectId" } },
  }
);
taskResultSchema.index({ taskId: 1, executionSource: 1, providerIdentity: 1 });
taskResultSchema.index({ provenance: 1, completedAt: -1 });
// Cloud Lighthouse history per client + URL (GET /tasks/:id performanceHistory).
taskResultSchema.index({ clientId: 1, serviceType: 1, targetUrl: 1, completedAt: -1 });

export default mongoose.model("TaskResult", taskResultSchema);
