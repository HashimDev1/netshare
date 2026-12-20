import { describe, expect, it } from 'vitest';
import {
  MOBILE_CURVES,
  SCORING_REFERENCE,
  analysePageLoad,
  estimatePerformanceScore,
  logNormalScore,
  structureChecks,
} from '../services/pageLoadAnalysis.js';
import {
  buildPageLoadRequest,
  isPageLoadTask,
  stripUrlForStorage,
  summariseResources,
  validatePageLoadResult,
} from '../services/pageLoadService.js';
import { buildPageLoadReportSections } from '../services/performanceAnalysisService.js';

const KB = 1024;
const request = overrides => ({
  url: 'https://example.com/asset', method: 'GET', statusCode: 200, resourceType: 'script',
  mimeType: 'application/javascript', encodedBytes: 10 * KB, contentEncoding: 'br',
  cacheControl: 'public, max-age=31536000', blocked: false, viaTunnel: true, ...overrides,
});

describe('estimatePerformanceScore (Lighthouse mobile log-normal curves)', () => {
  it('scores 0.9 at p10 and 0.5 at the median for every curve', () => {
    for (const curve of Object.values(MOBILE_CURVES)) {
      expect(logNormalScore(curve, curve.p10)).toBeCloseTo(0.9, 2);
      expect(logNormalScore(curve, curve.median)).toBeCloseTo(0.5, 5);
    }
    expect(logNormalScore(MOBILE_CURVES.cls, 0)).toBe(1);
  });

  it('re-normalises FCP 10 / LCP 25 / TBT 30 / CLS 25 over 90 without Speed Index', () => {
    const atMedian = estimatePerformanceScore({ fcpMs: 3000, lcpMs: 4000, tbtApproxMs: 600, cls: 0.25 });
    expect(atMedian.score).toBe(50);
    expect(atMedian.weightsRenormalisedOver).toBe(90);
    expect(atMedian.excluded).toEqual(['speedIndex']);
    expect(atMedian.metrics.tbt.normalisedWeight).toBeCloseTo(30 / 90, 3);
    expect(atMedian.reference).toBe(SCORING_REFERENCE);
    expect(atMedian.estimated).toBe(true);

    const atP10 = estimatePerformanceScore({ fcpMs: 1800, lcpMs: 2500, tbtApproxMs: 200, cls: 0.1 });
    expect(atP10.score).toBe(90);

    // Fast paint, heavy main thread: TBT weight dominates.
    const blocked = estimatePerformanceScore({ fcpMs: 900, lcpMs: 1200, tbtApproxMs: 2000, cls: 0 });
    expect(blocked.metrics.tbt.score).toBeLessThan(0.1);
    expect(blocked.score).toBeGreaterThan(60);
    expect(blocked.score).toBeLessThan(75);
  });

  it('returns null when FCP or LCP is missing and never treats null as 0', () => {
    expect(estimatePerformanceScore({ fcpMs: null, lcpMs: 2000, tbtApproxMs: 0, cls: 0 })).toBeNull();
    expect(estimatePerformanceScore({ fcpMs: 1000, lcpMs: null, tbtApproxMs: 0, cls: 0 })).toBeNull();
    expect(estimatePerformanceScore(null)).toBeNull();
    const noTbt = estimatePerformanceScore({ fcpMs: 1800, lcpMs: 2500, tbtApproxMs: null, cls: 0.1 });
    expect(noTbt.excluded).toEqual(['speedIndex', 'tbt']);
    expect(noTbt.weightsRenormalisedOver).toBe(60);
    expect(noTbt.metrics.tbt).toMatchObject({ value: null, score: null, weight: 0 });
    expect(noTbt.score).toBe(90);
  });
});

