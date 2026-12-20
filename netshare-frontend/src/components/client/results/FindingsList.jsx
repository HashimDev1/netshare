/**
 * FindingsList: issues grouped by severity, each group collapsible with a count badge.
 *
 * Props:
 *   findings     array of { id?, severity, title, evidence?, impact?, fix? }
 *                severity: 'critical' | 'serious' | 'moderate' | 'minor' | 'info'
 *                (case-insensitive). Anything else is shown under "Unclassified";
 *                a severity is never guessed.
 *                evidence = what was observed, including the actual measured number.
 *   title        optional section title (default "Findings")
 *   openSeverities  severities expanded initially (default ['critical', 'serious'])
 *   emptyText    text when no findings exist (default "No findings were reported.")
 *
 * Groups use native <details>/<summary>, so they are keyboard accessible and work
 * without client-side state. Empty severity groups are not rendered.
 */
import "./results.css";
import { SEVERITY_TONE, toneStyle } from "./tones";
import { groupFindings } from "../../../pages/client/resultScoring";

const SEVERITY_LABEL = {
  critical: "Critical",
  serious: "Serious",
  moderate: "Moderate",
  minor: "Minor",
  info: "Info",
  unclassified: "Unclassified",
};

export default function FindingsList({
  findings = [],
  title = "Findings",
  openSeverities = ["critical", "serious"],
  emptyText = "No findings were reported.",
}) {
  const groups = groupFindings(findings);
  const total = groups.reduce((sum, g) => sum + g.items.length, 0);

  return (
    <section aria-label={title}>
      <div className="ns-res-section-head">
        <h3 className="ns-res-section-title">{title}</h3>
        {total > 0 && <span className="ns-res-section-meta">{total} {total === 1 ? "finding" : "findings"}</span>}
      </div>
      {groups.length === 0 ? (
        <p className="ns-res-empty">{emptyText}</p>
      ) : (
        <div className="ns-res-findings">
          {groups.map(({ severity, items }) => (
            <details
              key={severity}
              className="ns-res-findings-group"
              style={toneStyle(SEVERITY_TONE[severity], 14)}
              open={openSeverities.includes(severity)}
            >
              <summary>
                <span>{SEVERITY_LABEL[severity]}</span>
                <span className="ns-res-count" aria-label={`${items.length} ${items.length === 1 ? "finding" : "findings"}`}>
                  {items.length}
                </span>
              </summary>
              <ul className="ns-res-findings-items">
                {items.map((finding, index) => (
                  <li key={finding.id ?? index} className="ns-res-finding">
                    <p className="ns-res-finding-title">{finding.title || "Untitled finding"}</p>
                    {finding.evidence && (
                      <p className="ns-res-finding-field"><strong>Observed: </strong>{finding.evidence}</p>
                    )}
                    {finding.impact && (
                      <p className="ns-res-finding-field"><strong>Impact: </strong>{finding.impact}</p>
                    )}
                    {finding.fix && (
                      <p className="ns-res-finding-field"><strong>How to fix: </strong>{finding.fix}</p>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
