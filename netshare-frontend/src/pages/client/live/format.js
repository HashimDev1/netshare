/** "40 s", "12 min", "3 h 20 min", "11 days". */
export function span(ms) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return d < 3 && h % 24 ? `${d} d ${h % 24} h` : `${d} day${d === 1 ? "" : "s"}`;
}

export const ago = (ms) => (Number.isFinite(ms) ? (ms < 5000 ? "just now" : `${span(ms)} ago`) : "not recorded");

/** Room two time labels need on one axis before they run into each other. */
export const AXIS_PAIR_PX = 250;

export const clock = (value, { day = true } = {}) => {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "Time not recorded";
  return date.toLocaleString([], { ...(day ? { month: "short", day: "numeric" } : {}), hour: "2-digit", minute: "2-digit" });
};
