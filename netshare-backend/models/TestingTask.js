import mongoose from "mongoose";

const testingTaskSchema = new mongoose.Schema(
  {
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    clientRequestKey: {
      type: String,
      maxlength: 100,
      default: undefined,
    },
    requestHash: {
      type: String,
      match: /^[a-f0-9]{64}$/,
      default: undefined,
    },

    targetUrl: {
      type: String,
      required: true,
      trim: true,
    },

    method: { type: String, enum: ["GET", "HEAD"], default: "GET" },

    timeoutMs: { type: Number, min: 1000, max: 30000, default: 25000 },
    repeatIntervalMs: { type: Number, min: 0, max: 10000, default: 0 },

    serviceType: {
      type: String,
      enum: [
        "ad_verification",
        "accessibility_testing",
        "localization_testing",
        "performance_testing",
        "PUBLIC_DATA_FETCH",
        "BROWSER_PAGE_INSPECT",
        "SSL_CERTIFICATE_CHECK",
        "INTELLIGENCE_DOCUMENT_FETCH",
        "ECOMMERCE_MONITOR",
        "REGIONAL_UPTIME_MONITOR",
        "CONTENT_CHANGE_MONITOR",
        "SSL_CERTIFICATE_MONITOR",
      ],
      required: true,
    },
    maxPageBytes: { type: Number, min: 1024, max: 4 * 1024 * 1024, default: null },

    targetRegion: {
      type: String,
      required: true,
      trim: true,
    },

    connectionRequirement: {
      type: String,
      enum: ["any", "direct_only", "vpn_allowed"],
      default: "any",
    },

    browserPageInspect: {
      contractVersion: { type: Number, default: 1 },
      viewport: {
        width: { type: Number, default: 1365 },
        height: { type: Number, default: 768 },
        deviceScaleFactor: { type: Number, default: 1 },
      },
      pageLoadTimeoutMs: { type: Number, default: 15000 },
      maxTextBytes: { type: Number, default: 32768 },
      captureScreenshot: { type: Boolean, default: true },
      runAccessibilityAudit: { type: Boolean, default: false },
    },

    // performance_testing node runs: 'network' = HTTP timing probe (default),
    // 'pageload' = real-device WebView page load on an opted-in Android node.
    performanceProfile: {
      type: String,
      enum: ["network", "pageload"],
      default: "network",
    },

    // Internal recurring uptime probe linkage. These tasks use the existing
    // performance_testing GET executor and are created only by the scheduler.
    regionalUptimeMonitorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RegionalUptimeMonitor",
      default: null,
      index: true,
    },
    regionalUptimeRunId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RegionalUptimeRun",
      default: null,
      index: true,
    },
    // Set when this check is a second look for an alarm. It belongs to no scheduled run and costs the client nothing.
    uptimeAlarmId: { type: mongoose.Schema.Types.ObjectId, ref: "UptimeAlarm", default: null, index: true },
    regionalUptimeRunCost: { type: Number, min: 0, default: null },

    // Phase 14A — Content change monitor linkage.
    // Tasks created by the content change scheduler use serviceType PUBLIC_DATA_FETCH
    // and are routed through the existing Android WebRTC/VpnService pipeline.
    contentChangeMonitorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ContentChangeMonitor",
      default: null,
      index: true,
    },
    contentChangeRunId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ContentChangeRun",
      default: null,
      index: true,
    },
    contentChangeRunCost: { type: Number, min: 0, default: null },

    // Phase 16A — commerce observations reuse the PUBLIC_DATA_FETCH executor.
    ecommerceMonitorId: { type: mongoose.Schema.Types.ObjectId, ref: "EcommerceMonitor", default: null, index: true },
    ecommerceObservationId: { type: mongoose.Schema.Types.ObjectId, ref: "EcommerceObservation", default: null, index: true },
    ecommerceObservationCost: { type: Number, min: 0, default: null },

    // SSL Certificate Monitor linkage.
    sslCertificateMonitorId: { type: mongoose.Schema.Types.ObjectId, ref: "SslCertificateMonitor", default: null, index: true },
    sslCertificateRunId: { type: mongoose.Schema.Types.ObjectId, ref: "SslCertificateRun", default: null, index: true },
    sslCertificateRunCost: { type: Number, min: 0, default: null },

    // NetShare Intelligence multi-page collection linkage.
    intelligenceProjectId: { type: mongoose.Schema.Types.ObjectId, ref: "ResearchProject", default: null, index: true },
    intelligenceFrontierItemId: { type: mongoose.Schema.Types.ObjectId, ref: "CrawlFrontierItem", default: null, index: true },
    intelligenceRunCost: { type: Number, min: 0, default: null },

    executionLimit: {
      type: Number,
      required: true,
    },

    estimatedCost: {
      type: Number,
      required: true,
    },

    pricingSnapshot: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    executionGroupId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },

    allocationStrategy: {
      type: String,
      enum: ["single_node", "multi_node_verification", "distributed_workload", "hybrid", null],
      default: "single_node",
    },

    excludeNodeIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "NodeDevice" }],
      default: [],
    },

    preferredNetworkTypes: {
      type: [String],
      default: [],
    },

    requireDistinctNetworks: {
      type: Boolean,
      default: false,
    },

    workloadIndex: {
      type: Number,
      default: null,
    },

    workloadTotal: {
      type: Number,
      default: null,
    },

    executionSource: {
      type: String,
      enum: ["node", "cloud", "external", "hybrid"],
      default: "node",
      index: true,
    },

    requestedExecutionMode: {
      type: String,
      enum: ["auto", "node", "cloud", "external", "hybrid"],
      default: "node",
    },

    externalProvider: {
      type: String,
      enum: ["globalping", "pagespeed", "ripe_atlas", null],
      default: null,
    },

    hybridPlan: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    settlementStatus: {
      type: String,
      enum: ["pending", "settled", "partial", "refunded", null],
      default: null,
    },

    expiresAt: {
      type: Date,
      default: null,
      index: true,
    },

    taskSource: {
      type: String,
      enum: ["manual", "scheduler", "intelligence", "marketplace", "seed", "test"],
      default: undefined,
    },

    assignedNodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NodeDevice",
      default: null,
      index: true,
    },

    recoveryAttempts: {
      type: Number,
      default: 0,
      min: 0,
    },

    maxRecoveryAttempts: {
      type: Number,
      default: 2,
      min: 0,
      max: 10,
    },

    status: {
      type: String,
      enum: [
        "pending",
        "assigned",
        "running",
        "completed",
        "failed",
        "settled",
        "cancelled",
      ],
      default: "pending",
      index: true,
    },

    resultSummary: {
      successRate: { type: Number, default: 0 },
      averageResponseTimeMs: { type: Number, default: 0 },
      bandwidthConsumedMB: { type: Number, default: 0 },
      message: { type: String, default: "" },
    },

    clientRating: {
      rating: { type: Number, min: 1, max: 5 },
      comment: { type: String, maxlength: 500, default: "" },
      ratedAt: { type: Date },
    },
  },
  { timestamps: true }
);

testingTaskSchema.index(
  { clientId: 1, clientRequestKey: 1 },
  { unique: true, partialFilterExpression: { clientRequestKey: { $type: "string" } } }
);

export default mongoose.model("TestingTask", testingTaskSchema);
