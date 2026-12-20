// Analysis of a real-device page-load result (TaskResult.pageLoad).
//
// estimatePerformanceScore reproduces Lighthouse's metric scoring: each metric maps to a
// 0..1 score through a log-normal curve defined by a p10 and a median control point, and
// the category score is the weighted mean. Curves and weights are Lighthouse 10+ mobile:
//   https://developer.chrome.com/docs/lighthouse/performance/performance-scoring
//   https://github.com/GoogleChrome/lighthouse/blob/main/core/lib/statistics.js
// Speed Index (weight 10) is not measured on the device, so the remaining weights
// (FCP 10, LCP 25, TBT 30, CLS 25 = 90) are re-normalised. TBT is approximated from
// Long Tasks observed in the WebView. The result is labelled as an estimate.

export const SCORING_REFERENCE = 'https://developer.chrome.com/docs/lighthouse/performance/performance-scoring';

export const MOBILE_CURVES = Object.freeze({
  fcp: { key: 'fcpMs', p10: 1800, median: 3000, weight: 10, label: 'First Contentful Paint' },
  lcp: { key: 'lcpMs', p10: 2500, median: 4000, weight: 25, label: 'Largest Contentful Paint' },
  tbt: { key: 'tbtApproxMs', p10: 200, median: 600, weight: 30, label: 'Total Blocking Time (approx.)' },
  cls: { key: 'cls', p10: 0.1, median: 0.25, weight: 25, label: 'Cumulative Layout Shift' },
});

// Abramowitz & Stegun 7.1.26, as used by Lighthouse's statistics.js.
const erf = x => {
  const sign = Math.sign(x);
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - y * Math.exp(-ax * ax));
};

/** Lighthouse getLogNormalScore: value at p10 scores 0.9, at the median 0.5. */
export const logNormalScore = ({ p10, median }, value) => {
  if (value <= 0) return 1;
  const INVERSE_ERFC_ONE_FIFTH = 0.9061938024368232;
  const standardizedX = Math.log(value / median) * INVERSE_ERFC_ONE_FIFTH / -Math.log(p10 / median);
  const score = (1 - erf(standardizedX)) / 2;
  if (value <= p10) return Math.max(0.9, Math.min(1, score));
  if (value <= median) return Math.max(0.5, Math.min(0.89999999999999, score));
  return Math.max(0, Math.min(0.49999999999999, score));
};

const measured = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Returns null when FCP or LCP is missing: without both paint metrics the estimate would
 * mostly reflect TBT/CLS and could not be compared with a Lighthouse score.
 */
export const estimatePerformanceScore = metrics => {
  if (!metrics || !measured(metrics.fcpMs) || !measured(metrics.lcpMs)) return null;
  const parts = {};
  let weighted = 0;
  let totalWeight = 0;
  const excluded = ['speedIndex'];
  for (const [id, curve] of Object.entries(MOBILE_CURVES)) {
    const value = metrics[curve.key];
    if (!measured(value)) { excluded.push(id); parts[id] = { value: null, score: null, weight: 0 }; continue; }
    const score = logNormalScore(curve, value);
    parts[id] = { value, score: Math.round(score * 100) / 100, weight: curve.weight };
    weighted += score * curve.weight;
    totalWeight += curve.weight;
  }
  return {
    score: Math.round(weighted / totalWeight * 100),
    estimated: true,
    method: 'lighthouse-mobile-log-normal',
    weightsRenormalisedOver: totalWeight,
    metrics: Object.fromEntries(Object.entries(parts).map(([id, part]) => [id, {
      ...part,
      normalisedWeight: totalWeight ? Math.round(part.weight / totalWeight * 1000) / 1000 : 0,
    }])),
    excluded,
    reference: SCORING_REFERENCE,
  };
};

const STATIC_TYPES = new Set(['script', 'stylesheet', 'image', 'font', 'media']);
const TEXT_TYPES = new Set(['document', 'script', 'stylesheet', 'json', 'text']);
const TEXT_MIME = /^(text\/|application\/(javascript|x-javascript|json|ld\+json|xml|manifest\+json)|image\/svg\+xml)/i;
const COMPRESSED = /\b(gzip|br|zstd|deflate)\b/i;
const KB = 1024;

