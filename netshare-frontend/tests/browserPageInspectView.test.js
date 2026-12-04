import test from "node:test";
import assert from "node:assert/strict";
import {
  browserScreenshotPath,
  buildStructuredInspectionModel,
  isBrowserPageInspectEnabled,
  prepareBrowserPageInspectResult,
  validScreenshotReference,
} from "../src/pages/client/browserPageInspectView.js";
import { buildLineDiff, escapeCsvCell } from "../src/pages/client/monitorExport.js";

const goodResult = (overrides = {}) => ({
  contractVersion: 1,
  finalUrl: "https://example.com/page",
  httpStatus: 200,
  pageTitle: "Example",
  viewport: { width: 1365, height: 768, deviceScaleFactor: 1 },
  textContent: "<script>must remain text</script>",
  textSizeBytes: new TextEncoder().encode("<script>must remain text</script>").length,
  resourceCount: 4,
  blockedResourceCount: 1,
  transferredBytes: 1234,
  ttfbMs: 20,
  pageLoadTimeMs: 1500,
  totalTimeMs: 1700,
  executedAt: "2026-10-15T00:00:00.000Z",
  ...overrides,
});

test("browser capability is opt-in from the authenticated backend response", () => {
  assert.equal(isBrowserPageInspectEnabled({}), false);
  assert.equal(isBrowserPageInspectEnabled({ browserPageInspectEnabled: false }), false);
  assert.equal(isBrowserPageInspectEnabled({ browserPageInspectEnabled: true }), true);
});

test("valid results are plain text and preserve metadata for the viewer", () => {
  const view = prepareBrowserPageInspectResult(goodResult(), true);
  assert.equal(view.state, "ready");
  assert.equal(view.text, "<script>must remain text</script>");
  assert.equal(view.metrics.httpStatus, 200);
});

test("missing, failed, invalid and oversized results have explicit states", () => {
  assert.equal(prepareBrowserPageInspectResult(null, true).state, "missing");
  assert.equal(prepareBrowserPageInspectResult({ error: "route unavailable" }, false).state, "failed");
  assert.equal(prepareBrowserPageInspectResult(goodResult({ finalUrl: "javascript:alert(1)" }), true).state, "invalid");
  assert.equal(prepareBrowserPageInspectResult(goodResult({ textContent: "x".repeat(32769), textSizeBytes: 32769 }), true).state, "invalid");
  assert.equal(prepareBrowserPageInspectResult(goodResult({ resourceCount: 2, blockedResourceCount: 3 }), true).state, "invalid");
});

test("screenshot references are opaque metadata and build only the owner endpoint path", () => {
  const ref = { artifactId: "a".repeat(32), contentType: "image/png", sizeBytes: 100, sha256: "b".repeat(64) };
  assert.equal(validScreenshotReference(ref), true);
  assert.equal(validScreenshotReference({ ...ref, sizeBytes: 2 * 1024 * 1024 + 1 }), false);
  assert.equal(browserScreenshotPath("0123456789abcdef01234567", ref.artifactId), `/tasks/0123456789abcdef01234567/browser-artifacts/${ref.artifactId}`);
  assert.throws(() => browserScreenshotPath("../private", ref.artifactId));
  assert.throws(() => browserScreenshotPath("0123456789abcdef01234567", "../../file"));
});

test("an invalid persisted artifact makes the browser result unavailable", () => {
  const view = prepareBrowserPageInspectResult(goodResult({ screenshotArtifact: { storagePath: "secret/path" } }), true);
  assert.equal(view.state, "invalid");
});

test("buildStructuredInspectionModel preserves v2 pageInspection and falls back safely for legacy records", () => {
  const rich = buildStructuredInspectionModel(
    goodResult({
      pageInspection: {
        overview: { pageTitle: "Rich", wordCount: 120 },
        content: { headings: [{ level: "h1", text: "Hi" }], paragraphs: [{ headingRef: "Hi", text: "Body" }], lists: [], tables: [], images: [] },
        structure: { navLinks: [], internalLinks: [], externalLinks: [], totalLinks: 0, sections: [] },
        seo: { metaDescription: "Desc", canonicalUrl: "https://example.com" },
        technical: { redirectHistory: [], responseHeaders: { server: "nginx" }, blockedResources: [], warnings: [] },
      },
    }),
    "Body",
    { targetRegion: "Pakistan" },
    {}
  );
  assert.equal(rich.overview.pageTitle, "Rich");
  assert.equal(rich.seo.metaDescription, "Desc");

  const fallback = buildStructuredInspectionModel(
    goodResult({ textContent: "Paragraph one.\n\nParagraph two." }),
    "Paragraph one.\n\nParagraph two.",
    { targetRegion: "Pakistan" },
    {}
  );
  assert.equal(fallback.content.paragraphs.length, 2);
  assert.equal(fallback.content.paragraphs[0].text, "Paragraph one.");
  assert.equal(fallback.overview.targetRegion, "Pakistan");
});

test("monitorExport neutralizes CSV formula injection and builds clean line diffs", () => {
  assert.equal(escapeCsvCell("=CMD()"), "'=CMD()");
  assert.equal(escapeCsvCell("+100"), "'+100");
  assert.equal(escapeCsvCell("hello, \"world\""), "\"hello, \"\"world\"\"\"");

  const diff = buildLineDiff("Line A\nLine B", "Line A\nLine C");
  assert.equal(diff.identical, false);
  assert.ok(diff.changedLines >= 2);
  assert.ok(diff.rows.some((r) => r.type === "removed" && r.text === "Line B"));
  assert.ok(diff.rows.some((r) => r.type === "added" && r.text === "Line C"));
});
