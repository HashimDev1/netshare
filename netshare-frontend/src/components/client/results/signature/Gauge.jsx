/**
 * Gauge: half-circle gauge for one measurement.
 *
 * Props:
 *   label           what it means for a visitor ("Main image appears after")
 *   value           the measured number, or null ("Not measured")
 *   display         the value as shown ("4.1 s"); default String(value)
 *   max             right end of the scale
 *   thresholds      { good, warn } in the same unit as value
 *   higherIsBetter  true when a larger value is better (default false)
 *   caption         limit in words ("Good under 2.5 s")
 *   technical       technical name in small print ("Largest Contentful Paint, 75th percentile")
 */
import "./signature.css";
import { NOT_MEASURED } from "../helpers";
import { toneStyle } from "../tones";
import { gaugeArc, gaugePosition, toneFromThresholds } from "./signatureMath";

const STATUS = { good: "Good", warn: "Needs work", bad: "Poor", neutral: null };

export default function Gauge({ label, value = null, display = null, max, thresholds = null, higherIsBetter = false, caption = null, technical = null }) {
  const position = gaugePosition(value, max);
  const tone = position ? toneFromThresholds(value, thresholds, { higherIsBetter }) : "neutral";
  return (
    <figure className={`ns-sig-gauge${position ? "" : " is-empty"}`} style={toneStyle(tone)}>
      <svg viewBox="0 0 200 112" aria-hidden="true" focusable="false">
        <path className="ns-sig-gauge-track" d={gaugeArc(0, 1)} />
        {position && position.fraction > 0 && <path className="ns-sig-gauge-value" d={gaugeArc(0, position.fraction)} />}
        {position && (
          <line className="ns-sig-gauge-needle" x1="100" y1="100" x2="100" y2="36" transform={`rotate(${position.angle} 100 100)`} />
        )}
      </svg>
      <figcaption>
        <strong className="ns-sig-gauge-number">{position ? (display ?? String(value)) : NOT_MEASURED}</strong>
        {position && STATUS[tone] && <span className="ns-sig-status">{STATUS[tone]}</span>}
        {label && <span className="ns-sig-gauge-label">{label}</span>}
        {caption && <span className="ns-sig-small">{caption}</span>}
        {technical && <span className="ns-sig-small">{technical}</span>}
      </figcaption>
    </figure>
  );
}
