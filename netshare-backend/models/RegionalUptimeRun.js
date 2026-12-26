import mongoose from 'mongoose';

const regionalUptimeRunSchema = new mongoose.Schema({
  monitorId: { type: mongoose.Schema.Types.ObjectId, ref: 'RegionalUptimeMonitor', required: true, index: true },
  sequence: { type: Number, required: true, min: 1 },
  taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'TestingTask', required: true, unique: true },
  region: { type: String, required: true, maxlength: 80 },
  expectedStatusCode: { type: Number, required: true, min: 100, max: 599 },
  costCredits: { type: Number, required: true, min: 1 },
  scheduledAt: { type: Date, required: true },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  status: { type: String, enum: ['queued', 'running', 'completed', 'failed', 'cancelled'], default: 'queued', index: true },
  httpStatus: { type: Number, min: 0, max: 599, default: null },
  responseLatencyMs: { type: Number, min: 0, max: 300000, default: null },
  dnsLookupMs: { type: Number, min: 0, max: 120000, default: null },
  tcpConnectMs: { type: Number, min: 0, max: 120000, default: null },
  tlsHandshakeMs: { type: Number, min: 0, max: 120000, default: null },
  ttfbMs: { type: Number, min: 0, max: 300000, default: null },
  contentDownloadMs: { type: Number, min: 0, max: 300000, default: null },
  failureCategory: { type: String, maxlength: 64, default: null },
  outcomeCategory: {
    type: String,
    enum: [
      'available',
      'degraded_performance',
      'target_unavailable',
      'unexpected_response',
      // NetShare could not run the check. It says nothing about the target.
      'check_error',
      'node_unavailable',
      'measurement_failed',
      'unknown',
    ],
    default: 'unknown',
  },
  contentMatched: { type: Boolean, default: null },
  availabilitySuccess: { type: Boolean, default: null },
  // Other places could open the page at that moment, so this failure is not an outage.
  heldBack: { type: Boolean, default: false },
  errorReason: { type: String, maxlength: 1000, default: null },
  nodeRegion: { type: String, maxlength: 80, default: null },
  executionNodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'NodeDevice', default: null },
  executionSource: { type: String, enum: ['node', 'cloud', 'external', 'hybrid', null], default: null },
  observedExitCountryCode: { type: String, maxlength: 16, default: 'UNKNOWN' },
  observedConnectionClass: { type: String, enum: ['direct', 'vpn', 'proxy', 'hosting', 'cloud', 'external_probe', 'external_lighthouse', 'unknown'], default: 'unknown' },
  observedExternalVpn: { type: Boolean, default: false },
}, { timestamps: true });

regionalUptimeRunSchema.index({ monitorId: 1, sequence: 1 }, { unique: true });
regionalUptimeRunSchema.index({ monitorId: 1, scheduledAt: -1 });

export default mongoose.model('RegionalUptimeRun', regionalUptimeRunSchema);
