const RESEARCH_STATE_META = {
  created: { label: "Created", tone: "neutral" },
  understanding_request: { label: "Understanding request", tone: "cyan" },
  research_plan_created: { label: "Research plan created", tone: "cyan" },
  planning: { label: "Planning", tone: "cyan" },
  waiting_for_authorization: { label: "Waiting for authorization", tone: "warn" },
  awaiting_approval: { label: "Waiting for authorization", tone: "warn" },
  waiting_for_eligible_nodes: { label: "Waiting for eligible nodes", tone: "cyan" },
  queued: { label: "Waiting for eligible nodes", tone: "cyan" },
  executing_service: { label: "Executing service", tone: "cyan" },
  running: { label: "Executing service", tone: "cyan" },
  collecting_evidence: { label: "Collecting evidence", tone: "cyan" },
  analyzing_findings: { label: "Analyzing findings", tone: "cyan" },
  analyzing: { label: "Analyzing findings", tone: "cyan" },
  completed: { label: "Completed", tone: "emerald" },
  partially_completed: { label: "Partially completed", tone: "warn" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "danger" },
  expired: { label: "Expired", tone: "warn" },
};

const COLLECTION_METHOD_LABELS = {
  android_node_public_data_fetch: "Android Node (Public Data Fetch)",
  android_node_document_fetch: "Android Node (Document Fetch)",
  android_node_browser_inspect: "Android Node (Browser Inspect)",
  android_node_ssl_check: "Android Node (SSL Check)",
  public_data_fetch: "Public Data Fetch",
  intelligence_document_fetch: "Document Fetch",
  cache_reuse: "Cached Project Evidence",
  unattributed: "Unattributed Source",
};

export function formatResearchState(state) {
  const rawKey = typeof state === "string" ? state : state?.state;
  const key = String(rawKey || "created").trim().toLowerCase();
  const base = RESEARCH_STATE_META[key] || { label: key || "Created", tone: "neutral" };
  const customLabel = typeof state === "object" && state?.label ? state.label : base.label;
  return {
    label: customLabel,
    tone: base.tone,
    detail: typeof state === "object" && state?.detail ? state.detail : "",
  };
}

export function formatCollectionMethod(method) {
  const key = String(method || "unattributed").trim().toLowerCase();
  return COLLECTION_METHOD_LABELS[key] || String(method || "Unknown method");
}

export function formatEvidenceQuality(quality) {
  const level = String(quality?.level || "low").trim().toLowerCase();
  const tone = level === "high" ? "emerald" : level === "medium" ? "cyan" : "warn";
  const label = `Quality: ${level}`;
  return {
    label,
    tone,
    title: quality?.meaning || "Extraction completeness indicator only — not a measure of factual accuracy.",
  };
}

export function formatToolCost(costModel) {
  if (!costModel || costModel.type === "free") return "Free";
  if (costModel.type === "recurring_manual_confirmation") return "Recurring · manual confirmation";
  return "Paid · approval required";
}

export function formatToolCategoryBadge(toolDef) {
  if (toolDef?.toolGroup === "category_a_collection" || toolDef?.requiresDistributedNode) {
    return { label: "Cat A · Node Collection", tone: "cyan" };
  }
  return { label: "Cat B · Offline Client Data", tone: "emerald" };
}

export function filterEvidence(items = [], query = "") {
  const list = Array.isArray(items) ? items : [];
  const q = String(query || "").trim().toLowerCase();
  if (!q) return list;
  return list.filter((item) => {
    const haystack = [
      item?.title,
      item?.sourceUrl,
      item?.website,
      item?.excerpt,
      item?.evidenceId,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}
