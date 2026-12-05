import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import config from '../config/env.js';
import intelligenceRoutes from '../routes/intelligenceRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import generateToken from '../utils/generateToken.js';
import User from '../models/User.js';
import ResearchProject from '../models/ResearchProject.js';
import CollectedDocument from '../models/CollectedDocument.js';
import CollectionApproval from '../models/CollectionApproval.js';
import Notification from '../models/Notification.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import ExportArtifact from '../models/ExportArtifact.js';
import {
  LocalPrivateObjectStore,
  configureIntelligenceObjectStore,
} from '../services/storageAdapterService.js';
import { generateProjectExport, readExportArtifactBytes } from '../services/intelligenceExportService.js';

const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');

const app = express();
app.use(express.json());
app.use('/api/intelligence', intelligenceRoutes);
app.use(errorHandler);

describe('Phase 5: 12-Section Reports, Client Alerts & Investigation Scheduling', () => {
  let owner;
  let other;
  let ownerToken;
  let otherToken;
  let project;
  let tempDir;

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ns-phase5-'));
    configureIntelligenceObjectStore(new LocalPrivateObjectStore(tempDir));

    const suffix = `p5-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    [owner, other] = await User.create([
      { name: 'Phase5 Owner', email: `p5_owner_${suffix}@test.io`, password: 'fixture', role: 'platform_client', isVerified: true, status: 'active' },
      { name: 'Phase5 Other', email: `p5_other_${suffix}@test.io`, password: 'fixture', role: 'platform_client', isVerified: true, status: 'active' },
    ]);
    ownerToken = generateToken(owner._id);
    otherToken = generateToken(other._id);

    project = await ResearchProject.create({
      clientId: owner._id,
      title: 'Phase 5 Client Intelligence Study',
      objective: 'Compare product pricing and historical availability across regional stores.',
      startUrl: 'https://store.example.com',
      canonicalStartUrl: 'https://store.example.com/',
      seedDomain: 'store.example.com',
      targetRegion: 'Pakistan',
      maxCreditBudget: 250,
      spentCredits: 12,
    });

    await CollectedDocument.create([
      {
        projectId: project._id,
        clientId: owner._id,
        sourceUrl: 'https://store.example.com/item-1',
        canonicalUrl: 'https://store.example.com/item-1',
        finalUrl: 'https://store.example.com/item-1',
        domain: 'store.example.com',
        documentType: 'html',
        contentType: 'text/html',
        httpStatus: 200,
        responseSizeBytes: 600,
        contentSha256: sha('v1-item'),
        title: 'Store Item v1',
        plainText: 'Store Item costs PKR 5,000',
        wordCount: 5,
        observedExitCountry: 'Pakistan',
        executedAt: new Date(Date.now() - 3600 * 1000),
      },
      {
        projectId: project._id,
        clientId: owner._id,
        sourceUrl: 'https://store.example.com/item-1',
        canonicalUrl: 'https://store.example.com/item-1/',
        finalUrl: 'https://store.example.com/item-1',
        domain: 'store.example.com',
        documentType: 'html',
        contentType: 'text/html',
        httpStatus: 200,
        responseSizeBytes: 640,
        contentSha256: sha('v2-item'),
        title: 'Store Item v2',
        plainText: 'Store Item discounted 15% to PKR 4,250',
        wordCount: 7,
        observedExitCountry: 'Pakistan',
        executedAt: new Date(),
      },
    ]);
  });

  afterAll(async () => {
    if (owner?._id) {
      await Promise.all([
        CollectedDocument.deleteMany({ projectId: project?._id }),
        ExportArtifact.deleteMany({ projectId: project?._id }),
        CollectionApproval.deleteMany({ clientId: owner._id }),
        Notification.deleteMany({ userId: owner._id }),
        SslCertificateMonitor.deleteMany({ clientId: owner._id }),
        RegionalUptimeMonitor.deleteMany({ clientId: owner._id }),
        ContentChangeMonitor.deleteMany({ clientId: owner._id }),
        EcommerceMonitor.deleteMany({ clientId: owner._id }),
        ResearchProject.deleteMany({ clientId: owner._id }),
        User.deleteMany({ _id: { $in: [owner._id, other?._id].filter(Boolean) } }),
      ]);
    }
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    await mongoose.disconnect();
  });

  it('generates 12-section reports with historical deltas & opportunities across JSON, HTML, Markdown, PDF, and TXT', async () => {
    for (const format of ['json', 'html', 'markdown', 'pdf', 'txt']) {
      const artifact = await generateProjectExport({
        projectId: project._id,
        clientId: owner._id,
        format,
        includeAiAnalysis: true,
      });
      const { bytes } = await readExportArtifactBytes({ exportId: artifact.exportId, userId: owner._id });
      const text = bytes.toString('utf8');

      if (format === 'json') {
        const parsed = JSON.parse(text);
        expect(parsed.tenSectionReport).toBeTruthy();
        expect(parsed.twelveSectionReport).toMatchObject({
          investigationObjective: project.objective,
          recommendations: expect.any(Array),
          evidenceReferences: expect.any(Array),
          limitations: expect.any(Array),
          collectionTimestamps: expect.any(Array),
        });
        expect(parsed.twelveSectionReport.methodology.analysisNodeCreditsCharged).toBe(0);
        expect(parsed.twelveSectionReport.comparisons.historicalChanges).toHaveLength(1);
        expect(parsed.twelveSectionReport.risksAndOpportunities).toBeTruthy();
      } else if (format === 'pdf') {
        expect(bytes.slice(0, 5).toString('ascii')).toBe('%PDF-');
        expect(bytes.length).toBeGreaterThan(1500);
      } else if (format === 'html') {
        expect(text).toContain('1. Executive Summary');
        expect(text).toContain('10. Collection Timestamps');
        expect(text).toContain('11. Opportunities &amp; Historical Comparisons');
        expect(text).toContain('12. Verified Observations &amp; Methodology Verification');
      } else if (format === 'markdown') {
        expect(text).toContain('## 1. Executive Summary');
        expect(text).toContain('## 10. Collection Timestamps');
        expect(text).toContain('## 11. Opportunities & Historical Comparisons');
        expect(text).toContain('## 12. Verified Observations & Analysis Summary');
      } else if (format === 'txt') {
        expect(text).toContain('11. OPPORTUNITIES & HISTORICAL CHANGES:');
        expect(text).toContain('12. VERIFIED OBSERVATIONS:');
      }
    }
  });

  it('validates and updates investigation schedule & budget cap strictly for project owner', async () => {
    const tooShort = await request(app)
      .patch(`/api/intelligence/projects/${project._id}/schedule`)
      .auth(ownerToken, { type: 'bearer' })
      .send({ collectionFrequencyMinutes: 5 });
    expect(tooShort.status).toBe(400);

    const forbidden = await request(app)
      .patch(`/api/intelligence/projects/${project._id}/schedule`)
      .auth(otherToken, { type: 'bearer' })
      .send({ collectionFrequencyMinutes: 60 });
    expect(forbidden.status).toBe(404);

    const updated = await request(app)
      .patch(`/api/intelligence/projects/${project._id}/schedule`)
      .auth(ownerToken, { type: 'bearer' })
      .send({ collectionFrequencyMinutes: 120, maxCreditBudget: 400 });
    expect(updated.status).toBe(200);
    expect(updated.body.project.collectionFrequencyMinutes).toBe(120);
    expect(updated.body.project.maxCreditBudget).toBe(400);
    expect(updated.body.project.nextScheduledRunAt).toBeTruthy();

    const paused = await request(app)
      .patch(`/api/intelligence/projects/${project._id}/schedule`)
      .auth(ownerToken, { type: 'bearer' })
      .send({ collectionFrequencyMinutes: null });
    expect(paused.status).toBe(200);
    expect(paused.body.project.collectionFrequencyMinutes).toBeNull();
  });

  it('aggregates client-owned alerts across monitors, approvals, and unread notifications safely', async () => {
    await Notification.create({
      userId: owner._id,
      eventKey: `ssl-expiring-${owner._id}`,
      type: 'monitor_alert',
      title: 'SSL Certificate Expiring',
      message: 'cert.example.com expires in 5 days.',
      status: 'unread',
    });
    await SslCertificateMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://cert.example.com',
      hostname: 'cert.example.com',
      targetRegion: 'Pakistan',
      intervalMinutes: 60,
      maxRuns: 3,
      perRunCredits: 2,
      creditBudget: 10,
      availableCredits: 8,
      status: 'active',
      lastCertificateStatus: 'expiring_soon',
      lastDaysRemaining: 5,
      lastRunAt: new Date(),
    });
    await RegionalUptimeMonitor.create({
      clientId: owner._id,
      targetUrl: 'https://down.example.com',
      targetRegion: 'Pakistan',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 3,
      perRunCredits: 2,
      creditBudget: 10,
      availableCredits: 8,
      status: 'active',
      completedRuns: 1,
      failedRuns: 2,
      lastRunAt: new Date(),
    });

    const ownerAlerts = await request(app)
      .get('/api/intelligence/alerts')
      .auth(ownerToken, { type: 'bearer' });
    expect(ownerAlerts.status).toBe(200);
    expect(ownerAlerts.body.unreadCount).toBe(1);
    expect(ownerAlerts.body.signals.some(s => s.kind === 'ssl')).toBe(true);
    expect(ownerAlerts.body.signals.some(s => s.kind === 'uptime')).toBe(true);

    const otherAlerts = await request(app)
      .get('/api/intelligence/alerts')
      .auth(otherToken, { type: 'bearer' });
    expect(otherAlerts.status).toBe(200);
    expect(otherAlerts.body.signals).toHaveLength(0);
    expect(otherAlerts.body.notifications).toHaveLength(0);
  });
});
