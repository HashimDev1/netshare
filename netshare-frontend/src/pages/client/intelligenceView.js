export function validateResearchProjectForm(form) {
  const title = String(form?.title || "").trim();
  const objective = String(form?.objective || "").trim();
  const startUrl = String(form?.startUrl || "").trim();
  const maxPages = Number.parseInt(form?.maxPages ?? 15, 10);
  const crawlDepth = Number.parseInt(form?.crawlDepth ?? 1, 10);
  const maxCreditBudget = Number(form?.maxCreditBudget ?? 0);

  if (title.length < 3 || title.length > 180) {
    return "Project title must be between 3 and 180 characters.";
  }
  if (objective.length < 10 || objective.length > 2500) {
    return "Research objective must be between 10 and 2500 characters.";
  }
  let parsed;
  try {
    parsed = new URL(startUrl);
  } catch {
    return "Enter a valid public HTTP or HTTPS starting URL.";
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return "Only http:// and https:// public URLs are allowed.";
  }
  if (!form?.targetRegion) {
    return "Select an active execution region.";
  }
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100) {
    return "Max pages must be between 1 and 100.";
  }
  if (!Number.isInteger(crawlDepth) || crawlDepth < 0 || crawlDepth > 3) {
    return "Crawl depth must be between 0 and 3.";
  }
  if (!Number.isFinite(maxCreditBudget) || maxCreditBudget < 0 || maxCreditBudget > 100000) {
    return "Credit budget must be between 0 and 100,000.";
  }
  return null;
}

export function formatApprovalCountdown(expiresAt, nowMs = Date.now()) {
  if (!expiresAt) return "Unknown";
  const remainingMs = new Date(expiresAt).getTime() - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return "Expired";
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function getApprovalPolicySummary(approval) {
  if (!approval) return "";
  if (approval.largeSpendRequired) {
    return "Large or sensitive spend — manual confirmation required regardless of auto-approval settings.";
  }
  if (approval.autoApproveEligible) {
    return "Auto-approval opt-in is active — executes automatically after 3m unless rejected.";
  }
  return "Manual confirmation required — expires safely after 3m without spending credits.";
}

export function getAiCapabilityDisclosure(aiHealth) {
  if (!aiHealth) return { label: "Checking AI status", external: false, detail: "" };
  const configIssues = [
    ...(Array.isArray(aiHealth?.configurationValidation?.errors) ? aiHealth.configurationValidation.errors : []),
    ...(Array.isArray(aiHealth?.configurationValidation?.issues) ? aiHealth.configurationValidation.issues : []),
  ];
  if (configIssues.length > 0 && !aiHealth.externalConfigured) {
    return {
      label: "AI Configuration Attention Required",
      external: false,
      detail: configIssues.join(" "),
      issues: configIssues,
    };
  }
  if (aiHealth.externalConfigured) {
    return {
      label: `Hybrid AI Active (${aiHealth.provider} · ${aiHealth.model})`,
      external: true,
      detail: "External generative AI synthesis is active with strict collection-evidence citation rules and local deterministic fallback.",
      issues: configIssues,
    };
  }
  return {
    label: "Deterministic Local Evidence Engine Active",
    external: false,
    detail: aiHealth.capabilities?.limitation ||
      "No external LLM API key is configured; search, structured field comparison, change detection, and planning run locally.",
    issues: [],
  };
}

export function parseSseEventBlock(block) {
  const lines = String(block || "").split(/\r?\n/);
  let eventName = "message";
  const dataLines = [];
  for (const line of lines) {
    if (line.startsWith("event:")) eventName = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length) return null;
  const raw = dataLines.join("\n");
  let payload = raw;
  try {
    payload = JSON.parse(raw);
  } catch {
    // Keep string payload if non-JSON
  }
  return { eventName, payload };
}

export function extractIntelligenceApiError(err, fallback = "Operation failed.") {
  return (
    err?.response?.data?.error?.message ||
    err?.response?.data?.message ||
    err?.message ||
    fallback
  );
}
