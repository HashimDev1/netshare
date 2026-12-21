import test from 'node:test';
import assert from 'node:assert/strict';
import { hostOf, plural, ranFromText, resolvePlurals, secondsText, dateTimeText } from './text.js';
import {
  buildPerformanceGauges,
  buildPerformancePills,
  buildPerformanceRibbon,
  buildPerformanceSignature,
  buildPerformanceVerdict,
  compareWithLab,
  mergeHybridPerformance,
  pickPerformanceScreenshot,
  rankOpportunities,
} from './performanceSignature.js';
import { derivePerformanceContext } from '../../performanceReport.js';
import { buildFetchPills, buildFetchVerdict, datasetCountText, extractJsonLd, fieldFill, pickMainDataset, previewColumns } from './publicFetchSignature.js';
import { areaOfFinding, areaOfSelector, buildAccessibilitySignature, buildNumberedIssues, leadForIssue, rankFindings } from './accessibilitySignature.js';
import {
  buildLocalizationPills,
  buildLocalizationSignatureVerdict,
  buildRegionStamp,
  buildRegionStamps,
  countryCode,
  languageName,
  localizationChecksFor,
  redirectTarget,
  stampNote,
} from './localizationSignature.js';
import {
  blockedText,
  buildBrowserCallouts,
  buildBrowserInspectVerdict,
  buildBrowserPills,
  describeStatus,
  isPhoneViewport,
  missingScreenshotText,
  rendererLimits,
} from './browserInspectSignature.js';

// ── Wording ──────────────────────────────────────────────────────────────────

test('text helpers: host, plurals, seconds, place', () => {
  assert.equal(hostOf('https://www.example.com/a?b=1'), 'example.com');
  assert.equal(hostOf('not a url'), 'not a url');
  assert.equal(hostOf(null), 'this page');
  assert.equal(plural(1, 'image'), '1 image');
  assert.equal(plural(1200, 'image'), '1,200 images');
  assert.equal(resolvePlurals('1 image(s) larger than 200 KB'), '1 image larger than 200 KB');
  assert.equal(resolvePlurals('3 text resource(s) sent, 1.2 MB in 2 file(s)'), '3 text resources sent, 1.2 MB in 2 files');
  assert.equal(secondsText(159), '0.16 s');
  assert.equal(secondsText(4100), '4.1 s');
  assert.equal(secondsText(0), '0 s');
  for (const value of [null, undefined, NaN, -5, '200']) assert.equal(secondsText(value), null);
  assert.equal(dateTimeText('nonsense'), null);
  assert.equal(dateTimeText(null), null);
  assert.equal(ranFromText({ executionSource: 'cloud', requestedRegion: 'Pakistan' }), 'from the NetShare cloud');
  assert.equal(ranFromText({ executionSource: 'node', verifiedExitRegion: 'Pakistan' }), 'from Pakistan');
  assert.equal(ranFromText({ executionSource: 'node', requestedRegion: 'Pakistan' }), 'requested from Pakistan', 'an unverified place is not claimed');
  assert.equal(ranFromText({ executionSource: 'node' }), null);
});

// ── Performance ──────────────────────────────────────────────────────────────

const PHONE = { metrics: { lcpMs: 4100, fcpMs: 2200, tbtApproxMs: 510, cls: 0.06, ttfbMs: 820, loadMs: 5600 }, finalScreenshotArtifact: { artifactId: 'a'.repeat(32) } };
const LAB = { strategy: 'mobile', performanceScore: 74, metrics: { lcpMs: 2700, fcpMs: 1100, tbtMs: 420, cls: null, ttfbMs: 180, ttiMs: 3900 }, finalScreenshot: 'data:image/jpeg;base64,AAAA', opportunities: [{ id: 'img', title: 'Optimize images', severity: 'HIGH', savingsMs: 1200 }], diagnostics: [] };
const perfData = (result, extra = {}) => ({ task: { status: 'settled', targetUrl: 'https://shop.example' }, evidence: { observedExitCountry: 'Pakistan', executionSource: 'node', metrics: {}, executions: [] }, result, ...extra });

