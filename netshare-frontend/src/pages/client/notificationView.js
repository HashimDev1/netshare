const SERVICE_IDENTIFIER_MAP = {
  PUBLIC_DATA_FETCH: "Public data research",
  SSL_CERTIFICATE_CHECK: "SSL certificate check",
  BROWSER_PAGE_INSPECT: "Browser page inspection",
  INTELLIGENCE_DOCUMENT_FETCH: "Intelligence document fetch",
  UPTIME_CHECK: "Uptime check",
  REGIONAL_UPTIME: "Regional uptime check",
  CONTENT_CHANGE: "Content change check",
  CONTENT_CHANGE_MONITOR: "Content change check",
  ECOMMERCE: "E-commerce check",
  ECOMMERCE_MONITOR: "E-commerce check",
  AD_VERIFICATION: "Ad verification",
  ACCESSIBILITY_TESTING: "Accessibility testing",
  LOCALIZATION_TESTING: "Localization testing",
  PERFORMANCE_TESTING: "Performance testing",
};

const LOWER_SERVICE_IDENTIFIER_MAP = {
  ad_verification: "Ad verification",
  accessibility_testing: "Accessibility testing",
  localization_testing: "Localization testing",
  performance_testing: "Performance testing",
};

const EVENT_TYPE_LABELS = {
  task_status: "Task update",
  wallet_refund: "Wallet refund",
  monitor_outage: "Uptime outage",
  monitor_recovery: "Uptime recovered",
  monitor_change: "Monitor change detected",
  monitor_error: "Monitor check failed",
  monitor_alert: "Monitor alert",
  intelligence_approval: "Research approval requested",
  intelligence_completed: "Research collection complete",
  order_status: "Order update",
  topup_status: "Top-up update",
  withdrawal_status: "Withdrawal update",
  dispute_status: "Dispute update",
  node_warning: "Node warning",
  admin_alert: "System alert",
};

const CATEGORY_ORDER = [
  "tasks",
  "monitors",
  "billing",
  "orders",
  "research",
  "alerts",
  "general",
];

const CATEGORY_META = {
  tasks: { key: "tasks", label: "Tasks" },
  monitors: { key: "monitors", label: "Monitors" },
  billing: { key: "billing", label: "Billing & Wallet" },
  orders: { key: "orders", label: "Orders" },
  research: { key: "research", label: "Research" },
  alerts: { key: "alerts", label: "Alerts & Disputes" },
  general: { key: "general", label: "General" },
};

const IDENTIFIER_PATTERN = new RegExp(
  `\\b(${[
    ...Object.keys(SERVICE_IDENTIFIER_MAP),
    ...Object.keys(LOWER_SERVICE_IDENTIFIER_MAP),
  ]
    .sort((a, b) => b.length - a.length)
    .join("|")})\\b`,
  "g"
);

export const resolveNotificationLink = (item) => {
  if (typeof item?.link === "string" && item.link.trim()) {
    return item.link.trim();
  }
  const id = item?.relatedId ? String(item.relatedId) : "";
  switch (item?.relatedType) {
    case "task":
      return id ? `/client/tasks/${id}` : "/client/tasks";
    case "topup":
    case "withdrawal":
    case "wallet":
      return "/client/wallet";
    case "uptime_monitor":
      return id ? `/client/uptime-monitors/${id}` : "/client/uptime-monitors";
    case "content_monitor":
      return id ? `/client/content-monitors/${id}` : "/client/content-monitors";
    case "ecommerce_monitor":
      return id ? `/client/ecommerce-monitors/${id}` : "/client/ecommerce-monitors";
    case "ssl_monitor":
      return id ? `/client/ssl-monitors/${id}` : "/client/ssl-monitors";
    case "intelligence_project":
      return id ? `/client/intelligence/projects/${id}` : "/client/intelligence";
    case "dispute":
      return "/disputes";
    case "order":
      return "/client/orders";
    default:
      return "/client/dashboard";
  }
};

export const humanizeIdentifiers = (text) => {
  if (typeof text !== "string" || !text) return "";
  return text.replace(IDENTIFIER_PATTERN, (token) => {
    if (SERVICE_IDENTIFIER_MAP[token]) return SERVICE_IDENTIFIER_MAP[token];
    if (LOWER_SERVICE_IDENTIFIER_MAP[token]) return LOWER_SERVICE_IDENTIFIER_MAP[token];
    return token;
  });
};

