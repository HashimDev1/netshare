import * as cheerio from 'cheerio';
import PDFDocument from 'pdfkit';

export const ACCESSIBILITY_REPORT_VERSION = 2;
export const ACCESSIBILITY_HTML_MAX_SAMPLE_BYTES = 262144;
export const ACCESSIBILITY_EXCERPT_MAX_CHARS = 32768;

const KNOWN_WAI_ARIA_ROLES = new Set([
  'alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button',
  'caption', 'cell', 'checkbox', 'code', 'columnheader', 'combobox', 'complementary',
  'contentinfo', 'definition', 'deletion', 'dialog', 'directory', 'document',
  'emphasis', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell', 'group',
  'heading', 'img', 'insertion', 'link', 'list', 'listbox', 'listitem', 'log', 'main',
  'marquee', 'math', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'meter', 'navigation', 'none', 'note', 'option', 'paragraph', 'presentation',
  'progressbar', 'radio', 'radiogroup', 'region', 'row', 'rowgroup', 'rowheader',
  'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status',
  'strong', 'subscript', 'superscript', 'switch', 'tab', 'table', 'tablist', 'tabpanel',
  'term', 'textbox', 'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem',
]);

const ARIA_BOOLEAN_ATTRS = new Set([
  'aria-hidden', 'aria-disabled', 'aria-expanded', 'aria-modal', 'aria-multiline',
  'aria-multiselectable', 'aria-readonly', 'aria-required', 'aria-selected', 'aria-busy',
  'aria-atomic',
]);

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const csvCell = (value) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

const safeTrim = (value, max = 300) =>
  String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const clipSnippet = (rawHtml = '', max = 260) => {
  const normalized = String(rawHtml || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max - 3)}...`;
};

const buildCssSelector = ($, el) => {
  try {
    const parts = [];
    let current = el;
    let depth = 0;
    while (current && current.type === 'tag' && depth < 4) {
      const tag = String(current.tagName || '').toLowerCase();
      if (!tag) break;
      const id = safeTrim($(current).attr('id'), 48);
      if (id && /^[a-zA-Z_][\w-]*$/.test(id)) {
        parts.unshift(`${tag}#${id}`);
        break;
      }
      const clsRaw = safeTrim($(current).attr('class'), 80);
      const firstClasses = clsRaw
        ? clsRaw.split(/\s+/).filter((c) => /^[a-zA-Z_-][\w-]*$/.test(c)).slice(0, 2)
        : [];
      let segment = firstClasses.length ? `${tag}.${firstClasses.join('.')}` : tag;
      if (!firstClasses.length && current.parent && current.parent.children) {
        const sameTagSiblings = current.parent.children.filter(
          (c) => c.type === 'tag' && String(c.tagName || '').toLowerCase() === tag
        );
        if (sameTagSiblings.length > 1) {
          const idx = sameTagSiblings.indexOf(current);
          if (idx >= 0) segment += `:nth-of-type(${idx + 1})`;
        }
      }
      parts.unshift(segment);
      current = current.parent;
      depth += 1;
    }
    return parts.join(' > ') || el?.tagName?.toLowerCase() || 'element';
  } catch {
    return el?.tagName?.toLowerCase() || 'element';
  }
};

const isElementHidden = ($, el) => {
  let current = el;
  let hops = 0;
  while (current && current.type === 'tag' && hops < 6) {
    const node = $(current);
    if (
      node.attr('hidden') !== undefined ||
      String(node.attr('aria-hidden') || '').toLowerCase() === 'true'
    ) {
      return true;
    }
    const style = String(node.attr('style') || '').toLowerCase().replace(/\s+/g, '');
    if (style.includes('display:none') || style.includes('visibility:hidden')) {
      return true;
    }
    current = current.parent;
    hops += 1;
  }
  return false;
};

const resolveIdsText = ($, idListRaw = '') => {
  const ids = String(idListRaw || '').trim().split(/\s+/).filter(Boolean);
  if (!ids.length) return '';
  return ids
    .map((id) => {
      const target = $('[id]').filter((_, node) => String($(node).attr('id') || '') === id).first();
      return target.length ? safeTrim(target.text(), 160) : '';
    })
    .filter(Boolean)
    .join(' ')
    .trim();
};

const makeCheckRecord = ({
  ruleId,
  title,
  outcome,
  impact = 'moderate',
  explanation,
  affectedUserGroups = [],
  affectedCount = 0,
  elements = [],
  codeEvidence = null,
  remediation = null,
  guideline = null,
  verificationStatus = 'deterministic_static_html',
  sourceEngine = 'cheerio_static',
}) => ({
  ruleId,
  title,
  outcome,
  impact,
  explanation,
  affectedUserGroups,
  affectedCount,
  elements: Array.isArray(elements) ? elements.slice(0, 25) : [],
  codeEvidence: codeEvidence ? clipSnippet(codeEvidence, 380) : null,
  remediation,
  guideline,
  verificationStatus,
  sourceEngine,
});

const parseViewportDirectives = (content = '') => {
  const directives = {};
  for (const part of String(content || '').split(/[,;]/)) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim().toLowerCase();
    const val = part.slice(eqIdx + 1).trim().toLowerCase();
    if (key) directives[key] = val;
  }
  return directives;
};

/**
 * Deterministic static HTML accessibility parser powered by Cheerio.
 * Accepts optional rendered-browser axe-core findings and layout metrics
 * without inventing unsupported checks or inflating scores.
 */
