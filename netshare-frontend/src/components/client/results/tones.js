/**
 * Shared result tones: the single source of the good / warn / bad / neutral
 * colours used by ServiceResultShell and every components/client/results/* view.
 *
 * Exports (no React):
 *   TONES                         ['good', 'warn', 'bad', 'neutral']
 *   normalizeTone(tone)           -> one of TONES (unknown input -> 'neutral')
 *   toneColor(tone)               -> CSS colour expression built on --ps-* tokens
 *   toneSoftBackground(tone, pct) -> subtle tinted surface for banners / badges
 *   toneStyle(tone, pct)          -> { '--ns-res-tone', '--ns-res-tone-soft' } inline style
 *   CHECK_STATUS_TONE             pass|warn|fail|unknown -> tone
 *   SEVERITY_TONE                 critical|serious|moderate|minor|info -> tone
 *
 * Fallback hex values only apply where the --ps-* tokens are not defined.
 */

export const TONES = Object.freeze(['good', 'warn', 'bad', 'neutral']);

const TONE_COLORS = Object.freeze({
  good: 'var(--ps-emerald, #10b981)',
  warn: 'var(--ps-amber, #f59e0b)',
  bad: 'var(--ps-accent-rose, #f43f5e)',
  neutral: 'var(--ps-text-secondary, #cbd5e1)',
});

export const normalizeTone = (tone) => (TONES.includes(tone) ? tone : 'neutral');

export const toneColor = (tone) => TONE_COLORS[normalizeTone(tone)];

export const toneSoftBackground = (tone, percent = 10) =>
  `color-mix(in srgb, ${toneColor(tone)} ${percent}%, transparent)`;

/** Inline style exposing the tone to results.css as --ns-res-tone / --ns-res-tone-soft. */
export const toneStyle = (tone, softPercent = 10) => ({
  "--ns-res-tone": toneColor(tone),
  "--ns-res-tone-soft": toneSoftBackground(tone, softPercent),
});

export const CHECK_STATUS_TONE = Object.freeze({
  pass: 'good',
  warn: 'warn',
  fail: 'bad',
  unknown: 'neutral',
});

export const SEVERITY_TONE = Object.freeze({
  critical: 'bad',
  serious: 'bad',
  moderate: 'warn',
  minor: 'neutral',
  info: 'neutral',
  unclassified: 'neutral',
});
