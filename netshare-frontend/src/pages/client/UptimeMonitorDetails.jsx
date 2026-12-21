import { useEffect, useState, useCallback, useMemo } from "react";
import { useParams, Link } from "react-router-dom";
import {
  ShieldAlert,
  AlertTriangle,
  RefreshCw,
  Ban,
  Download,
  ArrowLeft,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import MonitorEvidence from "./monitors/MonitorEvidence";
import { downloadCsv, downloadJson } from "./monitorExport";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import LineChart from "../../components/client/results/LineChart";
import Timeline from "../../components/client/results/Timeline";
import StackedBar from "../../components/client/results/StackedBar";
import {
  DetailsDrawer,
  DetailsButton,
} from "../../components/client/results/signature";
import {
  RUN_STATUS_MAP,
  CONNECTION_CLASS_MAP,
  OUTCOME_CATEGORY_MAP,
  buildIncidentTimelineItems,
  buildUptimeExecutiveReport,
  buildUptimeLatestPhases,
  checkErrorReason,
  deriveProbeSourceLabel,
  formatLatency,
  getMonitorStatusMeta,
  getMonitorLifecycleActions,
  isRegionalUptimeMonitorEnabled,
  RUN_STATE_META,
  getRunState,
} from "./regionalUptimeView";
import { buildUptimeStatusHeadline } from "./trackBSignatureHelpers";
import { LiveBar, LiveShell } from "./live/LiveParts";
import UptimeDashboard from "./live/UptimeDashboard";
import useMonitorLive from "./live/useMonitorLive";
import "../../styles/clientShared.css";
import "./UptimeMonitorDetails.css";

const DAY_MS = 24 * 60 * 60 * 1000;

function UptimeMonitorDetails() {
  const { id } = useParams();
  const { socket, isConnected } = useSocket();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [featureEnabled, setFeatureEnabled] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [stateBusy, setStateBusy] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const [runPage, setRunPage] = useState(1);
  const [checkNowBusy, setCheckNowBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState("");

  const fetchDetails = useCallback(async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);
      setError("");

      const capRes = await axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} }));
      setFeatureEnabled(isRegionalUptimeMonitorEnabled(capRes.data));

      const res = await axiosInstance.get(`/uptime-monitors/${id}?limit=500`);
      if (!res.data?.monitor || !res.data?.summary || !Array.isArray(res.data?.runs)) {
        throw new Error("Incomplete stored monitor evidence. Please retry.");
      }
      setData(res.data);
    } catch (err) {
      if (err.response?.status === 404 && err.response?.data?.message?.includes("unavailable")) {
        setFeatureEnabled(false);
      }
      setError(err.response?.data?.message || err.message || "Failed to load uptime monitor details.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) fetchDetails();
    });
    return () => { active = false; };
  }, [fetchDetails]);

  const refreshSilently = useCallback(() => fetchDetails({ silent: true }), [fetchDetails]);

  const handleTogglePause = async (action) => {
    try {
      setStateBusy(true);
      setCancelError("");
      const res = await axiosInstance.put(`/uptime-monitors/${id}/${action}`);
      if (res.data?.monitor) setData((prev) => ({ ...prev, monitor: res.data.monitor }));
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
      if (res.data?.monitor) setData((prev) => ({ ...prev, monitor: res.data.monitor }));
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

  const orderedAsc = useMemo(() => [...runs].sort((a, b) => (a.sequence || 0) - (b.sequence || 0)), [runs]);
  const latestRun = orderedAsc.length ? orderedAsc[orderedAsc.length - 1] : null;
  const incidentTimeline = useMemo(() => buildIncidentTimelineItems(summary?.incidents || [], runs), [summary, runs]);
  const latestPhases = useMemo(() => buildUptimeLatestPhases(latestRun), [latestRun]);

  const [mountNow] = useState(() => Date.now());
  const nowRef = useMemo(() => {
    if (!latestRun) return mountNow;
    const ts = new Date(latestRun.completedAt || latestRun.scheduledAt).getTime();
    return Number.isFinite(ts) ? Math.max(ts, mountNow) : mountNow;
  }, [latestRun, mountNow]);

  const statusLine = useMemo(
    () => buildUptimeStatusHeadline({ monitor, runs, incidents: summary?.incidents || [] }),
    [monitor, runs, summary]
  );
  const report = useMemo(() => (monitor ? buildUptimeExecutiveReport(monitor, summary, runs) : null), [monitor, summary, runs]);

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

  const latestDone = [...orderedAsc].reverse().find((r) => ["completed", "failed"].includes(r.status)) || null;
  const live = useMonitorLive({
    monitorId: id,
    monitor,
    socket,
    connected: isConnected,
    refresh: refreshSilently,
    latestSequence: latestDone?.sequence ?? null,
  });
  const restartTo = monitor
    ? `/client/uptime-monitors/new?${new URLSearchParams({ targetUrl: monitor.targetUrl, targetRegion: monitor.targetRegion, intervalMinutes: monitor.intervalMinutes })}`
    : null;

  const drawerSections = monitor && report ? [
    {
      id: "incidents",
      title: `Incidents (${incidentTimeline.length})`,
      content: (
        <Timeline
          items={incidentTimeline}
          emptyText="No target downtime incidents recorded."
        />
      ),
    },
    {
      id: "regions",
      title: "Per-region results",
      content: report.evidenceRows.length === 0 ? (
        <p className="ns-res-empty">No probe measurements stored yet.</p>
      ) : (
        <div className="rp-uptime-table-wrap">
          <table className="rp-uptime-table">
            <thead>
              <tr>
                <th>Region</th>
                <th>Source</th>
                <th>Latency</th>
                <th>Status / Reason</th>
                <th>Verification</th>
              </tr>
            </thead>
            <tbody>
              {report.evidenceRows.map((row) => (
                <tr key={row.key} className={row.isNodeFail ? "is-check-error" : row.verification.tone === "failed" ? "is-failed" : undefined}>
                  <td className="rp-uptime-nowrap"><strong>{row.region}</strong></td>
                  <td className="rp-uptime-nowrap">{row.probeSource}</td>
                  <td className="rp-uptime-nowrap">{row.responseTime}</td>
                  <td className="rp-uptime-reason-col">{row.statusOrReason}</td>
                  <td className="rp-uptime-nowrap"><span className={`ps-badge ${row.verification.tone}`}>{row.verification.label}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ),
    },
    {
      id: "response",
      title: "Response time & latest check",
      content: (
        <div className="r3-up-drawer-stack">
          <LineChart
            values={chartValues}
            labels={chartLabels}
            formatValue={(v) => `${Math.round(v)} ms`}
            height={170}
          />
          <StackedBar
            title="Latest check breakdown"
            segments={latestPhases}
            formatValue={(v) => `${Math.round(v)} ms`}
            totalLabel="Total"
          />
          <dl className="rp-uptime-dl">
            <dt>Node / Source</dt>
            <dd>
              {latestRun
                ? `${deriveProbeSourceLabel(latestRun)} · ${latestRun.nodeRegion || latestRun.region || monitor.targetRegion}${latestRun.observedConnectionClass && latestRun.observedConnectionClass !== "unknown" ? ` (${CONNECTION_CLASS_MAP[latestRun.observedConnectionClass] || latestRun.observedConnectionClass})` : ""}`
                : "Not measured"}
            </dd>
            <dt>HTTP status</dt>
            <dd>{latestRun?.httpStatus ?? "Not measured"}</dd>
            <dt>Keyword check</dt>
            <dd>
              {monitor.expectedContent
                ? (latestRun?.contentMatched === true ? `"${monitor.expectedContent}" found` : latestRun?.contentMatched === false ? `"${monitor.expectedContent}" missing` : "Not measured")
                : "Not configured"}
            </dd>
          </dl>
        </div>
      ),
    },
    {
      id: "checks",
      title: `Check history (${runs.length})`,
      content: runs.length === 0 ? (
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
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {runs.slice((runPage - 1) * 15, runPage * 15).map((run) => {
                  const state = getRunState(run);
                  const isErr = state === "check_error";
                  return (
                    <tr key={run._id || run.sequence} className={state === "down" ? "is-failed" : isErr ? "is-check-error" : undefined}>
                      <td className="rp-uptime-nowrap">#{run.sequence}</td>
                      <td className="rp-uptime-nowrap"><span className={`ps-badge ${RUN_STATE_META[state].badge}`}>{state === "pending" ? (RUN_STATUS_MAP[run.status] || run.status) : RUN_STATE_META[state].label}</span></td>
                      <td className="rp-uptime-nowrap">{OUTCOME_CATEGORY_MAP[run.outcomeCategory]?.label || RUN_STATE_META[state].label}</td>
                      <td className="rp-uptime-nowrap">{run.httpStatus ?? "—"}</td>
                      <td className="rp-uptime-nowrap">{formatLatency(run.responseLatencyMs)}</td>
                      <td className="rp-uptime-reason-col">{isErr ? checkErrorReason(run) : run.errorReason || (state === "slow" ? `Slower than ${monitor.latencyThresholdMs} ms` : run.availabilitySuccess ? "Passed" : "Pending")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {runs.length > 15 && (
            <div className="ev-pagination" style={{ marginTop: 10 }}>
              <button type="button" className="ps-btn-dark" disabled={runPage <= 1} onClick={() => setRunPage((p) => p - 1)}>Previous</button>
              <span>Page {runPage} of {Math.ceil(runs.length / 15)}</span>
              <button type="button" className="ps-btn-dark" disabled={runPage >= Math.ceil(runs.length / 15)} onClick={() => setRunPage((p) => p + 1)}>Next</button>
            </div>
          )}
        </>
      ),
    },
    {
      id: "evidence",
      title: "Evidence & raw data",
      content: <MonitorEvidence kind="uptime" data={data} />,
      evidence: { data, title: "Raw uptime monitor JSON" },
    },
    {
      id: "settings",
      title: "Monitor settings",
      content: (
        <dl className="rp-uptime-dl" style={{ marginTop: 0 }}>
          <dt>Status</dt><dd>{meta?.label || monitor.status}</dd>
          <dt>Target URL</dt><dd>{monitor.targetUrl}</dd>
          <dt>Region</dt><dd>{monitor.targetRegion}</dd>
          <dt>Interval</dt><dd>Every {monitor.intervalMinutes} min</dd>
          <dt>Expected HTTP</dt><dd>{monitor.expectedStatusCode}</dd>
          <dt>Credits spent</dt><dd>{monitor.spentCredits ?? 0} / {monitor.creditBudget ?? 0}</dd>
          <dt>Checks run</dt><dd>{monitor.scheduledRuns ?? 0} / {monitor.maxRuns ?? 0}</dd>
        </dl>
      ),
    },
  ] : [];

  return (
    <ClientLayout pageTitle="Regional Uptime Intelligence" pageSubtitle="Regional availability & latency checks">
      <div className="ps-details-page uptime-details-page r3-up-wrap">
        <div className="r3-back-row">
          <Link to="/client/uptime-monitors" className="r3-back-link">
            <ArrowLeft size={14} aria-hidden="true" /> Uptime Monitors
          </Link>
        </div>

        {!featureEnabled && (
          <div className="ps-alert error" role="alert">
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <ShieldAlert size={18} />
              <span>Regional Uptime Monitoring is currently disabled by platform settings.</span>
            </span>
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
              <span>{cancelError || error}</span>
            </span>
            <button type="button" className="ps-btn-dark" onClick={() => void fetchDetails()}>Retry</button>
          </div>
        )}

        {actionNotice && (
          <div className="ps-alert success" role="status"><span>{actionNotice}</span></div>
        )}

        {monitor && report && (
          <>
            <LiveShell
              eyebrow={[
                "Uptime",
                monitor.targetUrl,
                `every ${monitor.intervalMinutes} min from ${monitor.targetRegion}`,
              ]}
              title={monitor.name || monitor.targetUrl}
              actions={
                <>
                  <ServiceResultActionsBar
                    compact
                    serviceType="REGIONAL_UPTIME_MONITOR"
                    targetId={id}
                    title={`Regional Uptime: ${monitor.targetUrl}`}
                    objective={`Analyze regional availability, HTTP status, latency, and incidents for ${monitor.targetUrl} from ${monitor.targetRegion}.`}
                    askAiPrompt={`Why did any regional uptime probes fail for ${monitor.targetUrl} (${monitor.targetRegion}), and what are the latency and availability findings?`}
                    onExport={() => downloadJson(`uptime-monitor-${monitor._id}.json`, data)}
                    exportLabel="JSON"
                    leadingActions={
                      <>
                        <button type="button" className="ps-btn-white" style={{ height: 34, fontSize: 12.5 }} onClick={() => handleExportFormat("pdf")}>
                          <Download size={13} /> PDF
                        </button>
                        {monitor.status === "active" && featureEnabled && (
                          <button type="button" className="ps-btn-dark" style={{ height: 34, fontSize: 12.5 }} onClick={handleCheckNow} disabled={checkNowBusy || monitor.inFlightRuns > 0}>
                            {checkNowBusy ? "Scheduling..." : monitor.inFlightRuns > 0 ? "Running" : "Check now"}
                          </button>
                        )}
                        {actions?.canPause && featureEnabled && (
                          <button type="button" className="ps-btn-dark" style={{ height: 34, fontSize: 12.5 }} disabled={stateBusy} onClick={() => handleTogglePause("pause")}>
                            {stateBusy ? "Pausing..." : "Pause"}
                          </button>
                        )}
                        {actions?.canResume && featureEnabled && (
                          <button type="button" className="ps-btn-dark" style={{ height: 34, fontSize: 12.5 }} disabled={stateBusy} onClick={() => handleTogglePause("resume")}>
                            {stateBusy ? "Resuming..." : "Resume"}
                          </button>
                        )}
                        {actions?.canCancel && (
                          <button type="button" className="ps-btn-danger" style={{ height: 34, fontSize: 12.5 }} onClick={() => setShowCancelModal(true)}>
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
                          ["Sequence", "Status", "Outcome", "HTTP Status", "Latency (ms)", "Region", "Timestamp", "Error"],
                          runs.map((r) => [
                            r.sequence,
                            r.status,
                            r.outcomeCategory || "",
                            r.httpStatus ?? "",
                            r.responseLatencyMs ?? "",
                            r.nodeRegion || r.region || monitor.targetRegion || "",
                            r.completedAt || r.scheduledAt || "",
                            r.errorReason || "",
                          ])
                        ),
                      },
                    ]}
                  />
                  <DetailsButton className="ps-btn-dark" />
                </>
              }
              bar={<LiveBar live={live} lastCheckedAt={latestDone?.completedAt || latestDone?.scheduledAt} restartTo={restartTo} />}
              footnote="Checks that NetShare could not run are left out of the uptime percentage and the outages. Outage lengths are measured from check to check."
            >
              <UptimeDashboard monitor={monitor} summary={summary} runs={runs} status={statusLine} live={live} />
            </LiveShell>

            <DetailsDrawer title="Uptime details" sections={drawerSections} />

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
          </>
        )}
      </div>
    </ClientLayout>
  );
}

export default UptimeMonitorDetails;