test('gauges: real values only, device TBT marked as an estimate, missing metrics left out', () => {
  const device = buildPerformanceGauges({ mode: 'both', pageLoad: PHONE, cloudPerformance: LAB });
  assert.deepEqual(device.map((g) => [g.id, g.display]), [['lcp', '4.1 s'], ['tbt', '~510 ms'], ['cls', '0.06']]);
  const lab = buildPerformanceGauges({ mode: 'lab', cloudPerformance: LAB });
  assert.deepEqual(lab.map((g) => [g.id, g.display]), [['lcp', '2.7 s'], ['tbt', '420 ms']], 'no gauge for a missing CLS, no "~" for the lab');
  assert.deepEqual(buildPerformanceGauges({ mode: 'net' }), []);
  // A metric only the lab measured is not shown as a device value.
  assert.deepEqual(buildPerformanceGauges({ mode: 'both', pageLoad: { metrics: { cls: 0 } }, cloudPerformance: LAB }).map((g) => [g.id, g.value]), [['cls', 0]]);
});

test('ribbon: seconds from the run, lab has no load event, network runs name what was not measured', () => {
  assert.deepEqual(buildPerformanceRibbon({ mode: 'dev', pageLoad: PHONE }).markers.map((m) => [m.id, m.seconds]), [['ttfb', 0.82], ['fcp', 2.2], ['lcp', 4.1], ['loaded', 5.6]]);
  const lab = buildPerformanceRibbon({ mode: 'lab', cloudPerformance: LAB }).markers.at(-1);
  assert.deepEqual([lab.id, lab.seconds], ['tti', 3.9]);
  const net = buildPerformanceRibbon({ mode: 'net', metrics: { averageLatencyMs: 166, latencySamples: 1 }, executions: [{ ttfbMs: 159 }] }).markers;
  assert.deepEqual(net.map((m) => m.seconds), [0.159, null, null, 0.166]);
  assert.equal(net[0].technical, 'TTFB, 159 ms');
  assert.ok(buildPerformanceRibbon({ mode: 'net' }).markers.every((m) => m.seconds === null));
});

test('verdict: visitors in the verified country, difference with the lab, "~" on an estimated score', () => {
  const ctx = derivePerformanceContext(perfData({ pageLoad: PHONE, cloudPerformance: LAB }, { pageLoadAnalysis: { estimatedScore: { score: 58 } } }));
  assert.deepEqual(buildPerformanceVerdict({ mode: 'both', ctx }), {
    seal: { value: 'C', caption: '~58 of 100' },
    lead: 'Visitors in Pakistan wait 4.1 s for the main content',
    sub: '1.4 s slower than in the cloud lab (2.7 s).',
  });
  const labCtx = derivePerformanceContext(perfData({ cloudPerformance: LAB }));
  const lab = buildPerformanceVerdict({ mode: 'lab', ctx: labCtx });
  assert.equal(lab.lead, 'The lab measured 2.7 s to the main content');
  assert.equal(lab.seal.caption, '74 of 100');
  assert.ok(!/visitors in/i.test(lab.lead));
  // Without LCP the sentence does not mention a time.
  const noLcp = buildPerformanceVerdict({ mode: 'dev', ctx: derivePerformanceContext(perfData({ pageLoad: { metrics: {} } })) });
  assert.ok(!/\d/.test(noLcp.lead));
  assert.equal(noLcp.seal.value, null);
  const failed = buildPerformanceVerdict({ mode: 'net', ctx: derivePerformanceContext({ task: { status: 'failed' }, evidence: {} }) });
  assert.ok(failed.sub.includes('Execution details') && !failed.sub.includes('Evidence tab'));
});

