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
import { connectNode, disconnectNode } from '../services/socketService.js';
import { createResearchProject } from '../services/intelligenceCollectionService.js';
import { buildProjectEvidence, deriveResearchRunState } from '../services/intelligenceEvidenceService.js';

describe('intelligenceEvidenceService & derived research state machine', () => {
  let owner;
  let attacker;
  let nodeOwner;
  let onlineNode;
  const createdProjectIds = [];

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    await CollectedDocument.syncIndexes();
    const suffix = `ev-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    owner = await User.create({
      name: 'Ev Owner',
      email: `ev-owner-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    attacker = await User.create({
      name: 'Ev Attacker',
      email: `ev-attacker-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    nodeOwner = await User.create({
      name: 'Ev Node Owner',
      email: `ev-node-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'node_participant',
      isVerified: true,
    });
    await Wallet.create({ userId: owner._id, balance: 300, spentCredits: 0 });
    await Wallet.create({ userId: attacker._id, balance: 300, spentCredits: 0 });
    await Wallet.create({ userId: nodeOwner._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0 });

    onlineNode = await NodeDevice.create({
      userId: nodeOwner._id,
      deviceName: `Ev Node ${suffix}`,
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
      healthScore: 0.99,
      reliabilityScore: 99,
      latencyMs: 35,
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
      id: `sock-${suffix}`,
      connected: true,
      join: () => {},
      leave: () => {},
      emit: () => {},
      disconnect: () => {},
      handshake: { headers: {}, address: '' },
      user: nodeOwner,
    }, onlineNode);
  });

  afterAll(async () => {
    if (onlineNode?._id) disconnectNode(String(onlineNode._id));
    if (createdProjectIds.length) {
      await TestingTask.deleteMany({ intelligenceProjectId: { $in: createdProjectIds } });
      await AgentSession.deleteMany({ projectId: { $in: createdProjectIds } });
      await CollectionApproval.deleteMany({ projectId: { $in: createdProjectIds } });
      await CollectedDocument.deleteMany({ projectId: { $in: createdProjectIds } });
      await CrawlFrontierItem.deleteMany({ projectId: { $in: createdProjectIds } });
      await ResearchProject.deleteMany({ _id: { $in: createdProjectIds } });
    }
    if (onlineNode?._id) await NodeDevice.deleteOne({ _id: onlineNode._id });
    for (const u of [owner, attacker, nodeOwner]) {
      if (u?._id) {
        await Wallet.deleteOne({ userId: u._id });
        await User.deleteOne({ _id: u._id });
      }
    }
    await mongoose.disconnect();
  });

  it('builds structured evidence items with masked provenance, quality meaning, and project ownership check', async () => {
    const { project } = await createResearchProject({
      clientId: owner._id,
      body: {
        title: 'Evidence Registry Test',
        objective: 'Collect laptop pricing evidence.',
        startUrl: 'https://example.com/laptops',
        targetRegion: 'Pakistan',
        maxPages: 5,
        maxCreditBudget: 80,
      },
    });
    createdProjectIds.push(project._id);

    const task = await TestingTask.create({
      clientId: owner._id,
      targetUrl: 'https://example.com/laptops',
      method: 'GET',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 8,
      status: 'completed',
      assignedNodeId: onlineNode._id,
      intelligenceProjectId: project._id,
    });

    await CollectedDocument.create({
      projectId: project._id,
      clientId: owner._id,
      taskId: task._id,
      sourceUrl: 'https://example.com/laptops',
      finalUrl: 'https://example.com/laptops',
      canonicalUrl: 'https://example.com/laptops',
      domain: 'example.com',
      documentType: 'html',
      httpStatus: 200,
      title: 'Example Laptop Store Pricing',
      description: 'Compare laptop prices starting at PKR 145,000 in stock.',
      paragraphs: [{ headingRef: 'Pricing', text: 'Core i5 Laptop PKR 145,000 in stock' }],
      wordCount: 380,
      assignedNodeId: onlineNode._id,
      observedExitCountry: 'Pakistan',
      observedExitCountryCode: 'PK',
      collectionSource: 'PUBLIC_DATA_FETCH',
    });

    const result = await buildProjectEvidence({ projectId: project._id, clientId: owner._id });
    expect(result.evidence.length).toBe(1);
    const ev = result.evidence[0];
    expect(ev.evidenceId).toMatch(/^EV-[0-9A-F]{8}$/);
    expect(ev.sourceUrl).toBe('https://example.com/laptops');
    expect(ev.taskId).toBe(String(task._id));
    expect(ev.collectionMethod).toBe('android_node_public_data_fetch');
    expect(ev.quality.level).toBe('high');
    expect(ev.quality.meaning).toContain('not a measure of factual accuracy');
    expect(ev.provenance.nodeRef).toBeTruthy();
    expect(ev.provenance.nodeRef).not.toBe(String(onlineNode._id));

    await expect(
      buildProjectEvidence({ projectId: project._id, clientId: attacker._id })
    ).rejects.toMatchObject({ status: 404, code: 'PROJECT_NOT_FOUND' });
  });

  it('derives accurate research lifecycle states from persisted runtime objects', () => {
    const baseProject = { status: 'draft' };
    expect(deriveResearchRunState({ project: { status: 'cancelled' } }).state).toBe('cancelled');
    expect(deriveResearchRunState({ project: baseProject, session: { runStatus: 'running' } }).state).toBe('analyzing');
    expect(deriveResearchRunState({ project: baseProject, approvals: [{ status: 'pending' }] }).state).toBe('awaiting_approval');
    expect(deriveResearchRunState({ project: baseProject, tasks: [{ status: 'pending' }] }).state).toBe('queued');
    expect(deriveResearchRunState({ project: baseProject, tasks: [{ status: 'running' }] }).state).toBe('running');
    expect(deriveResearchRunState({ project: { status: 'failed' }, docs: [] }).state).toBe('failed');
    expect(deriveResearchRunState({ project: { status: 'failed' }, docs: [{ _id: '1' }] }).state).toBe('partially_completed');
    expect(deriveResearchRunState({ project: baseProject, approvals: [{ status: 'expired', createdAt: new Date() }], docs: [] }).state).toBe('expired');
    expect(deriveResearchRunState({
      project: baseProject,
      session: { messages: [{ role: 'assistant', structuredAnalysis: { executiveSummary: 'Done' } }] },
      tasks: [{ status: 'completed' }],
    }).state).toBe('completed');
    expect(deriveResearchRunState({
      project: baseProject,
      session: { messages: [{ role: 'assistant', structuredAnalysis: { executiveSummary: 'Done' } }] },
      tasks: [{ status: 'failed' }],
    }).state).toBe('partially_completed');
    expect(deriveResearchRunState({ project: baseProject, session: { researchPlan: [{ stepNumber: 1 }] } }).state).toBe('planning');
    expect(deriveResearchRunState({ project: baseProject }).state).toBe('created');
  });
});
