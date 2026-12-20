import * as cheerio from 'cheerio';
import { validatePublicDataFetchTarget } from './publicDataFetchService.js';

export const BROWSER_PAGE_INSPECT = 'BROWSER_PAGE_INSPECT';
export const BROWSER_PAGE_INSPECT_VERSION = 1;
// Controlled Android WebView renderer intercepts all navigation, subresource,
// and service-worker requests through pinned public TUN sockets. Keep the env
// toggle as explicit deployment control.
export const BROWSER_PAGE_INSPECT_EXECUTION_READY = true;
export const isBrowserPageInspectAvailable = featureEnabled =>
  featureEnabled === true && BROWSER_PAGE_INSPECT_EXECUTION_READY;
export const BROWSER_PAGE_INSPECT_MAX_TEXT_BYTES = 32 * 1024;
export const BROWSER_PAGE_INSPECT_MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;
export const BROWSER_PAGE_INSPECT_MAX_RESOURCES = 64;
export const BROWSER_PAGE_INSPECT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
export const BROWSER_PAGE_INSPECT_DEFAULTS = Object.freeze({
  viewport: Object.freeze({ width: 1365, height: 768, deviceScaleFactor: 1 }),
  pageLoadTimeoutMs: 15000,
  maxTextBytes: BROWSER_PAGE_INSPECT_MAX_TEXT_BYTES,
  captureScreenshot: true,
});
export const SUPPORTED_BROWSER_VIEWPORTS = Object.freeze([
  Object.freeze({ id: 'mobile_compact', label: 'Compact Mobile (Android WebView)', width: 360, height: 800, deviceScaleFactor: 2 }),
  Object.freeze({ id: 'mobile_standard', label: 'Mobile Phone (Android WebView)', width: 390, height: 844, deviceScaleFactor: 2 }),
  Object.freeze({ id: 'tablet_portrait', label: 'Tablet Portrait (Android WebView)', width: 768, height: 1024, deviceScaleFactor: 2 }),
  Object.freeze({ id: 'laptop_hd', label: 'Laptop (1365x768)', width: 1365, height: 768, deviceScaleFactor: 1 }),
  Object.freeze({ id: 'desktop_fhd', label: 'Desktop Full HD (1920x1080)', width: 1920, height: 1080, deviceScaleFactor: 1 }),
]);
export const getBrowserInspectCapabilities = () => ({
  engine: 'Android WebView (TUN-pinned, JS disabled)',
  scriptPolicy: 'disabled-no-client-script',
  supportedViewports: SUPPORTED_BROWSER_VIEWPORTS,
  bounds: { minWidth: 320, maxWidth: 1920, minHeight: 320, maxHeight: 2160, allowedDprs: [1, 1.5, 2] },
  lighthouseSupported: false,
  coreWebVitalsSupported: false,
});

const reject = (message, code = 'INVALID_BROWSER_PAGE_INSPECT') =>
  Object.assign(new Error(message), { code });
const submissionFields = new Set([
  'targetUrl', 'targetUrls', 'serviceType', 'targetRegion', 'targetRegions',
  'executionLimit', 'browserPageInspect', 'executionMode', 'executionSource', 'externalProvider',
  'allocationStrategy', 'distributionMode', 'objective', 'maxCreditBudget',
  'timeoutMs', 'repeatIntervalMs',
]);
const optionsFields = new Set([
  'contractVersion', 'viewport', 'pageLoadTimeoutMs', 'maxTextBytes', 'captureScreenshot', 'runAccessibilityAudit',
]);
const viewportFields = new Set(['width', 'height', 'deviceScaleFactor']);
const payloadFields = new Set([
  'contractVersion', 'serviceType', 'taskId', 'routingSessionId', 'nodeId', 'executedAt',
  'success', 'successRate', 'statusCode', 'latencyMs', 'bandwidthUsedMB',
  'uploadBandwidthMB', 'packetLoss', 'targetRegion', 'resultData',
]);
const resultFields = new Set([
  'schemaVersion', 'finalUrl', 'httpStatus', 'pageTitle', 'viewport', 'textContent',
  'textSizeBytes', 'screenshotArtifact', 'resourceCount', 'blockedResourceCount',
  'transferredBytes', 'ttfbMs', 'pageLoadTimeMs', 'totalTimeMs', 'pageInspection',
  'accessibilityAudit', 'error',
]);

const safeTrim = (v, max = 500) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);

const safeHttpResolve = (raw, baseUrl) => {
  try {
    const u = new URL(String(raw || '').trim(), baseUrl);
    return ['http:', 'https:'].includes(u.protocol) ? u.toString().slice(0, 1024) : null;
  } catch {
    return null;
  }
};

/**
 * Extracts structured, normalized Page Inspection intelligence cleanly on the backend
 * from bounded WebView capture telemetry (never persisting executable HTML in TaskResult).
 */
