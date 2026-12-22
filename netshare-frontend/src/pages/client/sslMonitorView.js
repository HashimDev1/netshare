import { isAllowedDevLocalhostUrl } from "../../utils/devUrlValidation.js";

export const SSL_SERVICE_TAGLINE =
  "Monitor your website's HTTPS certificate, expiration date, and security status. Receive alerts before certificate problems affect your visitors.";

export const SSL_MONITOR_INTERVALS = [5, 15, 30, 60, 180, 360, 720, 1440];

export const SSL_TABS = Object.freeze([
  { id: 'overview', label: 'Overview' },
  { id: 'certificate', label: 'Certificate' },
  { id: 'history', label: 'History' },
  { id: 'evidence', label: 'Evidence' },
]);

export const SSL_SCOPE_LIMIT =
  "This grade covers the certificate only. Cipher suites, key exchange and revocation aren't tested, so it isn't the same as an SSL Labs server grade.";

export const isSslMonitorCreationEnabled = capabilities =>
  Boolean(capabilities && capabilities.sslCertificateMonitorEnabled === true);

export const validateSslMonitorInput = form => {
  const errors = {};
  if (typeof form.targetUrl !== 'string' || !form.targetUrl.trim()) {
    errors.targetUrl = 'Target URL is required.';
  } else {
    try {
      const parsed = new URL(form.targetUrl.trim());
      const allowLocal = isAllowedDevLocalhostUrl(parsed);
      if (parsed.protocol !== 'https:' || (!allowLocal && parsed.port && parsed.port !== '443') || parsed.username || parsed.password || parsed.hash) {
        errors.targetUrl = 'Use an HTTPS URL on port 443 without credentials or fragments.';
      }
    } catch {
      errors.targetUrl = 'Enter a valid HTTPS URL (e.g. https://example.com).';
    }
  }
  const warn = Number(form.warningDays);
  if (!Number.isInteger(warn) || warn < 1 || warn > 90) {
    errors.warningDays = 'Warning threshold must be between 1 and 90 days.';
  }
  const interval = Number(form.intervalMinutes);
  if (!Number.isInteger(interval) || interval < 5 || interval > 1440) {
    errors.intervalMinutes = 'Interval must be between 5 and 1440 minutes.';
  }
  const maxRuns = Number(form.maxRuns);
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > 500) {
    errors.maxRuns = 'Maximum checks must be between 1 and 500.';
  }
  const budget = Number(form.creditBudget);
  if (!Number.isInteger(budget) || budget < 1 || budget > 50000) {
    errors.creditBudget = 'Credit budget must be between 1 and 50,000.';
  }
  return errors;
};

export const displayTimestamp = value =>
  value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Not recorded';

export const formatShortDate = value => {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Not recorded';
  return new Date(value).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
};

