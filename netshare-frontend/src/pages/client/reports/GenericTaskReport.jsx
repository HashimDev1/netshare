/** Fallback report for task services without their own report (frozen shared). Moved unchanged from TaskDetails.jsx. */
import { ResultEvidence } from "../ResultEvidence";
import StandardTaskShell from "./shared/StandardTaskShell";
import { REPORT_TITLES, formatService, presentationBasics } from "./shared/reportContext";
import "./GenericTaskReport.css";

const buildGenericPresentation = ({ ctx, data }) => {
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

export default function GenericTaskReport(props) {
  const { ctx, data } = props;
  return (
    <StandardTaskShell
      {...props}
      presentation={buildGenericPresentation({ ctx, data })}
      details={<ResultEvidence task={ctx.task} evidence={data?.evidence} hideSummaryStrip />}
    />
  );
}
