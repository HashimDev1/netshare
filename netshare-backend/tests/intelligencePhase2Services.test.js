import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import config from '../config/env.js';
import intelligenceRoutes from '../routes/intelligenceRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import generateToken from '../utils/generateToken.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import AgentSession from '../models/AgentSession.js';
import { askResearchAgent, invokeAgentTool } from '../services/intelligenceAgentService.js';

const buildTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/intelligence', intelligenceRoutes);
  app.use(errorHandler);
  return app;
};

describe('NetShare Phase 2 — Unified Service Registry & Agent Service Integrations', () => {
  let owner;
  let ownerHeaders;
  let app;

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    app = buildTestApp();
    const suffix = `p2-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    owner = await User.create({
      name: 'Phase 2 Client',
      email: `phase2-client-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    await Wallet.create({ userId: owner._id, balance: 500 });
    ownerHeaders = { Authorization: `Bearer ${generateToken(owner)}` };
  }, 30000);

  afterAll(async () => {
    if (owner?._id) {
      await Promise.all([
        AgentSession.deleteMany({ clientId: owner._id }),
        RegionalUptimeRun.deleteMany({}),
        RegionalUptimeMonitor.deleteMany({ clientId: owner._id }),
        ContentChangeRun.deleteMany({}),
        ContentChangeMonitor.deleteMany({ clientId: owner._id }),
        EcommerceMonitor.deleteMany({ clientId: owner._id }),
        SslCertificateMonitor.deleteMany({ clientId: owner._id }),
        Wallet.deleteMany({ userId: owner._id }),
        User.deleteMany({ _id: owner._id }),
      ]);
    }
    await mongoose.disconnect();
  });

  it('exposes /api/intelligence/services with complete metadata, validation, and honest unavailable-region reporting', async () => {
    const res = await request(app)
      .get('/api/intelligence/services?regions=United%20Kingdom,United%20States')
      .set(ownerHeaders);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.services)).toBe(true);
    const names = res.body.services.map(s => s.serviceName);
    expect(names).toEqual(expect.arrayContaining([
      'PUBLIC_DATA_FETCH',
      'REGIONAL_UPTIME_MONITOR',
      'CONTENT_CHANGE_MONITOR',
      'ECOMMERCE_MONITOR',
      'SSL_CERTIFICATE_CHECK',
      'BROWSER_PAGE_INSPECT',
      'PERFORMANCE_TESTING',
      'ACCESSIBILITY_TESTING',
      'LOCALIZATION_TESTING',
    ]));

    for (const svc of res.body.services) {
      expect(svc.purpose).toBeTruthy();
      expect(svc.supportedInputs).toBeTruthy();
      expect(svc.requiredPermissions).toBeTruthy();
      expect(svc.executionMethod).toBeTruthy();
      expect(svc.resultSchema).toBeTruthy();
      expect(svc.evidenceReferences).toBeTruthy();
      expect(svc.errorAndPartialHandling).toBeTruthy();
      expect(Array.isArray(svc.supportedAiAnalysisOperations)).toBe(true);
    }

    expect(res.body.executionStates.map(s => s.label)).toEqual(expect.arrayContaining([
      'Understanding request',
      'Research plan created',
      'Waiting for authorization',
      'Waiting for eligible nodes',
      'Executing service',
      'Collecting evidence',
      'Analyzing findings',
      'Completed',
      'Partially completed',
      'Failed',
      'Cancelled',
    ]));
    expect(res.body.networkAvailability.requestedRegions).toHaveLength(2);
    for (const reg of res.body.networkAvailability.requestedRegions) {
      expect(reg.available).toBe(false);
    }
  });

  it('connects uptime failure diagnosis, content change baselines/diffs, ecommerce prices, SSL caveats, and UK/USA agent orchestration', async () => {
    const upMon = await RegionalUptimeMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://competitor.example/shop',
      targetRegion: 'United Kingdom',
      expectedStatusCode: 200,
      intervalMinutes: 30,
      maxRuns: 5,
      completedRuns: 1,
      failedRuns: 1,
      perRunCredits: 2,
      creditBudget: 20,
      availableCredits: 16,
      spentCredits: 4,
      status: 'active',
    });
    await RegionalUptimeRun.create([
      {
        monitorId: upMon._id,
        sequence: 1,
        taskId: new mongoose.Types.ObjectId(),
        region: 'United Kingdom',
        expectedStatusCode: 200,
        costCredits: 2,
        scheduledAt: new Date(Date.now() - 60000),
        completedAt: new Date(Date.now() - 55000),
        status: 'failed',
        httpStatus: null,
        availabilitySuccess: false,
        errorReason: 'WebRTC ICE_TIMEOUT while connecting to node',
      },
      {
        monitorId: upMon._id,
        sequence: 2,
        taskId: new mongoose.Types.ObjectId(),
        region: 'United Kingdom',
        expectedStatusCode: 200,
        costCredits: 2,
        scheduledAt: new Date(),
        completedAt: new Date(),
        status: 'completed',
        httpStatus: 502,
        responseLatencyMs: 410,
        availabilitySuccess: false,
        errorReason: 'Origin returned HTTP 502 Bad Gateway',
      },
    ]);

    const uptimeIntel = await invokeAgentTool({
      clientId: owner._id,
      toolName: 'GetUptimeIntelligence',
      params: {},
    });
    expect(uptimeIntel.incidentTimeline).toHaveLength(2);
    expect(uptimeIntel.incidentTimeline.some(i => i.failureSource === 'node_connection_failure')).toBe(true);
    expect(uptimeIntel.incidentTimeline.some(i => i.failureSource === 'target_website_failure')).toBe(true);

    const cmMon = await ContentChangeMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://competitor.example/pricing',
      targetRegion: 'United States',
      intervalMinutes: 60,
      maxRuns: 5,
      perRunCredits: 2,
      creditBudget: 20,
      availableCredits: 18,
      spentCredits: 2,
      completedRuns: 1,
      baselineContentHash: 'a'.repeat(64),
      changeStatus: 'no_change',
      totalChanges: 0,
      status: 'active',
    });
    await ContentChangeRun.create({
      monitorId: cmMon._id,
      sequence: 1,
      taskId: new mongoose.Types.ObjectId(),
      region: 'United States',
      costCredits: 2,
      scheduledAt: new Date(),
      completedAt: new Date(),
      status: 'first_observation',
      contentHash: 'a'.repeat(64),
      httpStatus: 200,
      responseLatencyMs: 120,
    });
    const cmIntel = await invokeAgentTool({
      clientId: owner._id,
      toolName: 'GetContentChangeHistory',
      params: {},
    });
    expect(cmIntel.monitors[0].baselineCreated).toBe(true);
    expect(cmIntel.recentRuns[0].baselineCreated).toBe(true);

    await EcommerceMonitor.create({
      clientId: owner._id,
      productName: 'Pro Laptop 14',
      productUrl: 'https://competitor.example/shop/laptop-14',
      targetRegion: 'United States',
      priceFieldPath: 'auto',
      currency: 'USD',
      currentPriceMinorUnits: 99900,
      currencyFractionDigits: 2,
      priceDirection: 'decrease',
      stockAvailable: true,
      intervalMinutes: 60,
      maxRuns: 5,
      perRunCredits: 2,
      creditBudget: 20,
      availableCredits: 18,
      spentCredits: 2,
      status: 'active',
    });

    const sslIntel = await invokeAgentTool({
      clientId: owner._id,
      toolName: 'GetSslIntelligence',
      params: {},
    });
    expect(sslIntel.securityCaveat).toMatch(/does not establish that the application or website is completely secure/i);

    const multiTurn = await askResearchAgent({
      clientId: owner._id,
      allowGlobal: true,
      question: 'Compare competitor prices and check website accessibility from the UK and USA',
    });
    expect(multiTurn.reply.content).toContain('Pro Laptop 14');
    expect(multiTurn.reply.content).toContain('Unavailable');
    expect(multiTurn.reply.structuredAnalysis.intentAnalysis.targetRegions.map(r => r.countryCode)).toEqual(
      expect.arrayContaining(['GB', 'US'])
    );
    expect(multiTurn.reply.activityPhases.some(p => p.phase === 'understanding_request')).toBe(true);
    expect(multiTurn.reply.activityPhases.some(p => p.phase === 'research_plan_created')).toBe(true);
  });
});
