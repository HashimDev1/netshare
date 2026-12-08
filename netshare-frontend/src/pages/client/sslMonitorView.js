import { isAllowedDevLocalhostUrl } from "../../utils/devUrlValidation.js";

export const SSL_SERVICE_TAGLINE =
  "Monitor your website's HTTPS certificate, expiration date, and security status. Receive alerts before certificate problems affect your visitors.";

export const SSL_MONITOR_INTERVALS = [5, 15, 30, 60, 180, 360, 720, 1440];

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

export const formatIssuerShort = issuer => {
  const raw = String(issuer || '').trim();
  if (!raw) return 'Not yet checked';
  const orgMatch = raw.match(/(?:^|,\s*)O=([^,]+)/i);
  if (orgMatch && orgMatch[1]) {
    return orgMatch[1].trim().replace(/^["']|["']$/g, '');
  }
  const cnMatch = raw.match(/(?:^|,\s*)CN=([^,]+)/i);
  if (cnMatch && cnMatch[1]) {
    return cnMatch[1].trim().replace(/^["']|["']$/g, '');
  }
  return raw.length > 40 ? `${raw.slice(0, 37)}…` : raw;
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

export const certStatusLabel = status => ({
  pending: 'Pending initial check',
  valid: 'Trusted & Valid',
  expiring_soon: 'Expiring soon',
  expired: 'Expired',
  untrusted: 'Untrusted / Mismatch',
  changed: 'Fingerprint changed',
  failed: 'Probe failed',
}[status] || status || 'Unknown');

export const summarizeSslMonitors = monitors => {
  const list = Array.isArray(monitors) ? monitors : [];
  return {
    total: list.length,
    active: list.filter(m => m.status === 'active').length,
    healthy: list.filter(m => m.lastCertificateStatus === 'valid').length,
    alerts: list.filter(m => ['expiring_soon', 'expired', 'untrusted', 'changed'].includes(m.lastCertificateStatus)).length,
    checks: list.reduce((sum, m) => sum + Number(m.completedRuns || 0), 0),
    credits: list.reduce((sum, m) => sum + Number(m.spentCredits || 0), 0),
  };
};

export const actualRefundCredits = payload =>
  Number.isFinite(Number(payload?.monitor?.refundedCredits)) ? Number(payload.monitor.refundedCredits) : null;

export const classifySslHealth = monitor => {
  const status = monitor?.lastCertificateStatus || 'pending';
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
  if (status === 'untrusted') {
    const isMismatch = /mismatch|hostname|subject.*name/i.test(err);
    const isNotYet = /not yet valid|notyetvalid/i.test(err);
    return {
      severity: 'critical',
      headline: isMismatch
        ? 'Domain name does not match certificate'
        : isNotYet
          ? 'Certificate start date is in the future'
          : 'Certificate chain is not trusted by mobile devices',
      summary: monitor?.lastErrorReason || 'The TLS handshake rejected the certificate chain presented on port 443.',
      action: isMismatch
        ? `Ensure the certificate includes "${monitor?.hostname || 'this domain'}" in its Subject Alternative Names (SANs) or check virtual-host SNI routing.`
        : isNotYet
          ? 'Check the certificate valid-from timestamp and origin server clock synchronization (NTP).'
          : 'Replace self-signed certificates with a public CA certificate (e.g., Let’s Encrypt, DigiCert) and install any missing intermediate CA certificates.',
    };
  }
  if (status === 'changed') {
    return {
      severity: 'warning',
      headline: 'SHA-256 certificate fingerprint changed',
      summary: 'A new certificate was served compared to the previous check (often a renewal or proxy swap).',
      action: 'Confirm this change matches an expected certificate renewal or CDN switch. If unexpected, inspect your DNS and server TLS configuration.',
    };
  }
  if (status === 'failed') {
    return {
      severity: 'critical',
      headline: 'TLS probe could not reach port 443',
      summary: monitor?.lastErrorReason || 'The regional node could not finish the TLS handshake.',
      action: 'Check that the domain resolves publicly via DNS, accepts connections on TCP port 443, and is not blocking mobile residential connections.',
    };
  }
  return {
    severity: 'neutral',
    headline: 'Awaiting first TLS certificate inspection',
    summary: 'The monitor is queued for execution on an available residential node in the target region.',
    action: 'Wait for the first scheduled check to record full issuer, validity dates, and fingerprint details.',
  };
};
