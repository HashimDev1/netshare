/**
 * Performance report body for serviceType === "performance_testing".
 * PerformanceReport shows its parts in the Details drawer; ResultsDemo shows them as tabs.
 *
 * Props:
 *   activeTab     drawer parts: 'issues' | 'details' | 'comparison' | 'history' | 'evidence'
 *                 'report' is the all-in-one overview of ResultsDemo (legacy 'measurements' = 'details')
 *   mode          optional controlled mode ('both' | 'dev' | 'lab' | 'net')
 *   onModeChange  optional mode setter
 *   data          the GET /tasks/:id response
 *   aiInsight     optional compact AI summary node
 */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Copy, Info } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ResultVerdict from "../../components/client/results/ResultVerdict";
import ModeSwitch from "../../components/client/results/ModeSwitch";
import KpiRow from "../../components/client/results/KpiRow";
import IssueList from "../../components/client/results/IssueList";
import StackedBar from "../../components/client/results/StackedBar";
import HBarList from "../../components/client/results/HBarList";
import LineChart from "../../components/client/results/LineChart";
import EvidenceDetails from "../../components/client/results/EvidenceDetails";
import { toneColor, toneStyle } from "../../components/client/results/tones";
import { formatBytes } from "../../components/client/results/helpers";
import { formatMs, isMeasured } from "./resultScoring";
import {
  GRADE_RULES,
  availablePerformanceModes,
  buildBrowserVerdict,
  buildDeviceChip,
  buildFilmstripFrames,
  buildLabChip,
  buildLabVsDeviceRows,
  buildLatencyStats,
  buildNetworkKpiItems,
  buildPerformanceIssues,
  buildPerformanceScopeNote,
  buildRealNetworkBars,
  buildRegionComparison,
  buildResourceSegments,
  buildVerdict,
  buildWaterfallRows,
  derivePerformanceContext,
  derivePerformanceTimings,
  describeFailureCategory,
  gradePerformance,
  summarizeClientCharge,
  withMedianTtfb,
} from "./performanceReport";
import "./PerformanceTaskReport.css";

const fmtDateTime = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};

const fmtShortDate = (value) => {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
};

const fmtTime = (value) => {
  if (!value) return "Not recorded";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "Not recorded" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
};

const fmtCredits = (value) => `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })} credits`;

const submitLink = (task, region, extra = "") =>
  `/client/submit-task?targetUrl=${encodeURIComponent(task?.targetUrl || "")}&serviceType=performance_testing${region ? `&targetRegion=${encodeURIComponent(region)}` : ""}${extra}`;

const TIMING_SEGMENTS = [
  { key: "dns", label: "DNS", color: "var(--ps-text-muted)" },
  { key: "tcp", label: "TCP", color: "var(--ps-cyan)" },
  { key: "tls", label: "TLS", color: "var(--ps-purple)" },
  { key: "ttfb", label: "Server wait", color: "var(--ps-emerald)" },
  { key: "download", label: "Download", color: "var(--ps-amber)" },
];

const timingSegmentsFrom = (timings) =>
  TIMING_SEGMENTS
    .filter((s) => isMeasured(timings?.[s.key]) && timings[s.key] >= 0)
    .map((s) => ({ ...s, value: timings[s.key] }));

