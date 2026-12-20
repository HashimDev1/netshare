/** BROWSER_PAGE_INSPECT task report (Track A). Moved unchanged from TaskDetails.jsx. */
import BrowserPageInspectResult from "../BrowserPageInspectResult.jsx";
import { ResultEvidence } from "../ResultEvidence";
import StandardTaskShell from "./shared/StandardTaskShell";
import { REPORT_TITLES, formatService, presentationBasics } from "./shared/reportContext";
import "./BrowserInspectReport.css";

const buildBrowserInspectPresentation = ({ ctx, data }) => {
  const { task, result, isTerminal, isDone, isFailed, httpStatus, regionDisplay } = presentationBasics({ ctx, data });
  const serviceType = task?.serviceType;
  const bpi = result?.browserPageInspect || {};
  const tone = !isDone ? (isFailed ? "bad" : "warn") : (httpStatus >= 400 ? "bad" : "good");
  return {
    reportTitle: REPORT_TITLES[serviceType] || `${formatService(serviceType)} report`,
    statusLabel: isDone ? "Completed" : isFailed ? "Failed" : "Running",
    statusTone: tone,
    executiveHeadline: bpi.pageTitle || (isDone ? "Execution completed" : isFailed ? "Execution failed" : "Execution in progress"),
    executiveSummary: task?.resultSummary?.message && isFailed
      ? task.resultSummary.message
      : `Inspected from ${regionDisplay}.`,
    metrics: [
      { label: "HTTP response", value: httpStatus ? `HTTP ${httpStatus}` : isTerminal ? "Not measured" : "Pending" },
      { label: "Load / Latency", value: (bpi.pageLoadTimeMs ?? result?.latencyMs) != null ? `${bpi.pageLoadTimeMs ?? result.latencyMs} ms` : "Not measured" },
      { label: "Viewport", value: bpi.viewport ? `${bpi.viewport.width}×${bpi.viewport.height}` : regionDisplay },
      { label: "Screenshot", value: bpi.screenshotArtifact?.artifactId ? "Captured" : "Not captured" },
    ],
  };
};

export default function BrowserInspectReport(props) {
  const { ctx, data, id } = props;
  const { task, result, detail } = ctx;
  const details = (
    <>
      {result && !detail?.categoryScores && (
        <BrowserPageInspectResult
          taskId={id}
          result={result.browserPageInspect}
          success={result.success === true}
          detail={detail}
          task={task}
          accessibilityReport={data?.accessibilityReport || null}
        />
      )}
      {Boolean(detail?.categoryScores) && (
        <ResultEvidence task={task} evidence={data?.evidence} hideSummaryStrip />
      )}
    </>
  );
  return (
    <StandardTaskShell {...props} presentation={buildBrowserInspectPresentation({ ctx, data })} details={details} />
  );
}
