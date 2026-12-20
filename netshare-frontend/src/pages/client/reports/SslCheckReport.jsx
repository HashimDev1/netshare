/** SSL_CERTIFICATE_CHECK task report (Track B). Shares SSL components with SslMonitorDetails. */
import { Link } from "react-router-dom";
import ServiceResultShell from "../../../components/client/ServiceResultShell";
import ServiceAiInsightCard from "../../../components/client/ServiceAiInsightCard";
import ConsolidatedReportCard from "../../../components/client/ConsolidatedReportCard";
import { downloadJson } from "../monitorExport.js";
import {
  SSL_SCOPE_LIMIT,
  SSL_TABS,
  buildSslVerdict,
  certStatusLabel,
  displayTimestamp,
  formatShortMonthDay,
  normalizeSslCert,
} from "../sslMonitorView";
import { ResultEvidence } from "../ResultEvidence";
import {
  SslCertificateCard,
  SslHandshakeChart,
  SslLifetimeBar,
  SslOverviewLayout,
  SslProbeTable,
} from "../monitors/ssl/SslSharedComponents";
import ExecutionProgress from "./shared/ExecutionProgress";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import AdvancedExecutionDetails from "./shared/AdvancedExecutionDetails";
import HistoryTab from "./shared/HistoryTab";
import { REPORT_TITLES, formatService, presentationBasics } from "./shared/reportContext";
import "./SslCheckReport.css";

const resolveTaskStatusLabel = ({ ssl, cert, isTerminal, isFailed }) => {
  if (!isTerminal) return "Checking TLS...";
  if (isFailed && !ssl) return "TLS check failed";
  if (cert?.analysisStatus) return certStatusLabel(cert.analysisStatus);
  if (cert?.certificateStatus) return certStatusLabel(cert.certificateStatus);
  if (ssl?.trusted === true) {
    return ssl.daysRemaining != null && Number(ssl.daysRemaining) < 14 ? "Expiring soon" : "Trusted & Valid";
  }
  if (ssl?.hostnameMatch === false) return "Hostname mismatch";
  if (ssl?.isSelfSigned === true) return "Self-signed certificate";
  if (ssl?.daysRemaining != null && Number(ssl.daysRemaining) < 0) return "Expired";
  return ssl ? "Untrusted / Mismatch" : "Pending";
};