export const extractStructuredPageInspection = ({
  rawInspection = null,
  finalUrl = '',
  httpStatus = 0,
  pageTitle = '',
  textContent = '',
  viewport = null,
  resourceCount = 0,
  blockedResourceCount = 0,
  transferredBytes = 0,
  ttfbMs = 0,
  pageLoadTimeMs = 0,
  totalTimeMs = 0,
  executedAt = new Date(),
  targetRegion = '',
  nodeId = null,
} = {}) => {
  const src = rawInspection && typeof rawInspection === 'object' && !Array.isArray(rawInspection) ? rawInspection : {};
  // Allow already-normalized v2 structure if passed through safely
  if (src.overview && src.content && src.structure && src.seo && src.technical) {
    return src;
  }

  let baseParsed = null;
  try { baseParsed = new URL(finalUrl); } catch { baseParsed = null; }
  const html = typeof src.htmlSnapshot === 'string' ? src.htmlSnapshot.slice(0, 262144) : '';
  const contentType = safeTrim(src.contentType || (html ? 'text/html' : 'text/plain'), 140);
  const responseHeaders = (src.responseHeaders && typeof src.responseHeaders === 'object' && !Array.isArray(src.responseHeaders))
    ? Object.fromEntries(Object.entries(src.responseHeaders).slice(0, 16).map(([k, v]) => [String(k).toLowerCase().slice(0, 60), safeTrim(v, 300)]))
    : {};
  const redirectHistory = Array.isArray(src.redirectHistory) ? src.redirectHistory.slice(0, 6) : [];
  const blockedResources = Array.isArray(src.blockedResources) ? src.blockedResources.slice(0, 32).map(x => safeTrim(x, 220)) : [];
  const resources = Array.isArray(src.resources)
    ? src.resources.slice(0, 32).map(r => ({
        url: safeTrim(r?.url, 220),
        contentType: safeTrim(r?.contentType, 80),
        statusCode: Number.isInteger(r?.statusCode) ? r.statusCode : null,
        sizeBytes: Number.isFinite(Number(r?.sizeBytes)) ? Number(r.sizeBytes) : null,
        blocked: Boolean(r?.blocked),
        failed: Boolean(r?.failed),
        reason: safeTrim(r?.reason, 180) || null,
      })).filter(r => r.url)
    : [];
  const browserErrors = Array.isArray(src.browserErrors)
    ? src.browserErrors.slice(0, 24).map(e => ({
        source: safeTrim(e?.source || 'browser', 40),
        message: safeTrim(e?.message, 280),
        url: safeTrim(e?.url, 220),
      })).filter(e => e.message)
    : [];
  const layoutMetrics = (src.layoutMetrics && typeof src.layoutMetrics === 'object' && !Array.isArray(src.layoutMetrics))
    ? {
        viewportWidth: Number(src.layoutMetrics.viewportWidth) || viewport?.width || null,
        viewportHeight: Number(src.layoutMetrics.viewportHeight) || viewport?.height || null,
        deviceScaleFactor: Number(src.layoutMetrics.deviceScaleFactor) || viewport?.deviceScaleFactor || 1,
        contentWidthPx: Number(src.layoutMetrics.contentWidthPx) || null,
        contentHeightPx: Number(src.layoutMetrics.contentHeightPx) || null,
        horizontalOverflowDetected: typeof src.layoutMetrics.horizontalOverflowDetected === 'boolean'
          ? src.layoutMetrics.horizontalOverflowDetected
          : null,
        horizontalOverflowPx: Number.isFinite(Number(src.layoutMetrics.horizontalOverflowPx))
          ? Math.max(0, Number(src.layoutMetrics.horizontalOverflowPx))
          : null,
        brokenImagesCount: Number.isFinite(Number(src.layoutMetrics.brokenImagesCount))
          ? Math.max(0, Number(src.layoutMetrics.brokenImagesCount))
          : 0,
      }
    : null;
  const timingBreakdown = (src.timingBreakdown && typeof src.timingBreakdown === 'object' && !Array.isArray(src.timingBreakdown))
    ? {
        tcpConnectMs: Number.isFinite(Number(src.timingBreakdown.tcpConnectMs)) ? Number(src.timingBreakdown.tcpConnectMs) : null,
        tlsHandshakeMs: Number.isFinite(Number(src.timingBreakdown.tlsHandshakeMs)) ? Number(src.timingBreakdown.tlsHandshakeMs) : null,
        ttfbMs: Number.isFinite(Number(src.timingBreakdown.ttfbMs)) ? Number(src.timingBreakdown.ttfbMs) : ttfbMs,
        pageLoadTimeMs: Number.isFinite(Number(src.timingBreakdown.pageLoadTimeMs)) ? Number(src.timingBreakdown.pageLoadTimeMs) : pageLoadTimeMs,
      }
    : null;

  const headings = [];
  const paragraphs = [];
  const lists = [];
  const tables = [];
  const images = [];
  const navLinks = [];
  const sections = [];
  const internalLinks = [];
  const externalLinks = [];
  const openGraph = {};
  const twitterCard = {};
  const structuredData = [];
  let metaDescription = '';
  let canonicalUrl = '';
  let robotsMeta = '';
  let language = '';
  let hasScriptsInHtml = false;

  let metaViewport = '';
  if (html && html.includes('<')) {
    const $ = cheerio.load(html);
    language = safeTrim($('html').attr('lang'), 32);
    metaViewport = safeTrim($('meta[name="viewport"]').attr('content'), 160);
    hasScriptsInHtml = $('script[src], script').length > 0;
    metaDescription = safeTrim($('meta[name="description"]').attr('content'), 500);
    canonicalUrl = safeHttpResolve($('link[rel="canonical"]').attr('href'), finalUrl) || '';
    robotsMeta = safeTrim($('meta[name="robots"]').attr('content'), 160);

    $('meta[property^="og:"]').each((_, el) => {
      const prop = safeTrim($(el).attr('property'), 60);
      const val = safeTrim($(el).attr('content'), 300);
      if (prop && val && Object.keys(openGraph).length < 15) openGraph[prop] = val;
    });
    $('meta[name^="twitter:"]').each((_, el) => {
      const name = safeTrim($(el).attr('name'), 60);
      const val = safeTrim($(el).attr('content'), 300);
      if (name && val && Object.keys(twitterCard).length < 12) twitterCard[name] = val;
    });
    $('script[type="application/ld+json"]').each((_, el) => {
      if (structuredData.length >= 5) return;
      try {
        const parsed = JSON.parse($(el).text().trim());
        const typeVal = Array.isArray(parsed) ? parsed[0]?.['@type'] : parsed?.['@type'];
        structuredData.push({
          type: safeTrim(Array.isArray(typeVal) ? typeVal.join(', ') : (typeVal || 'JSON-LD'), 80),
          summary: safeTrim(JSON.stringify(parsed), 280),
        });
      } catch {
        // Ignore unparseable page JSON-LD safely
      }
    });

    // Remove non-readable elements for content extraction
    $('script, style, noscript, svg, template').remove();

    let currentHeading = pageTitle || 'Main Content';
    $('h1, h2, h3, h4, p').each((_, el) => {
      const tag = el.tagName?.toLowerCase() || '';
      const text = safeTrim($(el).text(), 900);
      if (!text) return;
      if (/^h[1-4]$/.test(tag)) {
        if (headings.length < 60) headings.push({ level: tag, text: text.slice(0, 240) });
        currentHeading = text.slice(0, 160);
      } else if (tag === 'p' && paragraphs.length < 80 && text.length >= 10) {
        paragraphs.push({ headingRef: currentHeading, text });
      }
    });

    $('ul, ol').each((_, el) => {
      if (lists.length >= 20) return;
      const ordered = el.tagName?.toLowerCase() === 'ol';
      const items = [];
      $(el).find('> li').slice(0, 25).each((__, li) => {
        const t = safeTrim($(li).text(), 300);
        if (t) items.push(t);
      });
      if (items.length > 0) lists.push({ ordered, items });
    });

    $('table').each((_, tbl) => {
      if (tables.length >= 12) return;
      const caption = safeTrim($(tbl).find('caption').first().text(), 160);
      const headersRow = [];
      $(tbl).find('thead th, tr:first-child th').each((__, th) => {
        headersRow.push(safeTrim($(th).text(), 120));
      });
      const rows = [];
      $(tbl).find('tbody tr, tr').slice(0, 30).each((__, tr) => {
        const cells = [];
        $(tr).find('td').each((___, td) => cells.push(safeTrim($(td).text(), 180)));
        if (cells.length > 0) rows.push(cells);
      });
      if (headersRow.length > 0 || rows.length > 0) tables.push({ caption, headers: headersRow, rows });
    });

    $('img').each((_, img) => {
      if (images.length >= 40) return;
      const resolvedSrc = safeHttpResolve($(img).attr('src') || $(img).attr('data-src'), finalUrl);
      if (!resolvedSrc) return;
      images.push({
        src: resolvedSrc,
        alt: safeTrim($(img).attr('alt'), 200),
        width: safeTrim($(img).attr('width'), 16) || null,
        height: safeTrim($(img).attr('height'), 16) || null,
      });
    });

    const seenNav = new Set();
    $('header a[href], nav a[href]').each((_, a) => {
      if (navLinks.length >= 40) return;
      const href = safeHttpResolve($(a).attr('href'), finalUrl);
      if (!href || seenNav.has(href)) return;
      seenNav.add(href);
      let isInternal = false;
      try { isInternal = baseParsed ? new URL(href).hostname === baseParsed.hostname : false; } catch { isInternal = false; }
      navLinks.push({ label: safeTrim($(a).text(), 100) || href, url: href, internal: isInternal });
    });

    $('main, article, section, header, footer, aside').each((_, sec) => {
      if (sections.length >= 25) return;
      const tag = sec.tagName?.toLowerCase() || 'section';
      const heading = safeTrim($(sec).find('h1, h2, h3').first().text(), 140) || tag.toUpperCase();
      const words = safeTrim($(sec).text(), 4000).split(/\s+/).filter(Boolean).length;
      if (words >= 3) sections.push({ tag, heading, wordCount: words });
    });

    const seenLinks = new Set();
    $('a[href]').each((_, a) => {
      const href = safeHttpResolve($(a).attr('href'), finalUrl);
      if (!href || seenLinks.has(href)) return;
      seenLinks.add(href);
      const label = safeTrim($(a).text(), 140) || href;
      let isInternal = false;
      try { isInternal = baseParsed ? new URL(href).hostname === baseParsed.hostname : false; } catch { isInternal = false; }
      if (isInternal) {
        if (internalLinks.length < 60) internalLinks.push({ label, url: href });
      } else if (externalLinks.length < 60) {
        externalLinks.push({ label, url: href });
      }
    });
  } else if (textContent) {
    String(textContent).split(/\n{2,}/).slice(0, 60).forEach((para) => {
      const clean = safeTrim(para, 900);
      if (clean) paragraphs.push({ headingRef: pageTitle || 'Extracted Text', text: clean });
    });
  }

  const plainWords = safeTrim(textContent, 32768).split(/\s+/).filter(Boolean).length;
  const h1Count = headings.filter(h => h.level === 'h1').length;
  const h2Count = headings.filter(h => h.level === 'h2').length;
  const h3Count = headings.filter(h => h.level === 'h3').length;
  const missingAltImagesCount = images.filter(img => !img.alt).length;

  const seoIssues = [];
  const seoRecommendations = [];
  if (!pageTitle) {
    seoIssues.push('Missing <title> tag.');
    seoRecommendations.push('Add a descriptive <title> between 30 and 60 characters.');
  } else if (pageTitle.length > 65) {
    seoIssues.push(`Page title is ${pageTitle.length} chars (may truncate in search snippets > 65 chars).`);
  }
  if (!metaDescription) {
    seoIssues.push('Missing meta description.');
    seoRecommendations.push('Add a <meta name="description"> summary between 120 and 160 characters.');
  }
  if (!canonicalUrl) {
    seoIssues.push('No canonical link tag detected.');
    seoRecommendations.push('Declare <link rel="canonical" href="..."> to clarify duplicate URLs.');
  }
  if (h1Count === 0) {
    seoIssues.push('No <h1> primary heading detected in static DOM.');
  } else if (h1Count > 1) {
    seoIssues.push(`Multiple <h1> tags detected (${h1Count}).`);
  }
  if (missingAltImagesCount > 0) {
    seoIssues.push(`${missingAltImagesCount} image(s) missing descriptive alt text.`);
    seoRecommendations.push('Add meaningful alt attributes on content images for accessibility & SEO.');
  }
  if (Object.keys(openGraph).length === 0) {
    seoRecommendations.push('Consider adding Open Graph (og:title, og:description, og:image) metadata for link previews.');
  }

  const technicalWarnings = [];
  if (blockedResourceCount > 0) {
    technicalWarnings.push(`${blockedResourceCount} cross-origin or restricted subresource(s) were blocked by NetShare's read-only origin sandbox.`);
  }
  technicalWarnings.push('JavaScript execution is intentionally disabled (scriptPolicy: disabled-no-client-script) for safety; dynamic CSR-only DOM changes do not execute.');
  if (hasScriptsInHtml && plainWords < 40) {
    technicalWarnings.push('Low static word count with embedded scripts suggests client-side SPA hydration; visible screenshot/text only reflects initial static HTML.');
  }

  // Deterministic Visual & Layout Diagnostics grounded in observed telemetry only
  const visualFindings = [];
  const failedResources = resources.filter(r => r.failed);
  const brokenImages = failedResources.filter(r =>
    String(r.contentType || '').startsWith('image/') || /\.(?:png|jpe?g|webp|gif|svg)(?:$|\?)/i.test(r.url)
  );
  const brokenImagesCount = Math.max(brokenImages.length, Number(layoutMetrics?.brokenImagesCount || 0));
  if (layoutMetrics?.horizontalOverflowDetected) {
    visualFindings.push({
      id: 'horizontal_overflow',
      category: 'layout',
      severity: 'warning',
      title: `Horizontal overflow detected (+${layoutMetrics.horizontalOverflowPx}px wider than ${layoutMetrics.viewportWidth}px viewport)`,
      detail: `Rendered content width measured ${layoutMetrics.contentWidthPx}px inside a ${layoutMetrics.viewportWidth}px viewport.`,
      recommendation: 'Add responsive wrapping (max-width: 100%, overflow-x controls, or flexible grids) for narrow screens.',
    });
  }
  if (viewport?.width && viewport.width <= 600 && html && !metaViewport) {
    visualFindings.push({
      id: 'missing_viewport_meta',
      category: 'mobile_readability',
      severity: 'warning',
      title: 'Missing mobile <meta name="viewport"> tag',
      detail: 'Inspected mobile viewport without a declared responsive viewport meta tag; text and layouts may shrink or require horizontal scrolling.',
      recommendation: 'Include <meta name="viewport" content="width=device-width, initial-scale=1"> in the document <head>.',
    });
  }
  if (brokenImagesCount > 0) {
    visualFindings.push({
      id: 'broken_images',
      category: 'media',
      severity: 'warning',
      title: `${brokenImagesCount} same-origin image resource(s) failed to load`,
      detail: brokenImages.length > 0
        ? brokenImages.slice(0, 3).map(i => `${i.url} (HTTP ${i.statusCode || 'err'})`).join('; ')
        : 'Rendered WebView reported image elements with naturalWidth = 0.',
      recommendation: 'Verify image asset paths, HTTP status codes, and CDN origin configuration.',
    });
  } else if (failedResources.length > 0) {
    visualFindings.push({
      id: 'failed_resources',
      category: 'resources',
      severity: 'warning',
      title: `${failedResources.length} same-origin resource request(s) failed`,
      detail: failedResources.slice(0, 3).map(r => `${r.url} (${r.statusCode || r.reason || 'failed'})`).join('; '),
      recommendation: 'Fix failing asset responses to ensure styles and content render reliably.',
    });
  }
  if (blockedResourceCount > 0) {
    visualFindings.push({
      id: 'blocked_cross_origin',
      category: 'sandbox_scope',
      severity: 'info',
      title: `${blockedResourceCount} cross-origin resource(s) blocked by inspection sandbox`,
      detail: 'External CDNs or third-party scripts/styles are blocked for safety; visual layout may appear unstyled compared to unrestricted browsers.',
      recommendation: 'Account for blocked third-party stylesheets or fonts when interpreting screenshots.',
    });
  }
  if (browserErrors.length > 0) {
    visualFindings.push({
      id: 'browser_errors',
      category: 'runtime_errors',
      severity: browserErrors.some(e => e.source === 'http' || e.source === 'webview_error') ? 'critical' : 'warning',
      title: `${browserErrors.length} browser or network error(s) observed during page load`,
      detail: browserErrors.slice(0, 3).map(e => `${e.source}: ${e.message}`).join(' | '),
      recommendation: 'Inspect reported console/HTTP errors in the Technical Diagnostics panel.',
    });
  }
  if (hasScriptsInHtml && plainWords < 40) {
    visualFindings.push({
      id: 'js_required_content',
      category: 'rendering',
      severity: 'info',
      title: 'Minimal static content (likely client-side JavaScript app)',
      detail: 'With client JavaScript disabled for safe inspection, dynamically hydrated sections do not populate.',
      recommendation: 'Serve critical landing copy via SSR/static HTML for faster first paint and crawler visibility.',
    });
  }
  if (missingAltImagesCount > 0) {
    visualFindings.push({
      id: 'missing_alt_attributes',
      category: 'accessibility',
      severity: 'info',
      title: `${missingAltImagesCount} image(s) missing alt text`,
      detail: 'Static <img> elements without descriptive alt attributes reduce screen-reader accessibility.',
      recommendation: 'Provide descriptive alt text on informative images.',
    });
  }

  const hasCriticalVisual = visualFindings.some(f => f.severity === 'critical');
  const hasWarnVisual = visualFindings.some(f => f.severity === 'warning');
  const visualDiagnostics = {
    status: hasCriticalVisual ? 'degraded' : (hasWarnVisual ? 'issues_detected' : 'healthy'),
    horizontalOverflowDetected: layoutMetrics ? layoutMetrics.horizontalOverflowDetected : null,
    horizontalOverflowPx: layoutMetrics ? layoutMetrics.horizontalOverflowPx : null,
    contentWidthPx: layoutMetrics ? layoutMetrics.contentWidthPx : null,
    contentHeightPx: layoutMetrics ? layoutMetrics.contentHeightPx : null,
    failedResourceCount: failedResources.length,
    brokenImagesCount,
    browserErrorCount: browserErrors.length,
    hasViewportMeta: Boolean(metaViewport),
    findings: visualFindings,
    visualAiUsed: false,
  };

  return {
    overview: {
      pageTitle: pageTitle || 'Untitled page',
      domain: baseParsed?.hostname || '',
      finalUrl,
      collectionStatus: httpStatus >= 200 && httpStatus < 300 ? 'collected' : 'partial',
      httpStatus,
      contentType,
      wordCount: plainWords,
      readingMinutes: plainWords > 0 ? Math.max(1, Math.ceil(plainWords / 200)) : 0,
      scriptExecuted: false,
      collectionMethod: 'Android WebView (TUN-pinned, JS disabled)',
      viewport: viewport || null,
      executedAt: executedAt instanceof Date ? executedAt.toISOString() : executedAt,
      targetRegion: targetRegion || '',
      nodeId: nodeId ? String(nodeId) : null,
    },
    content: { headings, paragraphs, lists, tables, images },
    structure: {
      headingOutline: headings.slice(0, 40),
      navLinks,
      sections,
      internalLinks,
      externalLinks,
      totalLinks: internalLinks.length + externalLinks.length,
    },
    seo: {
      title: pageTitle,
      titleLength: pageTitle.length,
      metaDescription,
      descriptionLength: metaDescription.length,
      canonicalUrl,
      robotsMeta,
      language,
      openGraph,
      twitterCard,
      structuredData,
      h1Count,
      h2Count,
      h3Count,
      missingAltImagesCount,
      issues: seoIssues,
      recommendations: seoRecommendations,
    },
    technical: {
      httpStatus,
      contentType,
      responseHeaders,
      redirectHistory,
      blockedResources,
      resources,
      browserErrors,
      layoutMetrics,
      timingBreakdown,
      resourceCount,
      blockedResourceCount,
      transferredBytes,
      ttfbMs,
      pageLoadTimeMs,
      totalTimeMs,
      warnings: technicalWarnings,
    },
    visualDiagnostics,
  };
};

