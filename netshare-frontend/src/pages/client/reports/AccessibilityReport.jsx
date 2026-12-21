/** accessibility_testing task report (Track A). Passes the task response to AccessibilityResultView. */
import AccessibilityResultView from "../AccessibilityResultView.jsx";
import "./AccessibilityReport.css";

export default function AccessibilityReport({ ctx, data, onDownloadReport, onReload }) {
  return (
    <AccessibilityResultView
      ctx={ctx}
      data={data}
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
