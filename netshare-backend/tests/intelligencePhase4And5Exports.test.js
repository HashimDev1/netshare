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
import ResearchProject from '../models/ResearchProject.js';
import CollectedDocument from '../models/CollectedDocument.js';
import AgentSession from '../models/AgentSession.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';

const buildTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/intelligence', intelligenceRoutes);
  app.use(errorHandler);
  return app;
};

describe('Phase 4 & Phase 5: Ownership, Multi-Service Exports, Historical Trends & Session Exports', () => {
  let app;
  let owner;
  let otherUser;
  let ownerToken;
  let otherToken;

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    app = buildTestApp();
    owner = await User.create({
      name: 'Phase5 Owner',
      email: `phase5-owner-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    otherUser = await User.create({
      name: 'Phase5 Intruder',
      email: `phase5-other-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    await Wallet.create({ userId: owner._id, balance: 200 });
    await Wallet.create({ userId: otherUser._id, balance: 200 });
    ownerToken = generateToken(owner);
    otherToken = generateToken(otherUser);
  }, 30000);

  afterAll(async () => {
    const ownerIds = [owner?._id, otherUser?._id].filter(Boolean);
    if (ownerIds.length && mongoose.connection.readyState === 1) {
      const ecomIds = await EcommerceMonitor.find({ clientId: { $in: ownerIds } }).distinct('_id');
      const uptimeIds = await RegionalUptimeMonitor.find({ clientId: { $in: ownerIds } }).distinct('_id');
      await CollectedDocument.deleteMany({ clientId: { $in: ownerIds } });
      if (ecomIds.length) await EcommerceObservation.deleteMany({ monitorId: { $in: ecomIds } });
      if (uptimeIds.length) await RegionalUptimeRun.deleteMany({ monitorId: { $in: uptimeIds } });
      await EcommerceMonitor.deleteMany({ clientId: { $in: ownerIds } });
      await SslCertificateMonitor.deleteMany({ clientId: { $in: ownerIds } });
      await RegionalUptimeMonitor.deleteMany({ clientId: { $in: ownerIds } });
      await AgentSession.deleteMany({ clientId: { $in: ownerIds } });
      await ResearchProject.deleteMany({ clientId: { $in: ownerIds } });
      await Wallet.deleteMany({ userId: { $in: ownerIds } });
      await User.deleteMany({ _id: { $in: ownerIds } });
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  it('generates JSON, Markdown, HTML, CSV, and PDF exports with service-specific results and real price history trends while enforcing ownership', async () => {
    const project = await ResearchProject.create({
      clientId: owner._id,
      title: 'Multi-Service Competitive Audit',
      objective: 'Compare product prices, regional uptime latency, and SSL status from real stored observations.',
      startUrl: 'https://shop.example.com/',
      canonicalStartUrl: 'https://shop.example.com/',
      seedDomain: 'shop.example.com',
      targetRegion: 'United States',
      collectionMode: 'controlled',
      maxCreditBudget: 100,
    });

    await CollectedDocument.create({
      projectId: project._id,
      clientId: owner._id,
      sourceUrl: 'https://shop.example.com/',
      finalUrl: 'https://shop.example.com/',
      canonicalUrl: 'https://shop.example.com/',
      domain: 'shop.example.com',
      documentType: 'html',
      title: 'Shop Homepage',
      httpStatus: 200,
      plainText: 'Shop Example offers wireless routers.',
      observedExitCountry: 'United States',
      collectionSource: 'PUBLIC_DATA_FETCH',
      executedAt: new Date(),
    });

    const ecom = await EcommerceMonitor.create({
      clientId: owner._id,
      productName: 'Router Pro X',
      productUrl: 'https://shop.example.com/router-pro',
      targetRegion: 'United States',
      priceFieldPath: 'offers.price',
      currency: 'USD',
      currencyFractionDigits: 2,
      intervalMinutes: 60,
      maxRuns: 10,
      perRunCredits: 2,
      creditBudget: 20,
      availableCredits: 16,
      spentCredits: 4,
      completedRuns: 2,
      currentPriceMinorUnits: 12900,
      previousPriceMinorUnits: 14900,
      stockAvailable: true,
      priceDirection: 'decrease',
      lastObservedAt: new Date(),
    });

    await EcommerceObservation.create([
      {
        monitorId: ecom._id,
        sequence: 1,
        taskId: new mongoose.Types.ObjectId(),
        region: 'United States',
        costCredits: 2,
        scheduledAt: new Date(Date.now() - 7200_000),
        completedAt: new Date(Date.now() - 7100_000),
        status: 'observed',
        currency: 'USD',
        currencyFractionDigits: 2,
        priceMinorUnits: 14900,
        stockAvailable: true,
      },
      {
        monitorId: ecom._id,
        sequence: 2,
        taskId: new mongoose.Types.ObjectId(),
        region: 'United States',
        costCredits: 2,
        scheduledAt: new Date(Date.now() - 3600_000),
        completedAt: new Date(Date.now() - 3500_000),
        status: 'observed',
        currency: 'USD',
        currencyFractionDigits: 2,
        priceMinorUnits: 12900,
        stockAvailable: true,
      },
    ]);

    const uptimeMon = await RegionalUptimeMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://shop.example.com/health',
      targetRegion: 'United States',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 20,
      perRunCredits: 1,
      creditBudget: 20,
      availableCredits: 18,
      spentCredits: 2,
      completedRuns: 1,
    });

    await RegionalUptimeRun.create({
      monitorId: uptimeMon._id,
      sequence: 1,
      taskId: new mongoose.Types.ObjectId(),
      region: 'United States',
      expectedStatusCode: 200,
      costCredits: 1,
      scheduledAt: new Date(Date.now() - 1800_000),
      completedAt: new Date(Date.now() - 1790_000),
      status: 'completed',
      httpStatus: 200,
      responseLatencyMs: 210,
      availabilitySuccess: true,
      nodeRegion: 'United States',
    });

    await SslCertificateMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://shop.example.com/',
      hostname: 'shop.example.com',
      targetRegion: 'United States',
      warningDays: 30,
      intervalMinutes: 1440,
      maxRuns: 5,
      perRunCredits: 1,
      creditBudget: 5,
      availableCredits: 4,
      spentCredits: 1,
      completedRuns: 1,
      lastCertificateStatus: 'valid',
      lastTrusted: true,
      lastDaysRemaining: 84,
      lastIssuer: 'DigiCert Inc',
      lastTlsProtocol: 'TLSv1.3',
    });

    // Ownership block for non-owner
    const intruderRes = await request(app)
      .post(`/api/intelligence/projects/${project._id}/exports`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ format: 'json' });
    expect(intruderRes.status).toBe(404);

    // JSON export includes serviceSpecificResults and real historicalTrends
    const jsonCreate = await request(app)
      .post(`/api/intelligence/projects/${project._id}/exports`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ format: 'json' });
    expect(jsonCreate.status).toBe(201);
    const jsonDl = await request(app)
      .get(`/api/intelligence/exports/${jsonCreate.body.export.exportId}/download`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(jsonDl.status).toBe(200);
    const parsedJson = JSON.parse(jsonDl.text);
    expect(parsedJson.serviceSpecificResults.regionalUptime.length).toBeGreaterThanOrEqual(1);
    expect(parsedJson.serviceSpecificResults.sslCertificates.length).toBeGreaterThanOrEqual(1);
    expect(parsedJson.serviceSpecificResults.ecommerce.length).toBeGreaterThanOrEqual(1);
    expect(parsedJson.historicalTrends.length).toBeGreaterThanOrEqual(1);
    expect(parsedJson.historicalTrends[0].points.length).toBe(2);
    expect(parsedJson.tenSectionReport.charts.some((c) => /Historical Price Trend/i.test(c.title))).toBe(true);

    // Unauthorized download blocked
    const dlForbidden = await request(app)
      .get(`/api/intelligence/exports/${jsonCreate.body.export.exportId}/download`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect(dlForbidden.status).toBe(403);

    // Markdown & PDF exports succeed with real stored service data
    const mdCreate = await request(app)
      .post(`/api/intelligence/projects/${project._id}/exports`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ format: 'markdown' });
    expect(mdCreate.status).toBe(201);
    const mdDl = await request(app)
      .get(`/api/intelligence/exports/${mdCreate.body.export.exportId}/download`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(mdDl.text).toContain('## 5b. Service-Specific Results');
    expect(mdDl.text).toContain('Router Pro X');
    expect(mdDl.text).toContain('DigiCert Inc');

    const pdfCreate = await request(app)
      .post(`/api/intelligence/projects/${project._id}/exports`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ format: 'pdf' });
    expect(pdfCreate.status).toBe(201);
    expect(pdfCreate.body.export.sizeBytes).toBeGreaterThan(500);
  });

  it('exports a Universal AI Agent multi-project session report and enforces session ownership', async () => {
    const p1 = await ResearchProject.create({
      clientId: owner._id,
      title: 'Store A Price Benchmark',
      objective: 'Analyze Store A pricing',
      startUrl: 'https://a.example.com/',
      canonicalStartUrl: 'https://a.example.com/',
      seedDomain: 'a.example.com',
      targetRegion: 'United States',
      maxCreditBudget: 50,
    });
    const session = await AgentSession.create({
      clientId: owner._id,
      projectId: null,
      importedProjectIds: [p1._id],
      title: 'Cross-Store Comparison Session',
      objective: 'Compare imported projects',
      messages: [
        { role: 'user', content: 'Compare my imported projects.' },
        { role: 'assistant', content: 'Store A offers the item at USD 129 with verified SSL.' },
      ],
    });

    const intruderExport = await request(app)
      .post(`/api/intelligence/agent/sessions/${session._id}/exports`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ format: 'markdown' });
    expect(intruderExport.status).toBe(404);

    const ownerMd = await request(app)
      .post(`/api/intelligence/agent/sessions/${session._id}/exports`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ format: 'markdown' });
    expect(ownerMd.status).toBe(201);
    const ownerMdDl = await request(app)
      .get(`/api/intelligence/exports/${ownerMd.body.export.exportId}/download`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(ownerMdDl.status).toBe(200);
    expect(ownerMdDl.text).toContain('Cross-Store Comparison Session');
    expect(ownerMdDl.text).toContain('USD 129');
  });
});
