import { useMemo, useState } from "react";
import { Download, RefreshCcw } from "lucide-react";
import ServiceResultShell from "../../components/client/ServiceResultShell";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import ResultVerdict from "../../components/client/results/ResultVerdict";
import IssueList from "../../components/client/results/IssueList";
import CheckList from "../../components/client/results/CheckList";
import EvidenceDetails from "../../components/client/results/EvidenceDetails";
import { clientBillingRows } from "../../components/client/results/helpers";
import { downloadCsv, downloadJson } from "./monitorExport";
import {
  CHECK_FILTERS,
  countChecksByOutcome,
  filterAccessibilityChecks,
  formatAccessibilityDate,
  formatTestingMethod,
  normalizeAccessibilityReport,
} from "./accessibilityView.js";
import {
  buildAccessibilityVerdict,
  lookupAccessibilityRule,
  mapFindingToIssue,
} from "./accessibilityRules.js";
import "./reports/AccessibilityReport.css";

const A11Y_TABS = [
  { id: "report", label: "Report" },
  { id: "structure", label: "Page structure" },
  { id: "evidence", label: "Evidence" },
];

export default function AccessibilityResultView({
  task,
  result,
  evidence,
  report: rawReport,
  cachedInsight = null,
  regionAttribution = {},
  timeline = null,
  billing = null,
  onDownloadReport,
  onReload,
}) {
  const [activeTab, setActiveTab] = useState("report");
  const [checkFilter, setCheckFilter] = useState("all");

  const report = useMemo(
    () => normalizeAccessibilityReport(rawReport, task, result, evidence),
    [rawReport, task, result, evidence]
  );

  const ov = report.overview || {};
  const counts = ov.counts || {};
  const ev = report.evidence || {};
  const isCompleted = ["completed", "settled"].includes(task?.status);
  const isFailed = task?.status === "failed" || result?.success === false;
  const taskId = String(task?._id || "");

  const verdict = useMemo(
    () => buildAccessibilityVerdict({ checks: report.checks, findings: report.findings, isCompleted, isFailed }),
    [report.checks, report.findings, isCompleted, isFailed]
  );

  const issues = useMemo(
    () => (report.findings || []).map(mapFindingToIssue),
    [report.findings]
  );

  const passedCheckItems = useMemo(
    () => (report.positiveChecks || []).map((c) => {
      const rule = lookupAccessibilityRule(c.ruleId);
      return {
        id: c.ruleId,
        label: c.title,
        status: "pass",
        detail: c.explanation || undefined,
        reference: rule?.wcag || c.guideline || undefined,
      };
    }),
    [report.positiveChecks]
  );

  const filterCounts = useMemo(() => countChecksByOutcome(report.checks), [report.checks]);
  const visibleChecks = useMemo(
    () => filterAccessibilityChecks(report.checks, checkFilter).map((c) => {
      const rule = lookupAccessibilityRule(c.ruleId);
      const status = c.outcome === "passed" ? "pass" : c.outcome === "failed" ? "fail" : c.outcome === "needs_review" ? "warn" : "unknown";
      return {
        id: c.ruleId,
        label: c.title,
        status,
        detail: c.explanation || undefined,
        recommendation: status !== "pass" ? (c.remediation?.codeExample || rule?.fix || undefined) : undefined,
        reference: rule?.wcag || c.guideline || undefined,
      };
    }),
    [report.checks, checkFilter]
  );

  const displayRegion =
    regionAttribution.verifiedExitRegion ||
    regionAttribution.assignedNodeRegion ||
    regionAttribution.requestedRegion ||
    task?.targetRegion ||
    "Not verified";

  const imagesText = counts.inspectedImages != null
    ? `${counts.missingAltImages ?? 0} / ${counts.inspectedImages}`
    : "Not measured";

  const handleExportIssuesCsv = () => {
    downloadCsv(
      `netshare-a11y-issues-${taskId || "report"}.csv`,
      ["Rule ID", "Severity", "Title", "Tags", "Observed", "Fix"],
      issues.map((i) => [i.id, i.severity, i.title, (i.tags || []).join(" | "), i.observed || "", i.fix || ""])
    );
  };

  const billingRows = clientBillingRows(billing?.transactions, { clientUserId: task?.clientId?._id ?? task?.clientId });
  const btnStyle = { height: 32, fontSize: 12 };

  const headerActions = (
    <ServiceResultActionsBar
      compact
      serviceType="ACCESSIBILITY_TESTING"
      targetId={taskId}
      title={`Accessibility report: ${task?.targetUrl || ""}`}
      objective={`Remediate accessibility findings for ${task?.targetUrl || ""}`}
      askAiPrompt={`Explain the priority accessibility fixes for ${task?.targetUrl || ""} based on the verified checks and coverage limits.`}
      existingProjectId={task?.intelligenceProjectId || null}
      leadingActions={
        <>
          {!isCompleted && !isFailed && onReload && (
            <button type="button" onClick={onReload} className="ps-btn-dark" style={btnStyle}>
              <RefreshCcw size={13} /> Refresh
            </button>
          )}
          {isCompleted && typeof onDownloadReport === "function" && (
            <button type="button" onClick={() => onDownloadReport("pdf")} className="ps-btn-white ps-no-print" style={btnStyle}>
              <Download size={13} /> Download PDF
            </button>
          )}
          <button type="button" onClick={handleExportIssuesCsv} className="ps-btn-dark ps-no-print" style={btnStyle} disabled={issues.length === 0}>
            Issues CSV
          </button>
        </>
      }
      moreExports={isCompleted && typeof onDownloadReport === "function" ? [
        { id: "html", label: "HTML report", onClick: () => onDownloadReport("html") },
        { id: "md", label: "Markdown (.md)", onClick: () => onDownloadReport("md") },
      ] : []}
      onExport={() => downloadJson(`netshare-a11y-${taskId || "report"}.json`, { task, result, report, evidence })}
    />
  );

  const a11ySummary = evidence?.accessibilitySummary || {};

  return (
    <ServiceResultShell
      backTo="/client/tasks"
      backLabel="My Tasks"
      serviceTitle="Accessibility Testing"
      reportTitle="Accessibility report"
      targetTitle={task?.targetUrl}
      targetUrl={task?.targetUrl}
      statusLabel={isCompleted ? "Scan completed" : isFailed ? "Scan failed" : "Scanning"}
      statusTone={isCompleted ? verdict.tone : isFailed ? "bad" : "warn"}
      lastExecutedAt={formatAccessibilityDate(ov.completedAt || result?.completedAt || task?.createdAt)}
      region={displayRegion}
      regionLabel={regionAttribution.verifiedExitRegion ? "Verified exit" : "Target region"}
      sourceSummary={formatTestingMethod(ov.testingMethod)}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      tabs={A11Y_TABS}
      headerActions={headerActions}
      footnote="Static HTML checks only. JavaScript rendering, visual colour contrast, and screen-reader behaviour aren't tested; passing is not proof of WCAG conformance."
    >
      {activeTab === "report" && (
        <div className="rp-a11y-stack">
          <ResultVerdict
            tone={verdict.tone}
            headline={verdict.headline}
            explanation={verdict.explanation}
            score={verdict.passPct !== null ? { value: verdict.passPct, label: "passed", tone: verdict.tone } : null}
            chips={[
              formatTestingMethod(ov.testingMethod),
              displayRegion !== "Not verified" ? `from ${displayRegion}` : null,
              formatAccessibilityDate(ov.completedAt || result?.completedAt || task?.createdAt),
            ].filter(Boolean)}
          />

          <div className="rp-a11y-counts" role="list" aria-label="Accessibility counts">
            <div className="rp-a11y-count" role="listitem">
              <b className={(counts.failedChecks ?? 0) > 0 ? "is-bad" : ""}>{counts.failedChecks ?? 0}</b>
              <span>Errors</span>
            </div>
            <div className="rp-a11y-count" role="listitem">
              <b className={(counts.needsReviewChecks ?? 0) > 0 ? "is-warn" : ""}>{counts.needsReviewChecks ?? 0}</b>
              <span>Alerts</span>
            </div>
            <div className="rp-a11y-count" role="listitem">
              <b className="is-good">{counts.passedChecks ?? 0}</b>
              <span>Passed checks</span>
            </div>
            <div className="rp-a11y-count" role="listitem">
              <b>{imagesText}</b>
              <span>Images missing alt</span>
            </div>
          </div>

          <div className="rp-a11y-two">
            <section className="rp-a11y-card" aria-label="Problems by severity">
              <IssueList
                title="Problems, by severity"
                issues={issues}
                emptyText={isCompleted ? "No accessibility problems found in evaluated checks." : ov.summaryDescription}
              />
            </section>

            <div style={{ display: "grid", gap: 16 }}>
              <section className="rp-a11y-card" aria-label="Passed checks">
                <CheckList
                  title={`Passed (${passedCheckItems.length})`}
                  checks={passedCheckItems}
                  emptyText="No checks passed yet."
                />
              </section>

              <section className="rp-a11y-card" aria-label="What this test covers">
                <h3 className="rp-a11y-card-title">What this test covers</h3>
                <p className="rp-a11y-muted">
                  Static HTML checks run from a real node. It doesn&apos;t execute JavaScript, measure visual colour contrast, or test with a screen reader. Passing isn&apos;t proof of WCAG conformance.
                </p>
              </section>

              <section className="rp-a11y-card" aria-label="AI summary">
                <ServiceAiInsightCard
                  compact
                  title="AI summary"
                  serviceType="ACCESSIBILITY_TESTING"
                  targetId={taskId}
                  targetLabel={task?.targetUrl}
                  initialInsight={cachedInsight}
                  enabled={isCompleted}
                  disabledMessage="AI accessibility insights require completed execution output."
                />
              </section>
            </div>
          </div>
        </div>
      )}

      {activeTab === "structure" && (
        <div className="rp-a11y-stack">
          <div className="rp-a11y-counts">
            <div className="rp-a11y-count"><b>{a11ySummary.navCount ?? 0}</b><span>Navigation landmarks</span></div>
            <div className="rp-a11y-count"><b>{counts.headingCount ?? 0}</b><span>Headings</span></div>
            <div className="rp-a11y-count"><b>{counts.inspectedImages ?? 0}</b><span>Images inspected</span></div>
            <div className="rp-a11y-count"><b>{counts.inspectedControls ?? 0}</b><span>Form controls</span></div>
          </div>

          <section className="rp-a11y-card" aria-label="All accessibility checks">
            <div className="rp-a11y-filters" role="group" aria-label="Filter checks">
              {CHECK_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={checkFilter === f.id ? "ps-btn-white" : "ps-btn-dark"}
                  style={btnStyle}
                  onClick={() => setCheckFilter(f.id)}
                >
                  {f.label} ({filterCounts[f.id] ?? 0})
                </button>
              ))}
            </div>
            <CheckList title="All checks" checks={visibleChecks} emptyText="No checks match this filter." />
          </section>
        </div>
      )}

      {activeTab === "evidence" && (
        <div className="rp-a11y-stack">
          <div className="rp-a11y-two">
            <section className="rp-a11y-card" aria-label="Provenance">
              <h3 className="rp-a11y-card-title">Where and how this was checked</h3>
              <dl className="rp-a11y-dl">
                <dt>Target URL</dt><dd>{task?.targetUrl || "Not recorded"}</dd>
                <dt>Exit region</dt><dd>{displayRegion}</dd>
                <dt>HTTP status</dt><dd>{ev.httpStatus ?? result?.statusCode ?? "Not measured"}</dd>
                <dt>Captured bytes</dt><dd>{ev.capturedBytes != null ? ev.capturedBytes.toLocaleString() : "Not measured"}</dd>
                <dt>Parser</dt><dd>{ev.parser || "cheerio"}</dd>
                <dt>HTML truncated</dt><dd>{ev.htmlTruncated ? "Yes" : "No"}</dd>
              </dl>
            </section>

            <section className="rp-a11y-card" aria-label="Cost">
              <h3 className="rp-a11y-card-title">Cost</h3>
              <dl className="rp-a11y-dl">
                <dt>Task cost</dt><dd>{billing?.estimatedCost ?? task?.estimatedCost ?? 0} credits</dd>
                {billingRows.map((tx, idx) => (
                  <div key={tx._id ?? idx} style={{ display: "contents" }}>
                    <dt>{tx.description}</dt>
                    <dd style={{ color: tx.type === "credit" ? "var(--ps-emerald)" : "var(--ps-accent-rose)" }}>
                      {tx.type === "credit" ? "+" : "-"}{tx.amount} credits
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>

          <EvidenceDetails
            title="Raw accessibility report & HTML excerpt (JSON)"
            dataTitle="Accessibility report payload"
            data={{ report, evidence: { ...ev, sourceHtmlExcerpt: ev.sourceHtmlExcerpt || null }, timeline }}
            methodNotes={["Static HTML inspection only — no JavaScript execution, colour contrast, or screen reader testing."]}
          />
        </div>
      )}
    </ServiceResultShell>
  );
}
