import mongoose from "mongoose";

const nodeHeartbeatSchema = new mongoose.Schema(
  {
    nodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NodeDevice",
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["online", "active", "busy", "idle", "paused", "offline"],
      default: "online",
    },
    cpuUsage: {
      type: Number,
      default: null,
    },
    memoryUsage: {
      type: Number,
      default: null,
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
    networkStatus: {
      latencyMs: { type: Number, default: null },
      uploadSpeedMbps: { type: Number, default: null },
      downloadSpeedMbps: { type: Number, default: null },
      packetLoss: { type: Number, default: null },
      packetLossSource: { type: String, default: null },
      stabilityJitterMs: { type: Number, default: null },
      ipAddress: { type: String, default: "" },
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

// Expire heartbeats after 7 days to maintain lightweight database
nodeHeartbeatSchema.index({ timestamp: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 7 });
nodeHeartbeatSchema.index({ nodeId: 1, timestamp: -1 });
nodeHeartbeatSchema.index({ provenance: 1, timestamp: -1 });

export default mongoose.model("NodeHeartbeat", nodeHeartbeatSchema);
