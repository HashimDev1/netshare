import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Download, Eye, Pause, Play, RefreshCw, Sparkles, Trash2 } from "lucide-react";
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
import { downloadJson } from "./monitorExport";
import {
  certStatusLabel,
  displayTimestamp,
  formatIssuerShort,
  formatShortDate,
  gradeCertificate,
  isSslMonitorCreationEnabled,
  summarizeSslMonitors,
} from "./sslMonitorView";
import "./UptimeMonitors.css";

const HELP_SECTIONS = [
  {
    heading: "Why monitor SSL certificates",
    body: "Detect expiring certificates, untrusted chains, or domain mismatches from real regional nodes before visitors see browser security warnings.",
  },
  {
    heading: "How checks work",
    bullets: [
      "Enter an HTTPS URL and expiry warning window (for example, 30 days before expiry).",
      "Verified regional devices verify live port 443 TLS handshakes and certificate validity.",
      "Pause or cancel any monitor anytime—unused reserved credits return automatically.",
    ],
  },
];

const statusToneClass = (certStatus) => {
  if (certStatus === "valid" || certStatus === "renewed") return "completed";
  if (certStatus === "expiring_soon" || certStatus === "changed") return "pending";
  if (["expired", "untrusted", "hostname_mismatch", "untrusted_chain", "self_signed", "failed", "tls_handshake_failure", "unreachable"].includes(certStatus)) return "failed";
  return "";
};

