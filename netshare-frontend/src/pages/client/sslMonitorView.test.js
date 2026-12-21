import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSslMonitorCreationEnabled,
  validateSslMonitorInput,
  summarizeSslMonitors,
  certStatusLabel,
  classifySslHealth,
  shortFingerprint,
  formatColonFingerprint,
  isModernTls,
  hostMatchesSan,
  normalizeSslCert,
  gradeCertificate,
  buildSslVerdict,
  buildSslChecks,
  computeCertLifetime,
  buildSslTimelineEvents,
  formatReadableDn,
  plainEnglishSslError,
  SSL_SERVICE_TAGLINE,
  SSL_TABS,
  SSL_SCOPE_LIMIT,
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
  assert.equal(formatColonFingerprint('9f2a112233445566c411'), '9F:2A:…:C4:11');
  assert.ok(SSL_SERVICE_TAGLINE.includes('HTTPS certificate'));
  assert.deepEqual(SSL_TABS.map(t => t.id), ['overview', 'certificate', 'history', 'evidence']);
  assert.match(SSL_SCOPE_LIMIT, /SSL Labs/i);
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

test('gradeCertificate covers all required certificate health grades and null when key fields missing', () => {
  // Missing key fields -> null
  assert.equal(gradeCertificate(null), null);
  assert.equal(gradeCertificate({ hostname: 'example.com' }), null);
  assert.equal(gradeCertificate({ trusted: true }), null); // missing daysRemaining

  // Expired -> F
  assert.equal(gradeCertificate({ trusted: false, daysRemaining: -2 }).value, 'F');
  assert.equal(gradeCertificate({ certificateStatus: 'expired', daysRemaining: 5 }).value, 'F');

  // Self-signed -> F
  assert.equal(gradeCertificate({ trusted: false, isSelfSigned: true, daysRemaining: 60 }).value, 'F');

  // Untrusted / chain untrusted -> F
  assert.equal(gradeCertificate({ trusted: false, chainTrusted: false, daysRemaining: 60 }).value, 'F');
  assert.equal(gradeCertificate({ trusted: true, chainTrusted: false, daysRemaining: 60 }).value, 'F');

  // Hostname mismatch -> "Name mismatch"
  assert.equal(gradeCertificate({ trusted: true, hostnameMatch: false, daysRemaining: 60 }).value, 'Name mismatch');
  assert.equal(gradeCertificate({ trusted: false, hostnameMatch: false, chainTrusted: true, daysRemaining: 60 }).value, 'Name mismatch');

  // < 14 days -> B (warn)
  const under14 = gradeCertificate({ trusted: true, chainTrusted: true, hostnameMatch: true, isSelfSigned: false, tlsProtocol: 'TLS 1.3', daysRemaining: 10 });
  assert.equal(under14.value, 'B');
  assert.equal(under14.tone, 'warn');

  // Legacy TLS 1.0/1.1 -> B (warn)
  const tls11 = gradeCertificate({ trusted: true, chainTrusted: true, hostnameMatch: true, isSelfSigned: false, tlsProtocol: 'TLS 1.1', daysRemaining: 60 });
  assert.equal(tls11.value, 'B');
  assert.equal(tls11.tone, 'warn');
  assert.equal(isModernTls('TLSv1.0'), false);
  assert.equal(isModernTls('TLS 1.3'), true);
  assert.equal(isModernTls(''), null);

  // < 30 days -> A- (warn, ASCII for ScoreBadge compatibility)
  const under30 = gradeCertificate({ trusted: true, chainTrusted: true, hostnameMatch: true, isSelfSigned: false, tlsProtocol: 'TLS 1.3', daysRemaining: 23 });
  assert.equal(under30.value, 'A-');
  assert.equal(under30.display, 'A−');
  assert.equal(under30.tone, 'warn');

  // >= 30 days, trusted, modern TLS -> A (good)
  const healthy = gradeCertificate({ trusted: true, chainTrusted: true, hostnameMatch: true, isSelfSigned: false, tlsProtocol: 'TLS 1.3', daysRemaining: 72 });
  assert.equal(healthy.value, 'A');
  assert.equal(healthy.tone, 'good');
});

