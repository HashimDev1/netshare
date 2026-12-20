/**
 * CheckList: pass/warn/fail checks, failures first, with an "x of y passed" header.
 *
 * Props:
 *   checks      array of { id, label, status, detail?, recommendation?, reference? }
 *               status: 'pass' | 'warn' | 'fail' | 'unknown' (anything else = unknown)
 *               recommendation renders as a muted "How to fix" line.
 *               reference: http(s) URL (rendered as a link) or plain text.
 *   title       optional section title (default "Checks")
 *   emptyText   text when there are no checks (default "No checks were reported.")
 *
 * "y" counts evaluated checks only: unknown checks are reported as "not measured"
 * and are never counted as passed or failed.
 */
import { AlertTriangle, CheckCircle2, HelpCircle, XCircle } from "lucide-react";
import "./results.css";
import { CHECK_STATUS_TONE, toneStyle } from "./tones";
import { normalizeCheckStatus, sortChecks, summarizeChecks } from "../../../pages/client/resultScoring";

const STATUS_META = {
  pass: { Icon: CheckCircle2, text: "Pass" },
  warn: { Icon: AlertTriangle, text: "Warning" },
  fail: { Icon: XCircle, text: "Fail" },
  unknown: { Icon: HelpCircle, text: "Not measured" },
};

const safeHttpUrl = (value) => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
};

function Reference({ value }) {
  const href = safeHttpUrl(value);
  return (
    <p className="ns-res-check-ref">
      <strong>Reference: </strong>
      {href ? <a href={href} target="_blank" rel="noopener noreferrer">{value}</a> : value}
    </p>
  );
}

export default function CheckList({ checks = [], title = "Checks", emptyText = "No checks were reported." }) {
  const ordered = sortChecks(checks).filter((c) => c && typeof c === "object");
  const summary = summarizeChecks(ordered);

  let headerText;
  if (summary.evaluated > 0) {
    headerText = `${summary.passed} of ${summary.evaluated} passed`;
    if (summary.unknown > 0) headerText += ` · ${summary.unknown} not measured`;
  } else if (summary.total > 0) {
    headerText = `${summary.total} not measured`;
  }

  return (
    <section aria-label={title}>
      <div className="ns-res-section-head">
        <h3 className="ns-res-section-title">{title}</h3>
        {headerText && <span className="ns-res-section-meta">{headerText}</span>}
      </div>
      {ordered.length === 0 ? (
        <p className="ns-res-empty">{emptyText}</p>
      ) : (
        <ul className="ns-res-checks">
          {ordered.map((check, index) => {
            const status = normalizeCheckStatus(check.status);
            const { Icon, text } = STATUS_META[status];
            return (
              <li key={check.id ?? index} className="ns-res-check" style={toneStyle(CHECK_STATUS_TONE[status])}>
                <span className="ns-res-check-icon">
                  <Icon size={16} aria-hidden="true" focusable="false" />
                </span>
                <div>
                  <span className="ns-res-check-label">{check.label}</span>
                  <span className="ns-res-check-status">{text}</span>
                  {check.detail && <p className="ns-res-check-detail">{check.detail}</p>}
                  {check.recommendation && (
                    <p className="ns-res-check-fix"><strong>How to fix: </strong>{check.recommendation}</p>
                  )}
                  {check.reference && <Reference value={check.reference} />}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
