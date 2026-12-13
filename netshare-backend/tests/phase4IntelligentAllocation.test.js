import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';

vi.mock('../services/socketService.js', () => ({
  isNodeConnected: vi.fn(() => true),
  connectNode: vi.fn(),
  disconnectNode: vi.fn(),
  updateConnectedNodeSnapshot: vi.fn(),
  getConnectedNodeIds: vi.fn(() => []),
  initSocket: vi.fn(),
  getIO: vi.fn(() => null),
}));

vi.mock('../services/webrtcPeerService.js', () => ({
  createPeer: vi.fn(),
  createOffer: vi.fn(),
  setRemoteAnswer: vi.fn(),
  addRemoteIceCandidate: vi.fn(),
  sendMessage: vi.fn(),
  closePeer: vi.fn(),
  getPeerCandidatePair: vi.fn(),
}));

const { enqueueTaskMock } = vi.hoisted(() => ({
  enqueueTaskMock: vi.fn(async (task) => ({ queued: true, taskId: String(task?._id || '') })),
}));

vi.mock('../services/taskQueueService.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    enqueueTask: enqueueTaskMock,
    markTaskSettledInQueue: vi.fn(),
  };
});

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import RoutingSession from '../models/RoutingSession.js';
import {
  isAllocationEligible,
  nodeSupportsService,
  passesParticipationRestrictions,
  calculateNodeScore,
  rankEligibleNodes,
} from '../services/taskAllocationService.js';
import { claimTaskOnNode } from '../services/allocationClaimService.js';
import { createRoutingSession, transitionRoutingSession } from '../services/routingSessionService.js';
import { abortAndroidRoutesForNode } from '../services/secureTaskRoutingService.js';
import { deductCredits } from '../services/walletService.js';

const buildHealthyNodeDoc = (userId, overrides = {}) => ({
  userId,
  deviceName: 'Pixel-Test',
  region: 'Pakistan',
  countryCode: 'PK',
  countryName: 'Pakistan',
  egressVerified: true,
  egressCountryCode: 'PK',
  egressCountryName: 'Pakistan',
  egressDetectionMethod: 'backend_http_egress',
  egressDetectedAt: new Date(),
  egressExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
  geoConfidence: 'high',
  geoDetectionMethod: 'backend_http_egress',
  geoProvider: 'netshare-backend',
  status: 'active',
  bandwidthLimitMB: 2048,
  usedBandwidthMB: 100,
  currentActiveTasks: 0,
  maxConcurrentTasks: 2,
  latencyMs: 65,
  reliabilityScore: 96,
  successRate: 97,
  healthScore: 0.98,
  networkStabilityScore: 95,
  recentNetworkChanges: 0,
  lastSeenAt: new Date(),
  lastNetworkType: 'wifi',
  batteryLevel: 82,
  isCharging: false,
  batterySaverActive: false,
  minBatteryPercent: 15,
  wifiOnly: false,
  allowBackgroundParticipation: true,
  appVersion: '2.2.0',
  supportedServices: ['PUBLIC_DATA_FETCH', 'BROWSER_PAGE_INSPECT', 'performance_testing', 'accessibility_testing'],
  ...overrides,
});

