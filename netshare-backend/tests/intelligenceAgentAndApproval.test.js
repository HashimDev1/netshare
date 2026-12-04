import crypto from 'node:crypto';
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
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import {
  APPROVAL_TIMEOUT_MS,
  approveCollectionRequest,
  processDueCollectionApprovals,
  rejectCollectionRequest,
  requestCollectionApproval,
  cancelCollectionRequest,
} from '../services/intelligenceApprovalService.js';
import { createResearchProject } from '../services/intelligenceCollectionService.js';
import {
  askResearchAgent,
  compareCollectedSources,
  createResearchPlanForObjective,
  invokeAgentTool,
} from '../services/intelligenceAgentService.js';
import { generateHybridCompletion } from '../services/aiProviderService.js';

describe('Phase D & E — Approvals, Budgets, Atomic Credits, Hybrid AI & Evidence Citations', () => {
  let owner;
  let attacker;
  let nodeOwner;
  let onlineNode;
  const createdProjectIds = [];

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    await CollectedDocument.syncIndexes();
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    owner = await User.create({
      name: 'Intel Client',
      email: `intel-owner-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    attacker = await User.create({
      name: 'Intel Attacker',
      email: `intel-attacker-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    nodeOwner = await User.create({
      name: 'Intel Node Owner',
      email: `intel-node-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'node_participant',
      isVerified: true,
    });

    await Wallet.create({ userId: owner._id, balance: 500, spentCredits: 0 });
    await Wallet.create({ userId: attacker._id, balance: 500, spentCredits: 0 });
    await Wallet.create({ userId: nodeOwner._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0 });

    onlineNode = await NodeDevice.create({
      userId: nodeOwner._id,
      deviceName: `Test Node Intel-${suffix}`,
      deviceId: `dev-${suffix}`,
      deviceFingerprint: `fp-${suffix}`,
      region: 'Pakistan',
      countryCode: 'PK',
      countryName: 'Pakistan',
      status: 'active',
      isAvailable: true,
      maxConcurrentTasks: 5,
      currentActiveTasks: 0,
      bandwidthLimitMB: 500,
      usedBandwidthMB: 0,
      healthScore: 0.98,
      reliabilityScore: 98,
      latencyMs: 42,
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
    const fakeSocket = {
      id: `sock-intel-${suffix}`,
      connected: true,
      join: () => {},
      leave: () => {},
      emit: () => {},
      disconnect: () => {},
      handshake: { headers: {}, address: '' },
      user: nodeOwner,
    };
    await connectNode(fakeSocket, onlineNode);
  });

  afterAll(async () => {
    if (onlineNode?._id) disconnectNode(String(onlineNode._id));
    const tasks = await TestingTask.find({ intelligenceProjectId: { $in: createdProjectIds } });
    const taskIds = tasks.map(t => t._id);
    if (taskIds.length) {
      await CreditTransaction.deleteMany({ taskId: { $in: taskIds } });
      await TestingTask.deleteMany({ _id: { $in: taskIds } });
    }
    if (createdProjectIds.length) {
      await AgentSession.deleteMany({ projectId: { $in: createdProjectIds } });
      await CollectionApproval.deleteMany({ projectId: { $in: createdProjectIds } });
      await CollectedDocument.deleteMany({ projectId: { $in: createdProjectIds } });
      await CrawlFrontierItem.deleteMany({ projectId: { $in: createdProjectIds } });
      await ResearchProject.deleteMany({ _id: { $in: createdProjectIds } });
    }
    if (onlineNode?._id) await NodeDevice.deleteOne({ _id: onlineNode._id });
    if (owner?._id) {
      await Wallet.deleteOne({ userId: owner._id });
      await User.deleteOne({ _id: owner._id });
    }
    if (attacker?._id) {
      await Wallet.deleteOne({ userId: attacker._id });
      await User.deleteOne({ _id: attacker._id });
    }
    if (nodeOwner?._id) {
      await Wallet.deleteOne({ userId: nodeOwner._id });
      await User.deleteOne({ _id: nodeOwner._id });
    }
    await mongoose.disconnect();
  });

  it('enforces 3-minute timeout expiration when auto-approval is OFF and allows opt-in auto-approval within spending limits', async () => {
    const { project } = await createResearchProject({
      clientId: owner._id,
      body: {
        title: 'Timeout Policy Audit',
        objective: 'Test 3-minute expiration and opt-in auto-approval.',
        startUrl: 'https://example.com/',
        targetRegion: 'Pakistan',
        collectionMode: 'controlled',
        maxPages: 5,
        crawlDepth: 1,
        maxCreditBudget: 200,
        autoApproveEnabled: false,
      },
    });
    createdProjectIds.push(project._id);

    const startTime = new Date(Date.now() - APPROVAL_TIMEOUT_MS - 5000);
    const approval = await requestCollectionApproval({
      projectId: project._id,
      clientId: owner._id,
      actionType: 'discover_links',
      title: 'Expire test',
      now: startTime,
    });
    expect(approval.autoApproveEligible).toBe(false);
    expect(new Date(approval.expiresAt).getTime() - startTime.getTime()).toBe(APPROVAL_TIMEOUT_MS);

    // Due ticker must expire it and spend 0 credits
    const beforeBal = (await Wallet.findOne({ userId: owner._id })).balance;
    const dueSummary = await processDueCollectionApprovals(new Date());
    expect(dueSummary.expired).toBeGreaterThanOrEqual(1);
    const afterExpire = await CollectionApproval.findById(approval._id);
    expect(afterExpire.status).toBe('expired');
    expect((await Wallet.findOne({ userId: owner._id })).balance).toBe(beforeBal);

    // Expired approval cannot be approved later
    await expect(
      approveCollectionRequest({ approvalId: approval._id, clientId: owner._id })
    ).rejects.toThrow(/expired|status/i);

    // Enable opt-in auto-approval with spendingLimit=80 & verify auto_approved after 3m
    project.autoApprovePolicy = { enabled: true, spendingLimitCredits: 80, largeSpendThresholdCredits: 100, updatedAt: new Date() };
    await project.save();

    const optInApproval = await requestCollectionApproval({
      projectId: project._id,
      clientId: owner._id,
      actionType: 'discover_links',
      title: 'Auto-approve test',
      now: new Date(Date.now() - APPROVAL_TIMEOUT_MS - 5000),
    });
    expect(optInApproval.autoApproveEligible).toBe(true);

    await processDueCollectionApprovals(new Date());
    const executed = await CollectionApproval.findById(optInApproval._id);
    expect(executed.status).toBe('auto_approved');

    // Duplicate execution attempt must fail cleanly without double charge
    await expect(
      approveCollectionRequest({ approvalId: optInApproval._id, clientId: owner._id })
    ).rejects.toThrow(/auto_approved/i);

    const afterBal = (await Wallet.findOne({ userId: owner._id })).balance;
    expect(beforeBal - afterBal).toBe(optInApproval.estimatedCredits);
  });

  it('requires explicit manual confirmation for large spends/monitoring and blocks rejection, budget exhaustion, and unauthorized access', async () => {
    const { project } = await createResearchProject({
      clientId: owner._id,
      body: {
        title: 'Budget & Security Limits Audit',
        objective: 'Verify budget ceilings, rejection, and monitoring approval safeguards.',
        startUrl: 'https://example.com/shop',
        targetRegion: 'Pakistan',
        maxPages: 4,
        crawlDepth: 1,
        maxCreditBudget: 25,
        autoApproveEnabled: true,
        autoApproveSpendingLimit: 25,
        largeSpendThresholdCredits: 50,
      },
    });
    createdProjectIds.push(project._id);

    // Large / monitor creation ALWAYS disables autoApproveEligible
    const monApproval = await invokeAgentTool({
      projectId: project._id,
      clientId: owner._id,
      toolName: 'CreateMonitoringRequest',
      params: { monitorConfig: { kind: 'ssl', targetUrl: 'https://example.com/shop', maxBudgetCredits: 50 } },
    });
    expect(monApproval.approvalRequired).toBe(true);
    expect(monApproval.approval.largeSpendRequired).toBe(true);
    expect(monApproval.approval.autoApproveEligible).toBe(false);

    const rejected = await rejectCollectionRequest({
      approvalId: monApproval.approval._id,
      clientId: owner._id,
      reason: 'Not needed yet',
    });
    expect(rejected.status).toBe('rejected');

    // Cannot approve rejected request
    await expect(
      approveCollectionRequest({ approvalId: rejected._id, clientId: owner._id })
    ).rejects.toThrow(/rejected/i);

    // Exceeding project budget (25) must throw BUDGET_EXCEEDED
    const fItems = [];
    for (let i = 0; i < 4; i++) {
      fItems.push(await CrawlFrontierItem.create({
        projectId: project._id,
        clientId: owner._id,
        url: `https://example.com/p-${i}`,
        canonicalUrl: `https://example.com/p-${i}`,
        domain: 'example.com',
        depth: 1,
        selected: true,
        status: 'selected',
      }));
    }
    await expect(
      requestCollectionApproval({
        projectId: project._id,
        clientId: owner._id,
        actionType: 'collect_selected_links',
        title: 'Over budget',
        frontierItemIds: fItems.map(f => f._id),
        customEstimatedCredits: 40,
      })
    ).rejects.toThrow(/budget/i);

    // Attacker blocked from reading or invoking tools on owner's project
    await expect(
      invokeAgentTool({
        projectId: project._id,
        clientId: attacker._id,
        toolName: 'SearchCollection',
        params: { query: 'test' },
      })
    ).rejects.toThrow(/not found/i);

    // Arbitrary / unallowlisted tool rejected with 403
    await expect(
      invokeAgentTool({
        projectId: project._id,
        clientId: owner._id,
        toolName: 'ExecuteShellCommand',
        params: { cmd: 'rm -rf /' },
      })
    ).rejects.toThrow(/unauthorized/i);
  });

  it('produces source-cited facts separated from interpretations, detects source disagreements, and falls back honestly when AI provider fails', async () => {
    const { project } = await createResearchProject({
      clientId: owner._id,
      body: {
        title: 'Pakistan Store Comparison',
        objective: 'Compare smartphone pricing across stores and report discrepancies.',
        startUrl: 'https://example.com/',
        targetRegion: 'Pakistan',
        maxCreditBudget: 150,
      },
    });
    createdProjectIds.push(project._id);

    const d1 = await CollectedDocument.create({
      projectId: project._id,
      clientId: owner._id,
      sourceUrl: 'https://store1.example.com/a55',
      finalUrl: 'https://store1.example.com/a55',
      canonicalUrl: 'https://store1.example.com/a55',
      domain: 'store1.example.com',
      documentType: 'html',
      title: 'Store 1 Galaxy A55',
      headings: [{ level: 'h1', text: 'Pricing', anchorId: 'pricing' }],
      paragraphs: [{ headingRef: 'Pricing', text: 'Samsung Galaxy A55 is priced at PKR 139,999 in Pakistan.' }],
      extractedRecords: [{ name: 'Samsung Galaxy A55', price: '139999', currency: 'PKR' }],
      plainText: 'Samsung Galaxy A55 is priced at PKR 139,999 in Pakistan.',
      wordCount: 10,
      executedAt: new Date(),
    });
    const d2 = await CollectedDocument.create({
      projectId: project._id,
      clientId: owner._id,
      sourceUrl: 'https://store2.example.com/a55',
      finalUrl: 'https://store2.example.com/a55',
      canonicalUrl: 'https://store2.example.com/a55',
      domain: 'store2.example.com',
      documentType: 'html',
      title: 'Store 2 Galaxy A55',
      headings: [{ level: 'h1', text: 'Retail Listing', anchorId: 'retail' }],
      paragraphs: [{ headingRef: 'Retail Listing', text: 'Samsung Galaxy A55 is listed at PKR 144,500.' }],
      extractedRecords: [{ name: 'Samsung Galaxy A55', price: '144500', currency: 'PKR' }],
      plainText: 'Samsung Galaxy A55 is listed at PKR 144,500.',
      wordCount: 9,
      executedAt: new Date(),
    });

    const cmp = compareCollectedSources([d1, d2]);
    expect(cmp.disagreements.length).toBe(1);
    expect(cmp.disagreements[0]).toContain('139999');
    expect(cmp.disagreements[0]).toContain('144500');

    const planSession = await createResearchPlanForObjective({ projectId: project._id, clientId: owner._id });
    expect(planSession.researchPlan.length).toBeGreaterThanOrEqual(4);

    // Hybrid AI graceful fallback when external endpoint fails
    const failedAi = await generateHybridCompletion({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      localFallbackFn: () => ({ text: 'Local cited answer' }),
      overrideConfig: {
        provider: 'openai_compatible',
        baseUrl: 'http://127.0.0.1:59999/v1',
        apiKey: 'fake-key',
        timeoutMs: 800,
        maxRetries: 0,
      },
    });
    expect(failedAi.providerMode).toBe('local_deterministic');
    expect(failedAi.fallbackReason).toMatch(/failed/i);

    const qa = await askResearchAgent({
      projectId: project._id,
      clientId: owner._id,
      question: 'What is the Galaxy A55 price and do sources disagree?',
    });
    expect(qa.reply.structuredEvidence.facts.length).toBeGreaterThanOrEqual(2);
    expect(qa.reply.structuredEvidence.disagreements.length).toBe(1);
    expect(qa.reply.citations.some(c => c.url === 'https://store1.example.com/a55')).toBe(true);
    expect(qa.reply.citations.some(c => c.url === 'https://store2.example.com/a55')).toBe(true);

    // Unrelated query with zero matching collected facts must report missing evidence honestly
    const missingQa = await askResearchAgent({
      projectId: project._id,
      clientId: owner._id,
      question: 'What is the nuclear reactor output of Jupiter?',
    });
    expect(missingQa.reply.structuredEvidence.facts.length).toBe(0);
    expect(missingQa.reply.structuredEvidence.missingEvidence[0]).toMatch(/directly matched/i);

    // Complex multi-page comparative instruction must gather facts across sources and highlight conflicts (Phase H)
    const complexQa = await askResearchAgent({
      projectId: project._id,
      clientId: owner._id,
      question: 'Compare the information from these five pages, identify differences, extract important facts, explain conflicting information, and create a professional report with sources.',
    });
    expect(complexQa.reply.structuredEvidence.facts.length).toBeGreaterThanOrEqual(2);
    expect(complexQa.reply.citations.some(c => c.url === 'https://store1.example.com/a55')).toBe(true);
    expect(complexQa.reply.citations.some(c => c.url === 'https://store2.example.com/a55')).toBe(true);
    expect(complexQa.reply.structuredEvidence.disagreements.length).toBe(1);

    // Cancelling a pending approval restores project.status from awaiting_approval -> awaiting_selection (Phase H)
    const cancelApp = await requestCollectionApproval({
      projectId: project._id,
      clientId: owner._id,
      actionType: 'discover_links',
      title: 'Cancel transition check',
    });
    expect((await ResearchProject.findById(project._id)).status).toBe('awaiting_approval');
    await cancelCollectionRequest({ approvalId: cancelApp._id, clientId: owner._id });
    expect((await ResearchProject.findById(project._id)).status).toBe('awaiting_selection');
  });
});
