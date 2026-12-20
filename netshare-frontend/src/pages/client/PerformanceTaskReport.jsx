/**
 * Performance report body for serviceType === "performance_testing"
 * (rendered inside ServiceResultShell by TaskDetails, and by the dev demo).
 *
 * Props:
 *   activeTab   'report' | 'measurements' | 'evidence'
 *   data        the GET /tasks/:id response (task, result, evidence, performanceAnalysis,
 *               groupComparison, regionAttribution, timeline, billing)
 *   aiInsight   optional node for the AI summary column (TaskDetails passes the compact
 *               ServiceAiInsightCard; the demo passes a static sample)
 *
 * Each number appears once per view. Missing values render "Not measured". NetShare
 * measures HTTP/socket timings only: no LCP/CLS/INP or browser paint metrics.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, CheckCircle2, Copy, Info } from "lucide-react";
import ResultVerdict from "../../components/client/results/ResultVerdict";
import TimingBreakdownBar from "../../components/client/results/TimingBreakdownBar";
import { toneColor, toneStyle } from "../../components/client/results/tones";
import JsonStructuredViewer from "../../components/client/JsonStructuredViewer";
import EvidenceChart from "./EvidenceChart";
import { formatMs, isMeasured } from "./resultScoring";
import {
  GRADE_RULES,
  buildKpiTiles,
  buildLatencyStats,
  buildPerformanceFindings,
  buildRegionComparison,
  buildVerdict,
  derivePerformanceTimings,
  derivePerformanceContext,
  describeFailureCategory,
  gradePerformance,
  summarizeClientCharge,
  withMedianTtfb,
} from "./performanceReport";
import "./PerformanceTaskReport.css";

const SEVERITY_TONE = { HIGH: "bad", MEDIUM: "warn", LOW: "neutral" };

const fmtDateTime = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};
const fmtTime = (value) => {
  if (!value) return "Not recorded";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "Not recorded" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
};
const fmtBytes = (value) => {
  if (!isMeasured(value) || value < 0) return "Not measured";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
};
const fmtCredits = (value) => `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })} credits`;

const submitLink = (task, region, extra = "") =>
  `/client/submit-task?targetUrl=${encodeURIComponent(task.targetUrl || "")}&serviceType=performance_testing${region ? `&targetRegion=${encodeURIComponent(region)}` : ""}${extra}`;

// ── Report tab ─────────────────────────────────────────────────────────────────

function ReportTab({ data, ctx, aiInsight }) {
  const { task, metrics, executions, httpStatus, requestedRegion } = ctx;
  const graded = gradePerformance(withMedianTtfb(metrics, executions), httpStatus);
  const verdict = buildVerdict({
    metrics, httpStatus, grade: graded.grade,
    conclusion: data?.performanceAnalysis?.conclusion,
    region: ctx.locationLabel,
    taskStatus: task.status,
  });
  const tiles = buildKpiTiles({ metrics, httpStatus, executions });
  const findings = buildPerformanceFindings({ metrics, httpStatus, executions, performanceAnalysis: data?.performanceAnalysis });
  const executedAt = fmtDateTime(data?.timeline?.executionCompletedAt || data?.result?.completedAt);
  const recorded = Number.isInteger(metrics.recordedExecutions) ? metrics.recordedExecutions : 0;
  const chips = [
    `Tested from ${ctx.testedFrom}`,
    executedAt ? `Executed ${executedAt}` : null,
    recorded > 0 ? `${recorded} ${recorded === 1 ? "request" : "requests"}` : null,
  ].filter(Boolean);

  return (
    <div className="ns-pr-tab">
      <ResultVerdict
        tone={verdict.tone}
        headline={verdict.headline}
        explanation={verdict.explanation}
        score={{ value: graded.grade, label: "Grade", tone: verdict.tone }}
      >
        <ul className="ns-pr-chips" aria-label="Test context">
          {chips.map((chip) => <li key={chip}>{chip}</li>)}
        </ul>
        <details className="ns-pr-grade-rules">
          <summary><Info size={12} aria-hidden="true" /> How the grade works</summary>
          <ul>{GRADE_RULES.map((rule) => <li key={rule}>{rule}</li>)}</ul>
        </details>
      </ResultVerdict>

      <div className="ns-pr-kpis" role="list" aria-label="Key results">
        {tiles.map((tile) => (
          <div key={tile.key} className="ns-pr-kpi" role="listitem">
            <span className="ns-pr-kpi-label">{tile.label}</span>
            <strong className="ns-pr-kpi-value" style={tile.tone !== "neutral" ? { color: toneColor(tile.tone) } : undefined}>{tile.value}</strong>
            <span className="ns-pr-kpi-sub">{tile.sub}</span>
          </div>
        ))}
      </div>

      <div className="ns-pr-columns">
        <section className="ns-pr-card" aria-label="What went wrong and how to fix it">
          <h3 className="ns-pr-h3">What went wrong and how to fix it</h3>
          {findings.length === 0 ? (
            <p className="ns-pr-ok" style={{ color: toneColor("good") }}>
              <CheckCircle2 size={16} aria-hidden="true" /> No problems found
            </p>
          ) : (
            <ol className="ns-pr-findings">
              {findings.map((f) => (
                <li key={f.cause} className="ns-pr-finding">
                  <span className="ns-pr-sev" style={toneStyle(SEVERITY_TONE[f.severity], 14)}>{f.severity}</span>
                  <div>
                    <p className="ns-pr-finding-title">{f.title}</p>
                    {f.observed && <p className="ns-pr-finding-line"><strong>We observed:</strong> {f.observed}</p>}
                    {f.fix && <p className="ns-pr-finding-line"><strong>Fix:</strong> {f.fix}</p>}
                  </div>
                </li>
              ))}
            </ol>
          )}
          <div className="ns-pr-actions">
            <Link className="ps-btn-dark" to={submitLink(task, requestedRegion)}>Run again</Link>
            <Link className="ps-btn-dark" to={submitLink(task, null, "&multiRegion=1")}>Compare regions</Link>
            <Link className="ps-btn-dark" to={`/client/uptime-monitors/new?targetUrl=${encodeURIComponent(task.targetUrl || "")}${requestedRegion ? `&targetRegion=${encodeURIComponent(requestedRegion)}` : ""}`}>Monitor uptime</Link>
          </div>
        </section>
        <aside className="ns-pr-card ns-pr-ai" aria-label="AI summary">
          {aiInsight}
        </aside>
      </div>
    </div>
  );
}

// ── Measurements tab ───────────────────────────────────────────────────────────

function Placeholder({ title, text, action }) {
  return (
    <div className="ns-pr-placeholder">
      <p className="ns-pr-placeholder-title">{title}</p>
      <p className="ns-pr-muted">{text}</p>
      {action}
    </div>
  );
}

function MeasurementsTab({ data, ctx }) {
  const { task, metrics, executions, requestedRegion } = ctx;
  const { timings, measuredCount, rawTtfbMeasured } = derivePerformanceTimings(metrics);
  const latencyMeasured = isMeasured(metrics.averageLatencyMs);
  const stats = buildLatencyStats(metrics);
  const regions = buildRegionComparison(data?.groupComparison);

  return (
    <div className="ns-pr-tab">
      <section className="ns-pr-section" aria-label="Where the time went">
        {measuredCount >= 2 ? (
          <TimingBreakdownBar timings={timings} title="Where the time went" />
        ) : (
          <>
            <h3 className="ns-pr-h3">Where the time went</h3>
            <p className="ns-pr-muted">
              {rawTtfbMeasured && latencyMeasured
                ? "Only total time and TTFB were measured on this run."
                : latencyMeasured
                  ? "Only total time was measured on this run."
                  : "No request timing was measured on this run."}
            </p>
          </>
        )}
      </section>

      <section className="ns-pr-section" aria-label="Requests">
        <h3 className="ns-pr-h3">Requests</h3>
        {executions.length === 0 ? (
          <p className="ns-pr-muted">No individual requests were recorded.</p>
        ) : (
          <div className="ev-table-scroll">
            <table className="ev-table ns-pr-requests">
              <thead><tr><th>#</th><th>Result</th><th>HTTP</th><th>Total</th><th>TTFB</th><th>Body size</th><th>Time</th></tr></thead>
              <tbody>
                {executions.map((row, index) => {
                  const failed = row.success === false;
                  return (
                    <tr key={index} className={failed ? "is-failed" : undefined}>
                      <td>{row.execution ?? index + 1}</td>
                      <td>
                        <span className="ns-pr-pill" style={toneStyle(row.success === true ? "good" : failed ? "bad" : "neutral", 14)}>
                          {row.success === true ? "OK" : failed ? "Failed" : "Unknown"}
                        </span>
                        {failed && row.failureCategory && <span className="ns-pr-fail-reason">{describeFailureCategory(row.failureCategory).row}</span>}
                      </td>
                      <td>{isMeasured(row.statusCode) && row.statusCode > 0 ? row.statusCode : "No response"}</td>
                      <td>{formatMs(row.latencyMs)}</td>
                      <td>{formatMs(row.ttfbMs)}</td>
                      <td>{fmtBytes(row.responseSizeBytes)}</td>
                      <td>{fmtTime(row.completedAt || row.startedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="ns-pr-section" aria-label="Response time trend">
        <h3 className="ns-pr-h3">Response time trend</h3>
        {stats.show ? (
          <>
            <dl className="ns-pr-stats">
              {stats.stats.map((s) => (
                <div key={s.key}><dt>{s.label}</dt><dd>{s.value}</dd>{s.sub && <small>{s.sub}</small>}</div>
              ))}
            </dl>
            <EvidenceChart rows={executions} />
          </>
        ) : (
          <Placeholder
            title="Not enough requests for a trend"
            text={`${stats.reason} A trend, p50 and consistency need at least 2 requests; p95 and p99 need 5.`}
            action={<Link className="ps-btn-dark" to={submitLink(task, requestedRegion, "&executionLimit=5")}>Run 5 requests</Link>}
          />
        )}
      </section>

      <section className="ns-pr-section" aria-label="Region comparison">
        <h3 className="ns-pr-h3">Region comparison</h3>
        {regions ? (
          <div className="ns-pr-regions" role="img" aria-label={`Average response time by region: ${regions.rows.map((r) => `${r.displayRegion} ${r.latencyLabel}`).join(", ")}`}>
            {regions.rows.map((row) => {
              const current = String(row.taskId) === String(task._id);
              const fill = row.isFastest ? toneColor("good") : row.isSlowest ? toneColor("bad") : "color-mix(in srgb, var(--ps-text-secondary) 45%, transparent)";
              return (
                <div key={row.taskId} className={`ns-pr-region${current ? " is-current" : ""}`}>
                  <span className="ns-pr-region-name">
                    {current ? row.displayRegion : <Link to={`/client/tasks/${row.taskId}`}>{row.displayRegion}</Link>}
                    {current && <em> (this test)</em>}
                  </span>
                  <span className="ns-pr-region-track">
                    {row.barPercent !== null && <span style={{ width: `${Math.max(row.barPercent, 1.5)}%`, background: fill }} />}
                  </span>
                  <span className="ns-pr-region-value">
                    {row.latencyLabel}
                    {row.isFastest && <em style={{ color: toneColor("good") }}> fastest</em>}
                    {row.isSlowest && <em style={{ color: toneColor("bad") }}> slowest</em>}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <Placeholder
            title="Only one region was tested"
            text="Run the same test from several countries to see which visitors get the slowest response."
            action={<Link className="ps-btn-dark" to={submitLink(task, null, "&multiRegion=1")}>Compare regions</Link>}
          />
        )}
      </section>
    </div>
  );
}

// ── Evidence tab ───────────────────────────────────────────────────────────────

function EvidenceTab({ data, ctx }) {
  const { task, evidence, executions, requestedRegion, exitCountry, exitCountryCode, device, executionSource } = ctx;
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
    ["Device", device],
    ["Submitted", fmtDateTime(timeline.taskCreatedAt || task.createdAt) || "Not recorded"],
    ["Completed", fmtDateTime(timeline.executionCompletedAt) || "Not completed"],
  ];

  return (
    <div className="ns-pr-tab">
      <section className="ns-pr-section" aria-label="Where and how this was measured">
        <h3 className="ns-pr-h3">Where and how this was measured</h3>
        <dl className="ns-pr-kv">
          {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          <div>
            <dt>Task ID</dt>
            <dd>
              <code>{task._id}</code>{" "}
              <button type="button" className="ns-pr-icon-btn" onClick={copyId} aria-label="Copy task ID">
                {copied ? <Check size={13} color="var(--ps-emerald)" /> : <Copy size={13} />}
              </button>
            </dd>
          </div>
        </dl>
      </section>

      <section className="ns-pr-section" aria-label="Cost">
        <div className="ns-pr-section-head">
          <h3 className="ns-pr-h3">Cost</h3>
          <Link to="/client/wallet" className="ns-pr-link">View wallet</Link>
        </div>
        {!charge ? (
          <p className="ns-pr-muted">Billing details are visible to the account that ran this test.</p>
        ) : charge.source === "ledger" ? (
          <dl className="ns-pr-kv">
            <div><dt>Charged for this test</dt><dd>{fmtCredits(charge.charged)}</dd></div>
            {charge.refunded > 0 && <div><dt>Refunded</dt><dd>{fmtCredits(charge.refunded)}</dd></div>}
            {charge.refunded > 0 && <div><dt>Net cost</dt><dd>{fmtCredits(charge.net)}</dd></div>}
          </dl>
        ) : (
          <dl className="ns-pr-kv">
            <div><dt>Estimated cost</dt><dd>{charge.net === null ? "Not available" : `${fmtCredits(charge.net)} (not charged yet)`}</dd></div>
          </dl>
        )}
      </section>

      <section className="ns-pr-section" aria-label="Method and limits">
        <h3 className="ns-pr-h3">Method and limits</h3>
        <ul className="ns-pr-checks">
          <li style={toneStyle("good")}>
            <CheckCircle2 size={14} aria-hidden="true" />
            {executionSource === "node"
              ? `Real HTTP requests sent from an Android device${requestedRegion ? ` in the requested country (${requestedRegion})` : ""}.`
              : executionSource === "cloud"
                ? "Real HTTP requests sent from a NetShare Cloud server."
                : "Real HTTP requests sent from an external measurement probe."}
          </li>
          {executionSource === "node" && (
            <li style={toneStyle(exitCountry ? "good" : "neutral")}>
              {exitCountry ? <CheckCircle2 size={14} aria-hidden="true" /> : <Info size={14} aria-hidden="true" />}
              {exitCountry ? `The network exit country was verified as ${exitCountry}.` : "The network exit country was not verified for this run."}
            </li>
          )}
        </ul>
        <p className="ns-pr-muted">This measures server and network response, not browser rendering or Core Web Vitals.</p>
      </section>

      <details className="ns-pr-raw">
        <summary>Raw execution records and diagnostics</summary>
        <div className="ns-pr-raw-body">
          {executions.length > 0
            ? <JsonStructuredViewer title="Execution records" data={executions} advancedLabel="Raw JSON" />
            : <p className="ns-pr-muted">No execution records were stored.</p>}
          <div>
            <h4 className="ns-pr-h4">Network interface counters</h4>
            {counters.length
              ? <dl className="ns-pr-kv">{counters.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{Number(v).toLocaleString()}</dd></div>)}</dl>
              : <p className="ns-pr-muted">Not measured on this run.</p>}
          </div>
          <div>
            <h4 className="ns-pr-h4">State history</h4>
            {stateHistory.length ? (
              <ol className="ns-pr-history">
                {stateHistory.map((step, idx) => (
                  <li key={idx}>
                    <span>{step.from || "start"} → <strong>{step.to}</strong>{step.reason ? ` · ${String(step.reason).replace(/_/g, " ")}` : ""}</span>
                    <time>{fmtTime(step.timestamp)}</time>
                  </li>
                ))}
              </ol>
            ) : <p className="ns-pr-muted">No state transitions were recorded.</p>}
          </div>
        </div>
      </details>
    </div>
  );
}

export default function PerformanceTaskReport({ activeTab = "report", data, aiInsight = null }) {
  const ctx = derivePerformanceContext(data);
  if (activeTab === "measurements") return <MeasurementsTab data={data} ctx={ctx} />;
  if (activeTab === "evidence") return <EvidenceTab data={data} ctx={ctx} />;
  return <ReportTab data={data} ctx={ctx} aiInsight={aiInsight} />;
}
