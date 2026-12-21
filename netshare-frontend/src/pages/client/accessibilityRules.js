/**
 * Verified WCAG 2.1 / 2.2 static rules table for NetShare Accessibility Testing.
 * Pure module (no React, no I/O). Never fabricates measured values.
 */
export const ACCESSIBILITY_RULES = Object.freeze({
  'image-alt': {
    wcag: 'WCAG 1.1.1',
    severity: 'serious',
    impact: 'Screen readers announce raw file names instead of describing images.',
    fix: '<img src="photo.jpg" alt="Concise description"> (use alt="" for decorative images).',
  },
  label: {
    wcag: 'WCAG 1.3.1 · 4.1.2',
    severity: 'serious',
    impact: 'Assistive technology users cannot tell what information a form field expects.',
    fix: '<label for="phone">Phone</label><input id="phone" type="tel">',
  },
  'html-has-lang': {
    wcag: 'WCAG 3.1.1',
    severity: 'serious',
    impact: 'Screen readers may pronounce text with the wrong language rules.',
    fix: '<html lang="en">',
  },
  'document-title': {
    wcag: 'WCAG 2.4.2',
    severity: 'serious',
    impact: 'Users cannot distinguish tabs, bookmarks, or search results for this page.',
    fix: '<title>Page Name — Site Name</title>',
  },
  'link-name': {
    wcag: 'WCAG 2.4.4 · 4.1.2',
    severity: 'serious',
    impact: 'Empty links give screen-reader and keyboard users no destination label.',
    fix: '<a href="/pricing">View pricing</a> (or add aria-label on icon-only links).',
  },
  'button-name': {
    wcag: 'WCAG 4.1.2',
    severity: 'serious',
    impact: 'Unlabelled buttons are announced only as "button".',
    fix: '<button type="button" aria-label="Close menu">×</button>',
  },
  'meta-viewport': {
    wcag: 'WCAG 1.4.4',
    severity: 'moderate',
    impact: 'Blocking pinch-to-zoom prevents low-vision users from enlarging text.',
    fix: '<meta name="viewport" content="width=device-width, initial-scale=1">',
  },
  'skip-link': {
    wcag: 'WCAG 2.4.1',
    severity: 'moderate',
    impact: 'Keyboard users must tab past navigation links on every page load.',
    fix: '<a href="#main">Skip to content</a> as the first focusable element.',
  },
  tabindex: {
    wcag: 'WCAG 2.4.3',
    severity: 'moderate',
    impact: 'Positive tabindex overrides natural DOM focus order and disorients keyboard users.',
    fix: 'Use tabindex="0" or remove tabindex and place elements in logical HTML order.',
  },
  'landmark-one-main': {
    wcag: 'WCAG 1.3.1',
    severity: 'moderate',
    impact: 'Screen-reader users cannot jump straight to the primary page content.',
    fix: 'Wrap the primary content inside a single <main id="main"> landmark.',
  },
  'landmark-nav-present': {
    wcag: 'WCAG 1.3.1 · 2.4.1',
    severity: 'minor',
    impact: 'Without a <nav> landmark, assistive-tech users cannot jump straight to site navigation.',
    fix: 'Wrap primary navigation links inside <nav aria-label="Main">.',
  },
  'semantic-structure': {
    wcag: 'WCAG 1.3.1',
    severity: 'minor',
    impact: 'Pages built only from generic <div>/<span> elements lack structural landmarks for screen readers.',
    fix: 'Use semantic landmarks such as <header>, <nav>, <main>, and <footer>.',
  },
  'image-alt-empty-review': {
    wcag: 'WCAG 1.1.1',
    severity: 'minor',
    impact: 'Empty alt="" hides an image from screen readers — confirm it is genuinely decorative.',
    fix: 'Keep alt="" only for decorative graphics; otherwise add concise descriptive alt text.',
  },
  'page-has-heading-one': {
    wcag: 'WCAG 1.3.1 · 2.4.6',
    severity: 'moderate',
    impact: 'Missing an H1 makes the page topic and document outline harder to scan.',
    fix: 'Add one descriptive <h1> heading matching the main topic of the page.',
  },
  'heading-order': {
    wcag: 'WCAG 1.3.1',
    severity: 'minor',
    impact: 'Skipping heading levels weakens the navigable outline for screen-reader users.',
    fix: 'Step headings sequentially (<h1>, <h2>, <h3>) without skipping levels.',
  },
  'duplicate-id': {
    wcag: 'WCAG 4.1.1',
    severity: 'moderate',
    impact: 'Duplicate IDs break label/input associations and ARIA references (note: 4.1.1 is obsolete in WCAG 2.2, though unique IDs remain essential for labels/ARIA).',
    fix: 'Give every element id attribute a unique value on the page.',
  },
  'aria-valid-attr': {
    wcag: 'WCAG 4.1.2',
    severity: 'serious',
    impact: 'Invalid ARIA attributes are ignored or misread by assistive technologies.',
    fix: 'Remove misspelled attributes and verify names against the WAI-ARIA spec.',
  },
  'aria-required-attr': {
    wcag: 'WCAG 4.1.2',
    severity: 'serious',
    impact: 'Widgets missing required ARIA state attributes hide their value or state.',
    fix: 'Provide every required ARIA attribute for the declared role.',
  },
});

