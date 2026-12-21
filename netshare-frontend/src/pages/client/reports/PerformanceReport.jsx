/** performance_testing task report (Track A): one-screen signature view, everything else in the Details drawer. */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import ServiceAiInsightCard from "../../../components/client/ServiceAiInsightCard";
import { BrowserFrame, DetailsButton, Gauge, Ribbon, Seal } from "../../../components/client/results/signature";
import PerformanceTaskReport from "../PerformanceTaskReport";
import { availablePerformanceModes, buildPerformanceLimitsLine, derivePerformanceContext } from "../performanceReport";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import { presentationBasics } from "./shared/reportContext";
import SignatureReport from "./signature/SignatureReport";
import { missingScreenshotText } from "./signature/browserInspectSignature";
import { buildPerformanceSignature, mergeHybridPerformance } from "./signature/performanceSignature";
import { hostOf, runStatus } from "./signature/text";
import { useSiblingTasks } from "./signature/useSiblingTasks";
import { useTaskImage } from "./signature/useTaskImage";
import "./PerformanceReport.css";

export default function PerformanceReport({ data: ownData, id, ctx, groupSummary, onReload, onDownloadReport }) {
  const { task, verifiedExitRegion, requestedRegion, isTerminal, hasCompletedResult, executionSource } = ctx;
  // A hybrid run keeps its lab result in a second task of the group.
  const needsLab = Boolean(ownData?.result?.pageLoad) && !ownData.result.cloudPerformance;
  const siblings = useSiblingTasks(groupSummary, id, needsLab);
  const data = useMemo(() => mergeHybridPerformance(ownData, siblings), [ownData, siblings]);

  const modes = availablePerformanceModes(data);
  const mode = modes[0]?.id || "net";
  const [detailsMode, setDetailsMode] = useState(null);
  const { verdict, gauges, ribbon, pills, screenshot } = useMemo(
    () => buildPerformanceSignature({ data, ctx: derivePerformanceContext(data), mode, finished: isTerminal }),
    [data, mode, isTerminal]
  );
  const image = useTaskImage(id, screenshot?.artifact);
  const where = verifiedExitRegion || requestedRegion || "verified exit";

  const hasMeasuredData = hasCompletedResult && (
    Number(data?.evidence?.metrics?.recordedExecutions || 0) > 0 || Boolean(data?.result?.pageLoad)
    || Boolean(data?.result?.cloudPerformance) || data?.result?.latencyMs != null
  );
  const part = (activeTab) => <PerformanceTaskReport activeTab={activeTab} data={data} mode={detailsMode} onModeChange={setDetailsMode} />;

  return (
    <SignatureReport
      ctx={ctx}
      task={task}
      data={data}
      className="rp-perf-sig"
      service="Performance"
      status={runStatus(presentationBasics({ ctx, data }))}
      stage={{
        title: `How fast is ${hostOf(task.targetUrl)}?`,
        actions: (
          <>
            <DetailsButton className="ps-btn-dark rp-sig-action" />
            <ReportHeaderActions
              task={task}
              id={id}
              ctx={ctx}
              onReload={onReload}
              onDownloadReport={onDownloadReport}
              showAssistantActions={ctx.canDownload}
              title={`Performance report: ${task.targetUrl}`}
              objective={`Analyze performance findings for ${task.targetUrl} from ${where}.`}
              askAiPrompt={`Explain the performance findings for ${task.targetUrl} (${where}) and recommend next steps.`}
            />
            {isTerminal && (
              <Link
                className="ps-btn-dark rp-sig-action ps-no-print"
                to={`/client/submit-task?targetUrl=${encodeURIComponent(task.targetUrl || "")}&serviceType=performance_testing${requestedRegion ? `&targetRegion=${encodeURIComponent(requestedRegion)}` : ""}`}
              >
                Run again
              </Link>
            )}
          </>
        ),
        visual: (
          <BrowserFrame
            src={screenshot?.dataUri || image.url}
            url={task.targetUrl}
            alt={`${hostOf(task.targetUrl)} at the end of the test`}
            loading={image.loading}
            caption={screenshot && !image.error ? screenshot.caption : null}
            missingText={missingScreenshotText(image.error)}
          />
        ),
        verdict: { seal: <Seal {...verdict.seal} />, lead: verdict.lead, sub: verdict.sub },
        side: gauges.length > 0 ? <div className="rp-perf-gauges">{gauges.map(({ id: key, ...gauge }) => <Gauge key={key} {...gauge} />)}</div> : null,
        pills,
      }}
      wide={isTerminal ? <Ribbon title={ribbon.title} markers={ribbon.markers} max={ribbon.max} /> : null}
      footnote={buildPerformanceLimitsLine({ mode, executionSource })}
      sections={[
        { id: "opportunities", title: "Opportunities", content: part("issues") },
        { id: "waterfall", title: "Waterfall", content: part("details") },
        { id: "compare", title: mode === "both" ? "Lab vs real device" : "Measured values", content: part("comparison") },
        { id: "history", title: "History", content: part("history") },
        { id: "execution", title: "Execution details", content: part("evidence") },
        {
          id: "ai",
          title: "AI insight",
          content: hasMeasuredData ? (
            <ServiceAiInsightCard
              compact
              title="AI summary"
              serviceType={String(task.serviceType || "").toUpperCase()}
              targetId={id}
              targetLabel={task.targetUrl}
              enabled={hasCompletedResult}
              disabledMessage={ctx.insightDisabledMessage}
            />
          ) : null,
        },
      ]}
    />
  );
}
