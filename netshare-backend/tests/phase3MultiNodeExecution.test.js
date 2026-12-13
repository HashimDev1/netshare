import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

vi.mock('../services/socketService.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isNodeConnected: vi.fn(() => true),
  };
});
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import CreditTransaction from '../models/CreditTransaction.js';
import {
  ALLOCATION_STRATEGIES,
  createGroupExecutions,
  getExecutionGroupSummary,
  getSiblingGroupConstraints,
  planChildGroupSpecs,
} from '../services/multiNodeExecutionService.js';
import { rankEligibleNodes } from '../services/taskAllocationService.js';

let clientUser;
let owner1;
let owner2;
let owner3;
let nodeA_sharedIp;
let nodeB_sharedIp;
let nodeC_distinctIp;
const createdTaskIds = [];
const createdNodeIds = [];

describe('NetShare 3.0 Phase 3 — Multi-Node Execution & Network Diversity', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    for (const model of [User, Wallet, NodeDevice, TestingTask, TaskResult, CreditTransaction]) {
      await model.init();
    }
    const suffix = new mongoose.Types.ObjectId();
    [clientUser, owner1, owner2, owner3] = await User.create([
      { name: 'Phase3 Client', email: `p3_client_${suffix}@test.io`, password: 'fixture', role: 'platform_client', isVerified: true, status: 'active' },
      { name: 'Node Owner 1', email: `p3_n1_${suffix}@test.io`, password: 'fixture', role: 'node_participant', isVerified: true, status: 'active' },
      { name: 'Node Owner 2', email: `p3_n2_${suffix}@test.io`, password: 'fixture', role: 'node_participant', isVerified: true, status: 'active' },
      { name: 'Node Owner 3', email: `p3_n3_${suffix}@test.io`, password: 'fixture', role: 'node_participant', isVerified: true, status: 'active' },
    ]);
    await Wallet.create({ userId: clientUser._id, balance: 500 });

    const now = new Date();
    const tenMinsLater = new Date(Date.now() + 600_000);
    [nodeA_sharedIp, nodeB_sharedIp, nodeC_distinctIp] = await NodeDevice.create([
      {
        userId: owner1._id,
        deviceName: 'Phone A WiFi',
        region: 'Pakistan',
        countryCode: 'PK',
        countryName: 'Pakistan',
        egressIp: '203.0.113.10',
        egressCountryCode: 'PK',
        egressCountryName: 'Pakistan',
        egressVerified: true,
        egressDetectionMethod: 'backend_http_egress',
        geoConfidence: 'high',
        egressDetectedAt: now,
        egressExpiresAt: tenMinsLater,
        lastNetworkType: 'wifi',
        status: 'active',
        healthScore: 98,
        reliabilityScore: 98,
        bandwidthLimitMB: 1000,
        maxConcurrentTasks: 2,
        currentActiveTasks: 0,
        lastSeenAt: now,
      },
      {
        userId: owner2._id,
        deviceName: 'Phone B Same NAT',
        region: 'Pakistan',
        countryCode: 'PK',
        countryName: 'Pakistan',
        egressIp: '203.0.113.10',
        egressCountryCode: 'PK',
        egressCountryName: 'Pakistan',
        egressVerified: true,
        egressDetectionMethod: 'backend_http_egress',
        geoConfidence: 'high',
        egressDetectedAt: now,
        egressExpiresAt: tenMinsLater,
        lastNetworkType: 'wifi',
        status: 'active',
        healthScore: 97,
        reliabilityScore: 97,
        bandwidthLimitMB: 1000,
        maxConcurrentTasks: 2,
        currentActiveTasks: 0,
        lastSeenAt: now,
      },
      {
        userId: owner3._id,
        deviceName: 'Phone C Cellular 4G',
        region: 'Pakistan',
        countryCode: 'PK',
        countryName: 'Pakistan',
        egressIp: '198.51.100.44',
        egressCountryCode: 'PK',
        egressCountryName: 'Pakistan',
        egressVerified: true,
        egressDetectionMethod: 'backend_http_egress',
        geoConfidence: 'high',
        egressDetectedAt: now,
        egressExpiresAt: tenMinsLater,
        lastNetworkType: 'cellular',
        status: 'active',
        healthScore: 90,
        reliabilityScore: 90,
        bandwidthLimitMB: 1000,
        maxConcurrentTasks: 2,
        currentActiveTasks: 0,
        lastSeenAt: now,
      },
    ]);
    createdNodeIds.push(nodeA_sharedIp._id, nodeB_sharedIp._id, nodeC_distinctIp._id);
  });

  afterAll(async () => {
    if (createdTaskIds.length > 0) {
      await TaskResult.deleteMany({ taskId: { $in: createdTaskIds } });
      await CreditTransaction.deleteMany({ taskId: { $in: createdTaskIds } });
      await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
    }
    if (createdNodeIds.length > 0) await NodeDevice.deleteMany({ _id: { $in: createdNodeIds } });
    const uIds = [clientUser?._id, owner1?._id, owner2?._id, owner3?._id].filter(Boolean);
    if (uIds.length > 0) {
      await Wallet.deleteMany({ userId: { $in: uIds } });
      await User.deleteMany({ _id: { $in: uIds } });
    }
    await mongoose.disconnect();
  });

  it('plans child tasks cleanly across same-country multi-node, cross-country verification, and distributed URL workloads', () => {
    const sameCountry = planChildGroupSpecs({
      strategy: ALLOCATION_STRATEGIES.MULTI_NODE_VERIFICATION,
      targetUrl: 'https://example.com',
      targetRegion: 'Pakistan',
      nodeCount: 3,
      preferredNetworkTypes: ['wifi', 'cellular'],
    });
    expect(sameCountry.length).toBe(3);
    expect(sameCountry.every((s) => s.targetRegion === 'Pakistan')).toBe(true);

    const multiCountry = planChildGroupSpecs({
      strategy: ALLOCATION_STRATEGIES.MULTI_NODE_VERIFICATION,
      targetUrl: 'https://example.com',
      targetRegions: ['Pakistan', 'UAE', 'USA'],
    });
    expect(multiCountry.length).toBe(3);
    expect(multiCountry.map((s) => s.targetRegion)).toEqual(['Pakistan', 'UAE', 'USA']);

    const workload = planChildGroupSpecs({
      strategy: ALLOCATION_STRATEGIES.DISTRIBUTED_WORKLOAD,
      targetUrls: [
        'https://store.example.com/item-1',
        'https://store.example.com/item-2',
        'https://other.example.org/p1',
      ],
      targetRegions: ['Pakistan', 'USA'],
    });
    expect(workload.length).toBe(3);
    expect(workload[0].workloadTotal).toBe(3);
    expect(workload.map((w) => w.targetUrl)).toEqual([
      'https://store.example.com/item-1',
      'https://store.example.com/item-2',
      'https://other.example.org/p1',
    ]);
  });

  it('prevents same-device double assignment and prioritizes independent networks over shared-IP siblings', async () => {
    const groupRes = await createGroupExecutions({
      clientId: clientUser._id,
      serviceType: 'performance_testing',
      targetUrl: 'https://example.com',
      targetRegion: 'Pakistan',
      allocationStrategy: ALLOCATION_STRATEGIES.MULTI_NODE_VERIFICATION,
      nodeCount: 2,
    });
    expect(groupRes.tasks.length).toBe(2);
    for (const t of groupRes.tasks) createdTaskIds.push(t._id);

    // Simulate child #1 claimed by nodeA (IP 203.0.113.10, WiFi)
    await TestingTask.updateOne(
      { _id: groupRes.tasks[0]._id },
      { $set: { assignedNodeId: nodeA_sharedIp._id, status: 'assigned' } }
    );

    const constraints = await getSiblingGroupConstraints(groupRes.tasks[1]);
    expect(constraints.excludeNodeIds).toContain(String(nodeA_sharedIp._id));
    expect(constraints.avoidNetworkIps).toContain('203.0.113.10');

    const ranking = await rankEligibleNodes('Pakistan', {
      excludeNodeIds: constraints.excludeNodeIds,
      avoidNetworkIps: constraints.avoidNetworkIps,
      avoidUserIds: constraints.avoidUserIds,
      enableMl: false,
      enableShadowMl: false,
    });
    // Node A is excluded completely; Node C (distinct IP 198.51.100.44) must rank ahead of Node B (shared IP 203.0.113.10)
    const rankedIds = ranking.nodes.map((n) => String(n._id));
    expect(rankedIds).not.toContain(String(nodeA_sharedIp._id));
    expect(rankedIds[0]).toBe(String(nodeC_distinctIp._id));
    expect(rankedIds[1]).toBe(String(nodeB_sharedIp._id));
  });

  it('creates distributed workloads cleanly and computes partial-success parent group summary', async () => {
    const dist = await createGroupExecutions({
      clientId: clientUser._id,
      serviceType: 'accessibility_testing',
      targetUrls: ['https://a.example.com/1', 'https://a.example.com/2', 'https://b.example.org/3'],
      targetRegion: 'Pakistan',
      allocationStrategy: ALLOCATION_STRATEGIES.DISTRIBUTED_WORKLOAD,
    });
    expect(dist.tasks.length).toBe(3);
    for (const t of dist.tasks) createdTaskIds.push(t._id);

    // Mark child 1 settled, child 2 failed/refunded, child 3 running -> verify partial success & per-domain active count
    await TestingTask.updateOne(
      { _id: dist.tasks[0]._id },
      { $set: { status: 'settled', settlementStatus: 'settled', assignedNodeId: nodeA_sharedIp._id } }
    );
    await TestingTask.updateOne(
      { _id: dist.tasks[1]._id },
      { $set: { status: 'failed', settlementStatus: 'refunded', resultSummary: { message: 'HTTP 503' } } }
    );
    await TestingTask.updateOne(
      { _id: dist.tasks[2]._id },
      { $set: { status: 'running', assignedNodeId: nodeC_distinctIp._id } }
    );
    await TaskResult.create({
      taskId: dist.tasks[0]._id,
      nodeId: nodeA_sharedIp._id,
      clientId: clientUser._id,
      nodeUserId: owner1._id,
      serviceType: 'accessibility_testing',
      targetUrl: dist.tasks[0].targetUrl,
      success: true,
      statusCode: 200,
      latencyMs: 145,
      observedExitCountry: 'Pakistan',
      observedNetworkType: 'wifi',
    });

    const domainCheck = await getSiblingGroupConstraints({
      executionGroupId: dist.executionGroupId,
      _id: dist.tasks[1]._id,
      targetUrl: 'https://b.example.org/another',
      allocationStrategy: ALLOCATION_STRATEGIES.DISTRIBUTED_WORKLOAD,
    });
    expect(domainCheck.sameDomainActiveCount).toBe(1);

    const summary = await getExecutionGroupSummary(dist.executionGroupId, clientUser);
    expect(summary.plannedCount).toBe(3);
    expect(summary.completedCount).toBe(1);
    expect(summary.failedCount).toBe(1);
    expect(summary.partialSuccess).toBe(true);
    expect(summary.status).toBe('in_progress');
    expect(summary.distinctNodeCount).toBe(2);
    expect(summary.billing.totalRefundedCredits).toBe(dist.tasks[1].estimatedCost);
  });
});