export const lookupAccessibilityRule = (ruleId) => {
  const key = String(ruleId || '').trim().toLowerCase();
  return ACCESSIBILITY_RULES[key] || null;
};

/**
 * Returns rounded "% checks passed" ONLY when at least 3 checks were actually
 * evaluated (passed, failed, or needs_review). Returns null otherwise.
 */
export const computeAccessibilityPassPercent = (checks = []) => {
  const list = Array.isArray(checks) ? checks : [];
  let evaluated = 0;
  let passed = 0;
  for (const c of list) {
    if (['passed', 'failed', 'needs_review'].includes(c?.outcome)) {
      evaluated += 1;
      if (c.outcome === 'passed') passed += 1;
    }
  }
  if (evaluated < 3) return null;
  return Math.round((passed / evaluated) * 100);
};

export const mapFindingToIssue = (finding) => {
  const rule = lookupAccessibilityRule(finding?.ruleId);
  const rawImpact = String(finding?.impact || rule?.severity || '').toLowerCase();
  const severity = rawImpact === 'critical' || rawImpact === 'serious'
    ? 'serious'
    : rawImpact === 'moderate'
      ? 'moderate'
      : rawImpact === 'minor'
        ? 'minor'
        : (finding?.outcome === 'failed' ? 'serious' : 'moderate');
  const tags = [
    rule?.wcag || finding?.guideline || null,
    finding?.affectedCount > 0 ? `${finding.affectedCount} found` : null,
  ].filter(Boolean);
  const obsParts = [
    finding?.explanation || null,
    rule?.impact || null,
  ].filter(Boolean);
  return {
    id: finding?.ruleId || finding?.title,
    severity,
    title: finding?.title || 'Accessibility issue',
    tags,
    observed: obsParts.join(' '),
    fix: finding?.remediation?.codeExample || rule?.fix || finding?.remediation?.summary || null,
  };
};

export const buildAccessibilityVerdict = ({ checks = [], findings = [], isCompleted = false, isFailed = false } = {}) => {
  const passPct = computeAccessibilityPassPercent(checks);
  const seriousCount = findings.filter((f) => mapFindingToIssue(f).severity === 'serious').length;
  const totalIssues = findings.length;

  if (!isCompleted && isFailed) {
    return { passPct: null, tone: 'bad', headline: 'Accessibility scan failed', explanation: 'No HTML checks could complete for this task.' };
  }
  if (!isCompleted && totalIssues === 0 && checks.length === 0) {
    return { passPct: null, tone: 'neutral', headline: 'Accessibility scan in progress', explanation: 'Waiting for execution output.' };
  }
  if (totalIssues === 0) {
    return {
      passPct,
      tone: 'good',
      headline: 'No accessibility problems found in static HTML checks',
      explanation: 'Every evaluated static check passed. Run a rendered browser audit for JavaScript content and contrast.',
    };
  }
  const headline = seriousCount > 0
    ? `${totalIssues} accessibility problem${totalIssues === 1 ? '' : 's'} found, ${seriousCount} of them serious`
    : `${totalIssues} accessibility issue${totalIssues === 1 ? '' : 's'} to review`;
  return {
    passPct,
    tone: seriousCount > 0 ? 'bad' : 'warn',
    headline,
    explanation: 'Each issue below names the WCAG rule, who it affects, and a short code fix.',
  };
};
