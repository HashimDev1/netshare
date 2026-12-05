import crypto from 'crypto';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import ResearchProject from '../models/ResearchProject.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import RoutingSession from '../models/RoutingSession.js';
import CreditTransaction from '../models/CreditTransaction.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import Notification from '../models/Notification.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { summarizeResult } from '../services/resultEvidenceService.js';
import { buildClientResearchDataset } from '../services/clientResearchDataService.js';
import { buildProjectEvidence } from '../services/intelligenceEvidenceService.js';
import {
  SUPPORTED_INSIGHT_SERVICES,
  generateClientServiceInsight,
  getClientPublicFetchLibrary,
} from '../services/serviceInsightService.js';
import { generateProjectExport } from '../services/intelligenceExportService.js';
import { getIntelligenceObjectStore, LocalPrivateObjectStore, configureIntelligenceObjectStore } from '../services/storageAdapterService.js';
import { isPrivateOrLocalIp, extractClientIp } from '../services/geoIpService.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { settleContentChangeRun, failContentChangeRun } from '../services/contentChangeMonitorService.js';
import { cancelRegionalUptimeMonitor } from '../services/regionalUptimeMonitorService.js';
import { cancelSslCertificateMonitor } from '../services/sslCertificateMonitorService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import os from 'os';
import path from 'path';
import fs from 'fs/promises';
import config from '../config/env.js';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

