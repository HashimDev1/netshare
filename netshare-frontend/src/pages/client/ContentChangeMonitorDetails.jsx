import { useEffect, useState, useCallback, useMemo } from "react";
import { useParams } from "react-router-dom";
import {
  AlertTriangle,
  Ban,
  Download,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import ContentDiffViewer from "./monitors/content/ContentDiffViewer";
import { formatBytes } from "../../components/client/results/helpers";
import { buildSideBySideDiff, downloadCsv, downloadJson, triggerBlobDownload } from "./monitorExport";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import ServiceResultShell from "../../components/client/ServiceResultShell";
import ResultVerdict from "../../components/client/results/ResultVerdict";
import Timeline from "../../components/client/results/Timeline";
import {
  buildCollapsedContentTimeline,
  computeContentVerdict,
  formatHash,
  formatObjectiveLabel,
  getMonitorStatusMeta,
  getMonitorLifecycleActions,
  getChangeStatusMeta,
  isContentChangeMonitorCreationEnabled,
} from "./contentChangeMonitorView";
import "../../styles/clientShared.css";
import "./ContentChangeMonitorDetails.css";

const CHECK_RESULT = {
  first_observation: "First snapshot",
  no_change: "No change",
  changed: "Changed",
  failed: "Failed",
  queued: "Waiting",
  running: "Running",
  cancelled: "Cancelled",
};

const TABS = [
  { id: "changes", label: "Changes" },
  { id: "timeline", label: "Timeline" },
  { id: "evidence", label: "Evidence" },
];

function ContentChangeMonitorDetails() {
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
  const [activeTab, setActiveTab] = useState("changes");
  const [checkingNow, setCheckingNow] = useState(false);
  const [compareLeftSeq, setCompareLeftSeq] = useState("");
  const [compareRightSeq, setCompareRightSeq] = useState("");

  const fetchDetails = useCallback(async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);
      setError("");

      const capRes = await axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} }));
      const enabled = isContentChangeMonitorCreationEnabled(capRes.data);
      setFeatureEnabled(enabled);

      const res = await axiosInstance.get(`/content-change-monitors/${id}?limit=500`);
      if (!res.data?.monitor || !res.data?.summary || !Array.isArray(res.data?.runs)) {
        throw new Error("Incomplete stored monitor evidence. Please retry.");
      }
      setData(res.data);
    } catch (err) {
      if (err.response?.status === 404 && /disabled|unavailable/i.test(err.response?.data?.message || "")) {
        setFeatureEnabled(false);
      }
      setError(err.response?.data?.message || err.message || "Failed to load content change monitor details.");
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
      const res = await axiosInstance.put(`/content-change-monitors/${id}/${action}`);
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
      const res = await axiosInstance.delete(`/content-change-monitors/${id}`);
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
      setCheckingNow(true);
      setCancelError("");
      await axiosInstance.post(`/content-change-monitors/${encodeURIComponent(id)}/check-now`);
      await fetchDetails({ silent: true });
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || "Could not schedule check now.");
    } finally {
      setCheckingNow(false);
    }
  };

  const handleDownloadReport = async (format) => {
    try {
      const res = await axiosInstance.get(`/content-change-monitors/${encodeURIComponent(id)}/report?format=${format}`, {
        responseType: "blob",
      });
      const mimeMap = {
        pdf: "application/pdf",
        html: "text/html;charset=utf-8",
        csv: "text/csv;charset=utf-8",
        json: "application/json;charset=utf-8",
      };
      triggerBlobDownload(`netshare-content-${id}.${format}`, res.data, mimeMap[format] || "application/octet-stream");
    } catch (err) {
      setCancelError(err.response?.data?.message || `Failed to export ${format.toUpperCase()} report.`);
    }
  };

  const monitor = data?.monitor;
  const summary = data?.summary;
  const runs = useMemo(() => (Array.isArray(data?.runs) ? data.runs : []), [data]);
  const statusMeta = monitor ? getMonitorStatusMeta(monitor.status) : null;
  const actions = monitor ? getMonitorLifecycleActions(monitor.status) : null;
  const changeMeta = monitor
    ? getChangeStatusMeta(monitor.changeStatus, monitor.totalChanges, {
        completedRuns: monitor.completedRuns,
        baselineContentHash: monitor.baselineContentHash,
      })
    : null;
  const verdict = useMemo(() => computeContentVerdict(monitor, runs), [monitor, runs]);
  const timelineItems = useMemo(() => buildCollapsedContentTimeline(runs), [runs]);

  const previewRuns = useMemo(
    () => runs.filter((r) => r.normalizedPreview || r.contentPreview),
    [runs]
  );

  const selectedLeftRun = useMemo(
    () => previewRuns.find((r) => String(r.sequence) === compareLeftSeq) || previewRuns[0] || null,
    [previewRuns, compareLeftSeq]
  );
  const selectedRightRun = useMemo(
    () => previewRuns.find((r) => String(r.sequence) === compareRightSeq) || previewRuns[1] || previewRuns[0] || null,
    [previewRuns, compareRightSeq]
  );
  const compareDiff = useMemo(() => {
    if (!selectedLeftRun || !selectedRightRun) return null;
    const prevText = selectedRightRun.normalizedPreview || selectedRightRun.contentPreview || "";
    const currText = selectedLeftRun.normalizedPreview || selectedLeftRun.contentPreview || "";
    // Stored text marks headings with "# ". The mark is for the comparison, not for reading.
    const readable = (text) => text.replace(/^# /gm, "");
    return buildSideBySideDiff(readable(prevText), readable(currText));
  }, [selectedLeftRun, selectedRightRun]);

  return (
    <ClientLayout pageTitle="Content Change Monitoring" pageSubtitle="Snapshot diff & baseline tracking">
      <div className="ps-details-page ccm-details-page">
        {!featureEnabled && (
          <div className="ps-alert error" role="alert">
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Content Change Monitoring is Currently Disabled</strong>
                <p style={{ margin: "4px 0 0", fontSize: 12.5, opacity: 0.9 }}>
                  Platform feature gating is currently off. Scheduled edge probes are paused.
                </p>
              </div>
            </div>
          </div>
        )}

        {loading && !data && (
          <div className="ps-loading-state">
            <RefreshCw size={22} className="spin" />
            <span>Loading monitor history and snapshot diffs...</span>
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

        {monitor && verdict && (
          <ServiceResultShell
            backTo="/client/content-monitors"
            backLabel="Content Monitors"
            serviceTitle="Content Change Monitoring"
            reportTitle={monitor.name || "Content change report"}
            targetTitle={`${monitor.targetUrl} · checked every ${monitor.intervalMinutes} min from ${monitor.targetRegion}`}
            targetUrl={monitor.targetUrl}
            statusLabel={changeMeta?.label || statusMeta?.label}
            statusTone={verdict.tone}
            sourceSummary={`${monitor.completedRuns || 0} checks`}
            costSummary={`${monitor.spentCredits ?? 0} credits spent`}
            scheduleNotice={monitor.status === "budget_exhausted" ? "Scheduled checks paused because monitor credit budget is exhausted." : null}
            lastExecutedAt={monitor.lastRunAt ? new Date(monitor.lastRunAt).toLocaleString() : "Pending first snapshot"}
            lastExecutedLabel="Last checked"
            region={monitor.targetRegion}
            regionLabel="Checked from"
            tabs={TABS}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            footnote={[
              `Watching for: ${formatObjectiveLabel(monitor.objectiveCategory)}.`,
              "NetShare compares the text of the page. It does not store screenshots.",
              !monitor.baselineContentHash ? "No baseline snapshot captured yet." : null,
            ]}
            headerActions={
              <ServiceResultActionsBar
                compact
                serviceType="CONTENT_CHANGE_MONITOR"
                targetId={id}
                title={`Content Change: ${monitor.targetUrl}`}
                objective={`Analyze content baseline and meaningful text changes on ${monitor.targetUrl}.`}
                askAiPrompt={`What changed since the previous check on ${monitor.targetUrl}, and what is the likely business impact?`}
                onExport={() => downloadJson(`content-monitor-${monitor._id}.json`, data)}
                exportLabel="Export JSON"
                leadingActions={
                  <>
                    <button type="button" className="ps-btn-white" style={{ height: 32, fontSize: 12 }} onClick={() => handleDownloadReport("pdf")}>
                      <Download size={13} /> Download report
                    </button>
                    {monitor.status === "active" && monitor.inFlightRuns === 0 && featureEnabled && (
                      <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} disabled={checkingNow} onClick={handleCheckNow}>
                        {checkingNow ? "Checking..." : "Check now"}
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
                  { id: "html", label: "Export HTML", onClick: () => handleDownloadReport("html") },
                  {
                    id: "csv",
                    label: "Export CSV",
                    onClick: () => downloadCsv(
                      `content-monitor-${monitor._id}.csv`,
                      ["Sequence", "Status", "Importance", "Category", "Headline", "Hash", "Region", "Timestamp", "Error"],
                      runs.map((r) => [
                        r.sequence,
                        r.status,
                        r.changeImportance || "",
                        r.changeCategory || "",
                        r.headline || "",
                        r.contentHash || "",
                        r.nodeRegion || r.region || monitor.targetRegion || "",
                        r.completedAt || r.scheduledAt || "",
                        r.failure?.message || r.errorReason || "",
                      ])
                    ),
                  },
                ]}
              />
            }
          >
            {activeTab === "changes" && (
              <div className="rp-content-stack">
                <ResultVerdict
                  tone={verdict.tone}
                  grade={verdict.badge}
                  headline={verdict.headline}
                  explanation={verdict.explanation}
                  chips={verdict.chips}
                >
                  {verdict.keywords.length > 0 && (
                    <p className="rp-content-keywords">
                      Matched your keywords: <strong>{verdict.keywords.join(", ")}</strong>
                    </p>
                  )}
                </ResultVerdict>

                {verdict.recommendedAction && (
                  <section className="ps-card rp-content-action-card" aria-label="Suggested action">
                    <p><strong>Suggested action:</strong> {verdict.recommendedAction}</p>
                  </section>
                )}

                <section className="ps-card rp-content-card">
                  <ContentDiffViewer diffHunks={verdict.diffHunks} matchedKeywords={verdict.keywords} />
                </section>

                {summary?.missedIntervals > 0 && (
                  <div className="ns-report-notice" role="status">
                    {summary.missedIntervals} scheduled interval(s) missed or delayed ({summary.monitoringCoveragePercent ?? 0}% coverage). Failed runs never overwrite your baseline.
                  </div>
                )}
              </div>
            )}

            {activeTab === "timeline" && (
              <div className="rp-content-stack">
                <section className="ps-card rp-content-card">
                  <Timeline
                    title="Timeline"
                    items={timelineItems}
                    emptyText="No checks recorded yet."
                  />
                </section>

                {previewRuns.length >= 2 && (
                  <section className="ps-card rp-content-card">
                    <div className="rp-content-compare-row">
                      <span className="ccm-hash-box-label" style={{ marginRight: 6 }}>Compare two checks</span>
                      <select
                        className="ps-select"
                        aria-label="Newer check"
                        value={String(selectedLeftRun?.sequence || "")}
                        onChange={(e) => setCompareLeftSeq(e.target.value)}
                      >
                        {previewRuns.map((r) => (
                          <option key={`l-${r.sequence}`} value={String(r.sequence)}>
                            #{r.sequence} · {r.completedAt ? new Date(r.completedAt).toLocaleString() : r.status}
                          </option>
                        ))}
                      </select>
                      <span style={{ fontSize: 12.5, color: "var(--ps-text-muted)" }}>with</span>
                      <select
                        className="ps-select"
                        aria-label="Earlier check"
                        value={String(selectedRightRun?.sequence || "")}
                        onChange={(e) => setCompareRightSeq(e.target.value)}
                      >
                        {previewRuns.map((r) => (
                          <option key={`r-${r.sequence}`} value={String(r.sequence)}>
                            #{r.sequence} · {r.completedAt ? new Date(r.completedAt).toLocaleString() : r.status}
                          </option>
                        ))}
                      </select>
                    </div>
                    <p className="rp-content-diff-note" style={{ marginBottom: 10 }}>
                      Comparison is limited to the stored text snippet for each selected check.
                    </p>
                    {compareDiff && (
                      <div className="rp-content-sbs-row">
                        <div className="rp-content-sbs-cell">
                          <span className="rp-content-sbs-label">Check #{selectedRightRun?.sequence}</span>
                          {compareDiff.left.slice(0, 60).map((row, idx) => (
                            <div key={idx} className={row.type === "removed" ? "rp-content-diff-r" : undefined}>{row.text || " "}</div>
                          ))}
                        </div>
                        <div className="rp-content-sbs-cell">
                          <span className="rp-content-sbs-label">Check #{selectedLeftRun?.sequence}</span>
                          {compareDiff.right.slice(0, 60).map((row, idx) => (
                            <div key={idx} className={row.type === "added" ? "rp-content-diff-a" : undefined}>{row.text || " "}</div>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>
                )}
              </div>
            )}

            {activeTab === "evidence" && (
              <div className="rp-content-stack">
                <section className="ps-card rp-content-card">
                  <h3 className="rp-content-checks-title">Recent checks</h3>
                  <div className="ps-table-wrapper">
                    <table className="ps-monitor-table rp-content-checks">
                      <thead>
                        <tr><th>Check</th><th>Time</th><th>Checked from</th><th>Result</th><th>HTTP</th><th>Response time</th><th>Page size</th></tr>
                      </thead>
                      <tbody>
                        {runs.slice(0, 50).map((run) => (
                          <tr key={run.sequence}>
                            <td>#{run.sequence}</td>
                            <td>{run.completedAt || run.scheduledAt ? new Date(run.completedAt || run.scheduledAt).toLocaleString() : "Not recorded"}</td>
                            <td>{run.sourceLabel || run.region}</td>
                            <td className="rp-content-check-result">
                              <strong>{CHECK_RESULT[run.status] || run.status}</strong>
                              <span>{run.failure ? `${run.failure.message} ${run.failure.suggestedAction}` : run.headline}</span>
                            </td>
                            <td>{run.httpStatus ?? "Not measured"}</td>
                            <td>{Number.isFinite(run.responseLatencyMs) ? `${run.responseLatencyMs} ms` : "Not measured"}</td>
                            <td>{Number.isFinite(run.responseSizeBytes) ? formatBytes(run.responseSizeBytes) : "Not measured"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <details className="ps-card rp-content-card">
                  <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13.5 }}>Content hashes (SHA-256)</summary>
                  <div className="ccm-crypto-hashes-grid" style={{ marginTop: 12 }}>
                    <div className="ccm-hash-box">
                      <span className="ccm-hash-box-label">Baseline hash</span>
                      <span className="ccm-hash-box-value" title={monitor.baselineContentHash || ""}>
                        {monitor.baselineContentHash ? formatHash(monitor.baselineContentHash, 32) : "Not recorded"}
                      </span>
                    </div>
                    <div className="ccm-hash-box">
                      <span className="ccm-hash-box-label">Latest hash</span>
                      <span className="ccm-hash-box-value" title={monitor.lastContentHash || ""}>
                        {monitor.lastContentHash ? formatHash(monitor.lastContentHash, 32) : "Not recorded"}
                      </span>
                    </div>
                  </div>
                </details>

                <details className="ps-card rp-content-card">
                  <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13.5 }}>Raw JSON response</summary>
                  <pre className="rp-content-raw-json">{JSON.stringify(data, null, 2)}</pre>
                </details>
              </div>
            )}

            {showCancelModal && (
              <div className="ccm-modal-backdrop" onClick={() => !cancelling && setShowCancelModal(false)}>
                <div className="ccm-modal-card" onClick={(e) => e.stopPropagation()}>
                  <div className="ccm-modal-header">
                    <AlertTriangle size={20} style={{ color: "var(--ps-accent-rose)" }} />
                    <h3 style={{ margin: 0, fontSize: 17 }}>Cancel Content Change Monitor?</h3>
                  </div>
                  <p className="ccm-modal-desc">Scheduled checks will stop and unspent reserved credits will be refunded.</p>
                  <div className="ccm-modal-actions">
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

export default ContentChangeMonitorDetails;