export const analyzeAccessibilityHtml = ({
  html = '',
  headers = null,
  statusCode = null,
  finalUrl = '',
  targetUrl = '',
  contentType = '',
  totalBodyBytes = null,
  capturedBytes = null,
  htmlTruncated = false,
  completedAt = null,
  testingMethod = 'static_html',
  browserAudit = null,
  layoutMetrics = null,
  imageLimitHint = 10000,
} = {}) => {
  const cleanHtml = typeof html === 'string' ? html : '';
  const actualCapturedBytes = capturedBytes ?? Buffer.byteLength(cleanHtml, 'utf8');
  const actualTotalBytes = totalBodyBytes ?? actualCapturedBytes;
  const truncated = Boolean(htmlTruncated || (actualTotalBytes > actualCapturedBytes));
  const resolvedUrl = finalUrl || targetUrl || '';
  const scanTimestamp = completedAt ? new Date(completedAt).toISOString() : new Date().toISOString();

  if (!cleanHtml || !cleanHtml.includes('<')) {
    const isHttpError = typeof statusCode === 'number' && statusCode >= 400;
    const reason = isHttpError
      ? `Target returned HTTP ${statusCode}, so no renderable HTML document was available for accessibility analysis.`
      : 'No HTML content was captured for static accessibility inspection.';

    const untestedIds = [
      ['html-has-lang', 'Document language declaration'],
      ['document-title', 'Document title'],
      ['meta-viewport', 'Responsive viewport metadata'],
      ['page-has-heading-one', 'Primary H1 heading'],
      ['heading-order', 'Heading hierarchy'],
      ['landmark-one-main', 'Main content landmark'],
      ['landmark-nav-present', 'Navigation landmarks'],
      ['semantic-structure', 'Semantic HTML structure'],
      ['image-alt', 'Image alternative text'],
      ['label', 'Form input labels'],
      ['link-name', 'Accessible link names'],
      ['button-name', 'Accessible button names'],
      ['duplicate-id', 'Unique HTML IDs'],
      ['aria-attributes', 'ARIA attribute validity'],
      ['color-contrast', 'Visual text color contrast'],
      ['keyboard-navigation', 'Interactive keyboard navigation'],
    ];

    const checks = untestedIds.map(([ruleId, title]) =>
      makeCheckRecord({
        ruleId,
        title,
        outcome: 'not_tested',
        impact: 'info',
        explanation: reason,
        verificationStatus: 'not_tested',
        sourceEngine: 'none',
      })
    );

    return {
      schemaVersion: ACCESSIBILITY_REPORT_VERSION,
      overview: {
        targetUrl: targetUrl || resolvedUrl,
        finalUrl: resolvedUrl,
        completedAt: scanTimestamp,
        status: isHttpError || statusCode === 0 ? 'failed' : 'incomplete',
        testingMethod,
        headline: isHttpError
          ? `Accessibility scan blocked by target HTTP ${statusCode} response.`
          : 'HTML content was unavailable for accessibility inspection.',
        summaryDescription: reason,
        counts: {
          failedChecks: 0,
          needsReviewChecks: 0,
          passedChecks: 0,
          notApplicableChecks: 0,
          notTestedChecks: checks.length,
          totalViolatingElements: 0,
          inspectedImages: null,
          missingAltImages: null,
          emptyAltImages: null,
          inspectedControls: null,
          unlabeledControls: null,
          totalLinks: null,
          emptyLinks: null,
          totalButtons: null,
          emptyButtons: null,
          headingCount: null,
        },
        htmlTruncated: false,
        capturedBytes: actualCapturedBytes,
        totalResponseBytes: actualTotalBytes,
      },
      findings: [],
      checks,
      coverage: {
        staticHtml: {
          status: 'not_tested',
          label: 'Static HTML structure',
          detail: reason,
        },
        renderedBrowser: {
          status: 'not_tested',
          label: 'Rendered browser DOM & color contrast',
          detail: 'Not tested because the target response returned no HTML markup.',
        },
        manualAndInteractive: {
          status: 'not_tested',
          label: 'Keyboard navigation & screen-reader flows',
          detail: 'Not tested — automated scans cannot verify real Tab-key focus flow or assistive-tech announcements.',
        },
      },
      evidence: {
        sourceHtmlExcerpt: null,
        capturedBytes: actualCapturedBytes,
        totalResponseBytes: actualTotalBytes,
        htmlTruncated: false,
        contentType: contentType || null,
        httpStatus: statusCode,
        parser: 'cheerio',
      },
    };
  }

  const $ = cheerio.load(cleanHtml, { decodeEntities: true });
  const checks = [];

  // 1. Document language (<html lang="...">)
  const htmlEl = $('html').first();
  const rawHtmlOpenTag = (() => {
    const m = cleanHtml.match(/<html\b[^>]*>/i);
    return m ? m[0] : '<html>';
  })();
  const langAttr = safeTrim(htmlEl.attr('lang') || htmlEl.attr('xml:lang'), 48);
  const contentLanguageHeader = safeTrim(headers?.['content-language'], 48);
  const hasValidLangFormat = Boolean(langAttr && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(langAttr));

  if (!langAttr) {
    checks.push(makeCheckRecord({
      ruleId: 'html-has-lang',
      title: 'Missing document language',
      outcome: 'failed',
      impact: 'serious',
      explanation: 'The root <html> element does not declare a non-empty lang attribute.',
      affectedUserGroups: ['Screen reader users', 'Braille display users', 'Translation & pronunciation engines'],
      affectedCount: 1,
      elements: [{ selector: 'html', htmlSnippet: clipSnippet(rawHtmlOpenTag), detail: 'Missing lang attribute' }],
      codeEvidence: rawHtmlOpenTag,
      remediation: {
        summary: 'Add a valid BCP-47 primary language attribute to the root <html> tag.',
        codeExample: '<html lang="en">',
        note: 'Use the actual primary language of the page (for example, "en", "ur", or "en-US").',
      },
      guideline: 'WCAG 2.1 Level A · 3.1.1 Language of Page',
    }));
  } else if (!hasValidLangFormat) {
    checks.push(makeCheckRecord({
      ruleId: 'html-has-lang',
      title: 'Invalid HTML lang attribute value',
      outcome: 'failed',
      impact: 'serious',
      explanation: `The <html> element declares lang="${langAttr}", which is not a recognized BCP-47 language subtag format.`,
      affectedUserGroups: ['Screen reader users', 'Translation tools'],
      affectedCount: 1,
      elements: [{ selector: 'html', htmlSnippet: clipSnippet(rawHtmlOpenTag), detail: `Invalid lang="${langAttr}"` }],
      codeEvidence: rawHtmlOpenTag,
      remediation: {
        summary: 'Replace with a standard BCP-47 language tag.',
        codeExample: '<html lang="en">',
      },
      guideline: 'WCAG 2.1 Level A · 3.1.2 / 3.1.1 Language of Page',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'html-has-lang',
      title: `Document language declared (${langAttr})`,
      outcome: 'passed',
      impact: 'serious',
      explanation: `Root <html> declares lang="${langAttr}".${contentLanguageHeader ? ` HTTP Content-Language header: ${contentLanguageHeader}.` : ''}`,
      affectedCount: 0,
      elements: [{ selector: 'html', htmlSnippet: clipSnippet(rawHtmlOpenTag), detail: `lang="${langAttr}"` }],
      codeEvidence: rawHtmlOpenTag,
      guideline: 'WCAG 2.1 Level A · 3.1.1 Language of Page',
    }));
  }

  // 2. Document <title>
  const titleEl = $('head title').first().length ? $('head title').first() : $('title').first();
  const titleText = safeTrim(titleEl.text(), 220);
  const titleSnippet = titleEl.length ? $.html(titleEl) : '<head>...</head>';
  if (!titleText) {
    checks.push(makeCheckRecord({
      ruleId: 'document-title',
      title: 'Missing or empty document title',
      outcome: 'failed',
      impact: 'serious',
      explanation: 'No non-empty <title> element was found in the document head.',
      affectedUserGroups: ['Screen reader users', 'Keyboard & browser tab navigation users', 'People with cognitive disabilities'],
      affectedCount: 1,
      elements: [{ selector: 'head > title', htmlSnippet: clipSnippet(titleSnippet), detail: 'Missing or blank <title>' }],
      codeEvidence: titleSnippet,
      remediation: {
        summary: 'Provide a descriptive, unique <title> element inside <head>.',
        codeExample: '<title>Blog · NetShare</title>',
      },
      guideline: 'WCAG 2.1 Level A · 2.4.2 Page Titled',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'document-title',
      title: 'Document title is present',
      outcome: 'passed',
      impact: 'serious',
      explanation: `Document <title> is present: "${titleText}".`,
      affectedCount: 0,
      elements: [{ selector: 'head > title', htmlSnippet: clipSnippet(titleSnippet), detail: titleText }],
      codeEvidence: titleSnippet,
      guideline: 'WCAG 2.1 Level A · 2.4.2 Page Titled',
    }));
  }

  // 3. Responsive viewport metadata
  const viewportEl = $('meta[name]').filter((_, el) => String($(el).attr('name') || '').trim().toLowerCase() === 'viewport').first();
  const viewportContent = safeTrim(viewportEl.attr('content'), 220);
  const viewportSnippet = viewportEl.length ? $.html(viewportEl) : '';
  const vpDirectives = parseViewportDirectives(viewportContent);
  const blocksZoom =
    vpDirectives['user-scalable'] === 'no' ||
    vpDirectives['user-scalable'] === '0' ||
    (vpDirectives['maximum-scale'] !== undefined && Number(vpDirectives['maximum-scale']) > 0 && Number(vpDirectives['maximum-scale']) < 2);

  if (!viewportEl.length) {
    checks.push(makeCheckRecord({
      ruleId: 'meta-viewport',
      title: 'Missing responsive viewport metadata',
      outcome: 'failed',
      impact: 'moderate',
      explanation: 'No <meta name="viewport"> tag was detected in the document head. Mobile browsers may scale desktop layouts down instead of reflowing content cleanly.',
      affectedUserGroups: ['Mobile & tablet users', 'Low-vision users requiring responsive reflow'],
      affectedCount: 1,
      elements: [{ selector: 'head', htmlSnippet: clipSnippet(cleanHtml.match(/<head\b[^>]*>/i)?.[0] || '<head>'), detail: 'Missing <meta name="viewport">' }],
      remediation: {
        summary: 'Add a responsive viewport meta tag inside <head> without disabling pinch-to-zoom.',
        codeExample: '<meta name="viewport" content="width=device-width, initial-scale=1">',
      },
      guideline: 'WCAG 2.1 Level AA · 1.4.10 Reflow & 1.4.4 Resize Text',
    }));
  } else if (blocksZoom) {
    checks.push(makeCheckRecord({
      ruleId: 'meta-viewport',
      title: 'Viewport meta disables or restricts pinch-to-zoom',
      outcome: 'failed',
      impact: 'critical',
      explanation: `Viewport meta contains "${viewportContent}", which restricts user zooming/scaling.`,
      affectedUserGroups: ['Low-vision users', 'Mobile zoom users'],
      affectedCount: 1,
      elements: [{ selector: 'head > meta[name="viewport"]', htmlSnippet: clipSnippet(viewportSnippet), detail: viewportContent }],
      codeEvidence: viewportSnippet,
      remediation: {
        summary: 'Remove user-scalable=no and restrictive maximum-scale values so users can zoom at least 200%.',
        codeExample: '<meta name="viewport" content="width=device-width, initial-scale=1">',
      },
      guideline: 'WCAG 2.1 Level AA · 1.4.4 Resize Text',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'meta-viewport',
      title: 'Responsive viewport metadata is present',
      outcome: 'passed',
      impact: 'moderate',
      explanation: `Found responsive viewport configuration (${viewportContent || 'meta viewport present'}) without zoom restrictions.`,
      affectedCount: 0,
      elements: [{ selector: 'head > meta[name="viewport"]', htmlSnippet: clipSnippet(viewportSnippet), detail: viewportContent }],
      codeEvidence: viewportSnippet,
      guideline: 'WCAG 2.1 Level AA · 1.4.4 Resize Text & 1.4.10 Reflow',
    }));
  }

  // 4 & 5. Heading presence (H1) & Heading hierarchy
  const headingEls = $('h1, h2, h3, h4, h5, h6').toArray().filter((el) => !isElementHidden($, el));
  const headingItems = headingEls.map((el) => {
    const tag = String(el.tagName || '').toLowerCase();
    return {
      level: Number(tag.slice(1)),
      tag,
      text: safeTrim($(el).text(), 140),
      selector: buildCssSelector($, el),
      htmlSnippet: clipSnippet($.html(el)),
    };
  });
  const h1Count = headingItems.filter((h) => h.level === 1).length;

  if (h1Count === 0) {
    checks.push(makeCheckRecord({
      ruleId: 'page-has-heading-one',
      title: 'No primary H1 heading detected',
      outcome: truncated ? 'needs_review' : 'needs_review',
      impact: 'moderate',
      explanation: headingItems.length > 0
        ? `No <h1> element was found in the static HTML (${headingItems.length} other headings found, starting with <${headingItems[0].tag}>). Verify whether the page provides an explicit top-level heading.`
        : 'No <h1> heading element was detected in the static HTML document.',
      affectedUserGroups: ['Screen reader users navigating by headings', 'Keyboard users scanning document outlines'],
      affectedCount: 1,
      elements: headingItems.slice(0, 3).map((h) => ({ selector: h.selector, htmlSnippet: h.htmlSnippet, detail: `Starts at ${h.tag.toUpperCase()}: ${h.text}` })),
      codeEvidence: headingItems[0]?.htmlSnippet || null,
      remediation: {
        summary: 'Include one descriptive <h1> identifying the primary topic of the page.',
        codeExample: '<h1>React Native Blog</h1>',
      },
      guideline: 'WCAG Best Practice / Level A · 1.3.1 Info and Relationships',
      verificationStatus: 'requires_manual_review',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'page-has-heading-one',
      title: `Primary H1 heading present (${h1Count} found)`,
      outcome: 'passed',
      impact: 'moderate',
      explanation: `Found ${h1Count} top-level <h1> heading(s): "${headingItems.find((h) => h.level === 1)?.text || ''}".`,
      affectedCount: 0,
      elements: headingItems.filter((h) => h.level === 1).slice(0, 3).map((h) => ({ selector: h.selector, htmlSnippet: h.htmlSnippet, detail: h.text })),
      guideline: 'WCAG Best Practice / Level A · 1.3.1 Info and Relationships',
    }));
  }

  const skippedHeadings = [];
  let prevLevel = null;
  for (const h of headingItems) {
    if (prevLevel !== null && h.level > prevLevel + 1) {
      skippedHeadings.push({
        selector: h.selector,
        htmlSnippet: h.htmlSnippet,
        detail: `Heading jumps from <h${prevLevel}> to <h${h.level}> (${h.text || 'no text'})`,
      });
    }
    prevLevel = h.level;
  }
  if (!headingItems.length) {
    checks.push(makeCheckRecord({
      ruleId: 'heading-order',
      title: 'Heading hierarchy',
      outcome: 'needs_review',
      impact: 'moderate',
      explanation: 'No visible heading tags (<h1>–<h6>) were found in the HTML response.',
      affectedUserGroups: ['Screen reader users'],
      affectedCount: 1,
      remediation: {
        summary: 'Use ordered headings (<h1> followed by <h2>, <h3>) to structure sections logically.',
        codeExample: '<h1>Page Title</h1>\n<h2>Section Heading</h2>',
      },
      guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships',
      verificationStatus: 'requires_manual_review',
    }));
  } else if (skippedHeadings.length > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'heading-order',
      title: 'Skipped heading hierarchy levels',
      outcome: 'failed',
      impact: 'moderate',
      explanation: `Heading levels skip one or more ranks (for example, jumping directly from H${skippedHeadings[0].detail.match(/<h(\d)>/)?.[1] || '1'} to a deeper level), which confuses document outlines.`,
      affectedUserGroups: ['Screen reader users', 'Users relying on heading outline navigation'],
      affectedCount: skippedHeadings.length,
      elements: skippedHeadings.slice(0, 25),
      codeEvidence: skippedHeadings[0].htmlSnippet,
      remediation: {
        summary: 'Adjust heading levels sequentially (h1 → h2 → h3) without skipping levels, and use CSS classes for visual font size.',
        codeExample: '<h2 class="text-sm">Subsection Title</h2>',
      },
      guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships / Best Practice',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'heading-order',
      title: `Heading hierarchy valid (${headingItems.length} headings)`,
      outcome: 'passed',
      impact: 'moderate',
      explanation: `Inspected ${headingItems.length} heading(s) with sequential hierarchy levels.`,
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships',
    }));
  }

  // 6, 7, 8. Landmarks & Semantic structure
  const mainEls = $('main, [role="main"]').toArray().filter((el) => !isElementHidden($, el));
  const navEls = $('nav, [role="navigation"]').toArray().filter((el) => !isElementHidden($, el));
  const headerEls = $('header, [role="banner"]').toArray().filter((el) => !isElementHidden($, el));
  const footerEls = $('footer, [role="contentinfo"]').toArray().filter((el) => !isElementHidden($, el));

  if (mainEls.length === 0) {
    checks.push(makeCheckRecord({
      ruleId: 'landmark-one-main',
      title: 'Missing main content landmark',
      outcome: 'failed',
      impact: 'moderate',
      explanation: 'No <main> element or role="main" landmark was found in the page.',
      affectedUserGroups: ['Screen reader users jumping directly to primary content', 'Keyboard landmark navigation users'],
      affectedCount: 1,
      elements: [{ selector: 'body', htmlSnippet: '<body>...</body>', detail: 'No <main> or role="main" landmark' }],
      remediation: {
        summary: 'Wrap the primary page content in a single <main> landmark.',
        codeExample: '<main id="main-content">\n  ...\n</main>',
      },
      guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships & 2.4.1 Bypass Blocks',
    }));
  } else if (mainEls.length > 1) {
    checks.push(makeCheckRecord({
      ruleId: 'landmark-one-main',
      title: 'Multiple main landmarks detected',
      outcome: 'needs_review',
      impact: 'moderate',
      explanation: `Found ${mainEls.length} visible <main>/role="main" landmarks. Pages should normally expose one primary main landmark.`,
      affectedUserGroups: ['Screen reader users'],
      affectedCount: mainEls.length,
      elements: mainEls.slice(0, 5).map((el) => ({ selector: buildCssSelector($, el), htmlSnippet: clipSnippet($.html(el), 160), detail: 'Main landmark' })),
      remediation: {
        summary: 'Keep a single visible <main> landmark for primary page content and use <section> or <article> for nested regions.',
        codeExample: '<main>...</main>',
      },
      guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships',
      verificationStatus: 'requires_manual_review',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'landmark-one-main',
      title: 'Main content landmark present',
      outcome: 'passed',
      impact: 'moderate',
      explanation: 'A single <main> / role="main" landmark is present.',
      affectedCount: 0,
      elements: [{ selector: buildCssSelector($, mainEls[0]), htmlSnippet: '<main>...</main>', detail: '1 main landmark' }],
      guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships',
    }));
  }

  checks.push(makeCheckRecord({
    ruleId: 'landmark-nav-present',
    title: navEls.length > 0 ? `Navigation landmarks present (${navEls.length})` : 'No navigation landmark found',
    outcome: navEls.length > 0 ? 'passed' : 'needs_review',
    impact: 'minor',
    explanation: navEls.length > 0
      ? `Detected ${navEls.length} <nav> or role="navigation" landmark(s).`
      : 'No <nav> or role="navigation" element detected. If the page includes navigation menus, mark them up with <nav>.',
    affectedCount: navEls.length > 0 ? 0 : 1,
    verificationStatus: navEls.length > 0 ? 'deterministic_static_html' : 'requires_manual_review',
    guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships',
  }));

  const semanticCount = mainEls.length + navEls.length + headerEls.length + footerEls.length + $('article, section, aside').length;
  checks.push(makeCheckRecord({
    ruleId: 'semantic-structure',
    title: semanticCount > 0 ? 'Semantic HTML landmarks used' : 'Limited semantic HTML landmarks',
    outcome: semanticCount > 0 ? 'passed' : 'needs_review',
    impact: 'moderate',
    explanation: semanticCount > 0
      ? `Page uses semantic structure (${headerEls.length} header, ${navEls.length} nav, ${mainEls.length} main, ${footerEls.length} footer).`
      : 'Very few semantic HTML5 landmark elements were found; verify interactive blocks are not built solely with generic <div>/<span> wrappers.',
    affectedCount: semanticCount > 0 ? 0 : 1,
    verificationStatus: semanticCount > 0 ? 'deterministic_static_html' : 'requires_manual_review',
    guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships',
  }));

  // 9 & 10. Image alternative text (missing alt vs empty alt requiring review)
  const imgEls = $('img').toArray().slice(0, imageLimitHint);
  const missingAltElements = [];
  const emptyAltElements = [];

  for (const img of imgEls) {
    if (isElementHidden($, img)) continue;
    const node = $(img);
    const role = String(node.attr('role') || '').trim().toLowerCase();
    const rawAlt = node.attr('alt');
    const isExplicitlyDecorative = role === 'presentation' || role === 'none';

    if (rawAlt === undefined) {
      if (!isExplicitlyDecorative && !safeTrim(node.attr('aria-label') || resolveIdsText($, node.attr('aria-labelledby')), 120)) {
        missingAltElements.push({
          selector: buildCssSelector($, img),
          htmlSnippet: clipSnippet($.html(img)),
          detail: 'Missing alt attribute on <img>',
        });
      }
    } else if (String(rawAlt).trim() === '' && !isExplicitlyDecorative) {
      emptyAltElements.push({
        selector: buildCssSelector($, img),
        htmlSnippet: clipSnippet($.html(img)),
        detail: `Empty alt="" on ${safeTrim(node.attr('src'), 80) || 'image'} — confirm whether decorative`,
      });
    }
  }

  if (imgEls.length === 0) {
    checks.push(makeCheckRecord({
      ruleId: 'image-alt',
      title: 'Image alternative text',
      outcome: 'not_applicable',
      impact: 'critical',
      explanation: 'No <img> elements were present in the inspected HTML.',
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 1.1.1 Non-text Content',
    }));
  } else if (missingAltElements.length > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'image-alt',
      title: 'Images missing alt attributes',
      outcome: 'failed',
      impact: 'critical',
      explanation: `${missingAltElements.length} of ${imgEls.length} <img> element(s) omit the alt attribute entirely. Screen readers often read raw filenames or URLs instead.`,
      affectedUserGroups: ['Screen reader users', 'Braille display users', 'Users with images disabled'],
      affectedCount: missingAltElements.length,
      elements: missingAltElements.slice(0, 25),
      codeEvidence: missingAltElements[0].htmlSnippet,
      remediation: {
        summary: 'Add descriptive alt text for informative images, or alt="" with role="presentation" for purely decorative graphics.',
        codeExample: '<img src="/chart.png" alt="Monthly uptime comparison across 3 regions">',
      },
      guideline: 'WCAG 2.1 Level A · 1.1.1 Non-text Content',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'image-alt',
      title: `No missing alt attributes detected (${imgEls.length} images inspected)`,
      outcome: 'passed',
      impact: 'critical',
      explanation: `All ${imgEls.length} <img> elements declare an alt or decorative presentation role.`,
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 1.1.1 Non-text Content',
    }));
  }

  if (emptyAltElements.length > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'image-alt-empty-review',
      title: 'Images with empty alt="" require contextual review',
      outcome: 'needs_review',
      impact: 'moderate',
      explanation: `${emptyAltElements.length} image(s) use empty alt="". Empty alt text is valid ONLY when the image is purely decorative; informative icons or logos with alt="" hide meaning from screen reader users.`,
      affectedUserGroups: ['Screen reader users'],
      affectedCount: emptyAltElements.length,
      elements: emptyAltElements.slice(0, 25),
      codeEvidence: emptyAltElements[0].htmlSnippet,
      remediation: {
        summary: 'Verify each alt="" image is purely decorative; otherwise supply concise alternative text describing the image’s purpose.',
        codeExample: '<img src="/logo.svg" alt="Company Name">',
      },
      guideline: 'WCAG 2.1 Level A · 1.1.1 Non-text Content',
      verificationStatus: 'requires_manual_review',
    }));
  }

  // 11. Form input accessible labels
  const controls = $('input, select, textarea').toArray().filter((el) => {
    if (isElementHidden($, el)) return false;
    const tag = String(el.tagName || '').toLowerCase();
    const type = String($(el).attr('type') || 'text').trim().toLowerCase();
    if (tag === 'input' && ['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) return false;
    return true;
  });

  const labelForSet = new Set(
    $('label[for]').toArray()
      .map((l) => safeTrim($(l).attr('for'), 120))
      .filter(Boolean)
  );

  const unlabeledControls = [];
  for (const ctrl of controls) {
    const node = $(ctrl);
    const id = safeTrim(node.attr('id'), 120);
    const hasForLabel = Boolean(id && labelForSet.has(id));
    const hasWrappingLabel = node.closest('label').length > 0 && safeTrim(node.closest('label').text(), 120).length > 0;
    const hasAriaLabel = Boolean(safeTrim(node.attr('aria-label'), 120));
    const hasAriaLabelledBy = Boolean(resolveIdsText($, node.attr('aria-labelledby')));
    const hasTitle = Boolean(safeTrim(node.attr('title'), 120));

    if (!hasForLabel && !hasWrappingLabel && !hasAriaLabel && !hasAriaLabelledBy && !hasTitle) {
      const placeholder = safeTrim(node.attr('placeholder'), 60);
      unlabeledControls.push({
        selector: buildCssSelector($, ctrl),
        htmlSnippet: clipSnippet($.html(ctrl)),
        detail: placeholder
          ? `Has placeholder="${placeholder}" only — placeholder is not an accessible label`
          : 'Control lacks <label>, aria-label, aria-labelledby, or title',
      });
    }
  }

  if (controls.length === 0) {
    checks.push(makeCheckRecord({
      ruleId: 'label',
      title: 'Form input labels',
      outcome: 'not_applicable',
      impact: 'serious',
      explanation: 'No interactive form input, select, or textarea controls were present in the HTML response.',
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships & 4.1.2 Name, Role, Value',
    }));
  } else if (unlabeledControls.length > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'label',
      title: 'Form inputs missing accessible labels',
      outcome: 'failed',
      impact: 'critical',
      explanation: `${unlabeledControls.length} of ${controls.length} form control(s) lack a programmatic <label>, aria-label, or aria-labelledby association.`,
      affectedUserGroups: ['Screen reader users', 'Voice control users', 'Motor-impaired users clicking labels'],
      affectedCount: unlabeledControls.length,
      elements: unlabeledControls.slice(0, 25),
      codeEvidence: unlabeledControls[0].htmlSnippet,
      remediation: {
        summary: 'Associate every form control with a visible <label for="..."> element or explicit aria-label.',
        codeExample: '<label for="email-input">Email address</label>\n<input id="email-input" type="email" name="email">',
      },
      guideline: 'WCAG 2.1 Level A · 1.3.1 Info and Relationships & 3.3.2 Labels or Instructions',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'label',
      title: `Form input labels valid (${controls.length} controls)`,
      outcome: 'passed',
      impact: 'critical',
      explanation: `All ${controls.length} interactive form control(s) have programmatic labels.`,
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 1.3.1 & 4.1.2 Name, Role, Value',
    }));
  }

  // 12. Empty links (<a href> without accessible name)
  const linkEls = $('a[href]').toArray().filter((el) => !isElementHidden($, el));
  const emptyLinks = [];
  for (const a of linkEls) {
    const node = $(a);
    const text = safeTrim(node.text(), 140);
    const ariaLabel = safeTrim(node.attr('aria-label'), 140);
    const labelledBy = resolveIdsText($, node.attr('aria-labelledby'));
    const titleAttr = safeTrim(node.attr('title'), 140);
    const childImgAlt = safeTrim(node.find('img[alt]').first().attr('alt'), 140);
    const childSvgTitle = safeTrim(node.find('svg title').first().text(), 140);
    if (!text && !ariaLabel && !labelledBy && !titleAttr && !childImgAlt && !childSvgTitle) {
      emptyLinks.push({
        selector: buildCssSelector($, a),
        htmlSnippet: clipSnippet($.html(a)),
        detail: `Empty link pointing to ${safeTrim(node.attr('href'), 100)}`,
      });
    }
  }
  if (linkEls.length === 0) {
    checks.push(makeCheckRecord({
      ruleId: 'link-name',
      title: 'Accessible link names',
      outcome: 'not_applicable',
      impact: 'serious',
      explanation: 'No visible <a> anchor elements were found.',
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 2.4.4 Link Purpose & 4.1.2 Name, Role, Value',
    }));
  } else if (emptyLinks.length > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'link-name',
      title: 'Links without accessible text',
      outcome: 'failed',
      impact: 'serious',
      explanation: `${emptyLinks.length} of ${linkEls.length} link(s) have no visible text, aria-label, or image alt description. Screen readers announce only the raw URL or "link".`,
      affectedUserGroups: ['Screen reader users', 'Voice navigation users'],
      affectedCount: emptyLinks.length,
      elements: emptyLinks.slice(0, 25),
      codeEvidence: emptyLinks[0].htmlSnippet,
      remediation: {
        summary: 'Add clear link text or an aria-label attribute for icon-only links.',
        codeExample: '<a href="/search" aria-label="Search documentation"><svg aria-hidden="true">...</svg></a>',
      },
      guideline: 'WCAG 2.1 Level A · 2.4.4 Link Purpose (In Context) & 4.1.2 Name, Role, Value',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'link-name',
      title: `Links have accessible names (${linkEls.length} inspected)`,
      outcome: 'passed',
      impact: 'serious',
      explanation: `All ${linkEls.length} inspected anchor links expose a non-empty accessible name.`,
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 2.4.4 Link Purpose & 4.1.2',
    }));
  }

  // 13. Buttons without accessible names
  const buttonEls = $('button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]')
    .toArray()
    .filter((el) => !isElementHidden($, el));
  const emptyButtons = [];
  for (const btn of buttonEls) {
    const node = $(btn);
    const tag = String(btn.tagName || '').toLowerCase();
    const text = safeTrim(node.text(), 140);
    const valueAttr = tag === 'input' ? safeTrim(node.attr('value'), 140) : '';
    const ariaLabel = safeTrim(node.attr('aria-label'), 140);
    const labelledBy = resolveIdsText($, node.attr('aria-labelledby'));
    const titleAttr = safeTrim(node.attr('title'), 140);
    const childImgAlt = safeTrim(node.find('img[alt]').first().attr('alt'), 140);
    if (!text && !valueAttr && !ariaLabel && !labelledBy && !titleAttr && !childImgAlt) {
      emptyButtons.push({
        selector: buildCssSelector($, btn),
        htmlSnippet: clipSnippet($.html(btn)),
        detail: 'Interactive button lacks visible text or aria-label',
      });
    }
  }
  if (buttonEls.length === 0) {
    checks.push(makeCheckRecord({
      ruleId: 'button-name',
      title: 'Accessible button names',
      outcome: 'not_applicable',
      impact: 'critical',
      explanation: 'No button controls were detected in static HTML.',
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 4.1.2 Name, Role, Value',
    }));
  } else if (emptyButtons.length > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'button-name',
      title: 'Buttons without accessible names',
      outcome: 'failed',
      impact: 'critical',
      explanation: `${emptyButtons.length} of ${buttonEls.length} button control(s) have no discernible label for screen readers or speech recognition.`,
      affectedUserGroups: ['Screen reader users', 'Voice control users'],
      affectedCount: emptyButtons.length,
      elements: emptyButtons.slice(0, 25),
      codeEvidence: emptyButtons[0].htmlSnippet,
      remediation: {
        summary: 'Provide visible text inside <button> or add an aria-label on icon-only buttons.',
        codeExample: '<button type="button" aria-label="Close navigation menu"><svg aria-hidden="true">...</svg></button>',
      },
      guideline: 'WCAG 2.1 Level A · 4.1.2 Name, Role, Value',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'button-name',
      title: `Buttons have accessible names (${buttonEls.length} inspected)`,
      outcome: 'passed',
      impact: 'critical',
      explanation: `All ${buttonEls.length} inspected button controls expose a discernible accessible name.`,
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 4.1.2 Name, Role, Value',
    }));
  }

  // 14. Duplicate HTML IDs
  const idMap = new Map();
  $('[id]').each((_, el) => {
    const id = String($(el).attr('id') || '').trim();
    if (!id) return;
    if (!idMap.has(id)) idMap.set(id, []);
    idMap.get(id).push(el);
  });
  const duplicateIdElements = [];
  for (const [id, els] of idMap.entries()) {
    if (els.length > 1) {
      duplicateIdElements.push({
        selector: `#${id}`,
        htmlSnippet: clipSnippet($.html(els[0])),
        detail: `id="${id}" appears ${els.length} times in the document`,
      });
    }
  }
  if (idMap.size === 0) {
    checks.push(makeCheckRecord({
      ruleId: 'duplicate-id',
      title: 'Unique HTML IDs',
      outcome: 'not_applicable',
      impact: 'moderate',
      explanation: 'No element id attributes were present in the document.',
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 4.1.1 Parsing / 1.3.1 Relationships',
    }));
  } else if (duplicateIdElements.length > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'duplicate-id',
      title: 'Duplicate HTML id attributes detected',
      outcome: 'failed',
      impact: 'serious',
      explanation: `${duplicateIdElements.length} id value(s) appear more than once. Duplicate IDs break <label for>, aria-labelledby, and aria-describedby associations.`,
      affectedUserGroups: ['Screen reader users', 'Assistive technology relying on ID references'],
      affectedCount: duplicateIdElements.length,
      elements: duplicateIdElements.slice(0, 25),
      codeEvidence: duplicateIdElements[0].htmlSnippet,
      remediation: {
        summary: 'Ensure every id attribute value is unique across the HTML document.',
        codeExample: '<input id="newsletter-email-footer" type="email">',
      },
      guideline: 'WCAG 2.1 Level A · 4.1.1 / 1.3.1 Unique ID References',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'duplicate-id',
      title: `HTML IDs are unique (${idMap.size} inspected)`,
      outcome: 'passed',
      impact: 'moderate',
      explanation: `All ${idMap.size} id attributes in the document are unique.`,
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 1.3.1 & 4.1.1',
    }));
  }

  // 15. ARIA attributes validation
  const allIdSet = new Set(idMap.keys());
  const ariaIssues = [];
  $('*').each((_, el) => {
    const attribs = el.attribs || {};
    const node = $(el);
    if (attribs.role !== undefined) {
      const tokens = String(attribs.role || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
      if (tokens.length > 0 && !tokens.some((r) => KNOWN_WAI_ARIA_ROLES.has(r))) {
        ariaIssues.push({
          selector: buildCssSelector($, el),
          htmlSnippet: clipSnippet($.html(el)),
          detail: `Unrecognized ARIA role="${safeTrim(attribs.role, 60)}"`,
        });
      }
    }
    for (const [attrName, attrVal] of Object.entries(attribs)) {
      const lowerAttr = attrName.toLowerCase();
      if (!lowerAttr.startsWith('aria-')) continue;
      const trimmedVal = String(attrVal ?? '').trim();
      if (ARIA_BOOLEAN_ATTRS.has(lowerAttr)) {
        const allowed = lowerAttr === 'aria-expanded' || lowerAttr === 'aria-hidden'
          ? new Set(['true', 'false'])
          : new Set(['true', 'false', 'mixed', 'undefined']);
        if (!allowed.has(trimmedVal.toLowerCase())) {
          ariaIssues.push({
            selector: buildCssSelector($, el),
            htmlSnippet: clipSnippet($.html(el)),
            detail: `Invalid boolean value ${lowerAttr}="${safeTrim(trimmedVal, 40)}"`,
          });
        }
      }
      if ((lowerAttr === 'aria-labelledby' || lowerAttr === 'aria-describedby') && trimmedVal) {
        const missingRefs = trimmedVal.split(/\s+/).filter((refId) => refId && !allIdSet.has(refId));
        if (missingRefs.length > 0) {
          ariaIssues.push({
            selector: buildCssSelector($, el),
            htmlSnippet: clipSnippet($.html(el)),
            detail: `${lowerAttr} references missing id(s): ${missingRefs.slice(0, 3).join(', ')}`,
          });
        }
      }
      if (lowerAttr === 'aria-label' && trimmedVal === '') {
        ariaIssues.push({
          selector: buildCssSelector($, el),
          htmlSnippet: clipSnippet($.html(el)),
          detail: 'Empty aria-label="" provides no accessible name',
        });
      }
    }
    void node;
  });

  if (ariaIssues.length > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'aria-attributes',
      title: 'Invalid or broken ARIA attributes',
      outcome: 'failed',
      impact: 'serious',
      explanation: `${ariaIssues.length} element(s) contain invalid WAI-ARIA role/attribute values or point to missing target IDs.`,
      affectedUserGroups: ['Screen reader users', 'Braille & switch-access users'],
      affectedCount: ariaIssues.length,
      elements: ariaIssues.slice(0, 25),
      codeEvidence: ariaIssues[0].htmlSnippet,
      remediation: {
        summary: 'Use valid WAI-ARIA role/state values and confirm all aria-labelledby/aria-describedby IDs exist in the DOM.',
        codeExample: '<section aria-labelledby="section-heading">\n  <h2 id="section-heading">Latest Updates</h2>\n</section>',
      },
      guideline: 'WCAG 2.1 Level A · 4.1.2 Name, Role, Value',
    }));
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'aria-attributes',
      title: 'ARIA roles and references valid in static markup',
      outcome: 'passed',
      impact: 'serious',
      explanation: 'No invalid ARIA role names, empty aria-label attributes, or dangling ID references were detected.',
      affectedCount: 0,
      guideline: 'WCAG 2.1 Level A · 4.1.2 Name, Role, Value',
    }));
  }

  // 16. Positive tabindex
  const positiveTabIndexElements = [];
  $('[tabindex]').each((_, el) => {
    if (isElementHidden($, el)) return;
    const raw = String($(el).attr('tabindex') || '').trim();
    const num = Number.parseInt(raw, 10);
    if (Number.isInteger(num) && num > 0) {
      positiveTabIndexElements.push({
        selector: buildCssSelector($, el),
        htmlSnippet: clipSnippet($.html(el)),
        detail: `tabindex="${num}" overrides natural DOM focus order`,
      });
    }
  });
  checks.push(
    positiveTabIndexElements.length > 0
      ? makeCheckRecord({
        ruleId: 'tabindex',
        title: 'Positive tabindex disrupts keyboard focus order',
        outcome: 'failed',
        impact: 'serious',
        explanation: `${positiveTabIndexElements.length} element(s) specify tabindex > 0, creating unpredictable keyboard Tab jumps.`,
        affectedUserGroups: ['Keyboard-only users', 'Switch device users', 'Screen reader users'],
        affectedCount: positiveTabIndexElements.length,
        elements: positiveTabIndexElements.slice(0, 25),
        codeEvidence: positiveTabIndexElements[0].htmlSnippet,
        remediation: {
          summary: 'Replace positive tabindex values with tabindex="0" or rely on native DOM element order.',
          codeExample: '<button type="button">Continue</button>',
        },
        guideline: 'WCAG 2.1 Level A · 2.4.3 Focus Order',
      })
      : makeCheckRecord({
        ruleId: 'tabindex',
        title: 'No positive tabindex overrides detected',
        outcome: 'passed',
        impact: 'moderate',
        explanation: 'No elements use tabindex > 0.',
        affectedCount: 0,
        guideline: 'WCAG 2.1 Level A · 2.4.3 Focus Order',
      })
  );

  // 17. Skip link
  const skipLinkEl = $('a[href^="#"]').toArray().find((a) => {
    const href = String($(a).attr('href') || '');
    const txt = `${$(a).text()} ${$(a).attr('aria-label') || ''}`.toLowerCase();
    return href.length > 1 && /(skip|main|content|navigation)/.test(txt);
  });
  checks.push(makeCheckRecord({
    ruleId: 'skip-link',
    title: skipLinkEl ? 'Skip-to-content link present' : 'No skip-to-content link detected',
    outcome: skipLinkEl ? 'passed' : 'needs_review',
    impact: 'minor',
    explanation: skipLinkEl
      ? `Detected skip link: "${safeTrim($(skipLinkEl).text() || $(skipLinkEl).attr('aria-label'), 80)}" → ${$(skipLinkEl).attr('href')}.`
      : 'No skip-to-content link (e.g. <a href="#main-content">Skip to main content</a>) was found near the top of the document.',
    affectedCount: skipLinkEl ? 0 : 1,
    verificationStatus: skipLinkEl ? 'deterministic_static_html' : 'requires_manual_review',
    remediation: skipLinkEl ? null : {
      summary: 'Provide a skip link before repeated navigation blocks so keyboard users can jump straight to main content.',
      codeExample: '<a class="skip-link" href="#main-content">Skip to main content</a>',
    },
    guideline: 'WCAG 2.1 Level A · 2.4.1 Bypass Blocks',
  }));

  // 18. Rendered browser & axe-core checks (only populated when actual browser instrumentation ran)
  const hasAxeAudit = Boolean(browserAudit && typeof browserAudit === 'object' && Array.isArray(browserAudit.violations));
  const checkById = new Map(checks.map((c) => [c.ruleId, c]));

  if (layoutMetrics && typeof layoutMetrics === 'object') {
    const overflowDetected = Boolean(layoutMetrics.horizontalOverflowDetected);
    checks.push(makeCheckRecord({
      ruleId: 'horizontal-overflow-reflow',
      title: overflowDetected ? 'Horizontal overflow detected at mobile/rendered viewport' : 'No horizontal overflow at rendered viewport',
      outcome: overflowDetected ? 'failed' : 'passed',
      impact: 'serious',
      explanation: overflowDetected
        ? `Rendered document width (${layoutMetrics.contentWidthPx}px) exceeded viewport width (${layoutMetrics.viewportWidth}px) by ${layoutMetrics.horizontalOverflowPx || 0}px.`
        : `Rendered document fits within viewport (${layoutMetrics.viewportWidth}px width).`,
      affectedUserGroups: ['Low-vision users zooming or using mobile viewports'],
      affectedCount: overflowDetected ? 1 : 0,
      remediation: overflowDetected ? {
        summary: 'Prevent fixed-width containers from overflowing horizontally at narrow viewports.',
        codeExample: 'img, pre, table { max-width: 100%; overflow-x: auto; }',
      } : null,
      guideline: 'WCAG 2.1 Level AA · 1.4.10 Reflow',
      verificationStatus: 'browser_axe_core',
      sourceEngine: 'android_layout_metrics',
    }));
  }

  let axeRenderedRulesCount = 0;
  if (hasAxeAudit) {
    const appendAxeRule = (entry, outcome, verificationStatus) => {
      if (!entry?.id) return;
      axeRenderedRulesCount += 1;
      const nodes = Array.isArray(entry.nodes) ? entry.nodes.slice(0, 25).map((n) => ({
        selector: Array.isArray(n.target) ? n.target.join(' ') : String(n.target || ''),
        htmlSnippet: clipSnippet(n.html || ''),
        detail: safeTrim(n.failureSummary || entry.help, 220),
      })) : [];
      const mapped = makeCheckRecord({
        ruleId: entry.id,
        title: entry.help || entry.id,
        outcome,
        impact: entry.impact || (outcome === 'passed' ? 'info' : 'moderate'),
        explanation: entry.description || entry.help || '',
        affectedUserGroups: entry.id === 'color-contrast'
          ? ['Low-vision users', 'Color-blind users', 'Mobile outdoor readers']
          : ['Screen reader & assistive-technology users'],
        affectedCount: outcome === 'passed' ? 0 : Math.max(nodes.length, Number(entry.nodeCount) || 0),
        elements: nodes,
        codeEvidence: nodes[0]?.htmlSnippet || null,
        remediation: outcome === 'passed' ? null : {
          summary: entry.help || 'Resolve the reported rendered DOM accessibility rule.',
          codeExample: nodes[0]?.htmlSnippet || '',
          note: entry.helpUrl ? `Reference: ${entry.helpUrl}` : undefined,
        },
        guideline: Array.isArray(entry.tags)
          ? entry.tags.filter((t) => /^wcag/i.test(t)).join(', ') || null
          : null,
        verificationStatus,
        sourceEngine: 'android_webview_axe',
      });

      const existing = checkById.get(entry.id);
      if (existing) {
        // Rendered axe-core supersedes static assumption ONLY when axe actually ran on this rule
        if (outcome === 'failed' || existing.outcome !== 'failed') {
          Object.assign(existing, mapped);
        }
      } else {
        checks.push(mapped);
        checkById.set(entry.id, mapped);
      }
    };

    for (const v of browserAudit.violations || []) appendAxeRule(v, 'failed', 'browser_axe_core');
    for (const inc of browserAudit.incomplete || []) appendAxeRule(inc, 'needs_review', 'requires_manual_review');
    for (const p of browserAudit.passes || []) {
      if (!checkById.has(p.id) || ['color-contrast', 'label', 'button-name', 'link-name', 'image-alt', 'html-has-lang', 'document-title'].includes(p.id)) {
        appendAxeRule(p, 'passed', 'browser_axe_core');
      }
    }
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'color-contrast',
      title: 'Visual text color contrast',
      outcome: 'not_tested',
      impact: 'serious',
      explanation: 'Static HTTP HTML inspection does not evaluate external stylesheets or computed pixel foreground/background contrast ratios.',
      verificationStatus: 'not_tested',
      sourceEngine: 'none',
      guideline: 'WCAG 2.1 Level AA · 1.4.3 Contrast (Minimum)',
    }));
    checks.push(makeCheckRecord({
      ruleId: 'dynamic-dom-js',
      title: 'Client-side JavaScript rendered DOM',
      outcome: 'not_tested',
      impact: 'moderate',
      explanation: 'Static HTML scan inspects only initial server HTML without running client-side React/SPA scripts.',
      verificationStatus: 'not_tested',
      sourceEngine: 'none',
    }));
  }

  // Honest coverage boundary: interactive keyboard Tab/Escape/focus traps are never faked as passed
  checks.push(makeCheckRecord({
    ruleId: 'keyboard-navigation',
    title: 'Interactive keyboard navigation & focus traps',
    outcome: 'not_tested',
    impact: 'serious',
    explanation: 'Automated HTTP and single-frame DOM inspections do not simulate live Tab/Shift+Tab, modal focus trapping, or keyboard-only widget operation.',
    verificationStatus: 'not_tested',
    sourceEngine: 'none',
    guideline: 'WCAG 2.1 Level A · 2.1.1 Keyboard & 2.1.2 No Keyboard Trap',
  }));

  const impactRank = { critical: 0, serious: 1, moderate: 2, minor: 3, info: 4 };
  const findings = checks
    .filter((c) => c.outcome === 'failed' || c.outcome === 'needs_review')
    .sort((a, b) => {
      if (a.outcome !== b.outcome) return a.outcome === 'failed' ? -1 : 1;
      return (impactRank[a.impact] ?? 4) - (impactRank[b.impact] ?? 4);
    });

  const failedChecks = checks.filter((c) => c.outcome === 'failed').length;
  const needsReviewChecks = checks.filter((c) => c.outcome === 'needs_review').length;
  const passedChecks = checks.filter((c) => c.outcome === 'passed').length;
  const notApplicableChecks = checks.filter((c) => c.outcome === 'not_applicable').length;
  const notTestedChecks = checks.filter((c) => c.outcome === 'not_tested').length;
  const totalViolatingElements = checks
    .filter((c) => c.outcome === 'failed')
    .reduce((sum, c) => sum + (c.affectedCount || 0), 0);

  let headline = 'No definite accessibility issues detected in inspected scope.';
  if (failedChecks > 0 && needsReviewChecks > 0) {
    headline = `${failedChecks} accessibility issue${failedChecks === 1 ? '' : 's'} identified and ${needsReviewChecks} check${needsReviewChecks === 1 ? '' : 's'} needing review.`;
  } else if (failedChecks > 0) {
    headline = `${failedChecks} accessibility issue${failedChecks === 1 ? '' : 's'} identified.`;
  } else if (needsReviewChecks > 0) {
    headline = `No definite errors detected; ${needsReviewChecks} check${needsReviewChecks === 1 ? '' : 's'} require${needsReviewChecks === 1 ? 's' : ''} contextual review.`;
  }

  const resolvedMethod = hasAxeAudit
    ? 'browser_axe_core'
    : (testingMethod === 'browser_rendered' ? 'browser_rendered' : 'static_html');

  return {
    schemaVersion: ACCESSIBILITY_REPORT_VERSION,
    overview: {
      targetUrl: targetUrl || resolvedUrl,
      finalUrl: resolvedUrl,
      completedAt: scanTimestamp,
      status: 'completed',
      testingMethod: resolvedMethod,
      headline,
      summaryDescription: hasAxeAudit
        ? `Inspected rendered DOM (${axeRenderedRulesCount} axe-core rules) and static HTML structure${truncated ? ' (source HTML truncated at byte cap)' : ''}.`
        : `Inspected static HTTP HTML structure${truncated ? ` (first ${Math.round(actualCapturedBytes / 1024)} KiB of ${Math.round(actualTotalBytes / 1024)} KiB analyzed)` : ''}. Rendered CSS contrast and interactive keyboard flows were not executed.`,
      counts: {
        failedChecks,
        needsReviewChecks,
        passedChecks,
        notApplicableChecks,
        notTestedChecks,
        totalViolatingElements,
        inspectedImages: imgEls.length,
        missingAltImages: missingAltElements.length,
        emptyAltImages: emptyAltElements.length,
        inspectedControls: controls.length,
        unlabeledControls: unlabeledControls.length,
        totalLinks: linkEls.length,
        emptyLinks: emptyLinks.length,
        totalButtons: buttonEls.length,
        emptyButtons: emptyButtons.length,
        headingCount: headingItems.length,
      },
      htmlTruncated: truncated,
      capturedBytes: actualCapturedBytes,
      totalResponseBytes: actualTotalBytes,
    },
    findings,
    checks,
    coverage: {
      staticHtml: {
        status: 'inspected',
        label: 'Static HTML structure',
        detail: `17 structural WCAG rules parsed with Cheerio across ${imgEls.length} images, ${controls.length} form controls, ${linkEls.length} links, and ${buttonEls.length} buttons.`,
      },
      renderedBrowser: hasAxeAudit
        ? {
          status: 'inspected',
          label: 'Rendered browser DOM & color contrast',
          detail: `Executed axe-core (${browserAudit.engineVersion || 'WCAG 2.1 A/AA'}) in isolated Android WebView.`,
        }
        : {
          status: layoutMetrics ? 'partial' : 'not_tested',
          label: 'Rendered browser DOM & color contrast',
          detail: layoutMetrics
            ? 'Viewport overflow measured in WebView; color contrast and JS-rendered axe-core rules require a Browser Accessibility scan on an updated node.'
            : 'Not tested — static HTML scans do not evaluate computed CSS color contrast or client-side rendered scripts.',
        },
      manualAndInteractive: {
        status: 'not_tested',
        label: 'Keyboard navigation & screen-reader flows',
        detail: 'Not tested — manual keyboard Tab/Enter verification and screen-reader testing are still required.',
      },
    },
    evidence: {
      sourceHtmlExcerpt: cleanHtml.slice(0, ACCESSIBILITY_EXCERPT_MAX_CHARS),
      capturedBytes: actualCapturedBytes,
      totalResponseBytes: actualTotalBytes,
      htmlTruncated: truncated,
      contentType: contentType || null,
      httpStatus: statusCode ?? null,
      parser: hasAxeAudit ? 'cheerio+axe-core' : 'cheerio',
      viewport: layoutMetrics
        ? { width: layoutMetrics.viewportWidth, height: layoutMetrics.viewportHeight, overflowDetected: Boolean(layoutMetrics.horizontalOverflowDetected) }
        : null,
    },
  };
};

