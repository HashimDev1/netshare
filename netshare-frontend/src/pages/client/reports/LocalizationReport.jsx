/** localization_testing task report (Track A): one stamp per tested region, everything else in the Details drawer. */
import { useMemo } from "react";
import { Link } from "react-router-dom";
import ServiceAiInsightCard from "../../../components/client/ServiceAiInsightCard";
import CheckList from "../../../components/client/results/CheckList";
import { toneStyle } from "../../../components/client/results/tones";
import { DetailsButton, Seal } from "../../../components/client/results/signature";
import { downloadJson } from "../monitorExport.js";
import { ResultEvidence } from "../ResultEvidence";
import { LOCALIZATION_FOOTNOTE, buildLocalizationVerdict, localeMatchesRegion } from "../localizationReport.js";
import HistoryTab from "./shared/HistoryTab";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import { formatService, presentationBasics } from "./shared/reportContext";
import SignatureReport from "./signature/SignatureReport";
import {
  STAMP_META,
  buildLocalizationPills,
  buildLocalizationSignatureVerdict,
  buildRegionStamps,
  languageName,
  localizationChecksFor,
  stampNote,
} from "./signature/localizationSignature";
import { runStatus } from "./signature/text";
import { useSiblingTasks } from "./signature/useSiblingTasks";
import "./LocalizationReport.css";

const CLOUD_FOOTNOTE = "This run came from a server, not from a device in a country. Test from a country to see what visitors there receive.";

function RegionStamps({ stamps }) {
  return (
    <ul className="rp-l10n-stamps" aria-label="Tested regions">
      {stamps.map((stamp) => {
        const { mark, tone } = STAMP_META[stamp.status];
        return (
          <li key={stamp.id} className={`rp-l10n-stamp${stamps.length === 1 ? " is-single" : ""}`} style={toneStyle(tone)}>
            <div className="rp-l10n-stamp-top">
              <span className="rp-l10n-stamp-code" aria-hidden="true">{stamp.code || (stamp.country ? "—" : "CLOUD")}</span>
              <span className="rp-l10n-mark">{mark}</span>
            </div>
            <p>{stamp.region}</p>
            <p className="rp-l10n-served">Got <b>{stamp.servedName || "no stated language"}</b></p>
            <p>{stampNote(stamp)}</p>
          </li>
        );
      })}
    </ul>
  );
}

function LanguageSignals({ stamp }) {
  const { contentLanguage, htmlLanguage, metaLanguage, textDirection } = stamp.signals;
  const rows = [
    ["HTTP Content-Language header", contentLanguage, "Not set"],
    ["<html lang>", htmlLanguage, "Not declared"],
    ["<meta> language", metaLanguage, "Not declared"],
    ["Text direction", textDirection, "Not declared"],
  ];
  return (
    <div>
      <h4 className="rp-l10n-card-title">{stamp.region}</h4>
      <div className="rp-l10n-cmp">
        {rows.map(([label, value, missing]) => (
          <div key={label}><span>{label}</span><strong className={value ? undefined : "is-missing"}>{value || missing}</strong></div>
        ))}
      </div>
    </div>
  );
}

function AlternateVersions({ stamp }) {
  const { hreflangLocales, hreflangCount } = stamp.signals;
  if (hreflangCount === 0) return <p className="rp-l10n-muted">The page lists no alternate language versions (hreflang), so search engines cannot offer the right one per country.</p>;
  if (hreflangLocales.length === 0) return <p className="rp-l10n-muted">{hreflangCount} alternate versions (hreflang) were counted. Their languages were not recorded.</p>;
  return (
    <ul className="rp-l10n-chips" aria-label={`Alternate versions (hreflang), ${hreflangLocales.length} found`}>
      {hreflangLocales.map((locale) => {
        const matched = Boolean(stamp.country) && localeMatchesRegion(locale, stamp.country);
        return (
          <li key={locale} className={`rp-l10n-chip${matched ? " is-hi" : ""}`}>
            {locale}{String(locale).toLowerCase() === "x-default" ? " (fallback)" : `, ${languageName(locale)}`}{matched ? ` · matches ${stamp.country}` : ""}
          </li>
        );
      })}
    </ul>
  );
}

