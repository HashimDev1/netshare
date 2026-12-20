import { useEffect, useState, useCallback, useMemo } from "react";
import { useParams } from "react-router-dom";
import {
  ShieldAlert,
  AlertTriangle,
  RefreshCw,
  Ban,
  Download,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import MonitorEvidence from "./monitors/MonitorEvidence";
import { downloadCsv, downloadJson } from "./monitorExport";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import ServiceResultShell from "../../components/client/ServiceResultShell";
import ResultVerdict from "../../components/client/results/ResultVerdict";
import KpiRow from "../../components/client/results/KpiRow";
import StatusStrip from "../../components/client/results/StatusStrip";
import LineChart from "../../components/client/results/LineChart";
import Timeline from "../../components/client/results/Timeline";
import StackedBar from "../../components/client/results/StackedBar";
import {
  RUN_STATUS_MAP,
  CONNECTION_CLASS_MAP,
  OUTCOME_CATEGORY_MAP,
  buildIncidentTimelineItems,
  buildUptimeExecutiveReport,
  buildUptimeLatestPhases,
  buildUptimeStatusStrip,
  computeResponseStats,
  computeUptimeVerdict,
  computeWindowUptime,
  deriveProbeSourceLabel,
  formatLatency,
  formatRelativeTime,
  formatVerificationMeta,
  getMonitorStatusMeta,
  getMonitorLifecycleActions,
  isRegionalUptimeMonitorEnabled,
} from "./regionalUptimeView";
import "../../styles/clientShared.css";
import "./UptimeMonitorDetails.css";

const DAY_MS = 24 * 60 * 60 * 1000;

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "incidents", label: "Incidents" },
  { id: "checks", label: "Checks" },
  { id: "evidence", label: "Evidence" },
];

