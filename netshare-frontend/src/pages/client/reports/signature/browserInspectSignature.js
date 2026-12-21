/** First screen of the browser page inspection. Pure: no React, no I/O. */
import { formatBytes } from '../../../../components/client/results/helpers.js';
import { isMeasured } from '../../resultScoring.js';
import { plural, secondsText } from './text.js';

export const MAX_RESOURCES = 64;

/** Screens up to this width are drawn in a phone. A wide capture would be cut off there, so it gets a browser window. */
export const isPhoneViewport = (viewport) => isMeasured(viewport?.width) && viewport.width < 768;

/**
 * The renderer counts fetched files. Blocked files are counted apart, and the stored number is capped at the
 * number of fetched ones, so an equal count means "at least this many".
 */
export const blockedText = ({ resourceCount, blockedResourceCount } = {}) => {
  if (!isMeasured(blockedResourceCount)) return null;
  if (blockedResourceCount === 0) return 'None blocked';
  return `${blockedResourceCount >= resourceCount ? 'At least ' : ''}${blockedResourceCount} blocked`;
};

export const describeStatus = (status) => {
  if (!isMeasured(status) || status <= 0) return null;
  if (status < 300) return { text: 'The page answered normally', tone: 'good' };
  if (status < 400) return { text: 'The page sent the visitor elsewhere', tone: 'warn' };
  return { text: status === 404 ? 'The page was not found' : 'The page answered with an error', tone: 'bad' };
};

/** Callouts around the frame. A field that was not recorded has no callout. */
export const buildBrowserCallouts = ({ browser = {}, metrics = {}, region = null } = {}) => {
  const status = describeStatus(metrics.httpStatus);
  const load = secondsText(metrics.pageLoadTimeMs);
  const viewport = isMeasured(browser.viewport?.width) ? `${browser.viewport.width} × ${browser.viewport.height} screen` : null;
  const title = String(browser.pageTitle || '').trim();
  return [
    status && { id: 'status', tone: status.tone, title: status.text, detail: `HTTP ${metrics.httpStatus}` },
    load && { id: 'load', tone: 'neutral', title: `Loaded in ${load}`, detail: isMeasured(metrics.ttfbMs) ? `First answer after ${secondsText(metrics.ttfbMs)}` : null },
    isMeasured(metrics.resourceCount) && { id: 'resources', tone: metrics.blockedResourceCount > 0 ? 'warn' : 'neutral', title: `${plural(metrics.resourceCount, 'file')} loaded`, detail: blockedText(metrics) },
    isMeasured(metrics.transferredBytes) && { id: 'weight', tone: 'neutral', title: `${formatBytes(metrics.transferredBytes)} downloaded`, detail: 'Page weight in this check' },
    { id: 'title', tone: title ? 'good' : 'bad', title: title ? `"${title}"` : 'The page has no title', detail: title ? 'Page title' : 'Browser tabs and search results show it' },
    (region || viewport) && { id: 'device', tone: 'neutral', title: region ? `Seen from ${region}` : 'Android device', detail: [region ? 'Android device' : null, viewport].filter(Boolean).join(', ') || null },
  ].filter(Boolean);
};

/** scriptsRan: only the optional accessibility audit turns JavaScript on. */
export const buildBrowserInspectVerdict = ({ view, region = null, scriptsRan = false }) => {
  if (view?.state !== 'ready') return { lead: 'The page could not be inspected', sub: view?.error || 'No result was recorded.' };
  const who = region ? `a visitor in ${region}` : 'the visitor';
  if (view.browser.textSizeBytes === 0) {
    return {
      lead: `The page opened for ${who}, but showed no text`,
      sub: scriptsRan
        ? 'No readable text was on the page when it was captured.'
        : 'JavaScript is off in this check, so a page built by scripts looks empty here. A normal browser may show more.',
    };
  }
  const load = secondsText(view.metrics.pageLoadTimeMs);
  return {
    lead: load ? `The page opened in ${load} for ${who}` : `The page opened for ${who}`,
    sub: view.metrics.blockedResourceCount > 0
      ? 'This check blocked some files, so parts of the page may look different.'
      : `No files were blocked.${scriptsRan ? '' : ' JavaScript is off in this check, so parts built by scripts may be missing.'}`,
  };
};

const CHECK_PILLS = {
  'meta-description': 'No description for search engines',
  canonical: 'No preferred address set for search engines',
  overflow: 'The page is wider than the screen',
  'title-length': 'The page title is very short or very long',
};

/** Open page checks, failures first, then the number of passed ones. */
export const buildBrowserPills = (checks = [], { max = 3 } = {}) => {
  const open = [...checks.filter((check) => check.status === 'fail'), ...checks.filter((check) => check.status === 'warn')];
  const pills = open.slice(0, max).map((check) => ({
    id: check.id,
    tone: check.status === 'fail' ? 'bad' : 'warn',
    label: CHECK_PILLS[check.id] || check.detail || check.label,
    drawerSection: 'overview',
  }));
  if (open.length > max) pills.push({ id: 'more', tone: 'neutral', label: `${open.length - max} more`, drawerSection: 'overview' });
  const passed = checks.filter((check) => check.status === 'pass').length;
  if (passed > 0) pills.push({ id: 'passed', tone: 'good', label: `${plural(passed, 'page check')} passed`, drawerSection: 'overview' });
  return pills;
};

export const rendererLimits = ({ scriptsRan = false } = {}) => [
  scriptsRan ? 'JavaScript is on only for the accessibility audit.' : 'JavaScript is off.',
  'Files from other sites are blocked.',
  `At most ${MAX_RESOURCES} files are loaded.`,
].join(' ');

/** Why there is no picture, in words. `error` comes from useTaskImage; undefined keeps the frame's own text. */
export const missingScreenshotText = (error) => {
  if (error === 'expired') return 'The screenshot of this run has expired and is no longer stored';
  if (error === 'forbidden') return 'This screenshot is not available to this account';
  return error ? 'The screenshot could not be loaded' : undefined;
};