test('compareWithLab needs both measurements', () => {
  assert.equal(compareWithLab({ pageLoad: PHONE }), null);
  assert.equal(compareWithLab({ pageLoad: { metrics: { lcpMs: 2000 } }, cloudPerformance: { metrics: { lcpMs: 2050 } } }), 'About the same as in the cloud lab (2.0 s).');
  assert.equal(compareWithLab({ pageLoad: { metrics: { lcpMs: 1500 } }, cloudPerformance: { metrics: { lcpMs: 2500 } } }), '1.0 s faster than in the cloud lab (2.5 s).');
});

test('pills: largest saving first, observed text for device checks, "N more", no praise without a measurement', () => {
  const cloud = { opportunities: [{ id: 'a', savingsMs: 100 }, { id: 'b', savingsMs: 900 }] };
  const issues = [
    { id: 'lab:a', severity: 'high', title: 'A' },
    { id: 'dev:large-images', severity: 'medium', title: 'Images are under 200 KB', observed: '1 image(s) larger than 200 KB' },
    { id: 'lab:b', severity: 'low', title: 'B' },
    { id: 'dev:redirects', severity: 'low', title: 'No redirect chains', observed: '2 redirects' },
  ];
  assert.deepEqual(rankOpportunities(issues, cloud).map((i) => i.id), ['lab:b', 'lab:a', 'dev:large-images', 'dev:redirects']);
  assert.deepEqual(buildPerformancePills(issues, cloud).map((p) => p.label), ['B, saves about 0.9 s', 'A, saves about 0.1 s', '1 image larger than 200 KB', '1 more']);
  assert.equal(buildPerformancePills([])[0].label, 'No problems found');
  assert.deepEqual(buildPerformancePills([], null, { finished: false }), []);
  const nothing = { task: { status: 'cancelled' }, evidence: {} };
  assert.deepEqual(buildPerformanceSignature({ data: nothing, ctx: derivePerformanceContext(nothing), mode: 'net' }).pills, []);
});

test('screenshot: device first, then lab, only real image data', () => {
  assert.equal(pickPerformanceScreenshot({ mode: 'both', pageLoad: PHONE, cloudPerformance: LAB }).source, 'device');
  assert.equal(pickPerformanceScreenshot({ mode: 'both', pageLoad: { metrics: {} }, cloudPerformance: LAB }).source, 'lab');
  assert.equal(pickPerformanceScreenshot({ mode: 'lab', cloudPerformance: { finalScreenshot: '[omitted from export]' } }), null);
  assert.equal(pickPerformanceScreenshot({ mode: 'net', cloudPerformance: LAB }), null);
});

test('mergeHybridPerformance adds the lab half of the same address only', () => {
  const own = perfData({ pageLoad: PHONE });
  const sibling = { task: { targetUrl: 'https://shop.example' }, result: { cloudPerformance: LAB } };
  assert.equal(mergeHybridPerformance(own, [sibling]).result.cloudPerformance, LAB);
  assert.equal(mergeHybridPerformance(own, [{ ...sibling, task: { targetUrl: 'https://other.example' } }]), own);
  assert.equal(mergeHybridPerformance(own, []), own);
  assert.equal(mergeHybridPerformance(null, [sibling]), null);
});

// ── Public data fetch ────────────────────────────────────────────────────────

const LIST = { id: 'list', label: 'Detected products', columns: ['Title', 'Price', 'Meta', 'Excerpt', 'Link', 'Image'], rows: [{ Title: 'A', Price: '£1', Meta: '', Excerpt: 'x', Link: 'https://a', Image: '' }, { Title: 'B', Price: '£2', Meta: 'In stock', Excerpt: '', Link: 'https://b', Image: 'https://i' }] };
const LINKS = { id: 'links', label: 'Links', columns: ['Text', 'URL', 'Type'], rows: Array.from({ length: 5 }, (_, i) => ({ Text: `L${i}`, URL: 'https://l', Type: 'Same site' })) };
const FACTS = { id: 'facts', label: 'Page facts', columns: ['Fact', 'Value'], rows: Array.from({ length: 9 }, () => ({ Fact: 'f', Value: 'v' })) };

