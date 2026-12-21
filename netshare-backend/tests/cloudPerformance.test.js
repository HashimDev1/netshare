import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  normalizeLighthouse,
  normalizeCrux,
  classifyAuditSeverity,
  fetchPageSpeed,
  runCloudPerformance,
  buildCloudPerformanceOutcome,
  isCloudLighthouseRun,
  CLOUD_PERFORMANCE_LIMITS,
} from '../services/cloudPerformanceService.js';
import { buildPerformanceReportExport, buildCloudReportSections } from '../services/performanceAnalysisService.js';
import { calculatePrice } from '../services/pricingService.js';

// Real Lighthouse 12.3.0 result in the PSI v5 envelope; see its _fixtureProvenance field.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/psi-sample.json', import.meta.url), 'utf8'));
const clone = () => JSON.parse(JSON.stringify(fixture));

const jsonResponse = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
  json: async () => body,
});

describe('normalizeLighthouse (fixture)', () => {
  const n = normalizeLighthouse(fixture);

  it('reads score, lab metrics and identity straight from the Lighthouse result', () => {
    expect(n).toMatchObject({
      contractVersion: 1,
      source: 'pagespeed_insights',
      lighthouseVersion: '12.3.0',
      fetchTime: '2024-04-18T17:02:05.457Z',
      strategy: 'mobile', // from configSettings.formFactor when no strategy is passed
      performanceScore: 32,
      metrics: { fcpMs: 6815, lcpMs: 10954, tbtMs: 1066, cls: 0.1, speedIndexMs: 8471, ttiMs: 8126, ttfbMs: 5 },
      runtimeError: null,
    });
    expect(n.lcpElement.selector).toBe('body > div > h2#toppy');
    expect(n.lcpElement.snippet).toContain('<h2 id="toppy"');
    expect(normalizeLighthouse(fixture, { strategy: 'desktop' }).strategy).toBe('desktop');
  });

  it('keeps screenshots, filmstrip, page size and requests within the documented caps', () => {
    expect(n.finalScreenshot).toMatch(/^data:image\/jpeg;base64,/);
    expect(n.filmstrip).toHaveLength(8);
    expect(n.filmstrip[0]).toEqual({ timingMs: expect.any(Number), data: expect.stringMatching(/^data:image\//) });
    expect(n.totalBytes).toBe(1870756);
    expect(n.totalRequests).toBe(26);
    expect(n.resourceSummary.some((r) => r.resourceType === 'total')).toBe(false);
    expect(n.resourceSummary.length).toBeGreaterThan(0);
    expect(n.requests).toHaveLength(29);
    expect(n.requests[0]).toEqual({
      url: 'http://localhost:10200/dobetterweb/dbw_tester.html', resourceType: 'Document', mimeType: 'text/html',
      statusCode: 200, transferSize: 18011, startTimeMs: 2, endTimeMs: 661,
    });
  });

  it('splits failing audits into opportunities and diagnostics with severities and capped items', () => {
    const opp = n.opportunities.find((o) => o.id === 'uses-responsive-images');
    expect(opp).toMatchObject({ savingsMs: 1950, savingsBytes: 467197, severity: 'HIGH', score: 0 });
    expect(opp.items.length).toBeLessThanOrEqual(CLOUD_PERFORMANCE_LIMITS.itemsPerAudit);
    expect(opp.items[0]).toEqual({ url: expect.any(String), totalBytes: expect.any(Number), wastedBytes: expect.any(Number) });
    expect(n.opportunities[0].severity).toBe('HIGH');
    expect(n.diagnostics.map((d) => d.id)).toContain('mainthread-work-breakdown');
    expect(n.diagnostics.map((d) => d.id)).not.toContain('largest-contentful-paint-element');
    expect(n.passedAuditCount).toBe(10);
    // Negative savings estimates are kept as reported but do not raise severity.
    expect(n.opportunities.find((o) => o.id === 'prioritize-lcp-image')).toMatchObject({ savingsMs: -37, severity: 'MED' });
  });

  it('returns null (never 0) for values missing from the response, and crux null without field data', () => {
    expect(n.crux).toBeNull();
    const trimmed = clone();
    delete trimmed.lighthouseResult.audits['total-blocking-time'];
    delete trimmed.lighthouseResult.audits['final-screenshot'];
    trimmed.lighthouseResult.categories.performance.score = null;
    const t = normalizeLighthouse(trimmed);
    expect(t.metrics.tbtMs).toBeNull();
    expect(t.finalScreenshot).toBeNull();
    expect(t.performanceScore).toBeNull();
    expect(() => normalizeLighthouse({ error: {} })).toThrow(/no Lighthouse result/);
  });

  it('caps requests at 300 and filmstrip at 10 frames', () => {
    const big = clone();
    const net = big.lighthouseResult.audits['network-requests'].details;
    net.items = Array.from({ length: 400 }, (_, i) => ({ ...net.items[0], url: `https://example.com/${i}` }));
    const thumbs = big.lighthouseResult.audits['screenshot-thumbnails'].details;
    thumbs.items = Array.from({ length: 14 }, (_, i) => ({ ...thumbs.items[0], timing: i * 100 }));
    const b = normalizeLighthouse(big);
    expect(b.requests).toHaveLength(300);
    expect(b.requestsTruncated).toBe(true);
    expect(b.filmstrip).toHaveLength(10);
  });
});

describe('normalizeCrux', () => {
  it('maps CrUX p75 + category, converting CLS from its ×100 integer form (synthetic input)', () => {
    const crux = normalizeCrux({
      id: 'https://example.com/',
      overall_category: 'AVERAGE',
      metrics: {
        LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2900, category: 'AVERAGE' },
        INTERACTION_TO_NEXT_PAINT: { percentile: 180, category: 'FAST' },
        CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 12, category: 'AVERAGE' },
      },
    });
    expect(crux).toEqual({
      id: 'https://example.com/', originFallback: false,
      lcp: { percentile: 2900, category: 'AVERAGE' }, inp: { percentile: 180, category: 'FAST' },
      cls: { percentile: 0.12, category: 'AVERAGE' }, fcp: null, ttfb: null, overall: 'AVERAGE',
    });
    expect(normalizeCrux(undefined)).toBeNull();
    expect(normalizeCrux({ metrics: {} })).toBeNull();
  });
});

describe('classifyAuditSeverity', () => {
  it.each([
    [{ savingsMs: 1000 }, 'HIGH'],
    [{ savingsMs: 999, score: 0.95 }, 'MED'],
    [{ score: 0.4, metricsAffected: ['LCP'] }, 'HIGH'],
    [{ score: 0.4, metricsAffected: ['TBT', 'FCP'] }, 'HIGH'],
    [{ score: 0.4, metricsAffected: ['FCP'] }, 'MED'], // low score but not an LCP/TBT audit
    [{ savingsMs: 300, score: 1 }, 'MED'],
    [{ savingsMs: 299, score: 0.89 }, 'MED'],
    [{ savingsMs: 299, score: 0.9 }, 'LOW'],
    [{ savingsMs: -37, score: 0.95 }, 'LOW'],
    [{}, 'LOW'],
  ])('%j -> %s', (input, expected) => {
    expect(classifyAuditSeverity(input)).toBe(expected);
  });
});

describe('fetchPageSpeed / runCloudPerformance', () => {
  it('fails clearly without an API key and never calls Google', async () => {
    const fetchFn = vi.fn();
    await expect(runCloudPerformance({ url: 'https://example.com', apiKey: '', enabled: true, fetchFn }))
      .rejects.toMatchObject({ code: 'PAGESPEED_KEY_MISSING', message: expect.stringMatching(/PAGESPEED_API_KEY is missing/) });
    await expect(buildCloudPerformanceOutcome({ targetUrl: 'https://example.com' }, { apiKey: '', enabled: true, fetchFn }))
      .rejects.toMatchObject({ code: 'PAGESPEED_KEY_MISSING' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('fails clearly when PageSpeed is disabled', async () => {
    await expect(runCloudPerformance({ url: 'https://example.com', apiKey: 'k', enabled: false, fetchFn: vi.fn() }))
      .rejects.toMatchObject({ code: 'PAGESPEED_DISABLED' });
  });

  it('retries once on 429 using Retry-After, then succeeds', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'Quota exceeded' } }, { 'retry-after': '3' }))
      .mockResolvedValueOnce(jsonResponse(200, fixture));
    const sleep = vi.fn(async () => {});
    const n = await runCloudPerformance({ url: 'https://example.com', apiKey: 'secret-key', enabled: true, fetchFn, sleep });
    expect(n.performanceScore).toBe(32);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(3000);
    const calledUrl = new URL(fetchFn.mock.calls[0][0]);
    expect(Object.fromEntries(calledUrl.searchParams)).toMatchObject({ url: 'https://example.com', strategy: 'desktop', category: 'performance', key: 'secret-key' });
    expect(fetchFn.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('gives up after one retry on repeated 429 without leaking the key', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(429, { error: { message: 'Quota exceeded for quota metric' } }));
    const sleep = vi.fn(async () => {});
    const err = await fetchPageSpeed({ url: 'https://example.com', apiKey: 'secret-key', fetchFn, sleep }).catch((e) => e);
    expect(err.code).toBe('PAGESPEED_RATE_LIMITED');
    expect(err.message).toMatch(/HTTP 429/);
    expect(err.message).not.toContain('secret-key');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000); // default backoff when no Retry-After
  });

  it('retries a 5xx but not a 4xx', async () => {
    const sleep = vi.fn(async () => {});
    const fetch5xx = vi.fn().mockResolvedValueOnce(jsonResponse(503, {})).mockResolvedValueOnce(jsonResponse(200, fixture));
    await expect(fetchPageSpeed({ url: 'https://example.com', apiKey: 'k', fetchFn: fetch5xx, sleep })).resolves.toHaveProperty('lighthouseResult');
    expect(fetch5xx).toHaveBeenCalledTimes(2);
    const fetch400 = vi.fn().mockResolvedValue(jsonResponse(400, { error: { message: 'Invalid URL' } }));
    await expect(fetchPageSpeed({ url: 'nope', apiKey: 'k', fetchFn: fetch400, sleep }))
      .rejects.toMatchObject({ code: 'PAGESPEED_HTTP_400', message: expect.stringContaining('Invalid URL') });
    expect(fetch400).toHaveBeenCalledTimes(1);
  });
});

