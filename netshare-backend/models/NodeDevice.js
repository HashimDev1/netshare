import mongoose from "mongoose";

const nodeDeviceSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    deviceName: {
      type: String,
      required: true,
      trim: true,
    },

    deviceId: {
      type: String,
      default: "",
    },

    deviceFingerprint: {
      type: String,
      default: "",
    },

    region: {
      type: String,
      required: true,
      trim: true,
    },

    countryCode: {
      type: String,
      default: "UNKNOWN",
      uppercase: true,
      trim: true,
      index: true,
    },

    countryName: {
      type: String,
      default: "Unknown",
      trim: true,
      index: true,
    },

    observedIp: {
      type: String,
      default: "",
    },

    geoDetectedAt: {
      type: Date,
      default: null,
    },

    geoDetectionMethod: {
      type: String,
      default: "unspecified",
    },

    geoProvider: {
      type: String,
      default: "",
    },

    geoDatabaseVersion: {
      type: String,
      default: "",
    },

    geoConfidence: {
      type: String,
      enum: ["high", "low", "none"],
      default: "none",
    },

    status: {
      type: String,
      enum: ['inactive', 'active', 'busy', 'paused', 'draining', 'offline', 'unhealthy'],
      default: 'inactive',
    },

    bandwidthLimitMB: {
      type: Number,
      required: true,
      default: 2048,
    },

    usedBandwidthMB: {
      type: Number,
      default: 0,
    },
    bandwidthDay: { type: String, default: () => new Date().toISOString().slice(0, 10) },

    uploadSpeedCapMbps: {
      type: Number,
      default: 5,
    },

    downloadSpeedCapMbps: {
      type: Number,
      default: 10,
    },

    speedCapMbps: {
      type: Number,
      default: 10,
    },

    maxConcurrentTasks: {
      type: Number,
      default: 1,
    },

    currentActiveTasks: {
      type: Number,
      default: 0,
    },

    reliabilityScore: {
      type: Number,
      default: 100,
      min: 0,
      max: 100,
    },

    successRate: {
      type: Number,
      default: 100,
      min: 0,
      max: 100,
    },

    ratingAverage: {
      type: Number,
      default: 0,
      min: 0,
      max: 5,
    },

    ratingTotal: {
      type: Number,
      default: 0,
      min: 0,
    },

    ratingCount: {
      type: Number,
      default: 0,
      min: 0,
    },

    latencyMs: {
      type: Number,
      default: null,
    },

    lastSeenAt: {
      type: Date,
      default: Date.now,
    },

    connectionIp: {
      type: String,
      default: "",
    },

    connectionCountryCode: {
      type: String,
      default: "UNKNOWN",
      uppercase: true,
    },

    connectionCountryName: {
      type: String,
      default: "Unknown",
    },

    connectionDetectedAt: {
      type: Date,
      default: null,
    },

    // Diagnostic-only device self-reported public IP (NEVER treated as backend-verified egress)
    deviceObservedIp: {
      type: String,
      default: "",
    },

    deviceObservedCountryCode: {
      type: String,
      default: "UNKNOWN",
      uppercase: true,
    },

    deviceObservedCountryName: {
      type: String,
      default: "Unknown",
    },

    deviceObservedAt: {
      type: Date,
      default: null,
    },

    egressIp: {
      type: String,
      default: "",
    },

    egressCountryCode: {
      type: String,
      default: "UNKNOWN",
      uppercase: true,
      index: true,
    },

    egressCountryName: {
      type: String,
      default: "Unknown",
    },

    egressDetectedAt: {
      type: Date,
      default: null,
    },

    egressExpiresAt: {
      type: Date,
      default: null,
    },

    egressDetectionMethod: {
      type: String,
      enum: ['none', 'backend_http_egress', 'local_loopback', 'untrusted_proxy_rejected', 'node_outbound_probe', 'socket_ip', 'stun_srflx', 'failed'],
      default: 'none',
    },

    egressVerified: {
      type: Boolean,
      default: false,
      index: true,
    },

    taskEgressVerified: {
      type: Boolean,
      default: false,
    },

    externalVpnDetected: {
      type: Boolean,
      default: false,
    },

    vpnRouted: {
      type: Boolean,
      default: false,
    },

    splitTunnelDetected: {
      type: Boolean,
      default: false,
    },

    egressConnectionClass: {
      type: String,
      enum: ['direct', 'vpn', 'proxy', 'hosting', 'unknown'],
      default: 'unknown',
    },

    verificationStatus: {
      type: String,
      enum: ['unverified', 'verifying', 'verified', 'failed'],
      default: 'unverified',
    },

    verificationError: {
      type: String,
      default: "",
    },

    networkRevision: {
      type: Number,
      default: 0,
    },

    lastNetworkType: {
      type: String,
      default: "unknown",
    },

    // Phase 4: Node capability, battery, participation consent & stability telemetry
    supportedServices: {
      type: [String],
      default: [],
    },

    appVersion: {
      type: String,
      default: "",
    },

    batteryLevel: {
      type: Number,
      min: 0,
      max: 100,
      default: null,
    },

    isCharging: {
      type: Boolean,
      default: null,
    },

    batterySaverActive: {
      type: Boolean,
      default: false,
    },

    minBatteryPercent: {
      type: Number,
      min: 0,
      max: 95,
      default: 15,
    },

    wifiOnly: {
      type: Boolean,
      default: false,
    },

    // Owner consent for real-device page-load tests ("Allow full page-load tests"),
    // reported in each heartbeat. Allocation requires a fresh report (reportedAt).
    pageLoadCapability: {
      optedIn: { type: Boolean, default: false },
      wifiOnly: { type: Boolean, default: true },
      webViewVersion: { type: String, default: null, maxlength: 40 },
      webViewMajor: { type: Number, default: null, min: 0, max: 10000 },
      reportedAt: { type: Date, default: null },
    },

    allowBackgroundParticipation: {
      type: Boolean,
      default: true,
    },

    networkStabilityScore: {
      type: Number,
      min: 0,
      max: 100,
      default: 100,
    },

    recentNetworkChanges: {
      type: Number,
      min: 0,
      default: 0,
    },

    apiKey: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },

    totalUsedBytes: {
      type: Number,
      default: 0,
    },
    healthScore: {
      type: Number,
      default: 1.0,
    },
    healthScoreVersion: {
      type: Number,
      default: 1,
    },
    consecutiveHealthyChecks: {
      type: Number,
      default: 0,
    },
    provenance: {
      type: String,
      enum: ['physical_device', 'automated_test', 'simulated_dev', 'historical_unverified', 'historical_import'],
      default: 'simulated_dev',
      index: true,
    },
  },
  { timestamps: true }
);

nodeDeviceSchema.index({ provenance: 1, status: 1 });

export default mongoose.model("NodeDevice", nodeDeviceSchema);