export const compareBrowserInspections = (baselineTaskResult, targetTaskResult) => {
  const a = baselineTaskResult?.browserPageInspect;
  const b = targetTaskResult?.browserPageInspect;
  if (!a || !b) return null;
  return {
    baseline: {
      finalUrl: a.finalUrl,
      viewport: a.viewport,
      httpStatus: a.httpStatus,
      pageLoadTimeMs: a.pageLoadTimeMs,
      resourceCount: a.resourceCount,
      blockedResourceCount: a.blockedResourceCount,
      horizontalOverflowDetected: a.pageInspection?.visualDiagnostics?.horizontalOverflowDetected ?? null,
      findingsCount: a.pageInspection?.visualDiagnostics?.findings?.length ?? 0,
    },
    comparison: {
      finalUrl: b.finalUrl,
      viewport: b.viewport,
      httpStatus: b.httpStatus,
      pageLoadTimeMs: b.pageLoadTimeMs,
      resourceCount: b.resourceCount,
      blockedResourceCount: b.blockedResourceCount,
      horizontalOverflowDetected: b.pageInspection?.visualDiagnostics?.horizontalOverflowDetected ?? null,
      findingsCount: b.pageInspection?.visualDiagnostics?.findings?.length ?? 0,
    },
    deltas: {
      pageLoadTimeDiffMs: (Number.isFinite(a.pageLoadTimeMs) && Number.isFinite(b.pageLoadTimeMs))
        ? b.pageLoadTimeMs - a.pageLoadTimeMs
        : null,
      resourceCountDiff: (Number.isFinite(a.resourceCount) && Number.isFinite(b.resourceCount))
        ? b.resourceCount - a.resourceCount
        : null,
      viewportChanged: `${a.viewport?.width}x${a.viewport?.height}@${a.viewport?.deviceScaleFactor}` !== `${b.viewport?.width}x${b.viewport?.height}@${b.viewport?.deviceScaleFactor}`,
    },
  };
};