export default function SslCheckReport({
  data,
  id,
  ctx,
  groupSummary,
  activeTab,
  setActiveTab,
  onReload,
  onDownloadReport,
  onDownloadGroupReport,
}) {
  const {
    task,
    result,
    verifiedExitRegion,
    requestedRegion,
    executedTimestamp,
    executionSource,
    executionSourceLabel,
  } = ctx;
  const { ev, isTerminal, isFailed } = presentationBasics({ ctx, data });
  const ssl = result?.sslCheck || ev.sslCheck || null;
  const cert = normalizeSslCert({ sslCheck: ssl, targetUrl: task?.targetUrl });
  const lastCheckText = executedTimestamp ? displayTimestamp(executedTimestamp) : null;
  const storeLabel = executionSource === "cloud" ? "platform certificate store" : "Android's certificate store";
  const verdict = buildSslVerdict({ cert, lastCheckText });
  const statusLabel = resolveTaskStatusLabel({ ssl, cert, isTerminal, isFailed });
  const statusTone = !isTerminal ? "warn" : (isFailed && !ssl) ? "bad" : verdict.tone;
  const service = formatService(task.serviceType);
  const where = verifiedExitRegion || requestedRegion || "verified exit";

  const oneOffRun = ssl
    ? [
        {
          _id: task._id || id,
          sequence: 1,
          status: isFailed ? "failed" : "completed",
          certificateStatus: cert?.certificateStatus || (ssl.trusted ? (ssl.daysRemaining != null && ssl.daysRemaining < 14 ? "expiring_soon" : "valid") : "untrusted"),
          analysisStatus: cert?.analysisStatus || null,
          daysRemaining: cert?.daysRemaining ?? null,
          issuer: cert?.issuer || null,
          tlsHandshakeMs: cert?.tlsHandshakeMs ?? (Number.isFinite(result?.latencyMs) ? result.latencyMs : null),
          tlsProtocol: cert?.tlsProtocol || null,
          fingerprintSha256: cert?.fingerprintSha256 || null,
          nodeRegion: verifiedExitRegion || requestedRegion || "",
          completedAt: executedTimestamp || task.createdAt,
          errorReason: cert?.errorReason || null,
        },
      ]
    : [];

  const events = executedTimestamp
    ? [
        {
          id: "checked",
          title: ssl ? (verdict.grade?.reason || statusLabel) : "TLS check submitted",
          sub: executionSourceLabel || null,
          time: formatShortMonthDay(executedTimestamp),
          tone: statusTone,
        },
      ]
    : [];

  const monitorHref = `/client/ssl-monitors/new?url=${encodeURIComponent(task.targetUrl)}${requestedRegion ? `&region=${encodeURIComponent(requestedRegion)}` : ""}`;

  // Map legacy "details" tab id (if a parent links to it) cleanly onto "certificate"
  const currentTab = activeTab === "details" ? "certificate" : activeTab;

  return (
    <ServiceResultShell
      backTo="/client/tasks"
      backLabel="My Tasks"
      serviceTitle={service}
      reportTitle={cert?.hostname || REPORT_TITLES.SSL_CERTIFICATE_CHECK}
      targetTitle={task.targetUrl}
      targetUrl={task.targetUrl}
      statusLabel={statusLabel}
      statusTone={statusTone}
      lastExecutedLabel={executedTimestamp ? "Executed" : "Submitted"}
      lastExecutedAt={executedTimestamp ? displayTimestamp(executedTimestamp) : displayTimestamp(task.createdAt)}
      region={verifiedExitRegion || requestedRegion}
      regionLabel={verifiedExitRegion ? "Verified exit" : "Target region"}
      sourceSummary={executionSourceLabel}
      activeTab={currentTab}
      onTabChange={setActiveTab}
      tabs={SSL_TABS}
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
      footnote={SSL_SCOPE_LIMIT}
    >
      {currentTab === "overview" && (
        <div className="rp-ssl-stack">
          {(!ctx.isTerminal || task.status === "failed") && (
            <ExecutionProgress task={task} data={data} stages={ctx.executionStages} />
          )}

          <SslOverviewLayout
            cert={cert}
            lastCheckText={lastCheckText}
            storeLabel={storeLabel}
            events={events}
            eventsEmptyText="One-off check — start continuous monitoring to track renewals and issuer changes."
          >
            {ssl && (
              <div className="rp-ssl-task-actions">
                <Link className="ps-btn-dark" to={monitorHref}>
                  Start Continuous SSL Monitoring
                </Link>
              </div>
            )}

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
          </SslOverviewLayout>
        </div>
      )}

      {currentTab === "certificate" && (
        <div className="rp-ssl-stack">
          <SslLifetimeBar cert={cert} />
          {cert ? (
            <SslCertificateCard cert={cert} title="Certificate details" showFullMeta showAllSans />
          ) : (
            <section className="rp-ssl-card">
              <p className="rp-ssl-empty">Certificate details are not available yet.</p>
            </section>
          )}
          <div className="rp-ssl-task-actions">
            <Link className="ps-btn-dark" to={monitorHref}>
              Start Continuous SSL Monitoring
            </Link>
          </div>
        </div>
      )}

      {currentTab === "history" && (
        <div className="rp-ssl-stack">
          <SslHandshakeChart runs={oneOffRun} title="TLS handshake time" />
          <SslProbeTable runs={oneOffRun} defaultRegion={verifiedExitRegion || requestedRegion || ""} />
          <HistoryTab task={task} result={result} data={data} />
        </div>
      )}

      {currentTab === "evidence" && (
        <div className="rp-ssl-stack">
          <ResultEvidence task={task} evidence={data?.evidence} />
        </div>
      )}
    </ServiceResultShell>
  );
}