test('main dataset: the list wins, else the largest one, page facts last', () => {
  assert.equal(pickMainDataset([FACTS, LINKS, LIST]).id, 'list');
  assert.equal(pickMainDataset([FACTS, LINKS]).id, 'links');
  assert.equal(pickMainDataset([FACTS, { ...LINKS, rows: [] }]).id, 'facts');
  assert.equal(pickMainDataset([]), null);
  assert.equal(datasetCountText(LIST), '2 products');
  assert.equal(datasetCountText({ id: 'list', label: 'users', rows: [{}] }), '1 record');
});

test('preview columns keep their order and drop addresses first', () => {
  assert.deepEqual(previewColumns(LIST.columns), ['Title', 'Price', 'Meta', 'Excerpt']);
  assert.deepEqual(previewColumns(['Title', 'Price', 'Meta', 'Link', 'Image']), ['Title', 'Price', 'Meta']);
  assert.deepEqual(previewColumns(['Text', 'URL', 'Type']), ['Text', 'URL', 'Type']);
  assert.deepEqual(previewColumns(['Link', 'Title', 'Image']), ['Link', 'Title', 'Image']);
});

test('fetch verdict: real counts, real fill rate, real title', () => {
  const { percent, fields } = fieldFill(LIST);
  assert.equal(percent, 75);
  assert.deepEqual(fields.find((f) => f.column === 'Meta'), { column: 'Meta', filled: 1, total: 2 });
  assert.equal(fieldFill(null).percent, null);
  const verdict = buildFetchVerdict({ dataset: LIST, doc: { kind: 'html', title: 'Books' }, host: 'b.example' });
  assert.equal(verdict.lead, '2 products extracted from Books');
  assert.equal(verdict.sub, '75% of the fields are filled. 1 page read, no further pages followed.');
  assert.ok(buildFetchVerdict({ dataset: LINKS, doc: { kind: 'html', title: '' }, host: 'b.example' }).sub.startsWith('No repeating list'));
  assert.ok(buildFetchVerdict({ dataset: null, host: 'b.example' }).lead.startsWith('No data could be extracted'));
});

test('fetch pills: columns and only warnings that apply', () => {
  assert.deepEqual(buildFetchPills({ dataset: LIST, datasets: [LIST, LINKS] }).map((p) => p.id), ['columns', 'links']);
  const many = { ...LINKS, rows: Array.from({ length: 60 }, () => LINKS.rows[0]) };
  assert.ok(buildFetchPills({ dataset: LIST, datasets: [many] }).some((p) => p.id === 'links-limit' && p.tone === 'warn'));
  const blocked = buildFetchPills({ doc: { isLikelyJsShell: true, shellNotice: 'The remote server returned an anti-bot challenge' } });
  assert.equal(blocked[0].label, 'The site showed a bot check instead of the page');
  assert.equal(buildFetchPills({ error: 'Blocked by robots.txt' })[0].id, 'robots');
  assert.deepEqual(buildFetchPills({}), []);
});

test('JSON-LD: valid blocks are parsed, broken ones are counted', () => {
  const html = '<script type="application/ld+json">{"@type":"Book"}</script><script type=\'application/ld+json\'>{oops</script><script>var a</script>';
  assert.deepEqual(extractJsonLd(html), { blocks: [{ '@type': 'Book' }], invalid: 1 });
  assert.deepEqual(extractJsonLd(null), { blocks: [], invalid: 0 });
});

// ── Accessibility ────────────────────────────────────────────────────────────

