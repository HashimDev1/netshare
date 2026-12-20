import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';

vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: vi.fn(async () => ({ valid: true, resolvedIp: '93.184.216.34' })),
}));

const prevEnv = vi.hoisted(() => {
  const saved = {
    CLOUD_EXECUTION_ENABLED: process.env.CLOUD_EXECUTION_ENABLED,
    SERVER_BROWSER_ENABLED: process.env.SERVER_BROWSER_ENABLED,
    GLOBALPING_ENABLED: process.env.GLOBALPING_ENABLED,
    PAGESPEED_ENABLED: process.env.PAGESPEED_ENABLED,
    RIPE_ATLAS_ENABLED: process.env.RIPE_ATLAS_ENABLED,
    PUBLIC_DATA_FETCH_ENABLED: process.env.PUBLIC_DATA_FETCH_ENABLED,
    BROWSER_PAGE_INSPECT_ENABLED: process.env.BROWSER_PAGE_INSPECT_ENABLED,
  };
  process.env.CLOUD_EXECUTION_ENABLED = 'true';
  process.env.SERVER_BROWSER_ENABLED = 'false';
  process.env.GLOBALPING_ENABLED = 'false';
  process.env.PAGESPEED_ENABLED = 'false';
  process.env.RIPE_ATLAS_ENABLED = 'false';
  process.env.PUBLIC_DATA_FETCH_ENABLED = 'true';
  process.env.BROWSER_PAGE_INSPECT_ENABLED = 'true';
  return saved;
});

import { app } from '../server.js';
import config from '../config/env.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import generateToken from '../utils/generateToken.js';
import { getServiceAvailabilitySnapshot } from '../services/executionPlannerService.js';
import { resolveExecutionRegionAndSource } from '../services/unifiedExecutionService.js';
import { recoverPersistedTasks, resetRecoveryTrackingForTesting } from '../services/taskRecoveryService.js';
import { cancelQueuedTask } from '../services/taskQueueService.js';

let clientUser;
let clientToken;
const createdTaskIds = [];

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const model of [User, Wallet, TestingTask, CreditTransaction]) {
    await model.init();
  }
  const suffix = new mongoose.Types.ObjectId();
  clientUser = await User.create({
    name: 'Cloud Availability Tester',
    email: `cloud-avail-${suffix}@test.io`,
    password: 'Password@123',
    role: 'platform_client',
    status: 'active',
    isVerified: true,
  });
  await Wallet.create({
    userId: clientUser._id,
    balance: 500,
    subunitsBalance: 50000,
  });
  clientToken = generateToken(clientUser._id, clientUser.role);
}, 30000);

afterAll(async () => {
  for (const id of createdTaskIds) {
    await cancelQueuedTask(id).catch(() => {});
  }
  if (createdTaskIds.length > 0) {
    await CreditTransaction.deleteMany({ taskId: { $in: createdTaskIds } }).catch(() => {});
    await TestingTask.deleteMany({ _id: { $in: createdTaskIds } }).catch(() => {});
  }
  if (clientUser?._id) {
    await CreditTransaction.deleteMany({ userId: clientUser._id }).catch(() => {});
    await Wallet.deleteOne({ userId: clientUser._id }).catch(() => {});
    await User.deleteOne({ _id: clientUser._id }).catch(() => {});
  }
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await mongoose.disconnect().catch(() => {});
});

