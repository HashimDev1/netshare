import crypto from 'node:crypto';
import { buildCloudPerformanceOutcome, isCloudLighthouseRun } from './cloudPerformanceService.js';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { performance } from 'node:perf_hooks';
import { URL } from 'node:url';
import * as cheerio from 'cheerio';
import config from '../config/env.js';
import {
  isBlockedIPv6,
  isPrivateIPv4,
  validateRedirect,
  validateTarget,
} from './targetValidationService.js';
import { analyzeAccessibilityHtml } from './accessibilityAnalysisService.js';
import { extractCollectedDocument } from './intelligenceExtractionService.js';
import { PUBLIC_DATA_FETCH_MAX_BYTES } from './publicDataFetchService.js';
import { hashContent, normalizeComparableText } from './contentChangeMonitorService.js';
import { extractEcommerceProductFromResponse } from './ecommerceMonitorService.js';
import { isCloudFetchDevAllowedUrl, logCloudFetchDevAllowlist } from './cloudFetchDevAllowlist.js';

logCloudFetchDevAllowlist();

const computeLatencyStatistics = (latencies = []) => {
  const valid = latencies.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const sum = valid.reduce((s, v) => s + v, 0);
  const avgLatencyMs = Math.round(sum / valid.length);
  const mid = Math.floor(valid.length / 2);
  const medianLatencyMs = valid.length % 2 === 1
    ? valid[mid]
    : Math.round((valid[mid - 1] + valid[mid]) / 2);
  let stddevMs = null;
  if (valid.length >= 2) {
    const variance = valid.reduce((acc, v) => acc + Math.pow(v - avgLatencyMs, 2), 0) / valid.length;
    stddevMs = Math.round(Math.sqrt(variance));
  }
  const p95LatencyMs = valid.length >= 5
    ? valid[Math.min(valid.length - 1, Math.ceil(0.95 * valid.length) - 1)]
    : null;
  return {
    sampleCount: valid.length,
    minLatencyMs: valid[0],
    maxLatencyMs: valid[valid.length - 1],
    avgLatencyMs,
    medianLatencyMs,
    stddevMs,
    p95LatencyMs,
  };
};

const MAX_REDIRECTS = 5;
const SAFE_USER_AGENT = 'NetShareCloudExecutor/3.0 (+https://netshare.io)';
const BLOCKED_EXACT = new Set(['169.254.169.254', '::1', 'fe80::1']);

const clampInt = (value, min, max) => Math.min(max, Math.max(min, Math.round(value)));

const classifyNetworkError = (err) => {
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '').toLowerCase();
  if (err?.code === 'SSRF_BLOCKED' || err?.code === 'SECURITY_REJECTED') return 'security_rejected';
  if (code === 'ETIMEDOUT' || code === 'ABORT_ERR' || msg.includes('timed out') || msg.includes('timeout')) return 'timeout';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || msg.includes('dns')) return 'dns_error';
  if (msg.includes('tls') || msg.includes('cert') || code.includes('CERT') || code.includes('SSL')) return 'tls_error';
  if (msg.includes('redirect')) return 'redirect_error';
  if (msg.includes('size limit') || msg.includes('exceeded max')) return 'response_too_large';
  return 'network_error';
};

/**
 * Custom DNS lookup pinned cleanly against SSRF / DNS-rebinding right at TCP connect time.
 */
const buildPinnedLookup = ({ allowLocalTestTarget = false } = {}) =>
  (hostname, options, callback) => {
    const opts = typeof options === 'function' ? {} : (options || {});
    const cb = typeof options === 'function' ? options : callback;
    dns.lookup(hostname, { all: true, verbatim: true })
      .then((records) => {
        if (!Array.isArray(records) || records.length === 0) {
          return cb(Object.assign(new Error(`DNS resolution failed for ${hostname}`), { code: 'ENOTFOUND' }));
        }
        if (!allowLocalTestTarget) {
          for (const rec of records) {
            if (isPrivateIPv4(rec.address) || isBlockedIPv6(rec.address) || BLOCKED_EXACT.has(rec.address)) {
              return cb(
                Object.assign(
                  new Error(`DNS rebinding blocked: ${hostname} resolved to restricted address ${rec.address}`),
                  { code: 'SSRF_BLOCKED' }
                )
              );
            }
          }
        }
        if (opts.all) return cb(null, records);
        return cb(null, records[0].address, records[0].family);
      })
      .catch((err) => cb(err));
  };

const selectPublicResponseHeaders = (headers = {}) => {
  const allow = new Set([
    'content-type',
    'content-language',
    'cache-control',
    'server',
    'last-modified',
    'etag',
    'vary',
    'x-frame-options',
    'strict-transport-security',
  ]);
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const key = String(k).toLowerCase();
    if (allow.has(key)) {
      out[key] = String(Array.isArray(v) ? v.join(', ') : v).slice(0, 300);
    }
  }
  return out;
};

/**
 * Executes a single SSRF-safe bounded HTTP/HTTPS request with redirect & size guards
 * and honest socket-level timing breakdown.
 */
