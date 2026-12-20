export const BROWSER_PAGE_INSPECT = "BROWSER_PAGE_INSPECT";
export const BROWSER_MAX_TEXT_BYTES = 32 * 1024;
export const BROWSER_MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;

export const BROWSER_VIEWPORT_PRESETS = Object.freeze([
  { id: "360x800@2", width: 360, height: 800, deviceScaleFactor: 2, label: "Mobile — Standard Android (360 × 800 · 2x DPR)" },
  { id: "390x844@2", width: 390, height: 844, deviceScaleFactor: 2, label: "Mobile — Compact Smartphone (390 × 844 · 2x DPR)" },
  { id: "768x1024@2", width: 768, height: 1024, deviceScaleFactor: 2, label: "Tablet — Portrait (768 × 1024 · 2x DPR)" },
  { id: "1365x768@1", width: 1365, height: 768, deviceScaleFactor: 1, label: "Laptop — Wide Viewport (1365 × 768 · 1x DPR)" },
  { id: "1920x1080@1", width: 1920, height: 1080, deviceScaleFactor: 1, label: "Desktop — Full HD Viewport (1920 × 1080 · 1x DPR)" },
]);

export function parseViewportPreset(presetValue = "1365x768@1") {
  const found = BROWSER_VIEWPORT_PRESETS.find((p) => p.id === presetValue);
  if (found) {
    return { width: found.width, height: found.height, deviceScaleFactor: found.deviceScaleFactor };
  }
  const [dims, dprRaw] = String(presetValue || "1365x768@1").split("@");
  const [w, h] = dims.split("x").map(Number);
  const dpr = Number(dprRaw || 1);
  return {
    width: Number.isFinite(w) && w >= 320 ? w : 1365,
    height: Number.isFinite(h) && h >= 480 ? h : 768,
    deviceScaleFactor: [1, 1.5, 2].includes(dpr) ? dpr : 1,
  };
}

export function isBrowserPageInspectEnabled(capabilities) {
  return capabilities?.browserPageInspectEnabled === true;
}

export function validScreenshotReference(reference) {
  return Boolean(
    reference &&
      typeof reference === "object" &&
      /^[a-f0-9]{32}$/.test(reference.artifactId || "") &&
      reference.contentType === "image/png" &&
      Number.isInteger(reference.sizeBytes) &&
      reference.sizeBytes > 0 &&
      reference.sizeBytes <= BROWSER_MAX_SCREENSHOT_BYTES &&
      /^[a-f0-9]{64}$/.test(reference.sha256 || "")
  );
}

export function browserScreenshotPath(taskId, artifactId) {
  if (!/^[a-f\d]{24}$/i.test(String(taskId)) || !/^[a-f0-9]{32}$/.test(String(artifactId))) {
    throw new Error("Invalid screenshot reference");
  }
  return `/tasks/${encodeURIComponent(taskId)}/browser-artifacts/${encodeURIComponent(artifactId)}`;
}

const isBoundedMetric = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;

