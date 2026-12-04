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
import { connectNode, disconnectNode } from '../services/socketService.js';
import { createResearchProject } from '../services/intelligenceCollectionService.js';
import { AGENT_TOOL_DECLARATIONS } from '../services/intelligenceAgentTools.js';
import { ALLOWED_AGENT_TOOLS, invokeAgentTool } from '../services/intelligenceAgentService.js';
import {
  REGISTERED_TOOL_NAMES,
  getToolCatalog,
  validateToolArguments,
  withToolTimeout,
} from '../services/intelligenceToolRegistry.js';

describe('intelligenceToolRegistry & backend tool enforcement', () => {
  let owner;
  let attacker;
  let nodeOwner;
  let onlineNode;
  const createdProjectIds = [];

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    await CollectedDocument.syncIndexes();
    const suffix = `reg-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    owner = await User.create({
      name: 'Reg Owner',
      email: `reg-owner-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    attacker = await User.create({
      name: 'Reg Attacker',
      email: `reg-attacker-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    nodeOwner = await User.create({
      name: 'Reg Node Owner',
      email: `reg-node-${suffix}@netshare.test`,
      password: 'Password123!',
      role: 'node_participant',
      isVerified: true,
    });
    await Wallet.create({ userId: owner._id, balance: 300, spentCredits: 0 });
    await Wallet.create({ userId: attacker._id, balance: 300, spentCredits: 0 });
    await Wallet.create({ userId: nodeOwner._id, balance: 0, earnedCredits: 0, withdrawableCredits: 0 });

    onlineNode = await NodeDevice.create({
      userId: nodeOwner._id,
      deviceName: `Reg Node ${suffix}`,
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

  it('keeps registry names, catalog metadata, validation, and timeout helpers consistent', async () => {
    expect([...REGISTERED_TOOL_NAMES]).toEqual([...ALLOWED_AGENT_TOOLS]);
    for (const decl of AGENT_TOOL_DECLARATIONS) {
      expect(REGISTERED_TOOL_NAMES).toContain(decl.name);
    }

    const catalog = getToolCatalog();
    expect(catalog.length).toBe(REGISTERED_TOOL_NAMES.length);
    for (const item of catalog) {
      expect(item.category).toBeTruthy();
      expect(item.costModel?.type).toBeTruthy();
      expect(item.timeoutMs).toBeGreaterThan(0);
    }

    for (const paidName of ['DiscoverLinks', 'CollectWebPage', 'DiscoverAndCollectLinks', 'RunPageInspection', 'CheckSslCertificate']) {
      const def = catalog.find(t => t.name === paidName);
      expect(def?.costModel?.approvalRequired).toBe(true);
      expect(def?.requiresDistributedNode).toBe(true);
    }

    expect(validateToolArguments('ExecuteShell', {}).code).toBe('TOOL_FORBIDDEN');
    expect(validateToolArguments('SearchCollection', {}).code).toBe('INVALID_TOOL_ARGUMENTS');
    expect(validateToolArguments('SearchCollection', { query: 'laptop', limit: 'abc' }).code).toBe('INVALID_TOOL_ARGUMENTS');

    const coerced = validateToolArguments('SearchCollection', { query: 'laptop', limit: '5', extraInjectedField: true });
    expect(coerced.ok).toBe(true);
    expect(coerced.value.limit).toBe(5);
    expect(coerced.strippedKeys).toContain('extraInjectedField');

    const tooLong = validateToolArguments('SearchCollection', { query: 'x'.repeat(5000) });
    expect(tooLong.ok).toBe(false);
    expect(tooLong.code).toBe('INVALID_TOOL_ARGUMENTS');

    await expect(
      withToolTimeout(new Promise(() => {}), 20, 'SlowTool')
    ).rejects.toMatchObject({ code: 'TOOL_TIMEOUT', status: 504 });
  });

  it('enforces tool authorization, SSRF rejection, cross-client ownership, and argument validation in DB flow', async () => {
    const { project } = await createResearchProject({
      clientId: owner._id,
      body: {
        title: 'Tool Registry DB Test',
        objective: 'Verify tool validation and security boundaries.',
        startUrl: 'https://example.com/pricing',
        targetRegion: 'Pakistan',
        maxPages: 5,
        maxCreditBudget: 80,
      },
    });
    createdProjectIds.push(project._id);

    await expect(
      invokeAgentTool({ projectId: project._id, clientId: owner._id, toolName: 'ExecuteShell', params: {} })
    ).rejects.toMatchObject({ status: 403, code: 'TOOL_FORBIDDEN' });

    for (const unsafeUrl of ['http://169.254.169.254/latest/meta-data', 'file:///etc/passwd', 'http://127.0.0.1:8000/']) {
      await expect(
        invokeAgentTool({ projectId: project._id, clientId: owner._id, toolName: 'CollectWebPage', params: { url: unsafeUrl } })
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(await CollectionApproval.countDocuments({ projectId: project._id })).toBe(0);

    await expect(
      invokeAgentTool({ projectId: project._id, clientId: attacker._id, toolName: 'SearchCollection', params: { query: 'pricing' } })
    ).rejects.toMatchObject({ status: 404, code: 'PROJECT_NOT_FOUND' });

    await expect(
      invokeAgentTool({ projectId: project._id, clientId: owner._id, toolName: 'SearchCollection', params: {} })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_TOOL_ARGUMENTS' });
  });
});