export default function LocalizationReport({ data, id, ctx, groupSummary, onReload, onDownloadReport }) {
  const { task, result } = ctx;
  const basics = presentationBasics({ ctx, data });
  const { isDone, isFailed, regionDisplay } = basics;
  // The group lists the other countries but not their languages, so their own results are loaded.
  const siblings = useSiblingTasks(groupSummary, id);
  const stamps = useMemo(() => buildRegionStamps([data, ...siblings]), [data, siblings]);
  const own = stamps[0] || null;
  const checks = useMemo(() => (own ? localizationChecksFor(own) : []), [own]);
  const checkSummary = own ? buildLocalizationVerdict({ checks, signals: own.signals, region: own.region }) : null;

  const service = formatService(task.serviceType);
  const compareHref = `/client/submit-task?targetUrl=${encodeURIComponent(task.targetUrl || "")}&serviceType=localization_testing&multiRegion=1`;
  const verdict = buildLocalizationSignatureVerdict(stamps)
    || (isFailed || isDone
      ? { lead: "The page could not be checked", sub: task.resultSummary?.message || data?.evidence?.error || "No result was recorded for this run." }
      : { lead: "The test is still running", sub: "The language of the page appears here when the run is finished." });

  return (
    <SignatureReport
      ctx={ctx}
      task={task}
      data={data}
      className="rp-l10n-sig"
      service="Localization"
      status={runStatus(basics)}
      stage={{
        title: stamps.length > 1 ? "What each country gets" : "Which language visitors get",
        actions: (
          <>
            <DetailsButton className="ps-btn-dark rp-sig-action" />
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
            <Link className="ps-btn-dark rp-sig-action ps-no-print" to={compareHref}>Test another country</Link>
          </>
        ),
        visual: stamps.length > 0 ? <RegionStamps stamps={stamps} /> : null,
        verdict: {
          seal: checkSummary?.badge ? <Seal text={checkSummary.badge} tone={checkSummary.tone} caption="checks passed" /> : null,
          lead: verdict.lead,
          sub: verdict.sub,
        },
        pills: buildLocalizationPills(stamps),
      }}
      footnote={ctx.executionSource === "node" ? LOCALIZATION_FOOTNOTE : CLOUD_FOOTNOTE}
      sections={[
        { id: "checks", title: "Checks", content: own ? <CheckList title="Results" checks={checks} /> : null },
        { id: "headers", title: "Language signals per region", content: stamps.length > 0 ? <div className="rp-l10n-stack">{stamps.map((stamp) => <LanguageSignals key={stamp.id} stamp={stamp} />)}</div> : null },
        { id: "hreflang", title: "Language versions the site offers", content: own ? <AlternateVersions stamp={own} /> : null },
        {
          id: "evidence",
          title: "Evidence per region",
          content: (
            <div className="rp-l10n-stack">
              {(stamps.length > 0 ? stamps : [{ id, region: null, task, evidence: data?.evidence }]).map((stamp) => (
                <div key={stamp.id}>
                  {stamps.length > 1 && <h4 className="rp-l10n-card-title">{stamp.region}</h4>}
                  <ResultEvidence task={stamp.task} evidence={stamp.evidence} />
                </div>
              ))}
            </div>
          ),
        },
        { id: "execution", title: "Execution details", content: <HistoryTab task={task} result={result} data={data} /> },
        {
          id: "ai",
          title: "AI insight",
          content: (
            <ServiceAiInsightCard
              compact
              title="AI summary"
              serviceType={String(task.serviceType || "").toUpperCase()}
              targetId={id}
              targetLabel={task.targetUrl}
              enabled={ctx.hasCompletedResult}
              disabledMessage={ctx.insightDisabledMessage}
            />
          ),
        },
      ]}
    />
  );
}
