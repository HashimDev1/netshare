export function validateResearchProjectForm(form) {
  const title = String(form?.title || "").trim();
  const objective = String(form?.objective || "").trim();
  const researchMode = form?.researchMode || "objective_research";
  const rawSeeds = Array.isArray(form?.seedUrls) && form.seedUrls.length > 0
    ? form.seedUrls
    : (form?.startUrl ? [form.startUrl] : []);
  const startUrl = String(rawSeeds[0] || form?.startUrl || "").trim();
  const maxPages = Number.parseInt(form?.maxPages ?? 10, 10);
  const crawlDepth = Number.parseInt(form?.crawlDepth ?? 2, 10);
  const maxCreditBudget = Number(form?.maxCreditBudget ?? 0);

  if (title.length < 3 || title.length > 180) {
    return "Project title must be between 3 and 180 characters.";
  }
  if (objective.length < 10 || objective.length > 2500) {
    return "Research objective must be between 10 and 2500 characters.";
  }
  if (researchMode === "multi_url" && rawSeeds.length === 0) {
    return "Enter at least one public HTTP or HTTPS URL for Multi-URL research.";
  }
  const urlsToCheck = rawSeeds.length > 0 ? rawSeeds : [startUrl];
  for (const candidateUrl of urlsToCheck) {
    let parsed;
    try {
      parsed = new URL(String(candidateUrl || "").trim());
    } catch {
      return `Enter a valid public HTTP or HTTPS URL${urlsToCheck.length > 1 ? ` (${candidateUrl})` : ""}.`;
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return "Only http:// and https:// public URLs are allowed.";
    }
  }
  if (!form?.targetRegion) {
    return "Select an active execution region.";
  }
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100) {
    return "Max pages must be between 1 and 100.";
  }
  if (!Number.isInteger(crawlDepth) || crawlDepth < 0 || crawlDepth > 10) {
    return "Crawl depth must be between 0 and 10.";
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
  const raw =
    err?.response?.data?.error?.message ||
    err?.response?.data?.message ||
    err?.message ||
    fallback;
  const text = String(raw || fallback);
  if (/Gemini HTTP 429|RESOURCE_EXHAUSTED|insufficient_quota|quota\s*exceeded|quota/i.test(text)) {
    return "The AI service is temporarily unavailable. You can retry or continue working with your saved research.";
  }
  return text;
}

export const PROJECT_CATEGORY_OPTIONS = [
  { value: "all", label: "All Categories" },
  { value: "competitor_intelligence", label: "Competitor Intelligence" },
  { value: "market_pricing", label: "Market & Pricing" },
  { value: "security_audit", label: "Security & SSL" },
  { value: "technical_diagnostics", label: "Technical Diagnostics" },
  { value: "content_monitoring", label: "Content Monitoring" },
  { value: "general", label: "General Research" },
];

const CATEGORY_LABEL_MAP = Object.fromEntries(
  PROJECT_CATEGORY_OPTIONS.filter((o) => o.value !== "all").map((o) => [o.value, o.label])
);

export function formatProjectCategory(category) {
  const key = String(category || "general").trim().toLowerCase();
  return CATEGORY_LABEL_MAP[key] || "General Research";
}

const SERVICE_NAME_MAP = {
  public_data_fetch: "Public Data",
  browser_page_inspect: "Page Inspection",
  ssl_certificate_check: "SSL Certificates",
  ecommerce_monitor: "E-commerce",
  regional_uptime_monitor: "Regional Uptime",
  content_change_monitor: "Content Change",
  performance_testing: "Performance",
  accessibility_testing: "Accessibility",
  localization_testing: "Localization",
  "monitor:uptime": "Regional Uptime",
  "monitor:content_change": "Content Change",
  "monitor:ecommerce": "E-commerce",
  "monitor:ssl": "SSL Certificates",
};