/**
 * Reconstructs an honest v2 AccessibilityReport from older legacy TaskResult rows
 * where only boolean/integer serviceEvidence flags were persisted.
 * Unmeasured checks remain `not_tested` rather than silently failing or passing.
 */
export const buildAccessibilityReportFromLegacy = (task, result) => {
  const execs = Array.isArray(result?.resultData?.executions) ? result.resultData.executions : [];
  const lastExec = [...execs].reverse().find((e) => e?.serviceEvidence) || execs[execs.length - 1] || null;
  const se = lastExec?.serviceEvidence || null;
  const statusCode = lastExec?.statusCode ?? result?.statusCode ?? null;
  const completedAt = result?.completedAt || result?.updatedAt || task?.updatedAt || new Date();

  if (!se || result?.success === false || (typeof statusCode === 'number' && statusCode >= 400)) {
    return analyzeAccessibilityHtml({
      html: '',
      statusCode,
      finalUrl: lastExec?.finalUrl || task?.targetUrl,
      targetUrl: task?.targetUrl,
      completedAt,
      testingMethod: 'legacy_static_summary',
    });
  }

  const checks = [];
  const pushFlagCheck = ({ ruleId, flagValue, passTitle, failTitle, impact, explanation, codeExample, guideline, emptyReviewNote }) => {
    if (flagValue === true) {
      checks.push(makeCheckRecord({
        ruleId,
        title: passTitle,
        outcome: 'passed',
        impact,
        explanation,
        guideline,
        sourceEngine: 'legacy_node_flags',
      }));
    } else if (flagValue === false) {
      checks.push(makeCheckRecord({
        ruleId,
        title: failTitle,
        outcome: emptyReviewNote ? 'needs_review' : 'failed',
        impact,
        explanation,
        affectedCount: 1,
        remediation: codeExample ? { summary: failTitle, codeExample } : null,
        guideline,
        verificationStatus: emptyReviewNote ? 'requires_manual_review' : 'deterministic_static_html',
        sourceEngine: 'legacy_node_flags',
      }));
    } else {
      checks.push(makeCheckRecord({
        ruleId,
        title: failTitle,
        outcome: 'not_tested',
        impact: 'info',
        explanation: 'This check was not recorded by the legacy node scanner version.',
        verificationStatus: 'not_tested',
        sourceEngine: 'legacy_node_flags',
      }));
    }
  };

  pushFlagCheck({
    ruleId: 'html-has-lang',
    flagValue: se.hasHtmlLang,
    passTitle: 'Document language declared',
    failTitle: 'HTML lang attribute not matched by legacy scanner',
    impact: 'serious',
    explanation: se.hasHtmlLang === false
      ? 'Legacy static scanner reported missing quoted <html lang="...">. Re-run with Scanner 2.0 to verify unquoted attributes (e.g. lang=en).'
      : 'Root <html> language attribute reported present.',
    codeExample: '<html lang="en">',
    guideline: 'WCAG 2.1 Level A · 3.1.1 Language of Page',
  });
  pushFlagCheck({
    ruleId: 'document-title',
    flagValue: se.hasDocumentTitle,
    passTitle: 'Document title is present',
    failTitle: 'Missing or blank document title',
    impact: 'serious',
    explanation: se.hasDocumentTitle === true ? 'Non-empty <title> element reported.' : 'Missing or blank <title> element.',
    codeExample: '<title>Page Title</title>',
    guideline: 'WCAG 2.1 Level A · 2.4.2 Page Titled',
  });
  pushFlagCheck({
    ruleId: 'meta-viewport',
    flagValue: se.hasViewportMeta,
    passTitle: 'Responsive viewport metadata present',
    failTitle: 'Viewport meta tag not matched by legacy scanner',
    impact: 'moderate',
    explanation: se.hasViewportMeta === false
      ? 'Legacy static scanner reported missing quoted name="viewport". Re-run with Scanner 2.0 to verify unquoted attributes (e.g. name=viewport).'
      : 'Responsive viewport metadata reported present.',
    codeExample: '<meta name="viewport" content="width=device-width, initial-scale=1">',
    guideline: 'WCAG 2.1 Level AA · 1.4.4 / 1.4.10',
  });
  pushFlagCheck({
    ruleId: 'landmark-one-main',
    flagValue: se.hasMainLandmark,
    passTitle: 'Main content landmark present',
    failTitle: 'Missing main landmark',
    impact: 'moderate',
    explanation: se.hasMainLandmark === true ? '<main> or role="main" detected.' : 'Missing <main> or role="main" landmark.',
    codeExample: '<main>...</main>',
    guideline: 'WCAG 2.1 Level A · 1.3.1',
  });

  if (typeof se.hasH1Heading === 'boolean') {
    pushFlagCheck({
      ruleId: 'page-has-heading-one',
      flagValue: se.hasH1Heading,
      passTitle: 'Primary H1 heading present',
      failTitle: 'No primary H1 heading detected',
      impact: 'moderate',
      explanation: se.hasH1Heading ? 'At least one <h1> heading found.' : 'No <h1> element detected in static HTML.',
      codeExample: '<h1>Page Title</h1>',
      guideline: 'WCAG 2.1 Level A · 1.3.1',
    });
  } else {
    checks.push(makeCheckRecord({
      ruleId: 'page-has-heading-one',
      title: 'Primary H1 heading (not recorded by legacy scanner)',
      outcome: 'needs_review',
      impact: 'moderate',
      explanation: 'Legacy node scanner omitted the hasH1Heading flag whenever <h1> was absent rather than recording false.',
      affectedCount: 1,
      verificationStatus: 'requires_manual_review',
      sourceEngine: 'legacy_node_flags',
    }));
  }

  const imgCount = Number.isInteger(se.imageCount) ? se.imageCount : 0;
  const missingAlt = Number.isInteger(se.imagesMissingAlt) ? se.imagesMissingAlt : 0;
  const emptyAlt = Number.isInteger(se.imagesEmptyAltCount) ? se.imagesEmptyAltCount : 0;
  if (imgCount > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'image-alt',
      title: missingAlt > 0 ? 'Images missing alt attributes' : `No missing alt attributes detected (${imgCount} images)`,
      outcome: missingAlt > 0 ? 'failed' : 'passed',
      impact: 'critical',
      explanation: missingAlt > 0
        ? `${missingAlt} of ${imgCount} image(s) missing alt attribute.`
        : `All ${imgCount} inspected <img> tags included an alt attribute.`,
      affectedCount: missingAlt,
      guideline: 'WCAG 2.1 Level A · 1.1.1 Non-text Content',
      sourceEngine: 'legacy_node_flags',
    }));
    if (emptyAlt > 0) {
      checks.push(makeCheckRecord({
        ruleId: 'image-alt-empty-review',
        title: 'Images with empty alt="" require contextual review',
        outcome: 'needs_review',
        impact: 'moderate',
        explanation: `${emptyAlt} image(s) had empty alt="". Confirm whether those images are purely decorative.`,
        affectedCount: emptyAlt,
        verificationStatus: 'requires_manual_review',
        guideline: 'WCAG 2.1 Level A · 1.1.1',
        sourceEngine: 'legacy_node_flags',
      }));
    }
  }

  if (Number.isInteger(se.unlabeledFormFields) && se.unlabeledFormFields > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'label',
      title: 'Form inputs missing accessible labels',
      outcome: 'failed',
      impact: 'critical',
      explanation: `${se.unlabeledFormFields} form field(s) lacked programmatic labels in the legacy scan.`,
      affectedCount: se.unlabeledFormFields,
      guideline: 'WCAG 2.1 Level A · 1.3.1 & 3.3.2',
      sourceEngine: 'legacy_node_flags',
    }));
  }
  if (Number.isInteger(se.positiveTabIndexCount) && se.positiveTabIndexCount > 0) {
    checks.push(makeCheckRecord({
      ruleId: 'tabindex',
      title: 'Positive tabindex disrupts keyboard focus order',
      outcome: 'failed',
      impact: 'serious',
      explanation: `${se.positiveTabIndexCount} element(s) used positive tabindex.`,
      affectedCount: se.positiveTabIndexCount,
      guideline: 'WCAG 2.1 Level A · 2.4.3',
      sourceEngine: 'legacy_node_flags',
    }));
  }

  for (const [id, title, reason] of [
    ['link-name', 'Accessible link names', 'Link text was not extracted by the legacy scanner version.'],
    ['button-name', 'Accessible button names', 'Button accessible names were not extracted by the legacy scanner version.'],
    ['duplicate-id', 'Unique HTML IDs', 'Duplicate IDs were not checked by the legacy scanner version.'],
    ['aria-attributes', 'ARIA attribute validity', 'ARIA roles/references were not checked by the legacy scanner version.'],
    ['color-contrast', 'Visual text color contrast', 'Not measured in static HTML scan.'],
    ['keyboard-navigation', 'Interactive keyboard navigation', 'Not tested automatically.'],
  ]) {
    checks.push(makeCheckRecord({
      ruleId: id,
      title,
      outcome: 'not_tested',
      impact: 'info',
      explanation: reason,
      verificationStatus: 'not_tested',
      sourceEngine: 'none',
    }));
  }

  const findings = checks.filter((c) => c.outcome === 'failed' || c.outcome === 'needs_review');
  const failedChecks = checks.filter((c) => c.outcome === 'failed').length;
  const needsReviewChecks = checks.filter((c) => c.outcome === 'needs_review').length;
  const passedChecks = checks.filter((c) => c.outcome === 'passed').length;
  const notTestedChecks = checks.filter((c) => c.outcome === 'not_tested').length;

  return {
    schemaVersion: ACCESSIBILITY_REPORT_VERSION,
    overview: {
      targetUrl: task?.targetUrl || '',
      finalUrl: lastExec?.finalUrl || task?.targetUrl || '',
      completedAt: new Date(completedAt).toISOString(),
      status: 'completed',
      testingMethod: 'legacy_static_summary',
      headline: failedChecks > 0
        ? `${failedChecks} static check${failedChecks === 1 ? '' : 's'} reported potential issues.`
        : 'Legacy static summary completed; re-run for full element-level DOM inspection.',
      summaryDescription: 'Converted from legacy node boolean flags. Re-running on an updated node provides Cheerio DOM element selectors, HTML snippets, and form/ARIA/button/link verification.',
      counts: {
        failedChecks,
        needsReviewChecks,
        passedChecks,
        notApplicableChecks: 0,
        notTestedChecks,
        totalViolatingElements: findings.reduce((s, f) => s + (f.affectedCount || 0), 0),
        inspectedImages: imgCount,
        missingAltImages: missingAlt,
        emptyAltImages: emptyAlt,
        inspectedControls: null,
        unlabeledControls: se.unlabeledFormFields ?? null,
        totalLinks: null,
        emptyLinks: null,
        totalButtons: null,
        emptyButtons: null,
        headingCount: null,
      },
      htmlTruncated: false,
      capturedBytes: null,
      totalResponseBytes: lastExec?.responseSizeBytes ?? null,
    },
    findings,
    checks,
    coverage: {
      staticHtml: {
        status: 'partial',
        label: 'Static HTML structure (legacy flags)',
        detail: 'Legacy scanner reported summary flags only without DOM element selectors or full ARIA/button/link coverage.',
      },
      renderedBrowser: {
        status: 'not_tested',
        label: 'Rendered browser DOM & color contrast',
        detail: 'Not tested — requires rendered browser accessibility audit.',
      },
      manualAndInteractive: {
        status: 'not_tested',
        label: 'Keyboard navigation & screen-reader flows',
        detail: 'Not tested — manual keyboard and screen-reader testing required.',
      },
    },
    evidence: {
      sourceHtmlExcerpt: null,
      capturedBytes: null,
      totalResponseBytes: lastExec?.responseSizeBytes ?? null,
      htmlTruncated: false,
      contentType: lastExec?.contentType || null,
      httpStatus: statusCode,
      parser: 'legacy_node_flags',
      viewport: null,
    },
  };
};

