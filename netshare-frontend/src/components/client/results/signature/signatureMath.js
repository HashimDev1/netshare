/**
 * Pure maths for the signature views (components/client/results/signature/*). No React, no I/O.
 *
 * Honesty rule: a value is measured only when it is a finite number. Anything else gives null, so a
 * component can say "Not measured" instead of drawing a zero.
 */

export const isMeasured = (value) => typeof value === 'number' && Number.isFinite(value);

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Tone from two limits. Lower is better by default: value <= good is good, value <= warn is warn, more is bad.
 * With higherIsBetter the comparison is reversed. No value or no limits gives 'neutral'.
 */
export const toneFromThresholds = (value, thresholds, { higherIsBetter = false } = {}) => {
  if (!isMeasured(value) || !isMeasured(thresholds?.good) || !isMeasured(thresholds?.warn)) return 'neutral';
  const within = (limit) => (higherIsBetter ? value >= limit : value <= limit);
  if (within(thresholds.good)) return 'good';
  return within(thresholds.warn) ? 'warn' : 'bad';
};

// ── Gauge ─────────────────────────────────────────────────────────────────────

/**
 * Position of a value on a half-circle gauge from 0 (left) to max (right).
 * angle runs from -90 (left) through 0 (top) to 90 (right). Values above max stop at the right end
 * and set `overflow`, so the needle never leaves the scale.
 */
export const gaugePosition = (value, max) => {
  if (!isMeasured(value) || !isMeasured(max) || max <= 0) return null;
  const fraction = clamp(value / max, 0, 1);
  return { fraction, angle: fraction * 180 - 90, overflow: value > max };
};

const round = (value) => Math.round(value * 100) / 100;

/** SVG path of a half-circle arc between two fractions (0 = left end, 1 = right end). */
export const gaugeArc = (from, to, { cx = 100, cy = 100, r = 80 } = {}) => {
  const point = (fraction) => {
    const radians = Math.PI * (1 - clamp(fraction, 0, 1));
    return `${round(cx + r * Math.cos(radians))} ${round(cy - r * Math.sin(radians))}`;
  };
  return `M ${point(from)} A ${r} ${r} 0 0 1 ${point(to)}`;
};

// ── Ribbon ────────────────────────────────────────────────────────────────────

/**
 * Places timeline markers by time. Each label goes into the first lane where it does not touch the
 * label before it. labelWidth is the label's width in percent of the ribbon.
 * Markers without a time are returned in `missing` and never placed.
 */
export const ribbonPositions = (markers, { max = null, labelWidth = 20 } = {}) => {
  const list = (Array.isArray(markers) ? markers : []).filter((marker) => marker && typeof marker === 'object');
  const placed = list.filter((marker) => isMeasured(marker.seconds) && marker.seconds >= 0).sort((a, b) => a.seconds - b.seconds);
  const missing = list.filter((marker) => !placed.includes(marker));
  if (!placed.length) return { items: [], missing, max: null, lanes: 0 };
  const longest = placed[placed.length - 1].seconds;
  const scale = Math.max(isMeasured(max) ? max : 0, longest) || 1;
  const laneEnds = [];
  const items = placed.map((marker) => {
    const percent = clamp((marker.seconds / scale) * 100, 0, 100);
    const align = percent < labelWidth / 2 ? 'start' : percent > 100 - labelWidth / 2 ? 'end' : 'center';
    const start = align === 'start' ? percent : align === 'end' ? percent - labelWidth : percent - labelWidth / 2;
    let lane = laneEnds.findIndex((end) => end <= start);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = start + labelWidth;
    return { ...marker, percent: round(percent), align, lane };
  });
  return { items, missing, max: scale, lanes: laneEnds.length };
};

// ── Price ladder ──────────────────────────────────────────────────────────────

/**
 * Rungs from the highest value (top, offset 0) to the lowest. The space between two rungs follows their
 * difference in value, but is never smaller than minGap, so labels stay readable. `height` is the space
 * the values would like; the result is taller when many values are close together.
 * Items without a value are returned in `missing`.
 */
export const ladderPositions = (items, { height = 220, minGap = 44 } = {}) => {
  const list = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === 'object');
  const priced = list.filter((item) => isMeasured(item.value)).sort((a, b) => b.value - a.value);
  const missing = list.filter((item) => !isMeasured(item.value));
  if (!priced.length) return { rungs: [], missing, height: 0 };
  const range = priced[0].value - priced[priced.length - 1].value;
  let offset = 0;
  const rungs = priced.map((item, index) => {
    if (index > 0) {
      const share = range > 0 ? ((priced[index - 1].value - item.value) / range) * height : 0;
      offset += Math.max(minGap, share);
    }
    return { ...item, offset: round(offset) };
  });
  return { rungs, missing, height: round(offset) };
};

// ── Days left ─────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
const toTime = (value) => (value === null || value === undefined || value === '' ? NaN : new Date(value).getTime());

/**
 * Days left and the share of the validity period that is left (0 to 1).
 * Give either daysLeft (and totalDays when known), or validFrom / validTo. fraction is null when the
 * total is unknown: the ring then shows the number without a filled part.
 */
export const daysLeftInfo = ({ daysLeft = null, totalDays = null, validFrom = null, validTo = null, now = Date.now() } = {}) => {
  const end = toTime(validTo);
  const start = toTime(validFrom);
  const days = isMeasured(daysLeft) ? Math.trunc(daysLeft) : Number.isFinite(end) ? Math.floor((end - toTime(now)) / DAY_MS) : null;
  if (days === null) return null;
  const total = isMeasured(totalDays) ? totalDays : Number.isFinite(end) && Number.isFinite(start) ? Math.round((end - start) / DAY_MS) : null;
  const hasTotal = isMeasured(total) && total > 0;
  return {
    days,
    total: hasTotal ? total : null,
    fraction: hasTotal ? clamp(days / total, 0, 1) : null,
    expired: days < 0,
  };
};

// ── Before / after slider ─────────────────────────────────────────────────────

/** A slider position in whole percent. Unusable input goes back to the fallback. */
export const clampSlider = (value, fallback = 50) => (isMeasured(value) ? Math.round(clamp(value, 0, 100)) : fallback);

/** Position of a pointer inside the pane; null when the pane has no width yet. */
export const sliderFromPointer = (clientX, rect) =>
  (isMeasured(clientX) && rect?.width > 0 ? clampSlider(((clientX - rect.left) / rect.width) * 100) : null);

/** New position for a key press, or null when the key does not move the slider. */
export const sliderFromKey = (key, value, { step = 5, pageStep = 20 } = {}) => {
  const current = clampSlider(value);
  const moves = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step, PageDown: -pageStep, PageUp: pageStep };
  if (key === 'Home') return 0;
  if (key === 'End') return 100;
  return key in moves ? clampSlider(current + moves[key]) : null;
};