const maxAgeSeconds = cacheControl => {
  if (!cacheControl) return null;
  if (/\b(no-store|no-cache)\b/i.test(cacheControl)) return 0;
  const match = /\b(?:s-)?max-age\s*=\s*(\d+)/i.exec(cacheControl);
  return match ? Number(match[1]) : null;
};

const formatBytes = bytes => (bytes >= 1024 * 1024
  ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  : `${Math.round(bytes / KB)} KB`);

const topItems = (list, limit = 5) => list
  .sort((a, b) => (b.encodedBytes ?? 0) - (a.encodedBytes ?? 0))
  .slice(0, limit)
  .map(request => ({ url: request.url, bytes: request.encodedBytes ?? null, statusCode: request.statusCode ?? null }));

const check = (id, title, failed, severity, observed, threshold, fix, items = []) => ({
  id, title, status: failed ? 'fail' : 'pass', severity: failed ? severity : null, observed, threshold,
  fix, ...(failed && items.length ? { items } : {}),
});

/**
 * Structural checks over the recorded request log and DOM size. Each check reports
 * status (pass | fail | not_measured), severity (when failing), the observed value,
 * the threshold, and a one-sentence fix.
 */
export const structureChecks = pageLoad => {
  const requests = Array.isArray(pageLoad?.requests) ? pageLoad.requests.filter(r => r && !r.blocked) : [];
  const checks = [];
  const noRequests = requests.length === 0;
  const notMeasured = (id, title, threshold, fix) => ({ id, title, status: 'not_measured', severity: null, observed: null, threshold, fix });

  // 1. Caching headers on static assets.
  const statics = requests.filter(r => STATIC_TYPES.has(r.resourceType) && r.statusCode === 200);
  const uncached = statics.filter(r => { const age = maxAgeSeconds(r.cacheControl); return age === null || age < 3600; });
  checks.push(statics.length === 0
    ? notMeasured('cache-headers', 'Static assets have cache headers', 'max-age >= 1 hour',
      'Serve static assets with a long Cache-Control max-age and fingerprinted file names.')
    : check('cache-headers', 'Static assets have cache headers', uncached.length > 0,
      uncached.length / statics.length > 0.5 ? 'medium' : 'low',
      `${uncached.length} of ${statics.length} static assets without a cache lifetime of at least 1 hour`,
      'max-age >= 1 hour',
      'Serve static assets with a long Cache-Control max-age (for example 1 year with fingerprinted file names).',
      topItems(uncached)));

  // 2. Text compression.
  const text = requests.filter(r => (TEXT_TYPES.has(r.resourceType) || TEXT_MIME.test(r.mimeType || '')) &&
    r.statusCode === 200 && (r.encodedBytes ?? 0) > 1400);
  const uncompressed = text.filter(r => !COMPRESSED.test(r.contentEncoding || ''));
  const uncompressedBytes = uncompressed.reduce((sum, r) => sum + (r.encodedBytes ?? 0), 0);
  checks.push(text.length === 0
    ? notMeasured('text-compression', 'Text resources are compressed', 'gzip, br or zstd',
      'Enable gzip or Brotli compression for HTML, CSS, JavaScript and JSON responses.')
    : check('text-compression', 'Text resources are compressed', uncompressed.length > 0,
      uncompressedBytes > 100 * KB ? 'high' : 'medium',
      `${uncompressed.length} text resource(s) sent without gzip/br (${formatBytes(uncompressedBytes)})`,
      'gzip, br or zstd',
      'Enable gzip or Brotli compression for HTML, CSS, JavaScript and JSON responses on the server or CDN.',
      topItems(uncompressed)));

  // 3. Large images.
  const images = requests.filter(r => r.resourceType === 'image');
  const largeImages = images.filter(r => (r.encodedBytes ?? 0) > 200 * KB);
  checks.push(images.length === 0
    ? notMeasured('large-images', 'Images are under 200 KB', '200 KB per image',
      'Resize images to their displayed size and serve WebP or AVIF.')
    : check('large-images', 'Images are under 200 KB', largeImages.length > 0,
      largeImages.some(r => r.encodedBytes > 1024 * KB) ? 'high' : 'medium',
      `${largeImages.length} image(s) larger than 200 KB`,
      '200 KB per image',
      'Resize images to their displayed size, serve WebP or AVIF, and lazy-load images below the fold.',
      topItems(largeImages)));

  // 4. JavaScript payload.
  const scripts = requests.filter(r => r.resourceType === 'script');
  const scriptBytes = scripts.reduce((sum, r) => sum + (r.encodedBytes ?? 0), 0);
  checks.push(noRequests
    ? notMeasured('javascript-size', 'JavaScript under 1 MB', '1 MB total',
      'Split bundles by route, remove unused code and defer non-critical scripts.')
    : check('javascript-size', 'JavaScript under 1 MB', scriptBytes > 1024 * KB, 'high',
      `${formatBytes(scriptBytes)} of JavaScript across ${scripts.length} file(s)`,
      '1 MB total',
      'Split bundles by route, remove unused dependencies and defer non-critical scripts.',
      topItems(scripts)));

  // 5. Request count.
  checks.push(noRequests
    ? notMeasured('request-count', 'Fewer than 100 requests', '100 requests',
      'Bundle small files, inline critical assets and remove unused third-party tags.')
    : check('request-count', 'Fewer than 100 requests', requests.length > 100,
      requests.length > 200 ? 'high' : 'medium',
      `${requests.length} requests`,
      '100 requests',
      'Combine small assets, remove unused third-party tags and lazy-load content below the fold.'));

  // 6. DOM size.
  const domElements = pageLoad?.metrics?.domElements;
  checks.push(typeof domElements !== 'number'
    ? notMeasured('dom-size', 'DOM has at most 1,500 elements', '1,500 elements',
      'Reduce nesting and render long lists incrementally.')
    : check('dom-size', 'DOM has at most 1,500 elements', domElements > 1500,
      domElements > 3000 ? 'high' : 'medium',
      `${domElements.toLocaleString('en-US')} elements`,
      '1,500 elements',
      'Reduce wrapper elements and render long lists or hidden content only when needed.'));

  // 7. Redirect chains (consecutive redirect hops before a final response).
  const allRecords = Array.isArray(pageLoad?.requests) ? pageLoad.requests.filter(r => r && !r.blocked) : [];
  let run = 0;
  let longestChain = 0;
  let redirects = 0;
  for (const record of allRecords) {
    if (record.resourceType === 'redirect') { run += 1; redirects += 1; longestChain = Math.max(longestChain, run); }
    else run = 0;
  }
  checks.push(noRequests
    ? notMeasured('redirects', 'No redirect chains', '0 chained redirects',
      'Link directly to final URLs.')
    : check('redirects', 'No redirect chains', longestChain >= 2 || redirects > 0,
      longestChain >= 2 ? 'medium' : 'low',
      `${redirects} redirect(s), longest chain ${longestChain} hop(s)`,
      '0 chained redirects',
      'Link directly to the final URL and update canonical links so the browser does not follow redirects.',
      allRecords.filter(r => r.resourceType === 'redirect').slice(0, 5)
        .map(r => ({ url: r.url, bytes: null, statusCode: r.statusCode ?? null }))));

  // 8. Failed subresources (the main document's status is reported separately).
  const failures = requests.filter(r => r.resourceType !== 'document' && r.resourceType !== 'redirect' &&
    Number.isInteger(r.statusCode) && r.statusCode >= 400);
  checks.push(noRequests
    ? notMeasured('failed-subresources', 'No failed subresources', '0 responses with 4xx/5xx',
      'Fix or remove references to missing or failing resources.')
    : check('failed-subresources', 'No failed subresources', failures.length > 0,
      failures.some(r => r.statusCode >= 500) ? 'high' : 'medium',
      `${failures.length} subresource(s) returned 4xx/5xx`,
      '0 responses with 4xx/5xx',
      'Fix or remove references to missing or failing resources so the browser does not waste requests on them.',
      topItems(failures)));

  return checks;
};

export const analysePageLoad = pageLoad => {
  if (!pageLoad) return null;
  const checks = structureChecks(pageLoad);
  return {
    estimatedScore: estimatePerformanceScore(pageLoad.metrics),
    checks,
    failedChecks: checks.filter(item => item.status === 'fail').length,
  };
};
