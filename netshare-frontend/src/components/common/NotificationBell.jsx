import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Bell, Check, ArrowUpRight } from "lucide-react";
import axios from "../../api/axiosInstance";
import { useSocket } from "../../context/socketState";
import { useAuth } from "../../context/authState";
import "./NotificationBell.css";

const notificationHref = (item, role) => {
  const id = item?.relatedId ? String(item.relatedId) : "";
  const isAdmin = role === "admin";
  const isNodeOnly = role === "node_participant";
  if (item?.link && (!isNodeOnly || item.link.startsWith("/node") || item.link === "/disputes")) {
    return item.link;
  }
  switch (item?.relatedType) {
    case "task":
      return isAdmin ? "/admin/tasks" : isNodeOnly ? "/node/participation" : (id ? `/client/tasks/${id}` : "/client/tasks");
    case "topup":
    case "withdrawal":
    case "wallet":
    case "node_earnings":
      return isAdmin ? "/admin/payments" : isNodeOnly ? "/node/wallet" : "/client/wallet";
    case "node_warning":
    case "node":
      return isAdmin ? "/admin/nodes" : "/node/dashboard";
    case "admin_alert":
    case "alert":
      return "/admin/dashboard";
    case "uptime_monitor":
      return isAdmin ? "/admin/monitors" : (id ? `/client/uptime-monitors/${id}` : "/client/uptime-monitors");
    case "content_monitor":
      return isAdmin ? "/admin/monitors" : (id ? `/client/content-monitors/${id}` : "/client/content-monitors");
    case "ecommerce_monitor":
      return isAdmin ? "/admin/monitors" : (id ? `/client/ecommerce-monitors/${id}` : "/client/ecommerce-monitors");
    case "ssl_monitor":
      return isAdmin ? "/admin/monitors" : (id ? `/client/ssl-monitors/${id}` : "/client/ssl-monitors");
    case "intelligence_project":
      return isAdmin ? "/admin/intelligence" : (id ? `/client/intelligence/projects/${id}` : "/client/intelligence");
    case "dispute":
      return "/disputes";
    case "order":
      return isAdmin ? "/admin/marketplace/orders" : isNodeOnly ? "/node/orders" : "/client/orders";
    default:
      return isAdmin ? "/admin/dashboard" : isNodeOnly ? "/node/dashboard" : "/client/notifications";
  }
};

export default function NotificationBell() {
  const { socket } = useSocket();
  const { user } = useAuth() || {};
  const role = user?.role || "";
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ notifications: [], unreadCount: 0 });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const controlRef = useRef(null);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const currentRequest = ++requestId.current;
    try {
      const response = await axios.get("/notifications", {
        params: { status: "unread" },
      });
      if (currentRequest !== requestId.current) return;
      setData({
        notifications: (response.data.notifications || []).slice(0, 5),
        unreadCount: response.data.unreadCount || 0,
      });
      setError("");
    } catch {
      if (currentRequest === requestId.current) {
        setError("Could not load notifications.");
      }
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(refresh, 0);
    const interval = setInterval(refresh, 30000);
    return () => {
      clearTimeout(timer);
      clearInterval(interval);
      requestId.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    if (!socket) return undefined;
    const onNewNotification = () => {
      void refresh();
    };
    socket.on("notification:new", onNewNotification);
    return () => {
      socket.off("notification:new", onNewNotification);
    };
  }, [socket, refresh]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!controlRef.current?.contains(event.target)) setOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  const mark = async (id) => {
    if (busy) return;
    setBusy(true);
    requestId.current += 1;
    try {
      await axios.put(id ? `/notifications/${id}/read` : "/notifications/read-all");
      setData((previous) => ({
        notifications: id
          ? previous.notifications.filter((item) => item._id !== id)
          : [],
        unreadCount: id ? Math.max(0, previous.unreadCount - 1) : 0,
      }));
      setError("");
      await refresh();
    } catch {
      await refresh();
      setError("Could not mark notifications read.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="notification-control" ref={controlRef}>
      <button
        type="button"
        className={open ? "is-open" : ""}
        aria-label={`Notifications, ${data.unreadCount} unread`}
        aria-expanded={open}
        aria-controls="notification-panel"
        onClick={() => {
          setOpen((value) => !value);
          void refresh();
        }}
      >
        <Bell size={18} />
        {data.unreadCount > 0 && (
          <span className="notification-count">{data.unreadCount > 99 ? "99+" : data.unreadCount}</span>
        )}
      </button>

      {open && (
        <section className="notification-panel" id="notification-panel" aria-label="Notifications">
          <div className="notification-panel-header">
            <div>
              <span className="notification-panel-kicker">ACCOUNT ACTIVITY</span>
              <h4>Notifications <span>{data.unreadCount}</span></h4>
            </div>
            {data.unreadCount > 0 && (
              <button
                type="button"
                className="notification-read-all"
                disabled={busy}
                onClick={() => mark()}
              >
                <Check size={13} /> Mark all read
              </button>
            )}
          </div>

          {error && <p className="notification-error" role="alert">{error}</p>}
          {data.notifications.length === 0 ? (
            <div className="notification-empty">
              <span className="notification-empty-icon"><Bell size={17} /></span>
              <strong>All caught up</strong>
              <p>New notifications will appear here.</p>
            </div>
          ) : (
            <div className="notification-list">
              {data.notifications.map((item) => (
                <article key={item._id} className="notification-item">
                  <span className="notification-item-dot" aria-hidden="true" />
                  <div className="notification-item-content">
                    <Link
                      to={notificationHref(item, role)}
                      onClick={() => {
                        setOpen(false);
                        void mark(item._id);
                      }}
                      style={{ color: "inherit", textDecoration: "none", display: "block" }}
                    >
                      {item.title && <strong style={{ display: "block", fontSize: 12, marginBottom: 2 }}>{item.title}</strong>}
                      <p>{item.message}</p>
                    </Link>
                    <div className="notification-item-footer">
                      <time dateTime={item.createdAt}>
                        {new Date(item.createdAt).toLocaleString()}
                      </time>
                      <button type="button" disabled={busy} onClick={() => mark(item._id)}>
                        Mark read
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
          <div className="notification-panel-footer" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span>
              {data.unreadCount > 5
                ? `Showing 5 of ${data.unreadCount} unread`
                : "Activity log"}
            </span>
            <Link
              to={role === "admin" ? "/admin/dashboard" : role === "node_participant" ? "/node/dashboard" : "/client/notifications"}
              onClick={() => setOpen(false)}
              style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "inherit", fontWeight: 600 }}
            >
              <span>{["platform_client", "both"].includes(role) ? "View all" : "Dashboard"}</span>
              <ArrowUpRight size={13} />
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}
