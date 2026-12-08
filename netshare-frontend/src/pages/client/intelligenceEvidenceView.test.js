import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  filterEvidence,
  formatCollectionMethod,
  formatEvidenceQuality,
  formatResearchState,
  formatToolCategoryBadge,
  formatToolCost,
} from "./intelligenceEvidenceView.js";

describe("Intelligence evidence & state view helpers", () => {
  it("formats research run states into readable labels and tones", () => {
    assert.deepEqual(formatResearchState("understanding_request"), { label: "Understanding request", tone: "cyan", detail: "" });
    assert.deepEqual(formatResearchState("research_plan_created"), { label: "Research plan created", tone: "cyan", detail: "" });
    assert.deepEqual(formatResearchState("analyzing"), { label: "Analyzing findings", tone: "cyan", detail: "" });
    assert.deepEqual(formatResearchState("awaiting_approval"), { label: "Waiting for authorization", tone: "warn", detail: "" });
    assert.deepEqual(formatResearchState("waiting_for_eligible_nodes"), { label: "Waiting for eligible nodes", tone: "cyan", detail: "" });
    assert.deepEqual(formatResearchState("executing_service"), { label: "Executing service", tone: "cyan", detail: "" });
    assert.deepEqual(formatResearchState("completed"), { label: "Completed", tone: "emerald", detail: "" });
    assert.deepEqual(formatResearchState("failed"), { label: "Failed", tone: "danger", detail: "" });
    const custom = formatResearchState({ state: "partially_completed", label: "Partial (2 docs)", detail: "1 task failed" });
    assert.equal(custom.label, "Partial (2 docs)");
    assert.equal(custom.tone, "warn");
    assert.equal(custom.detail, "1 task failed");
  });

  it("formats collection methods and quality tooltips clearly", () => {
    assert.equal(formatCollectionMethod("android_node_public_data_fetch"), "Android Node (Public Data Fetch)");
    assert.equal(formatCollectionMethod("unattributed"), "Unattributed Source");
    const high = formatEvidenceQuality({ level: "high", meaning: "Completeness only" });
    assert.equal(high.label, "Quality: high");
    assert.equal(high.tone, "emerald");
    assert.equal(high.title, "Completeness only");
    const low = formatEvidenceQuality({ level: "low" });
    assert.equal(low.tone, "warn");
    assert.match(low.title, /not a measure of factual accuracy/i);
  });

  it("formats tool cost models consistently", () => {
    assert.equal(formatToolCost({ type: "free" }), "Free");
    assert.equal(formatToolCost(null), "Free");
    assert.equal(formatToolCost({ type: "per_task_quote", approvalRequired: true }), "Paid · approval required");
    assert.equal(formatToolCost({ type: "recurring_manual_confirmation" }), "Recurring · manual confirmation");
    assert.deepEqual(formatToolCategoryBadge({ toolGroup: "category_a_collection" }), { label: "Cat A · Node Collection", tone: "cyan" });
    assert.deepEqual(formatToolCategoryBadge({ toolGroup: "category_b_client_intelligence" }), { label: "Cat B · Offline Client Data", tone: "emerald" });
  });

  it("filters evidence items across title, url, website, and excerpt", () => {
    const items = [
      { evidenceId: "EV-11112222", title: "Laptop Pricing", sourceUrl: "https://shop.pk/laptops", website: "shop.pk", excerpt: "Rs. 145,000" },
      { evidenceId: "EV-33334444", title: "Return Policy", sourceUrl: "https://shop.pk/returns", website: "shop.pk", excerpt: "7 days replacement" },
    ];
    assert.equal(filterEvidence(items, "").length, 2);
    assert.equal(filterEvidence(items, "145,000").length, 1);
    assert.equal(filterEvidence(items, "returns")[0].evidenceId, "EV-33334444");
    assert.equal(filterEvidence(items, "nonexistent").length, 0);
  });
});