describe('structureChecks', () => {
  const byId = (checks, id) => checks.find(c => c.id === id);

  it('passes a lean, cached, compressed page', () => {
    const checks = structureChecks({
      metrics: { domElements: 800 },
      requests: [request({ resourceType: 'document', mimeType: 'text/html', cacheControl: 'no-cache' }), request({})],
    });
    expect(checks.map(c => c.id)).toEqual([
      'cache-headers', 'text-compression', 'large-images', 'javascript-size',
      'request-count', 'dom-size', 'redirects', 'failed-subresources',
    ]);
    expect(checks.filter(c => c.status === 'fail')).toEqual([]);
    expect(byId(checks, 'large-images').status).toBe('not_measured');
  });

  it('flags each structural problem with severity, observed value and a fix sentence', () => {
    const requests = [
      request({ resourceType: 'redirect', statusCode: 301, encodedBytes: null }),
      request({ resourceType: 'redirect', statusCode: 302, encodedBytes: null }),
      request({ resourceType: 'document', mimeType: 'text/html', contentEncoding: null, encodedBytes: 150 * KB }),
      request({ resourceType: 'script', encodedBytes: 1200 * KB, cacheControl: null }),
      request({ resourceType: 'image', mimeType: 'image/jpeg', encodedBytes: 1500 * KB, contentEncoding: null }),
      request({ resourceType: 'image', mimeType: 'image/png', statusCode: 404, encodedBytes: 1 * KB }),
      request({ resourceType: 'script', statusCode: 503, encodedBytes: 1 * KB }),
      ...Array.from({ length: 100 }, (_, i) => request({ url: `https://cdn.example.net/${i}.css`, resourceType: 'stylesheet', encodedBytes: 2 * KB })),
    ];
    const checks = structureChecks({ metrics: { domElements: 3200 }, requests });
    for (const item of checks) {
      expect(item.status).toBe('fail');
      expect(['high', 'medium', 'low']).toContain(item.severity);
      expect(typeof item.observed).toBe('string');
      expect(item.fix).toMatch(/\.$/);
    }
    expect(byId(checks, 'text-compression')).toMatchObject({ severity: 'high' });
    expect(byId(checks, 'text-compression').observed).toMatch(/^1 text resource/);
    expect(byId(checks, 'large-images')).toMatchObject({ severity: 'high', observed: '1 image(s) larger than 200 KB' });
    expect(byId(checks, 'javascript-size').severity).toBe('high');
    expect(byId(checks, 'request-count').observed).toBe('107 requests');
    expect(byId(checks, 'dom-size')).toMatchObject({ severity: 'high', observed: '3,200 elements' });
    expect(byId(checks, 'redirects')).toMatchObject({ severity: 'medium', observed: '2 redirect(s), longest chain 2 hop(s)' });
    expect(byId(checks, 'failed-subresources')).toMatchObject({ severity: 'high', observed: '2 subresource(s) returned 4xx/5xx' });
    expect(byId(checks, 'cache-headers').items.length).toBeLessThanOrEqual(5);
  });

  it('reports not_measured instead of passing when nothing was recorded', () => {
    const checks = structureChecks({ metrics: { domElements: null }, requests: [] });
    expect(checks.every(c => c.status === 'not_measured' && c.severity === null && c.observed === null)).toBe(true);
    expect(analysePageLoad({ metrics: {}, requests: [] })).toMatchObject({ estimatedScore: null, failedChecks: 0 });
  });
});

