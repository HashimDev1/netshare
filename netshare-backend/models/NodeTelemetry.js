import mongoose from "mongoose";

const nodeTelemetrySchema = new mongoose.Schema(
  {
    nodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NodeDevice",
      required: true,
      index: true,
    },
    cpuUsage: {
      type: Number,
      default: null, // null if unmeasured on mobile
    },
    memoryUsage: {
      type: Number,
      default: null, // null if unmeasured on mobile
    },
    bandwidthUsed: {
      type: Number,
      default: 0, // In MB
    },
    latency: {
      type: Number,
      default: null, // Unmeasured until a sample exists
    },
    packetLoss: {
      type: Number,
      default: null, // Unmeasured, not zero loss
    },
    onlineStatus: {
      type: String,
      enum: ["online", "active", "busy", "idle", "paused", "offline"],
      default: "online",
      index: true,
    },
    provenance: {
      type: String,
      enum: ["physical_device", "automated_test", "simulated_dev", "historical_unverified", "historical_import"],
      default: "simulated_dev",
      index: true,
    },
    clientTimestamp: {
      type: Date,
      default: null,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

// Expire after 14 days
nodeTelemetrySchema.index({ timestamp: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 14 });
nodeTelemetrySchema.index({ nodeId: 1, timestamp: -1 });
nodeTelemetrySchema.index({ provenance: 1, timestamp: -1 });

export default mongoose.model("NodeTelemetry", nodeTelemetrySchema);
