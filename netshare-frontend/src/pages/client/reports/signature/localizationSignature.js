/** First screen of the localization report. Pure: no React, no I/O. */
import { baseLang, buildLocalizationChecks, expectedLangsForRegion, extractLocalizationSignals } from '../../localizationReport.js';
import { plural } from './text.js';

const COUNTRY_CODES = {
  germany: 'DE', france: 'FR', spain: 'ES', italy: 'IT', brazil: 'BR', portugal: 'PT', japan: 'JP', 'south korea': 'KR', korea: 'KR',
  china: 'CN', 'saudi arabia': 'SA', uae: 'AE', 'united arab emirates': 'AE', egypt: 'EG', pakistan: 'PK', india: 'IN', uk: 'GB',
  'united kingdom': 'GB', us: 'US', usa: 'US', 'united states': 'US', canada: 'CA', australia: 'AU', netherlands: 'NL', turkey: 'TR',
  indonesia: 'ID', russia: 'RU', poland: 'PL', sweden: 'SE',
};

/** Two-letter country code: the recorded one, else from the country name. Null when unknown. */
export const countryCode = (region, recorded = null) => {
  if (/^[A-Z]{2}$/.test(String(recorded || ''))) return recorded;
  return COUNTRY_CODES[String(region || '').trim().toLowerCase()] || null;
};

/** "de-DE" -> "German (Germany)". A code that is not a known language is returned as written. */
export const languageName = (tag) => {
  const code = String(tag || '').trim();
  if (!code) return null;
  if (baseLang(code) === 'mul') return 'several languages';
  try {
    return new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' }).of(code.replace(/_/g, '-')) || code;
  } catch {
    return code;
  }
};

/** One stamp from one GET /tasks/:id response. Null when that task has not produced a result. */
export const buildRegionStamp = (data) => {
  const task = data?.task;
  const evidence = data?.evidence || {};
  if (!task || !['completed', 'settled'].includes(task.status) || !data.result) return null;
  const source = evidence.executionSource || data.result.executionSource || task.executionSource || 'node';
  const isNode = source === 'node';
  const verified = isNode && evidence.observedExitCountry && evidence.observedExitCountry !== 'Unknown' ? evidence.observedExitCountry : null;
  const country = isNode ? (verified || task.targetRegion || null) : null;
  const signals = extractLocalizationSignals({ evidence });
  const served = signals.servedLanguage;
  const expected = country ? expectedLangsForRegion(country) : null;
  let status = 'unknown';
  if (!served) status = 'undeclared';
  else if (expected && baseLang(served) !== 'mul') status = expected.includes(baseLang(served)) ? 'match' : 'mismatch';
  return {
    id: String(task._id || country || source),
    region: country || { cloud: 'NetShare cloud', external: 'External probe' }[source] || 'Unknown location',
    country,
    code: country ? countryCode(country, verified ? evidence.observedExitCountryCode : null) : null,
    status,
    served,
    servedName: languageName(served),
    // Sentences use the plain language: "English", not "English (United Kingdom)".
    servedLanguage: languageName(baseLang(served)),
    expectedName: expected ? expected.map(languageName).join(' or ') : null,
    alternate: status === 'mismatch' ? signals.hreflangLocales.find((locale) => expected.includes(baseLang(locale))) || null : null,
    signals,
    task,
    evidence,
  };
};

/** Only regions that actually ran, once each. The run this page belongs to comes first. */
export const buildRegionStamps = (responses = []) => {
  const seen = new Set();
  return responses.map(buildRegionStamp).filter((stamp) => {
    if (!stamp || seen.has(stamp.id)) return false;
    seen.add(stamp.id);
    return true;
  });
};

export const STAMP_META = Object.freeze({
  match: { mark: 'MATCH', tone: 'good' },
  mismatch: { mark: 'MISMATCH', tone: 'warn' },
  undeclared: { mark: 'NOT STATED', tone: 'neutral' },
  unknown: { mark: 'NOT COMPARED', tone: 'neutral' },
});

