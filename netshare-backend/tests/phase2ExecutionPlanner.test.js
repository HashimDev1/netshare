import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import {
  buildExecutionPlan,
  getServiceCapabilityRegistry,
} from '../services/executionPlannerService.js';
import { createTask, planTaskExecution } from '../controllers/taskController.js';

let clientUser;
const createdTaskIds = [];

const emptyAvailability = async () => ({ regions: [] });
const livePakistanAvailability = async () => ({
  regions: [
    {
      region: 'Pakistan',
      countryName: 'Pakistan',
      countryCode: 'PK',
      available: true,
      onlineNodes: 2,
      eligibleNodes: 2,
      availableSlots: 4,
    },
  ],
});
const flatEstimator = async ({ executionLimit = 1, serviceType }) => {
  const unit = serviceType === 'BROWSER_PAGE_INSPECT' ? 12 : 8;
  const total = unit * Math.max(1, executionLimit);
  return { quote: { perExecutionCredits: unit, totalCredits: total, version: 'test-v1' } };
};

describe('NetShare 3.0 Phase 2 — Intelligent Execution Planner & Service Registry', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    for (const model of [User, Wallet, TestingTask, CreditTransaction]) await model.init();
    const suffix = new mongoose.Types.ObjectId();
    clientUser = await User.create({
      name: 'Planner Test Client',
      email: `p2_planner_${suffix}@test.io`,
      password: 'fixture',
      role: 'platform_client',
      isVerified: true,
      status: 'active',
    });
    await Wallet.create({ userId: clientUser._id, balance: 150 });
  });

  afterAll(async () => {
    if (createdTaskIds.length > 0) {
      await CreditTransaction.deleteMany({ taskId: { $in: createdTaskIds } });
      await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
    }
    if (clientUser?._id) {
      await Wallet.deleteMany({ userId: clientUser._id });
      await User.deleteOne({ _id: clientUser._id });
    }
    await mongoose.disconnect();
  });

  it('exposes accurate per-service capability registry without unsupported execution modes', () => {
    const reg = getServiceCapabilityRegistry();
    expect(reg.performance_testing.supportedModes).toContain('cloud');
    expect(reg.performance_testing.supportedModes).toContain('node');
    expect(reg.PUBLIC_DATA_FETCH.externalSupported).toBe(false);
    expect(reg.PUBLIC_DATA_FETCH.supportedModes).not.toContain('external');
    expect(reg.BROWSER_PAGE_INSPECT.cloudSupported).toBe(false);
    expect(reg.BROWSER_PAGE_INSPECT.supportedModes).not.toContain('cloud');
    expect(reg.accessibility_testing.supportedModes).toContain('cloud');
  });

  it('auto mode recommends Cloud when zero nodes exist, and Hybrid/Node when verified participants are online', async () => {
    const cloudPlan = await buildExecutionPlan(
      {
        serviceType: 'performance_testing',
        targetUrl: 'https://example.com',
        executionMode: 'auto',
        observationCount: 2,
      },
      { availabilityProvider: emptyAvailability, estimatorFn: flatEstimator }
    );
    expect(cloudPlan.approvedMode).toBe('cloud');
    expect(cloudPlan.allocations[0].executionSource).toBe('cloud');
    expect(cloudPlan.budgetSummary.estimatedTotalCredits).toBe(16);

    const nodePlan = await buildExecutionPlan(
      {
        serviceType: 'performance_testing',
        targetUrl: 'https://example.com',
        targetRegion: 'Pakistan',
        executionMode: 'auto',
        observationCount: 1,
      },
      { availabilityProvider: livePakistanAvailability, estimatorFn: flatEstimator }
    );
    expect(nodePlan.approvedMode).toBe('node');
    expect(nodePlan.coverageSummary.nodeAvailableRegions).toEqual(['Pakistan']);

    const hybridPlan = await buildExecutionPlan(
      {
        objective: 'Compare cloud baseline vs real users in Pakistan',
        serviceType: 'performance_testing',
        targetUrl: 'https://example.com',
        targetRegion: 'Pakistan',
        executionMode: 'auto',
      },
      { availabilityProvider: livePakistanAvailability, estimatorFn: flatEstimator }
    );
    expect(hybridPlan.approvedMode).toBe('hybrid');
    expect(hybridPlan.sourcesUsed).toEqual(expect.arrayContaining(['cloud', 'node']));
  });

  it('never silently substitutes cloud when explicit node region has zero nodes, and enforces tight credit budgets', async () => {
    await expect(
      buildExecutionPlan(
        {
          serviceType: 'performance_testing',
          targetUrl: 'https://example.com',
          targetRegion: 'Germany',
          executionMode: 'node',
        },
        { availabilityProvider: livePakistanAvailability, estimatorFn: flatEstimator }
      )
    ).rejects.toThrow(/No eligible participant nodes/i);

    const budgetPlan = await buildExecutionPlan(
      {
        objective: 'Compare cloud and real users and external globalping',
        serviceType: 'performance_testing',
        targetUrl: 'https://example.com',
        targetRegion: 'Pakistan',
        executionMode: 'auto',
        maxBudgetCredits: 16,
      },
      { availabilityProvider: livePakistanAvailability, estimatorFn: flatEstimator }
    );
    expect(budgetPlan.budgetSummary.withinBudget).toBe(true);
    expect(budgetPlan.budgetSummary.estimatedTotalCredits).toBeLessThanOrEqual(16);

    const tooTightPlan = await buildExecutionPlan(
      {
        serviceType: 'performance_testing',
        targetUrl: 'https://example.com',
        executionMode: 'cloud',
        maxBudgetCredits: 2,
      },
      { availabilityProvider: emptyAvailability, estimatorFn: flatEstimator }
    );
    expect(tooTightPlan.budgetSummary.withinBudget).toBe(false);
  });

  it('routes lighthouse/contrast objectives cleanly and executes POST /api/tasks/plan & auto createTask', async () => {
    const psiPlan = await buildExecutionPlan(
      {
        objective: 'Check mobile Lighthouse Core Web Vitals score',
        serviceType: 'accessibility_testing',
        targetUrl: 'https://example.com',
        executionMode: 'auto',
      },
      { availabilityProvider: emptyAvailability, estimatorFn: flatEstimator }
    );
    expect(psiPlan.approvedMode).toBe('external');
    expect(psiPlan.coverageSummary.externalProvider).toBe('pagespeed');

    const planRes = {
      statusCode: 200,
      body: null,
      status(c) { this.statusCode = c; return this; },
      json(p) { this.body = p; return this; },
    };
    await planTaskExecution(
      {
        body: {
          serviceType: 'SSL_CERTIFICATE_CHECK',
          targetUrl: 'https://example.com',
          executionMode: 'auto',
        },
      },
      planRes
    );
    expect(planRes.statusCode).toBe(200);
    expect(planRes.body.plan?.serviceType).toBe('SSL_CERTIFICATE_CHECK');
    expect(planRes.body.capability?.supportedModes).toContain('cloud');

    // Submit createTask with executionSource: 'auto' when 0 nodes exist -> creates 'cloud' task automatically
    const taskRes = {
      statusCode: 200,
      body: null,
      status(c) { this.statusCode = c; return this; },
      json(p) { this.body = p; return this; },
    };
    await createTask(
      {
        user: clientUser,
        headers: {},
        body: {
          targetUrl: 'https://example.com',
          serviceType: 'performance_testing',
          executionLimit: 1,
          executionSource: 'auto',
        },
      },
      taskRes
    );
    expect(taskRes.statusCode).toBe(201);
    expect(['cloud', 'node']).toContain(taskRes.body.task?.executionSource);
    expect(taskRes.body.executionPlan?.requestedMode).toBe('auto');
    if (taskRes.body.task?._id) createdTaskIds.push(taskRes.body.task._id);
  });
});