export const buildAccessibilityReportFromTaskResult = (task, result) => {
  if (result?.accessibilityAudit?.schemaVersion === ACCESSIBILITY_REPORT_VERSION) {
    return result.accessibilityAudit;
  }
  if (result?.browserPageInspect?.pageInspection && !result?.accessibilityAudit) {
    // Fallback if an existing BROWSER_PAGE_INSPECT result lacked accessibilityAudit
    return analyzeAccessibilityHtml({
      html: '',
      statusCode: result.browserPageInspect.httpStatus,
      finalUrl: result.browserPageInspect.finalUrl,
      targetUrl: task?.targetUrl,
      completedAt: result.browserPageInspect.executedAt || result.completedAt,
      testingMethod: 'browser_rendered',
      layoutMetrics: result.browserPageInspect.pageInspection?.visualDiagnostics || null,
    });
  }
  return buildAccessibilityReportFromLegacy(task, result);
};

export const compareAccessibilityReports = (currentReport, priorScans = []) => {
  if (!currentReport || !Array.isArray(priorScans) || priorScans.length === 0) {
    return null;
  }
  const currentMethod = currentReport?.overview?.testingMethod || 'static_html';
  const currentFailingMap = new Map(
    (currentReport.checks || [])
      .filter((c) => c.outcome === 'failed')
      .map((c) => [c.ruleId, c])
  );

  // Pick most recent scan with equivalent or compatible method first
  const comparablePrior = priorScans.find(
    (p) => p?.report?.overview?.testingMethod === currentMethod
  ) || priorScans[0];
  if (!comparablePrior?.report) return null;

  const prevReport = comparablePrior.report;
  const prevMethod = prevReport?.overview?.testingMethod || 'static_html';
  const comparable = prevMethod === currentMethod;
  const prevFailingMap = new Map(
    (prevReport.checks || [])
      .filter((c) => c.outcome === 'failed')
      .map((c) => [c.ruleId, c])
  );

  const newlyDetected = [];
  const persistent = [];
  const resolved = [];

  if (comparable) {
    for (const [ruleId, finding] of currentFailingMap.entries()) {
      if (prevFailingMap.has(ruleId)) persistent.push(finding);
      else newlyDetected.push(finding);
    }
    for (const [ruleId, prevFinding] of prevFailingMap.entries()) {
      if (!currentFailingMap.has(ruleId)) resolved.push(prevFinding);
    }
  }

  return {
    comparable,
    scopeNote: comparable
      ? `Compared against previous ${prevMethod.replace(/_/g, ' ')} scan.`
      : `Previous scan used a different testing scope (${prevMethod.replace(/_/g, ' ')} vs ${currentMethod.replace(/_/g, ' ')}); direct issue diff skipped to avoid misleading comparisons.`,
    previousTaskId: comparablePrior.taskId,
    previousCompletedAt: prevReport?.overview?.completedAt || comparablePrior.completedAt || null,
    previousCounts: prevReport?.overview?.counts || null,
    newlyDetected,
    persistent,
    resolved,
    recentScans: priorScans.slice(0, 6).map((s) => ({
      taskId: s.taskId,
      completedAt: s.report?.overview?.completedAt || s.completedAt,
      testingMethod: s.report?.overview?.testingMethod || 'unknown',
      failedChecks: s.report?.overview?.counts?.failedChecks ?? 0,
      needsReviewChecks: s.report?.overview?.counts?.needsReviewChecks ?? 0,
    })),
  };
};

