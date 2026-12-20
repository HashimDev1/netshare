import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Globe,
  HelpCircle,
  RefreshCcw,
  ShieldAlert,
} from "lucide-react";
import {
  CHECK_FILTERS,
  OUTCOME_META,
  countChecksByOutcome,
  filterAccessibilityChecks,
  formatAccessibilityDate,
  formatDisplayUrl,
  formatTestingMethod,
  normalizeAccessibilityReport,
} from "./accessibilityView.js";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import { SeverityPillStrip } from "../../components/client/ResultVisuals";
import "./AccessibilityResultView.css";

const EXPORT_FORMATS = [
  { id: "pdf", label: "PDF Report" },
  { id: "html", label: "HTML Report" },
  { id: "md", label: "Markdown (.md)" },
  { id: "json", label: "Structured JSON" },
  { id: "csv", label: "CSV Summary" },
];

const renderOutcomeIcon = (outcome) => {
  if (outcome === "failed") {
    return <AlertCircle size={16} style={{ color: "var(--ps-accent-rose, #f43f5e)", flexShrink: 0 }} />;
  }
  if (outcome === "needs_review") {
    return <AlertTriangle size={16} style={{ color: "var(--ps-amber, #f59e0b)", flexShrink: 0 }} />;
  }
  if (outcome === "passed") {
    return <CheckCircle2 size={16} style={{ color: "var(--ps-emerald, #10b981)", flexShrink: 0 }} />;
  }
  return <HelpCircle size={16} style={{ color: "var(--ps-text-muted, #94a3b8)", flexShrink: 0 }} />;
};

