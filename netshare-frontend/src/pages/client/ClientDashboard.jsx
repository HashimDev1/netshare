import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  CreditCard,
  FileText,
  FolderCheck,
  FolderPlus,
  Plus,
  ReceiptText,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Wallet,
  XCircle,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import { listIntelligenceProjects } from "../../api/intelligenceApi";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import {
  buildTaskActivitySeries,
  buildUnifiedRecentActivity,
  computeTaskSummaryMetrics,
  formatActivityTimestamp,
} from "./clientDashboardView";
import PasteBar from "./pasteLink/PasteBar";
import "./ClientDashboard.css";

const ACTIVITY_ICONS = {
  research_completed: FolderCheck,
  report_generated: FileText,
  task_completed: CheckCircle2,
  task_failed: XCircle,
  monitoring_alert: AlertTriangle,
  monitoring_update: Activity,
  marketplace_purchase: ShoppingBag,
  credit_purchase: CreditCard,
};

function ClientDashboard() {
  const { socket } = useSocket();
  const navigate = useNavigate();
  const [link, setLink] = useState("");
  const [dashboard, setDashboard] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [wallet, setWallet] = useState(null);
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [financeFailed, setFinanceFailed] = useState(false);
  const [tasksFailed, setTasksFailed] = useState(false);
  const [hoveredDay, setHoveredDay] = useState(null);

  const fetchDashboardData = useCallback(async ({ silent = false } = {}) => {
    if (silent) {
      setRefreshing(true);
    }
    try {
      setError("");
      const [dashResult, tasksResult, walletResult, projectsResult] =
        await Promise.allSettled([
          axiosInstance.get("/tasks/client/dashboard"),
          axiosInstance.get("/tasks/my-tasks"),
          axiosInstance.get("/wallet"),
          listIntelligenceProjects({ limit: 5 }),
        ]);

      if (dashResult.status === "fulfilled") {
        setDashboard(dashResult.value.data || {});
      }
      if (tasksResult.status === "fulfilled") {
        setTasks(tasksResult.value.data?.tasks || []);
      }
      if (walletResult.status === "fulfilled") {
        setWallet(walletResult.value.data?.wallet || null);
      }
      if (projectsResult.status === "fulfilled") {
        const list =
          projectsResult.value?.projects || projectsResult.value?.items || [];
        setProjects(Array.isArray(list) ? list : []);
      }

      const walletRejected = walletResult.status === "rejected";
      const dashRejected = dashResult.status === "rejected";
      const tasksRejected = tasksResult.status === "rejected";

      setFinanceFailed(walletRejected && dashRejected);
      setTasksFailed(dashRejected && tasksRejected);

      const coreFailures = [dashResult, tasksResult, walletResult].filter(
        (result) => result.status === "rejected"
      );
      if (coreFailures.length > 0) {
        const firstReason = coreFailures[0].reason;
        const rejectionErr =
          firstReason?.response?.data?.message ||
          firstReason?.message ||
          "Unable to load dashboard data.";
        setError(
          coreFailures.length === 3
            ? rejectionErr
            : `Some dashboard information could not be loaded: ${rejectionErr}`
        );
      }
    } catch (err) {
      setError(
        err?.response?.data?.message || "Unable to load dashboard data."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchDashboardData();
    }, 0);
    const interval = setInterval(() => {
      void fetchDashboardData({ silent: true });
    }, 20000);
    return () => {
      clearTimeout(timer);
      clearInterval(interval);
    };
  }, [fetchDashboardData]);

  useEffect(() => {
    if (!socket) return undefined;
    const refresh = () => {
      void fetchDashboardData({ silent: true });
    };
    socket.on("task:status", refresh);
    socket.on("wallet:updated", refresh);
    socket.on("monitor:updated", refresh);
    socket.on("notification:new", refresh);
    socket.on("order:updated", refresh);
    socket.on("marketplace:order", refresh);
    return () => {
      socket.off("task:status", refresh);
      socket.off("wallet:updated", refresh);
      socket.off("monitor:updated", refresh);
      socket.off("notification:new", refresh);
      socket.off("order:updated", refresh);
      socket.off("marketplace:order", refresh);
    };
  }, [socket, fetchDashboardData]);

  const metrics = useMemo(
    () =>
      computeTaskSummaryMetrics({
        dashboard,
        tasks,
        wallet,
        loading,
        hasFinanceError: financeFailed,
        hasTaskError: tasksFailed,
      }),
    [dashboard, tasks, wallet, loading, financeFailed, tasksFailed]
  );

  const activity = useMemo(() => buildTaskActivitySeries(tasks), [tasks]);

  const recentActivity = useMemo(
    () =>
      buildUnifiedRecentActivity({
        tasks,
        notifications: dashboard?.recentNotifications || [],
        transactions: dashboard?.recentTransactions || [],
        projects,
        limit: 5,
      }),
    [tasks, dashboard?.recentNotifications, dashboard?.recentTransactions, projects]
  );

  const metricCards = [
    {
      key: "credits",
      label: "Available Credits",
      icon: Wallet,
      ...metrics.availableCredits,
    },
    {
      key: "consumed",
      label: "Credits Consumed",
      icon: ReceiptText,
      ...metrics.creditsConsumed,
    },
    {
      key: "completed",
      label: "Completed Tasks",
      icon: CheckCircle2,
      ...metrics.completedTasks,
    },
    {
      key: "success",
      label: "Task Success Rate",
      icon: Activity,
      ...metrics.taskSuccessRate,
    },
  ];

  const quickActions = [
    {
      to: "/client/intelligence/new",
      title: "New Project",
      description: "Start a research workspace",
      icon: FolderPlus,
    },
    {
      to: "/client/agent",
      title: "Open AI Agent",
      description: "Analyze collected evidence",
      icon: Sparkles,
    },
    {
      to: "/client/wallet",
      title: "Add Credits",
      description: "Top up balance & billing",
      icon: CreditCard,
    },
  ];

  return (
    <ClientLayout
      pageTitle="Overview"
      pageSubtitle=""
      topbarActions={{ submitTask: false }}
    >
      <div className="ps-monitor-page ps-overview-page">
        {/* 1. Compact Page Header */}
        <header className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Overview</h1>
            <p className="ps-page-subtitle">
              Manage your research and monitoring activity.
            </p>
          </div>
          <div className="ps-header-actions">
            <button
              type="button"
              className="ps-btn-icon"
              onClick={() => void fetchDashboardData({ silent: true })}
              disabled={refreshing || loading}
              aria-label="Refresh overview"
              title="Refresh overview"
            >
              <RefreshCw size={15} className={refreshing ? "ps-spin" : ""} />
            </button>
            <Link to="/client/submit-task" className="ps-btn-white">
              <Plus size={15} aria-hidden="true" />
              <span>New Task</span>
            </Link>
          </div>
        </header>

        {error && (
          <div className="ps-alert error" role="alert" style={{ marginBottom: 0 }}>
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void fetchDashboardData({ silent: true })}
              className="ps-btn-dark"
              style={{ height: 32, padding: "0 12px" }}
            >
              <RefreshCw size={13} /> Retry
            </button>
          </div>
        )}

        <form className="ps-ov-paste" onSubmit={(event) => { event.preventDefault(); navigate(`/client/start?${new URLSearchParams({ url: link.trim() })}`); }}>
          <PasteBar label="Paste any link to see what NetShare can do with it" value={link} onChange={setLink} action="Show me" disabled={!link.trim()} />
        </form>

        {/* 2. Four Compact Summary Metrics */}
        <section className="ps-ov-metrics" aria-label="Account and task metrics">
          {metricCards.map((card) => {
            const Icon = card.icon;
            return (
              <div className="ps-ov-metric-card" key={card.key}>
                <div className="ps-ov-metric-top">
                  <span className="ps-ov-metric-label">{card.label}</span>
                  <Icon
                    size={15}
                    className="ps-ov-metric-icon"
                    aria-hidden="true"
                  />
                </div>
                <div
                  className={`ps-ov-metric-value ${
                    card.unavailable ? "is-unavailable" : ""
                  }`}
                >
                  {card.value}
                </div>
                <div className="ps-ov-metric-context">{card.context}</div>
              </div>
            );
          })}
        </section>

        {/* 3. Quick Actions */}
        <section className="ps-ov-actions" aria-label="Quick actions">
          {quickActions.map((action) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.to}
                to={action.to}
                className="ps-ov-action-card"
              >
                <span className="ps-ov-action-icon" aria-hidden="true">
                  <Icon size={16} />
                </span>
                <span className="ps-ov-action-body">
                  <strong>{action.title}</strong>
                  <span>{action.description}</span>
                </span>
                <ChevronRight
                  size={15}
                  className="ps-ov-action-chevron"
                  aria-hidden="true"
                />
              </Link>
            );
          })}
        </section>

        {/* 4. Task Activity Chart */}
        <section className="ps-ov-card" aria-label="Task activity">
          <div className="ps-ov-card-header">
            <div>
              <h2 className="ps-ov-section-title">Task Activity</h2>
              <span className="ps-ov-card-meta">
                Last 14 days · Grouped by {activity.timezoneLabel}
              </span>
            </div>
            {!loading && !tasksFailed && (
              <span className="ps-ov-card-count">
                {activity.totalInPeriod}{" "}
                {activity.totalInPeriod === 1 ? "task" : "tasks"}
              </span>
            )}
          </div>

          {loading ? (
            <div className="ps-ov-empty">Loading task activity...</div>
          ) : tasksFailed ? (
            <div className="ps-ov-empty">Task activity is unavailable.</div>
          ) : !activity.hasActivity ? (
            <div className="ps-ov-empty">
              No recorded task activity in the last 14 days (UTC).
            </div>
          ) : (
            <div className="ps-ov-chart">
              <div className="ps-ov-chart-plot">
                <div className="ps-ov-chart-y" aria-hidden="true">
                  {activity.ticks.map((tick) => (
                    <span key={tick}>{tick}</span>
                  ))}
                </div>
                <div className="ps-ov-chart-bars-area">
                  <div className="ps-ov-chart-grid" aria-hidden="true">
                    {activity.ticks.map((tick) => (
                      <div key={tick} className="ps-ov-chart-gridline" />
                    ))}
                  </div>
                  <div className="ps-ov-chart-cols">
                    {activity.days.map((day, index) => {
                      const pct =
                        day.count > 0
                          ? Math.max(
                              6,
                              Math.round((day.count / activity.scaleMax) * 100)
                            )
                          : 0;
                      const isTooltipVisible = hoveredDay === day.key;
                      return (
                        <div
                          key={day.key}
                          className="ps-ov-chart-col"
                          tabIndex={0}
                          aria-label={`${day.fullLabel} (${activity.timezoneLabel}): ${day.count} ${day.count === 1 ? "task" : "tasks"}`}
                          title={`${day.fullLabel} (${activity.timezoneLabel}): ${day.count} ${day.count === 1 ? "task" : "tasks"}`}
                          onMouseEnter={() => setHoveredDay(day.key)}
                          onMouseLeave={() => setHoveredDay(null)}
                          onFocus={() => setHoveredDay(day.key)}
                          onBlur={() => setHoveredDay(null)}
                        >
                          {isTooltipVisible && (
                            <div className="ps-ov-chart-tooltip" role="tooltip">
                              <strong>
                                {day.count}{" "}
                                {day.count === 1 ? "task" : "tasks"}
                              </strong>
                              <span>
                                {day.shortLabel} ({activity.timezoneLabel})
                              </span>
                            </div>
                          )}
                          <div className="ps-ov-chart-bar-wrap">
                            {day.count > 0 && (
                              <div
                                className="ps-ov-chart-bar"
                                style={{ height: `${pct}%` }}
                              />
                            )}
                          </div>
                          <span
                            className={`ps-ov-chart-x ${
                              index % 2 === 1 ? "is-odd" : ""
                            }`}
                          >
                            {day.shortLabel}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* 5. Unified Recent Activity */}
        <section className="ps-ov-card" aria-label="Recent activity">
          <div className="ps-ov-card-header">
            <h2 className="ps-ov-section-title">Recent Activity</h2>
            <Link to="/client/notifications" className="ps-ov-view-all">
              <span>View All</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>

          {loading ? (
            <div className="ps-ov-empty">Loading recent activity...</div>
          ) : recentActivity.length === 0 ? (
            <div className="ps-ov-empty">
              {error
                ? "Recent activity is currently unavailable."
                : "No recent account activity yet."}
            </div>
          ) : (
            <div className="ps-ov-activity-list">
              {recentActivity.map((item) => {
                const Icon = ACTIVITY_ICONS[item.kind] || Activity;
                return (
                  <Link
                    key={item.id}
                    to={item.to}
                    className="ps-ov-activity-row"
                  >
                    <span
                      className={`ps-ov-activity-icon tone-${
                        item.status?.tone || "neutral"
                      }`}
                      aria-hidden="true"
                    >
                      <Icon size={15} />
                    </span>

                    <div className="ps-ov-activity-main">
                      <span className="ps-ov-activity-title">{item.title}</span>
                      {item.secondary && (
                        <span
                          className="ps-ov-activity-secondary"
                          title={item.secondary}
                        >
                          {item.secondary}
                        </span>
                      )}
                    </div>

                    <div className="ps-ov-activity-meta">
                      {item.status?.label && (
                        <span
                          className={`ps-ov-activity-badge tone-${
                            item.status.tone || "neutral"
                          }`}
                        >
                          {item.status.label}
                        </span>
                      )}
                      <time
                        className="ps-ov-activity-time"
                        dateTime={new Date(item.timestamp).toISOString()}
                      >
                        {formatActivityTimestamp(item.timestamp)}
                      </time>
                      <ChevronRight
                        size={14}
                        className="ps-ov-activity-arrow"
                        aria-hidden="true"
                      />
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </ClientLayout>
  );
}

export default ClientDashboard;
