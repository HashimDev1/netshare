import mongoose from 'mongoose';

const executionSettlementSchema = new mongoose.Schema(
  {
    taskId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TestingTask',
      required: true,
      index: true,
    },
    executionId: {
      type: String,
      required: true,
      index: true,
    },
    executionIndex: {
      type: Number,
      min: 1,
      default: 1,
    },
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    nodeUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    nodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'NodeDevice',
      required: true,
      index: true,
    },
    taskResultId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TaskResult',
      default: null,
    },
    rewardTransactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CreditTransaction',
      default: null,
    },
    serviceType: {
      type: String,
      required: true,
      index: true,
    },
    targetRegion: {
      type: String,
      default: '',
    },
    observedExitCountry: {
      type: String,
      default: 'Unknown',
    },
    originalQuoteCredits: {
      type: Number,
      required: true,
      min: 0,
    },
    eligibleExecutionChargeCredits: {
      type: Number,
      required: true,
      min: 0,
    },
    clientDebitCredits: {
      type: Number,
      required: true,
      min: 0,
    },
    nodeRewardCredits: {
      type: Number,
      required: true,
      min: 0,
    },
    platformAllocationCredits: {
      type: Number,
      required: true,
      min: 0,
    },
    eligibleExecutionChargeSubunits: {
      type: Number,
      required: true,
      min: 0,
    },
    nodeRewardSubunits: {
      type: Number,
      required: true,
      min: 0,
    },
    platformAllocationSubunits: {
      type: Number,
      required: true,
      min: 0,
    },
    nodeRevenueSharePercent: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
    },
    platformRevenueSharePercent: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
    },
    policyVersion: {
      type: String,
      required: true,
      default: 'policy-v2',
    },
    settlementKind: {
      type: String,
      enum: ['task_execution', 'monitor_run', 'reconciliation_adjustment'],
      default: 'task_execution',
    },
    settlementStatus: {
      type: String,
      enum: ['settled', 'failed', 'refunded'],
      default: 'settled',
      index: true,
    },
    withdrawable: {
      type: Boolean,
      default: true,
    },
    selfFunded: {
      type: Boolean,
      default: false,
    },
    evidenceSummary: {
      statusCode: { type: Number, default: null },
      latencyMs: { type: Number, default: null },
      bandwidthUsedMB: { type: Number, default: 0 },
      uploadBandwidthMB: { type: Number, default: 0 },
      connectionClass: { type: String, default: 'unknown' },
      provenance: { type: String, default: 'persisted' },
    },
    settledAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
    },
  },
  { timestamps: true }
);

executionSettlementSchema.index({ nodeUserId: 1, settledAt: -1 });
executionSettlementSchema.index({ clientId: 1, settledAt: -1 });

export default mongoose.model('ExecutionSettlement', executionSettlementSchema);
