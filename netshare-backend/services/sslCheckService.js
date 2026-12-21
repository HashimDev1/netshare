import { URL } from 'url';
import net from 'net';
import { isAllowedDevLocalhost } from '../config/localhostDevHelper.js';
import { validateTarget } from './targetValidationService.js';

export const SSL_CERTIFICATE_CHECK = 'SSL_CERTIFICATE_CHECK';
export const SSL_CERTIFICATE_CHECK_VERSION = 1;

const reject = (message, code = 'INVALID_SSL_CHECK') =>
  Object.assign(new Error(message), { code });

const allowedSubmissionFields = new Set([
  'targetUrl', 'targetUrls', 'serviceType', 'targetRegion', 'targetRegions',
  'executionLimit', 'executionMode', 'executionSource', 'externalProvider',
  'allocationStrategy', 'distributionMode', 'objective', 'maxCreditBudget',
  'timeoutMs', 'repeatIntervalMs',
]);
const allowedPayloadFields = new Set([
  'contractVersion', 'serviceType', 'taskId', 'routingSessionId', 'nodeId', 'executedAt',
  'success', 'successRate', 'statusCode', 'latencyMs', 'bandwidthUsedMB',
  'uploadBandwidthMB', 'packetLoss', 'targetRegion', 'resultData',
]);
const allowedResultFields = new Set([
  'schemaVersion', 'finalUrl', 'hostname', 'port', 'trusted', 'trustError',
  'subject', 'issuer', 'fingerprintSha256', 'validFrom', 'validTo', 'daysRemaining',
  'tlsProtocol', 'tlsHandshakeMs', 'subjectAltNames', 'hostnameMatch', 'chainTrusted',
  'isSelfSigned', 'failureCategory', 'totalTimeMs', 'tunForwarding', 'error',
]);

const shortText = (value, max = 500) => {
  if (value == null) return null;
  return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
};

export const validateSslCheckTarget = async targetUrl => {
  if (typeof targetUrl !== 'string' || targetUrl.length > 2048) throw reject('Invalid target URL');
  let url;
  try { url = new URL(targetUrl); } catch { throw reject('Invalid target URL'); }
  const devLocalhost = isAllowedDevLocalhost(url.hostname);
  if (url.protocol !== 'https:' || (!devLocalhost && url.port && url.port !== '443') || url.hash) {
    throw reject('SSL certificate check requires HTTPS on port 443 without a fragment');
  }
  if (url.username || url.password || (!devLocalhost && /(?:^|\.)(?:localhost|local|internal|lan|home|onion)$/i.test(url.hostname))) {
    throw reject('Credentials and internal hosts are forbidden');
  }
  if ((!devLocalhost && net.isIP(url.hostname)) || [...url.searchParams.keys()].some(key =>
    /(?:token|api[_-]?key|password|secret|credential|signature|auth|session|cookie)/i.test(key))) {
    throw reject('IP literals and credential-like query parameters are forbidden');
  }
  const result = await validateTarget(targetUrl, devLocalhost ? {} : { allowedPorts: [443] });
  if (!result.valid) throw reject(`Target rejected: ${result.reason}`, 'SECURITY_REJECTED');
  return url;
};

export const validateSslCheckSubmission = body => {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !allowedSubmissionFields.has(key) && !(key === 'method' && body.method === 'GET'))) {
    throw reject('Only targetUrl, serviceType, targetRegion and executionLimit are accepted');
  }
  if (body.serviceType !== SSL_CERTIFICATE_CHECK || body.executionLimit !== 1) {
    throw reject('SSL certificate check requires exactly one HTTPS execution');
  }
};

export const buildSslCheckRequest = (task, route) => {
  const parsed = new URL(task.targetUrl);
  return {
    contractVersion: SSL_CERTIFICATE_CHECK_VERSION,
    serviceType: SSL_CERTIFICATE_CHECK,
    taskId: String(task._id),
    routingSessionId: String(route._id),
    targetUrl: task.targetUrl,
    hostname: parsed.hostname.toLowerCase(),
    port: 443,
    method: 'GET',
    credentials: 'omit',
  };
};

export const assertSslCheckIdentity = (task, route, payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(key => !allowedPayloadFields.has(key)) ||
      payload.contractVersion !== SSL_CERTIFICATE_CHECK_VERSION ||
      payload.serviceType !== SSL_CERTIFICATE_CHECK ||
      String(payload.taskId) !== String(task._id) ||
      String(payload.routingSessionId) !== String(route._id) ||
      String(payload.nodeId) !== String(route.nodeId)) {
    throw reject('SSL check version or task/session/node binding mismatch', 'BINDING_MISMATCH');
  }
};

const sanitizeTunForwarding = raw => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const toOptInt = (v) => (Number.isInteger(v) && v >= 0 && Number.isSafeInteger(v) ? v : null);
  return {
    confirmed: Boolean(raw.confirmed),
    interfaceName: typeof raw.interfaceName === 'string' ? raw.interfaceName.slice(0, 64) : null,
    bytesIn: toOptInt(raw.bytesIn),
    bytesOut: toOptInt(raw.bytesOut),
    packetsIn: toOptInt(raw.packetsIn),
    packetsOut: toOptInt(raw.packetsOut),
    error: typeof raw.error === 'string' ? shortText(raw.error, 200) : null,
  };
};

