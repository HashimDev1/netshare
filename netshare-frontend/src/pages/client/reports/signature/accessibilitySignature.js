/** First screen of the accessibility report. Pure: no React, no I/O. */
import { buildAccessibilityVerdict, mapFindingToIssue } from '../../accessibilityRules.js';
import { plural } from './text.js';

export const AREA_LABELS = Object.freeze({ header: 'Header', nav: 'Navigation', main: 'Main content', form: 'Form', footer: 'Footer' });

const TAG_AREA = { header: 'header', nav: 'nav', main: 'main', form: 'form', footer: 'footer' };
const NAME_AREA = { header: 'header', nav: 'nav', navigation: 'nav', navbar: 'nav', main: 'main', footer: 'footer' };
const FORM_CONTROLS = new Set(['input', 'select', 'textarea', 'fieldset']);
const tagOf = (part) => (/^[a-z][a-z0-9-]*/.exec(part) || [''])[0];

/**
 * Page area of one CSS selector, or null when the selector does not say.
 * The innermost part wins: "header > nav > a" is the navigation. An id or class counts only when it is
 * exactly an area name. A form control outside a named area belongs to a form.
 */
export const areaOfSelector = (selector) => {
  const parts = String(selector || '').toLowerCase().split('>').map((part) => part.trim()).filter(Boolean).reverse();
  for (const part of parts) {
    if (TAG_AREA[tagOf(part)]) return TAG_AREA[tagOf(part)];
    const named = [...part.matchAll(/[#.]([a-z_][\w-]*)/g)].map((match) => NAME_AREA[match[1]]).find(Boolean);
    if (named) return named;
  }
  return FORM_CONTROLS.has(tagOf(parts[0] || '')) ? 'form' : null;
};

/** The area most of a finding's elements are in; null when no selector tells. */
export const areaOfFinding = (finding) => {
  const counts = new Map();
  for (const element of finding?.elements || []) {
    const area = areaOfSelector(element?.selector);
    if (area) counts.set(area, (counts.get(area) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
};

const SEVERITY_RANK = { serious: 0, moderate: 1, minor: 2 };
const SEVERITY_LABEL = { serious: 'Serious', moderate: 'Moderate', minor: 'Minor' };
const SEVERITY_TONE = { serious: 'bad', moderate: 'warn', minor: 'neutral' };

/** Most serious first; failed before "needs review"; then by number of elements. */
export const rankFindings = (findings = []) => findings
  .map((finding, index) => ({ finding, index, issue: mapFindingToIssue(finding) }))
  .sort((a, b) => (SEVERITY_RANK[a.issue.severity] ?? 3) - (SEVERITY_RANK[b.issue.severity] ?? 3)
    || Number(a.finding.outcome !== 'failed') - Number(b.finding.outcome !== 'failed')
    || (b.finding.affectedCount || 0) - (a.finding.affectedCount || 0)
    || a.index - b.index);

/** Numbered list for the first screen. `area` is null when no pin can be placed honestly. */
export const buildNumberedIssues = (findings = [], max = 4) => rankFindings(findings).slice(0, max).map(({ finding, issue }, index) => ({
  number: index + 1,
  id: issue.id,
  title: issue.title,
  severityLabel: SEVERITY_LABEL[issue.severity] || 'Note',
  tone: SEVERITY_TONE[issue.severity] || 'neutral',
  needsReview: finding.outcome === 'needs_review',
  wcag: issue.tags.find((tag) => /^WCAG/i.test(tag)) || null,
  area: areaOfFinding(finding),
}));

/** Worst issue in words a client understands. A sentence with a count is used only when a count was recorded. */
const COUNTED_LEADS = {
  'image-alt': (n) => `Blind visitors can't tell what ${n === 1 ? '1 image shows' : `${n} images show`}`,
  label: (n) => `Screen-reader users can't tell what ${n === 1 ? '1 form field is' : `${n} form fields are`} for`,
  'link-name': (n) => `Screen-reader users can't tell where ${n === 1 ? '1 link leads' : `${n} links lead`}`,
  'button-name': (n) => `Screen-reader users can't tell what ${n === 1 ? '1 button does' : `${n} buttons do`}`,
  'image-alt-empty-review': (n) => `${n === 1 ? '1 image is' : `${n} images are`} hidden from blind visitors: check that this is intended`,
};
const LEADS = {
  'html-has-lang': 'Screen readers may read this page in the wrong language',
  'document-title': 'The page has no title that tells visitors where they are',
  'meta-viewport': 'Visitors on phones may have trouble enlarging the text',
  'page-has-heading-one': 'The page has no main heading that says what it is about',
  'heading-order': 'The headings skip levels, which makes the page harder to scan with a screen reader',
  'landmark-one-main': "Screen-reader users can't jump straight to the main content",
  'landmark-nav-present': "Screen-reader users can't jump straight to the menu",
  'skip-link': 'Keyboard users may have to tab through the whole menu to reach the content',
  tabindex: 'The Tab key moves through the page in an unexpected order',
  'semantic-structure': 'The page gives screen readers few hints about its structure',
};

export const leadForIssue = ({ finding, issue }) => {
  const count = finding.affectedCount;
  if (COUNTED_LEADS[issue.id] && count > 0) return COUNTED_LEADS[issue.id](count);
  return LEADS[issue.id] || issue.title;
};

const EVALUATED = ['passed', 'failed', 'needs_review'];

export const buildAccessibilitySignature = ({ checks = [], findings = [], isCompleted = false, isFailed = false }) => {
  const verdict = buildAccessibilityVerdict({ checks, findings, isCompleted, isFailed });
  const evaluated = checks.filter((check) => EVALUATED.includes(check?.outcome)).length;
  const passed = checks.filter((check) => check?.outcome === 'passed').length;
  const ranked = rankFindings(findings);
  const serious = ranked.filter(({ issue }) => issue.severity === 'serious').length;
  const issues = buildNumberedIssues(findings);
  const pills = [];
  if (ranked.length > issues.length) pills.push({ id: 'more', tone: 'warn', label: `${ranked.length - issues.length} more to review`, drawerSection: 'issues' });
  if (isCompleted && passed > 0) pills.push({ id: 'passed', tone: 'good', label: `${plural(passed, 'check')} passed`, drawerSection: 'passed' });
  pills.push({ id: 'scope', tone: 'neutral', label: 'What was not tested', drawerSection: 'scope' });
  return {
    verdict: {
      percent: verdict.passPct,
      tone: verdict.tone,
      lead: isCompleted && ranked.length ? leadForIssue(ranked[0]) : verdict.headline,
      sub: isCompleted && evaluated > 0
        ? `${passed} of ${evaluated} checks passed. ${serious > 0 ? plural(serious, 'serious problem') : 'No serious problems'}.`
        : verdict.explanation,
    },
    issues,
    pills,
  };
};
