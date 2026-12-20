/** localization_testing task report (Track A). Matches <section data-s="l10n"> in mockup. */
import { useMemo } from "react";
import { Link } from "react-router-dom";
import ServiceResultShell from "../../../components/client/ServiceResultShell";
import ServiceAiInsightCard from "../../../components/client/ServiceAiInsightCard";
import ResultVerdict from "../../../components/client/results/ResultVerdict";
import CheckList from "../../../components/client/results/CheckList";
import { downloadJson } from "../monitorExport.js";
import { ResultEvidence } from "../ResultEvidence";
import {
  LOCALIZATION_FOOTNOTE,
  LOCALIZATION_TABS,
  buildLocalizationChecks,
  buildLocalizationVerdict,
  extractLocalizationSignals,
  localeMatchesRegion,
} from "../localizationReport.js";
import ExecutionProgress from "./shared/ExecutionProgress";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import { REPORT_TITLES, formatService, presentationBasics } from "./shared/reportContext";
import "./LocalizationReport.css";

export default function LocalizationReport({
  data,
  id,
  ctx,
  activeTab,
  setActiveTab,
  onReload,
  onDownloadReport,
}) {
  const { task, result, verifiedExitRegion, requestedRegion, executedTimestamp, executionSourceLabel } = ctx;
  const { ev, isDone, isFailed, regionDisplay } = presentationBasics({ ctx, data });

  const signals = useMemo(() => extractLocalizationSignals({ evidence: ev }), [ev]);
  const checks = useMemo(() => buildLocalizationChecks({ signals, region: regionDisplay }), [signals, regionDisplay]);
  const verdict = useMemo(() => buildLocalizationVerdict({ checks, signals, region: regionDisplay }), [checks, signals, regionDisplay]);

  const currentTab = activeTab === "details" ? "runs" : (LOCALIZATION_TABS.some((t) => t.id === activeTab) ? activeTab : "report");
  const service = formatService(task.serviceType);
  const compareHref = `/client/submit-task?targetUrl=${encodeURIComponent(task.targetUrl || "")}&serviceType=localization_testing&multiRegion=1`;

  const otherCountryRuns = Array.isArray(data?.groupComparison?.regions)
    ? data.groupComparison.regions.filter((r) => r?.language || r?.htmlLanguage || r?.servedLanguage)
    : [];

  return (
    <ServiceResultShell
      backTo="/client/tasks"
      backLabel="My Tasks"
      serviceTitle={service}
      reportTitle={REPORT_TITLES.localization_testing}
      targetTitle={task.targetUrl}
      targetUrl={task.targetUrl}
      statusLabel={isDone ? (verdict.tone === "good" ? "Verified" : "Needs review") : isFailed ? "Failed" : "Running"}
      statusTone={isDone ? verdict.tone : isFailed ? "bad" : "warn"}
      lastExecutedLabel={executedTimestamp ? "Executed" : "Submitted"}
      lastExecutedAt={executedTimestamp ? new Date(executedTimestamp).toLocaleString() : new Date(task.createdAt).toLocaleString()}
      region={verifiedExitRegion || requestedRegion}
      regionLabel={verifiedExitRegion ? "Verified exit" : "Target region"}
      sourceSummary={executionSourceLabel}
      activeTab={currentTab}
      onTabChange={setActiveTab}
      tabs={LOCALIZATION_TABS}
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
          objective={`Analyze ${service} findings for ${task.targetUrl} from ${regionDisplay}.`}
          askAiPrompt={`Explain the localization signals for ${task.targetUrl} from ${regionDisplay} and recommend fixes.`}
          onExport={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
        />
      }
      footnote={LOCALIZATION_FOOTNOTE}
    >
      {!ctx.isTerminal && currentTab === "report" && (
        <ExecutionProgress task={task} data={data} stages={ctx.executionStages} />
      )}

      {currentTab === "report" && (
        <div className="rp-l10n-stack">
          <ResultVerdict
            tone={verdict.tone}
            grade={verdict.badge}
            headline={verdict.headline}
            explanation={verdict.explanation}
            chips={[
              verifiedExitRegion ? `Tested from ${verifiedExitRegion}` : (requestedRegion ? `Target region: ${requestedRegion}` : null),
              signals.runs.length > 0 ? `${signals.runs.length} ${signals.runs.length === 1 ? "run" : "runs"}` : null,
            ].filter(Boolean)}
          />

          <section className="rp-l10n-card" aria-label="Language signals">
            <h3 className="rp-l10n-card-title">Language signals the page sent</h3>
            <div className="rp-l10n-cmp">
              <div>
                <span>HTTP Content-Language header</span>
                <strong className={!signals.contentLanguage ? "is-missing" : undefined}>
                  {signals.contentLanguage || "Not set"}
                </strong>
              </div>
              <div>
                <span>&lt;html lang&gt;</span>
                <strong className={!signals.htmlLanguage ? "is-missing" : undefined}>
                  {signals.htmlLanguage || "Not declared"}
                </strong>
              </div>
              <div>
                <span>&lt;meta&gt; language</span>
                <strong className={!signals.metaLanguage ? "is-missing" : undefined}>
                  {signals.metaLanguage || "Not declared"}
                </strong>
              </div>
            </div>

            {signals.hreflangLocales.length > 0 && (
              <>
                <p className="rp-l10n-muted" style={{ marginTop: 14 }}>
                  Alternate versions (hreflang), {signals.hreflangLocales.length} found:
                </p>
                <ul className="rp-l10n-chips">
                  {signals.hreflangLocales.map((locale) => {
                    const matched = localeMatchesRegion(locale, regionDisplay);
                    return (
                      <li key={locale} className={`rp-l10n-chip${matched ? " is-hi" : ""}`}>
                        {locale}{matched ? ` · matches ${regionDisplay}` : ""}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </section>

          <div className="rp-l10n-two">
            <section className="rp-l10n-card" aria-label="Localization checks">
              <CheckList title="Checks" checks={checks} />
            </section>

            <div style={{ display: "grid", gap: 16 }}>
              <section className="rp-l10n-card" aria-label="Same page, other countries">
                <h3 className="rp-l10n-card-title">Same page, other countries</h3>
                {otherCountryRuns.length > 0 ? (
                  <div style={{ overflowX: "auto" }}>
                    <table className="ev-table">
                      <thead>
                        <tr><th>Country</th><th>Served</th><th>Match</th></tr>
                      </thead>
                      <tbody>
                        {otherCountryRuns.map((row, idx) => {
                          const served = row.servedLanguage || row.htmlLanguage || row.language || "Not declared";
                          const ok = localeMatchesRegion(served, row.displayRegion || row.region);
                          return (
                            <tr key={row.taskId || idx}>
                              <td>{row.displayRegion || row.region || "Unknown"}</td>
                              <td>{served}</td>
                              <td>{ok ? "Yes" : "No"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <>
                    <p className="rp-l10n-muted" style={{ marginBottom: 12 }}>
                      No earlier runs from other countries were included in this response.
                    </p>
                    <Link className="ps-btn-dark" to={compareHref}>Compare another country</Link>
                  </>
                )}
              </section>

              <section className="rp-l10n-card">
                <ServiceAiInsightCard
                  compact
                  title="AI summary"
                  serviceType={String(task.serviceType || "").toUpperCase()}
                  targetId={id}
                  targetLabel={task.targetUrl}
                  enabled={ctx.hasCompletedResult}
                  disabledMessage={ctx.insightDisabledMessage}
                />
              </section>
            </div>
          </div>
        </div>
      )}

      {currentTab === "runs" && (
        <div className="rp-l10n-stack">
          <ResultEvidence task={task} evidence={data?.evidence} hideSummaryStrip />
        </div>
      )}

      {currentTab === "evidence" && (
        <div className="rp-l10n-stack">
          <ResultEvidence task={task} evidence={data?.evidence} />
        </div>
      )}
    </ServiceResultShell>
  );
}
