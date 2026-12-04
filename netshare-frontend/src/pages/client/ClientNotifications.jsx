import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Bell, Check, ArrowUpRight, RefreshCw } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";

const fallbackLink = (item) => {
  if (item?.link) return item.link;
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

export default function ClientNotifications() {
  const { socket } = useSocket();
  const [statusFilter, setStatusFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState({ notifications: [], unreadCount: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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

  const totalPages = Math.max(1, Math.ceil((data.total || 0) / limit));
  const currentPage = Math.floor(offset / limit) + 1;

  return (
    <ClientLayout pageTitle="Notifications" pageSubtitle="">
      <div className="ps-mytasks-page">
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Notifications</h1>
            <p className="ps-page-subtitle">
              Real-time account activity for task lifecycle, monitors, refunds, and billing updates.
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              className="ps-btn-dark"
              onClick={() => void loadNotifications()}
              disabled={loading}
            >
              <RefreshCw size={14} className={loading ? "spin" : ""} />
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
                <span>Mark All Read ({data.unreadCount})</span>
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="ps-alert error" role="alert">
            <span>{error}</span>
          </div>
        )}

        <div className="ps-card ps-table-panel-card">
          <div className="ps-table-filter-bar" style={{ justifyContent: "space-between" }}>
            <div className="ps-filter-pills">
              {["all", "unread", "read"].map((st) => (
                <button
                  key={st}
                  type="button"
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

            <div className="ps-filter-pills" style={{ alignItems: "center", gap: 8 }}>
              <button
                type="button"
                className="ps-btn-dark"
                disabled={loading || offset === 0}
                onClick={() => setOffset((prev) => Math.max(0, prev - limit))}
              >
                Previous
              </button>
              <span style={{ color: "#92979d", fontSize: 12 }}>
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                className="ps-btn-dark"
                disabled={loading || offset + limit >= data.total}
                onClick={() => setOffset((prev) => prev + limit)}
              >
                Next
              </button>
            </div>
          </div>

          {loading && data.notifications.length === 0 ? (
            <div className="ps-loading-state">Loading notifications...</div>
          ) : data.notifications.length === 0 ? (
            <div className="ps-empty-state" style={{ padding: "40px 20px" }}>
              <Bell size={24} style={{ opacity: 0.6, marginBottom: 8 }} />
              <p style={{ margin: 0 }}>No notifications in this view.</p>
            </div>
          ) : (
            <div className="ps-table-wrapper">
              <table className="ps-data-table">
                <thead>
                  <tr>
                    <th style={{ width: "12%" }}>Status</th>
                    <th style={{ width: "20%" }}>Event</th>
                    <th style={{ width: "38%" }}>Details</th>
                    <th style={{ width: "16%" }}>Timestamp</th>
                    <th style={{ width: "14%", textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.notifications.map((item) => {
                    const targetLink = fallbackLink(item);
                    return (
                      <tr key={item._id}>
                        <td>
                          <span className={`ps-badge ${item.status === "unread" ? "pending" : "completed"}`}>
                            {item.status}
                          </span>
                        </td>
                        <td style={{ color: "#ffffff", fontWeight: 600 }}>
                          {item.title || item.type?.replace(/_/g, " ") || "Update"}
                        </td>
                        <td style={{ color: "#d1d5db" }}>{item.message}</td>
                        <td style={{ color: "#92979d", fontSize: 12 }}>
                          {new Date(item.createdAt).toLocaleString()}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <div style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                            {item.status === "unread" && (
                              <button
                                type="button"
                                className="ps-btn-dark"
                                style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                                disabled={busy}
                                onClick={() => void markRead(item._id)}
                              >
                                Mark read
                              </button>
                            )}
                            <Link
                              to={targetLink}
                              className="ps-btn-dark"
                              style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                              onClick={() => {
                                if (item.status === "unread") void markRead(item._id);
                              }}
                            >
                              <span>Open</span>
                              <ArrowUpRight size={13} />
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </ClientLayout>
  );
}
