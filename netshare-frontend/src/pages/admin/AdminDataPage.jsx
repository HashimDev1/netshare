import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Eye, Globe, RefreshCw, Search, X } from "lucide-react";
import AdminLayout from "../../layouts/AdminLayout";
import {
  getAdminLogs,
  getAdminNodes,
  getAdminTasks,
  getAdminTelemetryObservability,
  getAdminTransactions,
  reloadAdminGeoIp,
} from "../../api/adminApi";
import AdminPagination from "./AdminPagination";
import { formatVerifiedNodeRegion } from "../../utils/nodeCountry";
import { downloadCsv } from "../client/monitorExport";
import { useSocket } from "../../context/socketState";
import "./AdminDataPage.css";

const definitions = {
  nodes: {
    title: "Registered Nodes",
    description: "Review connected participant devices, GeoIP provenance, telemetry health, and network status.",
    load: getAdminNodes,
    key: "nodes",
    columns: [
      ["Node", (item) => item.deviceName || "Unnamed device", true],
      ["Participant", (item) => item.userId?.name || item.userId?.email || "—"],
      ["Region", (item) => formatVerifiedNodeRegion(item)],
      ["Connection", (item) => item.splitTunnelDetected ? "Split-Tunnel (Rejected)" : item.externalVpnDetected ? "VPN" : (item.egressVerified ? "Direct" : "Unverified")],
      ["Status", (item) => item.status || "Unknown", false, "status"],
      ["Bandwidth", (item) => `${Number(item.usedBandwidthMB || 0).toFixed(1)} MB`],
      ["Last seen", (item) => (item.lastSeenAt || item.lastSeen) ? new Date(item.lastSeenAt || item.lastSeen).toLocaleString() : "—"],
    ],
  },
  tasks: {
    title: "Testing Tasks",
    description: "Inspect task destinations, regional assignments, service types, and execution state.",
    load: getAdminTasks,
    key: "tasks",
    columns: [
      ["Task", (item) => item.targetUrl || "Website test", true],
      ["Client", (item) => item.clientId?.name || item.clientId?.email || "—"],
      ["Service", (item) => (item.serviceType || "—").replaceAll("_", " ")],
      ["Region", (item) => item.targetRegion || "—"],
      ["Status", (item) => item.status || "Unknown", false, "status"],
      ["Created", (item) => item.createdAt ? new Date(item.createdAt).toLocaleString() : "—"],
    ],
  },
  transactions: {
    title: "Credit Transactions",
    description: "Audit issued credits, task charges, refunds, marketplace debits, currency, and admin logs.",
    load: getAdminTransactions,
    key: "transactions",
    columns: [
      ["User", (item) => item.userId?.name || item.userId?.email || "—", true],
      ["Type", (item) => item.type || "—", false, "status"],
      ["Category", (item) => item.category || "other"],
      ["Amount", (item) => `${item.type === "debit" ? "−" : "+"}${item.amount ?? 0} ${item.currency || "credits"}`],
      ["Description", (item) => item.description || "—"],
      ["Status", (item) => item.status || "Unknown", false, "status"],
      ["Date", (item) => item.createdAt ? new Date(item.createdAt).toLocaleString() : "—"],
    ],
  },
};