describe('NetShare 3.0 Phase 4 — Intelligent Node Allocation', () => {
  let clientUser;
  let ownerA;
  let ownerB;

  beforeAll(async () => {
    const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27019/netshare_phase4_test?replicaSet=netshareTestRs';
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(uri);
    }
  });

  afterAll(async () => {
    await Promise.all([
      User.deleteMany({}),
      Wallet.deleteMany({}),
      NodeDevice.deleteMany({}),
      TestingTask.deleteMany({}),
      RoutingSession.deleteMany({}),
    ]);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    enqueueTaskMock.mockClear();
    await Promise.all([
      User.deleteMany({}),
      Wallet.deleteMany({}),
      NodeDevice.deleteMany({}),
      TestingTask.deleteMany({}),
      RoutingSession.deleteMany({}),
    ]);

    clientUser = await User.create({
      name: 'Client One',
      email: 'client-phase4@example.com',
      password: 'Password123!',
      role: 'platform_client',
      status: 'active',
      isVerified: true,
    });
    await Wallet.create({
      userId: clientUser._id,
      balance: 200,
      purchasedCredits: 200,
    });

    ownerA = await User.create({
      name: 'Node Owner A',
      email: 'owner-a-phase4@example.com',
      password: 'Password123!',
      role: 'node_participant',
      status: 'active',
      isVerified: true,
    });
    ownerB = await User.create({
      name: 'Node Owner B',
      email: 'owner-b-phase4@example.com',
      password: 'Password123!',
      role: 'node_participant',
      status: 'active',
      isVerified: true,
    });
  });

  it('enforces battery, charging, wifiOnly, background consent, appVersion, and service capability rules', async () => {
    const lowBatteryNotCharging = await NodeDevice.create(
      buildHealthyNodeDoc(ownerA._id, { batteryLevel: 10, minBatteryPercent: 15, isCharging: false })
    );
    expect(passesParticipationRestrictions(lowBatteryNotCharging)).toBe(false);
    expect(isAllocationEligible(lowBatteryNotCharging, 'Pakistan', Date.now())).toBe(false);

    const lowBatteryCharging = await NodeDevice.create(
      buildHealthyNodeDoc(ownerB._id, { batteryLevel: 10, minBatteryPercent: 15, isCharging: true })
    );
    expect(passesParticipationRestrictions(lowBatteryCharging)).toBe(true);
    expect(isAllocationEligible(lowBatteryCharging, 'Pakistan', Date.now())).toBe(true);

    const wifiOnlyOnCellular = buildHealthyNodeDoc(ownerA._id, {
      wifiOnly: true,
      lastNetworkType: 'cellular',
      _id: new mongoose.Types.ObjectId(),
    });
    expect(passesParticipationRestrictions(wifiOnlyOnCellular)).toBe(false);

    const backgroundPaused = buildHealthyNodeDoc(ownerA._id, {
      allowBackgroundParticipation: false,
      _id: new mongoose.Types.ObjectId(),
    });
    expect(passesParticipationRestrictions(backgroundPaused)).toBe(false);

    const limitedServiceNode = buildHealthyNodeDoc(ownerA._id, {
      appVersion: '1.4.0',
      supportedServices: ['PUBLIC_DATA_FETCH'],
      _id: new mongoose.Types.ObjectId(),
    });
    expect(nodeSupportsService(limitedServiceNode, 'PUBLIC_DATA_FETCH')).toBe(true);
    expect(nodeSupportsService(limitedServiceNode, 'BROWSER_PAGE_INSPECT')).toBe(false);
    expect(nodeSupportsService(limitedServiceNode, 'PUBLIC_DATA_FETCH', { minAppVersion: '2.0.0' })).toBe(false);

    const legacyCompatNode = buildHealthyNodeDoc(ownerA._id, {
      supportedServices: [],
      _id: new mongoose.Types.ObjectId(),
    });
    expect(nodeSupportsService(legacyCompatNode, 'PUBLIC_DATA_FETCH')).toBe(true);
  });

  it('ranks stable high-reliability charging nodes higher and gates ML when real training samples are insufficient', async () => {
    const stableNode = await NodeDevice.create(
      buildHealthyNodeDoc(ownerA._id, {
        deviceName: 'Stable-Charging',
        reliabilityScore: 98,
        successRate: 99,
        latencyMs: 35,
        networkStabilityScore: 99,
        recentNetworkChanges: 0,
        isCharging: true,
      })
    );
    const flappingNode = await NodeDevice.create(
      buildHealthyNodeDoc(ownerB._id, {
        deviceName: 'Flapping-BatterySaver',
        reliabilityScore: 76,
        successRate: 80,
        latencyMs: 210,
        networkStabilityScore: 42,
        recentNetworkChanges: 6,
        batterySaverActive: true,
        isCharging: false,
      })
    );

    const stableScore = await calculateNodeScore(stableNode, 'Pakistan');
    const flappingScore = await calculateNodeScore(flappingNode, 'Pakistan');
    expect(stableScore.score).toBeGreaterThan(flappingScore.score);
    expect(stableScore.metrics.networkStabilityScore).toBeGreaterThan(flappingScore.metrics.networkStabilityScore);

    const ranked = await rankEligibleNodes('Pakistan', {
      serviceType: 'PUBLIC_DATA_FETCH',
      enableMl: true,
      realTrainingSamples: 10,
    });
    expect(ranked.source).toBe('JS fallback');
    expect(ranked.allocationMetadata.rankingEngine).toBe('analytical_js_fallback');
    expect(ranked.allocationMetadata.fallbackReason).toMatch(/Insufficient real training samples/i);
    expect(String(ranked.nodes[0]._id)).toBe(String(stableNode._id));
  });

  it('prevents concurrent race overbooking and rejects participation-restricted claims inside atomic transaction', async () => {
    const singleSlotNode = await NodeDevice.create(
      buildHealthyNodeDoc(ownerA._id, { maxConcurrentTasks: 1, currentActiveTasks: 0 })
    );
    const [task1, task2] = await TestingTask.create([
      {
        clientId: clientUser._id,
        targetUrl: 'https://example.com',
        serviceType: 'PUBLIC_DATA_FETCH',
        targetRegion: 'Pakistan',
        executionLimit: 1,
        estimatedCost: 12,
      },
      {
        clientId: clientUser._id,
        targetUrl: 'https://example.org',
        serviceType: 'PUBLIC_DATA_FETCH',
        targetRegion: 'Pakistan',
        executionLimit: 1,
        estimatedCost: 12,
      },
    ]);

    const claims = await Promise.all([
      claimTaskOnNode(task1._id, singleSlotNode._id, 'Pakistan'),
      claimTaskOnNode(task2._id, singleSlotNode._id, 'Pakistan'),
    ]);
    const succeeded = claims.filter(Boolean);
    expect(succeeded).toHaveLength(1);

    const updatedNode = await NodeDevice.findById(singleSlotNode._id).lean();
    expect(updatedNode.currentActiveTasks).toBe(1);
    expect(updatedNode.status).toBe('busy');

    const wifiOnlyNode = await NodeDevice.create(
      buildHealthyNodeDoc(ownerB._id, {
        wifiOnly: true,
        lastNetworkType: 'cellular',
        maxConcurrentTasks: 2,
      })
    );
    const blockedTask = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: 'https://example.net',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 12,
    });
    const blockedClaim = await claimTaskOnNode(blockedTask._id, wifiOnlyNode._id, 'Pakistan');
    expect(blockedClaim).toBeNull();
  });

  it('recovers unstarted assigned task on node disconnect up to bounded retries and refunds after limit exhausted', async () => {
    const node = await NodeDevice.create(
      buildHealthyNodeDoc(ownerA._id, { maxConcurrentTasks: 2, currentActiveTasks: 0 })
    );
    const task = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: 'https://example.com',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 12,
      maxRecoveryAttempts: 2,
    });
    await deductCredits({
      userId: clientUser._id,
      taskId: task._id,
      amount: 12,
      description: 'Reserve credits for test task',
      idempotencyKey: `test-reserve-${task._id}`,
    });

    // Attempt 1: assign & disconnect before execution starts -> re-queued
    await claimTaskOnNode(task._id, node._id, 'Pakistan');
    const r1 = await createRoutingSession({ taskId: task._id, nodeId: node._id, clientId: clientUser._id });
    await transitionRoutingSession(r1.session._id, 'negotiating', { reason: 'offer_sent' });
    await abortAndroidRoutesForNode(node._id, 'node_disconnected');

    let taskState = await TestingTask.findById(task._id).lean();
    let nodeState = await NodeDevice.findById(node._id).lean();
    let walletState = await Wallet.findOne({ userId: clientUser._id }).lean();
    expect(taskState.status).toBe('pending');
    expect(taskState.assignedNodeId).toBeNull();
    expect(taskState.recoveryAttempts).toBe(1);
    expect(nodeState.currentActiveTasks).toBe(0);
    expect(walletState.balance).toBe(188);
    expect(enqueueTaskMock).toHaveBeenCalledTimes(1);

    // Attempt 2: re-assign & disconnect before execution starts -> re-queued again
    await claimTaskOnNode(task._id, node._id, 'Pakistan');
    const r2 = await createRoutingSession({ taskId: task._id, nodeId: node._id, clientId: clientUser._id });
    await transitionRoutingSession(r2.session._id, 'negotiating', { reason: 'offer_sent' });
    await abortAndroidRoutesForNode(node._id, 'node_disconnected');

    taskState = await TestingTask.findById(task._id).lean();
    expect(taskState.status).toBe('pending');
    expect(taskState.recoveryAttempts).toBe(2);
    expect(enqueueTaskMock).toHaveBeenCalledTimes(2);

    // Attempt 3: retries exhausted -> must terminally fail, release capacity, and refund credits
    await claimTaskOnNode(task._id, node._id, 'Pakistan');
    const r3 = await createRoutingSession({ taskId: task._id, nodeId: node._id, clientId: clientUser._id });
    await transitionRoutingSession(r3.session._id, 'negotiating', { reason: 'offer_sent' });
    await abortAndroidRoutesForNode(node._id, 'node_disconnected');

    taskState = await TestingTask.findById(task._id).lean();
    nodeState = await NodeDevice.findById(node._id).lean();
    walletState = await Wallet.findOne({ userId: clientUser._id }).lean();
    expect(taskState.status).toBe('failed');
    expect(taskState.recoveryAttempts).toBe(2);
    expect(nodeState.currentActiveTasks).toBe(0);
    expect(walletState.balance).toBe(200);
    expect(enqueueTaskMock).toHaveBeenCalledTimes(2);
  });
});
