import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter } from 'react-router-dom';

let server;
const c = {};
before(async () => {
  server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true }, appType: 'custom' });
  for (const name of ['ResultVerdict', 'ScoreBadge', 'CheckList', 'FindingsList', 'TimingBreakdownBar', 'TrendStat', 'EvidenceDisclosure']) {
    c[name] = (await server.ssrLoadModule(`/src/components/client/results/${name}.jsx`)).default;
  }
  c.ServiceResultShell = (await server.ssrLoadModule('/src/components/client/ServiceResultShell.jsx')).default;
});
after(async () => { await server?.close(); });
const render = (name, props) => renderToStaticMarkup(React.createElement(c[name], props));

test('ScoreBadge renders "—" and "Not enough data" for null, never 0', () => {
  for (const value of [null, undefined]) {
    const html = render('ScoreBadge', { value, label: 'Accessibility' });
    assert.ok(html.includes('—'));
    assert.ok(html.includes('Not enough data'));
    assert.ok(!/>0</.test(html));
  }
  assert.ok(render('ScoreBadge', { value: 140 }).includes('Score unavailable'));
  assert.ok(render('ScoreBadge', { value: 'E' }).includes('Score unavailable'));
  const grade = render('ScoreBadge', { value: 'b', label: 'Grade' });
  assert.ok(grade.includes('>B<') && grade.includes('ps-emerald'));
  const score = render('ScoreBadge', { value: 42.4, label: 'Score' });
  assert.ok(score.includes('>42<') && score.includes('ps-accent-rose'));
});

test('ResultVerdict shows headline, explanation and tone; hides without a headline', () => {
  const html = render('ResultVerdict', { tone: 'warn', headline: '3 accessibility problems found', explanation: 'Two images lack alt text.' });
  assert.ok(html.includes('3 accessibility problems found'));
  assert.ok(html.includes('Two images lack alt text.'));
  assert.ok(html.includes('ps-amber'));
  assert.equal(render('ResultVerdict', { tone: 'good', headline: '' }), '');
  const withScore = render('ResultVerdict', { tone: 'warn', headline: 'Mostly fine', score: { value: 'A', label: 'Grade' } });
  assert.ok(withScore.includes('>A<') && withScore.includes('ps-emerald'), 'badge keeps its own tone');
});

test('CheckList orders failures first and counts only evaluated checks', () => {
  const html = render('CheckList', {
    checks: [
      { id: 'a', label: 'Page title present', status: 'pass' },
      { id: 'b', label: 'Lang attribute', status: 'unknown' },
      { id: 'c', label: 'Image alt text', status: 'fail', detail: '2 of 9 images have no alt', recommendation: 'Add alt to each image', reference: 'https://www.w3.org/WAI/tutorials/images/' },
      { id: 'd', label: 'Viewport meta', status: 'warn' },
      { id: 'e', label: 'Unsafe ref', status: 'pass', reference: 'javascript:alert(1)' },
    ],
  });
  assert.ok(html.includes('2 of 4 passed · 1 not measured'));
  const order = ['Image alt text', 'Viewport meta', 'Page title present', 'Unsafe ref', 'Lang attribute'].map((l) => html.indexOf(l));
  assert.deepEqual([...order].sort((x, y) => x - y), order);
  assert.ok(html.includes('How to fix: </strong>Add alt to each image'));
  assert.ok(html.includes('href="https://www.w3.org/WAI/tutorials/images/"'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(render('CheckList', { checks: [] }).includes('No checks were reported.'));
});

test('FindingsList groups by severity with counts and expands critical/serious only', () => {
  const html = render('FindingsList', {
    findings: [
      { id: 1, severity: 'minor', title: 'Long title tag' },
      { id: 2, severity: 'critical', title: 'Certificate expired', evidence: 'Expired 3 days ago', impact: 'Browsers block the page', fix: 'Renew the certificate' },
      { id: 3, severity: 'high', title: 'Odd severity' },
    ],
  });
  assert.ok(html.indexOf('Critical') < html.indexOf('Minor') && html.indexOf('Minor') < html.indexOf('Unclassified'));
  assert.ok(html.includes('Observed: </strong>Expired 3 days ago'));
  assert.ok(html.includes('3 findings'));
  assert.equal((html.match(/<details[^>]* open=""/g) || []).length, 1);
});

test('TimingBreakdownBar omits null phases and lists them as Not measured', () => {
  const html = render('TimingBreakdownBar', { timings: { dns: 12, tcp: null, tls: 40, ttfb: 88, download: undefined } });
  assert.equal((html.match(/class="ns-res-timing-seg"/g) || []).length, 3);
  assert.ok(html.includes('TCP connect: Not measured'));
  assert.ok(html.includes('Content download: Not measured'));
  assert.ok(html.includes('Measured phases total: 140 ms'));
  assert.ok(!/(^|[^\d.])0 ms/.test(html), 'a missing phase must never render as 0 ms');
  const empty = render('TimingBreakdownBar', { timings: {} });
  assert.ok(empty.includes('No request phases were measured'));
  assert.ok(!empty.includes('ns-res-timing-seg'));
});

test('TrendStat hides below 2 samples and ignores null samples', () => {
  assert.equal(render('TrendStat', { values: [120] }), '');
  assert.equal(render('TrendStat', { values: [120, null, undefined] }), '');
  const html = render('TrendStat', { values: [300, null, 100, 200], label: 'Latency' });
  assert.ok(html.includes('200 ms') && html.includes('100 ms') && html.includes('300 ms'));
  assert.ok(html.includes('Based on 3 samples'));
});

test('EvidenceDisclosure is collapsed by default and absent when empty', () => {
  const html = render('EvidenceDisclosure', { data: { statusCode: 200 }, methodNotes: 'Static HTML inspection.', limitations: ['No JS execution', 'No contrast checks'] });
  assert.ok(html.startsWith('<details class="ns-res-evidence">'));
  assert.ok(html.includes('Technical evidence'));
  assert.ok(html.includes('How this was measured') && html.includes('Limitations'));
  assert.equal(render('EvidenceDisclosure', {}), '');
});

test('ServiceResultShell takes status and KPI tone colours from the shared helper', () => {
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(c.ServiceResultShell, {
    serviceTitle: 'Uptime', statusLabel: 'Degraded', statusTone: 'warn', activeTab: 'overview',
    metrics: [{ label: 'Availability', value: '97%', tone: 'bad' }, { label: 'Checks', value: '12' }],
  })));
  assert.ok(html.includes('class="ns-report-status warn" style="color:var(--ps-amber, #f59e0b)"'));
  assert.ok(html.includes('style="color:var(--ps-accent-rose, #f43f5e)">97%'));
  assert.ok(html.includes('class="ns-report-kpi-val neutral">12'));
});