const isIntegerInRange = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const byteLength = value => Buffer.byteLength(value, 'utf8');
const hasForbiddenControls = value => [...value].some(char => {
  const point = char.codePointAt(0);
  return point === 0 || (point < 32 && point !== 9 && point !== 10 && point !== 13);
});
const sanitizedError = value => value
  .replace(/([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+/gi, '$1[redacted]')
  .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');

const normalizedOptions = options => {
  const input = options ?? {};
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !optionsFields.has(key)) ||
      input.contractVersion != null && input.contractVersion !== BROWSER_PAGE_INSPECT_VERSION) {
    throw reject('Invalid browser page inspection options');
  }
  const viewport = input.viewport ?? BROWSER_PAGE_INSPECT_DEFAULTS.viewport;
  if (!viewport || typeof viewport !== 'object' || Array.isArray(viewport) ||
      Object.keys(viewport).some(key => !viewportFields.has(key))) {
    throw reject('Invalid browser viewport configuration');
  }
  const normalizedViewport = {
    width: viewport.width ?? BROWSER_PAGE_INSPECT_DEFAULTS.viewport.width,
    height: viewport.height ?? BROWSER_PAGE_INSPECT_DEFAULTS.viewport.height,
    deviceScaleFactor: viewport.deviceScaleFactor ?? BROWSER_PAGE_INSPECT_DEFAULTS.viewport.deviceScaleFactor,
  };
  if (!isIntegerInRange(normalizedViewport.width, 320, 1920) ||
      !isIntegerInRange(normalizedViewport.height, 320, 2160) ||
      ![1, 1.5, 2].includes(normalizedViewport.deviceScaleFactor)) {
    throw reject('Viewport is outside the allowed dimensions');
  }
  const pageLoadTimeoutMs = input.pageLoadTimeoutMs ?? BROWSER_PAGE_INSPECT_DEFAULTS.pageLoadTimeoutMs;
  const maxTextBytes = input.maxTextBytes ?? BROWSER_PAGE_INSPECT_DEFAULTS.maxTextBytes;
  const captureScreenshot = input.captureScreenshot ?? BROWSER_PAGE_INSPECT_DEFAULTS.captureScreenshot;
  const runAccessibilityAudit = input.runAccessibilityAudit ?? false;
  if (!isIntegerInRange(pageLoadTimeoutMs, 1000, 20000) ||
      !isIntegerInRange(maxTextBytes, 0, BROWSER_PAGE_INSPECT_MAX_TEXT_BYTES) ||
      typeof captureScreenshot !== 'boolean' ||
      typeof runAccessibilityAudit !== 'boolean') {
    throw reject('Browser task limits are invalid');
  }
  return { viewport: normalizedViewport, pageLoadTimeoutMs, maxTextBytes, captureScreenshot, runAccessibilityAudit };
};