export const safeCloudHttpRequest = async (
  rawUrl,
  {
    method = 'GET',
    timeoutMs = config.hybrid?.cloudTimeoutMs || 15000,
    maxResponseBytes = config.hybrid?.cloudMaxResponseBytes || 2 * 1024 * 1024,
    allowedPorts = [80, 443, 8080, 8443],
    allowHttp = true,
    allowLocalTestTarget = false,
    signal = null,
  } = {}
) => {
  const safeMethod = String(method || 'GET').toUpperCase();
  if (!['GET', 'HEAD'].includes(safeMethod)) {
    throw Object.assign(new Error(`Unsupported cloud HTTP method: ${safeMethod}`), { code: 'INVALID_METHOD' });
  }
  const boundedTimeout = clampInt(Number(timeoutMs) || 15000, 1000, 30000);
  const boundedMaxBytes = clampInt(Number(maxResponseBytes) || (2 * 1024 * 1024), 1024, 4 * 1024 * 1024);

  let currentUrl = String(rawUrl || '').trim();
  const redirectChain = [];
  const startedAtPerf = performance.now();
  const deadlineMs = startedAtPerf + boundedTimeout;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const parsed = new URL(currentUrl);
    // Exact host:port of a local test server, never honoured in production.
    const devAllowed = isCloudFetchDevAllowedUrl(parsed);
    if (!['http:', 'https:'].includes(parsed.protocol) || (!allowHttp && !devAllowed && parsed.protocol !== 'https:')) {
      throw Object.assign(new Error(`Protocol ${parsed.protocol} not allowed for this cloud check`), { code: 'SSRF_BLOCKED' });
    }
    if (!allowLocalTestTarget && !devAllowed) {
      const check = await validateTarget(currentUrl, { allowedPorts });
      if (!check.valid) {
        throw Object.assign(new Error(check.reason || 'Target blocked by SSRF guard'), { code: 'SSRF_BLOCKED' });
      }
    }

    const remainingMs = Math.max(500, Math.round(deadlineMs - performance.now()));
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;

    const singleHop = await new Promise((resolve, reject) => {
      const tReqStart = performance.now();
      let tDns = null;
      let tTcp = null;
      let tTls = null;
      let tFirstByte = null;
      let settled = false;

      const finishErr = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const req = transport.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 80),
          path: `${parsed.pathname || '/'}${parsed.search || ''}`,
          method: safeMethod,
          timeout: remainingMs,
          lookup: buildPinnedLookup({ allowLocalTestTarget: allowLocalTestTarget || devAllowed }),
          headers: {
            'User-Agent': SAFE_USER_AGENT,
            Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
            'Accept-Encoding': 'identity',
          },
        },
        (res) => {
          const chunks = [];
          let totalBytes = 0;
          let truncated = false;

          res.once('readable', () => {
            if (tFirstByte === null) tFirstByte = performance.now();
          });

          res.on('data', (chunk) => {
            if (tFirstByte === null) tFirstByte = performance.now();
            if (totalBytes + chunk.length > boundedMaxBytes) {
              const room = boundedMaxBytes - totalBytes;
              if (room > 0) chunks.push(chunk.subarray(0, room));
              totalBytes += chunk.length;
              truncated = true;
              res.destroy();
              if (!settled) {
                settled = true;
                const tEnd = performance.now();
                resolve({
                  statusCode: res.statusCode || 0,
                  headers: res.headers || {},
                  body: Buffer.concat(chunks),
                  totalBodyBytes: totalBytes,
                  truncated,
                  timings: { tReqStart, tDns, tTcp, tTls, tFirstByte, tEnd },
                });
              }
              return;
            }
            chunks.push(chunk);
            totalBytes += chunk.length;
          });

          res.on('end', () => {
            if (settled) return;
            settled = true;
            const tEnd = performance.now();
            resolve({
              statusCode: res.statusCode || 0,
              headers: res.headers || {},
              body: Buffer.concat(chunks),
              totalBodyBytes: totalBytes,
              truncated,
              timings: { tReqStart, tDns, tTcp, tTls, tFirstByte: tFirstByte ?? tEnd, tEnd },
            });
          });

          res.on('error', finishErr);
        }
      );

      req.on('socket', (sock) => {
        sock.once('lookup', () => {
          tDns = performance.now();
        });
        sock.once('connect', () => {
          tTcp = performance.now();
        });
        if (isHttps) {
          sock.once('secureConnect', () => {
            tTls = performance.now();
          });
        }
      });

      req.on('timeout', () => {
        req.destroy(Object.assign(new Error(`Cloud request timed out after ${remainingMs}ms`), { code: 'ETIMEDOUT' }));
      });
      req.on('error', finishErr);

      if (signal) {
        if (signal.aborted) {
          req.destroy(Object.assign(new Error('Cloud request aborted'), { code: 'ABORT_ERR' }));
          return;
        }
        const onAbort = () => req.destroy(Object.assign(new Error('Cloud request aborted'), { code: 'ABORT_ERR' }));
        signal.addEventListener('abort', onAbort, { once: true });
      }

      req.end();
    });

    const isRedirect = [301, 302, 303, 307, 308].includes(singleHop.statusCode);
    if (isRedirect && singleHop.headers.location && hop < MAX_REDIRECTS) {
      if (allowLocalTestTarget) {
        const nextUrl = new URL(singleHop.headers.location, currentUrl).toString();
        redirectChain.push({ from: currentUrl, to: nextUrl, statusCode: singleHop.statusCode });
        currentUrl = nextUrl;
        continue;
      }
      const redir = await validateRedirect(currentUrl, singleHop.headers.location, { allowedPorts });
      if (!redir.valid) {
        throw Object.assign(new Error(redir.reason || 'Unsafe redirect blocked'), { code: 'SSRF_BLOCKED' });
      }
      redirectChain.push({ from: currentUrl, to: redir.resolvedUrl, statusCode: singleHop.statusCode });
      currentUrl = redir.resolvedUrl;
      continue;
    }

    const { tReqStart, tDns, tTcp, tTls, tFirstByte, tEnd } = singleHop.timings;
    const totalMs = Math.max(0, Math.round(tEnd - startedAtPerf));
    const dnsLookupMs = tDns != null ? Math.max(0, Math.round(tDns - tReqStart)) : null;
    const tcpStart = tDns ?? tReqStart;
    const tcpConnectMs = tTcp != null ? Math.max(0, Math.round(tTcp - tcpStart)) : null;
    const tlsHandshakeMs = isHttps && tTls != null && tTcp != null ? Math.max(0, Math.round(tTls - tTcp)) : null;
    const ttfbMs = tFirstByte != null ? Math.max(0, Math.round(tFirstByte - tReqStart)) : null;
    const contentDownloadMs = tFirstByte != null ? Math.max(0, Math.round(tEnd - tFirstByte)) : null;

    return {
      finalUrl: currentUrl,
      statusCode: singleHop.statusCode,
      headers: selectPublicResponseHeaders(singleHop.headers),
      contentType: String(singleHop.headers['content-type'] || ''),
      body: singleHop.body,
      capturedBytes: singleHop.body.length,
      totalBodyBytes: singleHop.totalBodyBytes,
      truncated: singleHop.truncated,
      redirectCount: redirectChain.length,
      redirectChain,
      timings: {
        dnsLookupMs,
        tcpConnectMs,
        tlsHandshakeMs,
        ttfbMs,
        contentDownloadMs,
        totalTimeMs: totalMs,
      },
    };
  }

  throw Object.assign(new Error(`Exceeded maximum redirects (${MAX_REDIRECTS})`), { code: 'REDIRECT_LIMIT' });
};

