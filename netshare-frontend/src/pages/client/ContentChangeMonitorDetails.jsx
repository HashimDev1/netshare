import { useEffect, useState, useCallback, useMemo } from "react";
import { useParams, Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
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
import Timeline from "../../components/client/results/Timeline";
import {
  SignatureStage,
  DetailsDrawer,
  DetailsButton,
  BeforeAfterSlider,
  Seal,
} from "../../components/client/results/signature";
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
import {
  buildContentBeforeAfter,
  countChangesThisMonth,
} from "./trackBSignatureHelpers";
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
  const [checkingNow, setCheckingNow] = useState(false);
  const [compareLeftSeq, setCompareLeftSeq] = useState("");
  const [compareRightSeq, setCompareRightSeq] = useState("");

  const fetchDetails = useCallback(async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);
      setError("");
      const capRes = await axiosInstance.get("/tasks/capabilities").catch(() => ({ data: {} }));
      setFeatureEnabled(isContentChangeMonitorCreationEnabled(capRes.data));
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
    void Promise.resolve().then(() => { if (active) fetchDetails(); });
    return () => { active = false; };
  }, [fetchDetails]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = (event) => {
      if (!event?.monitorId || event.monitorId === id) void fetchDetails();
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
  const beforeAfter = useMemo(() => buildContentBeforeAfter(runs), [runs]);
  const [mountNow] = useState(() => Date.now());
  const changesThisMonth = useMemo(() => countChangesThisMonth(runs, mountNow), [runs, mountNow]);

  const previewRuns = useMemo(() => runs.filter((r) => r.normalizedPreview || r.contentPreview), [runs]);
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
    const readable = (text) => String(text || "").replace(/^# /gm, "");
    return buildSideBySideDiff(
      readable(selectedRightRun.normalizedPreview || selectedRightRun.contentPreview),
      readable(selectedLeftRun.normalizedPreview || selectedLeftRun.contentPreview)
    );
  }, [selectedLeftRun, selectedRightRun]);

  const pills = useMemo(() => {
    if (!verdict) return [];
    const out = [];
    if (verdict.recommendedAction) {
      out.push({ id: "action", tone: verdict.tone === "bad" ? "bad" : "warn", label: `Suggested: ${verdict.recommendedAction}`, drawerSection: "diff" });
    }
    out.push({
      id: "timeline",
      tone: changesThisMonth > 0 ? "warn" : "neutral",
      label: `Timeline · ${changesThisMonth} change${changesThisMonth === 1 ? "" : "s"} this month`,
      drawerSection: "timeline",
    });
    if (verdict.keywords.length > 0) {
      out.push({
        id: "keywords",
        tone: "neutral",
        label: `Keywords: ${verdict.keywords.slice(0, 4).join(", ")}`,
        drawerSection: "diff",
      });
    }
    return out;
  }, [verdict, changesThisMonth]);

  const drawerSections = monitor && verdict ? [
    {
      id: "diff",
      title: "Full text diff",
      content: (
        <div className="r3-cc-drawer-stack">
          {verdict.recommendedAction && (
            <p className="r3-cc-action-note"><strong>Suggested action:</strong> {verdict.recommendedAction}</p>
          )}
          <ContentDiffViewer diffHunks={verdict.diffHunks} matchedKeywords={verdict.keywords} />
          {previewRuns.length >= 2 && (
            <div style={{ marginTop: 12 }}>
              <div className="rp-content-compare-row">
                <select className="ps-select" aria-label="Newer check" value={String(selectedLeftRun?.sequence || "")} onChange={(e) => setCompareLeftSeq(e.target.value)}>
                  {previewRuns.map((r) => (
                    <option key={`l-${r.sequence}`} value={String(r.sequence)}>#{r.sequence}</option>
                  ))}
                </select>
                <span>vs</span>
                <select className="ps-select" aria-label="Earlier check" value={String(selectedRightRun?.sequence || "")} onChange={(e) => setCompareRightSeq(e.target.value)}>
                  {previewRuns.map((r) => (
                    <option key={`r-${r.sequence}`} value={String(r.sequence)}>#{r.sequence}</option>
                  ))}
                </select>
              </div>
              {compareDiff && (
                <div className="rp-content-sbs-row" style={{ marginTop: 10 }}>
                  <div className="rp-content-sbs-cell">
                    {(compareDiff.left || []).slice(0, 50).map((row, i) => (
                      <div key={i} className={row.type === "removed" ? "rp-content-diff-r" : undefined}>{row.text || " "}</div>
                    ))}
                  </div>
                  <div className="rp-content-sbs-cell">
                    {(compareDiff.right || []).slice(0, 50).map((row, i) => (
                      <div key={i} className={row.type === "added" ? "rp-content-diff-a" : undefined}>{row.text || " "}</div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ),
    },
    {
      id: "timeline",
      title: `Timeline (${timelineItems.length})`,
      content: <Timeline items={timelineItems} emptyText="No checks recorded yet." />,
    },
    {
      id: "checks",
      title: `Recent checks (${runs.length})`,
      content: (
        <div className="ps-table-wrapper">
          <table className="ps-monitor-table rp-content-checks">
            <thead>
              <tr><th>#</th><th>Time</th><th>Result</th><th>HTTP</th><th>Size</th></tr>
            </thead>
            <tbody>
              {runs.slice(0, 40).map((run) => (
                <tr key={run.sequence}>
                  <td>#{run.sequence}</td>
                  <td>{run.completedAt || run.scheduledAt ? new Date(run.completedAt || run.scheduledAt).toLocaleString() : "Not recorded"}</td>
                  <td className="rp-content-check-result">
                    <strong>{CHECK_RESULT[run.status] || run.status}</strong>
                    <span>{run.failure ? run.failure.message : run.headline}</span>
                  </td>
                  <td>{run.httpStatus ?? "—"}</td>
                  <td>{Number.isFinite(run.responseSizeBytes) ? formatBytes(run.responseSizeBytes) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ),
    },
    {
      id: "evidence",
      title: "Snapshots, hashes & raw data",
      content: (
        <div className="ccm-crypto-hashes-grid">
          <div className="ccm-hash-box">
            <span className="ccm-hash-box-label">Baseline SHA-256</span>
            <span className="ccm-hash-box-value" title={monitor.baselineContentHash || ""}>
              {monitor.baselineContentHash ? formatHash(monitor.baselineContentHash, 32) : "Not recorded"}
            </span>
          </div>
          <div className="ccm-hash-box">
            <span className="ccm-hash-box-label">Latest SHA-256</span>
            <span className="ccm-hash-box-value" title={monitor.lastContentHash || ""}>
              {monitor.lastContentHash ? formatHash(monitor.lastContentHash, 32) : "Not recorded"}
            </span>
          </div>
        </div>
      ),
      evidence: {
        data,
        title: "Raw content change JSON",
        limitations: ["NetShare compares the text of the page. It does not store screenshots."],
      },
    },
    {
      id: "settings",
      title: "Monitor settings",
      content: (
        <dl className="r3-cc-dl">
          <dt>Status</dt><dd>{statusMeta?.label || monitor.status}</dd>
          <dt>Change state</dt><dd>{changeMeta?.label || "—"}</dd>
          <dt>Objective</dt><dd>{formatObjectiveLabel(monitor.objectiveCategory)}</dd>
          <dt>Region</dt><dd>{monitor.targetRegion}</dd>
          <dt>Interval</dt><dd>Every {monitor.intervalMinutes} min</dd>
          <dt>Credits spent</dt><dd>{monitor.spentCredits ?? 0} / {monitor.creditBudget ?? 0}</dd>
          {summary?.missedIntervals > 0 && (
            <>
              <dt>Missed intervals</dt>
              <dd>{summary.missedIntervals} ({summary.monitoringCoveragePercent ?? 0}% coverage)</dd>
            </>
          )}
        </dl>
      ),
    },
  ] : [];

  const visualNode = (() => {
    if (beforeAfter.mode === "compare") {
      return (
        <BeforeAfterSlider
          beforeLabel={beforeAfter.beforeLabel}
          afterLabel={beforeAfter.afterLabel}
          label="Compare before and after text snapshot"
          before={
            <div className="r3-cc-pane">
              <h4>{beforeAfter.beforeLabel}</h4>
              {beforeAfter.beforeLines.map((row, idx) => (
                <div key={idx} className={`r3-cc-line${row.type === "removed" ? " is-del" : ""}`}>{row.text || " "}</div>
              ))}
            </div>
          }
          after={
            <div className="r3-cc-pane">
              <h4 style={{ textAlign: "right" }}>{beforeAfter.afterLabel}</h4>
              {beforeAfter.afterLines.map((row, idx) => (
                <div key={idx} className={`r3-cc-line${row.type === "added" ? " is-add" : ""}`}>{row.text || " "}</div>
              ))}
            </div>
          }
        />
      );
    }
    if (beforeAfter.mode === "single") {
      return (
        <div className="ps-card r3-cc-single">
          <p className="r3-cc-single-msg">{beforeAfter.message}</p>
          <div className="r3-cc-pane">
            <h4>Saved snapshot · {beforeAfter.singleDate}</h4>
            {beforeAfter.snapshotLines.slice(0, 8).map((line, idx) => (
              <div key={idx} className="r3-cc-line">{line}</div>
            ))}
          </div>
        </div>
      );
    }
    return (
      <div className="ps-card r3-cc-single">
        <p className="r3-cc-single-msg">No snapshot stored yet. Changes will appear here after the first two checks.</p>
      </div>
    );
  })();

  const detectedSub = monitor?.lastRunAt
    ? `Detected ${new Date(monitor.lastRunAt).toLocaleString()}${beforeAfter.mode === "compare" ? " · Drag the handle to compare before and after." : ""}`
    : "Pending first snapshot.";

  return (
    <ClientLayout pageTitle="Content Change Monitoring" pageSubtitle="Snapshot diff & baseline tracking">
      <div className="ps-details-page ccm-details-page r3-cc-wrap">
        <div className="r3-back-row">
          <Link to="/client/content-monitors" className="r3-back-link">
            <ArrowLeft size={14} aria-hidden="true" /> Content Monitors
          </Link>
        </div>

        {!featureEnabled && (
          <div className="ps-alert error" role="alert">
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <ShieldAlert size={18} />
              <span>Content Change Monitoring is currently disabled by platform settings.</span>
            </span>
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
          <>
            <SignatureStage
              eyebrow={["Content change", monitor.targetUrl, `every ${monitor.intervalMinutes} min from ${monitor.targetRegion}`]}
              title={monitor.name || "Content change report"}
              actions={
                <>
                  <ServiceResultActionsBar
                    compact
                    serviceType="CONTENT_CHANGE_MONITOR"
                    targetId={id}
                    title={`Content Change: ${monitor.targetUrl}`}
                    objective={`Analyze content baseline and meaningful text changes on ${monitor.targetUrl}.`}
                    askAiPrompt={`What changed since the previous check on ${monitor.targetUrl}, and what is the likely business impact?`}
                    onExport={() => downloadJson(`content-monitor-${monitor._id}.json`, data)}
                    exportLabel="JSON"
                    leadingActions={
                      <>
                        <button type="button" className="ps-btn-white" style={{ height: 34, fontSize: 12.5 }} onClick={() => handleDownloadReport("pdf")}>
                          <Download size={13} /> PDF
                        </button>
                        {monitor.status === "active" && monitor.inFlightRuns === 0 && featureEnabled && (
                          <button type="button" className="ps-btn-dark" style={{ height: 34, fontSize: 12.5 }} disabled={checkingNow} onClick={handleCheckNow}>
                            {checkingNow ? "Checking..." : "Check now"}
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
                      { id: "html", label: "Export HTML", onClick: () => handleDownloadReport("html") },
                      {
                        id: "csv",
                        label: "Export CSV",
                        onClick: () => downloadCsv(
                          `content-monitor-${monitor._id}.csv`,
                          ["Sequence", "Status", "Importance", "Category", "Headline", "Hash", "Region", "Timestamp"],
                          runs.map((r) => [
                            r.sequence,
                            r.status,
                            r.changeImportance || "",
                            r.changeCategory || "",
                            r.headline || "",
                            r.contentHash || "",
                            r.nodeRegion || r.region || monitor.targetRegion || "",
                            r.completedAt || r.scheduledAt || "",
                          ])
                        ),
                      },
                    ]}
                  />
                  <DetailsButton className="ps-btn-dark" />
                </>
              }
              visual={visualNode}
              verdict={{
                seal: verdict.badge ? (
                  <Seal
                    text={/baseline/i.test(String(verdict.badge)) ? "NEW" : String(verdict.badge).toUpperCase().slice(0, 4)}
                    tone={verdict.tone}
                    caption={/baseline/i.test(String(verdict.badge)) ? "Baseline" : "Change"}
                  />
                ) : null,
                lead: verdict.headline,
                sub: detectedSub,
              }}
              pills={pills}
              footnote={`Watching for: ${formatObjectiveLabel(monitor.objectiveCategory)}. NetShare compares stored page text (no screenshots stored).`}
            />

            <DetailsDrawer title="Change details" sections={drawerSections} />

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
          </>
        )}
      </div>
    </ClientLayout>
  );
}

export default ContentChangeMonitorDetails;
