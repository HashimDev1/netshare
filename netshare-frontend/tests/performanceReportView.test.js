import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter } from 'react-router-dom';

let server;
let Report;
let scenarios;
before(async () => {
  server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true }, appType: 'custom' });
  Report = (await server.ssrLoadModule('/src/pages/client/PerformanceTaskReport.jsx')).default;
  scenarios = (await server.ssrLoadModule('/src/pages/client/resultsDemoFixtures.js')).demoPerformanceScenarios;
});
after(async () => { await server?.close(); });

const render = (data, activeTab, mode = null) => renderToStaticMarkup(
  React.createElement(MemoryRouter, null, React.createElement(Report, { activeTab, mode, data, aiInsight: React.createElement('p', null, 'AI') })),
);
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ');

test('report tab (network-only): verdict, 4 tiles (Result, TTFB, Response time, Consistency), Run page load CTA', () => {
  const html = render(scenarios['single-failed'], 'report');
  const t = text(html);
  assert.ok(t.includes('The site returned a server error to visitors in Pakistan'));
  assert.ok(!t.includes('http_error') && !t.includes('http error'));
  for (const label of ['Result', 'Server wait (TTFB)', 'Response time', 'Consistency', 'Run page load', 'Run again', 'Compare regions', 'Monitor uptime', 'How the grade works']) {
    assert.ok(t.includes(label), `expected "${label}"`);
  }
  assert.ok(t.includes('HTTP 503') && t.includes('Top issues'));
});

test('report tab (healthy network-only): grade A, No problems found, each number once', () => {
  const html = render(scenarios['multi-success'], 'report');
  const t = text(html);
  assert.ok(t.includes('Fast and reliable from Germany'));
  assert.ok(html.includes('grade A'));
  assert.ok(t.includes('No problems found'));
  assert.equal((t.match(/\b156 ms\b/g) || []).length, 1, 'median response time appears once');
  assert.equal((t.match(/\b115 ms\b/g) || []).length, 1, 'TTFB appears once');
});

test('report tab (combined real device + lab): ModeSwitch, Lab vs real device table, approx TBT, filmstrip', () => {
  const combined = {
    ...scenarios['multi-success'],
    result: {
      ...scenarios['multi-success'].result,
      pageLoad: {
        device: { model: 'Samsung A15', androidVersion: '14', networkType: 'wifi' },
        metrics: { lcpMs: 4100, fcpMs: 2200, tbtApproxMs: 510, cls: 0.06, ttfbMs: 820, loadMs: 5600 },
        resourceSummary: { byType: { image: { bytes: 1400000 }, script: { bytes: 1000000 } } },
        totalBytes: 2400000,
        totalRequests: 40,
        requests: [{ url: 'https://example.com/app.js', resourceType: 'script', statusCode: 200, encodedBytes: 5000, startMs: 100, endMs: 400 }],
      },
      cloudPerformance: {
        lighthouseVersion: '12.6',
        strategy: 'desktop',
        performanceScore: 74,
        metrics: { lcpMs: 2700, fcpMs: 1100, tbtMs: 420, cls: 0.04, ttfbMs: 180, speedIndexMs: 3200 },
        filmstrip: [{ timingMs: 1100, data: 'data:image/jpeg;base64,a' }, { timingMs: 2700, data: 'data:image/jpeg;base64,b' }],
        opportunities: [{ id: 'img', title: 'Optimize hero image', severity: 'HIGH', savingsMs: 1200, metricsAffected: ['LCP'], description: 'Serve WebP.' }],
        diagnostics: [],
      },
    },
    pageLoadAnalysis: {
      estimatedScore: { score: 58 },
      checks: [{ id: 'cache', title: 'Static assets uncached', status: 'fail', severity: 'medium', observed: '5 uncached', fix: 'Add Cache-Control.' }],
    },
  };
  const html = render(combined, 'report', 'both');
  const t = text(html);
  assert.ok(t.includes('Real device + Lab'));
  assert.ok(t.includes('Lab vs real device'));
  assert.ok(t.includes('approx.'));
  assert.ok(t.includes('Lab only'));
  assert.ok(t.includes('How the page loaded'));
  assert.ok(t.includes('Optimize hero image'));

  const details = text(render(combined, 'details', 'both'));
  assert.ok(details.includes('Waterfall') && details.includes('app.js'));
});

test('details, history, and evidence tabs handle single and multi-region runs honestly', () => {
  const detailsSingle = render(scenarios['single-failed'], 'details');
  assert.ok(text(detailsSingle).includes('Only total time and TTFB were measured on this run.'));
  assert.ok(detailsSingle.includes('is-failed'));

  const historySingle = text(render(scenarios['single-failed'], 'history'));
  assert.ok(historySingle.includes('Not enough requests for a trend'));

  const historyMulti = text(render(scenarios['multi-region'], 'history'));
  assert.ok(historyMulti.includes('Region comparison') && historyMulti.includes('Pakistan'));

  const evHtml = render(scenarios['multi-region'], 'evidence');
  const evText = text(evHtml);
  assert.ok(evText.includes('Charged for this test'));
  assert.ok(!/reward|commission|70%|30%|payout/i.test(evText));
  assert.ok(evHtml.includes('<details'));
});
