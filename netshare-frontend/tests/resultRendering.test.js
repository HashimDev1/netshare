import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

let server, components;
before(async () => {
  server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true }, appType: 'custom' });
  components = await server.ssrLoadModule('/src/pages/client/ResultEvidence.jsx');
});
after(async () => { await server?.close(); });
test('stored hostile metadata is escaped by the actual React evidence view', () => {
  const hostile = '<img src=x onerror=alert(1)><script>bad()</script>';
  const markup = renderToStaticMarkup(React.createElement(components.ResultEvidence, { task: { serviceType: 'localization_testing', targetRegion: 'Pakistan' }, evidence: { hasResult: true, languages: [hostile], error: hostile, metrics: {}, executions: [], tun: {} } }));
  assert.ok(markup.includes('&lt;img')); assert.ok(!markup.includes('<img')); assert.ok(!markup.includes('<script'));
  assert.ok(markup.includes('Not recorded')); assert.ok(!markup.includes('0 ms'));
});
test('an empty chart renders an honest no-measurement state', () => {
  const markup = renderToStaticMarkup(React.createElement(components.EvidenceChart, { rows: [{ latencyMs: null }, { latencyMs: '' }] }));
  assert.ok(markup.includes('No recorded response latency samples')); assert.ok(!markup.includes('<polyline'));
});
test('failed and cancelled tasks with no payload are terminal, not awaiting results', () => {
  const markup = renderToStaticMarkup(React.createElement(components.ResultEvidence, { task: { status: 'failed' }, evidence: { hasResult: false, metrics: {} } }));
  assert.ok(markup.includes('Task ended without execution evidence')); assert.ok(!markup.includes('Waiting for recorded results'));
});
