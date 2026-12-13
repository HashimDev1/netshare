import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';

vi.hoisted(() => {
  process.env.CLOUD_EXECUTION_ENABLED = 'true';
  process.env.GLOBALPING_ENABLED = 'true';
  process.env.GLOBALPING_API_TOKEN = 'secret-gp-token-should-never-leak';
  process.env.PAGESPEED_API_KEY = 'secret-psi-key-should-never-leak';
});

import User from '../models/User.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import { calculatePrice } from '../services/pricingService.js';
import { buildInfrastructureStatus } from '../services/infrastructureStatusService.js';
import { invokeAgentTool } from '../services/intelligenceAgentService.js';

describe('NetShare 3.0 Phases 10–12 — Agent Integration, Billing Consistency & Infrastructure Hardening', () => {
  let clientUser;
  let otherUser;

  beforeAll(async () => {
    const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27019/netshare_phase13_test?replicaSet=netshareTestRs';
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(uri);
    }
  });

  afterAll(async () => {
    await Promise.all([
      User.deleteMany({}),
      TestingTask.deleteMany({}),
      TaskResult.deleteMany({}),
    ]);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      TestingTask.deleteMany({}),
      TaskResult.deleteMany({}),
    ]);

    clientUser = await User.create({
      name: 'Phase10 Client',
      email: 'p10-client@example.com',
      password: 'Password123!',
      role: 'platform_client',
      status: 'active',
      isVerified: true,
    });
    otherUser = await User.create({
      name: 'Other Client',
      email: 'p10-other@example.com',
      password: 'Password123!',
      role: 'platform_client',
      status: 'active',
      isVerified: true,
    });
  });

  it('Phase 11: calculates 70/30 revenue allocation for node runs and 0 node reward for cloud/external runs', () => {
    const avail = { eligibleNodes: 2, availableSlots: 4, averageReliability: 95, averageLatencyMs: 80 };

    const nodeQuote = calculatePrice({
      executionLimit: 1,
      region: 'Pakistan',
      availability: avail,
      activeDemand: 0,
      serviceType: 'PUBLIC_DATA_FETCH',
      executionMode: 'node',
    });
    expect(nodeQuote.executionMode).toBe('node');
    expect(nodeQuote.revenueAllocation.nodeRevenueSharePercent).toBe(70);
    expect(nodeQuote.revenueAllocation.platformRevenueSharePercent).toBe(30);
    expect(
      Number((nodeQuote.revenueAllocation.totalNodeRewardPool + nodeQuote.revenueAllocation.totalPlatformAllocation).toFixed(2))
    ).toBe(nodeQuote.totalCredits);

    const cloudQuote = calculatePrice({
      executionLimit: 1,
      region: 'Cloud',
      availability: avail,
      activeDemand: 0,
      serviceType: 'PUBLIC_DATA_FETCH',
      executionMode: 'cloud',
    });
    expect(cloudQuote.executionMode).toBe('cloud');
    expect(cloudQuote.revenueAllocation.nodeRevenueSharePercent).toBe(0);
    expect(cloudQuote.revenueAllocation.totalNodeRewardPool).toBe(0);
    expect(cloudQuote.revenueAllocation.platformRevenueSharePercent).toBe(100);
    expect(cloudQuote.revenueAllocation.totalPlatformAllocation).toBe(cloudQuote.totalCredits);
    expect(cloudQuote.revenueAllocation.nonExecutionShareApplied).toBe(true);
  });

  it('Phase 10: AI Agent PlanHybridExecution and GetConsolidatedReport enforce SSRF and tenant ownership cleanly', async () => {
    await expect(
      invokeAgentTool({
        toolName: 'PlanHybridExecution',
        clientId: clientUser._id,
        params: {
          serviceType: 'performance_testing',
          targetUrl: 'http://169.254.169.254/latest/meta-data/',
          executionMode: 'cloud',
        },
      })
    ).rejects.toThrow();

    const planned = await invokeAgentTool({
      toolName: 'PlanHybridExecution',
      clientId: clientUser._id,
      params: {
        serviceType: 'performance_testing',
        targetUrl: 'https://example.com',
        targetRegion: 'Cloud',
        executionMode: 'cloud',
        executionLimit: 2,
      },
    });
    expect(planned.zeroCreditsSpent).toBe(true);
    expect(planned.plan.approvedMode).toBe('cloud');
    expect(planned.plan.budgetSummary.estimatedTotalCredits).toBeGreaterThan(0);

    const task = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: 'https://example.com',
      serviceType: 'SSL_CERTIFICATE_CHECK',
      targetRegion: 'Cloud',
      executionLimit: 1,
      estimatedCost: 6,
      executionSource: 'cloud',
      status: 'settled',
    });
    await TaskResult.create({
      taskId: task._id,
      nodeId: null,
      nodeUserId: null,
      clientId: clientUser._id,
      executionSource: 'cloud',
      providerIdentity: 'netshare-cloud',
      observedExitCountry: 'Cloud',
      observedConnectionClass: 'cloud',
      serviceType: 'SSL_CERTIFICATE_CHECK',
      targetUrl: 'https://example.com',
      targetRegion: 'Cloud',
      success: true,
      statusCode: 200,
      completedAt: new Date(),
      sslCheck: {
        contractVersion: 1,
        host: 'example.com',
        trusted: true,
        issuer: 'DigiCert',
        tlsProtocol: 'TLSv1.3',
        daysRemaining: 90,
      },
    });

    const reportOut = await invokeAgentTool({
      toolName: 'GetConsolidatedReport',
      clientId: clientUser._id,
      params: { taskId: String(task._id) },
    });
    expect(reportOut.report.executiveSummary.sourcesUsed).toEqual(['cloud']);
    expect(reportOut.report.verifiedFindings[0].category).toBe('ssl_certificate');

    await expect(
      invokeAgentTool({
        toolName: 'GetConsolidatedReport',
        clientId: otherUser._id,
        params: { taskId: String(task._id) },
      })
    ).rejects.toThrow();
  });

  it('Phase 12: infrastructure status surfaces hybrid capabilities and provider diagnostics without leaking secrets', async () => {
    const statusReport = await buildInfrastructureStatus({ refresh: false, includeDetails: true });
    expect(statusReport.summary.hybrid).toBeDefined();
    expect(statusReport.infrastructure.some((item) => item.id === 'hybrid_execution')).toBe(true);
    const serialized = JSON.stringify(statusReport);
    expect(serialized).not.toContain('secret-gp-token-should-never-leak');
    expect(serialized).not.toContain('secret-psi-key-should-never-leak');
  });
});