export default function AdminDataPage({ kind }) {
  const config = definitions[kind];
  const { socket } = useSocket();
  const [items, setItems] = useState([]);
  const [logs, setLogs] = useState([]);
  const [observability, setObservability] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyMsg, setBusyMsg] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [secondaryFilter, setSecondaryFilter] = useState("");
  const [txView, setTxView] = useState("ledger"); // ledger | audit
  const [inspectTask, setInspectTask] = useState(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const refresh = useCallback(async () => {
    setPage(1);
    setLoading(true);
    try {
      const [data, obsRes, logsRes] = await Promise.all([
        config.load(),
        kind === "nodes" ? getAdminTelemetryObservability().catch(() => null) : Promise.resolve(null),
        kind === "transactions" ? getAdminLogs().catch(() => ({ logs: [] })) : Promise.resolve(null),
      ]);
      setItems(Array.isArray(data?.[config.key]) ? data[config.key] : []);
      if (obsRes) setObservability(obsRes);
      if (logsRes) setLogs(Array.isArray(logsRes?.logs) ? logsRes.logs : []);
      setError("");
    } catch (err) {
      setError(err.response?.data?.message || `Could not load ${config.title.toLowerCase()}.`);
    } finally {
      setLoading(false);
    }
  }, [config, kind]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  useEffect(() => {
    if (!socket || kind !== "nodes") return undefined;
    const handleNodeChange = () => {
      void refresh();
    };
    socket.on("node_status_change", handleNodeChange);
    socket.on("global_node_status", handleNodeChange);
    return () => {
      socket.off("node_status_change", handleNodeChange);
      socket.off("global_node_status", handleNodeChange);
    };
  }, [socket, kind, refresh]);

  const handleReloadGeoIp = async () => {
    setBusyMsg("Reloading GeoIP database...");
    setError("");
    try {
      const res = await reloadAdminGeoIp();
      setBusyMsg(res?.message || `GeoIP reloaded (${res?.countryDb || "verified"}).`);
      await refresh();
    } catch (err) {
      setBusyMsg("");
      setError(err.response?.data?.message || "Failed to reload GeoIP database.");
    }
  };

  const uniqueServices = useMemo(() => (
    kind === "tasks" ? [...new Set(items.map((t) => t.serviceType).filter(Boolean))] : []
  ), [items, kind]);

  const uniqueCategories = useMemo(() => (
    kind === "transactions" ? [...new Set(items.map((tx) => tx.category || "other"))] : []
  ), [items, kind]);

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const newestFirst = [...items].sort((a, b) => new Date(b.createdAt || b.updatedAt || 0) - new Date(a.createdAt || a.updatedAt || 0));
    return newestFirst.filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (kind === "tasks" && secondaryFilter && item.serviceType !== secondaryFilter) return false;
      if (kind === "transactions" && secondaryFilter && (item.category || "other") !== secondaryFilter) return false;
      if (!normalized) return true;
      return config.columns.some(([, render]) => String(render(item)).toLowerCase().includes(normalized));
    });
  }, [items, query, statusFilter, secondaryFilter, config, kind]);

  const pageItems = filtered.slice((page - 1) * pageSize, page * pageSize);

  const exportTasksCsv = () => {
    downloadCsv(
      `admin-tasks-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Task ID", "Target URL", "Client", "Service", "Region", "Cost", "Status", "Created At"],
      filtered.map((t) => [
        t._id,
        t.targetUrl,
        t.clientId?.email || t.clientId?.name || "",
        t.serviceType,
        t.targetRegion,
        t.estimatedCost ?? "",
        t.status,
        t.createdAt || "",
      ])
    );
  };

  return (
    <AdminLayout>
      <div className="admin-data-page">
        <div className="admin-data-heading">
          <div><h2>{config.title}</h2><p>{config.description}</p></div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {kind === "nodes" && (
              <button type="button" className="admin-data-refresh" onClick={handleReloadGeoIp}>
                <Globe size={15} /> Reload GeoIP DB
              </button>
            )}
            {kind === "tasks" && filtered.length > 0 && (
              <button type="button" className="admin-data-refresh" onClick={exportTasksCsv}>
                <Download size={15} /> Export CSV
              </button>
            )}
            <button type="button" className="admin-data-refresh" onClick={refresh} disabled={loading}>
              <RefreshCw size={16} className={loading ? "is-spinning" : ""} /> Refresh
            </button>
          </div>
        </div>

        {busyMsg && <div className="admin-data-empty" style={{ color: "#10b981", marginBottom: 12 }}>{busyMsg}</div>}

        {kind === "nodes" && observability?.databaseMetrics && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: 10,
              marginBottom: 14,
            }}
          >
            <div style={{ padding: "10px 14px", borderRadius: 10, border: "1px solid #262a2e", background: "#0b0d0f" }}>
              <small style={{ color: "#94a3b8", display: "block" }}>Physical / Test Nodes</small>
              <strong>
                {observability.databaseMetrics.nodes?.physicalDeviceCount ?? 0} real / {observability.databaseMetrics.nodes?.fixtureCount ?? 0} test
              </strong>
            </div>
            <div style={{ padding: "10px 14px", borderRadius: 10, border: "1px solid #262a2e", background: "#0b0d0f" }}>
              <small style={{ color: "#94a3b8", display: "block" }}>Telemetry Samples (Valid / Null)</small>
              <strong>
                {observability.databaseMetrics.telemetry?.measuredLatencyCount ?? 0} / {observability.databaseMetrics.telemetry?.nullLatencyCount ?? 0}
              </strong>
            </div>
            <div style={{ padding: "10px 14px", borderRadius: 10, border: "1px solid #262a2e", background: "#0b0d0f" }}>
              <small style={{ color: "#94a3b8", display: "block" }}>ML Shadow Evaluations</small>
              <strong>{observability.databaseMetrics.shadowEvaluations?.totalCount ?? 0} records</strong>
            </div>
          </div>
        )}

        {kind === "transactions" && (
          <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <button
              type="button"
              className="admin-data-refresh"
              style={txView === "ledger" ? { borderColor: "#10b981", color: "#6ee7b7" } : undefined}
              onClick={() => setTxView("ledger")}
            >
              Ledger Transactions ({items.length})
            </button>
            <button
              type="button"
              className="admin-data-refresh"
              style={txView === "audit" ? { borderColor: "#10b981", color: "#6ee7b7" } : undefined}
              onClick={() => setTxView("audit")}
            >
              Admin Audit Logs ({logs.length})
            </button>
          </div>
        )}

        {txView === "audit" && kind === "transactions" ? (
          <div className="admin-data-table-wrap">
            <table className="admin-data-table">
              <thead><tr><th>Action</th><th>Admin</th><th>Details</th><th>IP</th><th>Recorded</th></tr></thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l._id}>
                    <td><strong>{l.action}</strong></td>
                    <td>{l.adminId?.email || String(l.adminId || "—")}</td>
                    <td>{l.details}</td>
                    <td><code>{l.ipAddress || "—"}</code></td>
                    <td>{l.createdAt ? new Date(l.createdAt).toLocaleString() : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <>
            <div className="admin-data-toolbar" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <label style={{ flex: 1, minWidth: 220 }}>
                <Search size={16} />
                <input
                  value={query}
                  onChange={(event) => { setQuery(event.target.value); setPage(1); }}
                  placeholder={`Search ${config.title.toLowerCase()}...`}
                />
              </label>
              {kind === "tasks" && (
                <>
                  <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
                    <option value="">All statuses</option>
                    {["pending", "assigned", "running", "completed", "settled", "failed", "cancelled"].map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                  <select value={secondaryFilter} onChange={(e) => { setSecondaryFilter(e.target.value); setPage(1); }}>
                    <option value="">All service types</option>
                    {uniqueServices.map((s) => (
                      <option key={s} value={s}>{s.replaceAll("_", " ")}</option>
                    ))}
                  </select>
                </>
              )}
              {kind === "transactions" && (
                <>
                  <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
                    <option value="">All statuses</option>
                    {["completed", "pending", "failed"].map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                  <select value={secondaryFilter} onChange={(e) => { setSecondaryFilter(e.target.value); setPage(1); }}>
                    <option value="">All categories</option>
                    {uniqueCategories.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </>
              )}
            </div>

            {!loading && !error && (
              <AdminPagination
                page={page}
                pageSize={pageSize}
                total={filtered.length}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
              />
            )}
            {error && <div className="admin-data-error" role="alert">{error}</div>}
            {loading ? (
              <div className="admin-data-empty">Loading records…</div>
            ) : filtered.length === 0 ? (
              <div className="admin-data-empty">{query ? "No matching records." : "No records to show yet."}</div>
            ) : (
              <div className="admin-data-table-wrap">
                <table className="admin-data-table">
                  <thead>
                    <tr>
                      {config.columns.map(([label]) => <th key={label}>{label}</th>)}
                      {kind === "tasks" && <th>Inspect</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {pageItems.map((item) => (
                      <tr key={item._id}>
                        {config.columns.map(([label, render, primary, cellType]) => (
                          <td key={label}>
                            {cellType === "status"
                              ? <span className={`admin-data-badge ${String(render(item)).toLowerCase().replaceAll(" ", "-")}`}>{render(item)}</span>
                              : primary ? <strong>{render(item)}</strong> : render(item)}
                          </td>
                        ))}
                        {kind === "tasks" && (
                          <td>
                            <button type="button" className="admin-data-refresh" onClick={() => setInspectTask(item)}>
                              <Eye size={14} /> View
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {inspectTask && (
          <div className="admin-modal-backdrop" role="presentation" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.68)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 999, padding: 16 }}>
            <section className="admin-data-page" style={{ background: "#0f172a", border: "1px solid #334155", borderRadius: 12, padding: 20, maxWidth: 680, width: "100%", maxHeight: "85vh", overflow: "auto" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <h3 style={{ margin: 0 }}>Task Inspection · {String(inspectTask._id).slice(-10)}</h3>
                <button type="button" className="admin-data-refresh" onClick={() => setInspectTask(null)}>
                  <X size={15} /> Close
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10, fontSize: 13 }}>
                <div><strong>Service Type:</strong><div>{inspectTask.serviceType}</div></div>
                <div><strong>Status:</strong><div>{inspectTask.status}</div></div>
                <div><strong>Target Region:</strong><div>{inspectTask.targetRegion}</div></div>
                <div><strong>Estimated Cost:</strong><div>{inspectTask.estimatedCost ?? 0} credits</div></div>
                <div style={{ gridColumn: "1 / -1" }}><strong>Target URL:</strong><div style={{ wordBreak: "break-all" }}>{inspectTask.targetUrl}</div></div>
                <div><strong>Client:</strong><div>{inspectTask.clientId?.email || inspectTask.clientId?.name || "—"}</div></div>
                <div><strong>Assigned Node:</strong><div>{inspectTask.assignedNodeId?.deviceName || inspectTask.assignedNodeId || "Unassigned"}</div></div>
              </div>
              {inspectTask.resultSummary?.message && (
                <div style={{ marginTop: 12, padding: 10, borderRadius: 8, background: "rgba(255,255,255,0.04)", fontSize: 12.5 }}>
                  <strong>Result Summary:</strong> {inspectTask.resultSummary.message}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
