import mongoose from 'mongoose';

const sslCertificateMonitorSchema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'SslProject', default: null, index: true },
  name: { type: String, trim: true, maxlength: 120, default: null },
  clientRequestKey: { type: String, maxlength: 100, default: undefined },
  requestHash: { type: String, match: /^[a-f0-9]{64}$/, default: undefined },
  targetUrl: { type: String, required: true, maxlength: 2048 },
  hostname: { type: String, required: true, trim: true, lowercase: true, maxlength: 255 },
  targetRegion: { type: String, required: true, trim: true, maxlength: 80 },
  executionMode: { type: String, enum: ['auto', 'cloud', 'node'], default: 'auto' },
  warningDays: { type: Number, required: true, min: 1, max: 90, default: 30 },
  intervalMinutes: { type: Number, required: true, min: 5, max: 1440 },
  maxRuns: { type: Number, required: true, min: 1, max: 500 },
  scheduledRuns: { type: Number, default: 0, min: 0 },
  inFlightRuns: { type: Number, default: 0, min: 0, max: 1 },
  completedRuns: { type: Number, default: 0, min: 0 },
  failedRuns: { type: Number, default: 0, min: 0 },
  warningRuns: { type: Number, default: 0, min: 0 },
  perRunCredits: { type: Number, required: true, min: 1 },
  creditBudget: { type: Number, required: true, min: 1 },
  availableCredits: { type: Number, required: true, min: 0 },
  inFlightCredits: { type: Number, default: 0, min: 0 },
  spentCredits: { type: Number, default: 0, min: 0 },
  refundedCredits: { type: Number, default: 0, min: 0 },
  pricingSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  status: { type: String, enum: ['active', 'paused', 'completed', 'budget_exhausted', 'cancelled'], default: 'active', index: true },
  baselineFingerprintSha256: { type: String, match: /^[a-f0-9]{64}$/, default: null },
  lastFingerprintSha256: { type: String, match: /^[a-f0-9]{64}$/, default: null },
  lastIssuer: { type: String, maxlength: 500, default: null },
  lastSubject: { type: String, maxlength: 500, default: null },
  lastValidFrom: { type: Date, default: null },
  lastValidTo: { type: Date, default: null },
  lastDaysRemaining: { type: Number, default: null },
  lastTlsProtocol: { type: String, maxlength: 64, default: null },
  lastTlsHandshakeMs: { type: Number, min: 0, default: null },
  lastTrusted: { type: Boolean, default: null },
  lastSubjectAltNames: { type: [String], default: [] },
  lastHostnameMatch: { type: Boolean, default: null },
  lastChainTrusted: { type: Boolean, default: null },
  lastIsSelfSigned: { type: Boolean, default: null },
  lastRenewalDetected: { type: Boolean, default: false },
  // When this certificate usually would have been replaced, learned from earlier renewals.
  renewalExpectedAt: { type: Date, default: null },
  lateRenewalToldFor: { type: String, match: /^[a-f0-9]{64}$/, default: null },
  lastAnalysisStatus: {
    type: String,
    enum: [
      'pending', 'valid', 'expiring_soon', 'expired',
      'hostname_mismatch', 'untrusted_chain', 'self_signed',
      'renewed', 'changed', 'tls_handshake_failure', 'unreachable', 'unsupported',
    ],
    default: 'pending',
  },
  lastCertificateStatus: {
    type: String,
    enum: ['pending', 'valid', 'expiring_soon', 'expired', 'untrusted', 'changed', 'failed'],
    default: 'pending',
  },
  lastErrorReason: { type: String, maxlength: 1000, default: null },
  certificateChanged: { type: Boolean, default: false },
  alertPreferences: {
    alertOnExpiring: { type: Boolean, default: true },
    alertOnExpired: { type: Boolean, default: true },
    alertOnUntrusted: { type: Boolean, default: true },
    alertOnChange: { type: Boolean, default: true },
    alertOnRenewal: { type: Boolean, default: false },
    alertOnFailure: { type: Boolean, default: true },
    emailEnabled: { type: Boolean, default: true },
    cooldownMinutes: { type: Number, min: 0, max: 1440, default: 15 },
  },
  lastAlertedAt: { type: Date, default: null },
  deletedAt: { type: Date, default: null },
  pausedAt: { type: Date, default: null },
  nextRunAt: { type: Date, default: null, index: true },
  lastRunAt: { type: Date, default: null },
  terminalAt: { type: Date, default: null },
}, { timestamps: true });

sslCertificateMonitorSchema.index({ status: 1, nextRunAt: 1 });
sslCertificateMonitorSchema.index({ clientId: 1, deletedAt: 1, createdAt: -1 });
sslCertificateMonitorSchema.index({ projectId: 1, deletedAt: 1 });
sslCertificateMonitorSchema.index({ clientId: 1, clientRequestKey: 1 }, {
  unique: true,
  partialFilterExpression: { clientRequestKey: { $type: 'string' } },
});

export default mongoose.model('SslCertificateMonitor', sslCertificateMonitorSchema);
