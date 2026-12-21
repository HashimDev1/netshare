/**
 * Ribbon: horizontal timeline of a page load. Each marker sits at its real time.
 *
 * Props:
 *   title       heading ("What a visitor sees, second by second")
 *   markers     array of { id, label, seconds, thresholds?, technical?, tone? }
 *               thresholds { good, warn } in seconds colour the marker; `tone` overrides them.
 *               A marker without a time is listed as "Not measured", never placed.
 *   max         optional end of the scale in seconds (default: the last marker)
 *   thresholds  default { good, warn } for markers without their own
 *
 * On a narrow ribbon the labels become a list under the line, so they never overlap.
 */
import "./signature.css";
import { NOT_MEASURED } from "../helpers";
import { toneStyle } from "../tones";
import { ribbonPositions, toneFromThresholds } from "./signatureMath";

const STATUS = { good: "Good", warn: "Slow", bad: "Too slow", neutral: null };
const formatSeconds = (value) => `${value.toFixed(value < 10 ? 1 : 0)} s`;

export default function Ribbon({ title = null, markers = [], max = null, thresholds = null }) {
  const { items, missing, max: end, lanes } = ribbonPositions(markers, { max });
  return (
    <section className="ns-sig-ribbon" aria-label={title || "Timeline"}>
      {title && <h3 className="ns-sig-heading">{title}</h3>}
      {items.length === 0 ? (
        <p className="ns-sig-note">No timings were measured on this run.</p>
      ) : (
        <>
          <ol className="ns-sig-ribbon-track" style={{ "--ns-sig-lanes": lanes }}>
            {items.map((item, index) => {
              const tone = item.tone || toneFromThresholds(item.seconds, item.thresholds || thresholds);
              return (
                <li
                  key={item.id ?? index}
                  className={`ns-sig-ribbon-item is-${item.align}`}
                  style={{ ...toneStyle(tone), "--ns-sig-at": `${item.percent}%`, "--ns-sig-lane": item.lane }}
                >
                  <span className="ns-sig-ribbon-dot" aria-hidden="true" />
                  <span className="ns-sig-ribbon-label">
                    <strong>{formatSeconds(item.seconds)}</strong>
                    {STATUS[tone] && <span className="ns-sig-status">{STATUS[tone]}</span>}
                    <span>{item.label}</span>
                    {item.technical && <small>{item.technical}</small>}
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="ns-sig-ribbon-axis" aria-hidden="true"><span>0 s</span><span>{formatSeconds(end)}</span></p>
        </>
      )}
      {missing.length > 0 && items.length > 0 && (
        <p className="ns-sig-note">{NOT_MEASURED}: {missing.map((item) => item.label).filter(Boolean).join(", ")}.</p>
      )}
    </section>
  );
}
