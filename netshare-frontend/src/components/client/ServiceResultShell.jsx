import { Link } from "react-router-dom";
import { ArrowLeft, ExternalLink } from "lucide-react";
import ToneIcon from "./results/ToneIcon";
import { normalizeTone, toneColor } from "./results/tones";
import "./ServiceResultShell.css";

/**
 * Unified Editorial Report Shell for all NetShare service result and monitor pages:
 * - Clean document header (breadcrumb, status indicator, report title, target URL, 1-line attribution)
 * - Borderless key metrics strip integrated under optional executive verdict
 * - Underline tab bar: Overview | Detailed Results | History | Sources & Evidence
 *
 * Actions live in ONE row in the header: pass them as `headerActions` (usually a
 * compact ServiceResultActionsBar with Download PDF / CSV as `leadingActions`).
 * `footnote` (string or string[]) renders the scope/limitations note at the bottom.
 * `actionsBar` is kept only for backwards compatibility; new pages should not use it.
 */
export default function ServiceResultShell({
  backTo,
  backLabel = "Back",
  reportTitle = null,
  targetTitle,
  targetUrl,
  serviceTitle,
  statusLabel,
  statusTone = "neutral", // good | warn | bad | neutral
  executiveHeadline = null,
  executiveSummary = null,
  sourceSummary = null,
  costSummary = null,
  scheduleNotice = null,
  lastExecutedAt,
  lastExecutedLabel = "Last executed",
  region,
  regionLabel = "Verified exit",
  headerActions = null,
  metrics = [],
  actionsBar = null,
  footnote = null,
  activeTab = "overview",
  onTabChange,
  tabs = [
    { id: "overview", label: "Overview" },
    { id: "details", label: "Detailed Results" },
    { id: "history", label: "History" },
    { id: "evidence", label: "Sources & Evidence" },
  ],
  children,
}) {
  const footnoteItems = (Array.isArray(footnote) ? footnote : footnote ? [footnote] : []).filter(Boolean);
  // KPI values stay in the inherited text colour unless they carry a real tone.
  const kpiToneStyle = (tone) =>
    normalizeTone(tone) === "neutral" ? undefined : { color: toneColor(tone) };

  const normalizedUrl = targetUrl || (
    typeof targetTitle === "string" && /^https?:\/\//i.test(targetTitle) ? targetTitle : null
  );
  const headingText = reportTitle || targetTitle || serviceTitle;
  const subParts = [
    lastExecutedAt ? `${lastExecutedLabel}: ${lastExecutedAt}` : null,
    region ? `${regionLabel}: ${region}` : null,
    sourceSummary || null,
    costSummary || null,
  ].filter(Boolean);

  return (
    <div className="ns-report-shell">
      <div className="ns-report-topbar">
        <nav className="ns-report-breadcrumb" aria-label="Breadcrumb">
          {backTo && (
            <>
              <Link to={backTo} className="ns-report-back-link">
                <ArrowLeft size={13} /> {backLabel}
              </Link>
              <span aria-hidden="true">/</span>
            </>
          )}
          <span>{serviceTitle}</span>
        </nav>

        <div className="ns-report-header-right">
          {statusLabel && (
            <span className={`ns-report-status ${statusTone}`} style={{ color: toneColor(statusTone) }}>
              <ToneIcon tone={statusTone} size={14} />
              <span>{statusLabel}</span>
            </span>
          )}
        </div>
      </div>

      <div className="ns-report-title-row">
        {/* 22rem basis: the title keeps a readable width and the action row wraps below it. */}
        <div style={{ minWidth: 0, flex: "1 1 22rem" }}>
          <h1 className="ns-report-title">{headingText}</h1>
          {normalizedUrl && (
            <a
              className="ns-report-url"
              href={normalizedUrl}
              target="_blank"
              rel="noreferrer"
            >
              <span>{normalizedUrl}</span>
              <ExternalLink size={12} />
            </a>
          )}
          {subParts.length > 0 && (
            <p className="ns-report-meta">{subParts.join(" · ")}</p>
          )}
        </div>

        {headerActions && (
          <div className="ns-report-toolbar">{headerActions}</div>
        )}
      </div>

      {scheduleNotice && (
        <div className="ns-report-notice" role="note">
          {scheduleNotice}
        </div>
      )}

      {/* Clean Underline Tab Navigation */}
      <div
        role="tablist"
        aria-label={`${serviceTitle} views`}
        className="ns-report-tabs"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onTabChange?.(tab.id)}
              className={`ns-report-tab ${active ? "is-active" : ""}`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Editorial Executive Verdict & Key Metrics Strip on Overview */}
      {activeTab === "overview" && (executiveHeadline || executiveSummary || metrics.length > 0) && (
        <section className="ns-report-section" aria-label="Report summary">
          {executiveHeadline && (
            <h2 className="ns-report-headline">{executiveHeadline}</h2>
          )}
          {executiveSummary && (
            <p className="ns-report-lead" style={!metrics.length ? { marginBottom: 0 } : undefined}>
              {executiveSummary}
            </p>
          )}
          {metrics.length > 0 && (
            <div className="ns-report-kpis">
              {metrics.slice(0, 4).map((m, idx) => (
                <div key={idx} className="ns-report-kpi">
                  <span className="ns-report-kpi-label">{m.label}</span>
                  <strong className={`ns-report-kpi-val ${m.tone || "neutral"}`} style={kpiToneStyle(m.tone)}>
                    {m.value}
                  </strong>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Tab Content */}
      <div>{children}</div>

      {/* Scope / limitations note (the actions themselves are in the header row) */}
      {footnoteItems.length > 0 && (
        <section className="ns-report-actions-bar" aria-label="Report scope">
          <div role="note" className="ns-report-footnote">
            <span style={{ flexShrink: 0, marginTop: 2, display: "inline-flex" }}><ToneIcon tone="warn" size={14} color="var(--ps-amber, #f59e0b)" /></span>
            <div>{footnoteItems.join(" · ")}</div>
          </div>
        </section>
      )}

      {/* Legacy bottom action bar (deprecated: use headerActions) */}
      {actionsBar && (
        <div style={{ marginTop: 4 }}>{actionsBar}</div>
      )}
    </div>
  );
}
