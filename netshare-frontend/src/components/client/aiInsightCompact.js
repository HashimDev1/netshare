/**
 * Compact AI summary for ServiceAiInsightCard (compact mode). Pure, no React.
 *
 * Produces at most two short paragraphs from a service insight:
 *   1. key takeaway  (from insight.summary, else the first interpretation)
 *   2. what to do next (the first recommendation)
 * Sentences that only restate collection dates or measured numbers already shown on
 * the page (e.g. "Data was collected on Dec 8", "latency was 196 ms", "1,108 milliseconds",
 * "on December 13, 2026") are dropped.
 */
const RESTATEMENT = new RegExp([
  // "Data was collected/recorded on …"
  String.raw`\b(data|results?|evidence|measurements?|observations?|this (check|test|probe))\b[^.]{0,40}\b(was|were)\s+(collected|captured|recorded|gathered|observed)\b`,
  // numbers with units, incl. thousands separators and spelled-out units ("1,108 milliseconds")
  String.raw`\b\d[\d,]*(\.\d+)?\s?(ms|milliseconds?|s|secs?|seconds?|kb|mb|bytes?|%|percent)(?![a-z])`,
  // calendar dates ("on December 13, 2026", "Dec 8")
  String.raw`\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}(st|nd|rd|th)?\b`,
].join('|'), 'i');
const MAX_SENTENCES = 2;
const MAX_CHARS = 260;

const sentences = (text) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z0-9“"'(])/)
    .map((s) => s.trim())
    .filter(Boolean);

const clip = (text) => (text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1).trimEnd()}…` : text);

const keep = (text) => sentences(text).filter((s) => !RESTATEMENT.test(s)).slice(0, MAX_SENTENCES).join(' ');

export const compactInsightParagraphs = (insight) => {
  if (!insight || typeof insight !== 'object') return { takeaway: null, nextStep: null };
  const interpretations = Array.isArray(insight.interpretations) ? insight.interpretations : [];
  const recommendations = Array.isArray(insight.recommendations) ? insight.recommendations : [];
  const takeaway = keep(insight.summary) || interpretations.map(keep).find(Boolean) || null;
  const nextStep = recommendations.map((r) => sentences(r)[0]).find(Boolean) || null;
  return { takeaway: takeaway ? clip(takeaway) : null, nextStep: nextStep ? clip(nextStep) : null };
};
