import test from 'node:test';
import assert from 'node:assert/strict';
import { displayMetric, resolveExecutionRegion, validateResultsPage } from '../src/pages/client/resultFormatting.js';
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
test('HTML remains inert and download metadata uses UTF-8 HTML extension', () => {
  const content='<script>document.body.remove()</script><img src=x onerror=alert(1)>';
  const prepared=preparePublicFetchResult({content,contentType:'text/html',httpStatus:200,responseSizeBytes:new TextEncoder().encode(content).length},{},true);
  assert.equal(prepared.content,content); assert.equal(prepared.state,'ready');
  assert.equal(publicFetchDownload('text/html','task').mimeType,'text/html;charset=utf-8');
  assert.match(publicFetchDownload('text/html','task').filename,/\.html$/);
});
test('development fixture responses carry explicit sample provenance', async () => {
  const { demoResults, demoFetch }=await import('../src/pages/client/resultsDemoFixtures.js');
  assert.equal(demoResults.source,'demo');
  assert.ok(demoResults.tasks.every(row=>row.evidence.origin.kind==='demo' && row.evidence.origin.label.includes('DEMO DATA')));
  assert.equal(preparePublicFetchResult(demoFetch,{},true).state,'ready');
});

test('resolveExecutionRegion shows verified execution region when observed or verified node egress is present', () => {
  assert.deepEqual(
    resolveExecutionRegion(
      { status: 'settled', targetRegion: 'Pakistan' },
      { hasResult: true, observedExitCountry: 'Pakistan', observedExitCountryCode: 'PK', metrics: { averageLatencyMs: 120 } },
    ),
    { state: 'verified', label: 'Pakistan (PK)', region: 'Pakistan', code: 'PK' },
  );

  assert.deepEqual(
    resolveExecutionRegion(
      { status: 'settled', targetRegion: 'Germany', assignedNodeId: { egressCountryName: 'Germany', egressCountryCode: 'DE' } },
      { hasResult: true, observedExitCountry: 'Unknown', observedExitCountryCode: 'UNKNOWN', metrics: { averageLatencyMs: 95 } },
    ),
    { state: 'verified', label: 'Germany (DE)', region: 'Germany', code: 'DE' },
  );
});

test('resolveExecutionRegion returns Region not recorded (never Not executed) for executed/settled tasks lacking region metadata', () => {
  // Settled physical execution whose node egress later expired/reset to Unknown
  const physicalSettled = resolveExecutionRegion(
    {
      status: 'settled',
      targetRegion: 'Pakistan',
      assignedNodeId: { egressCountryName: 'Unknown', egressCountryCode: 'UNKNOWN', region: 'Unknown' },
    },
    {
      origin: { kind: 'recorded_physical', label: 'Recorded physical execution · Phase 10B', live: false },
      hasResult: true,
      recordedAt: '2026-10-17T08:30:00.000Z',
      httpStatus: 200,
      observedExitCountry: 'Unknown',
      observedExitCountryCode: 'UNKNOWN',
      metrics: { averageLatencyMs: 184 },
    },
  );
  assert.equal(physicalSettled.state, 'unrecorded');
  assert.equal(physicalSettled.label, 'Region not recorded');

  // Failed task that actually executed on a node (recorded HTTP status & latency)
  const failedWithEvidence = resolveExecutionRegion(
    { status: 'failed', targetRegion: 'Pakistan', assignedNodeId: null },
    { hasResult: true, httpStatus: 503, metrics: { averageLatencyMs: 347 } },
  );
  assert.equal(failedWithEvidence.state, 'unrecorded');
  assert.equal(failedWithEvidence.label, 'Region not recorded');

  // Settled status even without optional fields
  const settledNoMeta = resolveExecutionRegion(
    { status: 'settled', targetRegion: 'Pakistan', assignedNodeId: null },
    { hasResult: false, metrics: {} },
  );
  assert.equal(settledNoMeta.state, 'unrecorded');
  assert.equal(settledNoMeta.label, 'Region not recorded');
});

test('resolveExecutionRegion labels reported-but-unverified execution regions as Unverified: <region>', () => {
  // Node declared region exists while egress verification is Unknown
  const nodeDeclaredOnly = resolveExecutionRegion(
    {
      status: 'settled',
      targetRegion: 'Pakistan',
      assignedNodeId: { egressCountryName: 'Unknown', egressCountryCode: 'UNKNOWN', region: 'Pakistan' },
    },
    {
      hasResult: true,
      observedExitCountry: 'Unknown',
      observedExitCountryCode: 'UNKNOWN',
      metrics: { averageLatencyMs: 150 },
    },
  );
  assert.deepEqual(nodeDeclaredOnly, { state: 'unverified', label: 'Unverified: Pakistan', region: 'Pakistan', code: null });

  // Observed exit country present with UNKNOWN ISO code or explicit unverified flag
  const unverifiedObserved = resolveExecutionRegion(
    { status: 'completed', targetRegion: 'Germany' },
    { hasResult: true, observedExitCountry: 'Germany', observedExitCountryCode: 'UNKNOWN', metrics: { averageLatencyMs: 210 } },
  );
  assert.deepEqual(unverifiedObserved, { state: 'unverified', label: 'Unverified: Germany', region: 'Germany', code: null });
});

test('resolveExecutionRegion returns Not executed only when genuinely not executed', () => {
  for (const status of ['pending', 'queued', 'assigned', 'cancelled', 'failed']) {
    const res = resolveExecutionRegion(
      {
        status,
        targetRegion: 'Pakistan',
        assignedNodeId: { egressCountryName: 'Unknown', egressCountryCode: 'UNKNOWN', region: 'Pakistan' },
      },
      { hasResult: false, recordedAt: null, httpStatus: null, metrics: {} },
    );
    assert.equal(res.state, 'not_executed', `expected not_executed for ${status}`);
    assert.equal(res.label, 'Not executed', `expected Not executed for ${status}`);
  }
});
