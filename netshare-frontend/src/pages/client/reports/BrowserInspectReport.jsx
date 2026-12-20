/** BROWSER_PAGE_INSPECT task report (Track A). Single tab bar: Overview | Content & SEO | Network | Evidence. */
import ServiceResultShell from "../../../components/client/ServiceResultShell";
import ServiceAiInsightCard from "../../../components/client/ServiceAiInsightCard";
import { downloadJson } from "../monitorExport.js";
import BrowserPageInspectResult from "../BrowserPageInspectResult.jsx";
import { BROWSER_INSPECT_TABS } from "../browserPageInspectView.js";
import ExecutionProgress from "./shared/ExecutionProgress";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import { formatService, presentationBasics } from "./shared/reportContext";
import "./BrowserInspectReport.css";

export default function BrowserInspectReport({
  data,
  id,
  ctx,
  activeTab,
  setActiveTab,
  onReload,
  onDownloadReport,
}) {
  const { task, result, detail, verifiedExitRegion, requestedRegion, executedTimestamp, executionSourceLabel } = ctx;
  const { isDone, isFailed, httpStatus } = presentationBasics({ ctx, data });
  const bpi = result?.browserPageInspect || {};
  const tone = !isDone ? (isFailed ? "bad" : "warn") : (httpStatus >= 400 ? "bad" : "good");
  const currentTab = activeTab === "details" ? "content" : activeTab === "history" ? "network" : (BROWSER_INSPECT_TABS.some((t) => t.id === activeTab) ? activeTab : "overview");
  const service = formatService(task.serviceType);
  const where = verifiedExitRegion || requestedRegion || "Android node";

  return (
    <ServiceResultShell
      backTo="/client/tasks"
      backLabel="My Tasks"
      serviceTitle={service}
      reportTitle="Page inspection"
      targetTitle={task.targetUrl}
      targetUrl={bpi.finalUrl || task.targetUrl}
      statusLabel={isDone ? "Completed" : isFailed ? "Failed" : "Running"}
      statusTone={tone}
      lastExecutedLabel={executedTimestamp ? "Executed" : "Submitted"}
      lastExecutedAt={executedTimestamp ? new Date(executedTimestamp).toLocaleString() : new Date(task.createdAt).toLocaleString()}
      region={verifiedExitRegion || requestedRegion}
      regionLabel={verifiedExitRegion ? "Verified exit" : "Target region"}
      sourceSummary={executionSourceLabel}
      activeTab={currentTab}
      onTabChange={setActiveTab}
      tabs={BROWSER_INSPECT_TABS}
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
          objective={`Inspect rendered page health and SEO for ${task.targetUrl} from ${where}.`}
          askAiPrompt={`Analyze the browser inspection screenshot and SEO findings for ${task.targetUrl}.`}
          onExport={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
        />
      }
      footnote="Executed inside Android WebView simulating the chosen viewport (not Chromium Desktop). Lighthouse scores and Core Web Vitals are not computed."
    >
      {!ctx.isTerminal && currentTab === "overview" && (
        <ExecutionProgress task={task} data={data} stages={ctx.executionStages} />
      )}

      {result && (
        <BrowserPageInspectResult
          taskId={id}
          result={result.browserPageInspect}
          success={result.success === true}
          detail={detail}
          task={task}
          billing={data?.billing || null}
          activeTab={currentTab}
          accessibilityReport={data?.accessibilityReport || null}
        />
      )}

      {currentTab === "overview" && (
        <div style={{ marginTop: 16 }}>
          <ServiceAiInsightCard
            compact
            title="AI summary"
            serviceType={String(task.serviceType || "").toUpperCase()}
            targetId={id}
            targetLabel={task.targetUrl}
            enabled={ctx.hasCompletedResult}
            disabledMessage={ctx.insightDisabledMessage}
          />
        </div>
      )}
    </ServiceResultShell>
  );
}