test('hostMatchesSan, verdict, checks, lifetime, and timeline helpers produce honest UI data', () => {
  assert.equal(hostMatchesSan('shop.example.com', 'shop.example.com'), true);
  assert.equal(hostMatchesSan('shop.example.com', '*.example.com'), true);
  assert.equal(hostMatchesSan('a.b.example.com', '*.example.com'), false);
  assert.equal(hostMatchesSan('other.org', 'example.com'), false);

  const cert = normalizeSslCert({
    sslCheck: {
      hostname: 'shop.example.com',
      issuer: 'CN=R11, O=Let\'s Encrypt, C=US',
      validFrom: '2026-10-14T00:00:00.000Z',
      validTo: '2027-01-12T04:59:00.000Z',
      daysRemaining: 23,
      trusted: true,
      chainTrusted: true,
      hostnameMatch: true,
      isSelfSigned: false,
      tlsProtocol: 'TLS 1.3',
      subjectAltNames: ['shop.example.com', 'example.com'],
      fingerprintSha256: '9f2a112233445566c411',
    },
  });

  const verdict = buildSslVerdict({ cert, lastCheckText: 'today 6:00 AM' });
  assert.equal(verdict.headline, 'Valid certificate, expires in 23 days');
  assert.match(verdict.explanation, /Renew before/i);
  assert.ok(verdict.chips.includes("Let's Encrypt R11"));

  const checks = buildSslChecks(cert);
  assert.equal(checks.length, 6);
  assert.equal(checks.find(c => c.id === 'expiry').status, 'warn');
  assert.equal(checks.find(c => c.id === 'trusted').status, 'pass');

  const life = computeCertLifetime(cert, Date.parse('2026-12-20T00:00:00.000Z'));
  assert.ok(life.progressPct > 50 && life.progressPct < 90);
  assert.equal(life.tone, 'warn');

  const events = buildSslTimelineEvents({
    monitor: { createdAt: '2026-08-02T00:00:00.000Z' },
    runs: [
      { _id: '1', sequence: 1, status: 'failed', analysisStatus: 'tls_handshake_failure', errorReason: 'Connection reset', completedAt: '2026-10-01T00:00:00.000Z' },
      { _id: '2', sequence: 2, status: 'completed', renewalDetected: true, issuerChanged: true, issuer: 'CN=R11, O=Let\'s Encrypt', completedAt: '2026-10-14T00:00:00.000Z' },
    ],
  });
  assert.equal(events.length, 3);
  assert.equal(events[0].title, 'Renewed');
  assert.equal(events[1].title, 'TLS handshake failed');
  assert.equal(events[2].title, 'Monitoring started');
});

test('formatReadableDn and plainEnglishSslError keep SSL verdicts readable without repeating raw codes', () => {
  assert.equal(formatReadableDn('CN=github.com, O=GitHub, Inc., C=US'), 'github.com (GitHub, Inc.)');
  assert.equal(formatReadableDn('CN=*.badssl.com, O=BadSSL'), '*.badssl.com (BadSSL)');
  assert.match(plainEnglishSslError({ failureCategory: 'self_signed', isSelfSigned: true }), /self-signed/i);
  assert.match(plainEnglishSslError({ failureCategory: 'expired', daysRemaining: -10 }), /expired/i);
  assert.match(plainEnglishSslError({ failureCategory: 'hostname_mismatch', hostnameMatch: false }), /domain name/i);
  assert.match(plainEnglishSslError({ failureCategory: 'untrusted_root' }), /untrusted root/i);

  const selfSignedVerdict = buildSslVerdict({
    cert: { hostname: 'self-signed.badssl.com', trusted: false, chainTrusted: false, isSelfSigned: true, failureCategory: 'self_signed', errorReason: 'DEPTH_ZERO_SELF_SIGNED_CERT' },
  });
  assert.equal(selfSignedVerdict.grade.value, 'F');
  assert.equal(selfSignedVerdict.explanation, 'This certificate is self-signed, so browsers will show a security warning.');
  assert.ok(!/DEPTH_ZERO_SELF_SIGNED_CERT/.test(selfSignedVerdict.explanation));

  const checks = buildSslChecks({ hostname: 'self-signed.badssl.com', trusted: false, chainTrusted: false, isSelfSigned: true, hostnameMatch: true, errorReason: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  assert.equal(checks.find(c => c.id === 'trusted').detail, undefined, 'do not repeat error inside checks');
});
