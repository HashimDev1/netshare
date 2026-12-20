/**
 * Pure helpers for the localization_testing report (no React, no I/O).
 * Never invents missing fields; missing signals evaluate to status 'unknown'.
 */
export const LOCALIZATION_TABS = Object.freeze([
  { id: 'report', label: 'Report' },
  { id: 'runs', label: 'Runs' },
  { id: 'evidence', label: 'Evidence' },
]);

export const LOCALIZATION_FOOTNOTE =
  'NetShare checks the live page from real devices in each country. Translation tools like Crowdin and Lokalise check your string files, not what visitors actually receive.';

const COUNTRY_PRIMARY_LANGS = Object.freeze({
  germany: ['de'], de: ['de'],
  france: ['fr'], fr: ['fr'],
  spain: ['es'], es: ['es'],
  italy: ['it'], it: ['it'],
  brazil: ['pt'], br: ['pt'],
  portugal: ['pt'], pt: ['pt'],
  japan: ['ja'], jp: ['ja'],
  korea: ['ko'], 'south korea': ['ko'], kr: ['ko'],
  china: ['zh'], cn: ['zh'],
  saudi: ['ar'], 'saudi arabia': ['ar'], sa: ['ar'],
  uae: ['ar', 'en'], 'united arab emirates': ['ar', 'en'], ae: ['ar', 'en'],
  egypt: ['ar'], eg: ['ar'],
  pakistan: ['ur', 'en'], pk: ['ur', 'en'],
  india: ['hi', 'en'], in: ['hi', 'en'],
  uk: ['en'], 'united kingdom': ['en'], gb: ['en'],
  us: ['en'], 'united states': ['en'], usa: ['en'],
  canada: ['en', 'fr'], ca: ['en', 'fr'],
  australia: ['en'], au: ['en'],
  netherlands: ['nl'], nl: ['nl'],
  turkey: ['tr'], tr: ['tr'],
  indonesia: ['id'], id: ['id'],
  russia: ['ru'], ru: ['ru'],
  poland: ['pl'], pl: ['pl'],
  sweden: ['sv'], se: ['sv'],
});

const RTL_LANGS = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'dv', 'yi']);

export const baseLang = (tag) => {
  const s = String(tag || '').trim().toLowerCase();
  if (!s) return null;
  return s.split(/[-_]/)[0] || null;
};

export const expectedLangsForRegion = (region) => {
  const key = String(region || '').trim().toLowerCase();
  return COUNTRY_PRIMARY_LANGS[key] || null;
};

export const localeMatchesRegion = (locale, region) => {
  const expected = expectedLangsForRegion(region);
  const lang = baseLang(locale);
  if (!expected || !lang) return false;
  return expected.includes(lang);
};

export const extractLocalizationSignals = ({ evidence = {}, runs = null } = {}) => {
  const l10n = evidence?.localizationSummary || {};
  const list = Array.isArray(runs) ? runs : (Array.isArray(evidence?.executions) ? evidence.executions : []);
  const latest = [...list].reverse().find((r) => r?.serviceEvidence)?.serviceEvidence || {};
  const contentLanguage = latest.contentLanguage || l10n.contentLanguages?.[0] || null;
  const htmlLanguage = latest.htmlLanguage || l10n.htmlLanguages?.[0] || null;
  const metaLanguage = latest.metaLanguage || l10n.metaLanguages?.[0] || null;
  const textDirection = (latest.textDirection || l10n.textDirection || '').toLowerCase() || null;
  const hreflangLocales = Array.isArray(l10n.hreflangLocales) && l10n.hreflangLocales.length > 0
    ? l10n.hreflangLocales
    : (Array.isArray(latest.hreflangLocales) ? latest.hreflangLocales : []);
  const hreflangCount = typeof l10n.hreflangCount === 'number'
    ? l10n.hreflangCount
    : (typeof latest.hreflangCount === 'number' ? latest.hreflangCount : hreflangLocales.length);
  return {
    contentLanguage,
    htmlLanguage,
    metaLanguage,
    textDirection,
    hreflangLocales,
    hreflangCount,
    servedLanguage: htmlLanguage || contentLanguage || metaLanguage || null,
    runs: list,
  };
};