/**
 * Direct TLS socket inspection via NetShare Cloud for SSL_CERTIFICATE_CHECK.
 */
export const inspectCloudTlsCertificate = async (
  rawUrl,
  { timeoutMs = 10000, allowLocalTestTarget = false } = {}
) => {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw Object.assign(new Error('TLS inspection requires an https:// URL'), { code: 'INVALID_SSL_CHECK' });
  }
  const hostname = parsed.hostname.toLowerCase();
  const port = parsed.port ? parseInt(parsed.port, 10) : 443;

  let connectHostIp = hostname;
  if (!allowLocalTestTarget) {
    const check = await validateTarget(rawUrl, { allowedPorts: [443] });
    if (!check.valid) {
      throw Object.assign(new Error(check.reason || 'TLS target blocked by SSRF guard'), { code: 'SSRF_BLOCKED' });
    }
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    for (const r of records) {
      if (isPrivateIPv4(r.address) || isBlockedIPv6(r.address) || BLOCKED_EXACT.has(r.address)) {
        throw Object.assign(new Error(`DNS rebinding blocked for TLS target: ${r.address}`), { code: 'SSRF_BLOCKED' });
      }
    }
    connectHostIp = records[0].address;
  }

  const boundedTimeout = clampInt(timeoutMs, 1000, 15000);
  const formatDistName = (dn) => {
    if (!dn || typeof dn !== 'object') return null;
    return Object.entries(dn)
      .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('/') : v}`)
      .join(', ')
      .slice(0, 500);
  };

  const TLS_VERIFY_ERROR_CODES = new Set([
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'UNABLE_TO_GET_ISSUER_CERT',
    'CERT_HAS_EXPIRED',
    'CERT_NOT_YET_VALID',
    'ERR_TLS_CERT_ALTNAME_INVALID',
    'CERT_UNTRUSTED',
    'CERT_REJECTED',
    'CERT_REVOKED',
    'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
    'CERT_SIGNATURE_FAILURE',
    'INVALID_CA',
    'PATH_LENGTH_EXCEEDED',
    'INVALID_PURPOSE',
    'ERR_TLS_HANDSHAKE_TIMEOUT',
  ]);

  const isVerifyError = (err) => {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    if (TLS_VERIFY_ERROR_CODES.has(code)) return true;
    return /certificate|self[- ]signed|expired|not yet valid|hostname|altnames?|unable to verify|unable to get local issuer|untrusted/i.test(msg);
  };

  const extractCertPayload = (cert, protocol, handshakeMs, { verified, verifyError = null }) => {
    if (!cert || !Object.keys(cert).length) {
      return {
        success: false,
        hostname,
        port,
        trusted: false,
        chainTrusted: false,
        trustError: verifyError?.message || 'No peer certificate presented by server',
        tlsHandshakeMs: handshakeMs,
        tlsProtocol: protocol,
        failureCategory: 'tls_handshake_failure',
      };
    }

    const nowMs = Date.now();
    const validFrom = cert.valid_from ? new Date(cert.valid_from) : null;
    const validTo = cert.valid_to ? new Date(cert.valid_to) : null;
    const validFromOk = validFrom && Number.isFinite(validFrom.getTime());
    const validToOk = validTo && Number.isFinite(validTo.getTime());
    const daysRemaining = validToOk
      ? Math.floor((validTo.getTime() - nowMs) / 86400000)
      : null;
    const isExpired = Boolean(validToOk && validTo.getTime() <= nowMs);
    const isNotYetValid = Boolean(validFromOk && validFrom.getTime() > nowMs);

    const subjectAltNames = String(cert.subjectaltname || '')
      .split(',')
      .map((part) => part.trim().replace(/^(DNS|IP Address):/i, ''))
      .filter(Boolean)
      .slice(0, 60);

    const fingerprint = cert.fingerprint256
      ? String(cert.fingerprint256).replace(/:/g, '').toLowerCase()
      : null;
    const subjectStr = formatDistName(cert.subject);
    const issuerStr = formatDistName(cert.issuer);

    const errCode = String(verifyError?.code || '');
    const errMsg = String(verifyError?.message || '');

    let identityErr;
    try {
      identityErr = tls.checkServerIdentity(hostname, cert);
    } catch (e) {
      identityErr = e;
    }
    const hostnameMatch = identityErr === undefined;

    const isSelfSigned = Boolean(
      (subjectStr && issuerStr && subjectStr === issuerStr) ||
      errCode === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
      /self[- ]signed certificate$/i.test(errMsg)
    );

    // Strictly never mark an unverified handshake or invalid-date/mismatch cert as trusted.
    const trusted = Boolean(verified && !isExpired && !isNotYetValid && hostnameMatch && !isSelfSigned);
    const chainTrusted = Boolean(verified && !isSelfSigned);

    let failureCategory = null;
    let trustError = null;
    if (!trusted) {
      if (isExpired || errCode === 'CERT_HAS_EXPIRED') {
        failureCategory = 'expired';
        trustError = errMsg || `Certificate expired${validToOk ? ` on ${validTo.toISOString()}` : ''}`;
      } else if (isNotYetValid || errCode === 'CERT_NOT_YET_VALID') {
        failureCategory = 'not_yet_valid';
        trustError = errMsg || `Certificate is not yet valid${validFromOk ? ` until ${validFrom.toISOString()}` : ''}`;
      } else if (!hostnameMatch || errCode === 'ERR_TLS_CERT_ALTNAME_INVALID') {
        failureCategory = 'hostname_mismatch';
        trustError = errMsg || identityErr?.message || `Certificate does not match hostname ${hostname}`;
      } else if (isSelfSigned) {
        failureCategory = 'self_signed';
        trustError = errMsg || 'self signed certificate';
      } else if (
        errCode === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
        errCode === 'UNABLE_TO_GET_ISSUER_CERT' ||
        errCode === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
        errCode === 'SELF_SIGNED_CERT_IN_CHAIN'
      ) {
        failureCategory = 'untrusted_root';
        trustError = errMsg || errCode || 'Unable to verify certificate issuer chain';
      } else {
        failureCategory = 'untrusted_chain';
        trustError = errMsg || errCode || 'Certificate chain trust verification failed';
      }
    }

    return {
      success: true,
      finalUrl: parsed.toString(),
      hostname,
      port,
      trusted,
      trustError,
      subject: subjectStr,
      issuer: issuerStr,
      fingerprintSha256: fingerprint,
      validFrom: validFromOk ? validFrom.toISOString() : null,
      validTo: validToOk ? validTo.toISOString() : null,
      daysRemaining,
      tlsProtocol: protocol,
      tlsHandshakeMs: handshakeMs,
      subjectAltNames,
      hostnameMatch,
      chainTrusted,
      isSelfSigned,
      failureCategory,
      totalTimeMs: handshakeMs,
    };
  };

  const performHandshakeOnce = (rejectUnauthorized) => {
    const startedAt = performance.now();
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = tls.connect(
        {
          host: connectHostIp,
          port,
          servername: net.isIP(hostname) ? undefined : hostname,
          rejectUnauthorized,
          timeout: boundedTimeout,
        },
        () => {
          if (settled) return;
          settled = true;
          try {
            const handshakeMs = Math.max(0, Math.round(performance.now() - startedAt));
            const cert = socket.getPeerCertificate(true);
            const protocol = socket.getProtocol() || null;
            const authorized = Boolean(socket.authorized);
            const authErr = socket.authorizationError || null;
            socket.end();
            resolve({ cert, protocol, handshakeMs, authorized, authErr });
          } catch (err) {
            socket.destroy();
            reject(err);
          }
        }
      );

      socket.on('timeout', () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(Object.assign(new Error('TLS handshake timed out'), { code: 'ETIMEDOUT' }));
      });

      socket.on('error', (err) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(err);
      });
    });
  };

  // Single bounded retry only for transient TCP resets during handshake (never weakens TLS verification).
  const isTransientSocketError = (err) => {
    const code = String(err?.code || '');
    return code === 'ECONNRESET' || code === 'EPIPE' || code === 'ETIMEDOUT';
  };
  const performHandshake = async (rejectUnauthorized) => {
    try {
      return await performHandshakeOnce(rejectUnauthorized);
    } catch (err) {
      if (!isTransientSocketError(err)) throw err;
      await new Promise((r) => setTimeout(r, 450));
      return performHandshakeOnce(rejectUnauthorized);
    }
  };

  // Stage 1: strict verified TLS handshake against platform CA trust store.
  try {
    const verifiedResult = await performHandshake(true);
    return extractCertPayload(verifiedResult.cert, verifiedResult.protocol, verifiedResult.handshakeMs, {
      verified: verifiedResult.authorized,
      verifyError: verifiedResult.authErr ? new Error(String(verifiedResult.authErr)) : null,
    });
  } catch (verifyErr) {
    if (!isVerifyError(verifyErr)) {
      throw verifyErr;
    }
    // Stage 2: verification-off handshake used ONLY to inspect peer certificate metadata.
    // Never mark anything trusted that failed Stage 1 verification.
    const inspectResult = await performHandshake(false);
    return extractCertPayload(inspectResult.cert, inspectResult.protocol, inspectResult.handshakeMs, {
      verified: false,
      verifyError: verifyErr,
    });
  }
};

const describeHttpFailure = (statusCode, body) => (
  /cf-browser-verification|checking your browser|just a moment|g-recaptcha|hcaptcha|verify you are human|robot or human/i.test(body.slice(0, 200000))
    ? `captcha_detected: HTTP ${statusCode}`
    : `HTTP ${statusCode}`
);

const extractLocalizationFromResponse = (resp) => {
  const html = resp.body.toString('utf8');
  const $ = cheerio.load(html);
  const htmlLang = String($('html').attr('lang') || '').trim().slice(0, 64) || null;
  const htmlDir = String($('html').attr('dir') || '').trim().slice(0, 16) || null;
  const metaLang = String(
    $('meta[http-equiv="content-language" i], meta[name="language" i]').first().attr('content') || ''
  ).trim().slice(0, 64) || null;
  const hreflangs = [];
  $('link[rel="alternate"][hreflang]').each((_, el) => {
    const lang = String($(el).attr('hreflang') || '').trim();
    if (lang && hreflangs.length < 30) hreflangs.push(lang);
  });
  return {
    httpReachable: true,
    httpSuccess: resp.statusCode >= 200 && resp.statusCode < 400,
    contentLanguage: resp.headers['content-language'] || null,
    htmlLanguage: htmlLang,
    metaLanguage: metaLang,
    textDirection: htmlDir,
    hreflangCount: hreflangs.length,
    hreflangLocales: [...new Set(hreflangs)],
    responseHeaders: resp.headers,
  };
};

/**
 * Runs a supported NetShare Cloud service task server-side without needing an Android device.
 */
export const executeCloudTask = async ({
  task,
  allowLocalTestTarget = false,
  signal = null,
  // Optional overrides for the PageSpeed run (tests inject apiKey/fetchFn); production uses config.
  cloudPerformanceOptions = undefined,
} = {}) => {
  if (!config.hybrid?.cloudExecutionEnabled) {
    throw Object.assign(new Error('Cloud execution is disabled on this deployment'), { code: 'CLOUD_DISABLED' });
  }
  const serviceType = String(task?.serviceType || '').trim();
  const targetUrl = String(task?.targetUrl || '').trim();

  if (serviceType === 'BROWSER_PAGE_INSPECT' && config.hybrid?.serverBrowserEnabled !== true) {
    return {
      success: false,
      statusCode: 0,
      latencyMs: 0,
      executionSource: 'cloud',
      providerIdentity: 'netshare-cloud',
      error: 'Browser Page Inspection requires a rendered browser runtime or Android WebView node; headless server browser is disabled on free-tier deployment.',
      resultData: {
        error: 'Cloud browser runtime unavailable on this deployment.',
      },
    };
  }

  if (serviceType === 'SSL_CERTIFICATE_CHECK' || serviceType === 'SSL_CERTIFICATE_MONITOR') {
    try {
      const tlsData = await inspectCloudTlsCertificate(targetUrl, {
        timeoutMs: Math.min(15000, task.timeoutMs || 10000),
        allowLocalTestTarget,
      });
      return {
        success: Boolean(tlsData.success),
        statusCode: tlsData.success ? 200 : 0,
        latencyMs: tlsData.tlsHandshakeMs ?? 0,
        executionSource: 'cloud',
        providerIdentity: 'netshare-cloud',
        observedExitCountry: 'Cloud',
        observedExitCountryCode: 'CLOUD',
        observedConnectionClass: 'cloud',
        resultData: {
          dataSource: 'NetShare Cloud TLS Inspector',
          sslCheck: {
            contractVersion: 1,
            ...tlsData,
            executedAt: new Date().toISOString(),
          },
          executions: [{
            execution: 1,
            success: Boolean(tlsData.success),
            statusCode: tlsData.success ? 200 : 0,
            latencyMs: tlsData.tlsHandshakeMs ?? 0,
            tlsHandshakeMs: tlsData.tlsHandshakeMs ?? 0,
            completedAt: new Date().toISOString(),
            serviceEvidence: tlsData,
          }],
        },
        sslCheck: {
          contractVersion: 1,
          ...tlsData,
          executedAt: new Date().toISOString(),
        },
      };
    } catch (err) {
      return {
        success: false,
        statusCode: 0,
        latencyMs: 0,
        executionSource: 'cloud',
        providerIdentity: 'netshare-cloud',
        error: err.message,
        failureCategory: classifyNetworkError(err),
        resultData: {
          dataSource: 'NetShare Cloud TLS Inspector',
          error: err.message,
          failureCategory: classifyNetworkError(err),
        },
      };
    }
  }

  // performance_testing in cloud mode = a real Lighthouse run via PageSpeed Insights.
  // Checks of uptime monitors are performance_testing tasks too, but use the HTTP probe below.
  const isUptimeCheck = serviceType === 'REGIONAL_UPTIME_MONITOR' || Boolean(task?.regionalUptimeMonitorId || task?.regionalUptimeRunId);
  if (isCloudLighthouseRun({
    serviceType,
    executionSource: 'cloud',
    regionalUptimeMonitorId: task?.regionalUptimeMonitorId,
    regionalUptimeRunId: task?.regionalUptimeRunId,
  })) {
    return buildCloudPerformanceOutcome(task, cloudPerformanceOptions || {});
  }

  if (serviceType === 'performance_testing' || serviceType === 'REGIONAL_UPTIME_MONITOR') {
    const runs = isUptimeCheck
      ? 1
      : Math.min(5, Math.max(1, Number(task?.executionLimit || 1)));
    const repeatInterval = Math.min(2000, Math.max(0, Number(task?.repeatIntervalMs || 0)));
    const executions = [];
    let lastError = null;
    let firstUptimeFetch = null;

    for (let i = 0; i < runs; i += 1) {
      if (i > 0 && repeatInterval > 0) {
        await new Promise((r) => setTimeout(r, repeatInterval));
      }
      const started = new Date().toISOString();
      try {
        const resp = await safeCloudHttpRequest(targetUrl, {
          method: task?.method || 'GET',
          timeoutMs: Math.min(15000, task?.timeoutMs || 15000),
          maxResponseBytes: config.hybrid?.cloudMaxResponseBytes || 2 * 1024 * 1024,
          allowLocalTestTarget,
          signal,
        });
        if (!firstUptimeFetch && isUptimeCheck) {
          firstUptimeFetch = {
            contractVersion: 1,
            finalUrl: resp.finalUrl,
            contentType: String(resp.contentType || '').split(';')[0].trim().toLowerCase() || 'text/html',
            httpStatus: resp.statusCode,
            responseSizeBytes: resp.totalBodyBytes,
            content: resp.body.toString('utf8').slice(0, PUBLIC_DATA_FETCH_MAX_BYTES),
            ttfbMs: resp.timings.ttfbMs,
            totalTimeMs: resp.timings.totalTimeMs,
            executedAt: new Date().toISOString(),
            observedExitCountry: 'Cloud',
            observedExitCountryCode: 'CLOUD',
            observedConnectionClass: 'cloud',
          };
        }
        executions.push({
          execution: i + 1,
          startedAt: started,
          completedAt: new Date().toISOString(),
          success: resp.statusCode >= 200 && resp.statusCode < 400,
          statusCode: resp.statusCode,
          finalUrl: resp.finalUrl,
          contentType: resp.contentType || null,
          latencyMs: resp.timings.totalTimeMs,
          ttfbMs: resp.timings.ttfbMs,
          dnsLookupMs: resp.timings.dnsLookupMs,
          tcpConnectMs: resp.timings.tcpConnectMs,
          tlsHandshakeMs: resp.timings.tlsHandshakeMs,
          contentDownloadMs: resp.timings.contentDownloadMs,
          redirectCount: resp.redirectCount,
          responseSizeBytes: resp.totalBodyBytes,
          serviceEvidence: {
            httpReachable: true,
            httpSuccess: resp.statusCode >= 200 && resp.statusCode < 400,
            responseSizeBytes: resp.totalBodyBytes,
            durationMs: resp.timings.totalTimeMs,
            ttfbMs: resp.timings.ttfbMs,
            dnsLookupMs: resp.timings.dnsLookupMs,
            tcpConnectMs: resp.timings.tcpConnectMs,
            tlsHandshakeMs: resp.timings.tlsHandshakeMs,
            contentDownloadMs: resp.timings.contentDownloadMs,
            redirectCount: resp.redirectCount,
            headers: resp.headers,
          },
          error: resp.statusCode >= 400 ? `HTTP ${resp.statusCode}` : null,
        });
      } catch (err) {
        const cat = classifyNetworkError(err);
        lastError = err.message;
        executions.push({
          execution: i + 1,
          startedAt: started,
          completedAt: new Date().toISOString(),
          success: false,
          statusCode: 0,
          finalUrl: targetUrl,
          latencyMs: null,
          responseSizeBytes: 0,
          failureCategory: cat,
          error: err.message,
        });
        if (cat === 'security_rejected') break;
      }
    }

    const okRows = executions.filter((e) => e.success);
    const totalLatency = okRows.reduce((s, r) => s + (r.latencyMs || 0), 0);
    const totalBytes = executions.reduce((s, r) => s + (r.responseSizeBytes || 0), 0);
    const avgLatency = okRows.length ? Math.round(totalLatency / okRows.length) : null;
    const anySuccess = okRows.length > 0;
    const firstWithStatus = executions.find((e) => e.statusCode > 0);
    const performanceAnalysis = computeLatencyStatistics(okRows.map((r) => r.latencyMs));

    return {
      success: anySuccess,
      statusCode: firstWithStatus?.statusCode ?? 0,
      latencyMs: avgLatency,
      successRate: Math.round((okRows.length / executions.length) * 100),
      bandwidthUsedMB: Number((totalBytes / (1024 * 1024)).toFixed(4)),
      executionSource: 'cloud',
      providerIdentity: 'netshare-cloud',
      observedExitCountry: 'Cloud',
      observedExitCountryCode: 'CLOUD',
      observedConnectionClass: 'cloud',
      error: anySuccess ? null : (lastError || 'Cloud HTTP probe failed'),
      ...(firstUptimeFetch ? { publicFetch: firstUptimeFetch } : {}),
      resultData: {
        schemaVersion: 2,
        dataSource: isUptimeCheck
          ? 'NetShare Cloud Uptime Probe'
          : 'NetShare Cloud HTTP Executor',
        requestedExecutions: runs,
        attemptedExecutions: executions.length,
        completedExecutions: okRows.length,
        averageLatencyMs: avgLatency,
        totalResponseSizeBytes: totalBytes,
        performanceAnalysis,
        executions,
        ...(anySuccess ? {} : { error: lastError || 'Cloud HTTP probe failed' }),
      },
    };
  }

  // Remaining Cloud HTTP-based services (accessibility_testing, PUBLIC_DATA_FETCH, INTELLIGENCE_DOCUMENT_FETCH, ECOMMERCE_MONITOR, CONTENT_CHANGE_MONITOR, localization_testing)
  try {
    const isContentOrEcommerce = ['ECOMMERCE_MONITOR', 'CONTENT_CHANGE_MONITOR'].includes(serviceType);
    const isFetch = ['PUBLIC_DATA_FETCH', 'INTELLIGENCE_DOCUMENT_FETCH'].includes(serviceType) || isContentOrEcommerce;
    const maxBytes = isFetch ? PUBLIC_DATA_FETCH_MAX_BYTES : (262144 * 2);
    const resp = await safeCloudHttpRequest(targetUrl, {
      method: 'GET',
      timeoutMs: Math.min(15000, task?.timeoutMs || 15000),
      maxResponseBytes: maxBytes,
      allowedPorts: ['PUBLIC_DATA_FETCH', 'INTELLIGENCE_DOCUMENT_FETCH'].includes(serviceType) ? [443] : [80, 443, 8080, 8443],
      allowHttp: allowLocalTestTarget || !['PUBLIC_DATA_FETCH', 'INTELLIGENCE_DOCUMENT_FETCH'].includes(serviceType),
      allowLocalTestTarget,
      signal,
    });

    const isHttpOk = resp.statusCode >= 200 && resp.statusCode < 400;
    const rawText = resp.body.toString('utf8');

    if (serviceType === 'accessibility_testing') {
      const htmlBounded = rawText.slice(0, 262144);
      const isHtml = /text\/html|application\/xhtml\+xml/i.test(resp.contentType);
      const accessibilityAudit = analyzeAccessibilityHtml({
        html: isHttpOk && isHtml ? htmlBounded : '',
        statusCode: resp.statusCode,
        finalUrl: resp.finalUrl,
        targetUrl,
        contentType: resp.contentType,
        totalBodyBytes: resp.totalBodyBytes,
        capturedBytes: Buffer.byteLength(htmlBounded, 'utf8'),
        htmlTruncated: resp.truncated || resp.totalBodyBytes > 262144,
        completedAt: new Date().toISOString(),
        testingMethod: 'static_html',
      });
      return {
        success: isHttpOk,
        statusCode: resp.statusCode,
        latencyMs: resp.timings.totalTimeMs,
        bandwidthUsedMB: Number((resp.totalBodyBytes / (1024 * 1024)).toFixed(4)),
        executionSource: 'cloud',
        providerIdentity: 'netshare-cloud',
        observedExitCountry: 'Cloud',
        observedExitCountryCode: 'CLOUD',
        observedConnectionClass: 'cloud',
        accessibilityAudit,
        resultData: {
          schemaVersion: 2,
          dataSource: 'NetShare Cloud Static Accessibility Executor',
          executions: [{
            execution: 1,
            success: isHttpOk,
            statusCode: resp.statusCode,
            finalUrl: resp.finalUrl,
            contentType: resp.contentType || null,
            latencyMs: resp.timings.totalTimeMs,
            ttfbMs: resp.timings.ttfbMs,
            responseSizeBytes: resp.totalBodyBytes,
            completedAt: new Date().toISOString(),
            serviceEvidence: {
              httpReachable: true,
              httpSuccess: isHttpOk,
              totalResponseBytes: resp.totalBodyBytes,
              htmlTruncated: resp.truncated || resp.totalBodyBytes > 262144,
            },
          }],
        },
      };
    }

    if (serviceType === 'localization_testing') {
      const l10n = extractLocalizationFromResponse(resp);
      return {
        success: isHttpOk,
        statusCode: resp.statusCode,
        latencyMs: resp.timings.totalTimeMs,
        bandwidthUsedMB: Number((resp.totalBodyBytes / (1024 * 1024)).toFixed(4)),
        executionSource: 'cloud',
        providerIdentity: 'netshare-cloud',
        observedExitCountry: 'Cloud',
        observedExitCountryCode: 'CLOUD',
        observedConnectionClass: 'cloud',
        resultData: {
          schemaVersion: 2,
          dataSource: 'NetShare Cloud Localization Executor',
          executions: [{
            execution: 1,
            success: isHttpOk,
            statusCode: resp.statusCode,
            finalUrl: resp.finalUrl,
            contentType: resp.contentType || null,
            latencyMs: resp.timings.totalTimeMs,
            responseSizeBytes: resp.totalBodyBytes,
            completedAt: new Date().toISOString(),
            serviceEvidence: l10n,
          }],
        },
      };
    }

    if (isFetch) {
      const media = String(resp.contentType || '').split(';')[0].trim().toLowerCase() || 'text/plain';
      if (!['text/html', 'application/json', 'text/plain', 'application/xhtml+xml'].includes(media) && !/^application\/[a-z0-9.+-]+\+json$/.test(media)) {
        return {
          success: false,
          statusCode: resp.statusCode,
          latencyMs: resp.timings.totalTimeMs,
          executionSource: 'cloud',
          providerIdentity: 'netshare-cloud',
          error: `Unsupported Content-Type for Cloud Public Data Fetch: ${media}`,
          resultData: { error: `Unsupported Content-Type: ${media}` },
        };
      }
      const extracted = await extractCollectedDocument({
        rawText,
        contentType: resp.contentType || media,
        finalUrl: resp.finalUrl,
        domain: new URL(resp.finalUrl).hostname,
      }).catch(() => null);

      const contentHash = crypto.createHash('sha256').update(rawText, 'utf8').digest('hex');
      const publicFetchPayload = {
        contractVersion: 1,
        finalUrl: resp.finalUrl,
        contentType: media,
        httpStatus: resp.statusCode,
        responseSizeBytes: resp.capturedBytes,
        content: rawText.slice(0, PUBLIC_DATA_FETCH_MAX_BYTES),
        ttfbMs: resp.timings.ttfbMs,
        totalTimeMs: resp.timings.totalTimeMs,
        executedAt: new Date().toISOString(),
        observedExitCountry: 'Cloud',
        observedExitCountryCode: 'CLOUD',
        observedConnectionClass: 'cloud',
      };

      let ecommerceProduct = null;
      if (serviceType === 'ECOMMERCE_MONITOR' || task?.ecommerceObservationId) {
        ecommerceProduct = extractEcommerceProductFromResponse({
          publicFetch: publicFetchPayload,
          targetUrl: resp.finalUrl,
        });
      }

      let contentChangeSnapshot = null;
      if (serviceType === 'CONTENT_CHANGE_MONITOR' || task?.contentChangeRunId) {
        const normalizedText = normalizeComparableText(rawText);
        contentChangeSnapshot = {
          contentHash: hashContent(rawText),
          normalizedContentHash: hashContent(normalizedText),
          normalizedLength: normalizedText.length,
          normalizedPreview: normalizedText.slice(0, 4096),
        };
      }

      return {
        success: isHttpOk,
        statusCode: resp.statusCode,
        latencyMs: resp.timings.totalTimeMs,
        bandwidthUsedMB: Number((resp.capturedBytes / (1024 * 1024)).toFixed(4)),
        executionSource: 'cloud',
        providerIdentity: 'netshare-cloud',
        observedExitCountry: 'Cloud',
        observedExitCountryCode: 'CLOUD',
        observedConnectionClass: 'cloud',
        // Without this, a failed monitor check only reports "cloud execution failed".
        ...(isHttpOk ? {} : { error: describeHttpFailure(resp.statusCode, rawText) }),
        publicFetch: publicFetchPayload,
        resultData: {
          schemaVersion: 2,
          dataSource:
            serviceType === 'ECOMMERCE_MONITOR'
              ? 'NetShare Cloud E-commerce Extractor'
              : serviceType === 'CONTENT_CHANGE_MONITOR'
                ? 'NetShare Cloud Content Snapshot Executor'
                : 'NetShare Cloud Public Fetch',
          contentHash,
          extractedSummary: extracted ? {
            title: extracted.title,
            wordCount: extracted.wordCount,
            headingsCount: extracted.headings?.length || 0,
            linksCount: extracted.links?.length || 0,
          } : null,
          ...(ecommerceProduct ? { ecommerceProduct } : {}),
          ...(contentChangeSnapshot ? { contentChangeSnapshot } : {}),
          ...publicFetchPayload,
          error: isHttpOk ? null : `HTTP ${resp.statusCode}`,
        },
      };
    }

    return {
      success: false,
      statusCode: 0,
      latencyMs: 0,
      executionSource: 'cloud',
      providerIdentity: 'netshare-cloud',
      error: `Service '${serviceType}' is not supported by Cloud Executor.`,
      resultData: { error: `Unsupported cloud service: ${serviceType}` },
    };
  } catch (err) {
    const cat = classifyNetworkError(err);
    return {
      success: false,
      statusCode: 0,
      latencyMs: 0,
      executionSource: 'cloud',
      providerIdentity: 'netshare-cloud',
      error: err.message,
      failureCategory: cat,
      resultData: {
        dataSource: 'NetShare Cloud Executor',
        error: err.message,
        failureCategory: cat,
      },
    };
  }
};

export default {
  safeCloudHttpRequest,
  inspectCloudTlsCertificate,
  executeCloudTask,
};
