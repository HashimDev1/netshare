import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Eye, Pause, Play, RefreshCw, Search, X, XCircle } from "lucide-react";
import AdminLayout from "../../layouts/AdminLayout";
import AdminPagination from "./AdminPagination";
import axiosInstance from "../../api/axiosInstance";
import {
  cancelAdminMonitor,
  getAdminMonitorDetails,
  getAdminMonitors,
  pauseAdminMonitor,
  resumeAdminMonitor,
} from "../../api/adminApi";
import "./AdminDataPage.css";

const KINDS = [
  ["", "All monitor types"],
  ["ssl", "SSL Certificate"],
  ["uptime", "Regional Uptime"],
  ["content_change", "Content Change"],
  ["ecommerce", "E-Commerce"],
];

const formatPriceUnits = (minor, currency = "", fractionDigits = 2) => {
  if (minor == null || !Number.isFinite(Number(minor))) return "—";
  const exp = Number.isInteger(fractionDigits) ? fractionDigits : 2;
  return `${(Number(minor) / (10 ** exp)).toFixed(exp)}${currency ? ` ${currency}` : ""}`;
};

const formatDateTime = (value) =>
  value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : "—";

export default function ManageMonitors() {
  const [monitors, setMonitors] = useState([]);
  const [services, setServices] = useState([]);
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedDetail, setSelectedDetail] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [monRes, svcRes] = await Promise.all([
        getAdminMonitors({
          ...(kind ? { kind } : {}),
          ...(status ? { status } : {}),
        }),
        axiosInstance.get("/tasks/service-status").catch(() => ({ data: { services: [] } })),
      ]);
      setMonitors(Array.isArray(monRes?.monitors) ? monRes.monitors : []);
      setServices(Array.isArray(svcRes?.data?.services) ? svcRes.data.services : []);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load monitors.");
    } finally {
      setLoading(false);
    }
  }, [kind, status]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const filteredMonitors = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return monitors;
    return monitors.filter((m) =>
      `${m.title || ""} ${m.targetUrl || ""} ${m.client?.name || ""} ${m.client?.email || ""} ${m.targetRegion || ""}`
        .toLowerCase()
        .includes(q)
    );
  }, [monitors, searchTerm]);

  const pageMonitors = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredMonitors.slice(start, start + pageSize);
  }, [filteredMonitors, page, pageSize]);

  const openInspect = async (monitor) => {
    setDetailLoading(true);
    setError("");
    try {
      const detail = await getAdminMonitorDetails(monitor.kind, monitor._id);
      setSelectedDetail(detail);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to inspect monitor execution history.");
    } finally {
      setDetailLoading(false);
    }
  };

  const handleAction = async (monitor, action) => {
    setBusyId(`${action}:${monitor._id}`);
    setMessage("");
    setError("");
    try {
      let data;
      if (action === "cancel") data = await cancelAdminMonitor(monitor.kind, monitor._id);
      else if (action === "pause") data = await pauseAdminMonitor(monitor.kind, monitor._id);
      else data = await resumeAdminMonitor(monitor.kind, monitor._id);
      setMessage(data?.message || `Monitor ${monitor._id} ${action} processed.`);
      await load();
      if (selectedDetail?.monitor?._id === monitor._id) {
        const refreshed = await getAdminMonitorDetails(monitor.kind, monitor._id);
        setSelectedDetail(refreshed);
      }
    } catch (err) {
      setError(err.response?.data?.message || `Monitor ${action} failed.`);
    } finally {
      setBusyId("");
    }
  };

  return (
    <AdminLayout>
      <div className="admin-data-page">
        <div className="admin-data-heading">
          <div>
            <h2>Platform Monitors Oversight</h2>
            <p>Inspect client SSL, Uptime, Content Change, and E-Commerce monitors, execution history, node provenance, and billing records.</p>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Link className="admin-data-refresh" to="/admin/marketplace/products" style={{ textDecoration: "none" }}>
              Service Catalog &amp; Products
            </Link>
            <Link className="admin-data-refresh" to="/admin/marketplace/orders" style={{ textDecoration: "none" }}>
              Marketplace Orders
            </Link>
            <button className="admin-data-refresh" onClick={load} disabled={loading}>
              <RefreshCw size={16} className={loading ? "is-spinning" : ""} /> Refresh
            </button>
          </div>
        </div>

        {services.length > 0 && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: 10,
              marginBottom: 16,
            }}
            aria-label="Live monitoring and service availability"
          >
            {services.map((svc) => (
              <div
                key={svc.id}
                style={{
                  padding: "12px 14px",
                  borderRadius: 12,
                  border: "1px solid #262a2e",
                  background: "#0b0d0f",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <strong style={{ fontSize: 12.5, color: "#f3f4f6" }}>{svc.name}</strong>
                  <span className={`admin-data-badge ${svc.status === "available" ? "active" : "pending"}`}>
                    {svc.statusLabel || svc.status}
                  </span>
                </div>
                <p style={{ margin: "6px 0 0", fontSize: 11.5, color: "#94a3b8", lineHeight: 1.45 }}>
                  {svc.limitation || svc.summary}
                </p>
              </div>
            ))}
          </div>
        )}

        <div className="admin-data-toolbar" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <label>
            <Search size={14} />
            <input
              type="search"
              placeholder="Filter by target domain, product, or client..."
              value={searchTerm}
              onChange={(e) => { setSearchTerm(e.target.value); setPage(1); }}
            />
          </label>
          <select value={kind} onChange={(e) => { setKind(e.target.value); setPage(1); }}>
            {KINDS.map(([val, label]) => (
              <option key={val} value={val}>{label}</option>
            ))}
          </select>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="completed">Completed</option>
            <option value="budget_exhausted">Budget Exhausted</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>

        {message && <div className="admin-data-empty" style={{ color: "#10b981", marginBottom: 12 }}>{message}</div>}
        {error && <div className="admin-data-error" role="alert">{error}</div>}

        {!loading && !error && filteredMonitors.length > 0 && (
          <AdminPagination
            page={page}
            pageSize={pageSize}
            total={filteredMonitors.length}
            onPageChange={setPage}
            onPageSizeChange={(sz) => { setPageSize(sz); setPage(1); }}
          />
        )}

        {loading ? (
          <div className="admin-data-empty">Loading monitors…</div>
        ) : filteredMonitors.length === 0 ? (
          <div className="admin-data-empty">No scheduled monitors match the selected filters.</div>
        ) : (
          <div className="admin-data-table-wrap">
            <table className="admin-data-table">
              <thead>
                <tr>
                  <th>Service</th>
                  <th>Target</th>
                  <th>Client</th>
                  <th>Region</th>
                  <th>Progress / Health</th>
                  <th>Budget / Spent</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageMonitors.map((m) => (
                  <tr key={`${m.kind}-${m._id}`}>
                    <td><strong>{m.serviceType}</strong></td>
                    <td>
                      <div>{m.title}</div>
                      <small style={{ color: "#94a3b8" }}>{m.targetUrl}</small>
                    </td>
                    <td>
                      <div>{m.client?.name || "—"}</div>
                      <small style={{ color: "#94a3b8" }}>{m.client?.email || ""}</small>
                    </td>
                    <td>{m.targetRegion}</td>
                    <td>
                      <div>{m.completedRuns} ok / {m.failedRuns} fail ({m.scheduledRuns}/{m.maxRuns})</div>
                      {(m.lastCertificateStatus || m.lastFailureCategory) && (
                        <small style={{ color: m.lastFailureCategory || ["expired", "untrusted", "expiring_soon", "failed"].includes(m.lastCertificateStatus) ? "#fbbf24" : "#34d399" }}>
                          {m.lastCertificateStatus || m.lastFailureCategory}
                        </small>
                      )}
                    </td>
                    <td>{m.spentCredits} / {m.creditBudget} credits (refund: {m.refundedCredits || 0})</td>
                    <td><span className={`admin-data-badge ${m.status}`}>{m.status}</span></td>
                    <td>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="admin-data-refresh"
                          disabled={detailLoading}
                          onClick={() => openInspect(m)}
                        >
                          <Eye size={14} /> Inspect
                        </button>
                        {m.status === "active" && (
                          <button
                            type="button"
                            className="admin-data-refresh"
                            disabled={Boolean(busyId)}
                            onClick={() => handleAction(m, "pause")}
                          >
                            <Pause size={14} /> {busyId === `pause:${m._id}` ? "..." : "Pause"}
                          </button>
                        )}
                        {m.status === "paused" && (
                          <button
                            type="button"
                            className="admin-data-refresh"
                            disabled={Boolean(busyId)}
                            onClick={() => handleAction(m, "resume")}
                          >
                            <Play size={14} /> {busyId === `resume:${m._id}` ? "..." : "Resume"}
                          </button>
                        )}
                        {["active", "paused"].includes(m.status) && (
                          <button
                            type="button"
                            className="admin-data-refresh"
                            disabled={Boolean(busyId)}
                            onClick={() => handleAction(m, "cancel")}
                          >
                            <XCircle size={14} /> {busyId === `cancel:${m._id}` ? "Cancelling..." : "Stop & Refund"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {selectedDetail && (
          <div
            role="presentation"
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 1000,
              background: "rgba(0,0,0,0.78)",
              display: "grid",
              placeItems: "center",
              padding: 20,
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="admin-mon-inspect-title"
              style={{
                width: "min(1040px, 100%)",
                maxHeight: "88vh",
                overflowY: "auto",
                background: "#0d0f12",
                border: "1px solid #2b3036",
                borderRadius: 16,
                padding: 24,
                display: "grid",
                gap: 18,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div>
                  <span className={`admin-data-badge ${selectedDetail.monitor.status}`}>{selectedDetail.kind} · {selectedDetail.monitor.status}</span>
                  <h3 id="admin-mon-inspect-title" style={{ margin: "8px 0 4px", color: "#f8fafc" }}>
                    {selectedDetail.monitor.productName || selectedDetail.monitor.hostname || selectedDetail.monitor.targetUrl}
                  </h3>
                  <small style={{ color: "#94a3b8" }}>
                    Client: {selectedDetail.monitor.clientId?.email || "—"} · Budget: {selectedDetail.monitor.creditBudget} credits · Spent: {selectedDetail.monitor.spentCredits} · Refunded: {selectedDetail.monitor.refundedCredits}
                  </small>
                </div>
                <button type="button" className="admin-data-refresh" onClick={() => setSelectedDetail(null)}>
                  <X size={16} /> Close
                </button>
              </div>

              {(selectedDetail.monitor.lastErrorReason || selectedDetail.monitor.lastFailureCategory) && (
                <div className="admin-data-error" style={{ marginBottom: 0 }}>
                  <strong>Latest Failure ({selectedDetail.monitor.lastFailureCategory || "probe"}):</strong>{" "}
                  {selectedDetail.monitor.lastErrorReason}
                </div>
              )}

              <div>
                <h4 style={{ margin: "0 0 8px", color: "#e2e8f0" }}>Execution &amp; Probe History ({selectedDetail.runs.length})</h4>
                {selectedDetail.runs.length === 0 ? (
                  <p style={{ color: "#94a3b8", fontSize: 12.5 }}>No scheduled runs executed yet.</p>
                ) : (
                  <div className="admin-data-table-wrap">
                    <table className="admin-data-table" style={{ minWidth: 680 }}>
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Status</th>
                          <th>Node Region</th>
                          <th>Completed</th>
                          <th>Outcome / Failure Details</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedDetail.runs.map((r) => (
                          <tr key={r._id}>
                            <td>#{r.sequence}</td>
                            <td><span className={`admin-data-badge ${r.status}`}>{r.certificateStatus || r.status}</span></td>
                            <td>{r.nodeRegion || r.region || "—"}</td>
                            <td>{formatDateTime(r.completedAt || r.scheduledAt)}</td>
                            <td>
                              {r.fingerprintSha256 && <div>FP: <code>{r.fingerprintSha256.slice(0, 16)}…</code> · {r.daysRemaining}d left</div>}
                              {r.priceMinorUnits != null && (
                                <div>
                                  Price: {formatPriceUnits(r.priceMinorUnits, r.currency, r.currencyFractionDigits)} · Stock: {r.stockAvailable === true ? "In Stock" : r.stockAvailable === false ? "Out of Stock" : "Unknown"}
                                </div>
                              )}
                              {r.httpStatus != null && <div>HTTP {r.httpStatus} ({r.responseLatencyMs ?? "—"} ms)</div>}
                              {r.errorReason && <div style={{ color: "#fca5a5" }}>{r.errorReason}</div>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div>
                <h4 style={{ margin: "0 0 8px", color: "#e2e8f0" }}>Linked Tasks &amp; Node Provenance ({selectedDetail.tasks.length})</h4>
                {selectedDetail.tasks.length === 0 ? (
                  <p style={{ color: "#94a3b8", fontSize: 12.5 }}>No linked node tasks yet.</p>
                ) : (
                  <div className="admin-data-table-wrap">
                    <table className="admin-data-table" style={{ minWidth: 680 }}>
                      <thead>
                        <tr>
                          <th>Task ID</th>
                          <th>Service Type</th>
                          <th>Assigned Node</th>
                          <th>Verified Country</th>
                          <th>Cost</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedDetail.tasks.map((t) => (
                          <tr key={t._id}>
                            <td><code>{String(t._id).slice(-8)}</code></td>
                            <td>{t.serviceType}</td>
                            <td>{t.assignedNodeId ? `${t.assignedNodeId.deviceName || "Node"} (${t.assignedNodeId.reliabilityScore ?? "—"}%)` : "Unassigned"}</td>
                            <td>{t.assignedNodeId?.countryName || t.targetRegion}</td>
                            <td>{t.estimatedCost} credits</td>
                            <td><span className={`admin-data-badge ${t.status}`}>{t.status}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div>
                <h4 style={{ margin: "0 0 8px", color: "#e2e8f0" }}>Billing &amp; Ledger Records ({selectedDetail.transactions.length})</h4>
                {selectedDetail.transactions.length === 0 ? (
                  <p style={{ color: "#94a3b8", fontSize: 12.5 }}>No ledger transactions recorded for this monitor yet.</p>
                ) : (
                  <div className="admin-data-table-wrap">
                    <table className="admin-data-table" style={{ minWidth: 680 }}>
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Account</th>
                          <th>Amount</th>
                          <th>Balance After</th>
                          <th>Description</th>
                          <th>Recorded</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedDetail.transactions.map((tx) => (
                          <tr key={tx._id}>
                            <td><span className={`admin-data-badge ${tx.type}`}>{tx.type}</span></td>
                            <td>{tx.userId?.email || "—"}</td>
                            <td>{tx.type === "credit" ? `+${tx.amount}` : `-${tx.amount}`} credits</td>
                            <td>{tx.balanceAfter}</td>
                            <td>{tx.description}</td>
                            <td>{formatDateTime(tx.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
