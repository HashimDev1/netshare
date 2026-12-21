/** performance_testing task report (Track A): Report / Details / History / Evidence. */
import ServiceResultShell from "../../../components/client/ServiceResultShell";
import ServiceAiInsightCard from "../../../components/client/ServiceAiInsightCard";
import PerformanceTaskReport from "../PerformanceTaskReport";
import {
  PERFORMANCE_TABS,
  buildPerformanceLimitsLine,
  detectAvailableModes,
} from "../performanceReport";
import ExecutionProgress from "./shared/ExecutionProgress";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import { formatService, presentationBasics } from "./shared/reportContext";
import "./PerformanceReport.css";

const performanceStatusTone = ({ ctx, data }) => {
  const { result, evMetrics, isDone, isFailed, httpStatus } = presentationBasics({ ctx, data });
  const avgMs = evMetrics.averageLatencyMs != null ? Math.round(evMetrics.averageLatencyMs) : result?.latencyMs;
  const successRate = evMetrics.successRatePercent ?? (result?.success === true ? 100 : result?.success === false ? 0 : null);
  return !isDone ? (isFailed ? "bad" : "warn") : (httpStatus >= 400 || successRate === 0) ? "bad" : (avgMs > 2000 || (successRate != null && successRate < 100)) ? "warn" : "good";
};

export default function PerformanceReport({ data, id, ctx, activeTab, setActiveTab, onReload, onDownloadReport }) {
  const { task, verifiedExitRegion, requestedRegion, executedTimestamp, isTerminal, hasCompletedResult, executionSource } = ctx;
  const shellTab = activeTab === "measurements"
    ? "details"
    : PERFORMANCE_TABS.some((t) => t.id === activeTab) ? activeTab : "report";
  const where = verifiedExitRegion || requestedRegion || "verified exit";
  const modes = detectAvailableModes(data);
  const limitsLine = buildPerformanceLimitsLine({ mode: modes[0]?.id || "net", executionSource });

  const evMetrics = data?.evidence?.metrics || {};
  const hasMeasuredData =
    hasCompletedResult &&
    (Number(evMetrics.recordedExecutions || 0) > 0 ||
      Boolean(data?.result?.pageLoad) ||
      Boolean(data?.result?.cloudPerformance) ||
      data?.result?.latencyMs != null);

  return (
    <ServiceResultShell
      backTo="/client/tasks"
      backLabel="My Tasks"
      serviceTitle={formatService(task.serviceType)}
      reportTitle="Performance report"
      targetTitle={task.targetUrl}
      targetUrl={task.targetUrl}
      statusLabel={null}
      statusTone={performanceStatusTone({ ctx, data })}
      executiveHeadline={null}
      executiveSummary={null}
      lastExecutedLabel={executedTimestamp ? "Executed" : "Submitted"}
      lastExecutedAt={null}
      region={null}
      regionLabel={verifiedExitRegion ? "Verified exit" : "Target region"}
      sourceSummary={null}
      activeTab={shellTab}
      onTabChange={setActiveTab}
      tabs={PERFORMANCE_TABS}
      headerActions={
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
      }
      metrics={[]}
      footnote={limitsLine}
    >
      {!isTerminal && shellTab === "report" && (
        <ExecutionProgress task={task} data={data} stages={ctx.executionStages} />
      )}
      <PerformanceTaskReport
        activeTab={shellTab}
        data={data}
        aiInsight={
          hasMeasuredData ? (
            <ServiceAiInsightCard
              compact
              title="AI summary"
              serviceType={String(task.serviceType || "").toUpperCase()}
              targetId={id}
              targetLabel={task.targetUrl}
              enabled={hasCompletedResult}
              disabledMessage={ctx.insightDisabledMessage}
            />
          ) : null
        }
      />
    </ServiceResultShell>
  );
}
