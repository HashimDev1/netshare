import mongoose from 'mongoose';

const sslCertificateRunSchema = new mongoose.Schema({
  monitorId: { type: mongoose.Schema.Types.ObjectId, ref: 'SslCertificateMonitor', required: true, index: true },
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  sequence: { type: Number, required: true, min: 1 },
  taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'TestingTask', required: true, unique: true },
  status: { type: String, enum: ['queued', 'running', 'completed', 'failed', 'cancelled'], default: 'queued', index: true },
  certificateStatus: {
    type: String,
    enum: ['valid', 'expiring_soon', 'expired', 'untrusted', 'changed', 'failed', null],
    default: null,
  },
  analysisStatus: {
    type: String,
    enum: [
      'valid', 'expiring_soon', 'expired',
      'hostname_mismatch', 'untrusted_chain', 'self_signed',
      'renewed', 'changed', 'tls_handshake_failure', 'unreachable', 'unsupported', null,
    ],
    default: null,
  },
  trusted: { type: Boolean, default: null },
  hostnameMatch: { type: Boolean, default: null },
  chainTrusted: { type: Boolean, default: null },
  isSelfSigned: { type: Boolean, default: null },
  renewalDetected: { type: Boolean, default: false },
  subjectAltNames: { type: [String], default: [] },
  failureCategory: { type: String, maxlength: 64, default: null },
  subject: { type: String, maxlength: 500, default: null },
  issuer: { type: String, maxlength: 500, default: null },
  fingerprintSha256: { type: String, match: /^[a-f0-9]{64}$/, default: null },
  previousFingerprintSha256: { type: String, match: /^[a-f0-9]{64}$/, default: null },
  fingerprintChanged: { type: Boolean, default: false },
  issuerChanged: { type: Boolean, default: false },
  validFrom: { type: Date, default: null },
  validTo: { type: Date, default: null },
  daysRemaining: { type: Number, default: null },
  tlsProtocol: { type: String, maxlength: 64, default: null },
  tlsHandshakeMs: { type: Number, min: 0, default: null },
  nodeRegion: { type: String, maxlength: 80, default: '' },
  observedExitCountryCode: { type: String, maxlength: 16, default: 'UNKNOWN' },
  observedConnectionClass: { type: String, enum: ['direct', 'vpn', 'proxy', 'hosting', 'cloud', 'external_probe', 'external_lighthouse', 'unknown'], default: 'unknown' },
  observedExternalVpn: { type: Boolean, default: false },
  errorReason: { type: String, maxlength: 1000, default: null },
  scheduledAt: { type: Date, default: Date.now },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  creditsCharged: { type: Number, default: 0, min: 0 },
}, { timestamps: true });

sslCertificateRunSchema.index({ monitorId: 1, sequence: 1 }, { unique: true });

export default mongoose.model('SslCertificateRun', sslCertificateRunSchema);
