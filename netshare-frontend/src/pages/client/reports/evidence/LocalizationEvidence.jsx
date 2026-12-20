/** Localization evidence block (Track A). Moved unchanged from ResultEvidence.jsx. */
import JsonStructuredViewer from '../../../../components/client/JsonStructuredViewer';
import { Metric } from '../../ResultEvidence';

export default function LocalizationEvidence({ evidence, hideSummaryStrip = false }) {
  const rows = evidence.executions || [];

        const l10nSummary = evidence.localizationSummary || {};
        const l10nWarnings = Array.isArray(l10nSummary.warnings) ? l10nSummary.warnings : [];
        const latestL10n = [...rows].reverse().find(r => r.serviceEvidence)?.serviceEvidence || null;
        return <section className="ev-panel">
          <div className="ev-panel-heading"><h2>Localization observations</h2><span>Observed language: {evidence.languages?.length ? evidence.languages.join(', ') : 'Not recorded'}</span></div>
          {!hideSummaryStrip && (
            <div className="ev-metrics" style={{ marginTop: 10, marginBottom: 10 }}>
              <Metric label="HTML lang" value={latestL10n?.htmlLanguage || l10nSummary.htmlLanguages?.[0] || 'Not declared'} />
              <Metric label="Content-Language" value={latestL10n?.contentLanguage || l10nSummary.contentLanguages?.[0] || 'Not declared'} />
              <Metric label="Text direction" value={latestL10n?.textDirection || l10nSummary.textDirection || 'Not declared'} />
              <Metric label="Hreflang alternates" value={String(l10nSummary.hreflangCount ?? latestL10n?.hreflangCount ?? 0)} />
            </div>
          )}
          {l10nWarnings.length > 0 && (
            <div className="ev-notice" role="status" style={{ marginTop: 8 }}>
              {l10nWarnings.map((w, idx) => <div key={idx}>{w}</div>)}
            </div>
          )}
          {rows.length > 0 && (
            <div className="ev-table-scroll" style={{ marginTop: 10 }}>
              <table className="ev-table">
                <thead><tr><th>Run</th><th>Content-Type</th><th>Content-Language</th><th>HTML lang</th><th>Meta lang</th><th>Dir</th><th>Hreflang</th></tr></thead>
                <tbody>
                  {rows.map((row, idx) => (
                    <tr key={idx}>
                      <td>#{row.execution ?? idx + 1}</td>
                      <td>{row.contentType || '—'}</td>
                      <td>{row.serviceEvidence?.contentLanguage || '—'}</td>
                      <td>{row.serviceEvidence?.htmlLanguage || '—'}</td>
                      <td>{row.serviceEvidence?.metaLanguage || '—'}</td>
                      <td>{row.serviceEvidence?.textDirection || '—'}</td>
                      <td>{row.serviceEvidence?.hreflangCount ?? '—'}{Array.isArray(row.serviceEvidence?.hreflangLocales) && row.serviceEvidence.hreflangLocales.length > 0 ? ` (${row.serviceEvidence.hreflangLocales.join(', ')})` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="ev-note" style={{ marginTop: 10 }}>Static HTTP header and HTML inspection only — does not evaluate client-side i18n bundles or translation quality.</p>
          <details style={{ marginTop: 10 }}>
            <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--ps-text-secondary)' }}>Advanced Details (Response Headers &amp; Localization Metadata)</summary>
            <div style={{ marginTop: 10 }}>
              <JsonStructuredViewer
                title="Localization Headers"
                data={rows.map(row => ({
                  execution: row.execution,
                  contentType: row.contentType,
                  contentLanguage: row.serviceEvidence?.contentLanguage ?? null,
                  htmlLanguage: row.serviceEvidence?.htmlLanguage ?? null,
                  metaLanguage: row.serviceEvidence?.metaLanguage ?? null,
                  textDirection: row.serviceEvidence?.textDirection ?? null,
                  hreflangCount: row.serviceEvidence?.hreflangCount ?? null,
                  hreflangLocales: row.serviceEvidence?.hreflangLocales ?? [],
                }))}
                advancedLabel="Raw Localization JSON"
              />
            </div>
          </details>
        </section>;
      }