test('areaOfSelector: innermost named area, exact names only, null when it does not say', () => {
  const cases = {
    'header > nav > ul > a': 'nav',
    'header.site > a': 'header',
    'main > section.hero > img': 'main',
    'footer > div > a:nth-of-type(2)': 'footer',
    'form#search > input': 'form',
    'input#email': 'form',
    'nav > input.search': 'nav',
    'div#footer > a': 'footer',
    'div.navbar': 'nav',
    'div.header-image > img': null,
    'div.card > img': null,
    'html': null,
    'body': null,
    'head > title': null,
    '': null,
  };
  for (const [selector, area] of Object.entries(cases)) assert.equal(areaOfSelector(selector), area, selector);
  assert.equal(areaOfFinding({ elements: [{ selector: 'main > img' }, { selector: 'footer > img' }, { selector: 'footer > a > img' }] }), 'footer');
  assert.equal(areaOfFinding({ elements: [] }), null);
  assert.equal(areaOfFinding(null), null);
});

const FINDINGS = [
  { ruleId: 'skip-link', outcome: 'failed', impact: 'moderate', title: 'No skip link', affectedCount: 1, elements: [{ selector: 'body' }] },
  { ruleId: 'image-alt', outcome: 'failed', impact: 'serious', title: 'Images missing alt', affectedCount: 7, elements: [{ selector: 'main > img' }] },
  { ruleId: 'heading-order', outcome: 'needs_review', impact: 'minor', title: 'Headings skip', affectedCount: 1, elements: [] },
];
const CHECKS = [...FINDINGS, { ruleId: 'label', outcome: 'passed' }, { ruleId: 'html-has-lang', outcome: 'passed' }, { ruleId: 'color-contrast', outcome: 'not_tested' }];

test('accessibility: worst issue leads, only evaluated checks count, pins only with a known area', () => {
  const view = buildAccessibilitySignature({ checks: CHECKS, findings: FINDINGS, isCompleted: true });
  assert.equal(view.verdict.lead, "Blind visitors can't tell what 7 images show");
  assert.equal(view.verdict.sub, '2 of 5 checks passed. 1 serious problem.');
  assert.equal(view.verdict.percent, 40);
  assert.deepEqual(view.issues.map((i) => [i.number, i.id, i.area, i.wcag]), [[1, 'image-alt', 'main', 'WCAG 1.1.1'], [2, 'skip-link', null, 'WCAG 2.4.1'], [3, 'heading-order', null, 'WCAG 1.3.1']]);
  assert.equal(view.issues[2].needsReview, true);
  assert.deepEqual(view.pills.map((p) => p.id), ['passed', 'scope']);
});

test('accessibility: at most four on the first screen, unknown rules use their own title, no invented result', () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ ruleId: `r${i}`, title: `Rule ${i}`, outcome: 'failed', impact: 'moderate' }));
  assert.equal(buildNumberedIssues(many).length, 4);
  assert.equal(buildAccessibilitySignature({ checks: many, findings: many, isCompleted: true }).pills[0].label, '2 more to review');
  assert.equal(leadForIssue(rankFindings(many)[0]), 'Rule 0');
  assert.equal(leadForIssue(rankFindings([{ ruleId: 'image-alt', title: 'Missing alt', outcome: 'failed' }])[0]), 'Missing alt', 'no count, no counted sentence');
  const failed = buildAccessibilitySignature({ isFailed: true });
  assert.equal(failed.verdict.percent, null);
  assert.equal(failed.verdict.lead, 'Accessibility scan failed');
});

// ── Localization ─────────────────────────────────────────────────────────────

const l10n = ({ id = '1', country = 'Germany', code = 'DE', lang = 'en-GB', locales = [], header = null, status = 'settled', source = 'node', finalUrl = 'https://t.example/', target = 'https://t.example' } = {}) => ({
  task: { _id: id, status, targetRegion: country, targetUrl: target },
  result: { executionSource: source },
  evidence: { executionSource: source, observedExitCountry: country, observedExitCountryCode: code, executions: [{ finalUrl, serviceEvidence: { htmlLanguage: lang, contentLanguage: header } }], localizationSummary: { hreflangLocales: locales, hreflangCount: locales.length } },
});

