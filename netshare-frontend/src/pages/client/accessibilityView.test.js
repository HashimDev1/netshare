import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countChecksByOutcome,
  filterAccessibilityChecks,
  formatDisplayUrl,
  formatTestingMethod,
  normalizeAccessibilityReport,
} from "./accessibilityView.js";

describe("Accessibility Result View Helpers", () => {
  it("normalizes backend accessibilityReport checks cleanly into findings and positive checks", () => {
    const sampleReport = {
      schemaVersion: 2,
      overview: {
        testingMethod: "static_html",
        headline: "1 issue needing review.",
        counts: { failedChecks: 0, needsReviewChecks: 1, passedChecks: 2, inspectedImages: 5, missingAltImages: 0 },
      },
      checks: [
        { ruleId: "html-has-lang", title: "Document language declared (en)", outcome: "passed" },
        { ruleId: "document-title", title: "Document title is present", outcome: "passed" },
        { ruleId: "page-has-heading-one", title: "No primary H1 heading detected", outcome: "needs_review" },
        { ruleId: "color-contrast", title: "Visual text color contrast", outcome: "not_tested" },
      ],
    };

    const normalized = normalizeAccessibilityReport(sampleReport, { status: "completed" });
    assert.equal(normalized.findings.length, 1);
    assert.equal(normalized.findings[0].ruleId, "page-has-heading-one");
    assert.equal(normalized.positiveChecks.length, 2);

    const outcomeCounts = countChecksByOutcome(normalized.checks);
    assert.equal(outcomeCounts.all, 4);
    assert.equal(outcomeCounts.passed, 2);
    assert.equal(outcomeCounts.needs_review, 1);
    assert.equal(outcomeCounts.not_tested, 1);

    assert.equal(filterAccessibilityChecks(normalized.checks, "not_tested").length, 1);
    assert.equal(filterAccessibilityChecks(normalized.checks, "passed").length, 2);
    assert.equal(filterAccessibilityChecks(normalized.checks, "all").length, 4);
  });

  it("handles failed tasks honestly without fabricating percentages or fake passes", () => {
    const fallback = normalizeAccessibilityReport(
      null,
      { status: "failed", targetUrl: "https://reactnative.dev/blog" },
      { success: false, statusCode: 503 },
      { httpStatus: 503, error: "Upstream 503" }
    );
    assert.equal(fallback.checks.length, 0);
    assert.equal(fallback.overview.headline.includes("HTTP 503"), true);
    assert.equal(fallback.coverage.staticHtml.status, "not_tested");
    assert.equal(formatTestingMethod("browser_axe_core"), "Browser DOM + axe-core Audit");
    assert.equal(formatDisplayUrl("https://reactnative.dev/blog"), "reactnative.dev/blog");
  });
});
