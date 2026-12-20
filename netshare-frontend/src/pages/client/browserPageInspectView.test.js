import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BROWSER_VIEWPORT_PRESETS,
  buildBrowserInspectionSummary,
  parseViewportPreset,
  prepareBrowserPageInspectResult,
} from "./browserPageInspectView.js";

describe("Browser Page Inspect View Helpers", () => {
  it("parses Android WebView device presets cleanly with DPR validation", () => {
    assert.ok(BROWSER_VIEWPORT_PRESETS.length >= 5);
    assert.deepEqual(parseViewportPreset("360x800@2"), { width: 360, height: 800, deviceScaleFactor: 2 });
    assert.deepEqual(parseViewportPreset("1920x1080@1"), { width: 1920, height: 1080, deviceScaleFactor: 1 });
    assert.deepEqual(parseViewportPreset("1365x768"), { width: 1365, height: 768, deviceScaleFactor: 1 });
  });

  it("builds honest executive summary and overflow findings for ready browser captures", () => {
    const sampleBrowser = {
      contractVersion: 1,
      finalUrl: "https://example.com/",
      httpStatus: 200,
      pageTitle: "Example Page",
      textContent: "Hello rendered content",
      textSizeBytes: 22,
      viewport: { width: 360, height: 800, deviceScaleFactor: 2 },
      pageLoadTimeMs: 420,
      ttfbMs: 85,
      totalTimeMs: 510,
      resourceCount: 6,
      blockedResourceCount: 1,
      transferredBytes: 12040,
      layoutMetrics: { horizontalOverflowDetected: true, horizontalOverflowPx: 36 },
      browserErrors: [{ category: "console_error", message: "ReferenceError: x" }],
      pageInspection: {
        overview: { deviceProfile: { label: "Android WebView · Mobile (360 × 800)" } },
        visualDiagnostics: {
          conclusion: "Rendered at 360×800 via Android WebView with horizontal overflow and console errors.",
          horizontalOverflowDetected: true,
          horizontalOverflowPx: 36,
          findings: [{ severity: "warning", code: "horizontal_overflow", message: "Horizontal overflow of 36px detected." }],
          recommendations: ["Constrain fixed-width elements inside mobile containers."],
        },
      },
    };
    const view = prepareBrowserPageInspectResult(sampleBrowser, true);
    assert.equal(view.state, "ready");
    const summary = buildBrowserInspectionSummary(view, { verifiedExitRegion: "Pakistan" }, { targetRegion: "Pakistan" });
    assert.equal(summary.overflowDetected, true);
    assert.equal(summary.overflowPx, 36);
    assert.equal(summary.consoleErrorCount, 1);
    assert.equal(summary.exitRegion, "Pakistan");
    assert.match(summary.conclusion, /360×800/);
    assert.ok(summary.limitations.some((l) => /Android WebView/i.test(l)));
    assert.ok(summary.limitations.some((l) => /Lighthouse/i.test(l)));
  });

  it("builds SEO & page-health checks, grades them, and formats comparison deltas", async () => {
    const {
      BROWSER_INSPECT_TABS,
      buildBrowserHealthChecks,
      gradeBrowserHealth,
      formatComparisonDelta,
    } = await import("./browserPageInspectView.js");
    assert.deepEqual(BROWSER_INSPECT_TABS.map((t) => t.id), ["overview", "content", "network", "evidence"]);

    const checks = buildBrowserHealthChecks({
      browser: { pageTitle: "Example News · Today", layoutMetrics: { horizontalOverflowDetected: false, horizontalOverflowPx: 0 } },
      metrics: { httpStatus: 200 },
      pageInspection: {
        seo: { title: "Example News · Today", metaDescription: "", canonicalUrl: "https://example-news.com/home", robotsMeta: "", h1Count: 1 },
        content: { images: [{ alt: "Hero" }, { alt: "" }] },
      },
    });
    assert.equal(checks.find((c) => c.id === "meta-description").status, "fail");
    assert.equal(checks.find((c) => c.id === "image-alt").status, "warn");
    assert.equal(checks.find((c) => c.id === "canonical").status, "pass");
    assert.equal(checks.find((c) => c.id === "indexable").status, "pass");

    const grade = gradeBrowserHealth(checks);
    assert.ok(grade.grade && grade.evaluated === 8);

    assert.deepEqual(formatComparisonDelta(-700, { lowerIsBetter: true, unit: "ms" }), { text: "▼ 700 ms better", tone: "good" });
    assert.deepEqual(formatComparisonDelta(7, { lowerIsBetter: true }), { text: "▲ 7 worse", tone: "bad" });
    assert.deepEqual(formatComparisonDelta(0), { text: "Unchanged", tone: "neutral" });
  });
});