export const validateBrowserPageInspectTarget = async targetUrl => {
  // Reuse the exact conservative public HTTPS/443, credential and DNS policy
  // already used by the separate PUBLIC_DATA_FETCH service.
  return validatePublicDataFetchTarget(targetUrl);
};

export const validateBrowserPageInspectSubmission = body => {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !submissionFields.has(key))) {
    throw reject('Unexpected browser inspection submission fields');
  }
  if (body.serviceType !== BROWSER_PAGE_INSPECT || body.executionLimit !== 1) {
    throw reject('Browser page inspection requires exactly one execution');
  }
  return normalizedOptions(body.browserPageInspect);
};

export const buildBrowserPageInspectRequest = (task, route) => {
  const options = normalizedOptions(task.browserPageInspect);
  return {
    contractVersion: BROWSER_PAGE_INSPECT_VERSION,
    serviceType: BROWSER_PAGE_INSPECT,
    taskId: String(task._id),
    routingSessionId: String(route._id),
    targetUrl: task.targetUrl,
    targetRegion: task.targetRegion,
    method: 'GET',
    viewport: options.viewport,
    pageLoadTimeoutMs: options.pageLoadTimeoutMs,
    maxTextBytes: options.maxTextBytes,
    captureScreenshot: options.captureScreenshot,
    runAccessibilityAudit: Boolean(options.runAccessibilityAudit),
    maxScreenshotBytes: BROWSER_PAGE_INSPECT_MAX_SCREENSHOT_BYTES,
    maxResources: BROWSER_PAGE_INSPECT_MAX_RESOURCES,
    maxTotalBytes: BROWSER_PAGE_INSPECT_MAX_TOTAL_BYTES,
    resourcePolicy: 'intercept-all-public-https-or-fail-closed',
    scriptPolicy: options.runAccessibilityAudit ? 'bundled-axe-readonly-audit' : 'disabled-no-client-script',
    credentials: 'omit',
    redirectPolicy: 'same-origin-https-only',
  };
};

