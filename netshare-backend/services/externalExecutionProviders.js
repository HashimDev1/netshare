import { URL } from 'node:url';
import { fetchPageSpeed } from './cloudPerformanceService.js';
import config from '../config/env.js';
import { validateTarget } from './targetValidationService.js';

export const EXTERNAL_PROVIDERS = Object.freeze({
  GLOBALPING: 'globalping',
  PAGESPEED: 'pagespeed',
  RIPE_ATLAS: 'ripe_atlas',
});

// Per-provider cooldown state after 429 rate limits (respect Retry-After).
const providerCooldowns = new Map();

const setCooldown = (provider, retryAfterHeader, defaultMs = 60_000) => {
  let delayMs = defaultMs;
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader);
    if (Number.isFinite(secs) && secs > 0) {
      delayMs = Math.min(15 * 60_000, secs * 1000);
    } else {
      const ts = Date.parse(String(retryAfterHeader));
      if (Number.isFinite(ts) && ts > Date.now()) {
        delayMs = Math.min(15 * 60_000, ts - Date.now());
      }
    }
  }
  providerCooldowns.set(provider, { until: Date.now() + delayMs, retryAfterMs: delayMs });
};

const getCooldownRemainingMs = (provider) => {
  const rec = providerCooldowns.get(provider);
  if (!rec) return 0;
  const rem = rec.until - Date.now();
  if (rem <= 0) {
    providerCooldowns.delete(provider);
    return 0;
  }
  return rem;
};

export const resetExternalProviderCooldownsForTesting = () => {
  providerCooldowns.clear();
};

export const getExternalProviderStatuses = () => {
  const gp = config.hybrid?.globalping || {};
  const psi = config.hybrid?.pagespeed || {};
  const ripe = config.hybrid?.ripeAtlas || {};

  return {
    globalping: {
      id: EXTERNAL_PROVIDERS.GLOBALPING,
      name: 'Globalping Network',
      enabled: Boolean(gp.enabled),
      configured: Boolean(gp.enabled),
      authenticated: Boolean(gp.apiToken),
      supportedServices: ['performance_testing', 'REGIONAL_UPTIME_MONITOR', 'SSL_CERTIFICATE_CHECK', 'SSL_CERTIFICATE_MONITOR'],
      cooldownRemainingMs: getCooldownRemainingMs(EXTERNAL_PROVIDERS.GLOBALPING),
      quotaNote: gp.apiToken
        ? 'Authenticated Globalping API token configured (500+ free tests/hr).'
        : 'Anonymous Globalping tier (up to 250 free tests/hr per server IP).',
    },
    pagespeed: {
      id: EXTERNAL_PROVIDERS.PAGESPEED,
      name: 'Google PageSpeed Insights v5',
      enabled: Boolean(psi.enabled),
      configured: Boolean(psi.enabled),
      authenticated: Boolean(psi.apiKey),
      supportedServices: ['performance_testing', 'accessibility_testing', 'BROWSER_PAGE_INSPECT'],
      cooldownRemainingMs: getCooldownRemainingMs(EXTERNAL_PROVIDERS.PAGESPEED),
      quotaNote: psi.apiKey
        ? 'Google Cloud PageSpeed Insights API key configured (25,000 req/day default tier).'
        : 'Public quota-restricted access without API key; configure PAGESPEED_API_KEY for reliable volume.',
    },
    ripe_atlas: {
      id: EXTERNAL_PROVIDERS.RIPE_ATLAS,
      name: 'RIPE Atlas',
      enabled: Boolean(ripe.enabled),
      configured: Boolean(ripe.enabled && ripe.apiKey),
      authenticated: Boolean(ripe.apiKey),
      supportedServices: ['performance_testing', 'SSL_CERTIFICATE_CHECK'],
      cooldownRemainingMs: getCooldownRemainingMs(EXTERNAL_PROVIDERS.RIPE_ATLAS),
      quotaNote: ripe.enabled && ripe.apiKey
        ? 'RIPE Atlas API credentials configured.'
        : 'Disabled unless RIPE_ATLAS_ENABLED=true and RIPE_ATLAS_API_KEY are configured.',
    },
  };
};

