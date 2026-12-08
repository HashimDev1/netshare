import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveNotificationLink,
  humanizeIdentifiers,
  formatNotificationTitle,
  getNotificationCategory,
  extractNotificationCategories,
  getNotificationToneAndIcon,
  formatNotificationMessage,
  formatRelativeTime,
  groupNotificationsByDate,
} from "./notificationView.js";

test("resolveNotificationLink preserves explicit link and maps all relatedType routes", () => {
  assert.equal(resolveNotificationLink({ link: "/client/orders/123", relatedType: "order" }), "/client/orders/123");
  assert.equal(resolveNotificationLink({ relatedType: "task", relatedId: "t1" }), "/client/tasks/t1");
  assert.equal(resolveNotificationLink({ relatedType: "task" }), "/client/tasks");
  assert.equal(resolveNotificationLink({ relatedType: "wallet" }), "/client/wallet");
  assert.equal(resolveNotificationLink({ relatedType: "topup" }), "/client/wallet");
  assert.equal(resolveNotificationLink({ relatedType: "withdrawal" }), "/client/wallet");
  assert.equal(resolveNotificationLink({ relatedType: "uptime_monitor", relatedId: "u1" }), "/client/uptime-monitors/u1");
  assert.equal(resolveNotificationLink({ relatedType: "content_monitor", relatedId: "c1" }), "/client/content-monitors/c1");
  assert.equal(resolveNotificationLink({ relatedType: "ecommerce_monitor", relatedId: "e1" }), "/client/ecommerce-monitors/e1");
  assert.equal(resolveNotificationLink({ relatedType: "ssl_monitor", relatedId: "s1" }), "/client/ssl-monitors/s1");
  assert.equal(resolveNotificationLink({ relatedType: "intelligence_project", relatedId: "p1" }), "/client/intelligence/projects/p1");
  assert.equal(resolveNotificationLink({ relatedType: "dispute" }), "/disputes");
  assert.equal(resolveNotificationLink({ relatedType: "order" }), "/client/orders");
  assert.equal(resolveNotificationLink({}), "/client/dashboard");
});

test("humanizeIdentifiers and formatNotificationTitle map raw service tokens without rewriting semantics", () => {
  assert.equal(
    humanizeIdentifiers("Task queued (PUBLIC_DATA_FETCH) for us-east."),
    "Task queued (Public data research) for us-east."
  );
  assert.equal(
    humanizeIdentifiers("Scheduled SSL_CERTIFICATE_CHECK and UPTIME_CHECK completed."),
    "Scheduled SSL certificate check and Uptime check completed."
  );
  assert.equal(
    humanizeIdentifiers("Monitor CONTENT_CHANGE and ECOMMERCE active."),
    "Monitor Content change check and E-commerce check active."
  );
  // Preserve accurate semantics of existing titles
  assert.equal(formatNotificationTitle({ title: "Task settled", type: "task_status" }), "Task settled");
  assert.equal(formatNotificationTitle({ type: "monitor_outage" }), "Uptime outage");
  assert.equal(formatNotificationTitle({ type: "PUBLIC_DATA_FETCH" }), "Public data research");
});

test("extractNotificationCategories derives categories strictly from loaded notifications", () => {
  const sample = [
    { _id: "1", relatedType: "task", type: "task_status" },
    { _id: "2", relatedType: "ssl_monitor", type: "monitor_alert" },
    { _id: "3", relatedType: "task", type: "task_status" },
  ];
  const categories = extractNotificationCategories(sample);
  assert.deepEqual(categories, [
    { key: "tasks", label: "Tasks", count: 2 },
    { key: "monitors", label: "Monitors", count: 1 },
  ]);
  assert.equal(getNotificationCategory({ relatedType: "wallet", type: "wallet_refund" }).key, "billing");
  assert.deepEqual(extractNotificationCategories([]), []);
});

test("formatNotificationMessage creates short summary and technical details toggle for long errors or URLs", () => {
  const shortMsg = formatNotificationMessage({
    relatedType: "task",
    type: "task_status",
    title: "Task Completed",
    message: "Task queued (PUBLIC_DATA_FETCH) for us-east. Reserved 5 credits.",
  });
  assert.equal(shortMsg.hasTechnicalDetails, false);
  assert.equal(shortMsg.summary, "Task queued (Public data research) for us-east. Reserved 5 credits.");

  const longError =
    "Probe could not verify https://very-long-example-endpoint.internal.net/api/v2/healthcheck?token=abcdef1234567890: Error ECONNREFUSED 10.0.0.14:443 after 15000ms timeout during TLS handshake verification.";
  const formatted = formatNotificationMessage({
    relatedType: "ssl_monitor",
    type: "monitor_alert",
    title: "SSL Check Failed",
    message: longError,
  });
  assert.equal(formatted.hasTechnicalDetails, true);
  assert.ok(formatted.summary.length <= 161);
  assert.ok(formatted.summary.endsWith("…"));
  assert.equal(formatted.technicalDetails, longError);
});

test("getNotificationToneAndIcon assigns event-specific semantic tone and icon key", () => {
  assert.deepEqual(
    getNotificationToneAndIcon({ type: "monitor_outage", title: "Uptime Outage Detected", relatedType: "uptime_monitor" }),
    { tone: "danger", iconKey: "wifi_off" }
  );
  assert.deepEqual(
    getNotificationToneAndIcon({ type: "monitor_recovery", title: "Uptime Recovered", relatedType: "uptime_monitor" }),
    { tone: "success", iconKey: "check_circle" }
  );
  assert.deepEqual(
    getNotificationToneAndIcon({ type: "wallet_refund", title: "Task Credits Refunded", relatedType: "wallet" }),
    { tone: "success", iconKey: "wallet" }
  );
});

test("formatRelativeTime and groupNotificationsByDate group notifications cleanly by Today, Yesterday, and older dates", () => {
  const now = new Date(2026, 11, 6, 15, 30, 0); // Dec 6, 2026 15:30 local
  const todayItem = { _id: "1", createdAt: new Date(2026, 11, 6, 15, 25, 0).toISOString() };
  const yesterdayItem = { _id: "2", createdAt: new Date(2026, 11, 5, 11, 0, 0).toISOString() };
  const olderItem = { _id: "3", createdAt: new Date(2026, 11, 1, 9, 0, 0).toISOString() };

  assert.equal(formatRelativeTime(todayItem.createdAt, now), "5m ago");
  assert.equal(formatRelativeTime(yesterdayItem.createdAt, now), "1d ago");

  const groups = groupNotificationsByDate([todayItem, yesterdayItem, olderItem], now);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].label, "Today");
  assert.equal(groups[0].items.length, 1);
  assert.equal(groups[1].label, "Yesterday");
  assert.equal(groups[1].items.length, 1);
  assert.match(groups[2].label, /Dec\s+1/);
});