const renderPdfBuffer = (buildFn) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    buildFn(doc);
    doc.end();
  });

export const buildAccessibilityReportExport = async ({
  task,
  result,
  evidence,
  report,
  history = null,
  format = 'html',
}) => {
  const fmt = String(format || 'html').toLowerCase();
  const baseName = `netshare-accessibility-report-${task._id}`;
  const ov = report?.overview || {};
  const counts = ov.counts || {};
  const failed = (report?.checks || []).filter((c) => c.outcome === 'failed');
  const needsReview = (report?.checks || []).filter((c) => c.outcome === 'needs_review');
  const passed = (report?.checks || []).filter((c) => c.outcome === 'passed');
  const notTested = (report?.checks || []).filter((c) => c.outcome === 'not_tested');
  const disclaimers = [
    'Automated static and single-view DOM accessibility scans cover a subset of WCAG 2.1/2.2 success criteria and do not certify complete WCAG compliance or legal accessibility conformance.',
    'Manual keyboard navigation, screen-reader announcements, cognitive comprehension, and multimedia captioning still require human evaluation.',
  ];

  if (fmt === 'json') {
    const payload = {
      generatedAt: new Date().toISOString(),
      disclaimer: disclaimers[0],
      targetUrl: ov.targetUrl || task.targetUrl,
      finalUrl: ov.finalUrl || task.targetUrl,
      region: evidence?.observedExitCountry || task.targetRegion,
      testingMethod: ov.testingMethod,
      overview: ov,
      findings: report?.findings || [],
      checks: report?.checks || [],
      coverage: report?.coverage || {},
      history,
      technicalDiagnostics: {
        taskId: String(task._id),
        status: task.status,
        httpStatus: result?.statusCode ?? null,
        latencyMs: result?.latencyMs ?? null,
        credits: task.estimatedCost ?? 0,
      },
    };
    return { contentType: 'application/json; charset=utf-8', filename: `${baseName}.json`, body: JSON.stringify(payload, null, 2) };
  }

  if (fmt === 'md' || fmt === 'markdown') {
    const lines = [
      '# Website Accessibility Report',
      '',
      `- **Website:** ${ov.targetUrl || task.targetUrl}`,
      `- **Scan Timestamp:** ${ov.completedAt || result?.completedAt || new Date().toISOString()}`,
      `- **Region:** ${evidence?.observedExitCountry || task.targetRegion}`,
      `- **Testing Method:** ${String(ov.testingMethod || 'static_html').replace(/_/g, ' ')}`,
      '',
      `## Executive Summary`,
      `${ov.headline || 'Completed accessibility inspection.'}`,
      '',
      `${ov.summaryDescription || ''}`,
      '',
      `- Reported definite issues: **${counts.failedChecks ?? failed.length}**`,
      `- Needs contextual review: **${counts.needsReviewChecks ?? needsReview.length}**`,
      `- Checks passed: **${counts.passedChecks ?? passed.length}**`,
      `- Not tested: **${counts.notTestedChecks ?? notTested.length}**`,
      '',
      '## Detected Accessibility Issues & Items Needing Review',
      ...(failed.concat(needsReview).length
        ? failed.concat(needsReview).flatMap((f) => [
          `### [${f.outcome === 'failed' ? 'FAILED' : 'NEEDS REVIEW'}] ${f.title} (${f.impact})`,
          `- **Rule:** \`${f.ruleId}\`${f.guideline ? ` (${f.guideline})` : ''}`,
          `- **What is wrong:** ${f.explanation}`,
          ...(f.affectedUserGroups?.length ? [`- **Affected users:** ${f.affectedUserGroups.join(', ')}`] : []),
          `- **Affected elements:** ${f.affectedCount ?? 0}`,
          ...(f.elements?.slice(0, 5).map((e) => `  - \`${e.selector}\` — ${e.detail}`) || []),
          ...(f.codeEvidence ? [`- **Observed markup:** \`${f.codeEvidence}\``] : []),
          ...(f.remediation?.codeExample ? [`- **Suggested fix:**\n\`\`\`html\n${f.remediation.codeExample}\n\`\`\``] : []),
          '',
        ])
        : ['No definite accessibility issues or review flags were recorded.', '']),
      '## Passed Checks',
      ...(passed.length ? passed.map((c) => `- [PASS] ${c.title}`) : ['- None recorded.']),
      '',
      '## Untested Areas & Limitations',
      ...(notTested.length ? notTested.map((c) => `- [NOT TESTED] ${c.title}: ${c.explanation}`) : []),
      '',
      '## Disclaimer',
      ...disclaimers.map((d) => `> ${d}`),
    ];
    return { contentType: 'text/markdown; charset=utf-8', filename: `${baseName}.md`, body: lines.join('\n') };
  }

  if (fmt === 'html') {
    const issueHtml = failed.concat(needsReview).map((f) => `
      <section class="issue">
        <div class="issue-head">
          <span class="badge ${f.outcome === 'failed' ? 'bad' : 'warn'}">${f.outcome === 'failed' ? 'Failed' : 'Needs Review'} · ${escapeHtml(f.impact)}</span>
          <strong>${escapeHtml(f.title)}</strong>
          ${f.guideline ? `<span class="guide">${escapeHtml(f.guideline)}</span>` : ''}
        </div>
        <p>${escapeHtml(f.explanation)}</p>
        ${f.affectedUserGroups?.length ? `<p class="muted"><strong>Who could be affected:</strong> ${escapeHtml(f.affectedUserGroups.join(', '))}</p>` : ''}
        ${f.elements?.length ? `<p class="muted"><strong>Affected elements (${f.affectedCount}):</strong> ${f.elements.slice(0, 5).map((e) => `<code>${escapeHtml(e.selector)}</code>`).join(', ')}</p>` : ''}
        ${f.codeEvidence ? `<pre>${escapeHtml(f.codeEvidence)}</pre>` : ''}
        ${f.remediation?.codeExample ? `<p class="muted"><strong>Recommended fix:</strong> ${escapeHtml(f.remediation.summary || '')}</p><pre>${escapeHtml(f.remediation.codeExample)}</pre>` : ''}
      </section>
    `).join('');

    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Website Accessibility Report — ${escapeHtml(ov.targetUrl || task.targetUrl)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #111827; max-width: 880px; margin: 36px auto; padding: 0 20px; line-height: 1.55; }
  h1, h2 { color: #09090b; margin-top: 28px; }
  .meta { color: #52525b; font-size: 13px; border-bottom: 1px solid #e4e4e7; padding-bottom: 12px; }
  .kpi { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: 12px; margin: 18px 0; }
  .kpi div { border: 1px solid #e4e4e7; border-radius: 8px; padding: 12px; }
  .kpi strong { display: block; font-size: 20px; margin-top: 4px; }
  .issue { border-top: 1px solid #e4e4e7; padding: 16px 0; }
  .issue-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .badge { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; }
  .badge.bad { background: #fee2e2; color: #b91c1c; }
  .badge.warn { background: #fef3c7; color: #b45309; }
  .guide { font-size: 12px; color: #52525b; }
  .muted { font-size: 13px; color: #3f3f46; }
  pre, code { background: #f4f4f5; border-radius: 6px; font-family: ui-monospace, monospace; font-size: 12.5px; }
  pre { padding: 10px 12px; overflow-x: auto; }
  code { padding: 1px 5px; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
  th, td { border-bottom: 1px solid #e4e4e7; padding: 8px 10px; text-align: left; }
  .disclaimer { margin-top: 28px; padding: 12px 14px; background: #fafafa; border: 1px solid #e4e4e7; border-radius: 8px; font-size: 12.5px; color: #52525b; }
</style></head><body>
  <h1>Website Accessibility Report</h1>
  <div class="meta">${escapeHtml(ov.targetUrl || task.targetUrl)} · Region: ${escapeHtml(evidence?.observedExitCountry || task.targetRegion)} · Method: ${escapeHtml(String(ov.testingMethod || 'static_html').replace(/_/g, ' '))} · ${escapeHtml(ov.completedAt || '')}</div>
  <h2>Executive Summary</h2>
  <p><strong>${escapeHtml(ov.headline || '')}</strong><br>${escapeHtml(ov.summaryDescription || '')}</p>
  <div class="kpi">
    <div><span>Reported Issues</span><strong>${counts.failedChecks ?? failed.length}</strong></div>
    <div><span>Needs Review</span><strong>${counts.needsReviewChecks ?? needsReview.length}</strong></div>
    <div><span>Checks Passed</span><strong>${counts.passedChecks ?? passed.length}</strong></div>
    <div><span>Not Tested</span><strong>${counts.notTestedChecks ?? notTested.length}</strong></div>
  </div>
  <h2>Issues Requiring Attention</h2>
  ${issueHtml || '<p>No definite accessibility issues detected in the inspected scope.</p>'}
  <h2>All Checks (${(report?.checks || []).length})</h2>
  <table><tr><th>Check</th><th>Outcome</th><th>Affected</th><th>Impact</th></tr>
  ${(report?.checks || []).map((c) => `<tr><td>${escapeHtml(c.title)}</td><td>${escapeHtml(c.outcome)}</td><td>${escapeHtml(c.affectedCount ?? 0)}</td><td>${escapeHtml(c.impact)}</td></tr>`).join('')}
  </table>
  <div class="disclaimer"><strong>Limitations &amp; Non-Certification Notice:</strong> ${escapeHtml(disclaimers.join(' '))}</div>
</body></html>`;
    return { contentType: 'text/html; charset=utf-8', filename: `${baseName}.html`, body: html };
  }

  if (fmt === 'pdf') {
    const buffer = await renderPdfBuffer((doc) => {
      doc.fontSize(18).text('Website Accessibility Report');
      doc.moveDown(0.3);
      doc.fontSize(10).fillColor('#555555').text(`Target: ${ov.targetUrl || task.targetUrl}`);
      doc.text(`Region: ${evidence?.observedExitCountry || task.targetRegion} | Method: ${String(ov.testingMethod || 'static_html').replace(/_/g, ' ')} | Completed: ${ov.completedAt || ''}`);
      doc.moveDown(0.7);

      doc.fillColor('#111111').fontSize(12).text('Executive Summary');
      doc.fontSize(10).text(ov.headline || 'Completed inspection.');
      if (ov.summaryDescription) doc.text(ov.summaryDescription);
      doc.text(`Issues: ${counts.failedChecks ?? failed.length} | Needs Review: ${counts.needsReviewChecks ?? needsReview.length} | Passed: ${counts.passedChecks ?? passed.length} | Not Tested: ${counts.notTestedChecks ?? notTested.length}`);
      doc.moveDown(0.8);

      doc.fontSize(12).text('Detected Issues & Review Items');
      const items = failed.concat(needsReview);
      if (!items.length) {
        doc.fontSize(10).text('No definite accessibility issues recorded within inspected scope.');
      } else {
        for (const f of items) {
          doc.moveDown(0.4);
          doc.fontSize(10.5).text(`[${f.outcome.toUpperCase()} · ${f.impact}] ${f.title}`);
          doc.fontSize(9.5).fillColor('#333333').text(f.explanation || '');
          if (f.affectedCount) doc.text(`Affected elements: ${f.affectedCount}${f.elements?.[0]?.selector ? ` (e.g. ${f.elements[0].selector})` : ''}`);
          if (f.remediation?.codeExample) doc.text(`Fix example: ${f.remediation.codeExample}`);
          doc.fillColor('#111111');
        }
      }

      doc.moveDown(0.8);
      doc.fontSize(12).text('Passed Checks');
      doc.fontSize(9.5);
      (passed.length ? passed : [{ title: 'None recorded.' }]).forEach((c) => doc.text(`- ${c.title}`));

      doc.moveDown(0.8);
      doc.fontSize(12).text('Untested Areas & Limitations');
      doc.fontSize(9.5).fillColor('#555555');
      notTested.forEach((c) => doc.text(`- ${c.title}: ${c.explanation}`));
      doc.moveDown(0.4);
      disclaimers.forEach((d) => doc.text(`Notice: ${d}`));
    });
    return { contentType: 'application/pdf', filename: `${baseName}.pdf`, body: buffer };
  }

  // Expanded formula-safe CSV
  const headers = ['ruleId', 'title', 'outcome', 'impact', 'affectedCount', 'guideline', 'explanation', 'sampleSelector', 'suggestedFix'];
  const rows = (report?.checks || []).map((c) => [
    c.ruleId,
    c.title,
    c.outcome,
    c.impact,
    c.affectedCount ?? 0,
    c.guideline || '',
    c.explanation || '',
    c.elements?.[0]?.selector || '',
    c.remediation?.codeExample || c.remediation?.summary || '',
  ]);
  const csv = `${headers.map(csvCell).join(',')}\r\n${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
  return { contentType: 'text/csv; charset=utf-8', filename: `${baseName}.csv`, body: `\uFEFF${csv}` };
};
