import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: vi.fn().mockResolvedValue({ valid: true }),
}));

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import { createTask, estimateTaskCost } from '../controllers/taskController.js';
import {
  PAGE_LOAD_DEFAULT_BANDWIDTH_MB,
  PAGE_LOAD_PRICE_KEY,
  buildDefaultPolicySnapshot,
  calculatePrice,
} from '../services/pricingService.js';
import { passesPageLoadCapability } from '../services/taskAllocationService.js';
import { sanitizePageLoadCapability } from '../services/socketService.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const capableNode = overrides => ({
  lastNetworkType: 'wifi',
  externalVpnDetected: false,
  pageLoadCapability: {
    optedIn: true, wifiOnly: true, webViewVersion: '131.0.6778.39', webViewMajor: 131,
    reportedAt: new Date(NOW - 60_000),
  },
  ...overrides,
});

describe('page-load node capability', () => {
  it('sanitises the heartbeat capability and derives the WebView major version', () => {
    expect(sanitizePageLoadCapability({ optedIn: true, wifiOnly: false, webViewVersion: '131.0.6778.39' }))
      .toEqual({ optedIn: true, wifiOnly: false, webViewVersion: '131.0.6778.39', webViewMajor: 131 });
    expect(sanitizePageLoadCapability({ optedIn: true, webViewVersion: '$where' }))
      .toEqual({ optedIn: true, wifiOnly: true, webViewVersion: null, webViewMajor: null });
    expect(sanitizePageLoadCapability({ optedIn: 'yes' })).toBeNull();
    expect(sanitizePageLoadCapability(null)).toBeNull();
    expect(sanitizePageLoadCapability([])).toBeNull();
  });

  it('allocates only to opted-in nodes with a fresh, modern WebView report and the right network', () => {
    expect(passesPageLoadCapability(capableNode(), NOW)).toBe(true);
    expect(passesPageLoadCapability(capableNode({ pageLoadCapability: null }), NOW)).toBe(false);
    expect(passesPageLoadCapability(capableNode({
      pageLoadCapability: { ...capableNode().pageLoadCapability, optedIn: false },
    }), NOW)).toBe(false);
    expect(passesPageLoadCapability(capableNode({
      pageLoadCapability: { ...capableNode().pageLoadCapability, reportedAt: new Date(NOW - 11 * 60_000) },
    }), NOW)).toBe(false);
    expect(passesPageLoadCapability(capableNode({
      pageLoadCapability: { ...capableNode().pageLoadCapability, webViewMajor: 89 },
    }), NOW)).toBe(false);
    expect(passesPageLoadCapability(capableNode({
      pageLoadCapability: { ...capableNode().pageLoadCapability, webViewMajor: null },
    }), NOW)).toBe(false);
    // Wi-Fi only (the default) blocks cellular; an owner who allowed cellular is eligible.
    expect(passesPageLoadCapability(capableNode({ lastNetworkType: 'cellular' }), NOW)).toBe(false);
    expect(passesPageLoadCapability(capableNode({
      lastNetworkType: 'cellular',
      pageLoadCapability: { ...capableNode().pageLoadCapability, wifiOnly: false },
    }), NOW)).toBe(true);
    expect(passesPageLoadCapability(capableNode({ externalVpnDetected: true }), NOW)).toBe(false);
  });
});

describe('page-load pricing', () => {
  const policy = buildDefaultPolicySnapshot();
  const availability = { eligibleNodes: 5, availableSlots: 10, averageReliability: 80, averageLatencyMs: 250 };
  const quote = extra => calculatePrice({
    executionLimit: 1, region: 'Pakistan', availability, activeDemand: 0,
    serviceType: 'performance_testing', policy, ...extra,
  });

  it('uses its own price line with the normal node revenue share', () => {
    const network = quote({ executionMode: 'node' });
    const pageLoad = quote({ executionMode: 'node', performanceProfile: 'pageload' });
    expect(pageLoad.factors.serviceType).toBe(PAGE_LOAD_PRICE_KEY);
    expect(pageLoad.factors.performanceProfile).toBe('pageload');
    expect(pageLoad.factors.baseCreditsPerExecution).toBe(policy.serviceBaseCredits[PAGE_LOAD_PRICE_KEY]);
    expect(pageLoad.factors.boundedBandwidthCredits).toBeGreaterThan(0);
    expect(PAGE_LOAD_DEFAULT_BANDWIDTH_MB).toBeGreaterThan(0);
    expect(pageLoad.totalCredits).toBeGreaterThan(network.totalCredits);
    expect(pageLoad.revenueAllocation.nodeRevenueSharePercent).toBe(network.revenueAllocation.nodeRevenueSharePercent);
    expect(pageLoad.revenueAllocation.totalNodeRewardPool).toBeGreaterThan(0);
  });

  it('falls back to the page-load default for policies saved before the line existed', () => {
    const legacy = { ...policy, serviceBaseCredits: { performance_testing: 8 } };
    const result = calculatePrice({
      executionLimit: 1, region: 'Pakistan', availability, activeDemand: 0,
      serviceType: 'performance_testing', executionMode: 'node', performanceProfile: 'pageload', policy: legacy,
    });
    expect(result.factors.baseCreditsPerExecution).toBe(14);
  });

  it('ignores the page-load profile for cloud runs', () => {
    const cloud = quote({ executionMode: 'cloud', performanceProfile: 'pageload' });
    expect(cloud.factors.serviceType).toBe('performance_testing');
    expect(cloud.revenueAllocation.totalNodeRewardPool).toBe(0);
  });
});