export function formatProjectServices(servicesUsed = []) {
  const list = Array.isArray(servicesUsed) && servicesUsed.length > 0 ? servicesUsed : ["public_data_fetch"];
  const seen = new Set();
  const labels = [];
  for (const raw of list) {
    const key = String(raw || "").trim().toLowerCase();
    const label = SERVICE_NAME_MAP[key] || "Web Research";
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels;
}

export function deriveProjectNextAction(project, { hasEligibleNodes = true } = {}) {
  if (!project?._id) return null;
  const id = encodeURIComponent(project._id);
  const status = String(project.displayStatus || project.status || "").toLowerCase();
  const docs = Number(project.collectedDocumentsCount ?? project.stats?.collectedPages ?? 0);
  const approvals = Number(project.pendingApprovalsCount || 0);
  const reports = Number(project.availableReportsCount || 0);
  const services = Array.isArray(project.servicesUsed) ? project.servicesUsed : [];
  const category = String(project.category || "").toLowerCase();
  const objective = String(project.objective || "");
  const startUrl = String(project.startUrl || "").trim();

  if (approvals > 0 || status.includes("approval")) {
    return {
      text: `Review ${approvals || 1} pending authorization before collection starts`,
      ctaLabel: "Review Approval",
      to: `/client/intelligence/projects/${id}`,
    };
  }

  if (status.includes("failed")) {
    return {
      text: hasEligibleNodes
        ? "Inspect the failed step details and retry when ready"
        : "Repeat this check when an eligible node becomes available",
      ctaLabel: "Inspect Failure",
      to: `/client/intelligence/projects/${id}`,
    };
  }

  if (docs === 0) {
    return {
      text: hasEligibleNodes
        ? "Open the project to run the initial source discovery and collection plan"
        : "Review project plan; collection can start once an eligible node comes online",
      ctaLabel: "Continue Research",
      to: `/client/intelligence/projects/${id}`,
    };
  }

  if (category === "security_audit" || services.some((s) => String(s).includes("ssl"))) {
    const qs = startUrl ? `?targetUrl=${encodeURIComponent(startUrl)}` : "";
    return {
      text: "Review recurring SSL certificate monitoring and expiration alerts",
      ctaLabel: "Review Monitoring",
      to: `/client/ssl-monitors/new${qs}`,
    };
  }

  if (
    (category === "market_pricing" || /\b(price|pricing|product|catalog|discount|stock)\b/i.test(objective)) &&
    docs <= 2
  ) {
    return {
      text: "Initial landing page captured — investigate product listing pages for pricing comparisons",
      ctaLabel: "Continue Research",
      to: `/client/intelligence/projects/${id}`,
    };
  }

  if (category === "content_monitoring" || services.some((s) => s.includes("content_change") || s.includes("ecommerce"))) {
    return {
      text: "Analyze collected snapshots and recent observations with the AI Agent",
      ctaLabel: "Ask AI",
      to: `/client/agent?importProjectId=${id}&prompt=${encodeURIComponent("Analyze previous and current observations across this project.")}`,
    };
  }

  if (reports === 0) {
    return {
      text: "Synthesize evidence findings in AI Agent or export a client-ready report",
      ctaLabel: "Ask AI",
      to: `/client/agent?importProjectId=${id}`,
    };
  }

  return {
    text: "Continue collecting linked sources or ask follow-up questions",
    ctaLabel: "Ask AI",
    to: `/client/agent?importProjectId=${id}`,
  };
}

export function formatRecentCustomerActivity({ alerts = [], projects = [], recentExports = [] } = {}) {
  const projectMap = new Map((projects || []).map((p) => [String(p._id), p]));
  const items = [];

  for (const sig of (alerts || []).slice(0, 6)) {
    const kind = String(sig.kind || "").toLowerCase();
    const titleByKind = {
      approval: "Authorization requested",
      ssl: "Certificate status warning",
      uptime: "Regional availability incident",
      content_change: "Content change detected",
      ecommerce: "Pricing or stock signal",
    };
    items.push({
      id: sig.id || `sig-${items.length}`,
      title: titleByKind[kind] || sig.title || "Monitoring signal",
      detail: sig.message || sig.title || "Open signal details to review.",
      timestamp: sig.timestamp || null,
      tone: sig.severity === "danger" ? "failed" : sig.severity === "warning" ? "pending" : "running",
      to: sig.link || "/client/notifications",
    });
  }

  for (const p of (projects || []).slice(0, 6)) {
    const status = String(p.displayStatus || p.status || "").toLowerCase();
    const docs = Number(p.collectedDocumentsCount ?? p.stats?.collectedPages ?? 0);
    let title = "Research updated";
    let tone = "running";
    if (status === "completed" || (docs > 0 && !status.includes("fail") && !status.includes("approval"))) {
      title = "Research completed";
      tone = "completed";
    } else if (status.includes("approval") || status === "planning") {
      title = "Research awaiting approval";
      tone = "pending";
    } else if (status === "collecting") {
      title = "Collection in progress";
      tone = "running";
    } else if (status === "failed") {
      title = "Research step failed";
      tone = "failed";
    }
    items.push({
      id: `proj-${p._id}`,
      title,
      detail: `${p.title || "Research Project"}${docs > 0 ? ` · ${docs} collected source${docs === 1 ? "" : "s"}` : ""}`,
      timestamp: p.lastActivityAt || p.updatedAt || null,
      tone,
      to: `/client/intelligence/projects/${p._id}`,
    });
  }

  for (const ex of (recentExports || []).slice(0, 4)) {
    const proj = projectMap.get(String(ex.projectId));
    const fmt = String(ex.format || "report").toUpperCase();
    items.push({
      id: `exp-${ex.exportId || items.length}`,
      title: "Report generated",
      detail: `${proj?.title || "Saved investigation"} · ${fmt} report ready`,
      timestamp: ex.createdAt || null,
      tone: "completed",
      to: ex.projectId ? `/client/intelligence/projects/${ex.projectId}` : "/client/results",
    });
  }

  return items
    .filter((it) => it.title)
    .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime())
    .slice(0, 6);
}

