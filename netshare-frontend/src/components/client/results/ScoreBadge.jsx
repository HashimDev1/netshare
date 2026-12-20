/**
 * ScoreBadge: a circular (or square) badge showing a letter grade or a 0–100 score.
 *
 * Props:
 *   value   'A'–'F' (optional +/-) or a number 0–100, exactly as returned by the API.
 *           null / undefined render "—" with "Not enough data". An invalid value
 *           (e.g. 140, 'E', '85') renders "—" with "Score unavailable"; it is never
 *           clamped or coerced.
 *   label   caption under the badge, e.g. "Accessibility" (default: none)
 *   tone    'good' | 'warn' | 'bad' | 'neutral'; defaults to a tone derived from the
 *           value (A/B or 90+ good, C or 50–89 warn, D/F or <50 bad)
 *   shape   'circle' (default) | 'square'
 *   size    'sm' | 'md' (default) | 'lg'
 */
import "./results.css";
import { toneStyle } from "./tones";
import { normalizeGrade, normalizeScore, toneFromGrade, toneFromScore } from "../../../pages/client/resultScoring";

export default function ScoreBadge({ value, label = null, tone, shape = "circle", size = "md" }) {
  const missing = value === null || value === undefined;
  const grade = typeof value === "string" ? normalizeGrade(value) : null;
  const score = typeof value === "number" ? normalizeScore(value) : null;

  let display = "—";
  let caption = label;
  let derivedTone = "neutral";
  if (grade) {
    display = grade;
    derivedTone = toneFromGrade(grade);
  } else if (score !== null) {
    display = String(Math.round(score));
    derivedTone = toneFromScore(score);
  } else {
    caption = missing ? "Not enough data" : "Score unavailable";
  }
  const valid = Boolean(grade) || score !== null;
  const shownTone = valid ? (tone || derivedTone) : "neutral";
  // Short captions ("Grade", "62%") sit inside the badge, as in the mock-ups; long ones go below.
  const captionInside = valid && size !== "sm" && typeof caption === "string" && caption.length <= 12;

  const accessibleName = grade
    ? `${label ? `${label}: ` : ""}grade ${grade}`
    : score !== null
      ? `${label ? `${label}: ` : ""}score ${display} out of 100`
      : `${label ? `${label}: ` : ""}${caption}`;

  return (
    <div className="ns-res-score" style={toneStyle(shownTone, 12)} role="img" aria-label={accessibleName}>
      <span
        className={`ns-res-score-mark size-${size}${shape === "square" ? " is-square" : ""}${valid ? "" : " is-empty"}`}
        aria-hidden="true"
      >
        {display}
        {captionInside && <small className="ns-res-score-inner">{caption}</small>}
      </span>
      {caption && !captionInside && <span className="ns-res-score-label" aria-hidden="true">{caption}</span>}
    </div>
  );
}