function UptimeMonitorDetails() {
  const { id } = useParams();
  const { socket } = useSocket();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [featureEnabled, setFeatureEnabled] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [stateBusy, setStateBusy] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const [runPage, setRunPage] = useState(1);
  const [activeTab, setActiveTab] = useState("overview");
  const [checkNowBusy, setCheckNowBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState("");

  const fetchDetails = useCallback(async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);
      setError("");

      const capRes = await axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} }));
      const enabled = isRegionalUptimeMonitorEnabled(capRes.data);
      setFeatureEnabled(enabled);

      const res = await axiosInstance.get(`/uptime-monitors/${id}?limit=500`);
      if (!res.data?.monitor || !res.data?.summary || !Array.isArray(res.data?.runs)) {
        throw new Error("Incomplete stored monitor evidence. Please retry.");
      }
      setData(res.data);
    } catch (err) {
      if (err.response?.status === 404 && err.response?.data?.message?.includes("unavailable")) {
        setFeatureEnabled(false);
      }
      setError(
        err.response?.data?.message ||
        err.message ||
        "Failed to load uptime monitor details."
      );
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) fetchDetails();
    });
    return () => {
      active = false;
    };
  }, [fetchDetails]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = (event) => {
      if (!event?.monitorId || event.monitorId === id) {
        void fetchDetails();
      }
    };
    socket.on("monitor:updated", onMonitorUpdated);
    return () => socket.off("monitor:updated", onMonitorUpdated);
  }, [socket, id, fetchDetails]);

  const handleTogglePause = async (action) => {
    try {
      setStateBusy(true);
      setCancelError("");
      const res = await axiosInstance.put(`/uptime-monitors/${id}/${action}`);
      if (res.data?.monitor) {
        setData((prev) => ({ ...prev, monitor: res.data.monitor }));
      }
      await fetchDetails({ silent: true });
    } catch (err) {
      setCancelError(err.response?.data?.message || `Failed to ${action} monitor.`);
    } finally {
      setStateBusy(false);
    }
  };

  const handleCancelMonitor = async () => {
    try {
      setCancelling(true);
      setCancelError("");
      const res = await axiosInstance.delete(`/uptime-monitors/${id}`);
      if (res.data?.monitor) {
        setData((prev) => ({ ...prev, monitor: res.data.monitor }));
      }
      setShowCancelModal(false);
      await fetchDetails({ silent: true });
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || "Failed to cancel monitor.");
    } finally {
      setCancelling(false);
    }
  };

  const handleCheckNow = async () => {
    try {
      setCheckNowBusy(true);
      setActionNotice("");
      setCancelError("");
      await axiosInstance.post(`/uptime-monitors/${id}/check-now`);
      setActionNotice("Immediate regional check scheduled and queued.");
      await fetchDetails({ silent: true });
    } catch (err) {
      setCancelError(err.response?.data?.message || "Could not schedule immediate check.");
    } finally {
      setCheckNowBusy(false);
    }
  };

  const handleExportFormat = async (format) => {
    try {
      const response = await axiosInstance.get(`/uptime-monitors/${id}/report?format=${encodeURIComponent(format)}`, { responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `netshare-uptime-${id}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.message || `Failed to export ${format.toUpperCase()} report.`);
    }
  };

  const monitor = data?.monitor;
  const summary = data?.summary;
  const runs = useMemo(() => (Array.isArray(data?.runs) ? data.runs : []), [data]);
  const meta = monitor ? getMonitorStatusMeta(monitor.status) : null;
  const actions = monitor ? getMonitorLifecycleActions(monitor.status) : null;

  const stats = useMemo(() => computeResponseStats(runs), [runs]);
  const orderedAsc = useMemo(() => [...runs].sort((a, b) => (a.sequence || 0) - (b.sequence || 0)), [runs]);
  const latestRun = orderedAsc.length ? orderedAsc[orderedAsc.length - 1] : null;
  const stripItems = useMemo(() => buildUptimeStatusStrip(runs, stats.p95, 90), [runs, stats.p95]);
  const incidentTimeline = useMemo(() => buildIncidentTimelineItems(summary?.incidents || [], runs), [summary, runs]);
  const latestPhases = useMemo(() => buildUptimeLatestPhases(latestRun), [latestRun]);

  const [mountNow] = useState(() => Date.now());
  const nowRef = useMemo(() => {
    if (!latestRun) return mountNow;
    const ts = new Date(latestRun.completedAt || latestRun.scheduledAt).getTime();
    return Number.isFinite(ts) ? Math.max(ts, mountNow) : mountNow;
  }, [latestRun, mountNow]);

  const verdict = useMemo(
    () => (monitor ? computeUptimeVerdict(monitor, summary, runs, nowRef) : null),
    [monitor, summary, runs, nowRef]
  );

  const report = useMemo(
    () => (monitor ? buildUptimeExecutiveReport(monitor, summary, runs) : null),
    [monitor, summary, runs]
  );

  const win24h = useMemo(() => computeWindowUptime(runs, DAY_MS, nowRef), [runs, nowRef]);
  const win7d = useMemo(() => computeWindowUptime(runs, 7 * DAY_MS, nowRef), [runs, nowRef]);
  const win30d = useMemo(() => computeWindowUptime(runs, 30 * DAY_MS, nowRef), [runs, nowRef]);

  const chartRuns = useMemo(() => {
    const cutoff = nowRef - DAY_MS;
    const in24 = orderedAsc.filter((r) => new Date(r.completedAt || r.scheduledAt).getTime() >= cutoff);
    return in24.length >= 2 ? in24 : orderedAsc;
  }, [orderedAsc, nowRef]);

  const chartValues = useMemo(
    () => chartRuns.map((r) => (typeof r.responseLatencyMs === "number" && Number.isFinite(r.responseLatencyMs) ? r.responseLatencyMs : null)),
    [chartRuns]
  );
  const chartLabels = useMemo(
    () => chartRuns.map((r) => new Date(r.completedAt || r.scheduledAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })),
    [chartRuns]
  );

  const stripOldestLabel = useMemo(() => {
    const slice = orderedAsc.slice(-90);
    if (!slice.length) return "";
    return formatRelativeTime(slice[0].completedAt || slice[0].scheduledAt, nowRef) || "";
  }, [orderedAsc, nowRef]);

  return (
    <ClientLayout pageTitle="Regional Uptime Intelligence" pageSubtitle="Regional availability & latency checks">
      <div className="ps-details-page uptime-details-page">
        {!featureEnabled && (
          <div className="ps-alert error" role="alert">
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Regional Uptime Monitoring is Currently Disabled</strong>
                <p style={{ margin: "4px 0 0", fontSize: 12.5, opacity: 0.9 }}>
                  Monitors cannot execute until the regional uptime service is enabled.
                </p>
              </div>
            </div>
          </div>
        )}

        {loading && !monitor && (
          <div className="ps-loading-state">
            <RefreshCw size={22} className="spin" />
            <span>Loading uptime monitor metrics...</span>
          </div>
        )}

        {(error || cancelError) && (
          <div className="ps-alert error" role="alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <AlertTriangle size={18} />
              <span>{cancelError || error}{monitor && !cancelError ? " Showing previously loaded records." : ""}</span>
            </span>
            <button type="button" className="ps-btn-dark" onClick={() => void fetchDetails()}>Retry</button>
          </div>
        )}
        {actionNotice && (
          <div className="ps-alert success" role="status">
            <span>{actionNotice}</span>
          </div>
        )}

        {monitor && verdict && report && (
          <ServiceResultShell
            backTo="/client/uptime-monitors"
            backLabel="Uptime Monitors"
            serviceTitle="Regional Uptime Monitoring"
            reportTitle={monitor.name || monitor.targetUrl}
            targetTitle={`Checked every ${monitor.intervalMinutes} min from ${monitor.targetRegion} · expects HTTP ${monitor.expectedStatusCode}`}
            targetUrl={monitor.targetUrl}
            statusLabel={runs.length > 0 ? verdict.badge : (meta?.label || monitor.status)}
            statusTone={verdict.tone}
            sourceSummary={`${monitor.completedRuns || 0} completed · ${monitor.failedRuns || 0} failed`}
            costSummary={`${monitor.spentCredits ?? 0} credits spent`}
            scheduleNotice={monitor.status === "budget_exhausted" ? "Scheduled checks paused because monitor credit budget is exhausted." : null}
            lastExecutedAt={monitor.lastRunAt ? new Date(monitor.lastRunAt).toLocaleString() : "Pending first probe"}
            region={monitor.targetRegion}
            tabs={TABS}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            footnote={[
              "Node unavailable results are excluded from target downtime and failure streaks.",
              summary?.testedRegionsCount === 1
                ? `Only 1 region (${summary.testedRegions[0]}) was tested; multi-region verification has not occurred.`
                : null,
            ]}
            headerActions={
              <ServiceResultActionsBar
                compact
                serviceType="REGIONAL_UPTIME_MONITOR"
                targetId={id}
                title={`Regional Uptime: ${monitor.targetUrl}`}
                objective={`Analyze regional availability, HTTP status, latency, and incidents for ${monitor.targetUrl} from ${monitor.targetRegion}.`}
                askAiPrompt={`Why did any regional uptime probes fail for ${monitor.targetUrl} (${monitor.targetRegion}), and what are the latency and availability findings?`}
                onExport={() => downloadJson(`uptime-monitor-${monitor._id}.json`, data)}
                exportLabel="Export JSON"
                leadingActions={
                  <>
                    <button type="button" className="ps-btn-white" style={{ height: 32, fontSize: 12 }} onClick={() => handleExportFormat("pdf")}>
                      <Download size={13} /> Download report
                    </button>
                    {monitor.status === "active" && featureEnabled && (
                      <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={handleCheckNow} disabled={checkNowBusy || monitor.inFlightRuns > 0}>
                        {checkNowBusy ? "Scheduling..." : monitor.inFlightRuns > 0 ? "Running" : "Check now"}
                      </button>
                    )}
                    {actions?.canPause && featureEnabled && (
                      <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} disabled={stateBusy} onClick={() => handleTogglePause("pause")}>
                        {stateBusy ? "Pausing..." : "Pause"}
                      </button>
                    )}
                    {actions?.canResume && featureEnabled && (
                      <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} disabled={stateBusy} onClick={() => handleTogglePause("resume")}>
                        {stateBusy ? "Resuming..." : "Resume"}
                      </button>
                    )}
                    {actions?.canCancel && (
                      <button type="button" className="ps-btn-danger" style={{ height: 32, fontSize: 12 }} onClick={() => setShowCancelModal(true)}>
                        <Ban size={13} /> Cancel
                      </button>
                    )}
                  </>
                }
                moreExports={[
                  { id: "html", label: "Export HTML", onClick: () => handleExportFormat("html") },
                  {
                    id: "csv",
                    label: "Export CSV",
                    onClick: () => downloadCsv(
                      `uptime-monitor-${monitor._id}.csv`,
                      ["Sequence", "Status", "Outcome", "Verification", "Available", "HTTP Status", "Expected", "Latency (ms)", "Region", "Probe Source", "Timestamp", "Error"],
                      runs.map((r) => [
                        r.sequence,
                        r.status,
                        r.outcomeCategory || "",
                        r.verificationLabel || "",
                        r.availabilitySuccess === true ? "Yes" : r.availabilitySuccess === false ? "No" : "",
                        r.httpStatus ?? "",
                        r.expectedStatusCode ?? monitor.expectedStatusCode ?? "",
                        r.responseLatencyMs ?? "",
                        r.nodeRegion || r.region || monitor.targetRegion || "",
                        deriveProbeSourceLabel(r),
                        r.completedAt || r.scheduledAt || "",
                        r.errorReason || "",
                      ])
                    ),
                  },
                ]}
              />
            }
          >
            {activeTab === "overview" && (
              <div className="rp-uptime-stack">
                <ResultVerdict
                  tone={verdict.tone}
                  grade={verdict.badge}
                  headline={verdict.headline}
                  explanation={verdict.explanation}
                />

                <KpiRow
                  label="Uptime and latency summary"
                  items={[
                    {
                      label: "Last 24 hours",
                      value: win24h.display,
                      hint: win24h.sufficient ? `${win24h.passed} of ${win24h.total} checks` : `${win24h.total} measured check(s)`,
                      tone: !win24h.sufficient ? "neutral" : win24h.percent >= 99.5 ? "good" : win24h.percent >= 95 ? "warn" : "bad",
                    },
                    {
                      label: "Last 7 days",
                      value: win7d.display,
                      hint: win7d.sufficient ? `${win7d.failed} failed of ${win7d.total}` : `${win7d.total} measured check(s)`,
                      tone: !win7d.sufficient ? "neutral" : win7d.percent >= 99.5 ? "good" : win7d.percent >= 95 ? "warn" : "bad",
                    },
                    {
                      label: "Last 30 days",
                      value: win30d.display,
                      hint: win30d.sufficient ? `${(summary?.incidents || []).length} incident(s)` : `${win30d.total} measured check(s)`,
                      tone: !win30d.sufficient ? "neutral" : win30d.percent >= 99.5 ? "good" : win30d.percent >= 95 ? "warn" : "bad",
                    },
                    {
                      label: "Response time",
                      value: stats.current != null ? `${Math.round(stats.current)} ms` : null,
                      hint: stats.p95 != null ? `p95 ${Math.round(stats.p95)} ms` : "p95 needs 2+ checks",
                    },
                  ]}
                />

                <section className="ps-card rp-uptime-card">
                  <div className="rp-uptime-card-head">
                    <h3>Last {Math.min(90, Math.max(stripItems.length, 0)) || 90} checks</h3>
                    <span className="rp-uptime-card-sub" style={{ margin: 0 }}>Green up · amber slow (above p95) · red down</span>
                  </div>
                  <StatusStrip items={stripItems} legend />
                  {stripItems.length > 0 && (
                    <div className="rp-uptime-strip-foot">
                      <span>{stripOldestLabel}</span>
                      <span>Now</span>
                    </div>
                  )}
                </section>

                <section className="ps-card rp-uptime-card">
                  <div className="rp-uptime-card-head">
                    <h3>Response time{chartRuns.length !== orderedAsc.length ? "" : ", recorded checks"}</h3>
                    {stats.count > 0 && (
                      <span className="rp-uptime-card-sub" style={{ margin: 0 }}>
                        Typical {Math.round(stats.typical)} ms · best {Math.round(stats.best)} ms · worst {Math.round(stats.worst)} ms
                      </span>
                    )}
                  </div>
                  <LineChart
                    values={chartValues}
                    labels={chartLabels}
                    formatValue={(v) => `${Math.round(v)} ms`}
                    height={180}
                  />
                </section>

                <div className="rp-uptime-two">
                  <section className="ps-card rp-uptime-card">
                    <Timeline
                      title="Incidents"
                      items={incidentTimeline.slice(0, 8)}
                      emptyText="No target downtime incidents recorded."
                    />
                  </section>

                  <section className="ps-card rp-uptime-card">
                    <StackedBar
                      title="Latest check, where the time went"
                      segments={latestPhases}
                      formatValue={(v) => `${Math.round(v)} ms`}
                      totalLabel="Total"
                    />
                    <dl className="rp-uptime-dl">
                      <dt>Node</dt>
                      <dd>
                        {latestRun
                          ? `${deriveProbeSourceLabel(latestRun)} · ${latestRun.nodeRegion || latestRun.region || monitor.targetRegion}${latestRun.observedConnectionClass && latestRun.observedConnectionClass !== "unknown" ? ` (${CONNECTION_CLASS_MAP[latestRun.observedConnectionClass] || latestRun.observedConnectionClass})` : ""}`
                          : "Not measured"}
                      </dd>
                      <dt>HTTP</dt>
                      <dd>{latestRun?.httpStatus ?? "Not measured"}</dd>
                      <dt>Keyword check</dt>
                      <dd className={latestRun?.contentMatched === true ? "is-good" : latestRun?.contentMatched === false ? "is-bad" : undefined}>
                        {monitor.expectedContent
                          ? (latestRun?.contentMatched === true ? `"${monitor.expectedContent}" found` : latestRun?.contentMatched === false ? `"${monitor.expectedContent}" missing` : "Not measured")
                          : "Not configured"}
                      </dd>
                    </dl>
                  </section>
                </div>
              </div>
            )}

            {activeTab === "incidents" && (
              <div className="rp-uptime-stack">
                <section className="ps-card rp-uptime-card">
                  <Timeline
                    title={`All incidents (${incidentTimeline.length})`}
                    items={incidentTimeline}
                    emptyText="No target downtime incidents recorded."
                  />
                </section>

                <section className="ps-card rp-uptime-card">
                  <div className="rp-uptime-card-head">
                    <h3>Regional evidence</h3>
                    <span className="rp-uptime-card-sub" style={{ margin: 0 }}>
                      Expected HTTP {monitor.expectedStatusCode} · Interval {monitor.intervalMinutes} min
                    </span>
                  </div>
                  {report.evidenceRows.length === 0 ? (
                    <p className="ns-res-empty">No probe measurements stored yet.</p>
                  ) : (
                    <div className="rp-uptime-table-wrap">
                      <table className="rp-uptime-table">
                        <thead>
                          <tr>
                            <th>Region</th>
                            <th>Probe Source</th>
                            <th>Response Time</th>
                            <th>HTTP Status / Failure Reason</th>
                            <th>Timestamp</th>
                            <th>Consecutive Failures</th>
                            <th>Verification Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {report.evidenceRows.map((row) => (
                            <tr key={row.key} className={row.isNodeFail ? "is-node-unavailable" : row.verification.tone === "failed" ? "is-failed" : undefined}>
                              <td className="rp-uptime-nowrap"><strong>{row.region}</strong></td>
                              <td className="rp-uptime-nowrap">{row.probeSource}</td>
                              <td className="rp-uptime-nowrap">{row.responseTime}</td>
                              <td className="rp-uptime-reason-col">{row.statusOrReason}</td>
                              <td className="rp-uptime-nowrap">{row.timestamp}</td>
                              <td className="rp-uptime-nowrap">{row.consecutiveFailures}</td>
                              <td className="rp-uptime-nowrap">
                                <span className={`ps-badge ${row.verification.tone}`}>{row.verification.label}</span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            )}

            {activeTab === "checks" && (
              <section className="ps-card rp-uptime-card">
                <div className="rp-uptime-card-head">
                  <h3>Check history ({runs.length})</h3>
                  <span className="rp-uptime-card-sub" style={{ margin: 0 }}>Failed checks are highlighted</span>
                </div>
                {runs.length === 0 ? (
                  <p className="ns-res-empty">No checks recorded yet.</p>
                ) : (
                  <>
                    <div className="rp-uptime-table-wrap">
                      <table className="rp-uptime-table">
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Status</th>
                            <th>Outcome</th>
                            <th>HTTP</th>
                            <th>Latency</th>
                            <th>Region</th>
                            <th>Details</th>
                            <th>Timestamp</th>
                          </tr>
                        </thead>
                        <tbody>
                          {runs.slice((runPage - 1) * 25, runPage * 25).map((run) => {
                            const isNodeDown = run.outcomeCategory === "node_unavailable" || run.verificationStatus === "node_unavailable";
                            const isFail = !isNodeDown && (run.status === "failed" || run.availabilitySuccess === false);
                            const vMeta = formatVerificationMeta(run.verificationStatus || (isNodeDown ? "node_unavailable" : isFail ? "probe_failure" : "operational"), run.verificationLabel);
                            return (
                              <tr key={run._id || run.sequence} className={isFail ? "is-failed" : isNodeDown ? "is-node-unavailable" : undefined}>
                                <td className="rp-uptime-nowrap">#{run.sequence}</td>
                                <td className="rp-uptime-nowrap"><span className={`ps-badge ${run.status}`}>{RUN_STATUS_MAP[run.status] || run.status}</span></td>
                                <td className="rp-uptime-nowrap">{OUTCOME_CATEGORY_MAP[run.outcomeCategory]?.label || vMeta.label}</td>
                                <td className="rp-uptime-nowrap">{run.httpStatus ?? "Not measured"}</td>
                                <td className="rp-uptime-nowrap">{formatLatency(run.responseLatencyMs)}</td>
                                <td className="rp-uptime-nowrap">{run.nodeRegion || run.region || monitor.targetRegion}</td>
                                <td className="rp-uptime-reason-col">{run.errorReason || (run.availabilitySuccess ? "Passed" : "Pending")}</td>
                                <td className="rp-uptime-nowrap">{run.completedAt ? new Date(run.completedAt).toLocaleString() : "Pending"}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {runs.length > 25 && (
                      <div className="ev-pagination" style={{ marginTop: 12 }}>
                        <button type="button" className="ps-btn-dark" disabled={runPage <= 1} onClick={() => setRunPage((p) => p - 1)}>Previous</button>
                        <span>Page {runPage} of {Math.ceil(runs.length / 25)}</span>
                        <button type="button" className="ps-btn-dark" disabled={runPage >= Math.ceil(runs.length / 25)} onClick={() => setRunPage((p) => p + 1)}>Next</button>
                      </div>
                    )}
                  </>
                )}
              </section>
            )}

            {activeTab === "evidence" && (
              <div className="rp-uptime-stack">
                <MonitorEvidence kind="uptime" data={data} />
                <details className="ps-card rp-uptime-card">
                  <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13.5 }}>Raw JSON response</summary>
                  <pre className="rp-uptime-raw-json">{JSON.stringify(data, null, 2)}</pre>
                </details>
              </div>
            )}

            {showCancelModal && (
              <div className="uptime-modal-backdrop" onClick={() => !cancelling && setShowCancelModal(false)}>
                <div className="uptime-modal-box" onClick={(e) => e.stopPropagation()}>
                  <div className="uptime-modal-header">
                    <AlertTriangle size={20} style={{ color: "var(--ps-accent-rose)" }} />
                    <h3 style={{ margin: 0, fontSize: 17, color: "var(--ps-text-primary)" }}>Cancel Regional Uptime Monitor?</h3>
                  </div>
                  <p className="uptime-modal-desc">Future scheduled health checks will stop and unspent reserved credits will be refunded.</p>
                  {cancelError && <div className="ps-alert error">{cancelError}</div>}
                  <div className="uptime-modal-actions">
                    <button type="button" className="ps-btn-dark" onClick={() => setShowCancelModal(false)} disabled={cancelling}>Keep Active</button>
                    <button type="button" className="ps-btn-danger" onClick={handleCancelMonitor} disabled={cancelling}>{cancelling ? "Cancelling..." : "Confirm Cancellation"}</button>
                  </div>
                </div>
              </div>
            )}
          </ServiceResultShell>
        )}
      </div>
    </ClientLayout>
  );
}

export default UptimeMonitorDetails;