export function normalizeCompareUrls(urls = []) {
  const clean = [];
  const seen = new Set();
  for (const raw of Array.isArray(urls) ? urls : []) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (["http:", "https:"].includes(parsed.protocol) && !seen.has(parsed.href)) {
        seen.add(parsed.href);
        clean.push({ href: parsed.href, host: parsed.hostname.replace(/^www\./, "") });
      }
    } catch {
      return { error: `Invalid URL "${trimmed}". Include https:// or http://.` };
    }
  }
  return { urls: clean, error: null };
}

export function buildInvestigationPlanRoute({
  mode = "research",
  researchMode = "objective_research",
  objective = "",
  startUrl = "",
  seedUrls = [],
  compareUrls = [],
  selectedProjectIds = [],
  targetRegion = "",
  monitorService = "uptime",
  monitorIntervalMinutes = 60,
  monitorMaxRuns = 24,
  monitorCreditBudget = 120,
  inspectService = "PUBLIC_DATA_FETCH",
}) {
  const cleanObjective = String(objective || "").trim();
  const cleanUrl = String(startUrl || "").trim();
  const regionQs = targetRegion ? `&targetRegion=${encodeURIComponent(targetRegion)}` : "";

  if (mode === "monitor") {
    if (!cleanUrl) return { error: "Enter a valid HTTPS website URL to monitor." };
    try {
      const parsed = new URL(cleanUrl);
      if (!["http:", "https:"].includes(parsed.protocol)) {
        return { error: "Monitoring URLs must begin with http:// or https://." };
      }
    } catch {
      return { error: "Enter a valid website URL for monitoring." };
    }
    if (monitorService === "scheduled_research") {
      return { kind: "create_project", frequencyMinutes: Number(monitorIntervalMinutes) || 60 };
    }
    const routeByService = {
      uptime: "/client/uptime-monitors/new",
      content_change: "/client/content-monitors/new",
      ecommerce: "/client/ecommerce-monitors/new",
      ssl: "/client/ssl-monitors/new",
    };
    const base = routeByService[monitorService] || routeByService.uptime;
    const qs = new URLSearchParams({
      targetUrl: cleanUrl,
      ...(targetRegion ? { targetRegion } : {}),
      intervalMinutes: String(Number(monitorIntervalMinutes) || 60),
      maxRuns: String(Number(monitorMaxRuns) || 24),
      creditBudget: String(Number(monitorCreditBudget) || 120),
    }).toString();
    return { kind: "navigate", to: `${base}?${qs}` };
  }

  if (mode === "inspect") {
    if (inspectService === "AI_DIAGNOSTIC") {
      const prompt = cleanObjective || (cleanUrl ? `Inspect technical health, SSL, and availability for ${cleanUrl}` : "");
      if (prompt.length < 3) return { error: "Enter an inspection objective or website URL." };
      const importQs = selectedProjectIds.length ? `&importProjectIds=${encodeURIComponent(selectedProjectIds.join(","))}` : "";
      return {
        kind: "agent",
        prompt,
        to: `/client/agent?prompt=${encodeURIComponent(prompt)}${importQs}`,
      };
    }
    if (!cleanUrl) return { error: "Enter a target website URL to inspect." };
    if (inspectService === "SSL_CERTIFICATE_CHECK") {
      return {
        kind: "navigate",
        to: `/client/ssl-monitors/new?targetUrl=${encodeURIComponent(cleanUrl)}${regionQs}`,
      };
    }
    return {
      kind: "navigate",
      to: `/client/submit-task?serviceType=${encodeURIComponent(inspectService)}&targetUrl=${encodeURIComponent(cleanUrl)}${regionQs}`,
    };
  }

  if (mode === "compare") {
    const normalized = normalizeCompareUrls(compareUrls);
    if (normalized.error) return { error: normalized.error };
    const urls = normalized.urls;
    const projIds = Array.isArray(selectedProjectIds) ? selectedProjectIds.filter(Boolean) : [];
    if (urls.length < 2 && projIds.length < 2 && !(urls.length >= 1 && projIds.length >= 1) && cleanObjective.length < 5) {
      return { error: "Add at least two source URLs, two saved projects, or describe the comparison objective." };
    }
    const parts = [];
    if (cleanObjective) parts.push(cleanObjective);
    if (urls.length > 0) parts.push(`Compare sources:\n${urls.map((u, idx) => `${idx + 1}. ${u.href}`).join("\n")}`);
    if (targetRegion) parts.push(`Preferred execution region: ${targetRegion}`);
    const prompt = parts.join("\n\n");
    const importQs = projIds.length ? `&importProjectIds=${encodeURIComponent(projIds.join(","))}` : "";
    return {
      kind: "agent",
      prompt,
      importedProjectIds: projIds,
      to: `/client/agent?prompt=${encodeURIComponent(prompt)}${importQs}`,
    };
  }

  // Default: research
  const hasSeedUrls = Array.isArray(seedUrls) && seedUrls.some((u) => String(u || "").trim());
  if (cleanUrl || (researchMode === "multi_url" && hasSeedUrls)) {
    return { kind: "create_project", frequencyMinutes: null };
  }
  if (cleanObjective.length < 3) {
    return { error: "Enter a research objective or a target website URL." };
  }
  const importQs = selectedProjectIds.length ? `&importProjectIds=${encodeURIComponent(selectedProjectIds.join(","))}` : "";
  return {
    kind: "agent",
    prompt: cleanObjective,
    importedProjectIds: selectedProjectIds,
    to: `/client/agent?prompt=${encodeURIComponent(cleanObjective)}${importQs}`,
  };
}