export const assertBrowserPageInspectIdentity = (task, route, payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(key => !payloadFields.has(key)) ||
      typeof payload.success !== 'boolean' ||
      payload.contractVersion !== BROWSER_PAGE_INSPECT_VERSION ||
      payload.serviceType !== BROWSER_PAGE_INSPECT ||
      String(payload.taskId) !== String(task._id) ||
      String(payload.routingSessionId) !== String(route._id) ||
      String(payload.nodeId) !== String(route.nodeId) ||
      payload.targetRegion !== task.targetRegion) {
    throw reject('Browser result version or task/session/node binding mismatch', 'BINDING_MISMATCH');
  }
};

const validateArtifactReference = async (artifact, expected, verifyScreenshotArtifact) => {
  if (artifact == null) return null;
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact) ||
      Object.keys(artifact).sort().join(',') !== 'artifactId,contentType,sha256,sizeBytes' ||
      typeof artifact.artifactId !== 'string' || !/^[a-f0-9]{32}$/.test(artifact.artifactId) ||
      artifact.contentType !== 'image/png' ||
      !isIntegerInRange(artifact.sizeBytes, 1, BROWSER_PAGE_INSPECT_MAX_SCREENSHOT_BYTES) ||
      typeof artifact.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
      typeof verifyScreenshotArtifact !== 'function' ||
      !await verifyScreenshotArtifact(artifact, expected)) {
    throw reject('Screenshot artifact is not registered to this task and route', 'ARTIFACT_UNAVAILABLE');
  }
  return { ...artifact };
};

