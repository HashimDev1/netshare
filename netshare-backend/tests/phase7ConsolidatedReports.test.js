import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import {
  buildConsolidatedReport,
  buildConsolidatedReportExport,
  CONSOLIDATED_REPORT_VERSION,
} from '../services/consolidatedReportService.js';

describe('NetShare 3.0 Phase 7 — Consolidated Customer Intelligence Reports', () => {
  it('builds consolidated hybrid report with cross-source delta, methodology disclosures, verified findings, and billing summary', () => {
    const groupId = 'group-phase7-1';
    const nodeTaskId = new mongoose.Types.ObjectId();
    const cloudTaskId = new mongoose.Types.ObjectId();
    const extTaskId = new mongoose.Types.ObjectId();

    const tasks = [
      {
        _id: nodeTaskId,
        executionGroupId: groupId,
        serviceType: 'performance_testing',
        targetUrl: 'https://shop.example.com',
        targetRegion: 'Pakistan',
        executionSource: 'node',
        status: 'settled',
      },
      {
        _id: cloudTaskId,
        executionGroupId: groupId,
        serviceType: 'performance_testing',
        targetUrl: 'https://shop.example.com',
        targetRegion: 'Cloud',
        executionSource: 'cloud',
        status: 'settled',
      },
      {
        _id: extTaskId,
        executionGroupId: groupId,
        serviceType: 'performance_testing',
        targetUrl: 'https://shop.example.com',
        targetRegion: 'Germany',
        executionSource: 'external',
        externalProvider: 'globalping',
        status: 'failed',
        resultSummary: { message: '=CMD|calc timeout error <script>alert(1)</script>' },
      },
    ];

    const resMap = new Map([
      [String(nodeTaskId), {
        _id: new mongoose.Types.ObjectId(),
        taskId: nodeTaskId,
        executionSource: 'node',
        observedExitCountry: 'Pakistan',
        observedConnectionClass: 'direct',
        observedNetworkType: 'wifi',
        success: true,
        statusCode: 200,
        latencyMs: 320,
        completedAt: new Date('2026-12-14T00:00:00Z'),
        resultData: { executions: [{ execution: 1, success: true, statusCode: 200, latencyMs: 320, ttfbMs: 140 }] },
      }],
      [String(cloudTaskId), {
        _id: new mongoose.Types.ObjectId(),
        taskId: cloudTaskId,
        executionSource: 'cloud',
        providerIdentity: 'netshare-cloud',
        observedExitCountry: 'Cloud',
        observedConnectionClass: 'cloud',
        success: true,
        statusCode: 200,
        latencyMs: 90,
        completedAt: new Date('2026-12-14T00:00:05Z'),
        resultData: { executions: [{ execution: 1, success: true, statusCode: 200, latencyMs: 90, ttfbMs: 40 }] },
      }],
      [String(extTaskId), {
        _id: new mongoose.Types.ObjectId(),
        taskId: extTaskId,
        executionSource: 'external',
        providerIdentity: 'globalping',
        observedExitCountry: 'Germany',
        observedConnectionClass: 'external_probe',
        success: false,
        statusCode: 0,
        completedAt: new Date('2026-12-14T00:00:10Z'),
        resultData: {
          error: '=CMD|calc timeout error <script>alert(1)</script>',
          executions: [{ execution: 1, success: false, failureCategory: 'timeout', error: '=CMD|calc timeout error' }],
        },
      }],
    ]);

    const report = buildConsolidatedReport({
      executionGroupId: groupId,
      tasks,
      resultsByTaskId: resMap,
      billing: { totalReservedCredits: 30, totalSettledCredits: 20, totalRefundedCredits: 10 },
    });

    expect(report.schemaVersion).toBe(CONSOLIDATED_REPORT_VERSION);
    expect(report.executiveSummary.overallStatus).toBe('partial_success');
    expect(report.executiveSummary.completedObservations).toBe(2);
    expect(report.executiveSummary.failedObservations).toBe(1);
    expect(report.executiveSummary.sourcesUsed).toEqual(['node', 'cloud', 'external']);
    expect(report.sourceComparison.crossSourceDeltaMs).toBe(230);
    expect(report.sourceComparison.regionalComparison).toHaveLength(2);
    expect(report.sourceComparison.regionalComparison[0].region).toBe('Cloud');
    expect(report.sourceMethodology).toHaveLength(3);
    expect(report.verifiedFindings.some((f) => f.category === 'execution_failure')).toBe(true);
    expect(report.confidenceAndLimitations.partialCoverage).toBe(true);
    expect(report.billing.totalRefundedCredits).toBe(10);
  });

  it('extracts domain findings cleanly and exports safe JSON, Markdown, HTML, CSV, and PDF', async () => {
    const taskId = new mongoose.Types.ObjectId();
    const task = {
      _id: taskId,
      serviceType: 'ECOMMERCE_MONITOR',
      targetUrl: 'https://store.example.com/headphones',
      targetRegion: 'Cloud',
      executionSource: 'cloud',
      status: 'settled',
    };
    const result = {
      _id: new mongoose.Types.ObjectId(),
      taskId,
      executionSource: 'cloud',
      providerIdentity: 'netshare-cloud',
      observedExitCountry: 'Cloud',
      observedConnectionClass: 'cloud',
      success: true,
      statusCode: 200,
      latencyMs: 112,
      completedAt: new Date('2026-12-14T00:05:00Z'),
      resultData: {
        ecommerceProduct: {
          ok: true,
          extractedTitle: '=InjectedTitle <script>bad()</script>',
          seller: 'AudioStore PK',
          listedPrice: 84999,
          currency: 'PKR',
          stockAvailable: true,
        },
      },
    };

    const report = buildConsolidatedReport({ task, result });
    expect(report.verifiedFindings[0].category).toBe('ecommerce_offer');
    expect(report.verifiedFindings[0].detail).toContain('PKR 84999');

    const jsonExp = await buildConsolidatedReportExport({ report, format: 'json' });
    expect(JSON.parse(jsonExp.body).schemaVersion).toBe(CONSOLIDATED_REPORT_VERSION);

    const mdExp = await buildConsolidatedReportExport({ report, format: 'md' });
    expect(mdExp.body).toContain('## Executive Summary');
    expect(mdExp.body).toContain('## Source & Methodology Disclosure');

    const htmlExp = await buildConsolidatedReportExport({ report, format: 'html' });
    expect(htmlExp.body).toContain('<!DOCTYPE html>');
    expect(htmlExp.body).not.toContain('<script>bad()</script>');
    expect(htmlExp.body).toContain('&lt;script&gt;bad()&lt;/script&gt;');

    const csvExp = await buildConsolidatedReportExport({ report, format: 'csv' });
    expect(csvExp.body).toContain('observationId');

    const pdfExp = await buildConsolidatedReportExport({ report, format: 'pdf' });
    expect(Buffer.isBuffer(pdfExp.body)).toBe(true);
    expect(pdfExp.body.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });
});