export const formatNotificationTitle = (item) => {
  const rawTitle = typeof item?.title === "string" ? item.title.trim() : "";
  if (rawTitle) {
    if (SERVICE_IDENTIFIER_MAP[rawTitle]) return SERVICE_IDENTIFIER_MAP[rawTitle];
    if (LOWER_SERVICE_IDENTIFIER_MAP[rawTitle]) return LOWER_SERVICE_IDENTIFIER_MAP[rawTitle];
    if (EVENT_TYPE_LABELS[rawTitle.toLowerCase()]) {
      return EVENT_TYPE_LABELS[rawTitle.toLowerCase()];
    }
    return humanizeIdentifiers(rawTitle);
  }

  const rawType = typeof item?.type === "string" ? item.type.trim() : "";
  if (rawType) {
    if (EVENT_TYPE_LABELS[rawType.toLowerCase()]) {
      return EVENT_TYPE_LABELS[rawType.toLowerCase()];
    }
    if (SERVICE_IDENTIFIER_MAP[rawType.toUpperCase()]) {
      return SERVICE_IDENTIFIER_MAP[rawType.toUpperCase()];
    }
    const spaced = rawType.replace(/_/g, " ").trim();
    return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
  }

  return "Update";
};

export const getNotificationCategory = (item) => {
  const related = typeof item?.relatedType === "string" ? item.relatedType.toLowerCase() : "";
  const type = typeof item?.type === "string" ? item.type.toLowerCase() : "";

  if (related === "task" || type.startsWith("task_")) {
    return CATEGORY_META.tasks;
  }
  if (
    related === "uptime_monitor" ||
    related === "content_monitor" ||
    related === "ecommerce_monitor" ||
    related === "ssl_monitor" ||
    type.startsWith("monitor_")
  ) {
    return CATEGORY_META.monitors;
  }
  if (
    related === "topup" ||
    related === "withdrawal" ||
    related === "wallet" ||
    type === "wallet_refund" ||
    type === "topup_status" ||
    type === "withdrawal_status"
  ) {
    return CATEGORY_META.billing;
  }
  if (related === "order" || type.startsWith("order_")) {
    return CATEGORY_META.orders;
  }
  if (related === "intelligence_project" || type.startsWith("intelligence_")) {
    return CATEGORY_META.research;
  }
  if (
    related === "dispute" ||
    related === "node" ||
    related === "alert" ||
    type === "dispute_status" ||
    type === "node_warning" ||
    type === "admin_alert"
  ) {
    return CATEGORY_META.alerts;
  }
  return CATEGORY_META.general;
};

export const extractNotificationCategories = (notifications = []) => {
  const counts = new Map();
  for (const item of notifications) {
    const cat = getNotificationCategory(item);
    counts.set(cat.key, (counts.get(cat.key) || 0) + 1);
  }
  return CATEGORY_ORDER
    .filter((key) => counts.has(key))
    .map((key) => ({
      ...CATEGORY_META[key],
      count: counts.get(key),
    }));
};

export const getNotificationToneAndIcon = (item) => {
  const related = typeof item?.relatedType === "string" ? item.relatedType.toLowerCase() : "";
  const type = typeof item?.type === "string" ? item.type.toLowerCase() : "";
  const titleLower = typeof item?.title === "string" ? item.title.toLowerCase() : "";
  const msgLower = typeof item?.message === "string" ? item.message.toLowerCase() : "";

  if (type === "monitor_outage" || titleLower.includes("outage")) {
    return { tone: "danger", iconKey: "wifi_off" };
  }
  if (type === "monitor_recovery" || titleLower.includes("recovered")) {
    return { tone: "success", iconKey: "check_circle" };
  }
  if (related === "ssl_monitor" || type === "monitor_alert") {
    const isWarning = titleLower.includes("expiring") || titleLower.includes("changed");
    const isFailed =
      titleLower.includes("expired") ||
      titleLower.includes("untrusted") ||
      titleLower.includes("failed");
    return {
      tone: isFailed ? "danger" : isWarning ? "warning" : "info",
      iconKey: isFailed || isWarning ? "shield_alert" : "shield_check",
    };
  }
  if (type === "monitor_error" || titleLower.includes("check failed")) {
    return { tone: "danger", iconKey: "alert_circle" };
  }

  if (related === "ecommerce_monitor") {
    if (titleLower.includes("drop")) return { tone: "success", iconKey: "trending_down" };
    if (titleLower.includes("increase")) return { tone: "warning", iconKey: "trending_up" };
    if (titleLower.includes("out of stock")) return { tone: "warning", iconKey: "tag" };
    if (titleLower.includes("back in stock")) return { tone: "success", iconKey: "tag" };
    return { tone: "info", iconKey: "tag" };
  }
  if (related === "content_monitor") {
    return { tone: "info", iconKey: "file_diff" };
  }
  if (related === "uptime_monitor") {
    return { tone: "info", iconKey: "activity" };
  }

  if (
    related === "wallet" ||
    related === "topup" ||
    related === "withdrawal" ||
    type === "wallet_refund" ||
    type === "topup_status" ||
    type === "withdrawal_status"
  ) {
    if (titleLower.includes("rejected") || msgLower.includes("rejected")) {
      return { tone: "danger", iconKey: "wallet" };
    }
    if (titleLower.includes("pending") || msgLower.includes("pending")) {
      return { tone: "warning", iconKey: "wallet" };
    }
    return { tone: "success", iconKey: "wallet" };
  }

  if (related === "order" || type.startsWith("order_")) {
    if (
      titleLower.includes("failed") ||
      titleLower.includes("cancelled") ||
      titleLower.includes("rejected")
    ) {
      return { tone: "danger", iconKey: "shopping_bag" };
    }
    if (titleLower.includes("pending")) {
      return { tone: "warning", iconKey: "shopping_bag" };
    }
    return { tone: "success", iconKey: "shopping_bag" };
  }

  if (related === "intelligence_project" || type.startsWith("intelligence_")) {
    return {
      tone: type === "intelligence_approval" ? "warning" : "info",
      iconKey: "sparkles",
    };
  }

  if (related === "dispute" || type === "dispute_status") {
    return { tone: "warning", iconKey: "scale" };
  }

  if (type === "node_warning" || type === "admin_alert") {
    return { tone: "warning", iconKey: "alert_triangle" };
  }

  if (related === "task" || type.startsWith("task_")) {
    if (titleLower.includes("failed") || msgLower.includes(" failed")) {
      return { tone: "danger", iconKey: "alert_circle" };
    }
    if (
      titleLower.includes("completed") ||
      titleLower.includes("settled")
    ) {
      return { tone: "success", iconKey: "check_circle" };
    }
    return { tone: "info", iconKey: "cpu" };
  }

  return { tone: "neutral", iconKey: "bell" };
};

