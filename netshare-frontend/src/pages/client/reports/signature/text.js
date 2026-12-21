/** Small wording helpers for the signature views of the task reports. Pure: no React, no I/O. */
import { isMeasured } from '../../resultScoring.js';

/** "books.toscrape.com" for a full address; the input itself when it is not an address. */
export const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return String(url || '').trim() || 'this page';
  }
};

/** plural(1, 'image') -> "1 image"; plural(4, 'image') -> "4 images". */
export const plural = (count, one, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** "1 image(s) larger than 200 KB" -> "1 image larger than 200 KB". */
export const resolvePlurals = (text) =>
  String(text ?? '').replace(/\b(\d[\d,]*)((?: [\w-]+)*?) ([\w-]+)\(s\)/g, (_all, count, middle, word) => `${count}${middle} ${word}${count === '1' ? '' : 's'}`);

/** Milliseconds as the short text used in sentences: 159 -> "0.16 s", 4100 -> "4.1 s". Null when not measured. */
export const secondsText = (ms) => {
  if (!isMeasured(ms) || ms < 0) return null;
  const seconds = ms / 1000;
  return `${seconds < 1 ? Number(seconds.toFixed(2)) : seconds.toFixed(1)} s`;
};

/** Date and time in the reader's locale; null when missing or invalid. */
export const dateTimeText = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
};

/** Where a task ran, from the shared report context. */
export const ranFromText = ({ executionSource, verifiedExitRegion, requestedRegion } = {}) => {
  if (executionSource === 'cloud') return 'from the NetShare cloud';
  if (executionSource === 'external') return 'from an external probe';
  if (verifiedExitRegion) return `from ${verifiedExitRegion}`;
  return requestedRegion ? `requested from ${requestedRegion}` : null;
};

/** Status shown next to the breadcrumb. */
export const runStatus = ({ isDone, isFailed }) => {
  if (isDone) return { label: 'Completed', tone: 'good' };
  return isFailed ? { label: 'Did not finish', tone: 'bad' } : { label: 'Running', tone: 'warn' };
};
