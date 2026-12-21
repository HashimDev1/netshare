/**
 * DaysLeftRing: ring that empties as a certificate gets closer to its end date.
 *
 * Props:
 *   daysLeft, totalDays  numbers from the API, or
 *   validFrom, validTo   dates (used when daysLeft is not given)
 *   thresholds           { good, warn } in days (default 30 and 7): 30 days or more is good
 *   caption              small text under the ring ("Expires 14 Mar 2027")
 *   now                  for tests
 *
 * Without a total the number is shown and the ring stays empty: the share left is unknown.
 */
import "./signature.css";
import { NOT_MEASURED } from "../helpers";
import { toneStyle } from "../tones";
import { daysLeftInfo, toneFromThresholds } from "./signatureMath";

const RADIUS = 52;
const LENGTH = 2 * Math.PI * RADIUS;
const STATUS = { good: "Plenty of time", warn: "Renew soon", bad: "Renew now", neutral: null };
const dayWord = (count) => (Math.abs(count) === 1 ? "day" : "days");

export default function DaysLeftRing({
  daysLeft = null,
  totalDays = null,
  validFrom = null,
  validTo = null,
  thresholds = { good: 30, warn: 7 },
  caption = null,
  now,
}) {
  const info = daysLeftInfo({ daysLeft, totalDays, validFrom, validTo, now });
  const tone = info ? toneFromThresholds(info.days, thresholds, { higherIsBetter: true }) : "neutral";
  let status = STATUS[tone];
  let unit = NOT_MEASURED;
  if (info?.expired) {
    status = "Expired";
    unit = `${dayWord(info.days)} ago`;
  } else if (info) {
    unit = `${dayWord(info.days)} left`;
  }
  return (
    <figure className="ns-sig-ring" style={toneStyle(tone)}>
      <div className="ns-sig-ring-picture">
        <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
          <circle className={`ns-sig-ring-track${info?.fraction == null ? " is-unknown" : ""}`} cx="60" cy="60" r={RADIUS} />
          {info?.fraction > 0 && (
            <circle className="ns-sig-ring-value" cx="60" cy="60" r={RADIUS} strokeDasharray={`${info.fraction * LENGTH} ${LENGTH}`} transform="rotate(-90 60 60)" />
          )}
        </svg>
        <p className="ns-sig-ring-text">
          <strong>{info ? Math.abs(info.days) : "—"}</strong>
          <span>{unit}</span>
        </p>
      </div>
      <figcaption>
        {status && <span className="ns-sig-status">{status}</span>}
        {info?.total && <span className="ns-sig-small">Valid for {info.total} {dayWord(info.total)} in total</span>}
        {caption && <span className="ns-sig-small">{caption}</span>}
      </figcaption>
    </figure>
  );
}