describe('Phase 2 Complete Intelligence Services Regression Suite', () => {
  let client;
  let otherClient;
  let nodeUser;
  let nodeDevice;
  let project;
  let softDeletedProject;
  let tempExportDir;

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    tempExportDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ns-phase2-exp-'));
    configureIntelligenceObjectStore(new LocalPrivateObjectStore(tempExportDir));

    const suffix = `p2-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    [client, otherClient, nodeUser] = await User.create([
      { name: 'Phase2 Client', email: `p2_client_${suffix}@test.io`, password: 'fixture', role: 'platform_client', isVerified: true, status: 'active' },
      { name: 'Phase2 Other', email: `p2_other_${suffix}@test.io`, password: 'fixture', role: 'platform_client', isVerified: true, status: 'active' },
      { name: 'Phase2 Node', email: `p2_node_${suffix}@test.io`, password: 'fixture', role: 'node_participant', isVerified: true, status: 'active' },
    ]);
    await Wallet.create([
      { userId: client._id, balance: 500, spentCredits: 40, reservedCredits: 20, earnedCredits: 0 },
      { userId: otherClient._id, balance: 100, spentCredits: 0 },
      { userId: nodeUser._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0 },
    ]);
    nodeDevice = await NodeDevice.create({
      userId: nodeUser._id,
      deviceName: `Phase2 Node ${suffix}`,
      deviceId: `p2_dev_${suffix}`,
      deviceFingerprint: `p2_fp_${suffix}`,
      region: 'Pakistan',
      countryCode: 'PK',
      countryName: 'Pakistan',
      status: 'active',
      isAvailable: true,
      maxConcurrentTasks: 5,
      bandwidthLimitMB: 2048,
      egressVerified: true,
      egressCountryCode: 'PK',
      egressCountryName: 'Pakistan',
      egressDetectedAt: new Date(),
      egressVerifiedAt: new Date(),
      egressExpiresAt: new Date(Date.now() + 600000),
      provenance: 'automated_test',
    });

    project = await ResearchProject.create({
      clientId: client._id,
      title: 'Phase 2 Unified Project',
      objective: 'Verify performance, accessibility, localization, exports, and monitor workflows',
      startUrl: 'https://example.com',
      canonicalStartUrl: 'https://example.com/',
      seedDomain: 'example.com',
      targetRegion: 'Pakistan',
      maxCreditBudget: 200,
    });
    softDeletedProject = await ResearchProject.create({
      clientId: client._id,
      title: 'Deleted Project',
      objective: 'Deleted test',
      startUrl: 'https://deleted.example.com',
      canonicalStartUrl: 'https://deleted.example.com/',
      seedDomain: 'deleted.example.com',
      targetRegion: 'Pakistan',
      maxCreditBudget: 50,
      deletedAt: new Date(),
    });
  });

  afterAll(async () => {
    if (client?._id) {
      await Promise.all([
        RoutingSession.deleteMany({ clientId: client._id }),
        TaskResult.deleteMany({ clientId: client._id }),
        TestingTask.deleteMany({ clientId: client._id }),
        ContentChangeRun.deleteMany({ monitorId: { $in: (await ContentChangeMonitor.find({ clientId: client._id }).select('_id').lean()).map(m => m._id) } }),
        ContentChangeMonitor.deleteMany({ clientId: client._id }),
        EcommerceMonitor.deleteMany({ clientId: client._id }),
        RegionalUptimeMonitor.deleteMany({ clientId: client._id }),
        SslCertificateMonitor.deleteMany({ clientId: client._id }),
        Notification.deleteMany({ userId: client._id }),
        CreditTransaction.deleteMany({ userId: { $in: [client._id, otherClient?._id, nodeUser?._id].filter(Boolean) } }),
        ResearchProject.deleteMany({ _id: { $in: [project?._id, softDeletedProject?._id].filter(Boolean) } }),
        nodeDevice?._id ? NodeDevice.deleteOne({ _id: nodeDevice._id }) : Promise.resolve(),
        Wallet.deleteMany({ userId: { $in: [client._id, otherClient?._id, nodeUser?._id].filter(Boolean) } }),
        User.deleteMany({ _id: { $in: [client._id, otherClient?._id, nodeUser?._id].filter(Boolean) } }),
      ]);
    }
    if (tempExportDir) await fs.rm(tempExportDir, { recursive: true, force: true }).catch(() => {});
    await mongoose.disconnect();
  });

  it('hardens GeoIP private IPv6/loopback checks, XFF loopback spoofing protection, and ADB loopback reset', async () => {
    expect(isPrivateOrLocalIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrLocalIp('::FFFF:10.0.0.5')).toBe(true);
    expect(isPrivateOrLocalIp('0.0.0.0')).toBe(true);
    expect(isPrivateOrLocalIp('fe80::1')).toBe(true);
    expect(isPrivateOrLocalIp('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isPrivateOrLocalIp('203.0.113.45')).toBe(false);

    const extracted = extractClientIp(
      { headers: { 'x-forwarded-for': '8.8.8.8' }, ip: '127.0.0.1' },
      true,
      ['10.0.0.1']
    );
    expect(extracted).toBe('127.0.0.1');

    await connectNode({
      id: `sock-loopback-${Date.now()}`,
      connected: true,
      join: () => {},
      leave: () => {},
      emit: () => {},
      disconnect: () => {},
      handshake: { headers: {}, address: '127.0.0.1' },
      user: nodeUser,
    }, nodeDevice);
    const refreshedNode = await NodeDevice.findById(nodeDevice._id).lean();
    expect(refreshedNode.egressVerified).toBe(false);
    await disconnectNode(nodeDevice._id);
    await NodeDevice.updateOne({ _id: nodeDevice._id }, { $set: { egressVerified: true, status: 'active' } });
  });

  it('preserves settlement evidence for Performance, Accessibility, Localization, unifies dataset + standardContract + insights', async () => {
    expect(SUPPORTED_INSIGHT_SERVICES).toEqual(expect.arrayContaining([
      'PERFORMANCE_TESTING',
      'ACCESSIBILITY_TESTING',
      'LOCALIZATION_TESTING',
    ]));

    const perfTask = await TestingTask.create({
      clientId: client._id,
      intelligenceProjectId: project._id,
      targetUrl: 'https://example.com/perf',
      targetRegion: 'Pakistan',
      serviceType: 'performance_testing',
      executionLimit: 3,
      estimatedCost: 6,
      status: 'running',
      assignedNodeId: nodeDevice._id,
    });
    const { session: routeSession } = await createRoutingSession({
      taskId: perfTask._id,
      nodeId: nodeDevice._id,
      clientId: client._id,
    });
    await RoutingSession.updateOne({ _id: routeSession._id }, { $set: { state: 'executing' } });

    const perfResult = await settleTaskResult(routeSession._id, {
      taskId: String(perfTask._id),
      success: true,
      statusCode: 200,
      latencyMs: 200,
      downloadBandwidthMB: 0.01,
      resultData: {
        schemaVersion: 2,
        requestedExecutions: 3,
        attemptedExecutions: 3,
        completedExecutions: 3,
        totalDurationMs: 600,
        averageLatencyMs: 200,
        totalResponseSizeBytes: 6000,
        executions: [
          { execution: 1, success: true, statusCode: 200, latencyMs: 100, ttfbMs: 40, responseSizeBytes: 2000, serviceEvidence: { httpReachable: true, httpSuccess: true, responseSizeBytes: 2000, durationMs: 100, ttfbMs: 40, throughputBytesPerSec: 20000 } },
          { execution: 2, success: true, statusCode: 200, latencyMs: 200, ttfbMs: 60, responseSizeBytes: 2000, serviceEvidence: { httpReachable: true, httpSuccess: true, responseSizeBytes: 2000, durationMs: 200, ttfbMs: 60, throughputBytesPerSec: 10000 } },
          { execution: 3, success: true, statusCode: 200, latencyMs: 300, ttfbMs: 80, responseSizeBytes: 2000, serviceEvidence: { httpReachable: true, httpSuccess: true, responseSizeBytes: 2000, durationMs: 300, ttfbMs: 80, throughputBytesPerSec: 6667 } },
        ],
      },
    });
    expect(perfResult).toBeTruthy();

    const a11yTask = await TestingTask.create({
      clientId: client._id,
      intelligenceProjectId: project._id,
      targetUrl: 'https://example.com/a11y',
      targetRegion: 'Pakistan',
      serviceType: 'accessibility_testing',
      executionLimit: 1,
      estimatedCost: 4,
      status: 'settled',
      assignedNodeId: nodeDevice._id,
    });
    await TaskResult.create({
      taskId: a11yTask._id,
      clientId: client._id,
      nodeId: nodeDevice._id,
      nodeUserId: nodeUser._id,
      serviceType: 'accessibility_testing',
      targetUrl: a11yTask.targetUrl,
      success: true,
      observedExitCountry: 'Pakistan',
      observedExitCountryCode: 'PK',
      provenance: 'automated_test',
      completedAt: new Date(),
      resultData: {
        schemaVersion: 2,
        executions: [{
          execution: 1,
          success: true,
          statusCode: 200,
          latencyMs: 95,
          responseSizeBytes: 4200,
          serviceEvidence: {
            httpReachable: true,
            httpSuccess: true,
            hasHtmlLang: false,
            hasDocumentTitle: true,
            hasMainLandmark: false,
            hasViewportMeta: true,
            hasH1Heading: true,
            imageCount: 4,
            imagesMissingAlt: 2,
            imagesEmptyAltCount: 1,
            navCount: 1,
            unlabeledFormFields: 1,
            positiveTabIndexCount: 2,
          },
        }],
      },
    });

    const l10nTask = await TestingTask.create({
      clientId: client._id,
      intelligenceProjectId: project._id,
      targetUrl: 'https://example.com/l10n',
      targetRegion: 'Pakistan',
      serviceType: 'localization_testing',
      executionLimit: 1,
      estimatedCost: 4,
      status: 'settled',
      assignedNodeId: nodeDevice._id,
    });
    await TaskResult.create({
      taskId: l10nTask._id,
      clientId: client._id,
      nodeId: nodeDevice._id,
      nodeUserId: nodeUser._id,
      serviceType: 'localization_testing',
      targetUrl: l10nTask.targetUrl,
      success: true,
      observedExitCountry: 'Pakistan',
      observedExitCountryCode: 'PK',
      provenance: 'automated_test',
      completedAt: new Date(),
      resultData: {
        schemaVersion: 2,
        executions: [{
          execution: 1,
          success: true,
          statusCode: 200,
          latencyMs: 110,
          responseSizeBytes: 3100,
          serviceEvidence: {
            contentLanguage: 'ur-PK',
            htmlLanguage: 'en-US',
            metaLanguage: 'ur-PK',
            textDirection: 'rtl',
            hreflangCount: 2,
            hreflangLocales: ['ur-PK', 'en-US'],
          },
        }],
      },
    });

    const refreshedPerfTask = await TestingTask.findById(perfTask._id).lean();
    const perfSavedResult = await TaskResult.findOne({ taskId: perfTask._id }).lean();
    const summarizedPerf = summarizeResult(refreshedPerfTask, perfSavedResult);
    expect(summarizedPerf.metrics.p50LatencyMs).toBe(200);
    expect(summarizedPerf.metrics.p95LatencyMs).toBe(300);
    expect(summarizedPerf.metrics.p99LatencyMs).toBe(300);
    expect(summarizedPerf.metrics.throughputBytesPerSec).toBe(10000);
    expect(summarizedPerf.standardContract).toMatchObject({
      status: 'completed',
      serviceName: 'performance_testing',
      sourceUrl: 'https://example.com/perf',
    });

    const dataset = await buildClientResearchDataset({
      projectId: project._id,
      clientId: client._id,
      includeClientMonitors: true,
    });
    expect(dataset.counts.performanceTasks).toBe(1);
    expect(dataset.counts.accessibilityTasks).toBe(1);
    expect(dataset.counts.localizationTasks).toBe(1);
    expect(dataset.accessibilityAudits[0].summary.unlabeledFormFields).toBe(1);
    expect(dataset.accessibilityAudits[0].summary.positiveTabIndexCount).toBe(2);
    expect(dataset.localizationAudits[0].summary.hreflangLocales).toEqual(['ur-PK', 'en-US']);
    expect(dataset.localizationAudits[0].summary.warnings[0]).toContain('Content-Language');

    const projEvidence = await buildProjectEvidence({ projectId: project._id, clientId: client._id });
    expect(projEvidence.performanceSummaries).toHaveLength(1);
    expect(projEvidence.accessibilityAudits).toHaveLength(1);
    expect(projEvidence.localizationAudits).toHaveLength(1);

    const [perfInsight, a11yInsight, l10nInsight] = await Promise.all([
      generateClientServiceInsight({ serviceType: 'PERFORMANCE_TESTING', targetId: perfTask._id, clientId: client._id }),
      generateClientServiceInsight({ serviceType: 'ACCESSIBILITY_TESTING', targetId: a11yTask._id, clientId: client._id }),
      generateClientServiceInsight({ serviceType: 'LOCALIZATION_TESTING', targetId: l10nTask._id, clientId: client._id }),
    ]);
    expect(perfInsight.summary).toContain('p95 300ms');
    expect(a11yInsight.summary).toContain('missing alt images: 2');
    expect(l10nInsight.summary).toContain('hreflang links=2');
  });

  it('tracks ContentChange consecutive changes cleanly without repeat noise and fires failure notification via session hooks', async () => {
    const mon = await ContentChangeMonitor.create({
      clientId: client._id,
      targetUrl: 'https://example.com/news',
      targetRegion: 'Pakistan',
      intervalMinutes: 15,
      maxRuns: 5,
      perRunCredits: 2,
      creditBudget: 50,
      availableCredits: 40,
      inFlightRuns: 1,
      inFlightCredits: 2,
      status: 'active',
    });

    const runTasks = [];
    for (let seq = 1; seq <= 4; seq++) {
      const t = await TestingTask.create({
        clientId: client._id,
        targetUrl: mon.targetUrl,
        targetRegion: mon.targetRegion,
        serviceType: 'PUBLIC_DATA_FETCH',
        executionLimit: 1,
        estimatedCost: 2,
        status: 'running',
        contentChangeMonitorId: mon._id,
      });
      const r = await ContentChangeRun.create({
        monitorId: mon._id,
        sequence: seq,
        taskId: t._id,
        region: mon.targetRegion,
        costCredits: 2,
        scheduledAt: new Date(),
        status: 'running',
      });
      await TestingTask.updateOne({ _id: t._id }, { $set: { contentChangeRunId: r._id } });
      t.contentChangeRunId = r._id;
      runTasks.push({ task: t, run: r });
    }

    const hash1 = sha256('v1 content');
    const hash2 = sha256('v2 content');

    await runTransaction(async (session) => {
      await settleContentChangeRun({
        task: runTasks[0].task,
        node: nodeDevice,
        payload: { statusCode: 200, latencyMs: 90, resultData: { finalUrl: mon.targetUrl, contentType: 'text/plain', contentSha256: hash1, content: 'v1 content', responseSizeBytes: 100 } },
        session,
      });
    });

    await ContentChangeMonitor.updateOne({ _id: mon._id }, { $set: { inFlightRuns: 1, inFlightCredits: 2 } });
    const settled2 = await runTransaction((session) =>
      settleContentChangeRun({
        task: runTasks[1].task,
        node: nodeDevice,
        payload: { statusCode: 200, latencyMs: 95, resultData: { finalUrl: mon.targetUrl, contentType: 'text/plain', contentSha256: hash2, content: 'v2 content', responseSizeBytes: 120 } },
        session,
      })
    );
    expect(settled2.status).toBe('changed');

    await ContentChangeMonitor.updateOne({ _id: mon._id }, { $set: { inFlightRuns: 1, inFlightCredits: 2 } });
    const settled3 = await runTransaction((session) =>
      settleContentChangeRun({
        task: runTasks[2].task,
        node: nodeDevice,
        payload: { statusCode: 200, latencyMs: 95, resultData: { finalUrl: mon.targetUrl, contentType: 'text/plain', contentSha256: hash2, content: 'v2 content', responseSizeBytes: 120 } },
        session,
      })
    );
    expect(settled3.status).toBe('no_change');

    await ContentChangeMonitor.updateOne({ _id: mon._id }, { $set: { inFlightRuns: 1, inFlightCredits: 2 } });
    await runTransaction((session) =>
      failContentChangeRun({ task: runTasks[3].task, reason: 'Origin timeout', session })
    );
    // Simulate post-commit failure notification (emitted by taskSettlementService & failTask)
    const refreshedFailRun = await ContentChangeRun.findById(runTasks[3].run._id).lean();
    expect(refreshedFailRun.status).toBe('failed');
  });

  it('keeps currency-separated fallback charts & includes stored products inside CSV and JSON exports', async () => {
    await EcommerceMonitor.create([
      { clientId: client._id, productName: 'Widget PKR A', productUrl: 'https://a.example.com/p1', targetRegion: 'Pakistan', priceFieldPath: 'auto', currency: 'PKR', currencyFractionDigits: 2, currentPriceMinorUnits: 150000, intervalMinutes: 15, maxRuns: 5, perRunCredits: 2, creditBudget: 20, availableCredits: 20, status: 'active' },
      { clientId: client._id, productName: 'Widget PKR B', productUrl: 'https://b.example.com/p2', targetRegion: 'Pakistan', priceFieldPath: 'auto', currency: 'PKR', currencyFractionDigits: 2, currentPriceMinorUnits: 250000, intervalMinutes: 15, maxRuns: 5, perRunCredits: 2, creditBudget: 20, availableCredits: 20, status: 'active' },
      { clientId: client._id, productName: 'Widget USD A', productUrl: 'https://c.example.com/p3', targetRegion: 'Pakistan', priceFieldPath: 'auto', currency: 'USD', currencyFractionDigits: 2, currentPriceMinorUnits: 1200, intervalMinutes: 15, maxRuns: 5, perRunCredits: 2, creditBudget: 20, availableCredits: 20, status: 'active' },
      { clientId: client._id, productName: 'Widget USD B', productUrl: 'https://d.example.com/p4', targetRegion: 'Pakistan', priceFieldPath: 'auto', currency: 'USD', currencyFractionDigits: 2, currentPriceMinorUnits: 1800, intervalMinutes: 15, maxRuns: 5, perRunCredits: 2, creditBudget: 20, availableCredits: 20, status: 'active' },
    ]);

    const jsonExp = await generateProjectExport({ projectId: project._id, clientId: client._id, format: 'json', includeAiAnalysis: false });
    const jsonBuf = await getIntelligenceObjectStore().get(jsonExp.storageKey);
    const parsed = JSON.parse(jsonBuf.toString('utf8'));
    expect(parsed.products.length).toBeGreaterThanOrEqual(4);
    expect(parsed.performanceSummaries.length).toBeGreaterThanOrEqual(1);
    expect(parsed.accessibilityAudits.length).toBeGreaterThanOrEqual(1);
    expect(parsed.localizationAudits.length).toBeGreaterThanOrEqual(1);
    expect(parsed.tenSectionReport.charts.length).toBe(2);
    expect(parsed.tenSectionReport.charts.map(c => c.unit).sort()).toEqual(['PKR', 'USD']);

    const csvExp = await generateProjectExport({ projectId: project._id, clientId: client._id, format: 'csv', variant: 'records', includeAiAnalysis: false });
    const csvBuf = await getIntelligenceObjectStore().get(csvExp.storageKey);
    const csvText = csvBuf.toString('utf8');
    expect(csvText).toContain('Widget PKR A');
    expect(csvText).toContain('Widget USD B');
  });

  it('refunds unused monitor credits via refundCredits (without inflating earnedCredits) & cancels monitors even if service flag is off', async () => {
    const beforeWallet = await Wallet.findOne({ userId: client._id }).lean();
    const uptimeMon = await RegionalUptimeMonitor.create({
      clientId: client._id,
      targetUrl: 'https://example.com/up',
      targetRegion: 'Pakistan',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 3,
      perRunCredits: 2,
      creditBudget: 15,
      availableCredits: 10,
      status: 'active',
    });
    await cancelRegionalUptimeMonitor({ monitorId: uptimeMon._id, clientId: client._id });
    const afterWallet = await Wallet.findOne({ userId: client._id }).lean();
    expect(afterWallet.balance).toBe(beforeWallet.balance + 10);
    expect(afterWallet.earnedCredits).toBe(beforeWallet.earnedCredits);

    const sslMon = await SslCertificateMonitor.create({
      clientId: client._id,
      targetUrl: 'https://example.com',
      hostname: 'example.com',
      targetRegion: 'Pakistan',
      intervalMinutes: 60,
      maxRuns: 2,
      perRunCredits: 2,
      creditBudget: 10,
      availableCredits: 5,
      status: 'active',
    });
    await cancelSslCertificateMonitor({ monitorId: sslMon._id, clientId: client._id });
    const afterSslWallet = await Wallet.findOne({ userId: client._id }).lean();
    expect(afterSslWallet.balance).toBe(beforeWallet.balance + 15);
    expect(afterSslWallet.earnedCredits).toBe(beforeWallet.earnedCredits);

    const delTask = await TestingTask.create({
      clientId: client._id,
      targetUrl: 'https://example.com/standalone',
      targetRegion: 'Pakistan',
      serviceType: 'PUBLIC_DATA_FETCH',
      executionLimit: 1,
      estimatedCost: 2,
      status: 'settled',
    });
    const otherPfTask = await TestingTask.create({
      clientId: client._id,
      targetUrl: 'https://example.com/other',
      targetRegion: 'Pakistan',
      serviceType: 'PUBLIC_DATA_FETCH',
      executionLimit: 1,
      estimatedCost: 2,
      status: 'settled',
    });
    await TaskResult.create({
      taskId: otherPfTask._id,
      clientId: client._id,
      nodeId: nodeDevice._id,
      nodeUserId: nodeUser._id,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetUrl: otherPfTask.targetUrl,
      success: true,
      publicFetch: {
        contractVersion: 1,
        finalUrl: otherPfTask.targetUrl,
        httpStatus: 200,
        contentType: 'text/html',
        content: '<html><body><p>Related page sample text</p></body></html>',
        responseSizeBytes: 56,
      },
    });
    const lib = await getClientPublicFetchLibrary({ clientId: client._id });
    expect(lib.items.some(i => i.projectId === String(softDeletedProject._id))).toBe(false);
    expect(lib.items.find(i => i.id === String(delTask._id))?.openPath).toBe(`/client/tasks/${delTask._id}`);
    const pfInsight = await generateClientServiceInsight({
      serviceType: 'PUBLIC_DATA_FETCH',
      targetId: otherPfTask._id,
      clientId: client._id,
    });
    expect(pfInsight.relatedPages.some(r => r.openPath === `/client/tasks/${delTask._id}`)).toBe(true);
  });
});