describe('page-load task submission', () => {
  let clientUser;
  const createdTaskIds = [];
  const call = async (handler, body) => {
    const res = {
      statusCode: 200, body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await handler({ user: clientUser, headers: {}, get: () => undefined, body }, res);
    for (const task of res.body?.tasks || (res.body?.task ? [res.body.task] : [])) createdTaskIds.push(task._id);
    return res;
  };

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) await mongoose.connect(process.env.MONGO_URI);
    await CreditTransaction.init();
    const suffix = new mongoose.Types.ObjectId();
    clientUser = await User.create({
      name: 'PL submit', email: `pl-submit-${suffix}@test.io`, password: 'fixture',
      role: 'platform_client', isVerified: true, status: 'active',
    });
    await Wallet.create({ userId: clientUser._id, balance: 500 });
  });

  afterAll(async () => {
    await CreditTransaction.deleteMany({ taskId: { $in: createdTaskIds } });
    await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
    await Wallet.deleteMany({ userId: clientUser?._id });
    await User.deleteMany({ _id: clientUser?._id });
    await mongoose.disconnect();
  });

  it('creates a single-execution node task tagged pageload', async () => {
    const res = await call(createTask, {
      targetUrl: 'https://example.com', serviceType: 'performance_testing', targetRegion: 'Pakistan',
      executionLimit: 5, executionMode: 'node', performanceProfile: 'pageload',
    });
    expect(res.statusCode).toBe(201);
    const task = await TestingTask.findById(res.body.task._id).lean();
    expect(task).toMatchObject({ performanceProfile: 'pageload', executionLimit: 1, executionSource: 'node' });
    expect(task.pricingSnapshot.factors.serviceType).toBe(PAGE_LOAD_PRICE_KEY);
  });

  it('runs hybrid page load as a node page-load branch plus a cloud Lighthouse branch', async () => {
    const res = await call(createTask, {
      targetUrl: 'https://example.com', serviceType: 'performance_testing', targetRegion: 'Pakistan',
      executionLimit: 1, executionMode: 'hybrid', performanceProfile: 'pageload',
    });
    expect(res.statusCode).toBe(201);
    const tasks = await TestingTask.find({ _id: { $in: res.body.tasks.map(t => t._id) } }).lean();
    const bySource = Object.fromEntries(tasks.map(t => [t.executionSource, t]));
    expect(bySource.node.performanceProfile).toBe('pageload');
    expect(bySource.cloud.performanceProfile).toBe('network');
    expect(String(bySource.node.executionGroupId)).toBe(String(bySource.cloud.executionGroupId));
    expect(bySource.node.pricingSnapshot.factors.serviceType).toBe(PAGE_LOAD_PRICE_KEY);
    expect(bySource.cloud.pricingSnapshot.revenueAllocation.totalNodeRewardPool).toBe(0);
    expect(bySource.node.pricingSnapshot.groupTotalCredits)
      .toBe(bySource.node.estimatedCost + bySource.cloud.estimatedCost);
  });

  it('rejects page load for cloud mode, other services, multiple regions and invalid profiles', async () => {
    const base = { targetUrl: 'https://example.com', serviceType: 'performance_testing', targetRegion: 'Pakistan', executionLimit: 1 };
    expect((await call(createTask, { ...base, executionMode: 'cloud', performanceProfile: 'pageload' })).statusCode).toBe(400);
    expect((await call(createTask, { ...base, serviceType: 'accessibility_testing', performanceProfile: 'pageload' })).statusCode).toBe(400);
    expect((await call(createTask, { ...base, targetRegions: ['Pakistan', 'India'], performanceProfile: 'pageload' })).statusCode).toBe(400);
    expect((await call(createTask, { ...base, performanceProfile: { $ne: 'x' } })).statusCode).toBe(400);
    expect((await call(createTask, { ...base, method: 'HEAD', performanceProfile: 'pageload' })).statusCode).toBe(400);
  });

  it('quotes page load as one execution on its own line', async () => {
    const res = await call(estimateTaskCost, {
      targetRegion: 'Pakistan', executionLimit: 10, serviceType: 'performance_testing', performanceProfile: 'pageload',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.quote.executionLimit).toBe(1);
    expect(res.body.quote.factors.serviceType).toBe(PAGE_LOAD_PRICE_KEY);
  });
});