test('stamps: match, mismatch with the unserved version, and runs without a result are left out', () => {
  const german = buildRegionStamp(l10n({ locales: ['de-DE', 'en-GB'] }));
  assert.deepEqual([german.code, german.status, german.expectedName, german.alternate], ['DE', 'mismatch', 'German', 'de-DE']);
  assert.ok(stampNote(german).includes('German (Germany) version, but did not serve it'));
  assert.equal(buildRegionStamp(l10n({ country: 'France', code: 'FR', lang: 'fr' })).status, 'match');
  assert.equal(buildRegionStamp(l10n({ status: 'failed' })), null);
  assert.equal(buildRegionStamp(null), null);
  assert.equal(buildRegionStamps([l10n(), l10n(), l10n({ id: '2', status: 'running' })]).length, 1);
});

test('stamps: cloud runs have no country, and nothing is compared without a basis', () => {
  const cloud = buildRegionStamp(l10n({ country: 'Cloud', code: 'CLOUD', source: 'cloud', lang: 'en' }));
  assert.deepEqual([cloud.region, cloud.country, cloud.code, cloud.status], ['NetShare cloud', null, null, 'unknown']);
  assert.ok(stampNote(cloud).includes('data centre'));
  assert.equal(localizationChecksFor(cloud).find((c) => c.id === 'country-match').status, 'unknown');
  assert.equal(buildRegionStamp(l10n({ lang: null })).status, 'undeclared');
  assert.equal(buildRegionStamp(l10n({ lang: 'mul' })).status, 'unknown');
  assert.equal(buildRegionStamp(l10n({ country: 'Iceland', code: 'IS' })).status, 'unknown');
  assert.equal(countryCode('Atlantis'), null);
  assert.equal(countryCode('Atlantis', 'UNKNOWN'), null);
});

test('localization verdict covers mismatch, all match, single match, undeclared and cloud', () => {
  const de = buildRegionStamp(l10n());
  const fr = buildRegionStamp(l10n({ id: '2', country: 'France', code: 'FR', lang: 'fr-FR' }));
  const gb = buildRegionStamp(l10n({ id: '3', country: 'United Kingdom', code: 'GB', lang: 'en-GB' }));
  const es = buildRegionStamp(l10n({ id: '4', country: 'Spain', code: 'ES', lang: 'en' }));
  assert.equal(buildLocalizationSignatureVerdict([fr, de]).lead, 'Germany visitors see English instead of German');
  assert.ok(buildLocalizationSignatureVerdict([de, es]).sub.startsWith('1 other region also differs.'));
  assert.equal(buildLocalizationSignatureVerdict([fr, gb]).lead, 'All 2 regions match');
  assert.equal(buildLocalizationSignatureVerdict([fr]).lead, 'France visitors see French, as expected');
  const undeclared = buildRegionStamp(l10n({ id: '5', lang: null }));
  assert.equal(buildLocalizationSignatureVerdict([fr, undeclared]).tone, 'neutral', 'one unknown region is not "all match"');
  const cloud = buildRegionStamp(l10n({ country: 'Cloud', code: 'CLOUD', source: 'cloud', lang: 'en' }));
  assert.equal(buildLocalizationSignatureVerdict([cloud]).lead, 'Our cloud server was sent the English page');
  assert.equal(buildLocalizationSignatureVerdict([]), null);
  assert.equal(languageName('not_a_language_code_at_all'), 'not_a_language_code_at_all');
});

