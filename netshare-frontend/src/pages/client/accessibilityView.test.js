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

  it("maps WCAG rules accurately and returns null pass percent when fewer than 3 checks evaluated", async () => {
    const {
      ACCESSIBILITY_RULES,
      computeAccessibilityPassPercent,
      mapFindingToIssue,
      buildAccessibilityVerdict,
    } = await import("./accessibilityRules.js");

    assert.equal(ACCESSIBILITY_RULES["image-alt"].wcag, "WCAG 1.1.1");
    assert.equal(ACCESSIBILITY_RULES.label.wcag, "WCAG 1.3.1 · 4.1.2");
    assert.equal(ACCESSIBILITY_RULES["html-has-lang"].wcag, "WCAG 3.1.1");
    assert.equal(ACCESSIBILITY_RULES["meta-viewport"].wcag, "WCAG 1.4.4");

    assert.equal(computeAccessibilityPassPercent([{ outcome: "passed" }, { outcome: "failed" }]), null);
    assert.equal(computeAccessibilityPassPercent([{ outcome: "passed" }, { outcome: "passed" }, { outcome: "failed" }]), 67);

    const issue = mapFindingToIssue({ ruleId: "image-alt", title: "Images without alt text", outcome: "failed", affectedCount: 7, explanation: "7 images lack alt." });
    assert.equal(issue.severity, "serious");
    assert.ok(issue.tags.includes("WCAG 1.1.1"));
    assert.ok(issue.fix.includes("alt="));

    const verdict = buildAccessibilityVerdict({
      isCompleted: true,
      checks: [{ outcome: "passed" }, { outcome: "passed" }, { outcome: "failed" }, { outcome: "needs_review" }],
      findings: [{ ruleId: "image-alt", outcome: "failed" }, { ruleId: "skip-link", outcome: "needs_review" }],
    });
    assert.equal(verdict.passPct, 50);
    assert.equal(verdict.headline, "2 accessibility problems found, 1 of them serious");
  });
});
