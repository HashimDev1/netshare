import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { formatMinorUnits, validateEcommerceInput } from '../src/pages/client/ecommerceMonitorView.js';
import { escapeCsvCell, buildLineDiff } from '../src/pages/client/monitorExport.js';
import { preparePublicFetchResult, extractPublicDocument } from '../src/pages/client/publicDataFetchView.js';

let server;
let ResultEvidence;

before(async () => {
  server = await createServer({
    configFile: false,
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    plugins: [react()],
    server: { middlewareMode: true },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
  });
  ({ ResultEvidence } = await server.ssrLoadModule('/src/pages/client/ResultEvidence.jsx'));
});

after(async () => {
  await server?.close();
});

test('Phase 2 Frontend: preserves PKR fraction digits and negative CSV numbers while neutralizing formulas', () => {
  const err = validateEcommerceInput({
    productName: 'Test Item',
    productUrl: 'https://example.com/item',
    targetRegion: 'Pakistan',
    priceFieldPath: 'auto',
    currency: 'PKR',
    intervalMinutes: 15,
    maxRuns: 2,
    creditBudget: 20,
  });
  assert.deepEqual(err, {});
  assert.match(formatMinorUnits(150000, 'PKR'), /1,500\.00/);

  assert.equal(escapeCsvCell(-25.5), '-25.5');
  assert.equal(escapeCsvCell('-120'), '-120');
  assert.equal(escapeCsvCell('=cmd()'), "'=cmd()");
  assert.equal(escapeCsvCell('+1+1'), "'+1+1");
});

test('Phase 2 Frontend: computes up to 400-line diffs accurately without early truncation', () => {
  const a = Array.from({ length: 300 }, (_, i) => `line-${i}`).join('\n');
  const b = Array.from({ length: 300 }, (_, i) => (i === 250 ? 'line-250-modified' : `line-${i}`)).join('\n');
  const diff = buildLineDiff(a, b);
  assert.equal(diff.truncated, false);
  assert.ok(diff.changedLines > 0);
});

test('Phase 2 Frontend: prepares readable HTML structure in preparePublicFetchResult', () => {
  const html = '<html><head><title>Test Page</title></head><body><h1>Heading</h1><p>Hello world content here.</p></body></html>';
  const prep = preparePublicFetchResult(
    {
      finalUrl: 'https://example.com/page',
      httpStatus: 200,
      contentType: 'text/html',
      responseSizeBytes: new TextEncoder().encode(html).length,
      content: html,
    },
    {},
    true
  );
  assert.equal(prep.state, 'ready');
  const doc = extractPublicDocument(prep.content, prep.mediaType, prep.finalUrl);
  assert.equal(doc.kind, 'html');
  assert.equal(doc.title, 'Test Page');
  assert.ok(doc.headingCount > 0);
});

test('Phase 2 Frontend: renders Performance, Accessibility & Localization standardized UI cards', () => {
  const perfHtml = renderToStaticMarkup(
    React.createElement(ResultEvidence, {
      task: { serviceType: 'performance_testing', status: 'settled', targetRegion: 'Pakistan' },
      evidence: {
        hasResult: true,
        httpStatus: 200,
        observedExitCountry: 'Pakistan',
        observedExitCountryCode: 'PK',
        metrics: { averageLatencyMs: 200, minLatencyMs: 100, maxLatencyMs: 300, p50LatencyMs: 200, p95LatencyMs: 300, p99LatencyMs: 300, averageTtfbMs: 60, throughputBytesPerSec: 12500, transferredBytes: 6000, latencySamples: 3 },
        executions: [{ execution: 1, success: true, statusCode: 200, latencyMs: 200, ttfbMs: 60, responseSizeBytes: 2000 }],
        tun: { samples: 0 },
      },
    })
  );
  assert.ok(perfHtml.includes('p95 Latency'));
  assert.ok(perfHtml.includes('Throughput'));
  assert.ok(perfHtml.includes('does not isolate DNS/TCP/TLS sockets'));

  const a11yHtml = renderToStaticMarkup(
    React.createElement(ResultEvidence, {
      task: { serviceType: 'accessibility_testing', status: 'settled', targetRegion: 'Pakistan' },
      evidence: {
        hasResult: true,
        httpStatus: 200,
        success: true,
        observedExitCountry: 'Pakistan',
        observedExitCountryCode: 'PK',
        metrics: {},
        accessibilitySummary: {
          navCount: 2,
          unlabeledFormFields: 3,
          positiveTabIndexCount: 1,
          issues: ['3 form control(s) without accessible label.'],
        },
        executions: [{ execution: 1, success: true, statusCode: 200, serviceEvidence: { hasHtmlLang: true, hasDocumentTitle: true, hasMainLandmark: true, hasViewportMeta: true, hasH1Heading: true, imageCount: 2, imagesMissingAlt: 0, navCount: 2, unlabeledFormFields: 3, positiveTabIndexCount: 1 } }],
        tun: { samples: 0 },
      },
    })
  );
  assert.ok(a11yHtml.includes('Unlabeled form fields'));
  assert.ok(a11yHtml.includes('Detected Static HTML Issues'));
  assert.ok(a11yHtml.includes('does not execute client-side JavaScript'));

  const l10nHtml = renderToStaticMarkup(
    React.createElement(ResultEvidence, {
      task: { serviceType: 'localization_testing', status: 'settled', targetRegion: 'Pakistan' },
      evidence: {
        hasResult: true,
        httpStatus: 200,
        languages: ['ur-PK'],
        metrics: {},
        localizationSummary: {
          warnings: ['Content-Language header (ur-PK) differs from <html lang="en">.'],
        },
        executions: [{ execution: 1, contentType: 'text/html', serviceEvidence: { contentLanguage: 'ur-PK', htmlLanguage: 'en', metaLanguage: 'ur-PK', textDirection: 'rtl', hreflangCount: 2, hreflangLocales: ['ur-PK', 'en'] } }],
        tun: { samples: 0 },
      },
    })
  );
  assert.ok(l10nHtml.includes('Meta lang'));
  assert.ok(l10nHtml.includes('ur-PK, en'));
  assert.ok(l10nHtml.includes('does not evaluate client-side i18n bundles'));
});
