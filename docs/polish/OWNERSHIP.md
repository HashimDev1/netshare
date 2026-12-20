# Result pages: file ownership for parallel polish work

Two tracks work on the client result pages at the same time. Each track edits **only its own
files**. Anything listed under "Frozen shared files" is changed by neither track; if a track
needs a change there, it writes a request in its REQUESTS file (see the end of this document).

All paths are relative to `netshare-frontend/`. Follow `AGENTS.md`: reuse the `--ps-*` tokens
and shared components, no page-specific palettes, gradients or nested floating wrappers.
Per-service CSS uses its own class prefix (`.rp-perf-`, `.rp-fetch-`, `.rp-a11y-`, `.rp-l10n-`,
`.rp-bpi-`, `.rp-ssl-`), so styles never leak between services.

## Track A: Performance, Public Data Fetch, Accessibility, Localization, Browser Inspect

| Service | Files |
|---|---|
| Performance (`performance_testing`) | `src/pages/client/reports/PerformanceReport.jsx`, `reports/PerformanceReport.css`, `reports/evidence/PerformanceEvidence.jsx`, `src/pages/client/PerformanceTaskReport.jsx`, `PerformanceTaskReport.css`, `PerformanceDetails.jsx`, `PerformanceDetails.css`, `EvidenceChart.jsx`, `performanceReport.js`, `performanceReport.test.js`, `tests/performanceReportView.test.js` |
| Public Data Fetch / Intelligence Document Fetch | `reports/PublicFetchReport.jsx`, `reports/PublicFetchReport.css`, `src/pages/client/PublicFetchViewer.jsx`, `publicDataFetchView.js`, `publicDataFetchView.test.js`, `readerHtmlParser*.js` |
| Accessibility (`accessibility_testing`) | `reports/AccessibilityReport.jsx`, `reports/AccessibilityReport.css`, `reports/evidence/AccessibilityEvidence.jsx`, `src/pages/client/AccessibilityResultView.jsx`, `AccessibilityResultView.css`, `accessibilityView.js`, `accessibilityView.test.js` |
| Localization (`localization_testing`) | `reports/LocalizationReport.jsx`, `reports/LocalizationReport.css`, `reports/evidence/LocalizationEvidence.jsx` |
| Browser Inspect (`BROWSER_PAGE_INSPECT`) | `reports/BrowserInspectReport.jsx`, `reports/BrowserInspectReport.css`, `src/pages/client/BrowserPageInspectResult.jsx`, `browserPageInspectView.js`, `browserPageInspectView.test.js` |

(`reports/` = `src/pages/client/reports/`.)

## Track B: Uptime, Content Change, E-commerce, SSL monitor, SSL check

| Service | Files |
|---|---|
| Regional uptime monitor | `src/pages/client/UptimeMonitorDetails.jsx`, `UptimeMonitorDetails.css`, `UptimeMonitors.jsx`, `UptimeMonitors.css`, `CreateUptimeMonitor.jsx`, `CreateUptimeMonitor.css`, `regionalUptimeView.js`, `regionalUptimeView.test.js` |
| Content change monitor | `ContentChangeMonitorDetails.jsx`, `ContentChangeMonitorDetails.css`, `ContentChangeMonitors.jsx`, `ContentChangeMonitors.css`, `CreateContentChangeMonitor.jsx`, `CreateContentChangeMonitor.css`, `contentChangeMonitorView.js`, `contentChangeMonitorView.test.js` |
| E-commerce monitor | `EcommerceMonitorDetails.jsx`, `EcommerceMonitorDetails.css`, `EcommerceMonitors.jsx`, `EcommerceMonitors.css`, `CreateEcommerceMonitor.jsx`, `ecommerceMonitorView.js`, `ecommerceMonitorView.test.js` |
| SSL certificate monitor | `SslMonitorDetails.jsx`, `SslMonitorDetails.css`, `SslMonitors.jsx`, `CreateSslMonitor.jsx`, `sslMonitorView.js`, `sslMonitorView.test.js` |
| SSL certificate check (one-off task) | `reports/SslCheckReport.jsx`, `reports/SslCheckReport.css`, `reports/evidence/SslEvidence.jsx` |
| Monitor history evidence | `src/pages/client/monitors/MonitorEvidence.jsx` |

(Monitor pages live in `src/pages/client/`. `EcommerceMonitors.css` is still imported by the list
and create pages; the details pages now have their own copies.)

## Frozen shared files (neither track edits these)

- Page shell and routing: `src/pages/client/TaskDetails.jsx`, `TaskDetails.css`, `src/layouts/ClientLayout.jsx`, `ClientLayout.css`, `src/styles/clientShared.css`, `src/styles/theme.css`, `src/styles/lightTheme.css`
- Shared report pieces: `src/pages/client/reports/shared/*` (`reportContext.js`, `StandardTaskShell.jsx`, `ReportHeaderActions.jsx`, `ExecutionProgress.jsx`, `AdvancedExecutionDetails.jsx`, `HistoryTab.jsx`), `reports/GenericTaskReport.jsx`, `reports/GenericTaskReport.css`
- Shared evidence: `src/pages/client/ResultEvidence.jsx` (`ResultEvidence`, `Metric`, re-exports `EvidenceChart` and `MonitorEvidence`), `ResultEvidence.css`, `resultFormatting.js`, `resultScoring.js`, `resultScoring.test.js`
- Shared result components: `src/components/client/results/*` (including `helpers.js`, `helpers.test.js`, `results.css`, `tones.js`)
- Shell and actions: `src/components/client/ServiceResultShell.jsx`, `ServiceResultShell.css`, `ServiceResultActionsBar.jsx`, `ServiceAiInsightCard.jsx`, `ConsolidatedReportCard.jsx`, `ServiceDomainResultPanels.jsx`, `ResultVisuals.jsx`, `JsonStructuredViewer.jsx`
- Demo and fixtures: `src/pages/client/ResultsDemo.jsx`, `resultsDemoFixtures.js`
- Monitor export helpers: `src/pages/client/monitorExport.js`

Rules that apply to everyone:
- One action row per result page, in the header (Download PDF / CSV / Ask AI / Save to project), via
  `ServiceResultShell` `headerActions`; scope notes go in the shell's `footnote` prop.
- Billing shown to a client always goes through `clientBillingRows()` (`components/client/results/helpers.js`).
- Never show a value that is not in the API response; missing values read "Not measured".

## Requesting a change to a frozen file

Write the request in `docs/polish/REQUESTS-track-a.md` or `REQUESTS-track-b.md`: file, what you
need, why, and the smallest API (prop/function) that would do it. Changes to frozen files are
made once, by whoever coordinates both tracks, and announced to both.