describe('Service availability and Cloud hybrid routing integration', () => {
  it('recognizes canonical SERVER_BROWSER_ENABLED and PAGESPEED_ENABLED env flags', () => {
    expect(config.hybrid.cloudExecutionEnabled).toBe(true);
    expect(config.hybrid.serverBrowserEnabled).toBe(false);
    expect(config.hybrid.globalping.enabled).toBe(false);
    expect(config.hybrid.pagespeed.enabled).toBe(false);
    expect(config.hybrid.ripeAtlas.enabled).toBe(false);
  });

  it('exposes serviceRegistry on /api/tasks/capabilities and structured Cloud/Node/External statuses on /api/tasks/service-status when 0 nodes are online', async () => {
    const capRes = await request(app)
      .get('/api/tasks/capabilities')
      .set('Authorization', `Bearer ${clientToken}`);
    expect(capRes.status).toBe(200);
    expect(capRes.body.serviceRegistry?.performance_testing?.cloudSupported).toBe(true);
    expect(capRes.body.serviceRegistry?.BROWSER_PAGE_INSPECT?.cloudSupported).toBe(false);

    const statusRes = await request(app)
      .get('/api/tasks/service-status')
      .set('Authorization', `Bearer ${clientToken}`);
    expect(statusRes.status).toBe(200);

    const byId = new Map(statusRes.body.services.map((s) => [s.id, s]));
    const perf = byId.get('performance_testing');
    expect(perf.status).toBe('available');
    expect(perf.cloud.operational).toBe(true);
    expect(perf.external.operational).toBe(false);

    const pubFetch = byId.get('PUBLIC_DATA_FETCH');
    expect(pubFetch.status).toBe('available');
    expect(pubFetch.cloud.operational).toBe(true);

    const inspect = byId.get('BROWSER_PAGE_INSPECT');
    expect(inspect.cloud.operational).toBe(false);
  });

  it('routes executionMode cloud/auto submissions to Cloud and rejects BROWSER_PAGE_INSPECT cloud mode', async () => {
    const cloudPerf = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        targetUrl: 'https://example.com',
        serviceType: 'performance_testing',
        executionMode: 'cloud',
        executionLimit: 1,
      });
    expect(cloudPerf.status).toBe(201);
    expect(cloudPerf.body.task.executionSource).toBe('cloud');
    expect(cloudPerf.body.task.targetRegion).toBe('Cloud');
    createdTaskIds.push(cloudPerf.body.task._id);

    const autoFetch = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        targetUrl: 'https://example.com',
        serviceType: 'PUBLIC_DATA_FETCH',
        executionMode: 'auto',
        executionLimit: 1,
      });
    expect(autoFetch.status).toBe(201);
    expect(autoFetch.body.task.executionSource).toBe('cloud');
    expect(autoFetch.body.task.targetRegion).toBe('Cloud');
    createdTaskIds.push(autoFetch.body.task._id);

    const badInspect = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        targetUrl: 'https://example.com',
        serviceType: 'BROWSER_PAGE_INSPECT',
        executionMode: 'cloud',
        executionLimit: 1,
      });
    expect(badInspect.status).toBe(400);
  });

  it('resolves Cloud/Auto regions for monitors cleanly while keeping strict node checks and never applying pending_allocation_timeout to cloud tasks', async () => {
    const cloudRes = await resolveExecutionRegionAndSource({
      targetRegion: 'Cloud',
      executionMode: 'auto',
      serviceType: 'REGIONAL_UPTIME_MONITOR',
    });
    expect(cloudRes).toEqual({
      targetRegion: 'Cloud',
      executionSource: 'cloud',
      executionMode: 'auto',
    });

    await expect(
      resolveExecutionRegionAndSource({
        targetRegion: 'Pakistan',
        executionMode: 'node',
        serviceType: 'REGIONAL_UPTIME_MONITOR',
      })
    ).rejects.toMatchObject({ code: 'REGION_UNAVAILABLE' });

    resetRecoveryTrackingForTesting();
    const expiredCloudTask = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: 'https://example.com',
      serviceType: 'performance_testing',
      targetRegion: 'Cloud',
      executionSource: 'cloud',
      executionLimit: 1,
      estimatedCost: 12,
      status: 'pending',
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      expiresAt: new Date(Date.now() - 1000),
    });
    createdTaskIds.push(expiredCloudTask._id);

    await recoverPersistedTasks(new Date());
    const reloaded = await TestingTask.findById(expiredCloudTask._id).lean();
    expect(reloaded.status).toBe('failed');
    expect(reloaded.resultSummary?.message).not.toMatch(/pending_allocation_timeout|eligible active node/i);
    expect(reloaded.resultSummary?.message).toMatch(/cloud_execution_timeout/i);
  });

  it('computes 0-node Cloud snapshot and mixed node-available snapshot cleanly via getServiceAvailabilitySnapshot', () => {
    const zeroNodeSnap = getServiceAvailabilitySnapshot({
      availSummary: { totalEligibleNodes: 0, countries: [] },
      connectedNodesCount: 0,
      isRestricted: false,
    });
    const perfZero = zeroNodeSnap.find((s) => s.id === 'performance_testing');
    expect(perfZero.status).toBe('available');
    expect(perfZero.statusLabel).toBe('Available (Cloud)');
    expect(perfZero.cloud.operational).toBe(true);
    expect(perfZero.node.operational).toBe(false);
    expect(perfZero.recommendedMode).toBe('cloud');

    const inspectZero = zeroNodeSnap.find((s) => s.id === 'BROWSER_PAGE_INSPECT');
    expect(inspectZero.status).toBe('awaiting_node');
    expect(inspectZero.statusLabel).toBe('Node required (offline)');

    const mixedSnap = getServiceAvailabilitySnapshot({
      availSummary: {
        totalEligibleNodes: 2,
        countries: [{ countryName: 'Pakistan', available: true }],
      },
      connectedNodesCount: 2,
      isRestricted: false,
    });
    const inspectMixed = mixedSnap.find((s) => s.id === 'BROWSER_PAGE_INSPECT');
    expect(inspectMixed.status).toBe('available');
    expect(inspectMixed.node.eligibleNodes).toBe(2);
    expect(inspectMixed.availableRegions).toContain('Pakistan');
  });
});
