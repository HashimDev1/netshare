import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSslMonitorCreationEnabled,
  validateSslMonitorInput,
  summarizeSslMonitors,
  certStatusLabel,
  classifySslHealth,
  shortFingerprint,
  SSL_SERVICE_TAGLINE,
} from './sslMonitorView.js';

test('ssl monitor creation requires backend sslCertificateMonitorEnabled flag', () => {
  assert.equal(isSslMonitorCreationEnabled({ sslCertificateMonitorEnabled: true }), true);
  assert.equal(isSslMonitorCreationEnabled({ sslCertificateMonitorEnabled: false }), false);
  assert.equal(isSslMonitorCreationEnabled(null), false);
});

test('ssl monitor form validation requires HTTPS port 443 and bounded warningDays', () => {
  const valid = validateSslMonitorInput({
    targetUrl: 'https://example.com',
    warningDays: 30,
    intervalMinutes: 60,
    maxRuns: 10,
    creditBudget: 100,
  });
  assert.deepEqual(valid, {});

  const invalid = validateSslMonitorInput({
    targetUrl: 'http://example.com',
    warningDays: 120,
    intervalMinutes: 2,
    maxRuns: 0,
    creditBudget: 0,
  });
  assert.ok(invalid.targetUrl);
  assert.ok(invalid.warningDays);
  assert.ok(invalid.intervalMinutes);
  assert.ok(invalid.maxRuns);
  assert.ok(invalid.creditBudget);
});

test('ssl monitor summary and label helpers compute accurate metrics', () => {
  const summary = summarizeSslMonitors([
    { status: 'active', lastCertificateStatus: 'valid', completedRuns: 4, spentCredits: 32 },
    { status: 'paused', lastCertificateStatus: 'expiring_soon', completedRuns: 2, spentCredits: 16 },
  ]);
  assert.deepEqual(summary, {
    total: 2,
    active: 1,
    healthy: 1,
    alerts: 1,
    checks: 6,
    credits: 48,
  });
  assert.equal(certStatusLabel('expiring_soon'), 'Expiring soon');
  assert.equal(shortFingerprint('abcdef1234567890abcdef1234567890'), 'abcdef123456…1234567890');
  assert.ok(SSL_SERVICE_TAGLINE.includes('HTTPS certificate'));
});

test('classifySslHealth provides clear diagnosis and recommended actions for expired, mismatch, and untrusted certs', () => {
  const mismatch = classifySslHealth({
    lastCertificateStatus: 'untrusted',
    hostname: 'shop.example.com',
    lastErrorReason: 'Certificate hostname mismatch for shop.example.com',
  });
  assert.equal(mismatch.severity, 'critical');
  assert.match(mismatch.action, /SAN|domain/i);

  const expired = classifySslHealth({ lastCertificateStatus: 'expired', lastDaysRemaining: -3 });
  assert.equal(expired.severity, 'critical');
  assert.match(expired.action, /renewed TLS certificate/i);

  const valid = classifySslHealth({ lastCertificateStatus: 'valid', lastDaysRemaining: 45, warningDays: 30, targetRegion: 'Pakistan' });
  assert.equal(valid.severity, 'healthy');

  const selfSigned = classifySslHealth({ lastCertificateStatus: 'untrusted', lastAnalysisStatus: 'self_signed' });
  assert.equal(selfSigned.severity, 'critical');
  assert.match(selfSigned.headline, /Self-signed/i);

  const renewed = classifySslHealth({ lastCertificateStatus: 'changed', lastAnalysisStatus: 'renewed', lastDaysRemaining: 88 });
  assert.equal(renewed.severity, 'healthy');
  assert.equal(certStatusLabel('hostname_mismatch'), 'Hostname mismatch');
  assert.equal(certStatusLabel('tls_handshake_failure'), 'TLS handshake failed');
});
