import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCircle2,
  Cpu,
  FileDiff,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Tag,
  TrendingDown,
  TrendingUp,
  Wallet,
  WifiOff,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import {
  extractNotificationCategories,
  formatAbsoluteTime,
  formatNotificationMessage,
  formatNotificationTitle,
  formatRelativeTime,
  getNotificationCategory,
  getNotificationToneAndIcon,
  groupNotificationsByDate,
  resolveNotificationLink,
} from "./notificationView";
import "./ClientNotifications.css";

const ICON_COMPONENTS = {
  wifi_off: WifiOff,
  check_circle: CheckCircle2,
  shield_alert: ShieldAlert,
  shield_check: ShieldCheck,
  alert_circle: AlertCircle,
  alert_triangle: AlertTriangle,
  trending_down: TrendingDown,
  trending_up: TrendingUp,
  tag: Tag,
  file_diff: FileDiff,
  activity: Activity,
  wallet: Wallet,
  shopping_bag: ShoppingBag,
  sparkles: Sparkles,
  scale: Scale,
  cpu: Cpu,
  bell: Bell,
};

export default function ClientNotifications() {
  const { socket } = useSocket();
  const [statusFilter, setStatusFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState({ notifications: [], unreadCount: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => new Date());
  const limit = 25;

  const loadNotifications = useCallback(async () => {
    try {
      setError("");
      const params = { offset, limit };
      if (statusFilter !== "all") params.status = statusFilter;
      const res = await axiosInstance.get("/notifications", { params });
      setData({
        notifications: res.data.notifications || [],
        unreadCount: res.data.unreadCount || 0,
        total: res.data.total || 0,
      });
      setNow(new Date());
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load notifications.");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, offset]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadNotifications();
    }, 0);
    const interval = setInterval(() => {
      void loadNotifications();
    }, 30000);
    return () => {
      clearTimeout(timer);
      clearInterval(interval);
    };
  }, [loadNotifications]);

  useEffect(() => {
    if (!socket) return undefined;
    const onNew = () => {
      void loadNotifications();
    };
    socket.on("notification:new", onNew);
    return () => {
      socket.off("notification:new", onNew);
    };
  }, [socket, loadNotifications]);

  const markRead = async (id) => {
    if (busy) return;
    setBusy(true);
    try {
      await axiosInstance.put(id ? `/notifications/${id}/read` : "/notifications/read-all");
      await loadNotifications();
    } catch (err) {
      setError(err.response?.data?.message || "Could not update notification state.");
    } finally {
      setBusy(false);
    }
  };

  const categories = useMemo(
    () => extractNotificationCategories(data.notifications),
    [data.notifications]
  );

  const effectiveCategory = useMemo(() => {
    if (categoryFilter === "all") return "all";
    return categories.some((cat) => cat.key === categoryFilter) ? categoryFilter : "all";
  }, [categories, categoryFilter]);

  const filteredNotifications = useMemo(() => {
    if (effectiveCategory === "all") return data.notifications;
    return data.notifications.filter(
      (item) => getNotificationCategory(item).key === effectiveCategory
    );
  }, [data.notifications, effectiveCategory]);

  const groupedNotifications = useMemo(
    () => groupNotificationsByDate(filteredNotifications, now),
    [filteredNotifications, now]
  );

  const totalPages = Math.max(1, Math.ceil((data.total || 0) / limit));
  const currentPage = Math.floor(offset / limit) + 1;

  return (
    <ClientLayout pageTitle="Notifications" pageSubtitle="">
      <div className="ps-notif-page">
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Notifications</h1>
            <p className="ps-page-subtitle">
              Real-time account activity for task lifecycle, monitors, refunds, and billing updates.
            </p>
          </div>
          <div className="ps-notif-header-actions">
            <button
              type="button"
              className="ps-btn-dark"
              onClick={() => void loadNotifications()}
              disabled={loading}
            >
              <RefreshCw size={14} className={loading ? "ps-notif-spin" : ""} />
              <span>Refresh</span>
            </button>
            {data.unreadCount > 0 && (
              <button
                type="button"
                className="ps-btn-white"
                disabled={busy}
                onClick={() => void markRead()}
              >
                <Check size={14} />
                <span>Mark all as read ({data.unreadCount})</span>
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="ps-alert error" role="alert">
            <span>{error}</span>
          </div>
        )}

        <div className="ps-card ps-notif-panel">
          <div className="ps-notif-toolbar">
            <div className="ps-notif-toolbar-row">
              <div className="ps-filter-pills" role="tablist" aria-label="Notification status filter">
                {["all", "unread", "read"].map((st) => (
                  <button
                    key={st}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === st}
                    className={`ps-filter-pill-btn ${statusFilter === st ? "active" : ""}`}
                    onClick={() => {
                      setStatusFilter(st);
                      setOffset(0);
                    }}
                  >
                    {st.charAt(0).toUpperCase() + st.slice(1)}
                    {st === "unread" && data.unreadCount > 0 ? ` (${data.unreadCount})` : ""}
                  </button>
                ))}
              </div>

              <div className="ps-notif-pagination">
                <button
                  type="button"
                  className="ps-btn-dark ps-notif-page-btn"
                  disabled={loading || offset === 0}
                  onClick={() => setOffset((prev) => Math.max(0, prev - limit))}
                >
                  Previous
                </button>
                <span className="ps-notif-page-meta">
                  Page {currentPage} of {totalPages}
                </span>
                <button
                  type="button"
                  className="ps-btn-dark ps-notif-page-btn"
                  disabled={loading || offset + limit >= data.total}
                  onClick={() => setOffset((prev) => prev + limit)}
                >
                  Next
                </button>
              </div>
            </div>

            {categories.length > 0 && (
              <div className="ps-notif-category-bar">
                <span className="ps-notif-filter-label">Category</span>
                <div className="ps-filter-pills" role="tablist" aria-label="Notification category filter">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={effectiveCategory === "all"}
                    className={`ps-filter-pill-btn ps-notif-category-pill ${
                      effectiveCategory === "all" ? "active" : ""
                    }`}
                    onClick={() => setCategoryFilter("all")}
                  >
                    All ({data.notifications.length})
                  </button>
                  {categories.map((cat) => (
                    <button
                      key={cat.key}
                      type="button"
                      role="tab"
                      aria-selected={effectiveCategory === cat.key}
                      className={`ps-filter-pill-btn ps-notif-category-pill ${
                        effectiveCategory === cat.key ? "active" : ""
                      }`}
                      onClick={() => setCategoryFilter(cat.key)}
                    >
                      {cat.label} ({cat.count})
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {loading && data.notifications.length === 0 ? (
            <div className="ps-loading-state">Loading notifications...</div>
          ) : filteredNotifications.length === 0 ? (
            <div className="ps-empty-state ps-notif-empty">
              <Bell size={24} className="ps-notif-empty-icon" />
              <p>No notifications in this view.</p>
            </div>
          ) : (
            <div className="ps-notif-groups">
              {groupedNotifications.map((group) => (
                <section
                  key={group.key}
                  className="ps-notif-group"
                  aria-label={group.label}
                >
                  <div className="ps-notif-group-header">
                    <h2 className="ps-notif-group-title">{group.label}</h2>
                    <span className="ps-notif-group-count">
                      {group.items.length} {group.items.length === 1 ? "item" : "items"}
                    </span>
                  </div>

                  <ul className="ps-notif-list">
                    {group.items.map((item) => {
                      const isUnread = item.status === "unread";
                      const targetLink = resolveNotificationLink(item);
                      const title = formatNotificationTitle(item);
                      const category = getNotificationCategory(item);
                      const { tone, iconKey } = getNotificationToneAndIcon(item);
                      const IconComponent = ICON_COMPONENTS[iconKey] || Bell;
                      const { summary, technicalDetails, hasTechnicalDetails } =
                        formatNotificationMessage(item);
                      const relativeTime = formatRelativeTime(item.createdAt, now);
                      const absoluteTime = formatAbsoluteTime(item.createdAt);

                      return (
                        <li
                          key={item._id}
                          className={`ps-notif-row ${isUnread ? "is-unread" : ""}`}
                        >
                          <div
                            className={`ps-notif-icon ps-notif-tone-${tone}`}
                            aria-hidden="true"
                          >
                            <IconComponent size={17} />
                          </div>

                          <div className="ps-notif-content">
                            <div className="ps-notif-title-row">
                              {isUnread && (
                                <span
                                  className="ps-notif-unread-dot"
                                  title="Unread"
                                  aria-label="Unread"
                                />
                              )}
                              <h3 className="ps-notif-title">{title}</h3>
                              <span className="ps-notif-category-tag">{category.label}</span>
                            </div>

                            <p className="ps-notif-summary">{summary}</p>

                            {hasTechnicalDetails && (
                              <details className="ps-notif-details">
                                <summary className="ps-notif-details-toggle">
                                  Technical details
                                </summary>
                                <pre className="ps-notif-details-pre">{technicalDetails}</pre>
                              </details>
                            )}
                          </div>

                          <div className="ps-notif-meta">
                            {relativeTime && (
                              <time
                                className="ps-notif-time"
                                dateTime={item.createdAt}
                                title={absoluteTime}
                              >
                                {relativeTime}
                              </time>
                            )}
                            <div className="ps-notif-actions">
                              {isUnread && (
                                <button
                                  type="button"
                                  className="ps-btn-dark ps-notif-action-btn"
                                  disabled={busy}
                                  onClick={() => void markRead(item._id)}
                                >
                                  Mark read
                                </button>
                              )}
                              <Link
                                to={targetLink}
                                className="ps-btn-dark ps-notif-action-btn"
                                onClick={() => {
                                  if (isUnread) void markRead(item._id);
                                }}
                              >
                                <span>View details</span>
                                <ArrowUpRight size={13} />
                              </Link>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </ClientLayout>
  );
}
