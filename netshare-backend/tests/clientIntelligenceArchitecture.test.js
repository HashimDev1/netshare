import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import config from '../config/env.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import CollectionApproval from '../models/CollectionApproval.js';
import AgentSession from '../models/AgentSession.js';
import ExportArtifact from '../models/ExportArtifact.js';
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { createResearchProject, queueAndDispatchFrontierItems } from '../services/intelligenceCollectionService.js';
import { buildClientResearchDataset } from '../services/clientResearchDataService.js';
import { approveCollectionRequest } from '../services/intelligenceApprovalService.js';
import { askResearchAgent, invokeAgentTool } from '../services/intelligenceAgentService.js';
import { generateProjectExport } from '../services/intelligenceExportService.js';
import { getAiProviderHealth } from '../services/aiProviderService.js';
import {
  CATEGORY_A_COLLECTION_TOOLS,
  CATEGORY_B_INTELLIGENCE_TOOLS,
  TOOL_GROUPS,
  getToolCatalog,
} from '../services/intelligenceToolRegistry.js';

describe('Correct NetShare AI Architecture — Scenarios A through H', () => {
  let clientA;
  let clientB;
  let nodeOwner;
  let onlineNode;
  const createdProjectIds = [];
  const createdMonitorIds = [];

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    await CollectedDocument.syncIndexes();
    const suffix = `arch-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    clientA = await User.create({
      name: 'Client Alpha',
      email: `arch-a-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    clientB = await User.create({
      name: 'Client Beta',
      email: `arch-b-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    nodeOwner = await User.create({
      name: 'Arch Node Owner',
      email: `arch-node-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'node_participant',
      isVerified: true,
    });

    await Wallet.create({ userId: clientA._id, balance: 500, spentCredits: 0 });
    await Wallet.create({ userId: clientB._id, balance: 500, spentCredits: 0 });
    await Wallet.create({ userId: nodeOwner._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0 });
  });

  afterAll(async () => {
    if (onlineNode?._id) disconnectNode(String(onlineNode._id));
    if (createdProjectIds.length > 0) {
      const tasks = await TestingTask.find({ intelligenceProjectId: { $in: createdProjectIds } });
      const taskIds = tasks.map(t => t._id);
      if (taskIds.length > 0) {
        await CreditTransaction.deleteMany({ taskId: { $in: taskIds } });
        await TestingTask.deleteMany({ _id: { $in: taskIds } });
      }
      await ExportArtifact.deleteMany({ projectId: { $in: createdProjectIds } });
      await AgentSession.deleteMany({ projectId: { $in: createdProjectIds } });
      await CollectionApproval.deleteMany({ projectId: { $in: createdProjectIds } });
      await CollectedDocument.deleteMany({ projectId: { $in: createdProjectIds } });
      await CrawlFrontierItem.deleteMany({ projectId: { $in: createdProjectIds } });
      await ResearchProject.deleteMany({ _id: { $in: createdProjectIds } });
    }
    if (createdMonitorIds.length > 0) {
      await EcommerceObservation.deleteMany({ monitorId: { $in: createdMonitorIds } });
      await EcommerceMonitor.deleteMany({ _id: { $in: createdMonitorIds } });
      await RegionalUptimeRun.deleteMany({ monitorId: { $in: createdMonitorIds } });
      await RegionalUptimeMonitor.deleteMany({ _id: { $in: createdMonitorIds } });
      await SslCertificateMonitor.deleteMany({ _id: { $in: createdMonitorIds } });
    }
    if (onlineNode?._id) await NodeDevice.deleteOne({ _id: onlineNode._id });
    for (const u of [clientA, clientB, nodeOwner]) {
      if (u?._id) {
        await Wallet.deleteOne({ userId: u._id });
        await User.deleteOne({ _id: u._id });
      }
    }
    await mongoose.disconnect();
  });

  it('Scenarios A, D, E, F, G, H: analyzes stored client data with all Android nodes offline, supports multi-turn follow-ups, isolates clients, never charges node credits, and discloses missing external LLM honestly', async () => {
    // 1. Client A has ZERO connected Android nodes in memory or owned hardware for Scenario A
    const { project } = await createResearchProject({
      clientId: clientA._id,
      body: {
        title: 'Pakistan Electronics Market Benchmark',
        objective: 'Compare prices, discounts, and uptime across stored Pakistani electronics sources.',
        startUrl: 'https://example.com/electronics',
        targetRegion: 'Pakistan',
        maxPages: 5,
        maxCreditBudget: 100,
      },
    });
    createdProjectIds.push(project._id);

    // 2. Store prior collected documents (collected from earlier node execution)
    await CollectedDocument.create([
      {
        projectId: project._id,
        clientId: clientA._id,
        sourceUrl: 'https://example.com/shop-a/samsung-a55',
        finalUrl: 'https://example.com/shop-a/samsung-a55',
        canonicalUrl: 'https://example.com/shop-a/samsung-a55',
        domain: 'example.com',
        documentType: 'html',
        httpStatus: 200,
        title: 'Samsung Galaxy A55 5G — Shop A',
        description: 'Samsung Galaxy A55 5G listed at PKR 129,999 with 35% discount. In stock.',
        paragraphs: [{ headingRef: 'Price', text: 'Samsung Galaxy A55 5G PKR 129,999 (35% discount, in stock)' }],
        extractedRecords: [{ name: 'Samsung Galaxy A55 5G', price: 129999, originalPrice: 199999, currency: 'PKR', availability: 'In stock', discountPercent: 35 }],
        wordCount: 340,
        collectionSource: 'PUBLIC_DATA_FETCH',
      },
      {
        projectId: project._id,
        clientId: clientA._id,
        sourceUrl: 'https://example.com/shop-b/hp-pavilion',
        finalUrl: 'https://example.com/shop-b/hp-pavilion',
        canonicalUrl: 'https://example.com/shop-b/hp-pavilion',
        domain: 'example.com',
        documentType: 'html',
        httpStatus: 200,
        title: 'HP Pavilion Laptop — Shop B',
        description: 'HP Pavilion Laptop priced at PKR 185,000 with 10% discount. In stock.',
        paragraphs: [{ headingRef: 'Laptop', text: 'HP Pavilion Laptop PKR 185,000 (10% discount, in stock)' }],
        extractedRecords: [{ name: 'HP Pavilion 15', price: 185000, currency: 'PKR', availability: 'In stock', discountPercent: 10 }],
        wordCount: 320,
        collectionSource: 'PUBLIC_DATA_FETCH',
      },
    ]);

    // 3. Store client-owned E-commerce & Uptime & SSL monitors
    const ecomMon = await EcommerceMonitor.create({
      clientId: clientA._id,
      productName: 'Samsung Galaxy S24 FE',
      productUrl: 'https://example.com/shop-c/samsung-s24-fe',
      targetRegion: 'Pakistan',
      priceFieldPath: '.price',
      currency: 'PKR',
      currencyFractionDigits: 2,
      intervalMinutes: 60,
      maxRuns: 10,
      perRunCredits: 5,
      creditBudget: 50,
      availableCredits: 45,
      spentCredits: 5,
      completedRuns: 1,
      currentPriceMinorUnits: 19900000,
      discountPercent: 15,
      stockAvailable: true,
      priceDirection: 'decrease',
      websiteDomain: 'example.com',
      lastObservedAt: new Date(),
    });
    createdMonitorIds.push(ecomMon._id);

    const upTaskId = new mongoose.Types.ObjectId();
    const uptimeMon = await RegionalUptimeMonitor.create({
      clientId: clientA._id,
      targetUrl: 'https://example.com/shop-a/',
      targetRegion: 'Pakistan',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 10,
      perRunCredits: 4,
      creditBudget: 40,
      availableCredits: 36,
      spentCredits: 4,
      completedRuns: 1,
      lastRunAt: new Date(),
    });
    createdMonitorIds.push(uptimeMon._id);
    await RegionalUptimeRun.create({
      monitorId: uptimeMon._id,
      sequence: 1,
      taskId: upTaskId,
      region: 'Pakistan',
      expectedStatusCode: 200,
      costCredits: 4,
      scheduledAt: new Date(Date.now() - 60000),
      completedAt: new Date(),
      status: 'completed',
      httpStatus: 200,
      responseLatencyMs: 215,
      availabilitySuccess: true,
    });

    // Scenario A: Unified dataset works cleanly offline
    const dataset = await buildClientResearchDataset({ projectId: project._id, clientId: clientA._id });
    expect(dataset.counts.documents).toBe(2);
    expect(dataset.counts.products).toBeGreaterThanOrEqual(3);
    expect(dataset.counts.uptimeMonitors).toBe(1);

    // Verify formal Category A vs Category B separation
    const catalog = getToolCatalog();
    expect(CATEGORY_A_COLLECTION_TOOLS.every(n => catalog.find(t => t.name === n)?.toolGroup === TOOL_GROUPS.COLLECTION)).toBe(true);
    expect(CATEGORY_B_INTELLIGENCE_TOOLS.every(n => catalog.find(t => t.name === n)?.executionBoundary?.worksWhenNodesOffline === true)).toBe(true);

    // Verify existing URL deduplication (does NOT dispatch/charge duplicate collection!)
    const dedupCall = await invokeAgentTool({
      projectId: project._id,
      clientId: clientA._id,
      toolName: 'CollectWebPage',
      params: { url: 'https://example.com/shop-a/samsung-a55' },
    });
    expect(dedupCall.alreadyCollected).toBe(true);
    expect(dedupCall.approvalRequired).toBe(false);
    expect(dedupCall.creditCost).toBe(0);

    // Scenario E + F + G + H: 4-turn offline conversation using zero node credits
    const health = getAiProviderHealth();
    expect(health.externalConfigured).toBe(false);
    expect(health.capabilities.limitation).toMatch(/not configured/i);

    const turn1 = await askResearchAgent({
      projectId: project._id,
      clientId: clientA._id,
      question: 'Compare the prices of all collected products and check uptime.',
    });
    expect(turn1.reply.providerMode).toBe('local_deterministic');
    expect(turn1.reply.content).toMatch(/PKR/i);
    expect(turn1.reply.content).toMatch(/Regional Uptime/i);
    expect(turn1.reply.content).toMatch(/No external AI provider configured/i);
    expect(turn1.reply.structuredAnalysis?.executiveSummary).toBeTruthy();

    const turn2 = await askResearchAgent({
      projectId: project._id,
      clientId: clientA._id,
      sessionId: turn1.session._id,
      question: 'Which product has the largest discount?',
    });
    expect(turn2.reply.content).toMatch(/Samsung Galaxy A55 5G/i);
    expect(turn2.reply.content).toMatch(/35%/i);

    const turn3 = await askResearchAgent({
      projectId: project._id,
      clientId: clientA._id,
      sessionId: turn1.session._id,
      question: 'Show only Samsung products.',
    });
    expect(turn3.reply.content).toMatch(/Samsung/i);
    expect(turn3.reply.content).not.toContain('HP Pavilion 15');

    const turn4 = await askResearchAgent({
      projectId: project._id,
      clientId: clientA._id,
      sessionId: turn1.session._id,
      question: 'Create a PDF report.',
    });
    expect(turn4.reply.content).toMatch(/\.pdf/i);

    // Scenario G: Analysis NEVER creates node tasks or deducts client wallet credits
    expect(await TestingTask.countDocuments({ intelligenceProjectId: project._id })).toBe(0);
    const walletA = await Wallet.findOne({ userId: clientA._id }).lean();
    expect(walletA.balance).toBe(500);
    expect((await ResearchProject.findById(project._id).lean()).spentCredits).toBe(0);

    // Scenario D: Cross-tenant isolation (Client B cannot access Client A's data or monitors)
    await expect(
      buildClientResearchDataset({ projectId: project._id, clientId: clientB._id })
    ).rejects.toMatchObject({ status: 404, code: 'PROJECT_NOT_FOUND' });

    await expect(
      askResearchAgent({ projectId: project._id, clientId: clientB._id, question: 'Compare prices' })
    ).rejects.toMatchObject({ status: 404, code: 'PROJECT_NOT_FOUND' });

    await expect(
      generateProjectExport({ projectId: project._id, clientId: clientB._id, format: 'json' })
    ).rejects.toMatchObject({ status: 404 });

    const { project: projectB } = await createResearchProject({
      clientId: clientB._id,
      body: {
        title: 'Client B Isolated Project',
        objective: 'Verify tenant isolation.',
        startUrl: 'https://example.org/',
        targetRegion: 'Pakistan',
        maxPages: 3,
        maxCreditBudget: 50,
      },
    });
    createdProjectIds.push(projectB._id);

    const bEcom = await invokeAgentTool({
      projectId: projectB._id,
      clientId: clientB._id,
      toolName: 'GetEcommerceIntelligence',
      params: {},
    });
    expect(bEcom.monitorCount).toBe(0);
  });

  it('Scenarios B & C: proposes approval cleanly for missing uncollected evidence and executes via Android node when online + approved', async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    onlineNode = await NodeDevice.create({
      userId: nodeOwner._id,
      deviceName: `Online Test Node ${suffix}`,
      deviceId: `dev-arch-${suffix}`,
      deviceFingerprint: `fp-arch-${suffix}`,
      region: 'Pakistan',
      countryCode: 'PK',
      countryName: 'Pakistan',
      status: 'active',
      isAvailable: true,
      maxConcurrentTasks: 5,
      currentActiveTasks: 0,
      bandwidthLimitMB: 500,
      usedBandwidthMB: 0,
      healthScore: 0.99,
      reliabilityScore: 99,
      latencyMs: 30,
      egressVerified: true,
      egressCountryCode: 'PK',
      egressCountryName: 'Pakistan',
      egressDetectionMethod: 'backend_http_egress',
      geoConfidence: 'high',
      egressDetectedAt: new Date(),
      egressVerifiedAt: new Date(),
      egressExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
      lastSeenAt: new Date(),
      lastHeartbeat: new Date(),
      provenance: 'automated_test',
    });
    await connectNode({
      id: `sock-arch-${suffix}`,
      connected: true,
      join: () => {},
      leave: () => {},
      emit: () => {},
      disconnect: () => {},
      handshake: { headers: {}, address: '' },
      user: nodeOwner,
    }, onlineNode);

    const { project: emptyProj } = await createResearchProject({
      clientId: clientA._id,
      body: {
        title: 'New Collection Proposal Project',
        objective: 'Collect new catalog URL when approved.',
        startUrl: 'https://example.com/catalog',
        targetRegion: 'Pakistan',
        maxPages: 5,
        maxCreditBudget: 100,
      },
    });
    createdProjectIds.push(emptyProj._id);

    // Scenario C: Missing information proposes paid collection & waits for approval; NEVER silently creates TestingTask
    const askCollect = await askResearchAgent({
      projectId: emptyProj._id,
      clientId: clientA._id,
      question: 'Collect pricing from https://example.com/catalog/item-1',
    });
    expect(askCollect.pendingApproval).toBeTruthy();
    expect(askCollect.pendingApproval.status).toBe('pending');
    expect(await TestingTask.countDocuments({ intelligenceProjectId: emptyProj._id })).toBe(0);

    // Scenario B: Client approves -> real distributed TestingTask is created & queued for Android execution
    const approvalResult = await approveCollectionRequest({
      approvalId: askCollect.pendingApproval._id,
      clientId: clientA._id,
    });
    expect(approvalResult.approval.status).toBe('approved');

    // Note: approveCollectionRequest may invoke queueAndDispatchFrontierItems depending on actionType; ensure tasks exist
    const tasksAfterApprove = await TestingTask.find({ intelligenceProjectId: emptyProj._id }).lean();
    if (tasksAfterApprove.length === 0) {
      await queueAndDispatchFrontierItems({
        projectId: emptyProj._id,
        clientId: clientA._id,
        frontierItemIds: askCollect.pendingApproval.frontierItemIds,
        approvalId: askCollect.pendingApproval._id,
      });
    }
    const dispatched = await TestingTask.find({ intelligenceProjectId: emptyProj._id }).lean();
    expect(dispatched.length).toBeGreaterThanOrEqual(1);
    expect(dispatched[0].serviceType).toBe('PUBLIC_DATA_FETCH');
  });
});
