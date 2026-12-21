/** Accessibility result: page outline with numbered pins, worst problem first, everything else in the Details drawer. */
import { useMemo, useState } from "react";
import { Download, RefreshCcw } from "lucide-react";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";
import ServiceResultActionsBar from "../../components/client/ServiceResultActionsBar";
import CheckList from "../../components/client/results/CheckList";
import { clientBillingRows } from "../../components/client/results/helpers";
import { toneStyle } from "../../components/client/results/tones";
import { BrowserFrame, DetailsButton, Seal, useDetailsDrawer } from "../../components/client/results/signature";
import { downloadCsv, downloadJson } from "./monitorExport";
import {
  CHECK_FILTERS,
  countChecksByOutcome,
  filterAccessibilityChecks,
  formatAccessibilityDate,
  formatTestingMethod,
  normalizeAccessibilityReport,
} from "./accessibilityView.js";
import { lookupAccessibilityRule, mapFindingToIssue } from "./accessibilityRules.js";
import SignatureReport from "./reports/signature/SignatureReport";
import { AREA_LABELS, buildAccessibilitySignature, rankFindings } from "./reports/signature/accessibilitySignature";
import { hostOf, runStatus } from "./reports/signature/text";
import { useTaskImage } from "./reports/signature/useTaskImage";
import "./reports/AccessibilityReport.css";

const SCOPE_NOTE = "Static HTML checks only. JavaScript rendering, visual colour contrast, and screen-reader behaviour aren't tested; passing is not proof of WCAG conformance.";
const CHECK_STATUS = { passed: "pass", failed: "fail", needs_review: "warn" };
// Rough height of an area on a screenshot. The footer is not on the first screen, so it gets no pin there.
const SCREENSHOT_TOP = { header: "4%", nav: "14%", main: "46%", form: "66%" };

/** Focus first: Safari does not focus a button on click, and the drawer returns focus to the focused element. */
const useOpenSection = () => {
  const { open } = useDetailsDrawer();
  return (section) => (event) => {
    event.currentTarget.focus();
    open(section);
  };
};

function Pins({ issues, area, style }) {
  const openSection = useOpenSection();
  const here = issues.filter((issue) => issue.area === area);
  if (!here.length) return null;
  return (
    <span className="rp-a11y-pins" style={style}>
      {here.map((issue) => (
        <button
          key={issue.id}
          type="button"
          className="rp-a11y-pin"
          style={toneStyle(issue.tone, 24)}
          data-details-opener=""
          aria-haspopup="dialog"
          aria-label={`Problem ${issue.number} in ${AREA_LABELS[area].toLowerCase()}: ${issue.title}`}
          onClick={openSection("issues")}
        >
          {issue.number}
        </button>
      ))}
    </span>
  );
}

function PageOutline({ issues, url }) {
  const area = (name, children = null) => (
    <div className={`rp-a11y-area is-${name}`}>
      <span>{AREA_LABELS[name]}</span>
      <Pins issues={issues} area={name} />
      {children}
    </div>
  );
  return (
    <figure className="ns-sig-frame">
      <div className="ns-sig-browser">
        <div className="ns-sig-browser-bar">
          <span aria-hidden="true"><i /><i /><i /></span>
          <p title={url}>{url}</p>
        </div>
        <div className="rp-a11y-outline">
          {area("header")}
          {area("nav")}
          {area("main", (
            <>
              <div className="rp-a11y-line" style={{ width: "85%" }} />
              <div className="rp-a11y-line" style={{ width: "60%" }} />
              {area("form")}
            </>
          ))}
          {area("footer")}
        </div>
      </div>
      <figcaption className="ns-sig-small">
        Screenshot not captured on this run, so this is a simplified outline.
        {issues.some((issue) => issue.area) && " Pins show roughly where each problem is."}
      </figcaption>
    </figure>
  );
}