export const formatShortDateTime = value => {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Not recorded';
  return new Date(value).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

export const formatShortMonthDay = value => {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  return new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const parseDnField = (raw, key) => {
  const re = new RegExp(`(?:^|,\\s*)${key}=(.+?)(?=,\\s*[A-Za-z]{1,4}=|$)`, 'i');
  const m = String(raw || '').match(re);
  return m?.[1]?.trim().replace(/^["']|["']$/g, '') || '';
};

export const formatIssuerShort = issuer => {
  const raw = String(issuer || '').trim();
  if (!raw) return 'Not yet checked';
  const cn = parseDnField(raw, 'CN');
  const org = parseDnField(raw, 'O');
  if (org && cn && cn.toLowerCase() !== org.toLowerCase()) {
    return /^R\d+$/i.test(cn) ? `${org} ${cn}` : `${cn} (${org})`;
  }
  if (org) return org;
  if (cn) return cn;
  return raw.length > 40 ? `${raw.slice(0, 37)}…` : raw;
};

export const formatReadableDn = dn => {
  const raw = String(dn || '').trim();
  if (!raw) return 'Not recorded';
  const cn = parseDnField(raw, 'CN');
  const org = parseDnField(raw, 'O');
  if (cn && org && cn.toLowerCase() !== org.toLowerCase()) return `${cn} (${org})`;
  if (cn) return cn;
  if (org) return org;
  return raw.length > 48 ? `${raw.slice(0, 45)}…` : raw;
};

export const plainEnglishSslError = cert => {
  const cat = String(cert?.failureCategory || cert?.analysisStatus || '').toLowerCase();
  const err = String(cert?.errorReason || '').toLowerCase();
  if (cat === 'expired' || cert?.certificateStatus === 'expired' || (typeof cert?.daysRemaining === 'number' && cert.daysRemaining < 0) || /\bexpired\b/.test(err)) {
    return 'This certificate has expired, so browsers will show a security warning.';
  }
  if (cat === 'not_yet_valid' || /not yet valid|notyetvalid/.test(err)) {
    return 'This certificate is not yet valid, so browsers will show a security warning.';
  }
  if (cat === 'hostname_mismatch' || cert?.hostnameMatch === false || /altname|hostname|mismatch/.test(err)) {
    return 'This certificate does not match this domain name, so browsers will show a security warning.';
  }
  if (cat === 'self_signed' || cert?.isSelfSigned === true || /depth_zero_self_signed|self[- ]signed certificate$/.test(err)) {
    return 'This certificate is self-signed, so browsers will show a security warning.';
  }
  if (cat === 'untrusted_root' || /unable_to_get_issuer|unable_to_verify_leaf|self_signed_cert_in_chain/.test(err)) {
    return 'This certificate is issued by an untrusted root authority, so browsers will show a security warning.';
  }
  return 'The certificate chain could not be verified, so browsers will show a security warning.';
};

export const formatSslExpiration = monitor => {
  const status = monitor?.lastCertificateStatus || 'pending';
  const days = monitor?.lastDaysRemaining;
  const validTo = monitor?.lastValidTo;

  if (status === 'pending' && days == null && !validTo) {
    return 'Not yet checked';
  }
  if (status === 'expired' || (typeof days === 'number' && days < 0)) {
    if (validTo && Number.isFinite(Date.parse(validTo))) {
      return `Expired on ${new Date(validTo).toLocaleDateString()}`;
    }
    return 'Expired';
  }
  if (typeof days === 'number' && Number.isFinite(days)) {
    if (days === 0) return 'Expires today';
    if (days <= 14 || status === 'expiring_soon') {
      return `Expires soon (${days} day${days === 1 ? '' : 's'})`;
    }
    return `${days} day${days === 1 ? '' : 's'} remaining`;
  }
  if (validTo && Number.isFinite(Date.parse(validTo))) {
    return `Expires ${new Date(validTo).toLocaleDateString()}`;
  }
  return 'Not yet checked';
};

export const shortFingerprint = value => {
  if (!value || typeof value !== 'string') return 'Not recorded';
  return value.length > 20 ? `${value.slice(0, 12)}…${value.slice(-10)}` : value;
};

export const formatColonFingerprint = value => {
  if (!value || typeof value !== 'string') return 'Not recorded';
  const hex = value.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  if (hex.length < 8) return value;
  const pairs = hex.match(/.{1,2}/g) || [];
  if (pairs.length <= 4) return pairs.join(':');
  return `${pairs[0]}:${pairs[1]}:…:${pairs[pairs.length - 2]}:${pairs[pairs.length - 1]}`;
};

export const certStatusLabel = status => ({
  pending: 'Pending initial check',
  valid: 'Trusted & Valid',
  expiring_soon: 'Expiring soon',
  expired: 'Expired',
  untrusted: 'Untrusted / Mismatch',
  hostname_mismatch: 'Hostname mismatch',
  untrusted_chain: 'Untrusted chain',
  self_signed: 'Self-signed certificate',
  renewed: 'Certificate renewed',
  changed: 'Fingerprint changed',
  failed: 'Probe failed',
  tls_handshake_failure: 'TLS handshake failed',
  unreachable: 'Host unreachable',
  unsupported: 'Unsupported target',
}[status] || status || 'Unknown');

export const summarizeSslMonitors = monitors => {
  const list = Array.isArray(monitors) ? monitors : [];
  const attentionSet = new Set(['expiring_soon', 'expired', 'untrusted', 'changed', 'hostname_mismatch', 'untrusted_chain', 'self_signed']);
  return {
    total: list.length,
    active: list.filter(m => m.status === 'active').length,
    healthy: list.filter(m => m.lastCertificateStatus === 'valid').length,
    alerts: list.filter(m => attentionSet.has(m.lastAnalysisStatus || m.lastCertificateStatus)).length,
    checks: list.reduce((sum, m) => sum + Number(m.completedRuns || 0), 0),
    credits: list.reduce((sum, m) => sum + Number(m.spentCredits || 0), 0),
  };
};

export const actualRefundCredits = payload =>
  Number.isFinite(Number(payload?.monitor?.refundedCredits)) ? Number(payload.monitor.refundedCredits) : null;

export const isModernTls = protocol => {
  const raw = String(protocol || '').trim();
  if (!raw) return null;
  if (/TLS\s*v?1\.[23]\b/i.test(raw)) return true;
  if (/TLS\s*v?1(?:\.[01])?$/i.test(raw) || /SSL\s*v?[23]\b/i.test(raw)) return false;
  return null;
};

export const hostMatchesSan = (hostname, san) => {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  const pattern = String(san || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host || !pattern) return false;
  if (pattern === host) return true;
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(2);
    if (!host.endsWith(`.${suffix}`)) return false;
    const label = host.slice(0, host.length - suffix.length - 1);
    return label.length > 0 && !label.includes('.');
  }
  return false;
};

const extractHostFromUrl = value => {
  if (!value || typeof value !== 'string') return '';
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return value.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0].toLowerCase();
  }
};

/** Normalizes either an SslCertificateMonitor document or a one-off task `sslCheck` payload. */
export const normalizeSslCert = ({ monitor = null, sslCheck = null, hostname = null, targetUrl = null } = {}) => {
  if (sslCheck) {
    return {
      hostname: sslCheck.hostname || hostname || extractHostFromUrl(targetUrl),
      port: Number(sslCheck.port) || 443,
      subject: sslCheck.subject || null,
      issuer: sslCheck.issuer || null,
      validFrom: sslCheck.validFrom || null,
      validTo: sslCheck.validTo || null,
      daysRemaining: typeof sslCheck.daysRemaining === 'number' && Number.isFinite(sslCheck.daysRemaining)
        ? sslCheck.daysRemaining
        : null,
      trusted: typeof sslCheck.trusted === 'boolean' ? sslCheck.trusted : null,
      chainTrusted: typeof sslCheck.chainTrusted === 'boolean' ? sslCheck.chainTrusted : null,
      hostnameMatch: typeof sslCheck.hostnameMatch === 'boolean' ? sslCheck.hostnameMatch : null,
      isSelfSigned: typeof sslCheck.isSelfSigned === 'boolean' ? sslCheck.isSelfSigned : null,
      tlsProtocol: sslCheck.tlsProtocol || null,
      tlsHandshakeMs: typeof sslCheck.tlsHandshakeMs === 'number' && Number.isFinite(sslCheck.tlsHandshakeMs)
        ? sslCheck.tlsHandshakeMs
        : null,
      subjectAltNames: Array.isArray(sslCheck.subjectAltNames) ? sslCheck.subjectAltNames : [],
      fingerprintSha256: sslCheck.fingerprintSha256 || null,
      certificateStatus: sslCheck.certificateStatus || null,
      analysisStatus: sslCheck.analysisStatus || null,
      failureCategory: sslCheck.failureCategory || null,
      errorReason: sslCheck.trustError || sslCheck.error || null,
    };
  }
  if (monitor) {
    return {
      hostname: monitor.hostname || hostname || extractHostFromUrl(monitor.targetUrl || targetUrl),
      port: 443,
      subject: monitor.lastSubject || null,
      issuer: monitor.lastIssuer || null,
      validFrom: monitor.lastValidFrom || null,
      validTo: monitor.lastValidTo || null,
      daysRemaining: typeof monitor.lastDaysRemaining === 'number' && Number.isFinite(monitor.lastDaysRemaining)
        ? monitor.lastDaysRemaining
        : null,
      trusted: typeof monitor.lastTrusted === 'boolean' ? monitor.lastTrusted : null,
      chainTrusted: typeof monitor.lastChainTrusted === 'boolean' ? monitor.lastChainTrusted : null,
      hostnameMatch: typeof monitor.lastHostnameMatch === 'boolean' ? monitor.lastHostnameMatch : null,
      isSelfSigned: typeof monitor.lastIsSelfSigned === 'boolean' ? monitor.lastIsSelfSigned : null,
      tlsProtocol: monitor.lastTlsProtocol || null,
      tlsHandshakeMs: typeof monitor.lastTlsHandshakeMs === 'number' && Number.isFinite(monitor.lastTlsHandshakeMs)
        ? monitor.lastTlsHandshakeMs
        : null,
      subjectAltNames: Array.isArray(monitor.lastSubjectAltNames) ? monitor.lastSubjectAltNames : [],
      fingerprintSha256: monitor.lastFingerprintSha256 || null,
      certificateStatus: monitor.lastCertificateStatus || null,
      analysisStatus: monitor.lastAnalysisStatus || null,
      failureCategory: monitor.lastFailureCategory || null,
      errorReason: monitor.lastErrorReason || null,
    };
  }
  return null;
};

/**
 * Pure certificate-health grade for NetShare's SSL verdict badge.
 * Never claims an SSL Labs server grade (ciphers, key exchange & revocation are untested).
 *
 * Returns null when key fields are missing, otherwise:
 *   { value: 'A' | 'A-' | 'B' | 'F' | 'Name mismatch', display: 'A' | 'A−' | 'B' | 'F' | 'Name mismatch',
 *     tone: 'good' | 'warn' | 'bad', isLetterGrade: boolean, reason: string }
 */
export const gradeCertificate = cert => {
  if (!cert || typeof cert !== 'object') return null;

  const days = typeof cert.daysRemaining === 'number' && Number.isFinite(cert.daysRemaining)
    ? cert.daysRemaining
    : null;
  const status = String(cert.certificateStatus || '').toLowerCase();
  const analysis = String(cert.analysisStatus || '').toLowerCase();
  const err = String(cert.errorReason || '').toLowerCase();
  const hasKeySignal =
    typeof cert.trusted === 'boolean' ||
    typeof cert.chainTrusted === 'boolean' ||
    typeof cert.isSelfSigned === 'boolean' ||
    typeof cert.hostnameMatch === 'boolean' ||
    days !== null ||
    ['expired', 'untrusted', 'valid', 'expiring_soon', 'changed', 'renewed', 'hostname_mismatch', 'untrusted_chain', 'self_signed'].includes(analysis) ||
    ['expired', 'untrusted', 'valid', 'expiring_soon', 'changed'].includes(status);

  if (!hasKeySignal) return null;

  const isExpired =
    status === 'expired' ||
    analysis === 'expired' ||
    (days !== null && days < 0) ||
    /\bexpired\b/.test(err);

  if (isExpired) {
    return {
      value: 'F',
      display: 'F',
      tone: 'bad',
      isLetterGrade: true,
      reason: 'Certificate has expired.',
    };
  }

  if (cert.isSelfSigned === true || analysis === 'self_signed') {
    return {
      value: 'F',
      display: 'F',
      tone: 'bad',
      isLetterGrade: true,
      reason: 'Self-signed certificate is not trusted by public certificate stores.',
    };
  }

  if (cert.trusted === false) {
    // Allow explicit hostname mismatch when trust failed purely due to name mismatch
    const pureMismatch = cert.hostnameMatch === false && cert.chainTrusted !== false;
    if (pureMismatch) {
      return {
        value: 'Name mismatch',
        display: 'Name mismatch',
        tone: 'bad',
        isLetterGrade: false,
        reason: 'Certificate subject names do not match the requested hostname.',
      };
    }
    return {
      value: 'F',
      display: 'F',
      tone: 'bad',
      isLetterGrade: true,
      reason: 'Certificate is not trusted.',
    };
  }

  if (cert.chainTrusted === false || analysis === 'untrusted_chain') {
    return {
      value: 'F',
      display: 'F',
      tone: 'bad',
      isLetterGrade: true,
      reason: 'Certificate chain is not trusted.',
    };
  }

  if (cert.hostnameMatch === false || analysis === 'hostname_mismatch') {
    return {
      value: 'Name mismatch',
      display: 'Name mismatch',
      tone: 'bad',
      isLetterGrade: false,
      reason: 'Certificate subject names do not match the requested hostname.',
    };
  }

  if (status === 'untrusted') {
    return {
      value: 'F',
      display: 'F',
      tone: 'bad',
      isLetterGrade: true,
      reason: 'Certificate is not trusted.',
    };
  }

  if (days === null || typeof cert.trusted !== 'boolean') {
    return null;
  }

  const modern = isModernTls(cert.tlsProtocol);
  if (days < 14) {
    return {
      value: 'B',
      display: 'B',
      tone: 'warn',
      isLetterGrade: true,
      reason: `Certificate expires in ${days} day${days === 1 ? '' : 's'} (under 14 days).`,
    };
  }

  if (modern === false) {
    return {
      value: 'B',
      display: 'B',
      tone: 'warn',
      isLetterGrade: true,
      reason: `Served over legacy protocol (${cert.tlsProtocol}).`,
    };
  }

  if (days < 30) {
    return {
      value: 'A-',
      display: 'A−',
      tone: 'warn',
      isLetterGrade: true,
      reason: `Certificate expires in ${days} day${days === 1 ? '' : 's'} (under 30 days).`,
    };
  }

  return {
    value: 'A',
    display: 'A',
    tone: 'good',
    isLetterGrade: true,
    reason: 'Trusted certificate with more than 30 days remaining.',
  };
};

export const buildSslVerdict = ({ cert, lastCheckText = null } = {}) => {
  const grade = gradeCertificate(cert);
  const issuerShort = cert?.issuer ? formatIssuerShort(cert.issuer) : null;
  const chips = [
    issuerShort && issuerShort !== 'Not yet checked' ? issuerShort : null,
    lastCheckText ? `Last check ${lastCheckText}` : null,
  ].filter(Boolean);

  if (!cert || !grade) {
    const failed = ['failed', 'tls_handshake_failure', 'unreachable', 'unsupported'].includes(
      cert?.analysisStatus || cert?.certificateStatus
    );
    return {
      grade: null,
      tone: failed ? 'bad' : 'neutral',
      headline: failed ? 'TLS verification did not complete' : 'Waiting for certificate inspection',
      explanation: failed
        ? (cert?.errorReason || 'Could not complete the TLS handshake on port 443.')
        : 'Once a check completes, trust, hostname matching, expiry, and protocol details will appear here.',
      chips,
    };
  }

  const days = cert.daysRemaining;
  const renewBy = cert.validTo ? formatShortDate(cert.validTo) : null;
  const protoText = cert.tlsProtocol ? `served over ${cert.tlsProtocol}` : 'protocol not measured';

  if (grade.value === 'Name mismatch') {
    return {
      grade,
      tone: 'bad',
      headline: `Hostname mismatch for ${cert.hostname || 'this domain'}`,
      explanation: plainEnglishSslError(cert),
      chips,
    };
  }

  if (grade.value === 'F') {
    const isExpired = cert.certificateStatus === 'expired' || cert.analysisStatus === 'expired' || cert.failureCategory === 'expired' || (days != null && days < 0);
    const headline = isExpired
      ? (days != null && days < 0
        ? `Certificate expired ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} ago`
        : 'Certificate has expired')
      : cert.isSelfSigned || cert.analysisStatus === 'self_signed' || cert.failureCategory === 'self_signed'
        ? 'Self-signed certificate — not trusted by browsers'
        : cert.failureCategory === 'untrusted_root'
          ? 'Untrusted root certificate'
          : cert.chainTrusted === false || cert.analysisStatus === 'untrusted_chain'
            ? 'Certificate chain is not trusted'
            : 'Certificate is not trusted';
    return {
      grade,
      tone: 'bad',
      headline,
      explanation: plainEnglishSslError(cert),
      chips,
    };
  }

  const headline = days === 0
    ? 'Valid certificate, expires today'
    : `Valid certificate, expires in ${days} day${days === 1 ? '' : 's'}`;
  const trustParts = [
    'Trusted',
    cert.hostnameMatch === true ? 'matches the hostname' : cert.hostnameMatch === false ? 'hostname mismatch' : null,
    protoText,
  ].filter(Boolean);
  const renewSentence = renewBy && renewBy !== 'Not recorded'
    ? ` Renew before ${renewBy} to avoid browser warnings.`
    : '';
  return {
    grade,
    tone: grade.tone,
    headline,
    explanation: `${trustParts.join(', ')}.${renewSentence}`,
    chips,
  };
};

export const computeCertLifetime = (cert, nowMs = Date.now()) => {
  if (!cert?.validFrom || !cert?.validTo) return null;
  const start = Date.parse(cert.validFrom);
  const end = Date.parse(cert.validTo);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const span = end - start;
  const elapsed = nowMs - start;
  const progressPct = Math.max(0, Math.min(100, (elapsed / span) * 100));
  const daysRemaining = typeof cert.daysRemaining === 'number' && Number.isFinite(cert.daysRemaining)
    ? cert.daysRemaining
    : Math.floor((end - nowMs) / 86400000);
  const tone = daysRemaining < 0 ? 'bad' : daysRemaining < 30 ? 'warn' : 'good';
  return {
    validFromMs: start,
    validToMs: end,
    progressPct,
    daysRemaining,
    tone,
    validFromLabel: formatShortDate(cert.validFrom),
    validToLabel: formatShortDateTime(cert.validTo),
  };
};

export const buildSslChecks = (cert, { storeLabel = "Android's certificate store" } = {}) => {
  if (!cert) return [];
  const host = cert.hostname || 'this domain';
  const modern = isModernTls(cert.tlsProtocol);
  const days = typeof cert.daysRemaining === 'number' && Number.isFinite(cert.daysRemaining)
    ? cert.daysRemaining
    : null;

  const trustedStatus = cert.trusted === true ? 'pass' : cert.trusted === false ? 'fail' : 'unknown';
  const chainStatus = cert.chainTrusted === true ? 'pass' : cert.chainTrusted === false ? 'fail' : 'unknown';
  const hostnameStatus = cert.hostnameMatch === true ? 'pass' : cert.hostnameMatch === false ? 'fail' : 'unknown';
  const selfSignedStatus = cert.isSelfSigned === false ? 'pass' : cert.isSelfSigned === true ? 'fail' : 'unknown';
  const protocolStatus = modern === true ? 'pass' : modern === false ? 'warn' : 'unknown';
  const expiryStatus = days === null ? 'unknown' : days < 0 ? 'fail' : days < 30 ? 'warn' : 'pass';

  return [
    {
      id: 'trusted',
      label: `Trusted by ${storeLabel}`,
      status: trustedStatus,
      recommendation: trustedStatus === 'fail' ? 'Install a certificate issued by a publicly trusted Certificate Authority.' : undefined,
    },
    {
      id: 'chain',
      label: 'Full chain trusted',
      status: chainStatus,
      detail: chainStatus === 'fail' ? 'Intermediate or root CA verification failed.' : undefined,
      recommendation: chainStatus === 'fail' ? 'Include all required intermediate CA certificates on the server.' : undefined,
    },
    {
      id: 'hostname',
      label: 'Hostname matches',
      status: hostnameStatus,
      detail: hostnameStatus === 'pass'
        ? `${host} is in the certificate`
        : hostnameStatus === 'fail'
          ? `${host} is not covered by the certificate Subject Alternative Names.`
          : undefined,
      recommendation: hostnameStatus === 'fail' ? `Reissue the certificate with "${host}" in its SAN list.` : undefined,
    },
    {
      id: 'not-self-signed',
      label: 'Not self-signed',
      status: selfSignedStatus,
      detail: selfSignedStatus === 'fail' ? 'The leaf certificate was signed by itself rather than a trusted CA.' : undefined,
      recommendation: selfSignedStatus === 'fail' ? 'Replace the self-signed certificate with a CA-issued certificate.' : undefined,
    },
    {
      id: 'modern-tls',
      label: 'Modern protocol',
      status: protocolStatus,
      detail: cert.tlsProtocol
        ? (protocolStatus === 'warn'
          ? `${cert.tlsProtocol} is deprecated. Enable TLS 1.2 or TLS 1.3.`
          : cert.tlsProtocol)
        : undefined,
      recommendation: protocolStatus === 'warn' ? 'Disable TLS 1.0 and TLS 1.1 and enable TLS 1.2 / TLS 1.3.' : undefined,
    },
    {
      id: 'expiry',
      label: 'More than 30 days before expiry',
      status: expiryStatus,
      detail: expiryStatus === 'pass'
        ? `${days} days left`
        : expiryStatus === 'warn'
          ? `${days} day${days === 1 ? '' : 's'} left. Check that auto-renewal is working.`
          : expiryStatus === 'fail'
            ? `Expired ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} ago.`
            : undefined,
      recommendation: expiryStatus === 'fail'
        ? 'Renew and deploy a valid certificate immediately.'
        : expiryStatus === 'warn'
          ? 'Schedule or confirm automatic certificate renewal before expiration.'
          : undefined,
    },
  ];
};

export const buildSslTimelineEvents = ({ monitor = null, runs = [] } = {}) => {
  const list = Array.isArray(runs) ? [...runs] : [];
  list.sort((a, b) => (b.sequence || 0) - (a.sequence || 0));
  const events = [];

  for (const run of list) {
    const time = formatShortMonthDay(run.completedAt || run.scheduledAt);
    const idBase = run._id || run.sequence;
    if (run.renewalDetected || run.analysisStatus === 'renewed') {
      events.push({
        id: `renew-${idBase}`,
        title: 'Renewed',
        sub: run.issuerChanged ? `New fingerprint · issuer changed to ${formatIssuerShort(run.issuer)}` : 'New fingerprint, same issuer',
        time,
        tone: 'good',
      });
    } else if (run.issuerChanged) {
      events.push({
        id: `issuer-${idBase}`,
        title: 'Issuer changed',
        sub: `Issued by ${formatIssuerShort(run.issuer)}`,
        time,
        tone: 'warn',
      });
    } else if (run.fingerprintChanged) {
      events.push({
        id: `fp-${idBase}`,
        title: 'Fingerprint changed',
        sub: run.fingerprintSha256 ? `Now ${formatColonFingerprint(run.fingerprintSha256)}` : 'Certificate fingerprint rotated',
        time,
        tone: 'warn',
      });
    } else if (
      run.status === 'failed' ||
      ['expired', 'hostname_mismatch', 'untrusted_chain', 'self_signed', 'tls_handshake_failure', 'unreachable', 'unsupported'].includes(run.analysisStatus) ||
      ['expired', 'untrusted', 'failed'].includes(run.certificateStatus)
    ) {
      const statusKey = run.analysisStatus || run.certificateStatus || run.status;
      events.push({
        id: `fail-${idBase}`,
        title: certStatusLabel(statusKey),
        sub: run.errorReason || `Check #${run.sequence} did not pass TLS verification.`,
        time,
        tone: 'bad',
      });
    }
  }

  if (monitor?.createdAt && Number.isFinite(Date.parse(monitor.createdAt))) {
    events.push({
      id: 'started',
      title: 'Monitoring started',
      sub: null,
      time: formatShortMonthDay(monitor.createdAt),
      tone: 'good',
    });
  }

  return events;
};

export const classifySslHealth = monitor => {
  const status = monitor?.lastAnalysisStatus || monitor?.lastCertificateStatus || 'pending';
  const err = String(monitor?.lastErrorReason || '').toLowerCase();
  const days = monitor?.lastDaysRemaining;

  if (status === 'valid') {
    return {
      severity: 'healthy',
      headline: 'Certificate is trusted and active',
      summary: days != null
        ? `Valid certificate bundle verified from ${monitor.targetRegion}. Expires in ${days} day(s) (alert window is ${monitor.warningDays} days). Note: a valid TLS certificate secures transport encryption and domain identity only—it does not verify overall application security.`
        : 'TLS trust verification succeeded on port 443. Note: a valid certificate does not guarantee complete website security.',
      action: 'Keep automated renewal active before the expiry threshold and continue application-level security hygiene separately.',
    };
  }
  if (status === 'expiring_soon') {
    return {
      severity: 'warning',
      headline: `Certificate expires in ${days ?? 'a few'} day(s)`,
      summary: `Remaining validity is at or below your ${monitor?.warningDays || 30}-day warning threshold.`,
      action: 'Renew the certificate via your hosting panel, Let’s Encrypt/Certbot, or CDN now so browsers do not show privacy errors.',
    };
  }
  if (status === 'expired') {
    return {
      severity: 'critical',
      headline: 'Certificate is expired or out of date window',
      summary: monitor?.lastErrorReason || 'Visitors opening this HTTPS site will see browser security warnings.',
      action: 'Issue and deploy a renewed TLS certificate on the origin server or CDN immediately, then run or wait for the next verification check.',
    };
  }
  if (status === 'hostname_mismatch' || (status === 'untrusted' && /mismatch|hostname|subject.*name|san/i.test(err))) {
    return {
      severity: 'critical',
      headline: 'Domain name does not match certificate SANs',
      summary: monitor?.lastErrorReason || 'The certificate Subject Alternative Names do not authorize the requested hostname.',
      action: `Ensure the certificate includes "${monitor?.hostname || 'this domain'}" in its Subject Alternative Names (SANs) or check virtual-host SNI routing.`,
    };
  }
  if (status === 'self_signed') {
    return {
      severity: 'critical',
      headline: 'Self-signed certificate detected',
      summary: monitor?.lastErrorReason || 'The server presented a self-signed certificate not issued by a trusted public CA.',
      action: 'Replace the self-signed certificate with a valid certificate from a publicly trusted Certificate Authority (e.g., Let’s Encrypt, DigiCert).',
    };
  }
  if (status === 'untrusted' || status === 'untrusted_chain') {
    const isNotYet = /not yet valid|notyetvalid/i.test(err);
    return {
      severity: 'critical',
      headline: isNotYet ? 'Certificate start date is in the future' : 'Certificate chain is not trusted by mobile devices',
      summary: monitor?.lastErrorReason || 'The TLS handshake rejected the certificate chain presented on port 443.',
      action: isNotYet
        ? 'Check the certificate valid-from timestamp and origin server clock synchronization (NTP).'
        : 'Install any missing intermediate CA certificates or replace untrusted certificates with a public CA certificate.',
    };
  }
  if (status === 'renewed') {
    return {
      severity: 'healthy',
      headline: 'Certificate renewed with extended validity',
      summary: `A new trusted certificate fingerprint was deployed and expiration is now ${days ?? 'extended'} day(s) away.`,
      action: 'Verify expected deployment notes; no remediation required if this renewal was scheduled.',
    };
  }
  if (status === 'changed') {
    return {
      severity: 'warning',
      headline: 'SHA-256 certificate fingerprint changed unexpectedly',
      summary: 'A different certificate fingerprint was served compared to the prior check without an extended validity renewal.',
      action: 'Confirm this change matches an authorized certificate replacement or CDN switch. If unexpected, inspect DNS and origin TLS configuration.',
    };
  }
  if (status === 'failed' || status === 'tls_handshake_failure' || status === 'unreachable') {
    return {
      severity: 'critical',
      headline: status === 'unreachable' ? 'Target host unreachable on port 443' : 'TLS handshake could not complete',
      summary: monitor?.lastErrorReason || 'The regional node could not finish the TLS handshake.',
      action: 'Check that the domain resolves publicly via DNS, accepts connections on TCP port 443, and is not blocking residential mobile nodes.',
    };
  }
  return {
    severity: 'neutral',
    headline: 'Awaiting first TLS certificate inspection',
    summary: 'The monitor is queued for execution on an available residential node in the target region.',
    action: 'Wait for the first scheduled check or click Check Now to record issuer, SANs, validity dates, and fingerprint details.',
  };
};