const NO_COMPARISON = {
  data_centre: 'This run came from a data centre, so there is no country to compare with.',
  no_rule: 'No expected language is defined for this country.',
  several: 'The page is marked as having several languages, so there is no single one to compare.',
};
const whyNotCompared = (stamp) => {
  if (!stamp.country) return NO_COMPARISON.data_centre;
  return baseLang(stamp.served) === 'mul' ? NO_COMPARISON.several : NO_COMPARISON.no_rule;
};

export const stampNote = (stamp) => {
  if (stamp.status === 'undeclared') return 'The page does not say which language it is in.';
  if (stamp.status === 'unknown') return whyNotCompared(stamp);
  const alternate = stamp.alternate ? ` The site lists a ${languageName(stamp.alternate)} version, but did not serve it.` : '';
  return `Expected ${stamp.expectedName}.${alternate}`;
};

export const buildLocalizationSignatureVerdict = (stamps = []) => {
  if (!stamps.length) return null;
  const [first] = stamps;
  const mismatches = stamps.filter((stamp) => stamp.status === 'mismatch');
  if (mismatches.length) {
    const [worst] = mismatches;
    const others = mismatches.length - 1;
    return {
      tone: 'warn',
      lead: `${worst.region} visitors see ${worst.servedLanguage} instead of ${worst.expectedName}`,
      sub: [others > 0 ? `${plural(others, 'other region')} also ${others === 1 ? 'differs' : 'differ'}.` : null, `The page is marked "${worst.served}".`].filter(Boolean).join(' '),
    };
  }
  if (stamps.every((stamp) => stamp.status === 'match')) {
    return stamps.length > 1
      ? { tone: 'good', lead: `All ${stamps.length} regions match`, sub: 'Every tested country was served an expected language.' }
      : { tone: 'good', lead: `${first.region} visitors see ${first.servedLanguage}, as expected`, sub: `The page is marked "${first.served}".` };
  }
  const open = stamps.find((stamp) => stamp.status !== 'match');
  if (open.status === 'undeclared') {
    return { tone: 'neutral', lead: 'The page does not say which language it is in', sub: `Nothing could be compared for ${open.region}.` };
  }
  return {
    tone: 'neutral',
    lead: open.country ? `${open.region} visitors get a page marked as ${open.servedLanguage}` : `Our cloud server was sent the ${open.servedLanguage} page`,
    sub: whyNotCompared(open),
  };
};

/** Address the run ended on when it is another page. A change of scheme, "www." or last slash is no redirect. */
export const redirectTarget = (stamp) => {
  const final = [...(stamp?.evidence?.executions || [])].reverse().find((run) => run?.finalUrl)?.finalUrl;
  const plain = (url) => String(url || '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
  return final && plain(final) !== plain(stamp.task?.targetUrl) ? final : null;
};

export const buildLocalizationPills = (stamps = []) => {
  if (!stamps.length) return [];
  const { hreflangCount, hreflangLocales, contentLanguage, htmlLanguage } = stamps[0].signals;
  const pills = [];
  if (hreflangCount > 0) {
    // x-default is a fallback, not a language version.
    const versions = new Set(hreflangLocales.filter((locale) => String(locale).toLowerCase() !== 'x-default')).size || hreflangCount;
    pills.push({ id: 'hreflang', tone: 'good', label: `${plural(versions, 'language version')} listed for search engines`, drawerSection: 'hreflang' });
  } else {
    pills.push({ id: 'hreflang', tone: 'warn', label: 'No other language versions listed for search engines', drawerSection: 'hreflang' });
  }
  if (contentLanguage && htmlLanguage && contentLanguage.toLowerCase() !== htmlLanguage.toLowerCase()) {
    pills.push({ id: 'agree', tone: 'warn', label: `The server says ${contentLanguage}, the page says ${htmlLanguage}`, drawerSection: 'headers' });
  }
  const redirected = stamps.map((stamp) => ({ stamp, target: redirectTarget(stamp) })).find((item) => item.target);
  if (redirected) {
    pills.push({ id: 'redirect', tone: 'neutral', label: `Sent on to ${redirected.target.replace(/^https?:\/\//, '').replace(/\/$/, '')}`, drawerSection: 'evidence' });
  }
  return pills;
};

/** Checks of one run. The country check is only evaluated when the run has a country. */
export const localizationChecksFor = (stamp) => buildLocalizationChecks({ signals: stamp.signals, region: stamp.country });
