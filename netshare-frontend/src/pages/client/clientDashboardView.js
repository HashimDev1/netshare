import {
  formatNotificationMessage,
  formatNotificationTitle,
  humanizeIdentifiers,
  resolveNotificationLink,
} from "./notificationView.js";

const SERVICE_NAME_MAP = {
  accessibility_testing: "Accessibility testing",
  localization_testing: "Localization testing",
  performance_testing: "Performance testing",
  ad_verification: "Ad verification",
  PUBLIC_DATA_FETCH: "Public data intelligence",
  BROWSER_PAGE_INSPECT: "Browser page inspection",
  SSL_CERTIFICATE_CHECK: "SSL certificate check",
  REGIONAL_UPTIME: "Regional uptime check",
  CONTENT_CHANGE: "Content change check",
  ECOMMERCE: "E-commerce check",
};

const OBJECT_ID_PATTERN = /\b[0-9a-f]{24}\b/gi;

export function formatServiceName(serviceType) {
  if (!serviceType || typeof serviceType !== "string") return "Web task";
  if (SERVICE_NAME_MAP[serviceType]) return SERVICE_NAME_MAP[serviceType];
  const upper = serviceType.toUpperCase();
  if (SERVICE_NAME_MAP[upper]) return SERVICE_NAME_MAP[upper];
  return serviceType
    .replace(/_/g, " ")
    .trim()
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function cleanTargetDisplay(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "Target endpoint";
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    const shortPath = path.length > 28 ? `${path.slice(0, 28)}…` : path;
    return `${parsed.hostname}${shortPath}`;
  } catch {
    return trimmed.replace(/^https?:\/\//i, "").slice(0, 48);
  }
}

export function sanitizeCustomerText(text) {
  if (!text || typeof text !== "string") return "";
  return humanizeIdentifiers(text)
    .replace(OBJECT_ID_PATTERN, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function computeTaskSummaryMetrics({ dashboard, tasks = [], wallet, loading, hasFinanceError, hasTaskError }) {
  const safeTasks = Array.isArray(tasks) ? tasks : [];

  const computedCompleted = safeTasks.filter((t) =>
    ["completed", "settled"].includes(t?.status)
  ).length;
  const computedFailed = safeTasks.filter((t) =>
    ["failed"].includes(t?.status)
  ).length;

  const availableCreditsRaw = wallet?.balance ?? dashboard?.availableCredits;
  const spentCreditsRaw = wallet?.spentCredits ?? dashboard?.spentCredits;

  const hasWalletData =
    !hasFinanceError &&
    availableCreditsRaw !== null &&
    availableCreditsRaw !== undefined &&
    Number.isFinite(Number(availableCreditsRaw));

  const hasSpentData =
    !hasFinanceError &&
    spentCreditsRaw !== null &&
    spentCreditsRaw !== undefined &&
    Number.isFinite(Number(spentCreditsRaw));

  const completedTasks =
    dashboard?.completedTasks != null
      ? Number(dashboard.completedTasks)
      : computedCompleted;
  const failedTasks =
    dashboard?.failedTasks != null ? Number(dashboard.failedTasks) : computedFailed;
  const totalTasks =
    dashboard?.totalTasks != null ? Number(dashboard.totalTasks) : safeTasks.length;

  const hasValidTasks = !hasTaskError && (dashboard != null || safeTasks.length > 0);
  const resolvedCount = completedTasks + failedTasks;
  const successRatePct =
    resolvedCount > 0 ? Math.round((completedTasks / resolvedCount) * 100) : null;

  return {
    availableCredits: {
      value: loading
        ? "--"
        : !hasWalletData
        ? "Unavailable"
        : `${Number(availableCreditsRaw).toLocaleString()} credits`,
      context: loading
        ? "Loading wallet balance"
        : !hasWalletData
        ? "Wallet balance unavailable"
        : "Available balance",
      unavailable: !loading && !hasWalletData,
    },
    creditsConsumed: {
      value: loading
        ? "--"
        : !hasSpentData
        ? "Unavailable"
        : `${Number(spentCreditsRaw).toLocaleString()} credits`,
      context: loading
        ? "Loading spend total"
        : !hasSpentData
        ? "Billing summary unavailable"
        : "Total credits used",
      unavailable: !loading && !hasSpentData,
    },
    completedTasks: {
      value: loading
        ? "--"
        : !hasValidTasks
        ? "Unavailable"
        : completedTasks.toLocaleString(),
      context: loading
        ? "Loading task counts"
        : !hasValidTasks
        ? "Task records unavailable"
        : totalTasks > 0
        ? `of ${totalTasks.toLocaleString()} total tasks`
        : "No submitted tasks yet",
      unavailable: !loading && !hasValidTasks,
    },
    taskSuccessRate: {
      value: loading
        ? "--"
        : !hasValidTasks
        ? "Unavailable"
        : successRatePct != null
        ? `${successRatePct}%`
        : "No data",
      context: loading
        ? "Calculating outcomes"
        : !hasValidTasks
        ? "Outcome stats unavailable"
        : resolvedCount > 0
        ? `${completedTasks} of ${resolvedCount} resolved`
        : "Insufficient completed tasks",
      unavailable: !loading && !hasValidTasks,
    },
  };
}

export function buildTaskActivitySeries(tasks = [], referenceDate = new Date()) {
  const safeTasks = Array.isArray(tasks) ? tasks : [];
  const countsByUtcDay = new Map();

  for (const task of safeTasks) {
    const raw = task?.createdAt;
    if (!raw) continue;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) continue;
    const key = d.toISOString().slice(0, 10);
    countsByUtcDay.set(key, (countsByUtcDay.get(key) || 0) + 1);
  }

  const days = [];
  let totalInPeriod = 0;

  for (let offset = 13; offset >= 0; offset -= 1) {
    const day = new Date(
      Date.UTC(
        referenceDate.getUTCFullYear(),
        referenceDate.getUTCMonth(),
        referenceDate.getUTCDate() - offset
      )
    );
    const key = day.toISOString().slice(0, 10);
    const count = countsByUtcDay.get(key) || 0;
    totalInPeriod += count;

    days.push({
      key,
      shortLabel: day.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }),
      fullLabel: day.toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }),
      count,
    });
  }

  const maxCount = days.reduce((acc, d) => Math.max(acc, d.count), 0);
  const scaleMax = maxCount <= 1 ? 2 : maxCount;
  const midTick = Math.ceil(scaleMax / 2);
  const ticks =
    scaleMax === 2 ? [2, 1, 0] : [scaleMax, midTick, 0];

  return {
    days,
    totalInPeriod,
    maxCount,
    scaleMax,
    ticks,
    hasActivity: totalInPeriod > 0,
    timezoneLabel: "UTC",
  };
}