export default function AccessibilityResultView({
  task,
  result,
  evidence,
  report: rawReport,
  history = null,
  cachedInsight = null,
  regionAttribution = {},
  timeline = null,
  billing = null,
  onDownloadReport,
  onReload,
}) {
  const [activeTab, setActiveTab] = useState("overview");
  const [checkFilter, setCheckFilter] = useState("all");
  const [exportOpen, setExportOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedHtml, setCopiedHtml] = useState(false);

  const report = useMemo(
    () => normalizeAccessibilityReport(rawReport, task, result, evidence),
    [rawReport, task, result, evidence]
  );

  const ov = report.overview || {};
  const counts = ov.counts || {};
  const coverage = report.coverage || {};
  const ev = report.evidence || {};
  const filterCounts = useMemo(() => countChecksByOutcome(report.checks), [report.checks]);
  const visibleChecks = useMemo(
    () => filterAccessibilityChecks(report.checks, checkFilter),
    [report.checks, checkFilter]
  );

  const isCompleted = ["completed", "settled"].includes(task?.status);
  const isFailed = task?.status === "failed" || result?.success === false;
  const statusTone = isCompleted ? "good" : isFailed ? "bad" : "warn";
  const statusText = isCompleted
    ? "Scan completed"
    : isFailed
      ? "Scan failed"
      : task?.status === "assigned" || task?.status === "running"
        ? "Running scan"
        : "Queued";

  const displayRegion =
    regionAttribution.verifiedExitRegion ||
    regionAttribution.assignedNodeRegion ||
    regionAttribution.requestedRegion ||
    task?.targetRegion ||
    "Unknown region";

  const issuesAttentionCount =
    (counts.failedChecks ?? 0) + (counts.needsReviewChecks ?? 0);

  const severityBreakdown = useMemo(() => {
    let critical = 0;
    let serious = 0;
    let moderate = 0;
    let minor = 0;
    let review = 0;
    for (const f of report.findings || []) {
      if (f.outcome === "needs_review") {
        review += 1;
        continue;
      }
      const imp = String(f.impact || "").toLowerCase();
      if (imp === "critical") critical += 1;
      else if (imp === "serious") serious += 1;
      else if (imp === "moderate") moderate += 1;
      else minor += 1;
    }
    return [
      { key: "critical", label: "Critical", count: critical, tone: critical > 0 ? "bad" : "neutral" },
      { key: "serious", label: "Serious", count: serious, tone: serious > 0 ? "bad" : "neutral" },
      { key: "moderate", label: "Moderate", count: moderate, tone: moderate > 0 ? "warn" : "neutral" },
      { key: "minor", label: "Minor", count: minor, tone: minor > 0 ? "warn" : "neutral" },
      { key: "needs_review", label: "Needs Review", count: review, tone: review > 0 ? "warn" : "neutral" },
      { key: "passed", label: "Passed", count: counts.passedChecks ?? 0, tone: "good" },
    ];
  }, [report.findings, counts.passedChecks]);

  const taskId = String(task?._id || "");
  const rerunUrl = `/client/submit-task?targetUrl=${encodeURIComponent(
    task?.targetUrl || ""
  )}&serviceType=accessibility_testing&targetRegion=${encodeURIComponent(
    regionAttribution.requestedRegion || task?.targetRegion || ""
  )}`;
  const browserAuditUrl = `/client/submit-task?targetUrl=${encodeURIComponent(
    task?.targetUrl || ""
  )}&serviceType=BROWSER_PAGE_INSPECT&runAccessibilityAudit=1&targetRegion=${encodeURIComponent(
    regionAttribution.requestedRegion || task?.targetRegion || ""
  )}`;

  const handleCopyId = async () => {
    if (!taskId || !navigator?.clipboard?.writeText) return;
    await navigator.clipboard.writeText(taskId);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1800);
  };

  const handleCopyHtmlExcerpt = async () => {
    if (!ev.sourceHtmlExcerpt || !navigator?.clipboard?.writeText) return;
    await navigator.clipboard.writeText(ev.sourceHtmlExcerpt);
    setCopiedHtml(true);
    setTimeout(() => setCopiedHtml(false), 1800);
  };

  return (
    <div className="ns-a11y-wrap">
      <div className="ns-a11y-topbar">
        <nav className="ns-a11y-breadcrumb" aria-label="Breadcrumb">
          <Link to="/client/tasks">My Tasks</Link>
          <ChevronRight size={13} />
          <span>Accessibility Testing</span>
        </nav>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className={`ns-a11y-status ${statusTone}`}>
            {isCompleted ? <Check size={14} /> : isFailed ? <ShieldAlert size={14} /> : null}
            <span>{statusText}</span>
          </span>
          {!isCompleted && !isFailed && onReload && (
            <button type="button" onClick={onReload} className="ps-btn-dark" style={{ height: 30, fontSize: 12 }}>
              <RefreshCcw size={12} /> Refresh
            </button>
          )}
        </div>
      </div>

      <h1 className="ns-a11y-title">Website accessibility report</h1>

      {task?.targetUrl && (
        <a
          className="ns-a11y-url-line"
          href={task.targetUrl}
          target="_blank"
          rel="noreferrer"
        >
          <span>{formatDisplayUrl(task.targetUrl)}</span>
          <ExternalLink size={12} />
        </a>
      )}
      <p className="ns-a11y-meta-line">
        {formatAccessibilityDate(ov.completedAt || result?.completedAt || task?.createdAt)}
        {" · "}
        {displayRegion}
        {" · "}
        {formatTestingMethod(ov.testingMethod)}
      </p>

      <div className="ns-a11y-tabs" role="tablist" aria-label="Accessibility report sections">
        {[
          { id: "overview", label: "Overview" },
          { id: "all_checks", label: `All checks (${report.checks.length})` },
          { id: "evidence", label: "Evidence" },
          { id: "history", label: "History" },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`ns-a11y-tab ${activeTab === tab.id ? "is-active" : ""}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === "overview" && (
        <>
          <section className="ns-a11y-section" aria-label="Accessibility summary">
            <h2 className="ns-a11y-headline">{ov.headline}</h2>
            <p className="ns-a11y-lead">{ov.summaryDescription}</p>

            <SeverityPillStrip counts={severityBreakdown} />

            <div className="ns-a11y-kpis">
              <div className="ns-a11y-kpi">
                <span className="ns-a11y-kpi-label">Issues requiring attention</span>
                <strong
                  className={`ns-a11y-kpi-val ${
                    (counts.failedChecks ?? 0) > 0
                      ? "bad"
                      : (counts.needsReviewChecks ?? 0) > 0
                        ? "warn"
                        : "good"
                  }`}
                >
                  {issuesAttentionCount}
                </strong>
              </div>
              <div className="ns-a11y-kpi">
                <span className="ns-a11y-kpi-label">Checks passed</span>
                <strong className="ns-a11y-kpi-val">{counts.passedChecks ?? 0}</strong>
              </div>
              <div className="ns-a11y-kpi">
                <span className="ns-a11y-kpi-label">Images inspected</span>
                <strong className="ns-a11y-kpi-val">{counts.inspectedImages ?? 0}</strong>
              </div>
              <div className="ns-a11y-kpi">
                <span className="ns-a11y-kpi-label">Missing alt attributes</span>
                <strong
                  className={`ns-a11y-kpi-val ${
                    (counts.missingAltImages ?? 0) > 0 ? "bad" : "good"
                  }`}
                >
                  {counts.missingAltImages ?? 0}
                </strong>
              </div>
            </div>
          </section>

          <section className="ns-a11y-section" aria-label="Issues requiring attention">
            <h2 className="ns-a11y-h2">
              {report.findings.length > 0
                ? "Issues requiring attention"
                : "Issues requiring attention (none detected)"}
            </h2>
            {report.findings.length === 0 ? (
              <p className="ns-a11y-lead" style={{ marginBottom: 0 }}>
                {isCompleted
                  ? "No failed rules or manual-review warnings were triggered across the inspected checks."
                  : ov.summaryDescription}
              </p>
            ) : (
              <div className="ns-a11y-issue-list">
                {report.findings.map((item) => {
                  const outcomeInfo = OUTCOME_META[item.outcome] || OUTCOME_META.needs_review;
                  return (
                    <article key={item.ruleId} className="ns-a11y-issue">
                      <div className="ns-a11y-issue-head">
                        <div className="ns-a11y-issue-title">
                          {renderOutcomeIcon(item.outcome)}
                          <span>{item.title}</span>
                        </div>
                        <div className="ns-a11y-issue-tags">
                          <span className={`ns-a11y-pill ${outcomeInfo.tone}`}>
                            {outcomeInfo.label}
                          </span>
                          {item.impact && (
                            <span className="ns-a11y-pill">{item.impact}</span>
                          )}
                          {item.affectedCount > 0 && (
                            <span className="ns-a11y-pill">
                              {item.affectedCount} {item.affectedCount === 1 ? "instance" : "instances"}
                            </span>
                          )}
                        </div>
                      </div>

                      <p className="ns-a11y-issue-desc">{item.explanation}</p>

                      {(item.affectedUserGroups?.length > 0 || item.guideline) && (
                        <p className="ns-a11y-issue-meta">
                          {item.affectedUserGroups?.length > 0 && (
                            <>Affects: {item.affectedUserGroups.join(", ")}</>
                          )}
                          {item.affectedUserGroups?.length > 0 && item.guideline ? " · " : ""}
                          {item.guideline || ""}
                        </p>
                      )}

                      {item.elements?.[0]?.selector && (
                        <p className="ns-a11y-issue-meta" style={{ marginBottom: 8 }}>
                          Reported location: <code>{item.elements[0].selector}</code>
                        </p>
                      )}

                      {item.remediation?.codeExample && (
                        <div>
                          <span className="ns-a11y-fix-label">Suggested fix</span>
                          <pre className="ns-a11y-codeblock">
                            <code>{item.remediation.codeExample}</code>
                          </pre>
                          {item.remediation.summary && (
                            <p className="ns-a11y-issue-meta" style={{ marginTop: 6, marginBottom: 0 }}>
                              {item.remediation.summary}
                            </p>
                          )}
                        </div>
                      )}

                      {Array.isArray(item.elements) && item.elements.length > 0 && (
                        <details className="ns-a11y-elements-details">
                          <summary>
                            View {item.elements.length} recorded {item.elements.length === 1 ? "element" : "elements"}
                          </summary>
                          <ul className="ns-a11y-elements-list">
                            {item.elements.map((el, idx) => (
                              <li key={`${item.ruleId}-el-${idx}`}>
                                <strong>{el.selector || "Element"}</strong>
                                {el.detail ? ` — ${el.detail}` : ""}
                                {el.htmlSnippet && <code>{el.htmlSnippet}</code>}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {report.positiveChecks.length > 0 && (
            <section className="ns-a11y-section" aria-label="Checks with positive findings">
              <h2 className="ns-a11y-h2">Checks with positive findings</h2>
              <ul className="ns-a11y-positive-list">
                {report.positiveChecks.map((check) => (
                  <li key={check.ruleId} className="ns-a11y-positive-item">
                    <CheckCircle2
                      size={16}
                      style={{ color: "var(--ps-emerald, #10b981)", marginTop: 2, flexShrink: 0 }}
                    />
                    <div>
                      <span>{check.title}</span>
                      {check.explanation && (
                        <span className="ns-a11y-positive-detail">{check.explanation}</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="ns-a11y-section" aria-label="Testing coverage">
            <h2 className="ns-a11y-h2">Testing coverage</h2>
            <div className="ns-a11y-coverage-list">
              {[coverage.staticHtml, coverage.renderedBrowser, coverage.manualAndInteractive]
                .filter(Boolean)
                .map((row, idx) => (
                  <div key={idx} className="ns-a11y-coverage-row">
                    <div>
                      <span>{row.label}</span>
                      {row.detail && (
                        <span className="ns-a11y-positive-detail">{row.detail}</span>
                      )}
                    </div>
                    <span className={`ns-a11y-coverage-status ${row.status || "not_tested"}`}>
                      {row.status === "inspected"
                        ? "Inspected"
                        : row.status === "partial"
                          ? "Partial"
                          : "Not tested"}
                    </span>
                  </div>
                ))}
            </div>
            <p className="ns-a11y-disclaimer">
              This is a preliminary accessibility inspection, not a complete WCAG compliance audit. Reported issues require source verification.
            </p>
          </section>

          <section className="ns-a11y-section" aria-label="AI synthesis and report actions">
            <ServiceAiInsightCard
              serviceType="ACCESSIBILITY_TESTING"
              targetId={taskId}
              targetLabel={task?.targetUrl}
              initialInsight={cachedInsight}
              enabled={isCompleted}
              disabledMessage={
                isFailed
                  ? "AI accessibility insights require completed execution output."
                  : "AI accessibility insights will be generated once scan results arrive."
              }
            />

            <div className="ns-a11y-actions-row">
              {isCompleted && typeof onDownloadReport === "function" && (
                <div className="ns-a11y-export-wrap">
                  <button
                    type="button"
                    className="ps-btn-white"
                    onClick={() => setExportOpen((prev) => !prev)}
                  >
                    <Download size={14} /> Export report
                  </button>
                  {exportOpen &&
                    EXPORT_FORMATS.map((fmt) => (
                      <button
                        key={fmt.id}
                        type="button"
                        className="ps-btn-dark"
                        onClick={() => {
                          setExportOpen(false);
                          onDownloadReport(fmt.id);
                        }}
                      >
                        {fmt.label}
                      </button>
                    ))}
                </div>
              )}

              <Link to={rerunUrl} className="ps-btn-dark">
                <RefreshCcw size={14} /> Run again
              </Link>

              {ov.testingMethod !== "browser_axe_core" && (
                <Link to={browserAuditUrl} className="ps-btn-dark">
                  <Globe size={14} /> Inspect rendered contrast (Browser + axe-core)
                </Link>
              )}
            </div>

            {isCompleted && (
              <div style={{ marginTop: 16 }}>
                <ServiceResultActionsBar
                  serviceType="ACCESSIBILITY_TESTING"
                  targetId={taskId}
                  title={`Accessibility Testing: ${task?.targetUrl || ""}`}
                  objective={`Remediate accessibility findings for ${task?.targetUrl || ""}`}
                  askAiPrompt={`Explain the priority accessibility fixes for ${task?.targetUrl || ""} based on the verified checks and coverage limits.`}
                  executedAt={ov.completedAt || result?.completedAt}
                  region={displayRegion}
                  nodeEvidence={ev.parser || "Cheerio"}
                  existingProjectId={task?.intelligenceProjectId || null}
                  limitations={[]}
                />
              </div>
            )}

            <details className="ns-a11y-advanced-details">
              <summary>
                Advanced execution details · {task?.estimatedCost ?? 0} credits
              </summary>
              <div className="ns-a11y-kv-grid">
                <div>
                  <span className="ns-a11y-kv-label">Task ID</span>
                  <span className="ns-a11y-kv-val">
                    <code>{taskId}</code>{" "}
                    <button
                      type="button"
                      onClick={handleCopyId}
                      style={{
                        background: "none",
                        border: "none",
                        color: "var(--ps-text-muted)",
                        cursor: "pointer",
                        verticalAlign: "middle",
                      }}
                      title="Copy Task ID"
                    >
                      {copiedId ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </span>
                </div>
                <div>
                  <span className="ns-a11y-kv-label">HTTP Status &amp; Latency</span>
                  <span className="ns-a11y-kv-val">
                    {ev.httpStatus ?? result?.statusCode ?? "Not measured"} ·{" "}
                    {result?.latencyMs != null ? `${result.latencyMs} ms` : "Not measured"}
                  </span>
                </div>
                <div>
                  <span className="ns-a11y-kv-label">Bytes Transferred / Captured</span>
                  <span className="ns-a11y-kv-val">
                    {ov.totalResponseBytes ? `${ov.totalResponseBytes.toLocaleString()} bytes` : "Not measured"}
                    {ov.capturedBytes ? ` (${ov.capturedBytes.toLocaleString()} inspected)` : ""}
                  </span>
                </div>
                <div>
                  <span className="ns-a11y-kv-label">Region Attribution</span>
                  <span className="ns-a11y-kv-val">
                    Requested: {regionAttribution.requestedRegion || task?.targetRegion || "—"} / Exit:{" "}
                    {regionAttribution.verifiedExitRegion || "Unverified"}
                  </span>
                </div>
                <div>
                  <span className="ns-a11y-kv-label">Analysis Engine</span>
                  <span className="ns-a11y-kv-val">{ev.parser || "cheerio"}</span>
                </div>
                <div>
                  <span className="ns-a11y-kv-label">Node Connection</span>
                  <span className="ns-a11y-kv-val">
                    {regionAttribution.connectionClass || "Direct"} · {task?.assignedNodeId?.deviceName || "Node"}
                  </span>
                </div>
              </div>
            </details>
          </section>
        </>
      )}

      {activeTab === "all_checks" && (
        <section className="ns-a11y-section" aria-label="All accessibility checks">
          <div className="ns-a11y-filters" role="group" aria-label="Filter checks by outcome">
            {CHECK_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`ns-a11y-filter-btn ${checkFilter === f.id ? "is-active" : ""}`}
                onClick={() => setCheckFilter(f.id)}
              >
                {f.label} ({filterCounts[f.id] ?? 0})
              </button>
            ))}
          </div>

          {visibleChecks.length === 0 ? (
            <p className="ns-a11y-lead" style={{ marginBottom: 0 }}>
              No checks match the selected outcome filter.
            </p>
          ) : (
            <div className="ns-a11y-issue-list">
              {visibleChecks.map((check) => {
                const outcomeInfo = OUTCOME_META[check.outcome] || OUTCOME_META.not_tested;
                return (
                  <div key={check.ruleId} className="ns-a11y-issue">
                    <div className="ns-a11y-issue-head">
                      <div className="ns-a11y-issue-title">
                        {renderOutcomeIcon(check.outcome)}
                        <span>{check.title}</span>
                      </div>
                      <div className="ns-a11y-issue-tags">
                        <span className={`ns-a11y-pill ${outcomeInfo.tone}`}>{outcomeInfo.label}</span>
                        {check.guideline && <span className="ns-a11y-pill">{check.guideline}</span>}
                        {check.affectedCount > 0 && (
                          <span className="ns-a11y-pill">{check.affectedCount} affected</span>
                        )}
                      </div>
                    </div>
                    <p className="ns-a11y-issue-desc" style={{ marginBottom: check.codeEvidence ? 8 : 0 }}>
                      {check.explanation}
                    </p>
                    {check.codeEvidence && (
                      <pre className="ns-a11y-codeblock">
                        <code>{check.codeEvidence}</code>
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {activeTab === "evidence" && (
        <section className="ns-a11y-section" aria-label="Captured HTML evidence">
          <h2 className="ns-a11y-h2">Captured source evidence</h2>
          <p className="ns-a11y-lead">
            {ev.htmlTruncated
              ? `Response exceeded the static capture cap; the first ${(ev.capturedBytes || 0).toLocaleString()} bytes of ${(ev.totalResponseBytes || 0).toLocaleString()} total bytes were parsed.`
              : `Inspected ${(ev.capturedBytes || 0).toLocaleString()} HTML bytes using ${ev.parser || "Cheerio"}.`}
          </p>

          <div className="ns-a11y-kv-grid" style={{ marginBottom: 18 }}>
            <div>
              <span className="ns-a11y-kv-label">Content Type</span>
              <span className="ns-a11y-kv-val">{ev.contentType || "text/html"}</span>
            </div>
            <div>
              <span className="ns-a11y-kv-label">Controls / Links / Buttons</span>
              <span className="ns-a11y-kv-val">
                {counts.inspectedControls ?? 0} controls · {counts.totalLinks ?? 0} links · {counts.totalButtons ?? 0} buttons
              </span>
            </div>
            <div>
              <span className="ns-a11y-kv-label">Headings Inspected</span>
              <span className="ns-a11y-kv-val">{counts.headingCount ?? 0}</span>
            </div>
          </div>

          {ev.sourceHtmlExcerpt ? (
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <span className="ns-a11y-fix-label" style={{ margin: 0 }}>HTML excerpt (sanitized preview)</span>
                <button type="button" className="ps-btn-dark" onClick={handleCopyHtmlExcerpt} style={{ height: 32, fontSize: 12 }}>
                  {copiedHtml ? <Check size={12} /> : <Copy size={12} />}
                  {copiedHtml ? "Copied" : "Copy excerpt"}
                </button>
              </div>
              <pre className="ns-a11y-codeblock" style={{ maxHeight: 420 }}>
                <code>{ev.sourceHtmlExcerpt}</code>
              </pre>
            </div>
          ) : (
            <p className="ns-a11y-meta-line">No source HTML excerpt was retained for this scan.</p>
          )}
        </section>
      )}

      {activeTab === "history" && (
        <section className="ns-a11y-section" aria-label="Scan history and ledger">
          <h2 className="ns-a11y-h2">Comparison with prior scans</h2>
          {history ? (
            <div style={{ display: "grid", gap: 14, marginBottom: 24 }}>
              <p className="ns-a11y-lead" style={{ marginBottom: 0 }}>{history.scopeNote}</p>
              {history.comparable && (
                <div className="ns-a11y-kpis">
                  <div className="ns-a11y-kpi">
                    <span className="ns-a11y-kpi-label">Newly detected</span>
                    <strong className="ns-a11y-kpi-val bad">{history.newlyDetected?.length ?? 0}</strong>
                  </div>
                  <div className="ns-a11y-kpi">
                    <span className="ns-a11y-kpi-label">Persistent</span>
                    <strong className="ns-a11y-kpi-val warn">{history.persistent?.length ?? 0}</strong>
                  </div>
                  <div className="ns-a11y-kpi">
                    <span className="ns-a11y-kpi-label">Resolved</span>
                    <strong className="ns-a11y-kpi-val good">{history.resolved?.length ?? 0}</strong>
                  </div>
                </div>
              )}
              {Array.isArray(history.recentScans) && history.recentScans.length > 0 && (
                <ul className="ns-a11y-elements-list">
                  {history.recentScans.map((scan) => (
                    <li key={scan.taskId} style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                      <Link to={`/client/tasks/${scan.taskId}`} style={{ color: "var(--ps-cyan, #06b6d4)" }}>
                        {formatAccessibilityDate(scan.completedAt)} · {formatTestingMethod(scan.testingMethod)}
                      </Link>
                      <span style={{ color: "var(--ps-text-muted)" }}>
                        {scan.failedChecks} failed · {scan.needsReviewChecks} review
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <p className="ns-a11y-lead">No earlier accessibility scans were found for this URL on your account.</p>
          )}

          {Array.isArray(timeline?.stateHistory) && timeline.stateHistory.length > 0 && (
            <details className="ns-a11y-advanced-details" style={{ marginTop: 18 }}>
              <summary>Technical execution log ({timeline.stateHistory.length} steps)</summary>
              <ul className="ns-a11y-elements-list" style={{ marginTop: 10 }}>
                {timeline.stateHistory.map((step, idx) => (
                  <li key={idx} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span>
                      {step.from} → <strong>{step.to}</strong> {step.reason ? `(${step.reason})` : ""}
                    </span>
                    <span style={{ color: "var(--ps-text-muted)" }}>
                      {step.timestamp ? new Date(step.timestamp).toLocaleTimeString() : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {Array.isArray(billing?.transactions) && billing.transactions.length > 0 && (
            <div style={{ marginTop: 18 }}>
              <h3 className="ns-a11y-h2" style={{ fontSize: 15 }}>Billing &amp; ledger</h3>
              <ul className="ns-a11y-elements-list">
                {billing.transactions.map((tx) => (
                  <li key={tx._id} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span>{tx.description}</span>
                    <strong style={{ color: tx.type === "credit" ? "var(--ps-emerald)" : "var(--ps-accent-rose)" }}>
                      {tx.type === "credit" ? "+" : "-"}{tx.amount} credits
                    </strong>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
