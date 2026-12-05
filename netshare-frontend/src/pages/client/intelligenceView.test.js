import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractIntelligenceApiError,
  formatApprovalCountdown,
  getAiCapabilityDisclosure,
  getApprovalPolicySummary,
  parseSseEventBlock,
  validateResearchProjectForm,
} from "./intelligenceView.js";

describe("Intelligence workspace view helpers", () => {
  it("validates public project form inputs cleanly", () => {
    assert.match(validateResearchProjectForm({ title: "A", objective: "long enough objective", startUrl: "https://example.com", targetRegion: "Pakistan" }), /title/i);
    assert.match(validateResearchProjectForm({ title: "Research", objective: "short", startUrl: "https://example.com", targetRegion: "Pakistan" }), /objective/i);
    assert.match(validateResearchProjectForm({ title: "Research", objective: "Collect phone pricing", startUrl: "ftp://example.com", targetRegion: "Pakistan" }), /http/i);
    assert.equal(validateResearchProjectForm({
      title: "Pakistan Smartphone Pricing",
      objective: "Compare public prices across stores.",
      startUrl: "https://example.com/phones",
      targetRegion: "Pakistan",
      maxPages: 15,
      crawlDepth: 2,
      maxCreditBudget: 200,
    }), null);
  });

  it("formats 3-minute approval countdown and policy guidance accurately", () => {
    const now = Date.now();
    assert.equal(formatApprovalCountdown(new Date(now + 125_000).toISOString(), now), "2:05");
    assert.equal(formatApprovalCountdown(new Date(now - 1000).toISOString(), now), "Expired");
    assert.match(getApprovalPolicySummary({ largeSpendRequired: true, autoApproveEligible: true }), /manual confirmation required/i);
    assert.match(getApprovalPolicySummary({ largeSpendRequired: false, autoApproveEligible: true }), /after 3m unless rejected/i);
  });

  it("discloses AI capability mode and configuration validation issues honestly", () => {
    const local = getAiCapabilityDisclosure({ externalConfigured: false, capabilities: {} });
    assert.equal(local.external, false);
    assert.match(local.label, /Deterministic Local/i);

    const ext = getAiCapabilityDisclosure({ externalConfigured: true, provider: "gemini", model: "gemini-2.5-flash" });
    assert.equal(ext.external, true);
    assert.match(ext.label, /gemini/i);

    const misconfigured = getAiCapabilityDisclosure({
      externalConfigured: false,
      configurationValidation: { valid: false, errors: ["Missing GEMINI_API_KEY."] },
    });
    assert.equal(misconfigured.external, false);
    assert.match(misconfigured.detail, /Missing GEMINI_API_KEY/);
  });

  it("parses SSE streaming event blocks accurately", () => {
    const deltaEvt = parseSseEventBlock('event: delta\ndata: {"delta":"Hello **world**"}');
    assert.deepEqual(deltaEvt, { eventName: "delta", payload: { delta: "Hello **world**" } });

    const doneEvt = parseSseEventBlock('event: complete\ndata: {"ok":true}');
    assert.deepEqual(doneEvt, { eventName: "complete", payload: { ok: true } });

    assert.equal(parseSseEventBlock(""), null);
  });

  it("extracts nested NetShare error envelope messages before generic fallbacks", () => {
    assert.equal(
      extractIntelligenceApiError({ response: { data: { error: { message: "Estimated cost exceeds budget" } } } }, "Fallback"),
      "Estimated cost exceeds budget"
    );
    assert.equal(
      extractIntelligenceApiError({ response: { data: { message: "Top level msg" } } }, "Fallback"),
      "Top level msg"
    );
    assert.equal(extractIntelligenceApiError({}, "Fallback"), "Fallback");
  });
});