export function formatActivityTimestamp(dateValue, now = new Date()) {
  if (!dateValue) return "";
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return "";
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function buildUnifiedRecentActivity({
  tasks = [],
  notifications = [],
  transactions = [],
  projects = [],
  limit = 5,
}) {
  const candidates = [];
  const seenKeys = new Set();

  const pushUnique = (dedupeKey, item) => {
    if (!item || !item.timestamp) return;
    const ms = new Date(item.timestamp).getTime();
    if (Number.isNaN(ms)) return;
    if (dedupeKey && seenKeys.has(dedupeKey)) return;
    if (dedupeKey) seenKeys.add(dedupeKey);
    candidates.push({ ...item, _sortMs: ms });
  };

  // 1. Research projects & reports first so project updates win dedupe cleanly
  for (const proj of Array.isArray(projects) ? projects : []) {
    const id = proj?._id ? String(proj._id) : "";
    if (!id) continue;
    const statusLower = String(proj?.status || "").toLowerCase();
    const hasReport = Boolean(proj?.latestReportAt || proj?.reportGeneratedAt || proj?.executiveSummary);
    const isCompleted = statusLower === "completed" || hasReport;
    if (!isCompleted) continue;

    pushUnique(`project:${id}`, {
      id: `project-${id}`,
      kind: hasReport ? "report_generated" : "research_completed",
      title: hasReport ? "Report generated" : "Research completed",
      secondary: sanitizeCustomerText(proj?.title || cleanTargetDisplay(proj?.startUrl) || "Research workspace"),
      timestamp: proj?.latestReportAt || proj?.completedAt || proj?.updatedAt || proj?.createdAt,
      status: { label: "Completed", tone: "good" },
      to: `/client/intelligence/projects/${id}`,
    });
  }

  // 2. Tasks (completed or failed) take precedence over task notifications for consistent labels
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const id = task?._id ? String(task._id) : "";
    if (!id) continue;
    const isCompleted = ["completed", "settled"].includes(task?.status);
    const isFailed = task?.status === "failed";
    if (!isCompleted && !isFailed) continue;

    const serviceLabel = formatServiceName(task?.serviceType);
    const target = cleanTargetDisplay(task?.targetUrl);
    pushUnique(`task:${id}`, {
      id: `task-${id}`,
      kind: isFailed ? "task_failed" : "task_completed",
      title: isFailed ? "Task failed" : "Task completed",
      secondary: `${serviceLabel} · ${target}`,
      timestamp: task?.updatedAt || task?.createdAt,
      status: isFailed
        ? { label: "Failed", tone: "bad" }
        : { label: "Completed", tone: "good" },
      to: `/client/tasks/${id}`,
    });
  }

  // 3. Notifications (monitoring alerts, research approvals/completions, marketplace orders, topups)
  for (const notif of Array.isArray(notifications) ? notifications : []) {
    const type = String(notif?.type || "").toLowerCase();
    const related = String(notif?.relatedType || "").toLowerCase();
    const relatedId = notif?.relatedId ? String(notif.relatedId) : "";
    const timestamp = notif?.createdAt || notif?.updatedAt;
    const link = resolveNotificationLink(notif);

    const isMonitor =
      related.endsWith("_monitor") || type.startsWith("monitor_");
    const isResearch =
      related === "intelligence_project" || type.startsWith("intelligence_");
    const isOrder = related === "order" || type.startsWith("order_");
    const isTopup = related === "topup" || type === "topup_status";
    const isTask = related === "task" || type === "task_status";

    if (isMonitor) {
      const notifTitle = formatNotificationTitle(notif);
      const isAlert =
        type === "monitor_outage" ||
        type === "monitor_alert" ||
        type === "monitor_error" ||
        type === "monitor_change";
      pushUnique(
        relatedId ? `monitor_notif:${notif._id || relatedId}` : `notif:${notif._id}`,
        {
          id: `notif-${notif._id}`,
          kind: isAlert ? "monitoring_alert" : "monitoring_update",
          title: isAlert ? "Monitoring alert" : notifTitle,
          secondary: sanitizeCustomerText(
            formatNotificationMessage(notif) || notifTitle
          ),
          timestamp,
          status:
            type === "monitor_recovery"
              ? { label: "Recovered", tone: "good" }
              : type === "monitor_outage" || type === "monitor_error"
              ? { label: "Alert", tone: "bad" }
              : { label: "Alert", tone: "warn" },
          to: link,
        }
      );
      continue;
    }

    if (isResearch) {
      const msg = sanitizeCustomerText(formatNotificationMessage(notif));
      pushUnique(relatedId ? `project:${relatedId}` : `notif:${notif._id}`, {
        id: `research-notif-${notif._id}`,
        kind: type.includes("report") ? "report_generated" : "research_completed",
        title: type.includes("report") ? "Report generated" : "Research completed",
        secondary: msg || sanitizeCustomerText(formatNotificationTitle(notif)),
        timestamp,
        status: { label: "Completed", tone: "good" },
        to: link,
      });
      continue;
    }

    if (isOrder) {
      pushUnique(relatedId ? `order:${relatedId}` : `notif:${notif._id}`, {
        id: `order-notif-${notif._id}`,
        kind: "marketplace_purchase",
        title: "Marketplace purchase",
        secondary: sanitizeCustomerText(
          formatNotificationMessage(notif) || formatNotificationTitle(notif)
        ),
        timestamp,
        status: String(notif?.title || "").toLowerCase().includes("failed")
          ? { label: "Failed", tone: "bad" }
          : { label: "Updated", tone: "info" },
        to: link,
      });
      continue;
    }

    if (isTopup) {
      pushUnique(relatedId ? `topup:${relatedId}` : `notif:${notif._id}`, {
        id: `topup-notif-${notif._id}`,
        kind: "credit_purchase",
        title: "Credit purchase",
        secondary: sanitizeCustomerText(
          formatNotificationMessage(notif) || formatNotificationTitle(notif)
        ),
        timestamp,
        status: String(notif?.message || "").toLowerCase().includes("reject")
          ? { label: "Declined", tone: "bad" }
          : { label: "Credits added", tone: "good" },
        to: "/client/wallet",
      });
      continue;
    }

    if (isTask) {
      const msgLower = String(notif?.message || "").toLowerCase();
      const failed = msgLower.includes("fail");
      pushUnique(relatedId ? `task:${relatedId}` : `notif:${notif._id}`, {
        id: `task-notif-${notif._id}`,
        kind: failed ? "task_failed" : "task_completed",
        title: failed ? "Task failed" : "Task completed",
        secondary: sanitizeCustomerText(
          formatNotificationMessage(notif) || formatNotificationTitle(notif)
        ),
        timestamp,
        status: failed
          ? { label: "Failed", tone: "bad" }
          : { label: "Completed", tone: "good" },
        to: link,
      });
    }
  }

  // 4. Financial transactions (credit purchases & marketplace orders only)
  for (const tx of Array.isArray(transactions) ? transactions : []) {
    const cat = String(tx?.category || "").toLowerCase();
    const desc = sanitizeCustomerText(tx?.description || "");
    const timestamp = tx?.createdAt || tx?.updatedAt;

    if (cat === "marketplace_order" || tx?.orderId) {
      const orderId = tx?.orderId ? String(tx.orderId) : "";
      pushUnique(orderId ? `order:${orderId}` : `tx:${tx._id}`, {
        id: `tx-order-${tx._id}`,
        kind: "marketplace_purchase",
        title: "Marketplace purchase",
        secondary: desc || "Digital marketplace order",
        timestamp,
        status:
          tx?.status === "failed"
            ? { label: "Failed", tone: "bad" }
            : tx?.status === "pending"
            ? { label: "Pending", tone: "warn" }
            : { label: `${tx.amount} credits`, tone: "info" },
        to: orderId ? `/client/orders/${orderId}` : "/client/orders",
      });
      continue;
    }

    if (
      cat === "topup" ||
      cat === "client_payment" ||
      (tx?.type === "credit" && desc.toLowerCase().includes("top"))
    ) {
      const minuteBucket = Math.floor(new Date(timestamp || 0).getTime() / 60000);
      const hasMatchingTopupNotif = candidates.some(
        (c) =>
          c.kind === "credit_purchase" &&
          Math.abs(Math.floor(c._sortMs / 60000) - minuteBucket) <= 1
      );
      if (hasMatchingTopupNotif) continue;

      pushUnique(`tx:${tx._id}`, {
        id: `tx-topup-${tx._id}`,
        kind: "credit_purchase",
        title: "Credit purchase",
        secondary: desc || `Added ${tx?.amount ?? 0} credits to wallet`,
        timestamp,
        status:
          tx?.status === "failed"
            ? { label: "Failed", tone: "bad" }
            : tx?.status === "pending"
            ? { label: "Pending", tone: "warn" }
            : { label: `+${tx.amount} credits`, tone: "good" },
        to: "/client/wallet",
      });
    }
  }

  candidates.sort((a, b) => b._sortMs - a._sortMs);
  return candidates.slice(0, limit).map((item) => {
    const clean = { ...item };
    delete clean._sortMs;
    return clean;
  });
}
