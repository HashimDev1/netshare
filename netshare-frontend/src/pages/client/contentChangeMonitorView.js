import { isAllowedDevLocalhostUrl } from "../../utils/devUrlValidation.js";

export const CONTENT_CHANGE_MONITOR = "CONTENT_CHANGE_MONITOR";

export const CONTENT_CHANGE_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  maxRuns: 500,
  maxBudgetCredits: 50000,
  maxPayloadBytes: 16384,
});

export const CONTENT_OBJECTIVE_CATEGORIES = Object.freeze([
  { value: "general", label: "General Content Changes" },
  { value: "competitor_pricing", label: "Competitor Pricing" },
  { value: "product_launches", label: "Product Launches" },
  { value: "product_availability", label: "Product Availability" },
  { value: "new_articles", label: "New Articles & Blog Posts" },
  { value: "documentation_updates", label: "Documentation Updates" },
  { value: "policy_changes", label: "Policy & Legal Changes" },
  { value: "public_announcements", label: "Public Announcements" },
  { value: "section_monitoring", label: "Selected Section Only" },
]);

export const CONTENT_CHANGE_SENSITIVITIES = Object.freeze([
  { value: "low", label: "Low — Major changes & price shifts" },
  { value: "medium", label: "Medium — Meaningful text updates" },
  { value: "high", label: "High — Include minor wording edits" },
]);

export function formatObjectiveLabel(category) {
  const found = CONTENT_OBJECTIVE_CATEGORIES.find((c) => c.value === category);
  return found ? found.label : "General Content Changes";
}

export function isContentChangeMonitorCreationEnabled(capabilities) {
  return (
    capabilities?.contentChangeMonitorEnabled === true &&
    capabilities?.publicDataFetchEnabled === true
  );
}

export function generateContentChangeIdempotencyKey() {
  const nonce = Math.random().toString(36).substring(2, 10);
  return `ccm-${Date.now()}-${nonce}`;
}

export function validateContentChangeUrl(url) {
  if (typeof url !== "string" || !url.trim()) {
    return { valid: false, error: "Target URL is required." };
  }
  const trimmed = url.trim();
  if (trimmed.length > 2048) {
    return { valid: false, error: "Target URL must not exceed 2048 characters." };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "Target URL is malformed." };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: "Target URL must not contain credentials." };
  }
  if (parsed.hash) {
    return { valid: false, error: "Target URL must not contain URL fragments (#)." };
  }
  if (isAllowedDevLocalhostUrl(parsed)) {
    return { valid: true, url: parsed.toString() };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, error: "Target URL must use https:// protocol." };
  }
  if (parsed.port && parsed.port !== "443") {
    return { valid: false, error: "Target URL must use default HTTPS port 443." };
  }
  return { valid: true, url: parsed.toString() };
}

