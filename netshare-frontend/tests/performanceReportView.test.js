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

const render = (scenario, activeTab) => renderToStaticMarkup(
  React.createElement(MemoryRouter, null, React.createElement(Report, { activeTab, data: scenarios[scenario], aiInsight: React.createElement('p', null, 'AI') })),
);
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ');

test('report tab: verdict, exactly four KPI tiles, merged findings, buttons and nothing else', () => {
  const html = render('single-failed', 'report');
  const t = text(html);
  assert.ok(t.includes('The site returned a server error to visitors in Pakistan'));
  assert.ok(!t.includes('http_error') && !t.includes('http error'), 'raw failure codes are never shown');
  assert.equal((html.match(/class="ns-pr-kpi"/g) || []).length, 4);
  assert.ok(t.includes('HTTP 503') && t.includes('Service unavailable'));
  assert.equal((html.match(/class="ns-pr-finding"/g) || []).length, 1, 'the 5xx status, http_error category and backend 5xx text merge into one item');
  assert.ok(t.includes('We observed:') && t.includes('Fix:') && t.includes('HIGH'));
  for (const label of ['Run again', 'Compare regions', 'Monitor uptime', 'How the grade works']) assert.ok(t.includes(label), label);
  for (const absent of ['Where the time went', 'Requests', 'Cost', 'Method and limits', 'credits']) assert.ok(!t.includes(absent), `report tab must not include ${absent}`);
});

test('report tab: healthy run shows grade A, "No problems found", and each number once', () => {
  const html = render('multi-success', 'report');
  const t = text(html);
  assert.ok(t.includes('Fast and reliable from Germany'));
  assert.ok(html.includes('grade A'));
  assert.ok(t.includes('No problems found'));
  assert.equal((t.match(/\b156 ms\b/g) || []).length, 1, 'median response time appears once');
  assert.equal((t.match(/\b115 ms\b/g) || []).length, 1, 'TTFB appears once');
});

test('measurements tab: single request hides the bar, explains, and offers 5 requests and regions', () => {
  const html = render('single-failed', 'measurements');
  const t = text(html);
  assert.ok(t.includes('Only total time and TTFB were measured on this run.'));
  assert.ok(!html.includes('ns-res-timing-bar'));
  assert.ok(html.includes('executionLimit=5'));
  assert.ok(t.includes('Run 5 requests') && t.includes('Only one region was tested'));
  assert.equal((html.match(/<tr class="is-failed">/g) || []).length, 1);
  assert.ok(t.includes('Error response'), 'per-request failure reason in words, not a code');
});

test('measurements tab: multi-request shows phases, percentiles, and sorted regions', () => {
  const healthy = render('multi-success', 'measurements');
  assert.ok(healthy.includes('ns-res-timing-bar'));
  assert.ok(text(healthy).includes('p95') && !text(healthy).includes('Needs 5+ requests'));
  const regions = render('multi-region', 'measurements');
  const names = [...regions.matchAll(/class="ns-pr-region-name">(?:<a[^>]*>)?([^<]+)/g)].map((m) => m[1].trim());
  assert.deepEqual(names, ['Pakistan', 'Germany', 'Brazil']);
  assert.ok(text(regions).includes('(this test)') && text(regions).includes('fastest') && text(regions).includes('slowest'));
});

test('evidence tab: client charge only, never node reward or platform share', () => {
  for (const scenario of Object.keys(scenarios)) {
    const t = text(render(scenario, 'evidence'));
    assert.ok(t.includes('Charged for this test'), scenario);
    assert.ok(!/reward|commission|70%|30%|payout/i.test(t), `${scenario}: no node/platform billing rows`);
    assert.ok(t.includes('View wallet') && t.includes('not browser rendering or Core Web Vitals'));
  }
  const multi = text(render('multi-region', 'evidence'));
  assert.ok(multi.includes('Refunded') && multi.includes('Net cost'));
  const html = render('multi-region', 'evidence');
  assert.ok(html.includes('<details class="ns-pr-raw">'), 'raw records collapsed by default');
  assert.ok(text(html).includes('Pakistan (PK)'));
});

test('no browser rendering metrics anywhere, only the disclaimer', () => {
  for (const scenario of Object.keys(scenarios)) {
    const all = ['report', 'measurements', 'evidence'].map((tab) => text(render(scenario, tab))).join(' ');
    assert.ok(!/\b(LCP|CLS|INP)\b/.test(all), `${scenario}: no LCP/CLS/INP`);
    assert.ok(!/\b0 B\/s\b|throughput/i.test(all), `${scenario}: no throughput figure`);
  }
});
