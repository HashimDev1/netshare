/** localization_testing task report (Track A). Moved unchanged from TaskDetails.jsx. */
import { ResultEvidence } from "../ResultEvidence";
import StandardTaskShell from "./shared/StandardTaskShell";
import { REPORT_TITLES, presentationBasics } from "./shared/reportContext";
import "./LocalizationReport.css";

const buildLocalizationPresentation = ({ ctx, data }) => {
  const { ev, isDone, isFailed, regionDisplay } = presentationBasics({ ctx, data });
  const l10n = ev.localizationSummary || {};
  const rows = ev.executions || [];
  const latestL10n = [...rows].reverse().find((r) => r.serviceEvidence)?.serviceEvidence || {};
  const htmlLang = latestL10n?.htmlLanguage || l10n.htmlLanguages?.[0] || "Not declared";
  const contentLang = latestL10n?.contentLanguage || l10n.contentLanguages?.[0] || "Not set";
  const textDir = (latestL10n?.textDirection || l10n.textDirection || "Unspecified").toUpperCase();
  const hreflangCount = l10n.hreflangCount ?? latestL10n?.hreflangCount ?? 0;
  const warnings = l10n.warnings || [];
  const tone = !isDone ? (isFailed ? "bad" : "warn") : warnings.length > 0 ? "warn" : "good";
  return {
    reportTitle: REPORT_TITLES.localization_testing,
    statusLabel: isDone ? (warnings.length > 0 ? "Needs review" : "Verified") : isFailed ? "Failed" : "Running",
    statusTone: tone,
    executiveHeadline: warnings.length > 0
      ? "Locale signal discrepancy or missing language metadata detected"
      : isDone
        ? `Locale signals inspected from ${regionDisplay}`
        : "Localization verification in progress",
    executiveSummary: warnings[0] || `HTML declares "${htmlLang}" while HTTP Content-Language is "${contentLang}".`,
    metrics: [
      { label: "HTML lang", value: htmlLang, tone: htmlLang === "Not declared" ? "warn" : "good" },
      { label: "Content-Language", value: contentLang },
      { label: "Text direction", value: textDir },
      { label: "Hreflang alternates", value: String(hreflangCount) },
    ],
  };
};

function LocaleComparison({ data, ctx }) {
  const { verifiedExitRegion, requestedRegion } = ctx;
  const l10n = data?.evidence?.localizationSummary || {};
  const evRows = data?.evidence?.executions || [];
  const warnings = Array.isArray(l10n.warnings) ? l10n.warnings : [];
  return (
    <section className="ns-report-section" aria-label="Language and locale comparison">
      <h2 className="ns-report-h2">Language &amp; locale comparison</h2>
      {warnings.length > 0 && (
        <div className="ns-vis-issue-list" style={{ marginBottom: 14 }}>
          {warnings.map((w, i) => (
            <div className="ns-vis-issue-row" key={i}>
              <span className="ns-vis-issue-badge med">Review</span>
              <div className="ns-vis-issue-body">
                <span className="ns-vis-issue-title">Locale signal issue</span>
                <span className="ns-vis-issue-detail">{w}</span>
              </div>
            </div>
          ))}
        </div>
      )}
      {evRows.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table className="ev-table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Region</th>
                <th>HTML lang</th>
                <th>Content-Language</th>
                <th>Meta lang</th>
                <th>Direction</th>
                <th>Hreflang alternates</th>
              </tr>
            </thead>
            <tbody>
              {evRows.map((row, idx) => (
                <tr key={idx}>
                  <td>#{row.execution ?? idx + 1}</td>
                  <td>{verifiedExitRegion || requestedRegion || "—"}</td>
                  <td>{row.serviceEvidence?.htmlLanguage || "Not declared"}</td>
                  <td>{row.serviceEvidence?.contentLanguage || "Not set"}</td>
                  <td>{row.serviceEvidence?.metaLanguage || "Not set"}</td>
                  <td>{(row.serviceEvidence?.textDirection || "Not declared").toUpperCase()}</td>
                  <td>
                    {row.serviceEvidence?.hreflangCount ?? 0}
                    {Array.isArray(row.serviceEvidence?.hreflangLocales) && row.serviceEvidence.hreflangLocales.length > 0
                      ? ` (${row.serviceEvidence.hreflangLocales.slice(0, 6).join(", ")})`
                      : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="ns-vis-note" style={{ marginTop: 10 }}>
        Static HTTP header and HTML inspection only — does not verify client-side i18n translation bundles, currency formatting, or untranslated UI strings rendered by JavaScript.
      </p>
    </section>
  );
}

export default function LocalizationReport(props) {
  const { ctx, data } = props;
  return (
    <StandardTaskShell
      {...props}
      presentation={buildLocalizationPresentation({ ctx, data })}
      overview={ctx.hasCompletedResult ? <LocaleComparison data={data} ctx={ctx} /> : null}
      details={<ResultEvidence task={ctx.task} evidence={data?.evidence} hideSummaryStrip />}
    />
  );
}
