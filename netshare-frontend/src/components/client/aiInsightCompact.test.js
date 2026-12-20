import test from 'node:test';
import assert from 'node:assert/strict';
import { compactInsightParagraphs } from './aiInsightCompact.js';

test('compact insight keeps a takeaway and one next step, dropping restated facts', () => {
  const out = compactInsightParagraphs({
    summary: 'Data was collected on Dec 8 from a node in Pakistan. The origin answered every request but the server is slow to start responding. Average latency was 196 ms across 5 requests. Visitors would notice a delay before the page appears.',
    observedFacts: ['HTTP 200', 'Latency 196 ms'],
    recommendations: ['Enable caching at a CDN edge. Then re-test.', 'Second recommendation.'],
  });
  assert.equal(out.takeaway, 'The origin answered every request but the server is slow to start responding. Visitors would notice a delay before the page appears.');
  assert.equal(out.nextStep, 'Enable caching at a CDN edge.');
});

test('compact insight falls back to interpretations and handles empty input', () => {
  assert.deepEqual(compactInsightParagraphs(null), { takeaway: null, nextStep: null });
  const out = compactInsightParagraphs({ summary: 'Results were recorded on Dec 8.', interpretations: ['The site is reachable but slow.'] });
  assert.equal(out.takeaway, 'The site is reachable but slow.');
  assert.equal(out.nextStep, null);
  const long = compactInsightParagraphs({ summary: `${'Word '.repeat(80).trim()}.` });
  assert.ok(long.takeaway.length <= 260 && long.takeaway.endsWith('…'));
});

test('compact insight drops spelled-out units, comma numbers and dates (real cloud summary)', () => {
  const out = compactInsightParagraphs({
    summary: 'Performance testing for the target URL completed successfully via NetShare Cloud on December 13, 2026, recording a single successful execution with zero failures and an average total latency of 1,108 milliseconds. The server answered, but it was slow to start responding.',
    recommendations: ['Conduct additional scheduled performance test executions across multiple time windows to establish a reliable baseline and calculate variance percentiles.'],
  });
  assert.equal(out.takeaway, 'The server answered, but it was slow to start responding.');
  assert.ok(out.nextStep.startsWith('Conduct additional scheduled performance test executions'));
  // Kept: sentences whose numbers are not measurements ("2 regions", "3 steps").
  assert.equal(compactInsightParagraphs({ summary: 'Compare 2 regions before changing anything.' }).takeaway, 'Compare 2 regions before changing anything.');
  assert.equal(compactInsightParagraphs({ summary: 'It took 2.5 seconds. Fine.' }).takeaway, 'Fine.');
  assert.equal(compactInsightParagraphs({ summary: 'Success was 100 percent. Stable.' }).takeaway, 'Stable.');
});