export function prepareBrowserPageInspectResult(browser, success) {
  if (!browser || typeof browser !== "object") {
    return { state: success ? "missing" : "failed", error: "No browser result was recorded." };
  }
  const metrics = {
    httpStatus: browser.httpStatus,
    pageLoadTimeMs: browser.pageLoadTimeMs,
    ttfbMs: browser.ttfbMs,
    totalTimeMs: browser.totalTimeMs,
    resourceCount: browser.resourceCount,
    blockedResourceCount: browser.blockedResourceCount,
    transferredBytes: browser.transferredBytes,
  };
  if (!success) {
    return { state: "failed", error: typeof browser.error === "string" ? browser.error : "Page inspection failed.", browser, metrics };
  }
  const text = browser.textContent;
  let finalUrl = null;
  try { if (typeof browser.finalUrl === "string") finalUrl = new URL(browser.finalUrl); } catch { /* Invalid persisted URL is rejected below. */ }
  const textBytes = typeof text === "string" ? new TextEncoder().encode(text).length : -1;
  const viewport = browser.viewport;
  const valid = browser.contractVersion === 1 && finalUrl?.protocol === "https:" &&
    !finalUrl.username && !finalUrl.password && (!finalUrl.port || finalUrl.port === "443") &&
    Number.isInteger(browser.httpStatus) && browser.httpStatus >= 200 && browser.httpStatus < 300 &&
    typeof browser.pageTitle === "string" && browser.pageTitle.length <= 512 &&
    typeof text === "string" && textBytes <= BROWSER_MAX_TEXT_BYTES && browser.textSizeBytes === textBytes &&
    viewport && Number.isInteger(viewport.width) && viewport.width >= 320 && viewport.width <= 1920 &&
    Number.isInteger(viewport.height) && viewport.height >= 320 && viewport.height <= 2160 &&
    [1, 1.5, 2].includes(viewport.deviceScaleFactor) &&
    isBoundedMetric(browser.pageLoadTimeMs, 20000) && isBoundedMetric(browser.ttfbMs, 30000) &&
    isBoundedMetric(browser.totalTimeMs, 30000) && isBoundedMetric(browser.resourceCount, 64) &&
    isBoundedMetric(browser.blockedResourceCount, browser.resourceCount) &&
    isBoundedMetric(browser.transferredBytes, 8 * 1024 * 1024);
  if (!valid) return { state: "invalid", error: "Stored browser result is invalid or outside its v1 limits.", browser, metrics };
  if (browser.screenshotArtifact != null && !validScreenshotReference(browser.screenshotArtifact)) {
    return { state: "invalid", error: "Stored screenshot reference is invalid.", browser, metrics };
  }
  return {
    state: "ready",
    browser,
    metrics,
    text,
    screenshot: browser.screenshotArtifact || null,
    pageInspection: browser.pageInspection || null,
  };
}

