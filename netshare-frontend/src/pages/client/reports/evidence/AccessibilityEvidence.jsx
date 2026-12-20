/** Accessibility evidence block (Track A). Moved unchanged from ResultEvidence.jsx. */
import { Metric } from '../../ResultEvidence';

export default function AccessibilityEvidence({ task, evidence }) {
  const rows = evidence.executions || [];
  const code = evidence.httpStatus;

        const latestAcc = [...rows].reverse().find(r => r.serviceEvidence)?.serviceEvidence || null;
        const a11ySummary = evidence.accessibilitySummary || {};
        const a11yIssues = Array.isArray(a11ySummary.issues) ? a11ySummary.issues : [];
        return <section className="ev-panel">
          <h2>Accessibility observation</h2>
          <p>{code > 0 ? `The target returned HTTP ${code}.` : code === 0 ? 'The request did not receive an HTTP response.' : 'No HTTP reachability evidence was recorded.'} Static HTML inspection only — color contrast, keyboard navigation, and client-rendered scripts are not tested.</p>
          <p>Requested country: {task.targetRegion || 'Not recorded'} · Observed exit country: {evidence.observedExitCountry || 'Not recorded'}{evidence.observedExitCountryCode ? ` (${evidence.observedExitCountryCode})` : ''} · Outcome: {evidence.success == null ? 'Not recorded' : evidence.success ? 'Succeeded' : 'Failed'}</p>
          {latestAcc && (latestAcc.hasHtmlLang !== undefined || latestAcc.hasDocumentTitle !== undefined || latestAcc.imageCount !== undefined) && (
            <div className="ev-metrics" style={{ marginTop: 12 }}>
              <Metric label="HTML lang attribute" value={latestAcc.hasHtmlLang === true ? `Present (${latestAcc.htmlLangValue || 'declared'})` : latestAcc.hasHtmlLang === false ? 'Missing' : 'Not recorded'} />
              <Metric label="Document <title>" value={latestAcc.hasDocumentTitle === true ? 'Present' : latestAcc.hasDocumentTitle === false ? 'Missing' : 'Not recorded'} />
              <Metric label="<main> landmark" value={latestAcc.hasMainLandmark === true ? 'Present' : latestAcc.hasMainLandmark === false ? 'Missing' : 'Not recorded'} />
              <Metric label="<h1> heading" value={latestAcc.hasH1Heading === true ? 'Present' : latestAcc.hasH1Heading === false ? 'Not detected' : 'Not recorded'} />
              <Metric label="Viewport <meta>" value={latestAcc.hasViewportMeta === true ? 'Present' : latestAcc.hasViewportMeta === false ? 'Missing' : 'Not recorded'} />
              <Metric label="Images missing alt" value={latestAcc.imageCount != null ? `${latestAcc.imagesMissingAlt ?? 0} / ${latestAcc.imageCount}` : 'Not recorded'} />
              {(a11ySummary.navCount > 0 || latestAcc.navCount > 0) && <Metric label="<nav> landmarks" value={String(a11ySummary.navCount ?? latestAcc.navCount)} />}
              {(a11ySummary.unlabeledFormFields > 0 || latestAcc.unlabeledFormFields > 0) && <Metric label="Unlabeled form fields" value={String(a11ySummary.unlabeledFormFields ?? latestAcc.unlabeledFormFields)} />}
              {(a11ySummary.positiveTabIndexCount > 0 || latestAcc.positiveTabIndexCount > 0) && <Metric label="Positive tabindex" value={String(a11ySummary.positiveTabIndexCount ?? latestAcc.positiveTabIndexCount)} />}
            </div>
          )}
          {a11yIssues.length > 0 && (
            <div className="ev-notice" role="status" style={{ marginTop: 12 }}>
              <strong>Issues &amp; review items ({a11yIssues.length}):</strong>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {a11yIssues.map((issue, idx) => <li key={idx}>{issue}</li>)}
              </ul>
            </div>
          )}
          <p className="ev-note" style={{ marginTop: 10 }}>Preliminary static structural check only — not a complete WCAG compliance audit.</p>
        </section>;
      }