describe('buildCloudPerformanceOutcome', () => {
  it('produces a cloud outcome with no node region, labelled with the Lighthouse version', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(200, fixture));
    const outcome = await buildCloudPerformanceOutcome({ targetUrl: 'http://localhost:10200/dobetterweb/dbw_tester.html' }, { apiKey: 'k', enabled: true, fetchFn });
    expect(outcome).toMatchObject({
      success: true,
      statusCode: 200,
      executionSource: 'cloud',
      providerIdentity: 'pagespeed-insights',
      observedExitCountry: 'Cloud (Google)',
      resultData: { dataSource: 'Cloud (PageSpeed Insights / Lighthouse 12.3.0)', region: 'Cloud (Google)' },
    });
    expect(outcome.resultData.executions).toHaveLength(1);
    expect(outcome.resultData.executions[0]).toMatchObject({ statusCode: 200, ttfbMs: 5, responseSizeBytes: 18011 });
    expect(outcome.cloudPerformance.performanceScore).toBe(32);
    expect(outcome).not.toHaveProperty('nodeId');
    expect(new URL(fetchFn.mock.calls[0][0]).searchParams.get('strategy')).toBe('desktop');
  });

  it('marks a Lighthouse runtime error as a failed run with its message', async () => {
    const broken = clone();
    broken.lighthouseResult.runtimeError = { code: 'FAILED_DOCUMENT_REQUEST', message: 'Lighthouse was unable to reliably load the page.' };
    const outcome = await buildCloudPerformanceOutcome({ targetUrl: 'https://example.com' }, { apiKey: 'k', enabled: true, fetchFn: vi.fn().mockResolvedValue(jsonResponse(200, broken)) });
    expect(outcome.success).toBe(false);
    expect(outcome.error).toMatch(/unable to reliably load/);
  });
});

