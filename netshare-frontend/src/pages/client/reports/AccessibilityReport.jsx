/** accessibility_testing task report (Track A). Wraps the existing AccessibilityResultView unchanged. */
import AccessibilityResultView from "../AccessibilityResultView.jsx";
import "./AccessibilityReport.css";

export default function AccessibilityReport({ ctx, data, onDownloadReport, onReload }) {
  return (
    <AccessibilityResultView
      task={ctx.task}
      result={ctx.result}
      evidence={data?.evidence}
      report={data?.accessibilityReport}
      history={data?.accessibilityHistory || null}
      cachedInsight={data?.accessibilityInsight || null}
      regionAttribution={ctx.regionAttribution}
      timeline={data?.timeline || null}
      billing={data?.billing || null}
      onDownloadReport={onDownloadReport}
      onReload={onReload}
    />
  );
}
