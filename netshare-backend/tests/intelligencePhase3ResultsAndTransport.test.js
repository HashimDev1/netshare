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
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import ResearchProject from '../models/ResearchProject.js';
import CollectedDocument from '../models/CollectedDocument.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import { generateClientServiceInsight } from '../services/serviceInsightService.js';

const buildTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/intelligence', intelligenceRoutes);
  app.use(errorHandler);
  return app;
};

describe('NetShare Phase 3 — Service Results, Save-to-Project, Caveats & 16 KiB WebRTC Chunking', () => {
  let owner;
  let otherUser;
  let ownerHeaders;
  let otherHeaders;
  let app;

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    app = buildTestApp();
    const suffix = `p3-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    owner = await User.create({
      name: 'Phase 3 Owner',
      email: `phase3-owner-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    otherUser = await User.create({
      name: 'Phase 3 Other',
      email: `phase3-other-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    await Wallet.create({ userId: owner._id, balance: 500 });
    ownerHeaders = { Authorization: `Bearer ${generateToken(owner)}` };
    otherHeaders = { Authorization: `Bearer ${generateToken(otherUser)}` };
  }, 30000);

  afterAll(async () => {
    const ids = [owner?._id, otherUser?._id].filter(Boolean);
    if (ids.length) {
      await Promise.all([
        CollectedDocument.deleteMany({ clientId: { $in: ids } }),
        ResearchProject.deleteMany({ clientId: { $in: ids } }),
        TaskResult.deleteMany({ clientId: { $in: ids } }),
        TestingTask.deleteMany({ clientId: { $in: ids } }),
        ContentChangeRun.deleteMany({}),
        ContentChangeMonitor.deleteMany({ clientId: { $in: ids } }),
        RegionalUptimeRun.deleteMany({}),
        RegionalUptimeMonitor.deleteMany({ clientId: { $in: ids } }),
        SslCertificateMonitor.deleteMany({ clientId: { $in: ids } }),
        Wallet.deleteMany({ userId: { $in: ids } }),
        User.deleteMany({ _id: { $in: ids } }),
      ]);
    }
    await mongoose.disconnect();
  });

  it('saves a completed PUBLIC_DATA_FETCH task result into a ResearchProject with extracted evidence and enforces ownership', async () => {
    const task = await TestingTask.create({
      clientId: owner._id,
      targetUrl: 'https://example.com/pricing',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 4,
      status: 'completed',
    });
    await TaskResult.create({
      taskId: task._id,
      nodeId: new mongoose.Types.ObjectId(),
      clientId: owner._id,
      nodeUserId: owner._id,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetUrl: 'https://example.com/pricing',
      success: true,
      statusCode: 200,
      latencyMs: 180,
      observedExitCountry: 'Pakistan',
      publicFetch: {
        finalUrl: 'https://example.com/pricing',
        httpStatus: 200,
        contentType: 'text/html; charset=utf-8',
        responseSizeBytes: 512,
        content: '<html><head><title>Pricing</title></head><body><h1>Plans</h1><p>Starter plan is USD 29 per month.</p></body></html>',
        executedAt: new Date(),
      },
    });

    const denied = await request(app)
      .post('/api/intelligence/projects/from-result')
      .set(otherHeaders)
      .send({ serviceType: 'PUBLIC_DATA_FETCH', targetId: String(task._id) });
    expect(denied.status).toBe(404);

    const saved = await request(app)
      .post('/api/intelligence/projects/from-result')
      .set(ownerHeaders)
      .send({ serviceType: 'PUBLIC_DATA_FETCH', targetId: String(task._id) });
    expect(saved.status).toBe(201);
    expect(saved.body.project._id).toBeTruthy();
    expect(saved.body.agentImportUrl).toContain(String(saved.body.project._id));

    const docs = await CollectedDocument.find({ projectId: saved.body.project._id, clientId: owner._id }).lean();
    expect(docs).toHaveLength(1);
    expect(docs[0].plainText).toContain('Starter plan is USD 29');
  });

  it('distinguishes baseline created vs no changes, node vs target failure, and SSL security scope caveat', async () => {
    const cmMon = await ContentChangeMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://example.com/terms',
      targetRegion: 'Pakistan',
      intervalMinutes: 60,
      maxRuns: 5,
      perRunCredits: 2,
      creditBudget: 10,
      availableCredits: 8,
      spentCredits: 2,
      completedRuns: 1,
      baselineContentHash: 'b'.repeat(64),
      baselineContentPreview: 'Terms v1',
      lastContentPreview: 'Terms v1',
      changeStatus: 'no_change',
      totalChanges: 0,
      status: 'active',
    });
    const cmInsight = await generateClientServiceInsight({
      clientId: owner._id,
      serviceType: 'CONTENT_CHANGE_MONITOR',
      targetId: cmMon._id,
    });
    expect(cmInsight.summary).toMatch(/Baseline created/i);
    expect(cmInsight.summary).not.toMatch(/No changes currently detected/i);

    const upMon = await RegionalUptimeMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://example.com/health',
      targetRegion: 'Pakistan',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 5,
      completedRuns: 1,
      failedRuns: 1,
      perRunCredits: 2,
      creditBudget: 10,
      availableCredits: 6,
      spentCredits: 4,
      status: 'active',
    });
    await RegionalUptimeRun.create([
      {
        monitorId: upMon._id,
        sequence: 1,
        taskId: new mongoose.Types.ObjectId(),
        region: 'Pakistan',
        expectedStatusCode: 200,
        costCredits: 2,
        scheduledAt: new Date(Date.now() - 10000),
        completedAt: new Date(Date.now() - 8000),
        status: 'failed',
        availabilitySuccess: false,
        errorReason: 'WebRTC node went offline',
      },
      {
        monitorId: upMon._id,
        sequence: 2,
        taskId: new mongoose.Types.ObjectId(),
        region: 'Pakistan',
        expectedStatusCode: 200,
        costCredits: 2,
        scheduledAt: new Date(),
        completedAt: new Date(),
        status: 'completed',
        httpStatus: 503,
        availabilitySuccess: false,
        errorReason: 'Origin returned HTTP 503',
      },
    ]);
    const upInsight = await generateClientServiceInsight({
      clientId: owner._id,
      serviceType: 'REGIONAL_UPTIME_MONITOR',
      targetId: upMon._id,
    });
    expect(upInsight.observedFacts.join(' ')).toContain('Node / transport connection failures: 1');
    expect(upInsight.observedFacts.join(' ')).toContain('Target website availability failures: 1');

    const sslMon = await SslCertificateMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://example.com',
      hostname: 'example.com',
      targetRegion: 'Pakistan',
      warningDays: 30,
      intervalMinutes: 60,
      maxRuns: 5,
      perRunCredits: 2,
      creditBudget: 10,
      availableCredits: 8,
      spentCredits: 2,
      lastCertificateStatus: 'valid',
      lastTrusted: true,
      lastDaysRemaining: 60,
      lastIssuer: 'DigiCert',
      status: 'active',
    });
    const sslInsight = await generateClientServiceInsight({
      clientId: owner._id,
      serviceType: 'SSL_CERTIFICATE_MONITOR',
      targetId: sslMon._id,
    });
    expect(sslInsight.interpretations.join(' ')).toMatch(/does not mean the website is completely secure/i);
  });

  it('keeps WebRTC DataChannel chunk frames strictly under 16 KiB while supporting bounded >16 KiB payloads', async () => {
    const fs = await import('node:fs/promises');
    const src = await fs.readFile(new URL('../services/webrtcPeerService.js', import.meta.url), 'utf8');
    expect(src).toMatch(/WEBRTC_CHUNK_SIZE_CHARS\s*=\s*12\s*\*\s*1024/);
    expect(src).toMatch(/MAX_WEBRTC_CHUNKS\s*=\s*256/);
    expect(src).toMatch(/data\.length\s*>\s*16\s*\*\s*1024/);

    const dartSrc = await fs.readFile(new URL('../../Netshare/netshare_node_app/lib/services/android_webrtc_service.dart', import.meta.url), 'utf8');
    expect(dartSrc).toMatch(/maxChunkChars\s*=\s*12\s*\*\s*1024/);
    expect(dartSrc).toMatch(/maxChunks\s*=\s*256/);
    expect(dartSrc).toMatch(/message\.type == 'chunk'/);
  });
});
