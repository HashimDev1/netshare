/**
 * Seal: large round seal with a letter grade or a 0-100 score, and a small caption.
 *
 * Props:
 *   value    'A'-'F' (optional + or -, also the typographic minus) or a number 0-100, as returned by the API.
 *            Missing or invalid values show "—" and are never clamped or guessed.
 *   caption  small text under the value ("Grade", "Speed score")
 *   tone     optional; default from the value
 *   text     short status word instead of a value ("UP", "HIGH", "#3"). Needs `tone`.
 */
import "./signature.css";
import { toneStyle } from "../tones";
import { normalizeGrade, normalizeScore, toneFromGrade, toneFromScore } from "../../../../pages/client/resultScoring";

export default function Seal({ value = null, caption = null, tone = null, text = null }) {
  const grade = normalizeGrade(value);
  const score = normalizeScore(value);
  const known = text || grade || score !== null;
  const shown = text || (grade ? grade.replace("-", "\u2212") : score !== null ? String(Math.round(score)) : "—");
  const shownTone = known ? (tone || (grade ? toneFromGrade(grade) : score !== null ? toneFromScore(score) : "neutral")) : "neutral";
  const smallText = known ? caption : "Not enough data";
  const name = !known ? "Not enough data" : text ? text : grade ? `grade ${grade.replace("-", " minus").replace("+", " plus")}` : `score ${shown} out of 100`;
  return (
    <div className={`ns-sig-seal${known ? "" : " is-empty"}${shown.length > 3 ? " is-long" : ""}`} style={toneStyle(shownTone)} role="img" aria-label={[known && caption, name].filter(Boolean).join(": ")}>
      <strong aria-hidden="true">{shown}</strong>
      {smallText && <small aria-hidden="true">{smallText}</small>}
    </div>
  );
}