const countryToIso2 = (regionName = '') => {
  const map = {
    pakistan: 'PK',
    usa: 'US',
    'united states': 'US',
    uk: 'GB',
    'united kingdom': 'GB',
    uae: 'AE',
    india: 'IN',
    germany: 'DE',
    singapore: 'SG',
    canada: 'CA',
    australia: 'AU',
    japan: 'JP',
    france: 'FR',
    netherlands: 'NL',
  };
  const key = String(regionName || '').trim().toLowerCase();
  if (/^[a-z]{2}$/i.test(key)) return key.toUpperCase();
  return map[key] || null;
};

/**
 * Globalping v1 REST Adapter:
 * Executes distributed HTTP / TLS / Ping / DNS measurements across Globalping probes.
 */
export const executeGlobalpingMeasurement = async ({
  targetUrl,
  serviceType = 'performance_testing',
  targetRegion = '',
  measurementType = 'http',
  probeLimit = 3,
  fetchFn = globalThis.fetch,
} = {}) => {
  const gp = config.hybrid?.globalping || {};
  if (!gp.enabled) {
    throw Object.assign(new Error('Globalping provider is disabled.'), { code: 'PROVIDER_DISABLED' });
  }
  const cooldownMs = getCooldownRemainingMs(EXTERNAL_PROVIDERS.GLOBALPING);
  if (cooldownMs > 0) {
    throw Object.assign(new Error(`Globalping rate-limit cooldown active (${Math.ceil(cooldownMs / 1000)}s remaining).`), { code: 'PROVIDER_COOLDOWN' });
  }

  const check = await validateTarget(targetUrl);
  if (!check.valid) {
    throw Object.assign(new Error(`Target rejected before Globalping call: ${check.reason}`), { code: 'SSRF_BLOCKED' });
  }

  const parsed = new URL(targetUrl);
  const resolvedType = ['http', 'ping', 'dns'].includes(measurementType) ? measurementType : 'http';
  const safeLimit = Math.min(gp.maxProbes || 5, Math.max(1, Number(probeLimit) || 1));
  const countryCode = countryToIso2(targetRegion);

  const body = {
    type: resolvedType,
    target: parsed.hostname,
    limit: safeLimit,
    ...(countryCode ? { locations: [{ country: countryCode, limit: safeLimit }] } : {}),
    ...(resolvedType === 'http'
      ? {
          measurementOptions: {
            request: {
              method: 'GET',
              path: parsed.pathname || '/',
              query: parsed.search ? parsed.search.slice(1) : '',
              host: parsed.host,
            },
            protocol: parsed.protocol === 'http:' ? 'HTTP' : 'HTTPS',
            port: parsed.port ? Number(parsed.port) : (parsed.protocol === 'http:' ? 80 : 443),
          },
        }
      : {}),
  };

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'NetShare/3.0',
    ...(gp.apiToken ? { Authorization: `Bearer ${gp.apiToken}` } : {}),
  };

  const createRes = await fetchFn(`${gp.baseUrl || 'https://api.globalping.io/v1'}/measurements`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(gp.timeoutMs || 15000),
  });

  if (createRes.status === 429) {
    setCooldown(EXTERNAL_PROVIDERS.GLOBALPING, createRes.headers?.get?.('retry-after'), 60_000);
    throw Object.assign(new Error('Globalping rate limit exceeded (HTTP 429).'), { code: 'RATE_LIMITED' });
  }

  const createdJson = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !createdJson?.id) {
    throw Object.assign(
      new Error(createdJson?.error?.message || `Globalping rejected request (HTTP ${createRes.status})`),
      { code: 'EXTERNAL_PROVIDER_ERROR' }
    );
  }

  // Bounded poll of GET /v1/measurements/{id} until status !== 'in-progress'
  let finalMeasurement = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 700));
    const pollRes = await fetchFn(
      `${gp.baseUrl || 'https://api.globalping.io/v1'}/measurements/${encodeURIComponent(createdJson.id)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'NetShare/3.0',
          ...(gp.apiToken ? { Authorization: `Bearer ${gp.apiToken}` } : {}),
        },
        signal: AbortSignal.timeout(gp.timeoutMs || 15000),
      }
    );
    if (pollRes.status === 429) {
      setCooldown(EXTERNAL_PROVIDERS.GLOBALPING, pollRes.headers?.get?.('retry-after'), 60_000);
      break;
    }
    const pollJson = await pollRes.json().catch(() => null);
    if (pollJson && pollJson.status !== 'in-progress') {
      finalMeasurement = pollJson;
      break;
    }
    if (attempt === 7 && pollJson) {
      finalMeasurement = pollJson;
    }
  }

  const rawResults = Array.isArray(finalMeasurement?.results) ? finalMeasurement.results : [];
  const observations = rawResults.map((entry, idx) => {
    const probe = entry?.probe || {};
    const res = entry?.result || {};
    const t = res.timings || {};
    const statusCode = typeof res.statusCode === 'number' ? res.statusCode : null;
    const isFinished = res.status === 'finished' || statusCode != null;
    const ok = isFinished && (!statusCode || (statusCode >= 200 && statusCode < 400));

    return {
      observationIndex: idx + 1,
      executionSource: 'external',
      providerIdentity: EXTERNAL_PROVIDERS.GLOBALPING,
      measurementId: createdJson.id,
      probe: {
        country: probe.country || 'UNKNOWN',
        city: probe.city || null,
        continent: probe.continent || null,
        asn: probe.asn || null,
        network: probe.network || null,
      },
      success: ok,
      statusCode: statusCode ?? 0,
      latencyMs: typeof t.total === 'number' ? Math.round(t.total) : null,
      timings: {
        dnsLookupMs: typeof t.dns === 'number' ? Math.round(t.dns) : null,
        tcpConnectMs: typeof t.tcp === 'number' ? Math.round(t.tcp) : null,
        tlsHandshakeMs: typeof t.tls === 'number' ? Math.round(t.tls) : null,
        ttfbMs: typeof t.firstByte === 'number' ? Math.round(t.firstByte) : null,
        contentDownloadMs: typeof t.download === 'number' ? Math.round(t.download) : null,
        totalTimeMs: typeof t.total === 'number' ? Math.round(t.total) : null,
      },
      tls: res.tls
        ? {
            authorized: Boolean(res.tls.authorized),
            expiresAt: res.tls.expiresAt || null,
            issuer: res.tls.issuer?.O || res.tls.issuer?.CN || null,
            protocol: res.tls.protocol || null,
          }
        : null,
      error: res.status === 'failed' ? (res.rawOutput?.slice?.(0, 250) || 'Probe failed') : null,
    };
  });

  const successful = observations.filter((o) => o.success && o.latencyMs != null);
  const avgLatency = successful.length
    ? Math.round(successful.reduce((s, o) => s + o.latencyMs, 0) / successful.length)
    : null;
  const firstOk = observations.find((o) => o.success) || observations[0] || null;
  const countries = [...new Set(observations.map((o) => o.probe.country).filter(Boolean))];
  const firstTls = observations.find((o) => o.tls)?.tls || null;
  const isSslService = ['SSL_CERTIFICATE_CHECK', 'SSL_CERTIFICATE_MONITOR'].includes(serviceType);

  return {
    success: isSslService ? Boolean(firstTls || successful.length > 0) : successful.length > 0,
    statusCode: firstOk?.statusCode ?? 0,
    latencyMs: avgLatency,
    successRate: observations.length ? Math.round((successful.length / observations.length) * 100) : 0,
    executionSource: 'external',
    providerIdentity: EXTERNAL_PROVIDERS.GLOBALPING,
    observedExitCountry: countries.join(', ') || 'Global',
    observedExitCountryCode: countries[0] || 'GLOBAL',
    observedConnectionClass: 'external_probe',
    ...(firstTls && isSslService ? {
      sslCheck: {
        contractVersion: 1,
        success: Boolean(firstTls),
        host: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        trusted: Boolean(firstTls.authorized),
        issuer: firstTls.issuer || null,
        validTo: firstTls.expiresAt || null,
        tlsProtocol: firstTls.protocol || null,
        tlsHandshakeMs: firstOk?.timings?.tlsHandshakeMs ?? null,
        executedAt: new Date().toISOString(),
      },
    } : {}),
    providerMetadata: {
      measurementId: createdJson.id,
      measurementType: resolvedType,
      serviceType,
      probeCount: observations.length,
      countries,
    },
    resultData: {
      schemaVersion: 2,
      dataSource: 'Globalping External Measurement Network',
      measurementId: createdJson.id,
      observations,
      executions: observations.map((o) => ({
        execution: o.observationIndex,
        success: o.success,
        statusCode: o.statusCode,
        latencyMs: o.latencyMs,
        dnsLookupMs: o.timings.dnsLookupMs,
        tcpConnectMs: o.timings.tcpConnectMs,
        tlsHandshakeMs: o.timings.tlsHandshakeMs,
        ttfbMs: o.timings.ttfbMs,
        contentDownloadMs: o.timings.contentDownloadMs,
        region: `${o.probe.city ? `${o.probe.city}, ` : ''}${o.probe.country}`,
        network: o.probe.network,
        asn: o.probe.asn,
        error: o.error,
      })),
    },
  };
};

/**
 * Google PageSpeed Insights v5 Adapter:
 * Returns Lighthouse category scores, Web Vitals, and accessibility audits cleanly separated from Android node data.
 */
export const executePageSpeedInsights = async ({
  targetUrl,
  strategy = 'mobile',
  categories = ['performance', 'accessibility'],
  fetchFn = globalThis.fetch,
} = {}) => {
  const psi = config.hybrid?.pagespeed || {};
  if (!psi.enabled) {
    throw Object.assign(new Error('PageSpeed Insights provider is disabled.'), { code: 'PROVIDER_DISABLED' });
  }
  const cooldownMs = getCooldownRemainingMs(EXTERNAL_PROVIDERS.PAGESPEED);
  if (cooldownMs > 0) {
    throw Object.assign(new Error(`PageSpeed Insights cooldown active (${Math.ceil(cooldownMs / 1000)}s remaining).`), { code: 'PROVIDER_COOLDOWN' });
  }

  const check = await validateTarget(targetUrl);
  if (!check.valid) {
    throw Object.assign(new Error(`Target rejected before PageSpeed call: ${check.reason}`), { code: 'SSRF_BLOCKED' });
  }

  const safeStrategy = strategy === 'desktop' ? 'desktop' : 'mobile';
  const safeCats = (Array.isArray(categories) && categories.length ? categories : ['performance', 'accessibility'])
    .filter((c) => ['performance', 'accessibility', 'best-practices', 'seo'].includes(c));

  // Single PSI HTTP client shared with cloud performance (cloudPerformanceService).
  // External mode keeps its keyless allowance and cooldown; no automatic retry here.
  let json;
  try {
    json = await fetchPageSpeed({
      url: targetUrl,
      strategy: safeStrategy,
      categories: safeCats,
      apiKey: psi.apiKey,
      requireKey: false,
      fetchFn,
      timeoutMs: psi.timeoutMs || 25000,
      retries: 0,
      baseUrl: psi.baseUrl,
    });
  } catch (err) {
    if (err?.code === 'PAGESPEED_RATE_LIMITED') {
      setCooldown(EXTERNAL_PROVIDERS.PAGESPEED, null, 60_000);
      throw Object.assign(new Error('PageSpeed Insights rate limit exceeded (HTTP 429).'), { code: 'RATE_LIMITED' });
    }
    throw Object.assign(new Error(err?.message || 'PageSpeed Insights failed'), { code: 'EXTERNAL_PROVIDER_ERROR' });
  }
  if (!json?.lighthouseResult) {
    throw Object.assign(new Error('PageSpeed Insights response has no Lighthouse result.'), { code: 'EXTERNAL_PROVIDER_ERROR' });
  }

  const lr = json.lighthouseResult;
  const rawCats = lr.categories || {};
  const categoryScores = {};
  for (const [k, v] of Object.entries(rawCats)) {
    if (typeof v?.score === 'number') {
      categoryScores[k] = Math.round(v.score * 100);
    }
  }

  const audits = lr.audits || {};
  const extractMetric = (id) => audits[id]?.numericValue != null ? {
    value: Math.round(audits[id].numericValue * 100) / 100,
    displayValue: audits[id].displayValue || null,
    score: audits[id].score ?? null,
  } : null;

  const metrics = {
    firstContentfulPaint: extractMetric('first-contentful-paint'),
    largestContentfulPaint: extractMetric('largest-contentful-paint'),
    totalBlockingTime: extractMetric('total-blocking-time'),
    cumulativeLayoutShift: extractMetric('cumulative-layout-shift'),
    speedIndex: extractMetric('speed-index'),
    ttfb: extractMetric('server-response-time'),
  };

  const failingAudits = Object.entries(audits)
    .filter(([, a]) => typeof a?.score === 'number' && a.score < 0.9 && a.details?.type !== 'debugdata')
    .slice(0, 15)
    .map(([id, a]) => ({
      id,
      title: a.title || id,
      description: String(a.description || '').slice(0, 260),
      score: a.score,
      displayValue: a.displayValue || null,
    }));

  const lcpMs = metrics.largestContentfulPaint?.value ?? metrics.ttfb?.value ?? null;
  return {
    success: true,
    statusCode: 200,
    latencyMs: lcpMs != null ? Math.round(lcpMs) : null,
    successRate: 100,
    executionSource: 'external',
    providerIdentity: EXTERNAL_PROVIDERS.PAGESPEED,
    observedExitCountry: 'Google Cloud PSI',
    observedExitCountryCode: 'PSI',
    observedConnectionClass: 'external_lighthouse',
    providerMetadata: {
      strategy: safeStrategy,
      lighthouseVersion: lr.lighthouseVersion || null,
      fetchTime: lr.fetchTime || null,
      finalDisplayedUrl: lr.finalDisplayedUrl || targetUrl,
      categoryScores,
    },
    resultData: {
      schemaVersion: 2,
      dataSource: 'Google PageSpeed Insights v5 (Lighthouse)',
      strategy: safeStrategy,
      categoryScores,
      metrics,
      failingAudits,
    },
  };
};

/**
 * Extensible RIPE Atlas v2 Adapter (gated on explicit RIPE_ATLAS_ENABLED & RIPE_ATLAS_API_KEY).
 */
export const executeRipeAtlasMeasurement = async ({ targetUrl } = {}) => {
  const ripe = config.hybrid?.ripeAtlas || {};
  if (!ripe.enabled || !ripe.apiKey) {
    throw Object.assign(
      new Error('RIPE Atlas adapter is not configured (set RIPE_ATLAS_ENABLED=true and RIPE_ATLAS_API_KEY).'),
      { code: 'PROVIDER_NOT_CONFIGURED' }
    );
  }
  const check = await validateTarget(targetUrl);
  if (!check.valid) {
    throw Object.assign(new Error(`Target rejected before RIPE Atlas call: ${check.reason}`), { code: 'SSRF_BLOCKED' });
  }
  throw Object.assign(
    new Error('RIPE Atlas measurement execution is reserved for verified Atlas API key billing; configure measurement definitions to activate.'),
    { code: 'PROVIDER_NOT_IMPLEMENTED' }
  );
};

export const executeExternalProviderTask = async ({
  provider,
  task,
  fetchFn = globalThis.fetch,
} = {}) => {
  const chosen = String(provider || task?.externalProvider || EXTERNAL_PROVIDERS.GLOBALPING).toLowerCase();
  if (chosen === EXTERNAL_PROVIDERS.GLOBALPING) {
    return executeGlobalpingMeasurement({
      targetUrl: task.targetUrl,
      serviceType: task.serviceType,
      targetRegion: task.targetRegion,
      probeLimit: Math.min(config.hybrid?.globalping?.maxProbes || 5, Math.max(1, Number(task.executionLimit || 1))),
      fetchFn,
    });
  }
  if (chosen === EXTERNAL_PROVIDERS.PAGESPEED) {
    return executePageSpeedInsights({
      targetUrl: task.targetUrl,
      strategy: task?.browserPageInspect?.viewport?.width < 768 ? 'mobile' : 'desktop',
      categories: task.serviceType === 'accessibility_testing'
        ? ['accessibility', 'best-practices']
        : ['performance', 'accessibility', 'best-practices'],
      fetchFn,
    });
  }
  if (chosen === EXTERNAL_PROVIDERS.RIPE_ATLAS) {
    return executeRipeAtlasMeasurement({ targetUrl: task.targetUrl });
  }
  throw Object.assign(new Error(`Unknown external provider: ${chosen}`), { code: 'UNSUPPORTED_PROVIDER' });
};

export default {
  EXTERNAL_PROVIDERS,
  getExternalProviderStatuses,
  resetExternalProviderCooldownsForTesting,
  executeGlobalpingMeasurement,
  executePageSpeedInsights,
  executeRipeAtlasMeasurement,
  executeExternalProviderTask,
};