function ScreenshotWithPins({ issues, url, src, loading }) {
  return (
    <div className="rp-a11y-shot">
      <BrowserFrame src={src} url={url} loading={loading} alt={`${hostOf(url)} when it was checked`} caption="Pins show roughly where each problem is" />
      {src && Object.entries(SCREENSHOT_TOP).map(([area, top]) => <Pins key={area} issues={issues} area={area} style={{ top }} />)}
    </div>
  );
}

function NumberedIssues({ issues }) {
  const openSection = useOpenSection();
  return (
    <ol className="rp-a11y-issues" aria-label="Most important problems">
      {issues.map((issue) => (
        <li key={issue.id}>
          <button type="button" style={toneStyle(issue.tone)} data-details-opener="" aria-haspopup="dialog" onClick={openSection("issues")}>
            <b aria-hidden="true">{issue.number}</b>
            <span>
              {issue.title}
              <small>{[issue.severityLabel, issue.wcag, issue.needsReview ? "please check by hand" : null].filter(Boolean).join(" · ")}</small>
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function FindingDetails({ findings, emptyText }) {
  if (!findings.length) return <p>{emptyText}</p>;
  return rankFindings(findings).map(({ finding, issue }, index) => (
    <article key={issue.id} className="rp-a11y-finding">
      <h4>{index + 1}. {issue.title}</h4>
      <p className="rp-a11y-muted">{[issue.severity.charAt(0).toUpperCase() + issue.severity.slice(1), ...issue.tags].join(" · ")}</p>
      {issue.observed && <p>{issue.observed}</p>}
      {issue.fix && <><p><strong>How to fix</strong></p><pre>{issue.fix}</pre></>}
      {finding.elements?.length > 0 && (
        <details className="ns-report-advanced">
          <summary>Elements ({finding.elements.length}{finding.affectedCount > finding.elements.length ? ` of ${finding.affectedCount}` : ""})</summary>
          <ul className="rp-a11y-elements">
            {finding.elements.map((element, position) => (
              <li key={position}>
                <code>{element.selector}</code>
                {element.detail && <div>{element.detail}</div>}
                {element.htmlSnippet && <pre>{element.htmlSnippet}</pre>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  ));
}

/** Every check with a filter, plus the page structure counts. */
function AllChecks({ checks, counts, navCount }) {
  const [filter, setFilter] = useState("all");
  const filterCounts = countChecksByOutcome(checks);
  const visible = filterAccessibilityChecks(checks, filter).map((check) => {
    const rule = lookupAccessibilityRule(check.ruleId);
    const status = CHECK_STATUS[check.outcome] || "unknown";
    return {
      id: check.ruleId,
      label: check.title,
      status,
      detail: check.explanation || undefined,
      recommendation: status !== "pass" ? (check.remediation?.codeExample || rule?.fix || undefined) : undefined,
      reference: rule?.wcag || check.guideline || undefined,
    };
  });
  const structure = [
    ["Navigation landmarks", navCount],
    ["Headings", counts.headingCount],
    ["Images inspected", counts.inspectedImages],
    ["Images missing alt", counts.inspectedImages != null ? counts.missingAltImages ?? 0 : null],
    ["Form controls", counts.inspectedControls],
  ].filter(([, value]) => value != null);
  return (
    <div className="rp-a11y-stack">
      {structure.length > 0 && (
        <div className="rp-a11y-counts">
          {structure.map(([label, value]) => <div key={label} className="rp-a11y-count"><b>{value}</b><span>{label}</span></div>)}
        </div>
      )}
      <div>
        <div className="rp-a11y-filters" role="group" aria-label="Filter checks">
          {CHECK_FILTERS.map((item) => (
            <button key={item.id} type="button" className={filter === item.id ? "ps-btn-white" : "ps-btn-dark"} style={{ height: 32, fontSize: 12 }} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
              {item.label} ({filterCounts[item.id] ?? 0})
            </button>
          ))}
        </div>
        <CheckList title="All checks" checks={visible} emptyText="No checks match this filter." />
      </div>
    </div>
  );
}

/** Comparison with the previous scan of the same address, when the client has one. */
function ScanHistory({ history }) {
  const groups = [["New problems", history.newlyDetected], ["Still open", history.persistent], ["Solved", history.resolved]];
  return (
    <div className="rp-a11y-stack">
      <p className="rp-a11y-muted">{history.scopeNote}</p>
      {history.comparable && groups.map(([label, items]) => (
        <div key={label}>
          <strong>{label}: {items?.length || 0}</strong>
          {items?.length > 0 && <ul className="rp-a11y-elements">{items.map((item) => <li key={item.ruleId}>{item.title}</li>)}</ul>}
        </div>
      ))}
      {history.recentScans?.length > 0 && (
        <table className="ev-table">
          <thead><tr><th>Earlier scan</th><th>Problems</th><th>To review</th></tr></thead>
          <tbody>
            {history.recentScans.map((scan) => (
              <tr key={scan.taskId}><td>{formatAccessibilityDate(scan.completedAt)}</td><td>{scan.failedChecks}</td><td>{scan.needsReviewChecks}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function AccessibilityResultView({
  ctx,
  data,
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
  const report = useMemo(() => normalizeAccessibilityReport(rawReport, task, result, evidence), [rawReport, task, result, evidence]);
  const overview = report.overview || {};
  const counts = overview.counts || {};
  const scan = report.evidence || {};
  const isCompleted = ["completed", "settled"].includes(task?.status);
  const isFailed = task?.status === "failed" || task?.status === "cancelled" || result?.success === false;
  const taskId = String(task?._id || "");
  const url = overview.finalUrl || task?.targetUrl || "";

  const view = useMemo(
    () => buildAccessibilitySignature({ checks: report.checks, findings: report.findings, isCompleted, isFailed }),
    [report.checks, report.findings, isCompleted, isFailed]
  );
  const screenshot = result?.browserPageInspect?.screenshotArtifact || null;
  const image = useTaskImage(taskId, screenshot);
  const issues = useMemo(() => report.findings.map(mapFindingToIssue), [report.findings]);
  const passedChecks = report.positiveChecks.map((check) => ({
    id: check.ruleId,
    label: check.title,
    status: "pass",
    detail: check.explanation || undefined,
    reference: lookupAccessibilityRule(check.ruleId)?.wcag || check.guideline || undefined,
  }));

  const region = regionAttribution.verifiedExitRegion || regionAttribution.assignedNodeRegion || regionAttribution.requestedRegion || task?.targetRegion || "Not verified";
  const billingRows = clientBillingRows(billing?.transactions, { clientUserId: task?.clientId?._id ?? task?.clientId });
  const buttonStyle = { height: 32, fontSize: 12 };
  const exportIssues = () => downloadCsv(
    `netshare-a11y-issues-${taskId || "report"}.csv`,
    ["Rule ID", "Severity", "Title", "Tags", "Observed", "Fix"],
    issues.map((issue) => [issue.id, issue.severity, issue.title, issue.tags.join(" | "), issue.observed || "", issue.fix || ""])
  );

  const actions = (
    <>
      <DetailsButton className="ps-btn-dark rp-sig-action" />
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
              <button type="button" onClick={onReload} className="ps-btn-dark" style={buttonStyle}><RefreshCcw size={13} /> Refresh</button>
            )}
            {isCompleted && typeof onDownloadReport === "function" && (
              <button type="button" onClick={() => onDownloadReport("pdf")} className="ps-btn-white ps-no-print" style={buttonStyle}><Download size={13} /> Download PDF</button>
            )}
            <button type="button" onClick={exportIssues} className="ps-btn-dark ps-no-print" style={buttonStyle} disabled={issues.length === 0}>Issues CSV</button>
          </>
        }
        moreExports={isCompleted && typeof onDownloadReport === "function" ? [
          { id: "html", label: "HTML report", onClick: () => onDownloadReport("html") },
          { id: "md", label: "Markdown (.md)", onClick: () => onDownloadReport("md") },
        ] : []}
        onExport={() => downloadJson(`netshare-a11y-${taskId || "report"}.json`, { task, result, report, evidence })}
      />
    </>
  );

  const { percent, tone, lead, sub } = view.verdict;
  return (
    <SignatureReport
      ctx={ctx}
      task={task}
      data={data}
      className="rp-a11y-sig"
      service="Accessibility"
      status={runStatus({ isDone: isCompleted, isFailed })}
      stage={{
        title: `Can everyone use ${hostOf(url)}?`,
        actions,
        visual: screenshot
          ? <ScreenshotWithPins issues={view.issues} url={url} src={image.url} loading={image.loading} />
          : <PageOutline issues={view.issues} url={url} />,
        verdict: {
          seal: percent === null ? <Seal value={null} /> : <Seal text={`${percent}%`} tone={tone} caption="checks passed" />,
          lead,
          sub: isFailed && overview.summaryDescription ? overview.summaryDescription : sub,
        },
        side: view.issues.length > 0 ? <NumberedIssues issues={view.issues} /> : null,
        pills: view.pills,
      }}
      footnote={SCOPE_NOTE}
      sections={[
        {
          id: "issues",
          title: `All problems (${report.findings.length})`,
          content: <FindingDetails findings={report.findings} emptyText={isCompleted ? "No accessibility problems found in evaluated checks." : overview.summaryDescription} />,
        },
        { id: "passed", title: "Passed checks", content: passedChecks.length > 0 ? <CheckList title={`Passed (${passedChecks.length})`} checks={passedChecks} /> : null },
        {
          id: "scope",
          title: "What this test covers",
          content: (
            <>
              <p style={{ margin: 0 }}>{SCOPE_NOTE}</p>
              <ul className="rp-a11y-elements">
                {Object.values(report.coverage || {}).filter((item) => item?.label).map((item) => <li key={item.label}><strong>{item.label}:</strong> {item.detail}</li>)}
              </ul>
            </>
          ),
        },
        { id: "checks", title: "All checks and page structure", content: report.checks.length > 0 ? <AllChecks checks={report.checks} counts={counts} navCount={evidence?.accessibilitySummary?.navCount} /> : null },
        { id: "history", title: "History", content: history ? <ScanHistory history={history} /> : <p style={{ margin: 0 }}>This address has no earlier scan to compare with.</p> },
        {
          id: "execution",
          title: "Execution details",
          content: (
            <dl className="rp-a11y-dl">
              <dt>Target URL</dt><dd>{task?.targetUrl || "Not recorded"}</dd>
              <dt>Test method</dt><dd>{formatTestingMethod(overview.testingMethod)}</dd>
              <dt>Exit region</dt><dd>{region}</dd>
              <dt>HTTP status</dt><dd>{scan.httpStatus ?? result?.statusCode ?? "Not measured"}</dd>
              <dt>Captured bytes</dt><dd>{scan.capturedBytes != null ? scan.capturedBytes.toLocaleString() : "Not measured"}</dd>
              <dt>Parser</dt><dd>{scan.parser || "cheerio"}</dd>
              <dt>HTML truncated</dt><dd>{scan.htmlTruncated ? "Yes" : "No"}</dd>
              <dt>Task cost</dt><dd>{billing?.estimatedCost ?? task?.estimatedCost ?? 0} credits</dd>
              {billingRows.map((tx, index) => (
                <div key={tx._id ?? index} style={{ display: "contents" }}>
                  <dt>{tx.description}</dt>
                  <dd style={{ color: tx.type === "credit" ? "var(--ps-emerald)" : "var(--ps-accent-rose)" }}>{tx.type === "credit" ? "+" : "-"}{tx.amount} credits</dd>
                </div>
              ))}
            </dl>
          ),
          evidence: {
            title: "Raw accessibility report & HTML excerpt (JSON)",
            dataTitle: "Accessibility report payload",
            data: { report, evidence: { ...scan, sourceHtmlExcerpt: scan.sourceHtmlExcerpt || null }, timeline },
            methodNotes: ["Static HTML inspection only — no JavaScript execution, colour contrast, or screen reader testing."],
          },
        },
        {
          id: "ai",
          title: "AI insight",
          content: (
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
          ),
        },
      ]}
    />
  );
}
