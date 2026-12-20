/**
 * IssueList: findings sorted by severity (most severe first).
 *
 * Props:
 *   issues     array of { id?, severity, title, tags?: string[], observed?, fix? }
 *              severity: critical|high|serious|medium|moderate|low|minor|info; anything
 *              else is shown as "Unclassified" and sorted last (never guessed).
 *   title      section title (default "Issues")
 *   emptyText  text when there are no issues
 */
import "./results.css";
import { normalizeSeverity, sortIssues, toneForSeverity } from "./helpers";
import { toneStyle } from "./tones";

const label = (severity) => {
  const s = normalizeSeverity(severity);
  return s === "unknown" ? "Unclassified" : s.charAt(0).toUpperCase() + s.slice(1);
};

export default function IssueList({ issues = [], title = "Issues", emptyText = "No issues were found." }) {
  const ordered = sortIssues(issues);
  return (
    <section aria-label={title}>
      <div className="ns-res-section-head">
        <h3 className="ns-res-section-title">{title}</h3>
        {ordered.length > 0 && <span className="ns-res-section-meta">{ordered.length} {ordered.length === 1 ? "issue" : "issues"}</span>}
      </div>
      {ordered.length === 0 ? (
        <p className="ns-res-empty">{emptyText}</p>
      ) : (
        <ul className="ns-res-issues">
          {ordered.map((issue, index) => (
            <li key={issue.id ?? index} className="ns-res-issue" style={toneStyle(toneForSeverity(issue.severity), 12)}>
              <span className="ns-res-issue-sev">{label(issue.severity)}</span>
              <div className="ns-res-issue-body">
                <span className="ns-res-issue-title">
                  {issue.title || "Untitled issue"}
                  {Array.isArray(issue.tags) && issue.tags.filter(Boolean).map((tag) => (
                    <span key={tag} className="ns-res-tag is-inline">{tag}</span>
                  ))}
                </span>
                {issue.observed && <p className="ns-res-issue-field">We observed: {issue.observed}</p>}
                {issue.fix && <p className="ns-res-issue-field is-fix"><strong>Fix: </strong>{issue.fix}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
