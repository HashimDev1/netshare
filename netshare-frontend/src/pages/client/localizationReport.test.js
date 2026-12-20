import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCALIZATION_TABS,
  LOCALIZATION_FOOTNOTE,
  extractLocalizationSignals,
  buildLocalizationChecks,
  buildLocalizationVerdict,
  localeMatchesRegion,
} from './localizationReport.js';

test('localization checks match mockup, mark missing as unknown, and country mismatch as warn', () => {
  assert.deepEqual(LOCALIZATION_TABS.map((t) => t.id), ['report', 'runs', 'evidence']);
  assert.match(LOCALIZATION_FOOTNOTE, /real devices/i);
  assert.equal(localeMatchesRegion('de-DE', 'Germany'), true);
  assert.equal(localeMatchesRegion('en-GB', 'Germany'), false);

  const signals = extractLocalizationSignals({
    evidence: {
      localizationSummary: {
        contentLanguages: ['en-GB'],
        htmlLanguages: ['en'],
        metaLanguages: [],
        textDirection: 'ltr',
        hreflangCount: 4,
        hreflangLocales: ['en-GB', 'de-DE', 'fr-FR', 'x-default'],
      },
      executions: [
        { serviceEvidence: { htmlLanguage: 'en', contentLanguage: 'en-GB', textDirection: 'ltr', hreflangCount: 4, hreflangLocales: ['en-GB', 'de-DE', 'fr-FR', 'x-default'] } },
        { serviceEvidence: { htmlLanguage: 'en', contentLanguage: 'en-GB', textDirection: 'ltr', hreflangCount: 4, hreflangLocales: ['en-GB', 'de-DE', 'fr-FR', 'x-default'] } },
        { serviceEvidence: { htmlLanguage: 'en', contentLanguage: 'en-GB', textDirection: 'ltr', hreflangCount: 4, hreflangLocales: ['en-GB', 'de-DE', 'fr-FR', 'x-default'] } },
      ],
    },
  });

  const checks = buildLocalizationChecks({ signals, region: 'Germany' });
  assert.equal(checks.length, 7);
  assert.equal(checks.find((c) => c.id === 'country-match').status, 'warn');
  assert.equal(checks.find((c) => c.id === 'header-agree').status, 'warn');
  assert.equal(checks.find((c) => c.id === 'lang-declared').status, 'pass');
  assert.equal(checks.find((c) => c.id === 'hreflang-present').status, 'pass');
  assert.equal(checks.find((c) => c.id === 'x-default').status, 'pass');
  assert.equal(checks.find((c) => c.id === 'text-direction').status, 'pass');
  assert.equal(checks.find((c) => c.id === 'consistent-runs').status, 'pass');

  const verdict = buildLocalizationVerdict({ checks, signals, region: 'Germany' });
  assert.equal(verdict.badge, '5/7');
  assert.equal(verdict.tone, 'warn');
});

test('missing signals remain unknown instead of failing', () => {
  const signals = extractLocalizationSignals({ evidence: { executions: [] } });
  const checks = buildLocalizationChecks({ signals, region: 'Germany' });
  assert.equal(checks.find((c) => c.id === 'country-match').status, 'unknown');
  assert.equal(checks.find((c) => c.id === 'header-agree').status, 'unknown');
  assert.equal(checks.find((c) => c.id === 'text-direction').status, 'unknown');
  assert.equal(checks.find((c) => c.id === 'consistent-runs').status, 'unknown');
});
