/**
 * Overview / Detailed Results / History / Sources & Evidence layout shared by every
 * non-performance task report (frozen shared). Each service report passes its own
 * `presentation` (header verdict + KPIs), `overview` section and `details` content.
 */
import ServiceResultShell from "../../../../components/client/ServiceResultShell";
import ServiceAiInsightCard from "../../../../components/client/ServiceAiInsightCard";
import ConsolidatedReportCard from "../../../../components/client/ConsolidatedReportCard";
import ServiceDomainResultPanels from "../../../../components/client/ServiceDomainResultPanels";
import { downloadJson } from "../../monitorExport.js";
import { ResultEvidence } from "../../ResultEvidence";
import { formatService } from "./reportContext";
import ExecutionProgress from "./ExecutionProgress";
import ReportHeaderActions from "./ReportHeaderActions";
import AdvancedExecutionDetails from "./AdvancedExecutionDetails";
import HistoryTab from "./HistoryTab";

export default function StandardTaskShell({
  data,
  id,
  ctx,
  groupSummary,
  presentation,
  activeTab,
  setActiveTab,
  onReload,
  onDownloadReport,
  onDownloadGroupReport,
  overview = null,
  details = null,
  limitations = [],
}) {
  const { task, result, verifiedExitRegion, requestedRegion, executedTimestamp, executionSourceLabel } = ctx;
  const service = formatService(task.serviceType);
  const where = verifiedExitRegion || requestedRegion || "verified exit";
  return (
    <ServiceResultShell
      backTo="/client/tasks"
      backLabel="My Tasks"
      serviceTitle={service}
      reportTitle={presentation.reportTitle}
      targetTitle={task.targetUrl}
      targetUrl={task.targetUrl}
      statusLabel={presentation.statusLabel}
      statusTone={presentation.statusTone}
      executiveHeadline={presentation.executiveHeadline}
      executiveSummary={presentation.executiveSummary}
      lastExecutedLabel={executedTimestamp ? "Executed" : "Submitted"}
      lastExecutedAt={executedTimestamp ? new Date(executedTimestamp).toLocaleString() : new Date(task.createdAt).toLocaleString()}
      region={verifiedExitRegion || requestedRegion}
      regionLabel={verifiedExitRegion ? "Verified exit" : "Target region"}
      sourceSummary={executionSourceLabel}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      headerActions={
        <ReportHeaderActions
          task={task}
          id={id}
          ctx={ctx}
          onReload={onReload}
          onDownloadReport={onDownloadReport}
          extraFormats={["html", "md"]}
          showAssistantActions={ctx.hasCompletedResult}
          title={`${service}: ${task.targetUrl}`}
          objective={`Analyze ${service} findings for ${task.targetUrl} from ${where}.`}
          askAiPrompt={`Explain the ${service} findings for ${task.targetUrl} (${where}) and recommend next steps.`}
          onExport={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
        />
      }
      metrics={presentation.metrics}
      footnote={ctx.hasCompletedResult ? limitations : null}
    >
      {activeTab === "overview" && (
        <div>
          {(!ctx.isTerminal || task.status === "failed") && (
            <ExecutionProgress task={task} data={data} stages={ctx.executionStages} />
          )}

          {overview}

          {ctx.showConsolidatedGroupReport && (groupSummary?.consolidatedReport || data?.consolidatedReport) && (
            <section className="ns-report-section">
              <ConsolidatedReportCard
                report={(task?.executionGroupId ? groupSummary?.consolidatedReport : null) || data.consolidatedReport}
                groupSummary={task?.executionGroupId ? groupSummary : null}
                currentTaskId={id}
                onDownloadGroupReport={onDownloadGroupReport}
              />
            </section>
          )}

          <ServiceAiInsightCard
            serviceType={String(task.serviceType || "").toUpperCase()}
            targetId={id}
            targetLabel={task.targetUrl}
            enabled={ctx.hasCompletedResult}
            disabledMessage={ctx.insightDisabledMessage}
          />

          <AdvancedExecutionDetails task={task} id={id} ctx={ctx} />
        </div>
      )}

      {activeTab === "details" && (
        <div style={{ display: "grid", gap: 16, paddingTop: 16 }}>
          <ServiceDomainResultPanels task={task} result={result} />
          {details}
        </div>
      )}

      {activeTab === "history" && <HistoryTab task={task} result={result} data={data} />}

      {activeTab === "evidence" && (
        <div style={{ display: "grid", gap: 16, paddingTop: 16 }}>
          <ResultEvidence task={task} evidence={data?.evidence} />
        </div>
      )}
    </ServiceResultShell>
  );
}