export default function SslMonitors() {
  const navigate = useNavigate();
  const { socket } = useSocket();
  const [monitors, setMonitors] = useState([]);
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("all");
  const [projectDetail, setProjectDetail] = useState(null);
  const [capabilities, setCapabilities] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(null);
  const [revision, setRevision] = useState(0);

  const [searchQuery, setSearchQuery] = useState("");
  const [healthFilter, setHealthFilter] = useState("all");
  const [regionFilter, setRegionFilter] = useState("all");
  const [sortBy, setSortBy] = useState("expiry");

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError("");
    try {
      const [capRes, listRes, projRes] = await Promise.all([
        axiosInstance.get("/tasks/capabilities", { signal }),
        axiosInstance.get("/ssl-monitors?limit=100", { signal }),
        axiosInstance.get("/ssl-monitors/projects", { signal }).catch(() => ({ data: { projects: [] } })),
      ]);
      setCapabilities(capRes.data);
      if (
        listRes.data?.serviceType !== "SSL_CERTIFICATE_MONITOR" ||
        !Array.isArray(listRes.data?.monitors)
      ) {
        throw new Error("Unable to read SSL monitors.");
      }
      setMonitors(listRes.data.monitors);
      setProjects(projRes.data?.projects || []);
    } catch (err) {
      if (err.code !== "ERR_CANCELED") {
        setError(
          err.response?.data?.message ||
            "Could not load SSL certificate monitors. Please retry."
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return load(controller.signal);
    });
    return () => controller.abort();
  }, [load, revision]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = () => setRevision((v) => v + 1);
    socket.on("monitor:updated", onMonitorUpdated);
    return () => socket.off("monitor:updated", onMonitorUpdated);
  }, [socket]);

  const summary = useMemo(() => summarizeSslMonitors(monitors), [monitors]);
  const canCreate = isSslMonitorCreationEnabled(capabilities);

  const regionOptions = useMemo(() => {
    const regions = [...new Set(monitors.map((m) => m.targetRegion).filter(Boolean))].sort();
    return [
      { value: "all", label: "All regions" },
      ...regions.map((r) => ({ value: r, label: r })),
    ];
  }, [monitors]);

  const filteredMonitors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const rows = monitors.filter((m) => {
      if (selectedProjectId !== "all" && String(m.projectId || "") !== selectedProjectId) return false;
      if (healthFilter === "valid" && m.lastCertificateStatus !== "valid") return false;
      if (
        healthFilter === "attention" &&
        ["valid", "pending"].includes(m.lastCertificateStatus || "pending")
      ) {
        return false;
      }
      if (healthFilter === "paused" && m.status !== "paused") return false;
      if (healthFilter === "pending" && (m.lastCertificateStatus || "pending") !== "pending") {
        return false;
      }
      if (regionFilter !== "all" && m.targetRegion !== regionFilter) return false;
      if (q) {
        const hay = `${m.hostname || ""} ${m.targetUrl || ""} ${m.lastIssuer || ""} ${m.targetRegion || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === "expiry") {
      return [...rows].sort((a, b) => {
        const da = typeof a.lastDaysRemaining === "number" ? a.lastDaysRemaining : 999999;
        const db = typeof b.lastDaysRemaining === "number" ? b.lastDaysRemaining : 999999;
        return da - db;
      });
    }
    if (sortBy === "domain") {
      return [...rows].sort((a, b) =>
        String(a.hostname || a.targetUrl || "").localeCompare(
          String(b.hostname || b.targetUrl || "")
        )
      );
    }
    return rows;
  }, [monitors, selectedProjectId, searchQuery, healthFilter, regionFilter, sortBy]);

  useEffect(() => {
    if (selectedProjectId === "all") return undefined;
    let active = true;
    axiosInstance
      .get(`/ssl-monitors/projects/${encodeURIComponent(selectedProjectId)}`)
      .then((res) => { if (active) setProjectDetail(res.data); })
      .catch(() => { if (active) setProjectDetail(null); });
    return () => { active = false; };
  }, [selectedProjectId, revision]);

  const handleCheckNow = async (monitor) => {
    try {
      setBusyId(monitor._id);
      setActionError("");
      await axiosInstance.post(`/ssl-monitors/${encodeURIComponent(monitor._id)}/check-now`);
      setRevision((v) => v + 1);
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not schedule immediate SSL check.");
    } finally {
      setBusyId("");
    }
  };

  const handleTogglePause = async (monitor) => {
    const action = monitor.status === "paused" ? "resume" : "pause";
    try {
      setBusyId(monitor._id);
      setActionError("");
      await axiosInstance.put(`/ssl-monitors/${encodeURIComponent(monitor._id)}/${action}`);
      setRevision((v) => v + 1);
    } catch (err) {
      setActionError(err.response?.data?.message || `Could not ${action} monitor.`);
    } finally {
      setBusyId("");
    }
  };

  const handleConfirmCancel = async () => {
    if (!confirmCancel) return;
    try {
      setBusyId(confirmCancel._id);
      setActionError("");
      await axiosInstance.delete(`/ssl-monitors/${encodeURIComponent(confirmCancel._id)}`);
      setConfirmCancel(null);
      setRevision((v) => v + 1);
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not cancel monitor.");
    } finally {
      setBusyId("");
    }
  };

  const hasFilters = Boolean(searchQuery.trim() || healthFilter !== "all" || regionFilter !== "all");

  return (
    <ClientLayout pageTitle="SSL Certificate Monitoring" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="SSL Certificate Monitoring"
          subtitle="Track HTTPS certificate health, expiration windows, and regional TLS checks."
          createTo="/client/ssl-monitors/new"
          createLabel="New Monitor"
          canCreate={canCreate}
          onRefresh={() => setRevision((v) => v + 1)}
          refreshing={loading}
          helpTitle="SSL Certificate Monitoring Guide"
          helpSections={HELP_SECTIONS}
        />

        {capabilities && !canCreate && (
          <div className="ps-alert error" role="status">
            <span>New SSL monitor scheduling is currently unavailable. Existing records remain readable below.</span>
          </div>
        )}

        {(error || actionError) && (
          <div className="ps-alert error" role="alert">
            <span>{error || actionError}</span>
            <button type="button" className="ps-btn-dark" style={{ height: 32 }} onClick={() => setRevision((v) => v + 1)}>
              Retry
            </button>
          </div>
        )}

        <CompactMetricsRow
          loading={loading && !monitors.length}
          error={Boolean(error && !monitors.length)}
          metrics={[
            { key: "total", label: "Monitored endpoints", value: summary.total },
            { key: "active", label: "Active monitors", value: summary.active },
            { key: "healthy", label: "Valid certificates", value: summary.healthy, tone: "good" },
            {
              key: "alerts",
              label: "Requiring attention",
              value: summary.alerts,
              tone: summary.alerts > 0 ? "warn" : "",
            },
          ]}
        />

        {projects.length > 0 && (
          <section className="ps-card" style={{ padding: 14, marginBottom: 14 }} aria-label="SSL domain projects">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 13.5, color: "var(--ps-text-primary, #fff)" }}>Multi-Domain SSL Projects ({projects.length})</strong>
              {selectedProjectId !== "all" && (
                <button type="button" className="ps-btn-dark" style={{ height: 28, fontSize: 12 }} onClick={() => setSelectedProjectId("all")}>
                  Show All Domains
                </button>
              )}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
              {projects.map((p) => {
                const isSelected = selectedProjectId === String(p._id);
                return (
                  <button
                    key={p._id}
                    type="button"
                    onClick={() => setSelectedProjectId(isSelected ? "all" : String(p._id))}
                    style={{
                      textAlign: "left",
                      padding: "10px 12px",
                      borderRadius: 8,
                      border: `1px solid ${isSelected ? "var(--ps-emerald)" : "var(--ps-border-subtle)"}`,
                      background: "var(--ps-surface-card)",
                      color: "var(--ps-text-primary)",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                    <div style={{ fontSize: 12, color: "var(--ps-text-muted)", marginTop: 2 }}>
                      {p.monitorCount} domain(s) · {p.healthyCount} valid · {p.attentionRequiredCount > 0 ? `${p.attentionRequiredCount} need attention` : "All healthy"}
                    </div>
                  </button>
                );
              })}
            </div>

            {selectedProjectId !== "all" && projectDetail?.attentionSummary?.length > 0 && (
              <div className="ps-table-wrapper" style={{ marginTop: 12 }}>
                <table className="ps-monitor-table">
                  <thead>
                    <tr>
                      <th>Domain</th>
                      <th>Analysis</th>
                      <th>Days Left</th>
                      <th>Hostname / Chain</th>
                      <th>Attention</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projectDetail.attentionSummary.map((row) => (
                      <tr key={row.monitorId} onClick={() => navigate(`/client/ssl-monitors/${row.monitorId}`)} style={{ cursor: "pointer" }}>
                        <td><strong>{row.hostname}</strong> <span style={{ fontSize: 11.5, color: "var(--ps-text-muted)" }}>({row.targetRegion})</span></td>
                        <td><span className={`ps-badge ${statusToneClass(row.analysisStatus || row.certificateStatus)}`}>{certStatusLabel(row.analysisStatus || row.certificateStatus)}</span></td>
                        <td>{row.daysRemaining != null ? `${row.daysRemaining} d` : "—"}</td>
                        <td>
                          {row.hostnameMatch === false ? "Hostname mismatch" : row.isSelfSigned ? "Self-signed" : row.chainTrusted === false ? "Untrusted chain" : row.hostnameMatch === true ? "Trusted" : "Pending"}
                        </td>
                        <td style={{ color: row.requiresAttention ? "#fb7185" : "var(--ps-emerald)", fontWeight: 600 }}>
                          {row.requiresAttention ? "Action needed" : "OK"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        <section className="ps-monitor-panel" aria-label="SSL Certificate Inventory">
          <MonitorToolbar
            search={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search domain or organization..."
            filters={[
              {
                label: "Certificate status",
                value: healthFilter,
                onChange: setHealthFilter,
                options: [
                  { value: "all", label: "All statuses" },
                  { value: "valid", label: "Valid certificates" },
                  { value: "attention", label: "Requires attention" },
                  { value: "pending", label: "Not yet checked" },
                  { value: "paused", label: "Paused monitors" },
                ],
              },
              {
                label: "Region",
                value: regionFilter,
                onChange: setRegionFilter,
                options: regionOptions,
              },
            ]}
            sortValue={sortBy}
            onSortChange={setSortBy}
            sortOptions={[
              { value: "expiry", label: "Sort: Expiring soonest" },
              { value: "newest", label: "Sort: Newest" },
              { value: "domain", label: "Sort: Domain A–Z" },
            ]}
          />

          {loading && !monitors.length ? (
            <div className="ps-loading-state">Loading SSL certificate monitors...</div>
          ) : !error && !filteredMonitors.length ? (
            <MonitorEmptyState
              hasFilters={hasFilters}
              onClearFilters={() => {
                setSearchQuery("");
                setHealthFilter("all");
                setRegionFilter("all");
              }}
              emptyTitle="No monitors yet."
              emptyDescription="Add an HTTPS endpoint to monitor certificate validity and expiration dates."
              createTo="/client/ssl-monitors/new"
              createLabel="New Monitor"
              canCreate={canCreate}
            />
          ) : (
            <div className="ps-table-wrapper">
              <table className="ps-monitor-table">
                <thead>
                  <tr>
                    <th>Grade</th>
                    <th>Domain</th>
                    <th>Days left</th>
                    <th>Issuer</th>
                    <th>Expires</th>
                    <th>Last checked</th>
                    <th style={{ textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMonitors.map((monitor) => {
                    const certStatus = monitor.lastAnalysisStatus || monitor.lastCertificateStatus || "pending";
                    const monitorPaused = monitor.status === "paused";
                    const monitorExhausted = monitor.status === "budget_exhausted";
                    const monitorEnded = ["completed", "cancelled"].includes(monitor.status);
                    const issuerOrg = formatIssuerShort(monitor.lastIssuer);
                    const hasCertData = monitor.lastRunAt && (monitor.lastTrusted != null || monitor.lastDaysRemaining != null);
                    const grade = hasCertData
                      ? gradeCertificate({
                          trusted: monitor.lastTrusted,
                          chainTrusted: monitor.lastChainTrusted,
                          hostnameMatch: monitor.lastHostnameMatch,
                          isSelfSigned: monitor.lastIsSelfSigned,
                          daysRemaining: monitor.lastDaysRemaining,
                          tlsProtocol: monitor.lastTlsProtocol,
                          validTo: monitor.lastValidTo,
                        })
                      : null;
                    const gradeCls = grade?.tone === "good" ? "is-good" : grade?.tone === "warn" ? "is-warn" : grade?.tone === "bad" ? "is-bad" : "";
                    const days = typeof monitor.lastDaysRemaining === "number" ? monitor.lastDaysRemaining : null;
                    const isBadCert = ["expired", "untrusted", "hostname_mismatch", "untrusted_chain", "self_signed", "tls_handshake_failure", "failed"].includes(certStatus);
                    const barTone = isBadCert || (days != null && days <= 0)
                      ? "is-bad"
                      : days != null && days <= 30
                        ? "is-warn"
                        : days != null
                          ? "is-good"
                          : "";
                    const barPct = days == null ? 0 : days <= 0 ? 100 : Math.max(6, Math.min(100, Math.round((days / 90) * 100)));
                    const daysText = days == null ? "Not checked" : days < 0 ? `Expired ${Math.abs(days)}d ago` : days === 0 ? "Expires today" : `${days}d left`;

                    const rowActions = [
                      {
                        label: "View details",
                        icon: <Eye size={14} />,
                        onClick: () => navigate(`/client/ssl-monitors/${monitor._id}`),
                      },
                      ...(monitor.status === "active" && monitor.inFlightRuns === 0
                        ? [
                            {
                              label: "Check now",
                              icon: <RefreshCw size={14} />,
                              disabled: busyId === monitor._id,
                              onClick: () => handleCheckNow(monitor),
                            },
                          ]
                        : []),
                      ...(["active", "paused"].includes(monitor.status)
                        ? [
                            {
                              label: monitorPaused ? "Resume monitor" : "Pause monitor",
                              icon: monitorPaused ? <Play size={14} /> : <Pause size={14} />,
                              disabled: busyId === monitor._id,
                              onClick: () => handleTogglePause(monitor),
                            },
                          ]
                        : []),
                      {
                        label: "Edit monitor",
                        icon: <Link size={14} style={{ display: "none" }} />,
                        onClick: () =>
                          navigate(
                            `/client/ssl-monitors/new?targetUrl=${encodeURIComponent(
                              monitor.targetUrl || ""
                            )}&targetRegion=${encodeURIComponent(monitor.targetRegion || "")}`
                          ),
                      },
                      {
                        label: "Ask AI",
                        icon: <Sparkles size={14} />,
                        onClick: () =>
                          navigate(
                            `/client/agent?serviceType=SSL_CERTIFICATE_MONITOR&targetId=${encodeURIComponent(
                              monitor._id
                            )}`
                          ),
                      },
                      {
                        label: "Export JSON",
                        icon: <Download size={14} />,
                        onClick: () =>
                          downloadJson(`ssl-monitor-${monitor.hostname || monitor._id}.json`, monitor),
                      },
                      ...(["active", "paused"].includes(monitor.status)
                        ? [
                            {
                              label: "Cancel monitor",
                              icon: <Trash2 size={14} />,
                              danger: true,
                              disabled: busyId === monitor._id,
                              onClick: () => setConfirmCancel(monitor),
                            },
                          ]
                        : []),
                    ];

                    return (
                      <tr
                        key={monitor._id}
                        tabIndex={0}
                        onClick={() => navigate(`/client/ssl-monitors/${monitor._id}`)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") navigate(`/client/ssl-monitors/${monitor._id}`);
                        }}
                      >
                        <td>
                          <span className={`ssl-dash-grade ${gradeCls}`} title={grade?.reason || certStatusLabel(certStatus)}>
                            {grade ? (grade.isLetterGrade ? grade.value : "!") : "—"}
                          </span>
                        </td>
                        <td>
                          <span className="ps-cell-primary" title={monitor.targetUrl || monitor.hostname}>
                            {monitor.hostname || monitor.targetUrl}
                          </span>
                          <span className="ps-cell-secondary">
                            {monitor.targetRegion || "—"} · {certStatusLabel(certStatus)}
                            {(monitorPaused || monitorExhausted || monitorEnded) ? ` · ${monitor.status?.replaceAll("_", " ")}` : ""}
                          </span>
                        </td>
                        <td>
                          <div className="ssl-dash-bar-wrap">
                            <span className={`ssl-dash-bar-label ${barTone}`}>
                              <span>{daysText}</span>
                              {monitor.lastTlsProtocol && <span style={{ color: "var(--ps-text-muted)", fontWeight: 500 }}>{monitor.lastTlsProtocol}</span>}
                            </span>
                            <div className="ssl-dash-bar" aria-hidden="true">
                              <i className={barTone} style={{ width: `${barPct}%` }} />
                            </div>
                          </div>
                        </td>
                        <td style={{ maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={monitor.lastIssuer || ""}>
                          {issuerOrg}
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          {monitor.lastValidTo ? formatShortDate(monitor.lastValidTo) : "Not recorded"}
                        </td>
                        <td style={{ whiteSpace: "nowrap", color: "var(--ps-text-muted)" }}>
                          {monitor.lastRunAt ? displayTimestamp(monitor.lastRunAt) : "Not yet checked"}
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
        </section>

        {confirmCancel && (
          <div className="ps-help-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirmCancel(null)}>
            <div className="ps-help-dialog" onClick={(e) => e.stopPropagation()}>
              <h2 style={{ margin: 0, fontSize: 17, color: "var(--ps-text-primary, #ffffff)" }}>Cancel SSL monitor?</h2>
              <p style={{ margin: 0, fontSize: 13, color: "var(--ps-text-muted)" }}>
                Monitoring for <strong>{confirmCancel.hostname || confirmCancel.targetUrl}</strong> will stop and any unused reserved credits will be refunded to your wallet.
              </p>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button type="button" className="ps-btn-dark" onClick={() => setConfirmCancel(null)}>
                  Keep running
                </button>
                <button type="button" className="ps-btn-danger" disabled={busyId === confirmCancel._id} onClick={handleConfirmCancel}>
                  {busyId === confirmCancel._id ? "Cancelling..." : "Confirm cancel"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </ClientLayout>
  );
}
