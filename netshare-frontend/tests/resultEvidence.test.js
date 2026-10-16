import test from 'node:test';
import assert from 'node:assert/strict';
import { displayMetric, validateResultsPage } from '../src/pages/client/resultFormatting.js';
import { summarizeResult } from '../../netshare-backend/services/resultEvidenceService.js';
import { preparePublicFetchResult, publicFetchDownload } from '../src/pages/client/publicDataFetchView.js';

test('real result records map to measured aggregates; absent values remain unavailable', () => {
  const evidence = summarizeResult({ _id: 'owned-task' }, { resultData: { executions: [122,89,110].map(latencyMs => ({ latencyMs, responseSizeBytes:577, success:true, statusCode:200 })) } });
  assert.equal(displayMetric(evidence.metrics.averageLatencyMs, 'ms'), '107 ms');
  assert.equal(evidence.metrics.transferredBytes, 1731);
  assert.equal(displayMetric(evidence.metrics.averageTtfbMs), 'Not recorded');
  assert.equal(displayMetric(null), 'Not recorded'); assert.equal(displayMetric(''), 'Not recorded');
  assert.equal(displayMetric(0), '0');
});
test('malformed API responses do not silently become a successful zero-results page', () => {
  assert.throws(() => validateResultsPage({}), /incomplete/);
  assert.throws(() => validateResultsPage({ tasks: [], summary: { total:0 } }), /incomplete/);
});
test('HTML remains inert and download metadata forces a text source file', () => {
  const content='<script>document.body.remove()</script><img src=x onerror=alert(1)>';
  const prepared=preparePublicFetchResult({content,contentType:'text/html',httpStatus:200,responseSizeBytes:new TextEncoder().encode(content).length},{},true);
  assert.equal(prepared.content,content); assert.equal(prepared.state,'ready');
  assert.equal(publicFetchDownload('text/html','task').mimeType,'text/plain;charset=utf-8');
  assert.match(publicFetchDownload('text/html','task').filename,/\.html\.txt$/);
});
test('development fixture responses carry explicit sample provenance', async () => {
  const { demoResults, demoFetch }=await import('../src/pages/client/resultsDemoFixtures.js');
  assert.equal(demoResults.source,'demo');
  assert.ok(demoResults.tasks.every(row=>row.evidence.origin.kind==='demo' && row.evidence.origin.label.includes('DEMO DATA')));
  assert.equal(preparePublicFetchResult(demoFetch,{},true).state,'ready');
});