describe('pageLoadService', () => {
  const task = {
    _id: 'task-1', serviceType: 'performance_testing', performanceProfile: 'pageload',
    executionSource: 'node', targetUrl: 'https://example.com/', executionLimit: 1,
  };
  const route = { _id: 'route-1', nodeId: 'node-1' };
  const ref = (n, contentType = 'image/jpeg') => ({
    artifactId: n.toString(16).padStart(32, '0'), contentType, sizeBytes: 2000, sha256: 'a'.repeat(64),
  });
  const payload = overrides => ({
    performanceProfile: 'pageload', success: true, statusCode: 200, bandwidthUsedMB: 1,
    executedAt: '2026-12-01T10:00:00.000Z',
    resultData: { pageLoad: {
      contractVersion: 1,
      finalUrl: 'https://example.com/home?utm_source=x&page=2#top',
      httpStatus: 200,
      injectionMethod: 'document_start',
      metrics: { ttfbMs: 120.4, fcpMs: 900, lcpMs: 1500, cls: 0.02, tbtApproxMs: null, domElements: 640,
        lcpElement: { tag: 'img', id: 'hero', className: 'x'.repeat(500) }, supported: { paint: true, longtask: false, bogus: true } },
      requests: [
        { url: 'https://example.com/home?q=secret', method: 'GET', statusCode: 200, resourceType: 'document', encodedBytes: 30000, viaTunnel: true },
        { url: 'https://cdn.example.net/app.js?v=123', method: 'GET', statusCode: 200, resourceType: 'script', encodedBytes: 90000, viaTunnel: false },
        { url: 'http://tracker.example.org/p', method: 'POST', blocked: true, reason: 'method' },
      ],
      totalRequests: 3, totalBytes: 120000, limitsHit: ['timeout', 'nonsense'], pageFinishedMs: 2100,
      device: { model: 'Pixel 8', androidVersion: '15', sdkInt: 35, webViewVersion: '131.0.6778.39', cpuCores: 8,
        ramClass: '4-8GB', networkType: 'wifi', widthCssPx: 412, heightCssPx: 915, devicePixelRatio: 2.625 },
      finalScreenshotArtifact: ref(1, 'image/png'),
      filmstrip: [{ ...ref(3), frameIndex: 1, timingMs: 500 }, { ...ref(2), frameIndex: 0, timingMs: 0 }],
      artifactError: null, error: null,
      ...overrides,
    } },
  });
  const verifyAll = async () => true;

  it('identifies page-load tasks and builds the bounded envelope block', () => {
    expect(isPageLoadTask(task)).toBe(true);
    expect(isPageLoadTask({ ...task, performanceProfile: 'network' })).toBe(false);
    expect(isPageLoadTask({ ...task, executionSource: 'cloud' })).toBe(false);
    expect(buildPageLoadRequest()).toEqual({
      contractVersion: 1, maxRequests: 300, maxBytes: 15 * 1024 * 1024, timeoutMs: 30000, captureFilmstrip: true,
    });
  });

  it('strips query values and fragments from stored URLs', () => {
    expect(stripUrlForStorage('https://a.example/p?token=abc&x=1#frag')).toBe('https://a.example/p?token=&x=');
    expect(stripUrlForStorage('https://user:pw@a.example/')).toBeNull();
  });

  it('stores validated, bounded data and keeps unsupported metrics null', async () => {
    const verified = [];
    const stored = await validatePageLoadResult(task, route, payload(), {
      verifyScreenshotArtifact: async (reference, expected) => { verified.push(expected.role); return true; },
    });
    expect(verified).toEqual(['final', 'frame', 'frame']);
    expect(stored.finalUrl).toBe('https://example.com/home?utm_source=&page=');
    expect(stored.metrics).toMatchObject({ ttfbMs: 120, fcpMs: 900, lcpMs: 1500, cls: 0.02, tbtApproxMs: null,
      domContentLoadedMs: null, loadMs: null, domElements: 640 });
    expect(stored.metrics.lcpElement.className).toHaveLength(120);
    expect(stored.metrics.supported).toEqual({ paint: true, longtask: false });
    expect(stored.requests[0].url).toBe('https://example.com/home?q=');
    expect(stored.requests[2]).toMatchObject({ blocked: true, reason: 'method', resourceType: null });
    expect(stored.limitsHit).toEqual(['timeout']);
    expect(stored.filmstrip.map(f => f.frameIndex)).toEqual([0, 1]);
    expect(stored.resourceSummary).toMatchObject({
      recordedRequests: 3, blockedRequests: 1, thirdPartyRequests: 1, tunnelRequests: 1, directRequests: 1, transferredBytes: 120000,
    });
    expect(stored.device).toMatchObject({ model: 'Pixel 8', devicePixelRatio: 2.63, networkType: 'wifi' });
  });

  it('rejects out-of-range metrics, mismatched status, unregistered artifacts and screenshots on failure', async () => {
    await expect(validatePageLoadResult(task, route, payload({ metrics: { lcpMs: -5 } }), { verifyScreenshotArtifact: verifyAll }))
      .rejects.toThrow(/LCP/);
    await expect(validatePageLoadResult(task, route, payload({ httpStatus: 404 }), { verifyScreenshotArtifact: verifyAll }))
      .rejects.toThrow(/status/);
    await expect(validatePageLoadResult(task, route, payload(), { verifyScreenshotArtifact: async () => false }))
      .rejects.toThrow(/not registered/);
    await expect(validatePageLoadResult(task, route, payload({
      filmstrip: [{ ...ref(2), frameIndex: 0 }, { ...ref(3), frameIndex: 0 }],
    }), { verifyScreenshotArtifact: verifyAll })).rejects.toThrow(/frame/);
    await expect(validatePageLoadResult(task, route, payload({ finalUrl: 'https://example.com/?access_token=1' }),
      { verifyScreenshotArtifact: verifyAll })).rejects.toThrow(/credential/);
    const failed = payload({ httpStatus: 0 });
    failed.success = false;
    failed.statusCode = 0;
    await expect(validatePageLoadResult(task, route, failed, { verifyScreenshotArtifact: verifyAll }))
      .rejects.toThrow(/must not reference screenshots/);
    const underReported = payload();
    underReported.bandwidthUsedMB = 0.01;
    await expect(validatePageLoadResult(task, route, underReported, { verifyScreenshotArtifact: verifyAll }))
      .rejects.toThrow(/bandwidth/);
  });

  it('summarises resources server-side', () => {
    const summary = summariseResources([
      { url: 'https://example.com/a.js', resourceType: 'script', encodedBytes: 100, viaTunnel: true },
      { url: 'https://cdn.other.net/b.js', resourceType: 'script', encodedBytes: 50, viaTunnel: false },
    ], 'https://example.com/');
    expect(summary.byType.script).toEqual({ count: 2, bytes: 150 });
    expect(summary.thirdPartyRequests).toBe(1);
  });

  it('export sections print only measured values and label the score as an estimate', async () => {
    const stored = await validatePageLoadResult(task, route, payload(), { verifyScreenshotArtifact: verifyAll });
    const sections = buildPageLoadReportSections(stored, analysePageLoad(stored));
    expect(sections.map(s => s.title)).toEqual(['Estimated score and metrics', 'Findings', 'Page size', 'Evidence']);
    const rows = Object.fromEntries(sections[0].rows);
    expect(rows['Estimated performance score']).toMatch(/^\d+ \/ 100 \(estimate/);
    expect(rows['Total Blocking Time (approx.)']).toBe('Not measured');
    expect(rows['DOMContentLoaded']).toBe('Not measured');
    expect(Object.fromEntries(sections[3].rows).Device).toBe('Pixel 8');
  });
});