export function buildStructuredInspectionModel(browser, text, task, detail) {
  const pi = browser?.pageInspection && typeof browser.pageInspection === "object" ? browser.pageInspection : null;
  if (pi?.overview && pi?.content && pi?.structure && pi?.seo && pi?.technical) {
    return pi;
  }
  const rawParagraphs = String(text || "")
    .split(/\n{2,}|\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  let domain;
  try { domain = new URL(browser?.finalUrl || task?.targetUrl || "").hostname; } catch { domain = ""; }
  return {
    overview: {
      pageTitle: browser?.pageTitle || "Untitled page",
      finalUrl: browser?.finalUrl || task?.targetUrl || "",
      domain,
      httpStatus: browser?.httpStatus ?? null,
      contentType: "text/html",
      wordCount: words.length,
      executedAt: browser?.executedAt || null,
      targetRegion: task?.targetRegion || "",
      nodeRegion: detail?.nodeRegion || task?.assignedNodeId?.region || "",
    },
    content: {
      headings: [],
      paragraphs: rawParagraphs.slice(0, 120).map((p) => ({ headingRef: browser?.pageTitle || "Main Content", text: p })),
      lists: [],
      tables: [],
      images: [],
      plainText: String(text || ""),
    },
    structure: {
      headingOutline: [],
      navLinks: [],
      sections: [],
      internalLinks: [],
      externalLinks: [],
      totalLinks: 0,
    },
    seo: {
      title: browser?.pageTitle || "",
      metaDescription: "",
      canonicalUrl: "",
      robotsMeta: "",
      language: "",
      openGraph: {},
      twitterCard: {},
      structuredData: [],
      issues: [],
      recommendations: [],
    },
    technical: {
      contentType: "text/html",
      httpStatus: browser?.httpStatus ?? null,
      ttfbMs: browser?.ttfbMs ?? null,
      pageLoadTimeMs: browser?.pageLoadTimeMs ?? null,
      totalTimeMs: browser?.totalTimeMs ?? null,
      resourceCount: browser?.resourceCount ?? null,
      blockedResourceCount: browser?.blockedResourceCount ?? null,
      transferredBytes: browser?.transferredBytes ?? null,
      redirectHistory: [],
      blockedResources: [],
      responseHeaders: {},
      warnings: [],
    },
    layoutMetrics: browser?.layoutMetrics || null,
    visualDiagnostics: browser?.pageInspection?.visualDiagnostics || null,
    browserErrors: Array.isArray(browser?.browserErrors) ? browser.browserErrors : [],
    timingBreakdown: browser?.timingBreakdown || null,
  };
}

export function buildBrowserInspectionSummary(view, detail, task) {
  if (!view || view.state !== "ready") return null;
  const browser = view.browser || {};
  const metrics = view.metrics || {};
  const pi = view.pageInspection || {};
  const vd = pi.visualDiagnostics || null;
  const lm = browser.layoutMetrics || pi.layoutMetrics || {};
  const errors = Array.isArray(browser.browserErrors) ? browser.browserErrors : [];
  const vp = browser.viewport || pi.overview?.viewport || { width: 1365, height: 768, deviceScaleFactor: 1 };

  const consoleErrors = errors.filter((e) => e.category === "console_error" || e.category === "console");
  const httpErrors = errors.filter((e) => e.category === "http_error" || e.category === "network_error" || e.category === "ssl_error");
  const overflowPx = Number(lm.horizontalOverflowPx || vd?.horizontalOverflowPx || 0);
  const overflowDetected = Boolean(lm.horizontalOverflowDetected || vd?.horizontalOverflowDetected || overflowPx > 2);
  const brokenImages = Number(vd?.brokenImagesCount ?? lm.brokenImagesCount ?? 0);

  const findings = Array.isArray(vd?.findings) && vd.findings.length > 0
    ? vd.findings
    : [
        ...(overflowDetected ? [{ severity: "warning", code: "horizontal_overflow", message: `Horizontal layout overflow detected (${overflowPx}px beyond ${vp.width}px viewport).` }] : []),
        ...(brokenImages > 0 ? [{ severity: "warning", code: "broken_images", message: `${brokenImages} image(s) failed to decode or rendered with zero width.` }] : []),
        ...(consoleErrors.length > 0 ? [{ severity: "warning", code: "console_errors", message: `${consoleErrors.length} browser console/script error(s) observed during render.` }] : []),
        ...(httpErrors.length > 0 ? [{ severity: "warning", code: "http_resource_errors", message: `${httpErrors.length} network or HTTP subresource error(s) observed.` }] : []),
      ];

  const conclusion = vd?.conclusion
    || (findings.length === 0
      ? `Rendered cleanly at ${vp.width}×${vp.height} via Android WebView (HTTP ${metrics.httpStatus ?? "—"}, 0 visual or console issues detected).`
      : `Rendered at ${vp.width}×${vp.height} via Android WebView (HTTP ${metrics.httpStatus ?? "—"}) with ${findings.length} visual or browser diagnostic observation(s).`);

  const deviceLabel = pi.overview?.deviceProfile?.label
    || `Android WebView · ${vp.width} × ${vp.height} (${vp.deviceScaleFactor || 1}x)`;

  const exitRegion = detail?.verifiedExitRegion || detail?.nodeRegion || task?.assignedNodeId?.region || pi.overview?.nodeRegion || "Verified Android node";
  const recommendations = Array.isArray(vd?.recommendations) && vd.recommendations.length > 0
    ? vd.recommendations
    : (Array.isArray(pi.seo?.recommendations) ? pi.seo.recommendations : []);

  return {
    conclusion,
    deviceLabel,
    exitRegion,
    overflowDetected,
    overflowPx,
    brokenImages,
    consoleErrorCount: consoleErrors.length,
    httpErrorCount: httpErrors.length,
    findings,
    recommendations,
    limitations: [
      "Executed inside Android WebView simulating the chosen viewport (not Chromium Desktop).",
      "Does not compute Google Lighthouse scores or synthetic Core Web Vitals.",
      "Captured state represents only the inspected viewport snapshot under read-only no-client-script policy.",
    ],
  };
}

export const BROWSER_INSPECT_TABS = Object.freeze([
  { id: "overview", label: "Overview" },
  { id: "content", label: "Content & SEO" },
  { id: "network", label: "Network" },
  { id: "evidence", label: "Evidence" },
]);

/** Builds SEO & page-health CheckList items strictly from fields present in pageInspection / browser. */
export function buildBrowserHealthChecks({ browser = {}, metrics = {}, pageInspection = null } = {}) {
  const checks = [];
  const pi = pageInspection && typeof pageInspection === "object" ? pageInspection : null;
  const seo = pi?.seo || {};
  const lm = browser?.layoutMetrics || pi?.layoutMetrics || {};
  const images = pi?.content?.images || pi?.structure?.images || null;

  if (pi?.seo && Object.prototype.hasOwnProperty.call(seo, "metaDescription")) {
    const desc = String(seo.metaDescription || "").trim();
    checks.push({
      id: "meta-description",
      label: "Meta description",
      status: desc ? "pass" : "fail",
      detail: desc ? `${desc.length} characters` : "Missing. Search engines may pick unrelated snippet text.",
      recommendation: desc ? undefined : 'Add a concise <meta name="description" content="..."> summarizing this page.',
    });
  }

  if (Array.isArray(images) && images.length > 0) {
    const missingAlt = images.filter((im) => !im?.alt || !String(im.alt).trim()).length;
    checks.push({
      id: "image-alt",
      label: "Image alt text",
      status: missingAlt === 0 ? "pass" : "warn",
      detail: missingAlt === 0
        ? `All ${images.length} images have alt text`
        : `${missingAlt} of ${images.length} images missing alt`,
      recommendation: missingAlt > 0 ? "Add descriptive alt text to informative images." : undefined,
    });
  }

  const title = String(seo.title || browser?.pageTitle || "").trim();
  if (title) {
    checks.push({
      id: "title-length",
      label: "Title length",
      status: title.length >= 10 && title.length <= 70 ? "pass" : "warn",
      detail: `"${title.slice(0, 60)}" (${title.length} chars)`,
    });
  }

  if (typeof seo.h1Count === "number") {
    checks.push({
      id: "single-h1",
      label: "Exactly one h1",
      status: seo.h1Count === 1 ? "pass" : "warn",
      detail: seo.h1Count === 1 ? undefined : `${seo.h1Count} h1 headings detected.`,
    });
  }

  if (pi?.seo && Object.prototype.hasOwnProperty.call(seo, "canonicalUrl")) {
    const canonical = String(seo.canonicalUrl || "").trim();
    checks.push({
      id: "canonical",
      label: "Canonical URL set",
      status: canonical ? "pass" : "warn",
      detail: canonical || "Not specified",
    });
  }

  if (pi?.seo && Object.prototype.hasOwnProperty.call(seo, "robotsMeta")) {
    const robots = String(seo.robotsMeta || "").toLowerCase();
    const noindex = robots.includes("noindex");
    checks.push({
      id: "indexable",
      label: "Indexable",
      status: noindex ? "warn" : "pass",
      detail: noindex ? `robots directive: ${seo.robotsMeta}` : "No noindex found",
    });
  }

  if (lm && (lm.horizontalOverflowDetected !== undefined || lm.horizontalOverflowPx !== undefined)) {
    const px = Number(lm.horizontalOverflowPx || 0);
    const hasOverflow = Boolean(lm.horizontalOverflowDetected || px > 2);
    checks.push({
      id: "overflow",
      label: "No horizontal overflow",
      status: hasOverflow ? "fail" : "pass",
      detail: hasOverflow ? `Overflows viewport by ${px}px` : undefined,
    });
  }

  if (Number.isInteger(metrics?.httpStatus)) {
    checks.push({
      id: "http-status",
      label: "HTTP response OK",
      status: metrics.httpStatus >= 200 && metrics.httpStatus < 400 ? "pass" : "fail",
      detail: `HTTP ${metrics.httpStatus}`,
    });
  }

  return checks;
}

export function gradeBrowserHealth(checks = []) {
  const evaluated = (Array.isArray(checks) ? checks : []).filter((c) => c && c.status !== "unknown");
  if (evaluated.length === 0) return { grade: null, passed: 0, evaluated: 0, tone: "neutral" };
  const passed = evaluated.filter((c) => c.status === "pass").length;
  const pct = (passed / evaluated.length) * 100;
  const grade = pct >= 90 ? "A" : pct >= 75 ? "B" : pct >= 55 ? "C" : pct >= 35 ? "D" : "F";
  const tone = grade === "A" || grade === "B" ? "good" : grade === "C" ? "warn" : "bad";
  return { grade, passed, evaluated: evaluated.length, tone };
}

export function formatComparisonDelta(delta, { lowerIsBetter = true, unit = "" } = {}) {
  if (typeof delta !== "number" || !Number.isFinite(delta) || delta === 0) {
    return { text: "Unchanged", tone: "neutral" };
  }
  const better = lowerIsBetter ? delta < 0 : delta > 0;
  const arrow = delta < 0 ? "▼" : "▲";
  const word = better ? "better" : "worse";
  return {
    text: `${arrow} ${Math.abs(delta)}${unit ? ` ${unit}` : ""} ${word}`,
    tone: better ? "good" : "bad",
  };
}