export const buildLocalizationChecks = ({ signals, region }) => {
  const { contentLanguage, htmlLanguage, metaLanguage, textDirection, hreflangLocales, hreflangCount, servedLanguage, runs } = signals;
  const expected = expectedLangsForRegion(region);
  const servedBase = baseLang(servedLanguage);
  const htmlBase = baseLang(htmlLanguage);
  const contentBase = baseLang(contentLanguage);

  // 1. Served language matches country (warning, not fail)
  let countryStatus = 'unknown';
  let countryDetail;
  if (expected && servedBase) {
    if (expected.includes(servedBase)) {
      countryStatus = 'pass';
      countryDetail = `${region} → served ${servedLanguage}.`;
    } else {
      countryStatus = 'warn';
      const altMatch = hreflangLocales.find((l) => localeMatchesRegion(l, region));
      countryDetail = `${region} → expected ${expected.join('/')}, got ${servedLanguage}.${altMatch ? ` Alternate ${altMatch} exists.` : ''}`;
    }
  }

  // 2. Header and page agree
  let agreeStatus = 'unknown';
  let agreeDetail;
  if (contentLanguage && htmlLanguage) {
    if (contentLanguage.toLowerCase() === htmlLanguage.toLowerCase()) {
      agreeStatus = 'pass';
    } else if (contentBase && htmlBase && contentBase === htmlBase) {
      agreeStatus = 'warn';
      agreeDetail = `Content-Language ${contentLanguage} vs html lang ${htmlLanguage}: same language, different region.`;
    } else {
      agreeStatus = 'fail';
      agreeDetail = `Content-Language ${contentLanguage} disagrees with html lang ${htmlLanguage}.`;
    }
  }

  // 3. Language declared
  const declaredStatus = (htmlLanguage || metaLanguage || contentLanguage) ? 'pass' : 'fail';

  // 4. Hreflang present
  const hreflangStatus = hreflangCount > 0 ? 'pass' : 'warn';

  // 5. x-default fallback present
  const hasXDefault = hreflangLocales.some((l) => String(l).toLowerCase() === 'x-default');
  const xDefaultStatus = hreflangCount > 0 ? (hasXDefault ? 'pass' : 'warn') : 'unknown';

  // 6. Text direction correct
  let dirStatus = 'unknown';
  let dirDetail;
  if (textDirection && servedBase) {
    const expectedDir = RTL_LANGS.has(servedBase) ? 'rtl' : 'ltr';
    dirStatus = textDirection === expectedDir ? 'pass' : 'warn';
    dirDetail = dirStatus === 'pass'
      ? `${textDirection} for ${servedLanguage}`
      : `Expected ${expectedDir} for ${servedLanguage}, got ${textDirection}.`;
  }

  // 7. Same language on every run
  const runLangs = runs
    .map((r) => baseLang(r?.serviceEvidence?.htmlLanguage || r?.serviceEvidence?.contentLanguage))
    .filter(Boolean);
  let consistentStatus = 'unknown';
  let consistentDetail;
  if (runLangs.length >= 2) {
    const unique = [...new Set(runLangs)];
    consistentStatus = unique.length === 1 ? 'pass' : 'warn';
    consistentDetail = unique.length === 1
      ? `Same language across all ${runLangs.length} runs.`
      : `Observed multiple languages across runs: ${unique.join(', ')}.`;
  }

  return [
    { id: 'country-match', label: "Served language matches the visitor's country", status: countryStatus, detail: countryDetail },
    { id: 'header-agree', label: 'Header and page language agree', status: agreeStatus, detail: agreeDetail },
    { id: 'lang-declared', label: 'Page language declared', status: declaredStatus, detail: htmlLanguage ? `<html lang="${htmlLanguage}">` : undefined },
    { id: 'hreflang-present', label: 'Alternate language versions listed (hreflang)', status: hreflangStatus, detail: hreflangCount > 0 ? `${hreflangCount} found` : 'None declared' },
    { id: 'x-default', label: 'x-default fallback present', status: xDefaultStatus },
    { id: 'text-direction', label: 'Text direction correct', status: dirStatus, detail: dirDetail },
    { id: 'consistent-runs', label: 'Same language on every run', status: consistentStatus, detail: consistentDetail },
  ];
};

export const buildLocalizationVerdict = ({ checks, signals, region }) => {
  const evaluated = checks.filter((c) => c.status !== 'unknown');
  const passed = evaluated.filter((c) => c.status === 'pass').length;
  const warned = evaluated.filter((c) => c.status === 'warn').length;
  const failed = evaluated.filter((c) => c.status === 'fail').length;
  const tone = failed > 0 ? 'bad' : warned > 0 ? 'warn' : passed > 0 ? 'good' : 'neutral';
  const where = region || 'the tested region';

  const countryCheck = checks.find((c) => c.id === 'country-match');
  let headline;
  if (!signals.servedLanguage) {
    headline = `No language declaration detected from ${where}`;
  } else if (countryCheck?.status === 'warn') {
    headline = `Visitors in ${where} received "${signals.servedLanguage}"`;
  } else {
    headline = `Visitors in ${where} received "${signals.servedLanguage}"`;
  }

  const explanation = evaluated.length > 0
    ? `${passed} of ${evaluated.length} evaluated checks passed${warned > 0 ? `, ${warned} warning${warned === 1 ? '' : 's'}` : ''}${failed > 0 ? `, ${failed} failed` : ''}.`
    : 'Not enough language metadata was captured to evaluate checks.';

  return {
    passed,
    evaluated: evaluated.length,
    total: checks.length,
    badge: evaluated.length > 0 ? `${passed}/${evaluated.length}` : null,
    tone,
    headline,
    explanation,
  };
};