describe('routing, billing and exports', () => {
  it('only performance_testing in cloud mode is a Lighthouse run', () => {
    expect(isCloudLighthouseRun({ serviceType: 'performance_testing', executionSource: 'cloud' })).toBe(true);
    expect(isCloudLighthouseRun({ serviceType: 'performance_testing', executionSource: 'node' })).toBe(false);
    expect(isCloudLighthouseRun({ serviceType: 'REGIONAL_UPTIME_MONITOR', executionSource: 'cloud' })).toBe(false);
    expect(isCloudLighthouseRun({ serviceType: 'performance_testing', executionSource: 'cloud', regionalUptimeMonitorId: 'm' })).toBe(false);
    expect(isCloudLighthouseRun({ serviceType: 'performance_testing', executionSource: 'cloud', regionalUptimeRunId: 'r' })).toBe(false);
  });

  it('cloud quotes carry no node reward', () => {
    const quote = calculatePrice({ executionLimit: 1, region: 'Cloud', availability: null, activeDemand: 0, serviceType: 'performance_testing', executionMode: 'cloud' });
    expect(quote.revenueAllocation).toMatchObject({ nodeRevenueSharePercent: 0, perExecutionNodeReward: 0, totalNodeRewardPool: 0, platformRevenueSharePercent: 100 });
  });

  it('exports cloud sections in page order: score & metrics, top issues, page size, evidence', async () => {
    const cloud = normalizeLighthouse(fixture);
    const task = { _id: 't1', targetUrl: 'https://example.com', targetRegion: 'Cloud', status: 'settled' };
    const analysis = { disclosures: ['Lab data.'] };
    const html = (await buildPerformanceReportExport({ task, result: { cloudPerformance: cloud }, evidence: {}, analysis, format: 'html' })).body;
    const order = ['Performance score and metrics', 'Top issues', 'Page size', 'Evidence'].map((h) => html.indexOf(`<h2>${h}</h2>`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('32 / 100');
    expect(html).not.toContain('data:image');
    const csv = (await buildPerformanceReportExport({ task, result: { cloudPerformance: cloud }, evidence: {}, analysis, format: 'csv' })).body;
    expect(csv).toContain('"Performance score and metrics","Largest Contentful Paint","10,954 ms"');
    const pdf = await buildPerformanceReportExport({ task, result: { cloudPerformance: cloud }, evidence: {}, analysis, format: 'pdf' });
    expect(pdf.contentType).toBe('application/pdf');
    expect(buildCloudReportSections(cloud)[1].rows[0][0]).toMatch(/^\[HIGH\]/);
  });
});