test('localization pills: hreflang without x-default, header conflict, real redirects only', () => {
  const pills = buildLocalizationPills([buildRegionStamp(l10n({ locales: ['de', 'en', 'x-default'], header: 'fr', finalUrl: 'https://t.example/en/' }))]);
  assert.deepEqual(pills.map((p) => p.label), ['2 language versions listed for search engines', 'The server says fr, the page says en-GB', 'Sent on to t.example/en']);
  assert.equal(buildLocalizationPills([buildRegionStamp(l10n())])[0].tone, 'warn');
  assert.equal(redirectTarget(buildRegionStamp(l10n({ finalUrl: 'https://www.t.example/', target: 'http://t.example' }))), null);
  assert.deepEqual(buildLocalizationPills([]), []);
});

// ── Browser page inspection ──────────────────────────────────────────────────

const inspected = (over = {}) => {
  const browser = { httpStatus: 200, pageLoadTimeMs: 2355, ttfbMs: 778, resourceCount: 1, blockedResourceCount: 0, transferredBytes: 577, pageTitle: 'Example Domain', textSizeBytes: 156, viewport: { width: 390, height: 844 }, ...over };
  return { state: 'ready', browser, metrics: browser };
};

test('blocked files: a count equal to the loaded files is a minimum', () => {
  assert.equal(blockedText({ resourceCount: 3, blockedResourceCount: 3 }), 'At least 3 blocked');
  assert.equal(blockedText({ resourceCount: 9, blockedResourceCount: 3 }), '3 blocked');
  assert.equal(blockedText({ resourceCount: 1, blockedResourceCount: 0 }), 'None blocked');
  assert.equal(blockedText({ resourceCount: 1 }), null);
});

test('callouts: six from a full run, none for values that were not recorded', () => {
  const view = inspected();
  const callouts = buildBrowserCallouts({ browser: view.browser, metrics: view.metrics, region: 'Pakistan' });
  assert.deepEqual(callouts.map((c) => c.id), ['status', 'load', 'resources', 'weight', 'title', 'device']);
  assert.equal(callouts[1].title, 'Loaded in 2.4 s');
  assert.equal(callouts[5].detail, 'Android device, 390 × 844 screen');
  assert.deepEqual(buildBrowserCallouts({ browser: {}, metrics: {} }).map((c) => c.id), ['title']);
  assert.equal(describeStatus(404).text, 'The page was not found');
  assert.equal(describeStatus(0), null);
});

test('inspection verdict: time and place, and an empty page is explained by the renderer limits', () => {
  assert.equal(buildBrowserInspectVerdict({ view: inspected(), region: 'Pakistan' }).lead, 'The page opened in 2.4 s for a visitor in Pakistan');
  const empty = buildBrowserInspectVerdict({ view: inspected({ textSizeBytes: 0 }), region: 'Pakistan' });
  assert.ok(empty.lead.endsWith('but showed no text') && empty.sub.includes('JavaScript is off'));
  assert.ok(!buildBrowserInspectVerdict({ view: inspected({ textSizeBytes: 0 }), scriptsRan: true }).sub.includes('off'));
  assert.equal(buildBrowserInspectVerdict({ view: { state: 'failed', error: 'Timed out' } }).sub, 'Timed out');
});

test('inspection pills, frame choice, limits and missing picture', () => {
  const pills = buildBrowserPills([{ id: 'x', status: 'warn', label: 'X' }, { id: 'meta-description', status: 'fail' }, { id: 'ok', status: 'pass' }]);
  assert.deepEqual(pills.map((p) => p.label), ['No description for search engines', 'X', '1 page check passed']);
  assert.deepEqual(buildBrowserPills([]), []);
  assert.equal(isPhoneViewport({ width: 390 }), true);
  assert.equal(isPhoneViewport({ width: 1365 }), false);
  assert.equal(isPhoneViewport(null), false);
  assert.equal(rendererLimits(), 'JavaScript is off. Files from other sites are blocked. At most 64 files are loaded.');
  assert.ok(missingScreenshotText('expired').includes('expired'));
  assert.equal(missingScreenshotText(null), undefined, 'the frame keeps its own "not captured" line');
});