export const validateBrowserPageInspectResult = async (
  task,
  route,
  payload,
  { verifyScreenshotArtifact = async () => false } = {},
) => {
  assertBrowserPageInspectIdentity(task, route, payload);
  if (task.method !== 'GET' || task.executionLimit !== 1) throw reject('Invalid browser task configuration');
  const options = normalizedOptions(task.browserPageInspect);
  if (payload.successRate !== (payload.success ? 100 : 0)) {
    throw reject('Browser success rate must match the single page inspection result');
  }
  const executedAt = new Date(payload.executedAt);
  if (!Number.isFinite(executedAt.getTime()) ||
      executedAt.getTime() < new Date(route.startedAt).getTime() - 60000 ||
      executedAt.getTime() > Date.now() + 60000) {
    throw reject('Invalid browser execution timestamp');
  }
  const data = payload.resultData;
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).some(key => !resultFields.has(key)) ||
      data.schemaVersion !== BROWSER_PAGE_INSPECT_VERSION) {
    throw reject('Invalid browser page inspection result schema');
  }
  if (!Number.isInteger(data.httpStatus) || data.httpStatus < 0 || data.httpStatus > 599 ||
      data.httpStatus !== payload.statusCode ||
      !Number.isFinite(data.totalTimeMs) || data.totalTimeMs < 0 || data.totalTimeMs > 30000 ||
      data.totalTimeMs !== payload.latencyMs ||
      !Number.isFinite(data.ttfbMs) || data.ttfbMs < 0 || data.ttfbMs > data.totalTimeMs ||
      !Number.isInteger(data.pageLoadTimeMs) || data.pageLoadTimeMs < 0 ||
      data.pageLoadTimeMs > options.pageLoadTimeoutMs ||
      !isIntegerInRange(data.resourceCount, 0, BROWSER_PAGE_INSPECT_MAX_RESOURCES) ||
      !isIntegerInRange(data.blockedResourceCount, 0, data.resourceCount) ||
      !isIntegerInRange(data.transferredBytes, 0, BROWSER_PAGE_INSPECT_MAX_TOTAL_BYTES)) {
    throw reject('Invalid browser response metrics');
  }
  const originalUrl = await validateBrowserPageInspectTarget(task.targetUrl);
  const finalUrl = await validateBrowserPageInspectTarget(data.finalUrl);
  if (finalUrl.origin !== originalUrl.origin) {
    throw reject('Top-level browser redirect escaped the authorized origin', 'SECURITY_REJECTED');
  }
  if (payload.success) {
    if (data.httpStatus < 200 || data.httpStatus >= 300 ||
        typeof data.pageTitle !== 'string' || data.pageTitle.length > 512 || hasForbiddenControls(data.pageTitle) ||
        !data.viewport || typeof data.viewport !== 'object' || Array.isArray(data.viewport) ||
        data.viewport.width !== options.viewport.width ||
        data.viewport.height !== options.viewport.height ||
        data.viewport.deviceScaleFactor !== options.viewport.deviceScaleFactor ||
        typeof data.textContent !== 'string' || byteLength(data.textContent) > options.maxTextBytes ||
        data.textSizeBytes !== byteLength(data.textContent) || hasForbiddenControls(data.textContent) ||
        typeof data.error !== 'undefined' && data.error !== null) {
      throw reject('Browser document metadata or bounded text is invalid');
    }
    const screenshotArtifact = await validateArtifactReference(data.screenshotArtifact, {
      taskId: String(task._id), nodeId: String(route.nodeId), routingSessionId: String(route._id),
    }, verifyScreenshotArtifact);
    if (options.captureScreenshot && !screenshotArtifact) {
      throw reject('Screenshot artifact is required but no registered artifact was supplied', 'ARTIFACT_UNAVAILABLE');
    }
    if (!options.captureScreenshot && screenshotArtifact) {
      throw reject('Screenshot was not authorized for this task');
    }
    const pageInspection = data.pageInspection
      ? extractStructuredPageInspection({
          rawInspection: data.pageInspection,
          finalUrl: finalUrl.toString(),
          httpStatus: data.httpStatus,
          pageTitle: data.pageTitle,
          textContent: data.textContent,
          viewport: options.viewport,
          resourceCount: data.resourceCount,
          blockedResourceCount: data.blockedResourceCount,
          transferredBytes: data.transferredBytes,
          ttfbMs: data.ttfbMs,
          pageLoadTimeMs: data.pageLoadTimeMs,
          totalTimeMs: data.totalTimeMs,
          executedAt,
          targetRegion: task.targetRegion,
          nodeId: route.nodeId,
        })
      : extractStructuredPageInspection({
          finalUrl: finalUrl.toString(),
          httpStatus: data.httpStatus,
          pageTitle: data.pageTitle,
          textContent: data.textContent,
          viewport: options.viewport,
          resourceCount: data.resourceCount,
          blockedResourceCount: data.blockedResourceCount,
          transferredBytes: data.transferredBytes,
          ttfbMs: data.ttfbMs,
          pageLoadTimeMs: data.pageLoadTimeMs,
          totalTimeMs: data.totalTimeMs,
          executedAt,
          targetRegion: task.targetRegion,
          nodeId: route.nodeId,
        });

    const rawHtmlSnapshot = typeof data.pageInspection?.htmlSnapshot === 'string'
      ? data.pageInspection.htmlSnapshot.slice(0, 262144)
      : '';
    const sanitizedBrowserAxeAudit = (() => {
      const audit = data.accessibilityAudit;
      if (!audit || typeof audit !== 'object' || Array.isArray(audit)) return null;
      const cleanRules = (list) => (Array.isArray(list) ? list : []).slice(0, 60).map((r) => ({
        id: safeTrim(r?.id, 80),
        impact: safeTrim(r?.impact, 24) || null,
        help: safeTrim(r?.help, 220),
        description: safeTrim(r?.description, 320),
        helpUrl: safeTrim(r?.helpUrl, 300),
        tags: Array.isArray(r?.tags) ? r.tags.slice(0, 12).map((t) => safeTrim(t, 40)) : [],
        nodeCount: Number.isInteger(r?.nodeCount) ? r.nodeCount : (Array.isArray(r?.nodes) ? r.nodes.length : 0),
        nodes: (Array.isArray(r?.nodes) ? r.nodes : []).slice(0, 20).map((n) => ({
          target: Array.isArray(n?.target) ? n.target.slice(0, 5).map((s) => safeTrim(s, 140)) : [safeTrim(n?.target, 140)],
          html: safeTrim(n?.html, 300),
          failureSummary: safeTrim(n?.failureSummary, 280),
        })),
      })).filter((r) => Boolean(r.id));
      return {
        engine: safeTrim(audit.engine || 'axe-core', 40),
        engineVersion: safeTrim(audit.engineVersion, 32) || null,
        violations: cleanRules(audit.violations),
        incomplete: cleanRules(audit.incomplete),
        passes: cleanRules(audit.passes),
        inapplicable: cleanRules(audit.inapplicable),
      };
    })();

    return {
      schemaVersion: BROWSER_PAGE_INSPECT_VERSION,
      finalUrl: finalUrl.toString(), httpStatus: data.httpStatus,
      pageTitle: data.pageTitle, viewport: options.viewport,
      textContent: data.textContent, textSizeBytes: data.textSizeBytes,
      screenshotArtifact, resourceCount: data.resourceCount,
      blockedResourceCount: data.blockedResourceCount, transferredBytes: data.transferredBytes,
      ttfbMs: data.ttfbMs, pageLoadTimeMs: data.pageLoadTimeMs,
      totalTimeMs: data.totalTimeMs,
      pageInspection,
      rawHtmlSnapshot,
      accessibilityAuditPayload: sanitizedBrowserAxeAudit,
      error: null, executedAt,
    };
  }

  if ((data.httpStatus !== 0 && data.httpStatus < 400) ||
      data.pageTitle != null || data.textContent != null || data.textSizeBytes !== 0 ||
      data.screenshotArtifact != null || typeof data.error !== 'string' || data.error.length > 500 ||
      hasForbiddenControls(data.error)) {
    throw reject('Failed browser execution must not include page content or an artifact');
  }
  return {
    schemaVersion: BROWSER_PAGE_INSPECT_VERSION,
    finalUrl: finalUrl.toString(), httpStatus: data.httpStatus,
    pageTitle: null, viewport: options.viewport, textContent: null, textSizeBytes: 0,
    screenshotArtifact: null, resourceCount: data.resourceCount,
    blockedResourceCount: data.blockedResourceCount, transferredBytes: data.transferredBytes,
    ttfbMs: data.ttfbMs, pageLoadTimeMs: data.pageLoadTimeMs,
    totalTimeMs: data.totalTimeMs, error: sanitizedError(data.error), executedAt,
  };
};