// Authenticated blob loader for real-device filmstrip frames stored as artifacts
function FilmstripImage({ taskId, frame }) {
  const [blobUrl, setBlobUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (frame.dataUri || !frame.artifactId || !taskId) return undefined;
    if (!/^[a-f\d]{24}$/i.test(String(taskId)) || !/^[a-f0-9]{32}$/.test(String(frame.artifactId))) {
      return undefined;
    }
    let active = true;
    let objectUrl = null;
    axiosInstance
      .get(`/tasks/${encodeURIComponent(taskId)}/browser-artifacts/${encodeURIComponent(frame.artifactId)}`, { responseType: "blob" })
      .then((res) => {
        if (!active || !(res.data instanceof Blob)) return;
        objectUrl = URL.createObjectURL(res.data);
        setBlobUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [taskId, frame.artifactId, frame.dataUri]);

  const src = frame.dataUri || blobUrl;
  if (src) return <img src={src} alt={`Page capture at ${frame.label}`} loading="lazy" />;
  return <span className="rp-perf-frame-placeholder">{failed ? "Unavailable" : "Loading…"}</span>;
}

// Small text link opening a popover explaining how the performance grade works
function GradeRulesPopover() {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="rp-perf-popover-wrap" ref={wrapRef}>
      <button
        type="button"
        className="rp-perf-info-link"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Info size={12} aria-hidden="true" />
        How the grade works
      </button>
      {open && (
        <div className="rp-perf-popover" role="dialog" aria-label="How the grade works">
          <strong>Network grading rules</strong>
          <ul>
            {GRADE_RULES.map((rule) => <li key={rule}>{rule}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

// ── Parts shared by the overview and the drawer ────────────────────────────────

function ModeRow({ modes, mode, onModeChange }) {
  if (modes.length < 2) return null;
  return (
    <div className="rp-perf-mode-row">
      <span className="rp-perf-mode-label">Test type:</span>
      <ModeSwitch options={modes} value={mode} onChange={onModeChange} label="Test type" />
    </div>
  );
}

/** Lab vs real device table, or the key numbers of a single test type, with the frames and timing phases. */
function MeasuredValues({ ctx, mode }) {
  const { task, metrics, executions, httpStatus, pageLoad, cloudPerformance, exitCountry } = ctx;
  const isBrowserMode = mode !== "net";
  const recorded = Number.isInteger(metrics.recordedExecutions) ? metrics.recordedExecutions : 0;
  const { timings, measuredCount } = derivePerformanceTimings(metrics);
  const netTimingSegs = mode === "net" && measuredCount >= 2 ? timingSegmentsFrom(timings) : [];
  const summaryTimingOnly = mode === "net" && recorded > 0 && netTimingSegs.length < 2;
  const labVsDevRows = mode === "both" ? buildLabVsDeviceRows({ pageLoad, cloudPerformance }) : [];
  const kpiItems = mode === "net"
    ? buildNetworkKpiItems({ metrics, httpStatus, executions, summaryTimingOnly })
    : (mode === "dev" || mode === "lab")
      ? buildBrowserKpiList(mode, pageLoad, cloudPerformance)
      : [];
  const filmstrip = isBrowserMode ? buildFilmstripFrames({ mode, pageLoad, cloudPerformance }) : { sourceLabel: null, frames: [] };
  return (
    <>
      {mode === "both" ? (
        <section className="ps-card rp-perf-card" aria-label="Lab vs real device">
          <h3 className="rp-perf-h3">Lab vs real device</h3>
          <p className="rp-perf-sub">Google&apos;s thresholds: green is good, amber needs improvement, red is poor.</p>
          <div className="rp-perf-scroll">
            <table className="rp-perf-table">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>Lab (cloud)</th>
                  <th>Real device{exitCountry ? `, ${exitCountry}` : ""}</th>
                  <th>Good is under</th>
                </tr>
              </thead>
              <tbody>
                {labVsDevRows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.label}</td>
                    <td className={row.labTone !== "neutral" ? `rp-perf-tone-${row.labTone}` : "rp-perf-muted"}>
                      {row.labDisplay}
                    </td>
                    <td className={row.labOnly ? "rp-perf-muted" : (row.devTone !== "neutral" ? `rp-perf-tone-${row.devTone}` : "rp-perf-muted")}>
                      {row.devDisplay}
                      {row.devApprox && <span className="rp-perf-tag">approx.</span>}
                    </td>
                    <td>{row.goodText}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <KpiRow items={kpiItems} label="Key performance results" />
      )}

      {isBrowserMode && filmstrip.frames.length > 0 && (
        <section className="ps-card rp-perf-card" aria-label="How the page loaded">
          <h3 className="rp-perf-h3">
            How the page loaded
            {filmstrip.sourceLabel && <span className="rp-perf-tag">{filmstrip.sourceLabel}</span>}
          </h3>
          <div className="rp-perf-film">
            {filmstrip.frames.map((frame) => (
              <figure key={frame.key} className="rp-perf-frame">
                <div className="rp-perf-frame-box">
                  <FilmstripImage taskId={task?._id} frame={frame} />
                </div>
                <figcaption>{frame.label}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      {mode === "net" && netTimingSegs.length >= 2 && (
        <section className="ps-card rp-perf-card" aria-label="Where the time went">
          <StackedBar
            segments={netTimingSegs}
            title="Where the time went"
            formatValue={(v) => formatMs(v)}
            totalLabel="Measured"
          />
        </section>
      )}
    </>
  );
}

function TopIssues({ data, ctx, mode }) {
  const { task, metrics, executions, httpStatus, requestedRegion, cloudPerformance, pageLoadAnalysis } = ctx;
  const issues = buildPerformanceIssues({
    mode,
    cloudPerformance,
    pageLoadAnalysis,
    metrics,
    httpStatus,
    executions,
    performanceAnalysis: data?.performanceAnalysis,
  });
  return (
    <section className="ps-card rp-perf-card" aria-label="Top issues">
      <IssueList
        issues={issues}
        title="Top issues"
        emptyText="No problems found"
      />
      <div className="rp-perf-actions">
        {mode === "net" && (
          <Link className="ps-btn-dark" to={submitLink(task, requestedRegion, "&performanceProfile=pageload")}>
            Run page load
          </Link>
        )}
        <Link className="ps-btn-dark" to={submitLink(task, requestedRegion)}>Run again</Link>
        <Link className="ps-btn-dark" to={submitLink(task, null, "&multiRegion=1")}>Compare regions</Link>
        <Link
          className="ps-btn-dark"
          to={`/client/uptime-monitors/new?targetUrl=${encodeURIComponent(task?.targetUrl || "")}${requestedRegion ? `&targetRegion=${encodeURIComponent(requestedRegion)}` : ""}`}
        >
          Monitor uptime
        </Link>
      </div>
    </section>
  );
}

function PageSize({ ctx, mode }) {
  const { pageLoad, cloudPerformance } = ctx;
  const resources = mode === "net" ? { segments: [] } : buildResourceSegments({ mode, pageLoad, cloudPerformance });
  if (!resources.segments.length) return null;
  return (
    <section className="ps-card rp-perf-card" aria-label="Page size breakdown">
      <StackedBar
        segments={resources.segments}
        title={`Page size${resources.totalRequests != null ? ` · ${resources.totalRequests} requests` : ""}`}
        formatValue={(v) => formatBytes(v)}
        totalLabel="Total"
      />
    </section>
  );
}

// ── Drawer parts that have no tab of their own ─────────────────────────────────

function IssuesPart({ data, ctx, mode, modes, onModeChange }) {
  return (
    <div className="rp-perf-tab">
      <ModeRow modes={modes} mode={mode} onModeChange={onModeChange} />
      <TopIssues data={data} ctx={ctx} mode={mode} />
      {mode === "net" && (
        <details className="ns-report-advanced">
          <summary>How the server grade works</summary>
          <ul className="rp-perf-rules">{GRADE_RULES.map((rule) => <li key={rule}>{rule}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

function ComparisonPart({ ctx, mode, modes, onModeChange }) {
  const sources = [
    mode === "both" || mode === "dev" ? buildDeviceChip(ctx.pageLoad, ctx.exitCountry) : null,
    mode === "both" || mode === "lab" ? buildLabChip(ctx.cloudPerformance) : null,
  ].filter(Boolean);
  return (
    <div className="rp-perf-tab">
      <ModeRow modes={modes} mode={mode} onModeChange={onModeChange} />
      <MeasuredValues ctx={ctx} mode={mode} />
      <PageSize ctx={ctx} mode={mode} />
      {sources.length > 0 && <p className="rp-perf-muted">{sources.join(". ")}.</p>}
    </div>
  );
}

// ── Overview (ResultsDemo) ─────────────────────────────────────────────────────

function ReportTab({ data, ctx, mode, modes, onModeChange, aiInsight }) {
  const { task, metrics, executions, httpStatus, pageLoad, cloudPerformance, pageLoadAnalysis, exitCountry } = ctx;
  const isBrowserMode = mode === "both" || mode === "dev" || mode === "lab";
  const hasPageSize = isBrowserMode && buildResourceSegments({ mode, pageLoad, cloudPerformance }).segments.length > 0;
  const executedAt = fmtDateTime(data?.timeline?.executionCompletedAt || data?.result?.completedAt || cloudPerformance?.fetchTime);
  const recorded = Number.isInteger(metrics.recordedExecutions) ? metrics.recordedExecutions : 0;

  // Verdict
  let verdictTone;
  let verdictHeadline;
  let verdictExplanation;
  let scoreProps;
  let chips;

  if (isBrowserMode) {
    const bv = buildBrowserVerdict({ mode, pageLoad, cloudPerformance, pageLoadAnalysis, exitCountry });
    verdictTone = bv.tone;
    verdictHeadline = bv.headline;
    verdictExplanation = bv.explanation;
    scoreProps = { value: bv.grade, label: bv.score != null ? `${Math.round(bv.score)}%` : "Grade", tone: bv.tone };
    chips = [
      (mode === "both" || mode === "dev") ? buildDeviceChip(pageLoad, exitCountry) : null,
      (mode === "both" || mode === "lab") ? buildLabChip(cloudPerformance) : null,
      executedAt || null,
    ].filter(Boolean);
  } else {
    const graded = gradePerformance(withMedianTtfb(metrics, executions), httpStatus);
    const nv = buildVerdict({
      metrics, httpStatus, grade: graded.grade,
      conclusion: data?.performanceAnalysis?.conclusion,
      region: ctx.locationLabel,
      taskStatus: task.status,
    });
    verdictTone = nv.tone;
    verdictHeadline = nv.headline;
    verdictExplanation = nv.explanation;
    scoreProps = { value: graded.grade, label: "Grade", tone: nv.tone };
    chips = [
      `Tested from ${ctx.testedFrom}`,
      executedAt ? `Executed ${executedAt}` : null,
      recorded > 0 ? `${recorded} ${recorded === 1 ? "request" : "requests"}` : null,
    ].filter(Boolean);
  }

  const networkBars = buildRealNetworkBars(data?.groupComparison);
  const showAiInsight = Boolean(aiInsight) && (isBrowserMode || recorded > 0);
  const hasRightRail = hasPageSize || (networkBars && networkBars.length >= 2) || showAiInsight;

  return (
    <div className="rp-perf-tab">
      <ModeRow modes={modes} mode={mode} onModeChange={onModeChange} />

      <ResultVerdict
        tone={verdictTone}
        headline={verdictHeadline}
        explanation={verdictExplanation}
        score={scoreProps}
        chips={chips}
      >
        {mode === "net" && <GradeRulesPopover />}
      </ResultVerdict>

      <MeasuredValues ctx={ctx} mode={mode} />

      <div className={hasRightRail ? "rp-perf-two" : "rp-perf-stack"}>
        <TopIssues data={data} ctx={ctx} mode={mode} />

        {hasRightRail && (
          <div className="rp-perf-stack">
            <PageSize ctx={ctx} mode={mode} />

            {networkBars && networkBars.length >= 2 && (
              <section className="ps-card rp-perf-card" aria-label="From real networks">
                <HBarList rows={networkBars} title="From real networks" />
                <div className="rp-perf-actions" style={{ borderTop: 0, paddingTop: 0, marginTop: 10 }}>
                  <Link className="ps-btn-dark" to={submitLink(task, null, "&multiRegion=1")}>
                    Test from another country
                  </Link>
                </div>
              </section>
            )}

            {showAiInsight && (
              <aside className="ps-card rp-perf-card" aria-label="AI summary">
                {aiInsight}
              </aside>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// Local helper calling the pure builder cleanly
import { buildVitalKpiItems } from "./performanceReport";
const buildBrowserKpiList = (mode, pageLoad, cloudPerformance) =>
  buildVitalKpiItems({ mode, pageLoad, cloudPerformance });

// ── Details tab ────────────────────────────────────────────────────────────────

function DetailsTab({ ctx, mode, modes = [], onModeChange = null }) {
  const { task, metrics, executions, requestedRegion, pageLoad, cloudPerformance } = ctx;
  const waterfall = buildWaterfallRows({ mode, pageLoad, cloudPerformance });
  const { timings, measuredCount, rawTtfbMeasured } = derivePerformanceTimings(metrics);
  const netTimingSegs = measuredCount >= 2 ? timingSegmentsFrom(timings) : [];
  const latencyMeasured = isMeasured(metrics.averageLatencyMs);

  return (
    <div className="rp-perf-tab">
      {onModeChange && <ModeRow modes={modes} mode={mode} onModeChange={onModeChange} />}
      {waterfall.rows.length > 0 ? (
        <>
          {waterfall.maxEndMs > 0 && (
            <section className="ps-card rp-perf-card" aria-label="Request waterfall">
              <div className="rp-perf-card-head">
                <h3 className="rp-perf-h3">Waterfall <span className="rp-perf-tag">{waterfall.source === "dev" ? "Real device" : "Lab"}</span></h3>
                <span className="rp-perf-muted">0 ms → {formatMs(waterfall.maxEndMs)}</span>
              </div>
              <div className="rp-perf-wf">
                {waterfall.rows.slice(0, 80).map((row) => {
                  const leftPct = row.startMs !== null ? Math.min(100, (row.startMs / waterfall.maxEndMs) * 100) : 0;
                  const widthPct = row.durationMs !== null ? Math.max(0.8, Math.min(100 - leftPct, (row.durationMs / waterfall.maxEndMs) * 100)) : 0;
                  return (
                    <div key={row.id} className="rp-perf-wf-row" title={row.url}>
                      <span className="rp-perf-wf-name">{row.shortName || row.name}</span>
                      <span className="rp-perf-wf-track">
                        {row.durationMs !== null && (
                          <i
                            className={`rp-perf-wf-bar${row.failed ? " is-failed" : ""}`}
                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          />
                        )}
                      </span>
                      <span className="rp-perf-wf-dur">{row.durationMs !== null ? formatMs(row.durationMs) : "—"}</span>
                    </div>
                  );
                })}
              </div>
              {waterfall.rows.length > 80 && (
                <p className="rp-perf-muted" style={{ marginTop: 10 }}>
                  Showing first 80 of {waterfall.rows.length} requests in waterfall.
                </p>
              )}
            </section>
          )}

          <section className="ps-card rp-perf-card" aria-label="Requests">
            <h3 className="rp-perf-h3">Requests ({waterfall.rows.length})</h3>
            <div className="rp-perf-scroll">
              <table className="rp-perf-table">
                <thead>
                  <tr>
                    <th>Resource</th>
                    <th>Type</th>
                    <th>Status</th>
                    <th>Size</th>
                    <th>Duration</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {waterfall.rows.map((row) => (
                    <tr key={row.id} className={row.failed ? "is-failed" : undefined}>
                      <td style={{ maxWidth: 320, overflowWrap: "anywhere" }} title={row.url}>{row.shortName || row.name}</td>
                      <td>{row.resourceType}</td>
                      <td>{row.blocked ? "Blocked" : (row.statusCode ?? "Not measured")}</td>
                      <td>{row.bytes !== null ? formatBytes(row.bytes) : "Not measured"}</td>
                      <td>{row.durationMs !== null ? formatMs(row.durationMs) : "Not measured"}</td>
                      <td>{row.blocked ? (row.reason || "Blocked") : row.fromCache ? "Cache" : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <>
          <section className="ps-card rp-perf-card" aria-label="Timing breakdown">
            {netTimingSegs.length >= 2 ? (
              <StackedBar
                segments={netTimingSegs}
                title="Where the time went"
                formatValue={(v) => formatMs(v)}
                totalLabel="Measured"
              />
            ) : (
              <>
                <h3 className="rp-perf-h3">Where the time went</h3>
                <p className="rp-perf-muted">
                  {rawTtfbMeasured && latencyMeasured
                    ? "Only total time and TTFB were measured on this run."
                    : latencyMeasured
                      ? "Only total time was measured on this run."
                      : "No request timing was measured on this run."}
                </p>
              </>
            )}
          </section>

          <section className="ps-card rp-perf-card" aria-label="Requests">
            <h3 className="rp-perf-h3">Requests</h3>
            {executions.length === 0 ? (
              <p className="rp-perf-muted">No individual requests were recorded.</p>
            ) : (
              <div className="rp-perf-scroll">
                <table className="rp-perf-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Result</th>
                      <th>HTTP</th>
                      <th>Total</th>
                      <th>TTFB</th>
                      <th>Body size</th>
                      <th>Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {executions.map((row, index) => {
                      const failed = row.success === false;
                      return (
                        <tr key={index} className={failed ? "is-failed" : undefined}>
                          <td>{row.execution ?? index + 1}</td>
                          <td>
                            <span className="rp-perf-pill" style={toneStyle(row.success === true ? "good" : failed ? "bad" : "neutral", 14)}>
                              {row.success === true ? "OK" : failed ? "Failed" : "Unknown"}
                            </span>
                            {failed && row.failureCategory && (
                              <span className="rp-perf-fail-reason">{describeFailureCategory(row.failureCategory).row}</span>
                            )}
                          </td>
                          <td>{isMeasured(row.statusCode) && row.statusCode > 0 ? row.statusCode : "No response"}</td>
                          <td>{formatMs(row.latencyMs)}</td>
                          <td>{formatMs(row.ttfbMs)}</td>
                          <td>{isMeasured(row.responseSizeBytes) ? formatBytes(row.responseSizeBytes) : "Not measured"}</td>
                          <td>{fmtTime(row.completedAt || row.startedAt)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div style={{ marginTop: 12 }}>
              <Link className="ps-btn-dark" to={submitLink(task, requestedRegion, "&performanceProfile=pageload")}>
                Run page load for waterfall
              </Link>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

// ── History tab ────────────────────────────────────────────────────────────────

function HistoryTab({ data, ctx }) {
  const { task, metrics, executions, requestedRegion, performanceHistory } = ctx;
  const stats = buildLatencyStats(metrics);
  const regions = buildRegionComparison(data?.groupComparison);
  const networkBars = buildRealNetworkBars(data?.groupComparison);
  const labScores = performanceHistory.map((h) => (isMeasured(h?.performanceScore) ? h.performanceScore : null));
  const labLabels = performanceHistory.map((h, i) => fmtShortDate(h?.executedAt) || `#${i + 1}`);
  const labLcp = performanceHistory.map((h) => (isMeasured(h?.lcpMs) ? h.lcpMs : null));
  const execLatencies = executions.map((r) => (isMeasured(r?.latencyMs) ? r.latencyMs : null));
  const execLabels = executions.map((r, i) => fmtTime(r?.completedAt || r?.startedAt) || `#${i + 1}`);
  const hasLabTrend = labScores.filter((v) => v !== null).length >= 2;
  const hasLcpTrend = labLcp.filter((v) => v !== null).length >= 2;
  const hasExecTrend = execLatencies.filter((v) => v !== null).length >= 2;

  return (
    <div className="rp-perf-tab">
      {hasLabTrend && (
        <section className="ps-card rp-perf-card" aria-label="Performance score history">
          <LineChart
            title="Lab performance score over time"
            values={labScores}
            labels={labLabels}
            formatValue={(v) => `${Math.round(v)}`}
          />
        </section>
      )}

      {hasLcpTrend && (
        <section className="ps-card rp-perf-card" aria-label="LCP history">
          <LineChart
            title="Lab LCP over time"
            values={labLcp}
            labels={labLabels}
            formatValue={(v) => `${(v / 1000).toFixed(1)} s`}
          />
        </section>
      )}

      <section className="ps-card rp-perf-card" aria-label="Response time trend">
        <h3 className="rp-perf-h3">Response time trend</h3>
        {stats.show && hasExecTrend ? (
          <>
            <dl className="rp-perf-stats">
              {stats.stats.map((s) => (
                <div key={s.key}>
                  <dt>{s.label}</dt>
                  <dd>{s.value}</dd>
                  {s.sub && <small>{s.sub}</small>}
                </div>
              ))}
            </dl>
            <LineChart
              values={execLatencies}
              labels={execLabels}
              formatValue={(v) => formatMs(v)}
            />
          </>
        ) : (
          <div className="rp-perf-placeholder">
            <p className="rp-perf-placeholder-title">Not enough requests for a trend</p>
            <p className="rp-perf-muted">
              {stats.reason} A trend, p50 and consistency need at least 2 requests; p95 and p99 need 5.
            </p>
            <Link className="ps-btn-dark" to={submitLink(task, requestedRegion, "&executionLimit=5")}>
              Run 5 requests
            </Link>
          </div>
        )}
      </section>

      <section className="ps-card rp-perf-card" aria-label="Region comparison">
        <h3 className="rp-perf-h3">Region comparison</h3>
        {regions && networkBars && networkBars.length >= 2 ? (
          <HBarList rows={networkBars} />
        ) : (
          <div className="rp-perf-placeholder">
            <p className="rp-perf-placeholder-title">Only one region was tested</p>
            <p className="rp-perf-muted">
              Run the same test from several countries to see which visitors get the slowest response.
            </p>
            <Link className="ps-btn-dark" to={submitLink(task, null, "&multiRegion=1")}>
              Compare regions
            </Link>
          </div>
        )}
      </section>
    </div>
  );
}

// ── Evidence tab ───────────────────────────────────────────────────────────────

function EvidenceTab({ data, ctx, mode }) {
  const { task, evidence, executions, requestedRegion, exitCountry, exitCountryCode, device, executionSource, pageLoad, cloudPerformance } = ctx;
  const [copied, setCopied] = useState(false);
  const timeline = data?.timeline || {};
  const billing = data?.billing || null;
  const charge = billing ? summarizeClientCharge(billing.transactions, billing.estimatedCost ?? task.estimatedCost) : null;
  const tun = evidence.tun || {};
  const counters = [
    ["Bytes received", tun.bytesInDelta],
    ["Bytes sent", tun.bytesOutDelta],
    ["Packets received", tun.packetsInDelta],
    ["Packets sent", tun.packetsOutDelta],
  ].filter(([, v]) => isMeasured(v));
  const stateHistory = Array.isArray(timeline.stateHistory) ? timeline.stateHistory : [];

  const copyId = () => {
    if (!navigator.clipboard || !task._id) return;
    navigator.clipboard.writeText(String(task._id)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };

  const rows = [
    ["Requested region", requestedRegion || "Automatic"],
    ["Verified exit country", executionSource !== "node" ? "Not applicable (not run from a device)" : exitCountry ? `${exitCountry}${exitCountryCode ? ` (${exitCountryCode})` : ""}` : "Not verified"],
    ["Execution source", device],
    ["Submitted", fmtDateTime(timeline.taskCreatedAt || task.createdAt) || "Not recorded"],
    ["Completed", fmtDateTime(timeline.executionCompletedAt || cloudPerformance?.fetchTime) || "Not completed"],
  ];

  if (["failed", "cancelled"].includes(task.status) && task.resultSummary?.message) rows.push(["What happened", task.resultSummary.message]);

  const methodNotes = [
    executionSource === "node"
      ? `Executed from an Android device${requestedRegion ? ` (${requestedRegion})` : ""}.`
      : executionSource === "cloud"
        ? "Executed from NetShare Cloud / Google PageSpeed Insights."
        : "Executed from an external measurement probe.",
    ...(executionSource === "node" && exitCountry ? [`Verified network exit country: ${exitCountry}.`] : []),
    ...(pageLoad ? ["Real-device TBT is approximated from WebView Long Tasks; Speed Index requires a lab test."] : []),
  ];

  const limitations = [
    buildPerformanceScopeNote({ mode, executionSource }),
  ];

  return (
    <div className="rp-perf-tab">
      <section className="ps-card rp-perf-card" aria-label="Provenance">
        <h3 className="rp-perf-h3">Where and how this was measured</h3>
        <dl className="rp-perf-kv">
          {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          <div>
            <dt>Task ID</dt>
            <dd>
              <code>{task._id}</code>{" "}
              <button type="button" className="rp-perf-icon-btn" onClick={copyId} aria-label="Copy task ID">
                {copied ? <Check size={13} color={toneColor("good")} /> : <Copy size={13} />}
              </button>
            </dd>
          </div>
        </dl>
      </section>

      <section className="ps-card rp-perf-card" aria-label="Cost">
        <div className="rp-perf-card-head">
          <h3 className="rp-perf-h3">Cost</h3>
          <Link to="/client/wallet" className="rp-perf-link">View wallet</Link>
        </div>
        {!charge ? (
          <p className="rp-perf-muted">Billing details are visible to the account that ran this test.</p>
        ) : charge.source === "ledger" ? (
          <dl className="rp-perf-kv">
            <div><dt>Charged for this test</dt><dd>{fmtCredits(charge.charged)}</dd></div>
            {charge.refunded > 0 && <div><dt>Refunded</dt><dd>{fmtCredits(charge.refunded)}</dd></div>}
            {charge.refunded > 0 && <div><dt>Net cost</dt><dd>{fmtCredits(charge.net)}</dd></div>}
          </dl>
        ) : (
          <dl className="rp-perf-kv">
            <div><dt>Estimated cost</dt><dd>{charge.net === null ? "Not available" : `${fmtCredits(charge.net)} (not charged yet)`}</dd></div>
          </dl>
        )}
      </section>

      <EvidenceDetails
        title="Raw execution records & technical details"
        dataTitle="Performance record"
        data={{ executions, pageLoad, cloudPerformance, networkCounters: counters.length ? Object.fromEntries(counters) : null }}
        methodNotes={methodNotes}
        limitations={limitations}
      >
        {stateHistory.length > 0 && (
          <div>
            <h4 className="rp-perf-h4">State history</h4>
            <ol className="rp-perf-history">
              {stateHistory.map((step, idx) => (
                <li key={idx}>
                  <span>{step.from || "start"} → <strong>{step.to}</strong>{step.reason ? ` · ${String(step.reason).replace(/_/g, " ")}` : ""}</span>
                  <time>{fmtTime(step.timestamp)}</time>
                </li>
              ))}
            </ol>
          </div>
        )}
      </EvidenceDetails>
    </div>
  );
}

export default function PerformanceTaskReport({
  activeTab = "report",
  mode: controlledMode = null,
  onModeChange = null,
  data,
  aiInsight = null,
}) {
  const ctx = derivePerformanceContext(data);
  const modes = availablePerformanceModes(data);
  const [internalMode, setInternalMode] = useState(null);
  const rawMode = controlledMode ?? internalMode;
  const mode = modes.some((m) => m.id === rawMode) ? rawMode : (modes[0]?.id || "net");
  const handleModeChange = (next) => {
    setInternalMode(next);
    onModeChange?.(next);
  };
  const tab = activeTab === "measurements" ? "details" : activeTab;

  if (tab === "issues") return <IssuesPart data={data} ctx={ctx} mode={mode} modes={modes} onModeChange={handleModeChange} />;
  if (tab === "comparison") return <ComparisonPart ctx={ctx} mode={mode} modes={modes} onModeChange={handleModeChange} />;
  if (tab === "details") return <DetailsTab ctx={ctx} mode={mode} modes={modes} onModeChange={onModeChange ? handleModeChange : null} />;
  if (tab === "history") return <HistoryTab data={data} ctx={ctx} />;
  if (tab === "evidence") return <EvidenceTab data={data} ctx={ctx} mode={mode} />;
  return <ReportTab data={data} ctx={ctx} mode={mode} modes={modes} onModeChange={handleModeChange} aiInsight={aiInsight} />;
}
