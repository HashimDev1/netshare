import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import {
  normalizeTaskObservations,
  buildGroupObservations,
} from '../services/unifiedObservationService.js';
import { summarizeResult } from '../services/resultEvidenceService.js';

describe('NetShare 3.0 Phase 6 — Unified Observation Architecture', () => {
  it('normalizes node, cloud, and external (multi-probe Globalping & PageSpeed) results with honest provenance and no fabricated timings', () => {
    const groupId = 'group-phase6-1';
    const nodeTaskId = new mongoose.Types.ObjectId();
    const cloudTaskId = new mongoose.Types.ObjectId();
    const extGpTaskId = new mongoose.Types.ObjectId();
    const extPsiTaskId = new mongoose.Types.ObjectId();

    const nodeTask = {
      _id: nodeTaskId,
      executionGroupId: groupId,
      serviceType: 'performance_testing',
      targetUrl: 'https://example.com',
      targetRegion: 'Pakistan',
      executionSource: 'node',
      assignedNodeId: new mongoose.Types.ObjectId('6b1f000000000000000000ab'),
      status: 'settled',
    };
    const nodeResult = {
      _id: new mongoose.Types.ObjectId(),
      taskId: nodeTaskId,
      executionSource: 'node',
      observedExitCountry: 'Pakistan',
      observedExitCountryCode: 'PK',
      observedNetworkType: 'wifi',
      observedConnectionClass: 'direct',
      success: true,
      statusCode: 200,
      latencyMs: 240,
      completedAt: new Date('2026-12-14T00:00:00Z'),
      resultData: {
        executions: [{
          execution: 1,
          success: true,
          statusCode: 200,
          latencyMs: 240,
          ttfbMs: 110,
          responseSizeBytes: 1200,
        }],
      },
    };

    const cloudTask = {
      _id: cloudTaskId,
      executionGroupId: groupId,
      serviceType: 'ECOMMERCE_MONITOR',
      targetUrl: 'https://example.com/item',
      targetRegion: 'Cloud',
      executionSource: 'cloud',
      status: 'settled',
    };
    const cloudResult = {
      _id: new mongoose.Types.ObjectId(),
      taskId: cloudTaskId,
      executionSource: 'cloud',
      providerIdentity: 'netshare-cloud',
      observedExitCountry: 'Cloud',
      observedExitCountryCode: 'CLOUD',
      observedConnectionClass: 'cloud',
      success: true,
      statusCode: 200,
      latencyMs: 95,
      completedAt: new Date('2026-12-14T00:00:05Z'),
      resultData: {
        ecommerceProduct: { ok: true, listedPrice: 5000, currency: 'PKR', stockAvailable: true },
      },
    };

    const extGpTask = {
      _id: extGpTaskId,
      executionGroupId: groupId,
      serviceType: 'performance_testing',
      targetUrl: 'https://example.com',
      targetRegion: 'Germany',
      executionSource: 'external',
      externalProvider: 'globalping',
      status: 'settled',
    };
    const extGpResult = {
      _id: new mongoose.Types.ObjectId(),
      taskId: extGpTaskId,
      executionSource: 'external',
      providerIdentity: 'globalping',
      observedExitCountry: 'DE',
      observedExitCountryCode: 'DE',
      observedConnectionClass: 'external_probe',
      success: true,
      statusCode: 200,
      latencyMs: 120,
      completedAt: new Date('2026-12-14T00:00:10Z'),
      resultData: {
        observations: [
          {
            observationIndex: 1,
            probe: { country: 'DE', city: 'Frankfurt', asn: 24940, network: 'Hetzner' },
            success: true,
            statusCode: 200,
            latencyMs: 110,
            timings: { dnsLookupMs: 8, tcpConnectMs: 14, ttfbMs: 52, totalTimeMs: 110 },
          },
          {
            observationIndex: 2,
            probe: { country: 'NL', city: 'Amsterdam', asn: 60781, network: 'LeaseWeb' },
            success: true,
            statusCode: 200,
            latencyMs: 130,
            timings: { dnsLookupMs: 10, tcpConnectMs: 18, ttfbMs: 60, totalTimeMs: 130 },
          },
        ],
      },
    };

    const extPsiTask = {
      _id: extPsiTaskId,
      executionGroupId: groupId,
      serviceType: 'BROWSER_PAGE_INSPECT',
      targetUrl: 'https://example.com',
      targetRegion: 'Global',
      executionSource: 'external',
      externalProvider: 'pagespeed',
      status: 'settled',
    };
    const extPsiResult = {
      _id: new mongoose.Types.ObjectId(),
      taskId: extPsiTaskId,
      executionSource: 'external',
      providerIdentity: 'pagespeed',
      observedExitCountry: 'Google Cloud PSI',
      observedExitCountryCode: 'PSI',
      observedConnectionClass: 'external_lighthouse',
      success: true,
      statusCode: 200,
      latencyMs: 1450,
      completedAt: new Date('2026-12-14T00:00:15Z'),
      resultData: {
        strategy: 'mobile',
        categoryScores: { performance: 93, accessibility: 90 },
      },
    };

    const nodeObs = normalizeTaskObservations(nodeTask, nodeResult);
    expect(nodeObs).toHaveLength(1);
    expect(nodeObs[0].provenance.isRealResidentialNode).toBe(true);
    expect(nodeObs[0].nodeRef).toBe('node…0000ab');
    // Unmeasured timings must stay null
    expect(nodeObs[0].timings.dnsLookupMs).toBeNull();
    expect(nodeObs[0].timings.ttfbMs).toBe(110);

    const summary = summarizeResult(nodeTask, nodeResult);
    expect(summary.executionSource).toBe('node');
    expect(summary.observations).toHaveLength(1);
    expect(summary.standardContract.observationsCount).toBe(1);

    const resMap = new Map([
      [String(nodeTaskId), nodeResult],
      [String(cloudTaskId), cloudResult],
      [String(extGpTaskId), extGpResult],
      [String(extPsiTaskId), extPsiResult],
    ]);
    const merged = buildGroupObservations([nodeTask, cloudTask, extGpTask, extPsiTask], resMap);

    // 1 node + 1 cloud + 2 Globalping probes + 1 PageSpeed = 5 total observations
    expect(merged.totalObservations).toBe(5);
    expect(merged.sourcesPresent).toEqual(['node', 'cloud', 'external']);
    expect(merged.bySource.node.avgLatencyMs).toBe(240);
    expect(merged.bySource.node.networkTypes).toEqual(['wifi']);
    expect(merged.bySource.cloud.avgLatencyMs).toBe(95);
    expect(merged.bySource.external.count).toBe(3);
    expect(merged.bySource.external.providers).toEqual(['globalping', 'pagespeed']);
    expect(merged.bySource.external.countries).toEqual(['DE', 'NL', 'PSI']);
    // Cloud product payload and PSI lighthouse payload remain distinct and structured
    const cloudEntry = merged.observations.find((o) => o.executionSource === 'cloud');
    expect(cloudEntry.servicePayload.kind).toBe('ecommerce');
    expect(cloudEntry.nodeRef).toBeNull();
    const psiEntry = merged.observations.find((o) => o.providerIdentity === 'pagespeed');
    expect(psiEntry.servicePayload.kind).toBe('browser_lighthouse');
  });
});