export const validateSslCheckResult = async (task, route, payload) => {
  assertSslCheckIdentity(task, route, payload);
  if (task.method !== 'GET' || task.executionLimit !== 1) throw reject('Invalid SSL check task');
  if (payload.successRate !== (payload.success ? 100 : 0)) {
    throw reject('SSL check success rate must match the single execution result');
  }
  const executedAt = new Date(payload.executedAt);
  const now = Date.now();
  if (!Number.isFinite(executedAt.getTime()) ||
      executedAt.getTime() < new Date(route.startedAt).getTime() - 60000 ||
      executedAt.getTime() > now + 60000) {
    throw reject('Invalid execution timestamp');
  }
  const data = payload.resultData;
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).some(key => !allowedResultFields.has(key)) ||
      data.schemaVersion !== SSL_CERTIFICATE_CHECK_VERSION) {
    throw reject('Invalid SSL check result schema');
  }
  if (typeof data.totalTimeMs !== 'number' || !Number.isFinite(data.totalTimeMs) ||
      data.totalTimeMs < 0 || data.totalTimeMs > 300000 || data.totalTimeMs !== payload.latencyMs) {
    throw reject('Invalid SSL check timing');
  }
  const original = await validateSslCheckTarget(task.targetUrl);
  const finalUrl = typeof data.finalUrl === 'string' && data.finalUrl ? data.finalUrl : task.targetUrl;
  const finalParsed = await validateSslCheckTarget(finalUrl);
  if (finalParsed.hostname.toLowerCase() !== original.hostname.toLowerCase()) {
    throw reject('SSL check hostname escaped authorized target', 'SECURITY_REJECTED');
  }

  if (payload.success) {
    if (typeof data.trusted !== 'boolean') {
      throw reject('Completed SSL check must include certificate trust verdict');
    }
    if (!Number.isInteger(data.port) || data.port !== 443) {
      throw reject('Completed SSL check must inspect HTTPS port 443');
    }
    if (typeof data.fingerprintSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(data.fingerprintSha256)) {
      throw reject('Completed SSL check must include a valid SHA-256 certificate fingerprint');
    }
    const validFrom = new Date(data.validFrom);
    const validTo = new Date(data.validTo);
    if (!Number.isFinite(validFrom.getTime()) || !Number.isFinite(validTo.getTime()) || validTo <= validFrom) {
      throw reject('Invalid certificate validity dates');
    }
    if (typeof data.tlsHandshakeMs !== 'number' || !Number.isFinite(data.tlsHandshakeMs) ||
        data.tlsHandshakeMs < 0 || data.tlsHandshakeMs > data.totalTimeMs) {
      throw reject('Invalid TLS handshake latency');
    }
    if (typeof data.subject !== 'string' || !data.subject.trim() ||
        typeof data.issuer !== 'string' || !data.issuer.trim()) {
      throw reject('Certificate subject and issuer are required');
    }
    const computedDaysRemaining = Math.floor((validTo.getTime() - executedAt.getTime()) / (24 * 60 * 60 * 1000));
    const dateInvalid = validTo <= executedAt || validFrom > executedAt;
    const effectiveTrusted = Boolean(data.trusted) && !dateInvalid;
    let trustError = null;
    if (!effectiveTrusted) {
      if (data.trustError) {
        trustError = shortText(data.trustError, 500);
      } else if (validTo <= executedAt) {
        trustError = `Certificate expired on ${validTo.toISOString()}`;
      } else if (validFrom > executedAt) {
        trustError = `Certificate is not yet valid until ${validFrom.toISOString()}`;
      } else {
        trustError = 'TLS certificate trust verification failed';
      }
    }
    const sans = Array.isArray(data.subjectAltNames)
      ? [...new Set(data.subjectAltNames.map((s) => shortText(s, 253)?.toLowerCase()).filter(Boolean))].slice(0, 50)
      : [];
    return {
      schemaVersion: SSL_CERTIFICATE_CHECK_VERSION,
      finalUrl: finalParsed.toString(),
      hostname: original.hostname.toLowerCase(),
      port: 443,
      trusted: effectiveTrusted,
      trustError,
      subject: shortText(data.subject, 500),
      issuer: shortText(data.issuer, 500),
      fingerprintSha256: data.fingerprintSha256.toLowerCase(),
      validFrom,
      validTo,
      daysRemaining: Number.isInteger(data.daysRemaining) ? data.daysRemaining : computedDaysRemaining,
      tlsProtocol: shortText(data.tlsProtocol || 'TLS', 64),
      tlsHandshakeMs: data.tlsHandshakeMs,
      subjectAltNames: sans,
      ...(typeof data.hostnameMatch === 'boolean' ? { hostnameMatch: data.hostnameMatch } : {}),
      ...(typeof data.chainTrusted === 'boolean' ? { chainTrusted: data.chainTrusted } : {}),
      ...(typeof data.isSelfSigned === 'boolean' ? { isSelfSigned: data.isSelfSigned } : {}),
      ...(data.failureCategory ? { failureCategory: shortText(data.failureCategory, 64) } : {}),
      totalTimeMs: data.totalTimeMs,
      tunForwarding: sanitizeTunForwarding(data.tunForwarding),
      error: data.error != null ? shortText(data.error, 500) : null,
      executedAt,
    };
  }

  if (typeof data.error !== 'string' || !data.error.trim() || data.error.length > 500) {
    throw reject('Failed SSL check must contain a bounded error');
  }
  return {
    schemaVersion: SSL_CERTIFICATE_CHECK_VERSION,
    finalUrl: finalParsed.toString(),
    hostname: original.hostname.toLowerCase(),
    port: 443,
    trusted: false,
    trustError: null,
    subject: null,
    issuer: null,
    fingerprintSha256: null,
    validFrom: null,
    validTo: null,
    daysRemaining: null,
    tlsProtocol: null,
    tlsHandshakeMs: null,
    failureCategory: data.failureCategory ? shortText(data.failureCategory, 64) : null,
    totalTimeMs: data.totalTimeMs,
    tunForwarding: sanitizeTunForwarding(data.tunForwarding),
    error: shortText(data.error, 500),
    executedAt,
  };
};
