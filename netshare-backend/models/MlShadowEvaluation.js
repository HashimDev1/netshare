import mongoose from "mongoose";

const mlShadowEvaluationSchema = new mongoose.Schema(
  {
    taskId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "TestingTask",
      index: true,
      default: null,
    },
    targetRegion: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    decisionTimestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
    eligibleCandidateCount: {
      type: Number,
      required: true,
      min: 0,
    },
    analyticalSelection: {
      nodeId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "NodeDevice",
        required: true,
      },
      score: {
        type: Number,
        required: true,
      },
    },
    mlSelection: {
      nodeId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "NodeDevice",
        default: null,
      },
      score: {
        type: Number,
        default: null,
      },
      status: {
        type: String,
        enum: ["success", "timeout", "circuit_open", "service_error", "disabled"],
        default: "success",
      },
      errorReason: {
        type: String,
        default: null,
      },
      modelVersion: {
        type: String,
        default: "1.0.0",
      },
      schemaVersion: {
        type: String,
        default: "1.0.0",
      },
      latencyMs: {
        type: Number,
        default: null,
      },
    },
    agreement: {
      type: Boolean,
      default: false,
    },
    provenance: {
      type: String,
      enum: ["production", "automated_test", "simulated_dev", "historical_unverified"],
      default: "simulated_dev",
      index: true,
    },
    taskOutcome: {
      success: {
        type: Boolean,
        default: null,
      },
      statusCode: {
        type: Number,
        default: null,
      },
      latencyMs: {
        type: Number,
        default: null,
      },
      settledAt: {
        type: Date,
        default: null,
      },
    },
  },
  {
    timestamps: true,
  }
);

mlShadowEvaluationSchema.index({ decisionTimestamp: -1 });
mlShadowEvaluationSchema.index({ "analyticalSelection.nodeId": 1 });
mlShadowEvaluationSchema.index({ "mlSelection.nodeId": 1 });
mlShadowEvaluationSchema.index({ provenance: 1, decisionTimestamp: -1 });
// 30-day retention policy to prevent unbounded collection growth
mlShadowEvaluationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });

const MlShadowEvaluation = mongoose.model("MlShadowEvaluation", mlShadowEvaluationSchema);
export default MlShadowEvaluation;
