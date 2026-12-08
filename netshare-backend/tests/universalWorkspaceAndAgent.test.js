import crypto from 'node:crypto';
import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import config from '../config/env.js';
import intelligenceRoutes from '../routes/intelligenceRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import generateToken from '../utils/generateToken.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import CollectionApproval from '../models/CollectionApproval.js';
import AgentSession from '../models/AgentSession.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import ExportArtifact from '../models/ExportArtifact.js';
import NodeDevice from '../models/NodeDevice.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { isAllocationEligible, matchesCountry } from '../services/taskAllocationService.js';
import { getGlobalAvailabilitySummary, getRegionAvailability } from '../services/regionAvailabilityService.js';
import { claimTaskOnNode } from '../services/allocationClaimService.js';
import { validateTarget } from '../services/targetValidationService.js';
import { validatePublicCollectionUrl } from '../services/intelligenceUrlService.js';
import { validatePublicDataFetchTarget } from '../services/publicDataFetchService.js';

describe('NetShare Universal AI Intelligence Workspace & Cross-Project Agent', () => {
  let app;
  let ownerA;
  let ownerB;
  let headersA;
  let headersB;
  let projA1;
  let projA2;
  let projB1;

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(config.mongoUri);
    }
    app = express();
    app.use(express.json());
    app.use('/api/intelligence', intelligenceRoutes);
    app.use(errorHandler);

    const suffix = crypto.randomBytes(4).toString('hex');
    ownerA = await User.create({
      name: 'Universal Client A',
      email: `univ-a-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    ownerB = await User.create({
      name: 'Universal Client B',
      email: `univ-b-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    await Wallet.create({ userId: ownerA._id, balance: 250, earnedCredits: 0, withdrawableCredits: 0 });
    await Wallet.create({ userId: ownerB._id, balance: 250, earnedCredits: 0, withdrawableCredits: 0 });

    headersA = { Authorization: `Bearer ${generateToken(ownerA)}` };
    headersB = { Authorization: `Bearer ${generateToken(ownerB)}` };

    projA1 = await ResearchProject.create({
      clientId: ownerA._id,
      title: 'CZone Laptop Market Audit',
      objective: 'Compare developer laptop pricing and warranty coverage under PKR 200,000',
      category: 'market_pricing',
      startUrl: 'https://czone.example.test/laptops',
      canonicalStartUrl: 'https://czone.example.test/laptops',
      seedDomain: 'czone.example.test',
      targetRegion: 'Pakistan',
      maxCreditBudget: 100,
      status: 'collecting',
      stats: { collectedPages: 2, evidenceItems: 2, discoveredLinks: 4, failedPages: 0, agentQueries: 1 },
      spentCredits: 16,
      lastActivityAt: new Date(Date.now() - 60000),
    });

    projA2 = await ResearchProject.create({
      clientId: ownerA._id,
      title: 'Telemart Competitor Benchmark',
      objective: 'Track laptop discounts, SLA warranty, and localization signals on Telemart',
      category: 'competitor_intelligence',
      startUrl: 'https://telemart.example.test/laptops',
      canonicalStartUrl: 'https://telemart.example.test/laptops',
      seedDomain: 'telemart.example.test',
      targetRegion: 'Pakistan',
      maxCreditBudget: 100,
      status: 'completed',
      stats: { collectedPages: 1, evidenceItems: 1, discoveredLinks: 2, failedPages: 0, agentQueries: 2 },
      spentCredits: 8,
      lastActivityAt: new Date(),
    });

    projB1 = await ResearchProject.create({
      clientId: ownerB._id,
      title: 'Tenant B Private Secret Research',
      objective: 'Confidential enterprise internal supplier audit',
      category: 'security_audit',
      startUrl: 'https://secret-b.example.test/',
      canonicalStartUrl: 'https://secret-b.example.test/',
      seedDomain: 'secret-b.example.test',
      targetRegion: 'United States',
      maxCreditBudget: 100,
      status: 'completed',
      stats: { collectedPages: 1, evidenceItems: 1, discoveredLinks: 0, failedPages: 0, agentQueries: 0 },
    });

    await CollectedDocument.create([
      {
        projectId: projA1._id,
        clientId: ownerA._id,
        sourceUrl: 'https://czone.example.test/laptops/thinkpad-e15',
        canonicalUrl: 'https://czone.example.test/laptops/thinkpad-e15',
        finalUrl: 'https://czone.example.test/laptops/thinkpad-e15',
        domain: 'czone.example.test',
        title: 'ThinkPad E15 Gen 4 - CZone',
        documentType: 'html',
        httpStatus: 200,
        plainText: 'ThinkPad E15 Gen 4 priced at PKR 185,000 with 16GB RAM and 1 year warranty.',
        wordCount: 15,
        chunks: [{ chunkIndex: 0, heading: 'Specs', text: 'ThinkPad E15 Gen 4 PKR 185,000 with 16GB RAM and 1 year official warranty.' }],
        extractedEntities: { prices: ['PKR 185,000'], companies: ['Lenovo'] },
      },
      {
        projectId: projA1._id,
        clientId: ownerA._id,
        sourceUrl: 'https://czone.example.test/laptops/probook-450',
        canonicalUrl: 'https://czone.example.test/laptops/probook-450',
        finalUrl: 'https://czone.example.test/laptops/probook-450',
        domain: 'czone.example.test',
        title: 'HP ProBook 450 G9 - CZone',
        documentType: 'html',
        httpStatus: 200,
        plainText: 'HP ProBook 450 G9 listed at PKR 195,000 with SSD upgrade options.',
        wordCount: 12,
        chunks: [{ chunkIndex: 0, heading: 'Specs', text: 'HP ProBook 450 G9 listed at PKR 195,000.' }],
        extractedEntities: { prices: ['PKR 195,000'], companies: ['HP'] },
      },
      {
        projectId: projA2._id,
        clientId: ownerA._id,
        sourceUrl: 'https://telemart.example.test/laptops/thinkpad-e15',
        canonicalUrl: 'https://telemart.example.test/laptops/thinkpad-e15',
        finalUrl: 'https://telemart.example.test/laptops/thinkpad-e15',
        domain: 'telemart.example.test',
        title: 'ThinkPad E15 Gen 4 - Telemart',
        documentType: 'html',
        httpStatus: 200,
        plainText: 'ThinkPad E15 Gen 4 discounted to PKR 179,000 with 2 year extended warranty.',
        wordCount: 13,
        chunks: [{ chunkIndex: 0, heading: 'Offer', text: 'ThinkPad E15 Gen 4 PKR 179,000 with 2 year extended warranty.' }],
        extractedEntities: { prices: ['PKR 179,000'], companies: ['Lenovo'] },
      },
      {
        projectId: projB1._id,
        clientId: ownerB._id,
        sourceUrl: 'https://secret-b.example.test/internal',
        canonicalUrl: 'https://secret-b.example.test/internal',
        finalUrl: 'https://secret-b.example.test/internal',
        domain: 'secret-b.example.test',
        title: 'CONFIDENTIAL TENANT B LEAK CHECK',
        documentType: 'html',
        httpStatus: 200,
        plainText: 'Tenant B secret token X998877 must never appear in Tenant A results.',
        wordCount: 11,
        chunks: [{ chunkIndex: 0, heading: 'Secret', text: 'Tenant B secret token X998877.' }],
      },
    ]);

    const mon = await EcommerceMonitor.create({
      clientId: ownerA._id,
      productName: 'ThinkPad E15 Tracker',
      productUrl: 'https://czone.example.test/laptops/thinkpad-e15',
      targetRegion: 'Pakistan',
      status: 'active',
      currency: 'PKR',
      currentPriceMinorUnits: 18500000,
      currencyFractionDigits: 2,
      priceFieldPath: 'offers.price',
      intervalMinutes: 60,
      maxRuns: 10,
      perRunCredits: 5,
      creditBudget: 50,
      availableCredits: 50,
    });
    expect(mon._id).toBeTruthy();

    await ExportArtifact.create({
      exportId: crypto.randomBytes(16).toString('hex'),
      projectId: projA1._id,
      clientId: ownerA._id,
      format: 'pdf',
      filename: 'czone-report.pdf',
      contentType: 'application/pdf',
      sizeBytes: 2048,
      sha256: crypto.createHash('sha256').update('czone').digest('hex'),
      storageKey: `exports/czone-${suffix}.pdf`,
      storageProvider: 'local_ephemeral',
    });

    // Completed Performance, Accessibility & Localization tasks for Tenant A + 1 for Tenant B
    const [perfTaskA, a11yTaskA, l10nTaskA, perfTaskB] = await TestingTask.create([
      {
        clientId: ownerA._id,
        intelligenceProjectId: projA1._id,
        targetUrl: 'https://czone.example.test/laptops',
        serviceType: 'performance_testing',
        targetRegion: 'Pakistan',
        executionLimit: 1,
        status: 'settled',
        estimatedCost: 5,
      },
      {
        clientId: ownerA._id,
        intelligenceProjectId: projA1._id,
        targetUrl: 'https://czone.example.test/laptops',
        serviceType: 'accessibility_testing',
        targetRegion: 'Pakistan',
        executionLimit: 1,
        status: 'completed',
        estimatedCost: 5,
      },
      {
        clientId: ownerA._id,
        intelligenceProjectId: projA2._id,
        targetUrl: 'https://telemart.example.test/laptops',
        serviceType: 'localization_testing',
        targetRegion: 'Pakistan',
        executionLimit: 1,
        status: 'completed',
        estimatedCost: 5,
      },
      {
        clientId: ownerB._id,
        intelligenceProjectId: projB1._id,
        targetUrl: 'https://secret-b.example.test/',
        serviceType: 'performance_testing',
        targetRegion: 'United States',
        executionLimit: 1,
        status: 'settled',
        estimatedCost: 5,
      },
    ]);

    const dummyNodeId = new mongoose.Types.ObjectId();
    const dummyNodeUserId = new mongoose.Types.ObjectId();
    await TaskResult.create([
      {
        taskId: perfTaskA._id,
        clientId: ownerA._id,
        nodeId: dummyNodeId,
        nodeUserId: dummyNodeUserId,
        serviceType: 'performance_testing',
        targetUrl: 'https://czone.example.test/laptops',
        observedExitCountry: 'Pakistan',
        executionSuccess: true,
        statusCode: 200,
        latencyMs: 312,
        resultData: {
          executions: [{
            statusCode: 200,
            latencyMs: 312,
            serviceEvidence: {
              averageLatencyMs: 312,
              p95LatencyMs: 420,
              averageTtfbMs: 145,
              throughputBytesPerSec: 120000,
              successRate: 100,
            },
          }],
        },
        executedAt: new Date(),
      },
      {
        taskId: a11yTaskA._id,
        clientId: ownerA._id,
        nodeId: dummyNodeId,
        nodeUserId: dummyNodeUserId,
        serviceType: 'accessibility_testing',
        targetUrl: 'https://czone.example.test/laptops',
        observedExitCountry: 'Pakistan',
        executionSuccess: true,
        statusCode: 200,
        resultData: {
          executions: [{
            statusCode: 200,
            serviceEvidence: {
              issues: ['Missing image alt attributes', 'Input without label'],
              imagesMissingAlt: 3,
              unlabeledFormFields: 1,
              hasLangAttribute: true,
              hasMainLandmark: true,
              hasViewportMeta: true,
            },
          }],
        },
        executedAt: new Date(),
      },
      {
        taskId: l10nTaskA._id,
        clientId: ownerA._id,
        nodeId: dummyNodeId,
        nodeUserId: dummyNodeUserId,
        serviceType: 'localization_testing',
        targetUrl: 'https://telemart.example.test/laptops',
        observedExitCountry: 'Pakistan',
        executionSuccess: true,
        statusCode: 200,
        resultData: {
          executions: [{
            statusCode: 200,
            serviceEvidence: {
              htmlLanguages: ['en-PK'],
              contentLanguages: ['en'],
              hreflangCount: 2,
              textDirection: 'ltr',
              localeMatch: true,
            },
          }],
        },
        executedAt: new Date(),
      },
      {
        taskId: perfTaskB._id,
        clientId: ownerB._id,
        nodeId: dummyNodeId,
        nodeUserId: dummyNodeUserId,
        serviceType: 'performance_testing',
        targetUrl: 'https://secret-b.example.test/',
        executionSuccess: true,
        statusCode: 200,
        latencyMs: 99,
        resultData: {
          executions: [{
            statusCode: 200,
            latencyMs: 99,
            serviceEvidence: { averageLatencyMs: 99, p95LatencyMs: 120, averageTtfbMs: 40, successRate: 100 },
          }],
        },
        executedAt: new Date(),
      },
    ]);
  }, 30000);

  afterAll(async () => {
    const uids = [ownerA?._id, ownerB?._id].filter(Boolean);
    const pids = [projA1?._id, projA2?._id, projB1?._id].filter(Boolean);
    await Promise.all([
      CollectedDocument.deleteMany({ clientId: { $in: uids } }),
      CrawlFrontierItem.deleteMany({ projectId: { $in: pids } }),
      CollectionApproval.deleteMany({ clientId: { $in: uids } }),
      AgentSession.deleteMany({ clientId: { $in: uids } }),
      TaskResult.deleteMany({ clientId: { $in: uids } }),
      TestingTask.deleteMany({ clientId: { $in: uids } }),
      EcommerceMonitor.deleteMany({ clientId: { $in: uids } }),
      ExportArtifact.deleteMany({ clientId: { $in: uids } }),
      ResearchProject.deleteMany({ clientId: { $in: uids } }),
      Wallet.deleteMany({ userId: { $in: uids } }),
      User.deleteMany({ _id: { $in: uids } }),
    ]).catch(() => {});
  });

  it('1. enriches Projects Dashboard cards accurately and supports category filter, rename & sorting', async () => {
    const res = await request(app).get('/api/intelligence/projects').set(headersA);
    expect(res.status).toBe(200);
    expect(res.body.projects).toHaveLength(2);
    // Tenant B project never appears
    expect(res.body.projects.map(p => String(p._id))).not.toContain(String(projB1._id));

    const czoneCard = res.body.projects.find(p => String(p._id) === String(projA1._id));
    expect(['Analyzing', 'Collecting']).toContain(czoneCard.displayStatus);
    expect(czoneCard.collectedDocumentsCount).toBe(2);
    expect(czoneCard.evidenceCount).toBe(4);
    expect(czoneCard.availableReportsCount).toBe(1);
    expect(czoneCard.servicesUsed).toEqual(expect.arrayContaining(['public_data_fetch', 'performance_testing', 'accessibility_testing']));
    expect(czoneCard.keyFindingsSummary).toContain('2 collected source(s)');
    expect(czoneCard.lastActivityAt).toBeTruthy();

    // Filter by category
    const catRes = await request(app).get('/api/intelligence/projects?category=competitor_intelligence').set(headersA);
    expect(catRes.status).toBe(200);
    expect(catRes.body.projects).toHaveLength(1);
    expect(catRes.body.projects[0]._id).toBe(String(projA2._id));

    // Rename + change category via PATCH
    const patchRes = await request(app)
      .patch(`/api/intelligence/projects/${projA1._id}`)
      .set(headersA)
      .send({ title: 'Renamed CZone Pricing Study', category: 'competitor_intelligence' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.project.title).toBe('Renamed CZone Pricing Study');
    expect(patchRes.body.project.category).toBe('competitor_intelligence');

    // Cross-tenant PATCH must 404
    const crossPatch = await request(app)
      .patch(`/api/intelligence/projects/${projB1._id}`)
      .set(headersA)
      .send({ title: 'Hijack' });
    expect(crossPatch.status).toBe(404);
  });

  it('2. creates global Universal AI sessions, suggests matching projects, imports single/multiple projects and answers cross-project questions', async () => {
    // Suggest matching projects
    const sugRes = await request(app)
      .post('/api/intelligence/agent/suggest-projects')
      .set(headersA)
      .send({ objective: 'Compare laptop pricing and warranty coverage' });
    expect(sugRes.status).toBe(200);
    expect(sugRes.body.matches.length).toBeGreaterThanOrEqual(1);
    expect(sugRes.body.matches.map(m => m._id)).not.toContain(String(projB1._id));

    // Create global session with both projects imported
    const sessRes = await request(app)
      .post('/api/intelligence/agent/sessions')
      .set(headersA)
      .send({
        title: 'Pakistan Laptop Cross-Vendor Comparison',
        importedProjectIds: [String(projA1._id), String(projA2._id)],
      });
    expect(sessRes.status).toBe(201);
    expect(sessRes.body.session.scope).toBe('global');
    expect(sessRes.body.session.importedProjectIds).toHaveLength(2);
    const sessionId = sessRes.body.session._id;

    // Ask Universal Agent a cross-project question (Category B only -> 0 credits charged!)
    const walletBefore = await Wallet.findOne({ userId: ownerA._id }).lean();
    const askRes = await request(app)
      .post('/api/intelligence/agent/ask')
      .set(headersA)
      .send({
        sessionId,
        question: 'Compare ThinkPad E15 prices across our imported projects',
        importedProjectIds: [String(projA1._id), String(projA2._id)],
      });
    expect(askRes.status).toBe(200);
    expect(askRes.body.reply.content).toContain('Executive Summary');
    expect(askRes.body.reply.citations.length).toBeGreaterThanOrEqual(2);
    expect(askRes.body.reply.toolCalls.map(t => t.toolName)).toContain('SearchImportedProjects');
    expect(askRes.body.reply.toolCalls.map(t => t.toolName)).toContain('CompareProjects');
    expect(askRes.body.reply.content).not.toContain('X998877');
    const walletAfter = await Wallet.findOne({ userId: ownerA._id }).lean();
    expect(walletAfter.balance).toBe(walletBefore.balance);

    // Retrieve session detail & verify imported projects metadata
    const detailRes = await request(app).get(`/api/intelligence/agent/sessions/${sessionId}`).set(headersA);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.importedProjects).toHaveLength(2);
  });

  it('3. exposes GetTechnicalServiceResults (Cat B, tenant-isolated) and RunServiceAudit (Cat A approval gate) across Performance/Accessibility/Localization', async () => {
    const askTech = await request(app)
      .post('/api/intelligence/agent/ask')
      .set(headersA)
      .send({
        question: 'Show my performance, accessibility, and localization test findings.',
      });
    expect(askTech.status).toBe(200);
    expect(askTech.body.reply.toolCalls.map(t => t.toolName)).toContain('GetTechnicalServiceResults');
    expect(askTech.body.reply.content).toContain('312ms');
    expect(askTech.body.reply.content).toMatch(/missing alt:\s*3|Missing image alt/i);
    expect(askTech.body.reply.content).toContain('en-PK');
    // Tenant B latency (99ms / secret-b.example.test) must NOT appear
    expect(askTech.body.reply.content).not.toContain('secret-b.example.test');

    // RunServiceAudit requires approval (Cat A) when triggered on a project
    const auditAsk = await request(app)
      .post('/api/intelligence/agent/ask')
      .set(headersA)
      .send({
        importedProjectIds: [String(projA1._id)],
        question: 'Run accessibility audit on https://example.com/laptops',
      });
    expect(auditAsk.status).toBe(200);
    expect(auditAsk.body.reply.toolCalls.find(t => t.toolName === 'RunServiceAudit')).toEqual(expect.objectContaining({
      toolName: 'RunServiceAudit',
      status: 'awaiting_approval',
    }));
    expect(auditAsk.body.pendingApproval).toBeTruthy();
    expect(auditAsk.body.pendingApproval.actionType).toBe('service_audit');
    expect(auditAsk.body.pendingApproval.status).toBe('pending');
  });

  it('4. enforces strict tenant isolation across universal sessions and imported projects', async () => {
    // Tenant A tries to import Tenant B's project -> 404
    const crossImport = await request(app)
      .post('/api/intelligence/agent/sessions')
      .set(headersA)
      .send({ importedProjectIds: [String(projB1._id)] });
    expect(crossImport.status).toBe(404);

    // Tenant A session cannot be read, renamed, or asked by Tenant B
    const ownSess = await request(app)
      .post('/api/intelligence/agent/sessions')
      .set(headersA)
      .send({ title: 'Tenant A Private Thread' });
    const sid = ownSess.body.session._id;

    const getB = await request(app).get(`/api/intelligence/agent/sessions/${sid}`).set(headersB);
    expect(getB.status).toBe(404);
    const patchB = await request(app).patch(`/api/intelligence/agent/sessions/${sid}`).set(headersB).send({ title: 'Stolen' });
    expect(patchB.status).toBe(404);
    const askB = await request(app).post('/api/intelligence/agent/ask').set(headersB).send({ sessionId: sid, question: 'Hi' });
    expect(askB.status).toBe(404);
  });

  it('5. handles long conversation histories without errors (compaction + persistence)', async () => {
    const sessRes = await request(app)
      .post('/api/intelligence/agent/sessions')
      .set(headersA)
      .send({ title: 'Long Multi-Turn Thread', importedProjectIds: [String(projA1._id)] });
    const sid = sessRes.body.session._id;

    // Seed 14 prior turns so compaction runs when turn 15 arrives
    const seedMsgs = [];
    for (let i = 0; i < 14; i++) {
      seedMsgs.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `Historical research turn ${i + 1}` });
    }
    await AgentSession.updateOne({ _id: sid }, { $set: { messages: seedMsgs } });

    const turnRes = await request(app)
      .post('/api/intelligence/agent/ask')
      .set(headersA)
      .send({ sessionId: sid, question: 'What is the ThinkPad E15 price and warranty?' });
    expect(turnRes.status).toBe(200);
    expect(turnRes.body.session.messages.length).toBe(16);
    expect(turnRes.body.reply.content).toContain('185,000');

    // Archive/delete thread cleans it from active sidebar list
    const delRes = await request(app).delete(`/api/intelligence/agent/sessions/${sid}`).set(headersA);
    expect(delRes.status).toBe(200);
    const listRes = await request(app).get('/api/intelligence/agent/sessions').set(headersA);
    expect(listRes.body.sessions.map(s => String(s._id))).not.toContain(String(sid));
  });

  it('6. allows exact localhost/127.0.0.1 targets ONLY when non-production allowLocalhostTesting is enabled', async () => {
    const prevEnv = process.env.ALLOW_LOCALHOST_TESTING;
    try {
      // Disabled by default in test/prod
      delete process.env.ALLOW_LOCALHOST_TESTING;
      const deniedDefault = await validateTarget('http://localhost:3000/test');
      expect(deniedDefault.valid).toBe(false);

      // Explicitly enabled in dev mode
      process.env.ALLOW_LOCALHOST_TESTING = 'true';
      const localHttp = await validateTarget('http://localhost:3000/test');
      expect(localHttp.valid).toBe(true);
      expect(localHttp.resolvedIp).toBe('127.0.0.1');

      const colCheck = await validatePublicCollectionUrl('http://127.0.0.1:8080/sample', { allowHttp: false });
      expect(colCheck.valid).toBe(true);

      const pfCheck = await validatePublicDataFetchTarget('http://localhost:5050/feed.json');
      expect(pfCheck.hostname).toBe('localhost');

      // Metadata and RFC1918 LAN IPs MUST remain strictly blocked even when localhost testing is enabled
      const metaCheck = await validateTarget('http://169.254.169.254/latest/meta-data/');
      expect(metaCheck.valid).toBe(false);
      const lanCheck = await validateTarget('http://192.168.1.1/');
      expect(lanCheck.valid).toBe(false);
    } finally {
      if (prevEnv === undefined) delete process.env.ALLOW_LOCALHOST_TESTING;
      else process.env.ALLOW_LOCALHOST_TESTING = prevEnv;
    }
  });

  it('7. allows local_loopback / ADB-reverse nodes as eligible ONLY in non-production ALLOW_LOCALHOST_TESTING=true mode', async () => {
    const prevAllow = process.env.ALLOW_LOCALHOST_TESTING;
    const prevNodeEnv = process.env.NODE_ENV;
    let nodeDoc = null;
    let mockSock = null;
    let taskDoc = null;

    try {
      nodeDoc = await NodeDevice.create({
        userId: ownerA._id,
        deviceName: `dev_local_${Date.now()}`,
        deviceId: `dev_local_${Date.now()}`,
        region: 'UNKNOWN',
        countryCode: 'UNKNOWN',
        countryName: 'Unknown',
        status: 'active',
        bandwidthLimitMB: 2048,
        usedBandwidthMB: 0,
        maxConcurrentTasks: 2,
        currentActiveTasks: 0,
        healthScore: 1,
        lastSeenAt: new Date(),
      });

      mockSock = {
        id: `sock_dev_local_${Date.now()}`,
        user: ownerA,
        node: nodeDoc,
        handshake: { address: '127.0.0.1', headers: {} },
        conn: { remoteAddress: '127.0.0.1' },
        join: () => {},
        emit: () => {},
        disconnect: () => {},
      };
      await connectNode(mockSock, nodeDoc);
      const loopbackNode = await NodeDevice.findById(nodeDoc._id).lean();
      expect(loopbackNode.egressDetectionMethod).toBe('local_loopback');
      expect(loopbackNode.egressVerified).toBe(false);

      // Ensure ownerA can participate for availability check
      await User.findByIdAndUpdate(ownerA._id, { $set: { role: 'both', isVerified: true, status: 'active' } });

      // 1. Default (ALLOW_LOCALHOST_TESTING unset): strictly ineligible
      delete process.env.ALLOW_LOCALHOST_TESTING;
      expect(matchesCountry(loopbackNode, 'Pakistan')).toBe(false);
      expect(isAllocationEligible(loopbackNode, 'Pakistan', Date.now())).toBe(false);

      // 2. Production fail-closed even if ALLOW_LOCALHOST_TESTING=true
      process.env.NODE_ENV = 'production';
      process.env.ALLOW_LOCALHOST_TESTING = 'true';
      expect(isAllocationEligible(loopbackNode, 'Pakistan', Date.now())).toBe(false);

      // 3. Non-production with ALLOW_LOCALHOST_TESTING=true: eligible and claimable
      process.env.NODE_ENV = 'development';
      process.env.ALLOW_LOCALHOST_TESTING = 'true';
      expect(matchesCountry(loopbackNode, 'Pakistan')).toBe(true);
      expect(isAllocationEligible(loopbackNode, 'Pakistan', Date.now())).toBe(true);

      // External VPN stays ineligible even in dev localhost mode
      expect(isAllocationEligible({ ...loopbackNode, externalVpnDetected: true }, 'Pakistan', Date.now())).toBe(false);

      const avail = await getRegionAvailability([]);
      expect(avail.some((c) => c.countryCode === 'PK' && c.available && c.eligibleNodes >= 1)).toBe(true);
      const summary = await getGlobalAvailabilitySummary();
      expect(summary.totalEligibleNodes).toBeGreaterThanOrEqual(1);
      expect(summary.devLocalhostTestingActive).toBe(true);

      taskDoc = await TestingTask.create({
        clientId: ownerB._id,
        targetUrl: 'http://localhost:5173/',
        method: 'GET',
        serviceType: 'performance_testing',
        targetRegion: 'Pakistan',
        executionLimit: 1,
        status: 'pending',
        estimatedCost: 8,
      });
      const claimed = await claimTaskOnNode(taskDoc._id, nodeDoc._id, 'Pakistan');
      expect(claimed).not.toBeNull();
      expect(String(claimed.node._id)).toBe(String(nodeDoc._id));
    } finally {
      if (prevAllow === undefined) delete process.env.ALLOW_LOCALHOST_TESTING;
      else process.env.ALLOW_LOCALHOST_TESTING = prevAllow;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (mockSock) await disconnectNode(mockSock, 'dev_local_cleanup');
      if (taskDoc) await TestingTask.deleteOne({ _id: taskDoc._id });
      if (nodeDoc) await NodeDevice.deleteOne({ _id: nodeDoc._id });
      await User.findByIdAndUpdate(ownerA._id, { $set: { role: 'platform_client' } });
    }
  });
});
