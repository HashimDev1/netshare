import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, Copy, Download, Eye, Sparkles } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import {
  CompactMetricsRow,
  MonitorEmptyState,
  MonitorPageHeader,
  MonitorToolbar,
  RowActionMenu,
} from "../../components/client/MonitorPagePrimitives";

const HELP_SECTIONS = [
  {
    heading: "Submitted Tasks",
    body: "Track execution progress, assigned execution region, credit cost, and verified test outcomes across all services.",
  },
  {
    heading: "Reports & AI Analysis",
    body: "Click any task row to inspect full overview metrics, historical logs, CSV downloads, or open the task directly in AI Agent.",
  },
];

function MyTasks() {
  const navigate = useNavigate();
  const { socket } = useSocket();
  const [tasks, setTasks] = useState([]);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [serviceFilter, setServiceFilter] = useState("all");
  const [sortBy, setSortBy] = useState("newest");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [actionMessage, setActionMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [copiedId, setCopiedId] = useState("");

  const fetchTasks = useCallback(async () => {
    try {
      setLoading(true);
      setActionError("");
      const res = await axiosInstance.get("/tasks/my-tasks");
      setTasks(res.data.tasks || []);
    } catch (error) {
      setActionError(error.response?.data?.message || "Failed to load tasks.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const refresh = () =>
      axiosInstance
        .get("/tasks/my-tasks")
        .then((res) => {
          if (active) setTasks(res.data.tasks || []);
        })
        .catch((error) => {
          if (active) setActionError(error.response?.data?.message || "Could not load tasks.");
        })
        .finally(() => {
          if (active) setLoading(false);
        });

    void refresh();
    const timer = setInterval(refresh, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!socket) return undefined;
    const onTaskStatus = () => void fetchTasks();
    socket.on("task:status", onTaskStatus);
    return () => socket.off("task:status", onTaskStatus);
  }, [socket, fetchTasks]);

  const handleCopyId = (id) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(id);
      setCopiedId(id);
      setTimeout(() => setCopiedId(""), 1800);
    }
  };

  const downloadReport = async (task) => {
    try {
      setActionMessage("");
      setActionError("");
      const res = await axiosInstance.get(`/tasks/${task._id}/report.csv`, {
        responseType: "blob",
      });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `netshare-task-${task._id}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setActionError(error.response?.data?.message || "Report download failed.");
    }
  };

  const formatServiceType = (type) => {
    if (!type) return "Web Check";
    return type
      .replace(/_/g, " ")
      .replace(/\b\w/g, (char) => char.toUpperCase());
  };

  const serviceOptions = useMemo(() => {
    const types = [...new Set(tasks.map((t) => t.serviceType).filter(Boolean))];
    return [
      { value: "all", label: "All services" },
      ...types.map((s) => ({ value: s, label: formatServiceType(s) })),
    ];
  }, [tasks]);

  const stats = useMemo(() => {
    return {
      total: tasks.length,
      running: tasks.filter((t) => ["pending", "assigned", "running"].includes(t.status)).length,
      completed: tasks.filter((t) => ["completed", "settled"].includes(t.status)).length,
      failed: tasks.filter((t) => t.status === "failed").length,
    };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = tasks.filter((task) => {
      if (status !== "all" && task.status !== status) return false;
      if (serviceFilter !== "all" && task.serviceType !== serviceFilter) return false;
      if (q) {
        const hay = `${task.targetUrl || ""} ${task.serviceType || ""} ${task.targetRegion || ""} ${task._id || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === "oldest") {
      return [...rows].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    }
    if (sortBy === "cost") {
      return [...rows].sort((a, b) => Number(b.estimatedCost || 0) - Number(a.estimatedCost || 0));
    }
    return rows;
  }, [tasks, search, status, serviceFilter, sortBy]);

  const pageSize = 20;
  const totalPages = Math.max(1, Math.ceil(filteredTasks.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedTasks = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredTasks.slice(start, start + pageSize);
  }, [filteredTasks, currentPage]);

  const hasFilters = Boolean(search.trim() || status !== "all" || serviceFilter !== "all");

  return (
    <ClientLayout pageTitle="My Tasks" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="My Tasks"
          subtitle="Track submitted checks, execution status, and inspection results."
          createTo="/client/submit-task"
          createLabel="Submit Task"
          onRefresh={fetchTasks}
          refreshing={loading}
          helpTitle="My Tasks Guide"
          helpSections={HELP_SECTIONS}
        />

        {actionError && (
          <div className="ps-alert error" role="alert">
            <span>{actionError}</span>
            <button type="button" className="ps-btn-dark" style={{ height: 32 }} onClick={fetchTasks}>
              Retry
            </button>
          </div>
        )}
        {actionMessage && (
          <div className="ps-alert success" role="status">
            <span>{actionMessage}</span>
          </div>
        )}

        <CompactMetricsRow
          loading={loading && !tasks.length}
          error={Boolean(actionError && !tasks.length)}
          metrics={[
            { key: "total", label: "Total tasks", value: stats.total },
            { key: "running", label: "Pending / running", value: stats.running },
            { key: "completed", label: "Completed", value: stats.completed, tone: "good" },
            {
              key: "failed",
              label: "Failed",
              value: stats.failed,
              tone: stats.failed > 0 ? "bad" : "",
            },
          ]}
        />

        <section className="ps-monitor-panel" aria-label="Submitted tasks">
          <MonitorToolbar
            search={search}
            onSearchChange={(val) => {
              setSearch(val);
              setPage(1);
            }}
            searchPlaceholder="Search by URL, region, or ID..."
            filters={[
              {
                label: "Status",
                value: status,
                onChange: (val) => {
                  setStatus(val);
                  setPage(1);
                },
                options: [
                  { value: "all", label: "All statuses" },
                  { value: "pending", label: "Pending" },
                  { value: "assigned", label: "Assigned" },
                  { value: "running", label: "Running" },
                  { value: "completed", label: "Completed" },
                  { value: "settled", label: "Settled" },
                  { value: "failed", label: "Failed" },
                  { value: "cancelled", label: "Cancelled" },
                ],
              },
              {
                label: "Service",
                value: serviceFilter,
                onChange: (val) => {
                  setServiceFilter(val);
                  setPage(1);
                },
                options: serviceOptions,
              },
            ]}
            sortValue={sortBy}
            onSortChange={setSortBy}
            sortOptions={[
              { value: "newest", label: "Sort: Newest" },
              { value: "oldest", label: "Sort: Oldest" },
              { value: "cost", label: "Sort: Cost" },
            ]}
          />

          {loading && !tasks.length ? (
            <div className="ps-loading-state">Loading tasks...</div>
          ) : !actionError && !filteredTasks.length ? (
            <MonitorEmptyState
              hasFilters={hasFilters}
              onClearFilters={() => {
                setSearch("");
                setStatus("all");
                setServiceFilter("all");
              }}
              emptyTitle="No tasks yet."
              emptyDescription="Submit a task to test availability, performance, SSL, or capture page data."
              createTo="/client/submit-task"
              createLabel="Submit Task"
            />
          ) : (
            <div className="ps-table-wrapper">
              <table className="ps-monitor-table">
                <thead>
                  <tr>
                    <th>Target &amp; service</th>
                    <th>Region</th>
                    <th>Status</th>
                    <th>Cost</th>
                    <th>Created</th>
                    <th style={{ textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedTasks.map((task) => {
                    const isCopied = copiedId === task._id;
                    const canCsv = ["completed", "settled"].includes(task.status);
                    const rowActions = [
                      {
                        label: "View details",
                        icon: <Eye size={14} />,
                        onClick: () => navigate(`/client/tasks/${task._id}`),
                      },
                      {
                        label: "Ask AI",
                        icon: <Sparkles size={14} />,
                        onClick: () =>
                          navigate(
                            `/client/agent?serviceType=${encodeURIComponent(
                              task.serviceType || ""
                            )}&targetId=${encodeURIComponent(task._id)}`
                          ),
                      },
                      {
                        label: isCopied ? "ID Copied" : "Copy task ID",
                        icon: isCopied ? <Check size={14} /> : <Copy size={14} />,
                        onClick: () => handleCopyId(task._id),
                      },
                      ...(canCsv
                        ? [
                            {
                              label: "Download CSV",
                              icon: <Download size={14} />,
                              onClick: () => downloadReport(task),
                            },
                          ]
                        : []),
                    ];

                    return (
                      <tr
                        key={task._id}
                        tabIndex={0}
                        onClick={() => navigate(`/client/tasks/${task._id}`)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") navigate(`/client/tasks/${task._id}`);
                        }}
                      >
                        <td>
                          <span className="ps-cell-primary" title={task.targetUrl}>
                            {task.targetUrl}
                          </span>
                          <span className="ps-cell-secondary">
                            {formatServiceType(task.serviceType)} · {task._id.slice(-8)}
                          </span>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>{task.targetRegion || "—"}</td>
                        <td>
                          <span className={`ps-badge ${task.status || ""}`}>{task.status}</span>
                        </td>
                        <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>
                          {task.estimatedCost} credits
                        </td>
                        <td style={{ whiteSpace: "nowrap", color: "var(--ps-text-muted)" }}>
                          {new Date(task.createdAt).toLocaleDateString()}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <RowActionMenu actions={rowActions} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {filteredTasks.length > pageSize && (
            <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10 }}>
              <button
                type="button"
                className="ps-btn-dark"
                disabled={currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <span style={{ color: "var(--ps-text-muted)", fontSize: 12 }}>
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                className="ps-btn-dark"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </button>
            </div>
          )}
        </section>
      </div>
    </ClientLayout>
  );
}

export default MyTasks;