export function validateContentChangeInput(input, perRunCredits = null) {
  const errors = {};
  const urlCheck = validateContentChangeUrl(input?.targetUrl);
  if (!urlCheck.valid) {
    errors.targetUrl = urlCheck.error;
  }

  if (!input?.targetRegion || typeof input.targetRegion !== "string" || !input.targetRegion.trim()) {
    errors.targetRegion = "Target region is required.";
  }

  const interval = Number(input?.intervalMinutes);
  if (
    !Number.isInteger(interval) ||
    interval < CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes ||
    interval > CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes
  ) {
    errors.intervalMinutes = `Interval must be between ${CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes} and ${CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes} minutes.`;
  }

  const runs = Number(input?.maxRuns);
  if (!Number.isInteger(runs) || runs < 1 || runs > CONTENT_CHANGE_MONITOR_LIMITS.maxRuns) {
    errors.maxRuns = `Maximum runs must be between 1 and ${CONTENT_CHANGE_MONITOR_LIMITS.maxRuns}.`;
  }

  const budget = Number(input?.creditBudget);
  if (!Number.isInteger(budget) || budget < 1 || budget > CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits) {
    errors.creditBudget = `Credit budget must be an integer between 1 and ${CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits}.`;
  } else if (perRunCredits != null && Number.isInteger(perRunCredits) && perRunCredits > 0) {
    if (budget < perRunCredits) {
      errors.creditBudget = `Credit budget must cover at least 1 run (${perRunCredits} credits).`;
    } else if (Number.isInteger(runs) && runs > 0 && budget > perRunCredits * runs) {
      errors.creditBudget = `Credit budget cannot exceed ${perRunCredits * runs} credits (${runs} runs × ${perRunCredits} credits).`;
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export function formatLatency(value) {
  if (value == null || !Number.isFinite(Number(value))) {
    return "--";
  }
  return `${Math.round(Number(value))} ms`;
}

export function formatHash(hash, length = 12) {
  if (!hash || typeof hash !== "string") return "--";
  if (hash.length <= length) return hash;
  return `${hash.substring(0, length)}...`;
}

export function getRunStatusMeta(status) {
  switch (status) {
    case "first_observation":
      return {
        label: "FIRST OBSERVATION",
        className: "badge-first-obs",
        description: "Baseline content established",
      };
    case "no_change":
      return {
        label: "NO CHANGE",
        className: "badge-no-change",
        description: "Content matches baseline",
      };
    case "changed":
      return {
        label: "CONTENT CHANGED",
        className: "badge-changed",
        description: "SHA-256 differs from baseline",
      };
    case "failed":
      return {
        label: "FETCH FAILED",
        className: "badge-failed",
        description: "Transport or HTTP failure",
      };
    case "queued":
      return {
        label: "QUEUED",
        className: "badge-queued",
        description: "Pending node dispatch",
      };
    case "running":
      return {
        label: "RUNNING",
        className: "badge-running",
        description: "In-flight execution",
      };
    case "cancelled":
      return {
        label: "CANCELLED",
        className: "badge-cancelled",
        description: "Cancelled before dispatch",
      };
    default:
      return {
        label: (status || "UNKNOWN").toUpperCase(),
        className: "badge-default",
        description: "Unknown execution status",
      };
  }
}

export function getMonitorLifecycleActions(status) {
  return {
    canPause: status === "active",
    canResume: status === "paused",
    canCancel: status === "active" || status === "paused",
  };
}

export function getMonitorStatusMeta(status) {
  switch (status) {
    case "active":
      return { label: "Active", className: "badge-active", canCancel: true };
    case "paused":
      return { label: "Paused", className: "badge-pending", canCancel: true };
    case "completed":
      return { label: "Completed", className: "badge-completed", canCancel: false };
    case "budget_exhausted":
      return { label: "Budget Exhausted", className: "badge-exhausted", canCancel: false };
    case "cancelled":
      return { label: "Cancelled", className: "badge-cancelled", canCancel: false };
    default:
      return { label: status || "Unknown", className: "badge-default", canCancel: false };
  }
}

export function getChangeStatusMeta(changeStatus, totalChanges = 0, { completedRuns = null, baselineContentHash = null } = {}) {
  if (!changeStatus && !baselineContentHash) {
    return {
      label: "Awaiting Baseline",
      className: "change-pending",
      detail: "No valid observations yet",
    };
  }
  if ((baselineContentHash && (completedRuns === 1 || (!changeStatus && completedRuns === 0))) || (changeStatus === "no_change" && completedRuns === 1 && totalChanges === 0)) {
    return {
      label: "Baseline Created",
      className: "change-intact",
      detail: "Initial baseline snapshot captured; waiting for next comparison check",
    };
  }
  if (changeStatus === "no_change") {
    return {
      label: "Baseline Intact",
      className: "change-intact",
      detail: "Content matches baseline",
    };
  }
  if (changeStatus === "changed") {
    return {
      label: `Changed (${totalChanges})`,
      className: "change-detected",
      detail: `${totalChanges} change event${totalChanges === 1 ? "" : "s"} detected`,
    };
  }
  return {
    label: changeStatus || "Awaiting Baseline",
    className: "change-default",
    detail: "",
  };
}

export function buildContentFindingSummary(monitor, runs = []) {
  if (!monitor) return null;
  const isBaselineOnly =
    Boolean(monitor.baselineContentHash) &&
    (monitor.completedRuns || 0) <= 1 &&
    (monitor.totalChanges || 0) === 0;
  const latestChanged = runs.find((r) => r.status === "changed") || null;
  const latestDiff = monitor.lastDiffSummary || latestChanged || null;
  const latestRun = runs[0] || null;

  if (!monitor.baselineContentHash) {
    return {
      tone: "neutral",
      headline: "Awaiting first baseline snapshot",
      relevance: "No valid snapshot has been collected yet.",
      action: "Wait for the first check or click Check Now to establish the baseline.",
      observedAt: monitor.lastRunAt || null,
      diffHunks: [],
      priceDelta: null,
      matchedKeywords: [],
    };
  }
  if (isBaselineOnly) {
    return {
      tone: "good",
      headline: "Baseline created — ready for change detection",
      relevance: "The first successful check captures a clean normalized baseline without flagging an initial change.",
      action: "Subsequent checks will report meaningful additions, removals, or price updates against this baseline.",
      observedAt: monitor.baselineObservedAt || monitor.lastRunAt || null,
      diffHunks: [],
      priceDelta: null,
      matchedKeywords: [],
    };
  }
  if (monitor.changeStatus === "changed" || latestDiff?.headline) {
    return {
      tone: "warn",
      headline: latestDiff?.headline || monitor.lastMeaningfulSummary || `${monitor.lastChangeCategory || "Content"} update detected`,
      relevance: latestDiff?.relevanceReason || `Matches ${formatObjectiveLabel(monitor.objectiveCategory)} monitoring criteria.`,
      action: latestDiff?.recommendedAction || "Inspect the Before vs After comparison below to review exact text changes.",
      observedAt: latestDiff?.observedAt || latestRun?.completedAt || monitor.lastRunAt || null,
      diffHunks: Array.isArray(latestDiff?.diffHunks) ? latestDiff.diffHunks : [],
      priceDelta: latestDiff?.priceDelta || null,
      matchedKeywords: Array.isArray(latestDiff?.matchedKeywords) ? latestDiff.matchedKeywords : [],
    };
  }
  return {
    tone: "good",
    headline: "No meaningful change detected",
    relevance: latestRun?.visualOrNoiseOnly
      ? "Only formatting changed. Normalized content matches the stored baseline."
      : "Monitored content matches the stored baseline.",
    action: "No action needed; monitoring continues automatically on schedule.",
    observedAt: monitor.lastRunAt || null,
    diffHunks: [],
    priceDelta: null,
    matchedKeywords: [],
  };
}

/** Totals for the list page. Counts come from the stored checks in each monitor's `activity`. */
export function summarizeContentDashboard(monitors = []) {
  const rows = Array.isArray(monitors) ? monitors : [];
  const sum = (key) => rows.reduce((total, m) => total + Number(m?.activity?.[key] || 0), 0);
  return {
    monitors: rows.length,
    active: rows.filter((m) => m?.status === "active").length,
    changes24h: sum("changes24h"),
    highImportance24h: sum("highImportance24h"),
    failed24h: sum("failed24h"),
  };
}

/** Last stored change of a monitor, or null when nothing has changed yet. */
export function getLastChange(monitor) {
  const diff = monitor?.lastDiffSummary;
  if (!diff?.headline) return null;
  return {
    headline: diff.headline,
    importance: formatImportanceBadge(diff.importance || monitor.lastChangeImportance),
    at: diff.observedAt || null,
  };
}

/** Starting points for a first monitor. They only fill in the form; the client still enters the address. */
export const CONTENT_MONITOR_PRESETS = Object.freeze([
  { id: "competitor_pricing", title: "Competitor pricing page", description: "Get told when a price or plan changes. Example: example.com/pricing", params: { name: "Competitor pricing", objectiveCategory: "competitor_pricing", intervalMinutes: "360" } },
  { id: "new_articles", title: "News or blog page", description: "See new posts without visiting the page. Example: example.com/blog", params: { name: "News page", objectiveCategory: "new_articles", intervalMinutes: "60" } },
  { id: "job_listings", title: "Job listings page", description: "Notice new and removed openings. Example: example.com/careers", params: { name: "Job listings", objectiveCategory: "public_announcements", intervalMinutes: "720" } },
]);

export function escapeRegex(value) {
  return String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function splitKeywordHighlights(text, keywords = []) {
  const source = String(text ?? "");
  const clean = (Array.isArray(keywords) ? keywords : [])
    .map((k) => String(k || "").trim())
    .filter(Boolean);
  if (!source || clean.length === 0) return [{ text: source, matched: false }];
  // Whole words only, the same rule the monitor uses to decide that a keyword matched.
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${clean.map(escapeRegex).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const lowerSet = new Set(clean.map((k) => k.toLowerCase()));
  return source
    .split(pattern)
    .filter((part) => part.length > 0)
    .map((part) => ({ text: part, matched: lowerSet.has(part.toLowerCase()) }));
}

export function formatImportanceBadge(importance) {
  const key = String(importance || "").trim().toLowerCase();
  if (key === "critical" || key === "high") {
    return { label: key.toUpperCase(), tone: "warn" };
  }
  if (key === "medium" || key === "med") {
    return { label: "MEDIUM", tone: "warn" };
  }
  if (key === "low") {
    return { label: "LOW", tone: "neutral" };
  }
  return null;
}

export function computeDiffStats(diffHunks = []) {
  const hunks = Array.isArray(diffHunks) ? diffHunks : [];
  let addedLines = 0;
  let removedLines = 0;
  for (const h of hunks) {
    if (h?.before) removedLines += String(h.before).split(/\r?\n/).length;
    if (h?.after) addedLines += String(h.after).split(/\r?\n/).length;
  }
  return { addedLines, removedLines, changeCount: hunks.length };
}

export function formatUnifiedDiffText(diffHunks = []) {
  const hunks = Array.isArray(diffHunks) ? diffHunks : [];
  if (!hunks.length) return "";
  const out = [];
  hunks.forEach((h, idx) => {
    out.push(h?.section ? `@@ ${h.section} @@` : `@@ Change ${idx + 1} @@`);
    if (h?.before) {
      String(h.before).split(/\r?\n/).forEach((line) => out.push(`- ${line}`));
    }
    if (h?.after) {
      String(h.after).split(/\r?\n/).forEach((line) => out.push(`+ ${line}`));
    }
  });
  return out.join("\n");
}

export function computeContentVerdict(monitor, runs = []) {
  if (!monitor) return null;
  const safeRuns = Array.isArray(runs) ? runs : [];
  const latestChanged = safeRuns.find((r) => r.status === "changed") || null;
  const latestRun = safeRuns[0] || null;
  const lastDiff = monitor.lastDiffSummary || latestChanged || null;
  const isBaselineOnly =
    Boolean(monitor.baselineContentHash) &&
    (monitor.completedRuns || 0) <= 1 &&
    (monitor.totalChanges || 0) === 0;

  if (!monitor.baselineContentHash) {
    return {
      tone: "neutral",
      badge: "WAIT",
      headline: "Awaiting first baseline snapshot",
      explanation: "No valid snapshot has been collected yet.",
      keywords: [],
      chips: [],
      recommendedAction: "Wait for the first check or click Check Now to establish the baseline.",
      diffHunks: [],
    };
  }

  if (isBaselineOnly) {
    return {
      tone: "good",
      badge: "BASE",
      headline: "First snapshot saved — baseline ready",
      explanation: "A subsequent check is required before changes can be reported.",
      keywords: [],
      chips: [monitor.baselineObservedAt ? `Saved ${new Date(monitor.baselineObservedAt).toLocaleString()}` : null].filter(Boolean),
      recommendedAction: "Run Check Now or wait for the next scheduled interval to compare against this baseline.",
      diffHunks: [],
    };
  }

  if (latestRun?.visualOrNoiseOnly && monitor.changeStatus !== "changed") {
    return {
      tone: "good",
      badge: "NOISE",
      headline: "Only formatting changed",
      explanation: "Dynamic markup or layout attributes differed, but normalized text matches the baseline.",
      keywords: [],
      chips: [latestRun.completedAt ? `Checked ${new Date(latestRun.completedAt).toLocaleString()}` : null].filter(Boolean),
      recommendedAction: "No action needed; formatting-only changes are filtered out.",
      diffHunks: [],
    };
  }

  if (monitor.changeStatus === "changed" || latestChanged || lastDiff?.headline) {
    const importanceRaw = lastDiff?.importance || lastDiff?.changeImportance || latestChanged?.changeImportance || monitor.lastChangeImportance || null;
    const imp = formatImportanceBadge(importanceRaw);
    const diffHunks = Array.isArray(lastDiff?.diffHunks) ? lastDiff.diffHunks : (Array.isArray(latestChanged?.diffHunks) ? latestChanged.diffHunks : []);
    const { addedLines, removedLines } = computeDiffStats(diffHunks);
    const keywords = Array.isArray(lastDiff?.matchedKeywords)
      ? lastDiff.matchedKeywords
      : (Array.isArray(latestChanged?.matchedKeywords) ? latestChanged.matchedKeywords : []);
    const detectedAt = lastDiff?.observedAt || latestChanged?.completedAt || monitor.lastRunAt || null;
    const category = lastDiff?.category || lastDiff?.changeCategory || latestChanged?.changeCategory || monitor.lastChangeCategory || null;
    const onlyFormatting = Boolean(lastDiff?.visualOrNoiseOnly || latestChanged?.visualOrNoiseOnly);

    const chips = [
      category ? category.replaceAll("_", " ") : null,
      detectedAt ? `Detected ${new Date(detectedAt).toLocaleString()}` : null,
      (addedLines > 0 || removedLines > 0) ? `+${addedLines} / −${removedLines} lines` : null,
    ].filter(Boolean);

    return {
      tone: imp?.tone || "warn",
      badge: imp?.label || "CHG",
      headline: onlyFormatting
        ? "Only formatting changed"
        : (lastDiff?.headline || latestChanged?.headline || monitor.lastMeaningfulSummary || `${category || "Content"} update detected`),
      explanation: onlyFormatting
        ? "Formatting or non-content markup changed without altering meaningful text."
        : (lastDiff?.meaningfulSummary || latestChanged?.meaningfulSummary || monitor.lastMeaningfulSummary || lastDiff?.relevanceReason || null),
      keywords,
      chips,
      recommendedAction: lastDiff?.recommendedAction || latestChanged?.recommendedAction || null,
      diffHunks,
      priceDelta: lastDiff?.priceDelta || latestChanged?.priceDelta || null,
    };
  }

  return {
    tone: "good",
    badge: "OK",
    headline: "No meaningful change detected",
    explanation: "Monitored content matches the stored baseline.",
    keywords: [],
    chips: [monitor.lastRunAt ? `Checked ${new Date(monitor.lastRunAt).toLocaleString()}` : null].filter(Boolean),
    recommendedAction: "No action needed; monitoring continues on schedule.",
    diffHunks: [],
  };
}

export function buildCollapsedContentTimeline(runs = []) {
  const orderedDesc = [...(Array.isArray(runs) ? runs : [])]
    .sort((a, b) => (b.sequence || 0) - (a.sequence || 0));
  const items = [];
  let unchangedBucket = [];

  const flushUnchanged = () => {
    if (!unchangedBucket.length) return;
    const newest = unchangedBucket[0];
    const oldest = unchangedBucket[unchangedBucket.length - 1];
    const rangeStart = oldest.completedAt || oldest.scheduledAt;
    const rangeEnd = newest.completedAt || newest.scheduledAt;
    const timeLabel = rangeStart && rangeEnd && new Date(rangeStart).toDateString() !== new Date(rangeEnd).toDateString()
      ? `${new Date(rangeStart).toLocaleDateString([], { month: "short", day: "numeric" })} – ${new Date(rangeEnd).toLocaleDateString([], { month: "short", day: "numeric" })}`
      : (rangeEnd ? new Date(rangeEnd).toLocaleDateString([], { month: "short", day: "numeric" }) : null);
    items.push({
      id: `unchanged-${oldest.sequence}-${newest.sequence}`,
      tone: "neutral",
      title: `${unchangedBucket.length} check${unchangedBucket.length === 1 ? "" : "s"}, no change`,
      sub: null,
      time: timeLabel,
    });
    unchangedBucket = [];
  };

  for (const run of orderedDesc) {
    if (run.status === "no_change") {
      unchangedBucket.push(run);
      continue;
    }
    flushUnchanged();
    const when = run.completedAt || run.scheduledAt
      ? new Date(run.completedAt || run.scheduledAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
      : null;

    if (run.status === "changed") {
      const imp = formatImportanceBadge(run.changeImportance);
      const { addedLines, removedLines } = computeDiffStats(run.diffHunks || []);
      const subParts = [
        imp ? imp.label : null,
        run.changeCategory ? run.changeCategory.replaceAll("_", " ") : null,
        (addedLines > 0 || removedLines > 0) ? `+${addedLines} / −${removedLines} lines` : null,
        run.visualOrNoiseOnly ? "Only formatting changed" : null,
      ].filter(Boolean);
      items.push({
        id: run._id || `seq-${run.sequence}`,
        tone: imp?.tone || "warn",
        title: run.headline || run.meaningfulSummary || `Content changed (check #${run.sequence})`,
        sub: subParts.join(" · ") || null,
        time: when,
      });
    } else if (run.status === "first_observation") {
      items.push({
        id: run._id || `seq-${run.sequence}`,
        tone: "good",
        title: "First snapshot saved",
        sub: "Later checks are compared with this one.",
        time: when,
      });
    } else if (run.status === "failed") {
      items.push({
        id: run._id || `seq-${run.sequence}`,
        tone: "bad",
        title: `Check #${run.sequence} failed`,
        sub: run.failure ? `${run.failure.message} The saved snapshot was kept.` : (run.errorReason || "The saved snapshot was kept."),
        time: when,
      });
    }
  }
  flushUnchanged();
  return items;
}