const truncateAtBoundary = (text, maxLength) => {
  if (text.length <= maxLength) return text;
  const slice = text.slice(0, maxLength);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace > Math.floor(maxLength * 0.6)) {
    return `${slice.slice(0, lastSpace).trimEnd()}…`;
  }
  return `${slice.trimEnd()}…`;
};

export const formatNotificationMessage = (item, maxLength = 160) => {
  const raw = typeof item?.message === "string" ? item.message.trim() : "";
  if (!raw) {
    return {
      summary: "No additional details.",
      technicalDetails: "",
      hasTechnicalDetails: false,
    };
  }

  const humanizedFull = humanizeIdentifiers(raw);
  const singleLine = humanizedFull.replace(/\s+/g, " ").trim();
  const hasMultiline = raw.includes("\n");
  const hasLongUrl = /https?:\/\/\S{36,}/i.test(raw);
  const hasUrl = /https?:\/\/\S+/i.test(raw);
  const { tone } = getNotificationToneAndIcon(item);
  const isErrorLike =
    tone === "danger" ||
    /\b(error|failed|exception|timeout|econnrefused|enotfound|http\s*[45]\d{2})\b/i.test(raw);

  const isLong = singleLine.length > maxLength;
  const hasTechnicalDetails =
    isLong ||
    hasMultiline ||
    hasLongUrl ||
    (isErrorLike && (raw.length > 110 || hasUrl));

  const firstLine = humanizedFull.split(/\r?\n/)[0].replace(/\s+/g, " ").trim();
  const summarySource = hasMultiline && firstLine ? firstLine : singleLine;
  const summary = truncateAtBoundary(summarySource, maxLength);

  return {
    summary,
    technicalDetails: hasTechnicalDetails ? raw : "",
    hasTechnicalDetails,
  };
};

export const formatAbsoluteTime = (dateInput) => {
  if (!dateInput) return "";
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
};

export const formatRelativeTime = (dateInput, now = new Date()) => {
  if (!dateInput) return "";
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return "";

  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 0) {
    return formatAbsoluteTime(date);
  }
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 45) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;

  try {
    const sameYear = date.getFullYear() === now.getFullYear();
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      ...(sameYear ? {} : { year: "numeric" }),
    }).format(date);
  } catch {
    return date.toLocaleDateString();
  }
};

const toLocalDayKey = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const formatGroupDateLabel = (date, now) => {
  try {
    const sameYear = date.getFullYear() === now.getFullYear();
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      ...(sameYear ? {} : { year: "numeric" }),
    }).format(date);
  } catch {
    return date.toLocaleDateString();
  }
};

export const groupNotificationsByDate = (notifications = [], now = new Date()) => {
  const todayKey = toLocalDayKey(now);
  const yesterdayDate = new Date(now);
  yesterdayDate.setDate(now.getDate() - 1);
  const yesterdayKey = toLocalDayKey(yesterdayDate);

  const groups = [];
  const groupMap = new Map();

  for (const item of notifications) {
    const parsed = item?.createdAt ? new Date(item.createdAt) : null;
    const isValid = parsed && !Number.isNaN(parsed.getTime());
    const key = isValid ? toLocalDayKey(parsed) : "earlier";

    if (!groupMap.has(key)) {
      let label = "Earlier";
      if (isValid) {
        if (key === todayKey) label = "Today";
        else if (key === yesterdayKey) label = "Yesterday";
        else label = formatGroupDateLabel(parsed, now);
      }
      const group = { key, label, items: [] };
      groupMap.set(key, group);
      groups.push(group);
    }

    groupMap.get(key).items.push(item);
  }

  return groups;
};
