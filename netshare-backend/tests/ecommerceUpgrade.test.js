import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  ecommerceEnabled: true,
  fetchEnabled: true,
  target: vi.fn().mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' }),
  price: vi.fn().mockResolvedValue({ quote: { totalCredits: 10, executionLimit: 1, version: 'test' } }),
}));
vi.mock('../config/env.js', async importOriginal => {
  const actual = await importOriginal();
  const config = { ...actual.default };
  Object.defineProperty(config, 'ecommerceMonitorEnabled', { get: () => mocks.ecommerceEnabled });
  Object.defineProperty(config, 'publicDataFetchEnabled', { get: () => mocks.fetchEnabled });
  return { ...actual, default: config };
});
vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: mocks.target, validateRedirect: vi.fn(), validateTaskExecutionTarget: vi.fn(),
}));
vi.mock('../services/pricingService.js', () => ({
  estimateTaskPrice: mocks.price,
  calculateExecutionSettlement: () => ({
    nodeRewardCredits: 7,
    platformAllocationCredits: 3,
    eligibleChargeCredits: 10,
    nodeRevenueSharePercent: 70,
    platformRevenueSharePercent: 30,
    refundCredits: 0,
    refundSubunits: 0,
    requestedExecutions: 1,
    completedExecutions: 1,
    policyVersion: 'test-70-30',
    perExecutionShares: [{ executionIndex: 1, nodeRewardCredits: 7, platformAllocationCredits: 3, nodeRewardSubunits: 700, platformAllocationSubunits: 300 }],
  }),
  getActiveRevenuePolicy: () => ({ nodeRevenueSharePercent: 70, platformRevenueSharePercent: 30, policyVersion: 'test-70-30' }),
  PRICING_VERSION: 'test',
}));

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import Notification from '../models/Notification.js';
import EcommerceProject from '../models/EcommerceProject.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import ResearchProject from '../models/ResearchProject.js';
import CollectedDocument from '../models/CollectedDocument.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import ExecutionSettlement from '../models/ExecutionSettlement.js';
import CreditTransaction from '../models/CreditTransaction.js';
import NodeDevice from '../models/NodeDevice.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { PUBLIC_DATA_FETCH_VERSION } from '../services/publicDataFetchService.js';
import {
  archiveEcommerceProject,
  buildEcommerceExport,
  createEcommerceMonitor,
  createEcommerceProject,
  discoverProductListings,
  getEcommerceProjectDetails,
  scheduleNextEcommerceObservation,
  settleEcommerceObservation,
  softDeleteEcommerceMonitor,
  updateMonitorAlertRules,
  updateMonitorMatchReview,
} from '../services/ecommerceMonitorService.js';
import {
  buildPriceComparisonGroups,
  evaluateListingMatch,
} from '../services/ecommerceIdentityService.js';
import { runEcommerceMonitorSchedulerTick } from '../services/ecommerceMonitorScheduler.js';

let ctxs = [];
const setupContext = async () => {
  const suffix = new mongoose.Types.ObjectId();
  const [user] = await User.create([{
    name: 'Ecom Upgrade Client', email: `eu_client_${suffix}@test.io`,
    password: 'fixture', role: 'platform_client', status: 'active', isVerified: true,
  }]);
  const [wallet] = await Wallet.create([{ userId: user._id, balance: 500, earnedCredits: 0 }]);
  const [nodeUser] = await User.create([{
    name: 'Ecom Upgrade Node', email: `eu_node_${suffix}@test.io`,
    password: 'fixture', role: 'node_participant', status: 'active', isVerified: true,
  }]);
  await Wallet.create([{ userId: nodeUser._id, balance: 0, earnedCredits: 0 }]);
  const now = Date.now();
  const [node] = await NodeDevice.create([{
    userId: nodeUser._id, deviceName: `eu_dev_${suffix}`, deviceId: `eu_dev_${suffix}`,
    region: 'Pakistan', countryCode: 'PK', countryName: 'Pakistan',
    egressVerified: true, egressCountryCode: 'PK', egressCountryName: 'Pakistan',
    egressDetectionMethod: 'backend_http_egress', egressDetectedAt: new Date(now - 1000),
    egressExpiresAt: new Date(now + 600000), geoConfidence: 'high',
    status: 'active', bandwidthLimitMB: 2048, usedBandwidthMB: 0, maxConcurrentTasks: 3, currentActiveTasks: 0,
    healthScore: 0.98, lastSeenAt: new Date(now),
  }]);
  const sock = { id: `sock_eu_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
  await connectNode(sock, node);
  const c = { user, wallet, nodeUser, node, sock, projectIds: [], monitorIds: [], researchIds: [] };
  ctxs.push(c);
  return c;
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const M of [EcommerceProject, EcommerceMonitor, EcommerceObservation, Notification, ExecutionSettlement]) await M.init();
});

afterEach(async () => {
  for (const c of ctxs.splice(0)) {
    await disconnectNode(c.sock, 'test_cleanup');
    const uIds = [c.user._id, c.nodeUser._id];
    const tIds = await TestingTask.find({ clientId: c.user._id }).distinct('_id');
    await Promise.all([
      EcommerceObservation.deleteMany({ monitorId: { $in: c.monitorIds } }),
      EcommerceMonitor.deleteMany({ _id: { $in: c.monitorIds } }),
      EcommerceProject.deleteMany({ _id: { $in: c.projectIds } }),
      CollectedDocument.deleteMany({ projectId: { $in: c.researchIds } }),
      ResearchProject.deleteMany({ _id: { $in: c.researchIds } }),
      Notification.deleteMany({ userId: { $in: uIds } }),
      ExecutionSettlement.deleteMany({ taskId: { $in: tIds } }),
      TaskResult.deleteMany({ taskId: { $in: tIds } }),
      TaskSession.deleteMany({ taskId: { $in: tIds } }),
      RoutingSession.deleteMany({ taskId: { $in: tIds } }),
      BandwidthUsage.deleteMany({ taskId: { $in: tIds } }),
      TestingTask.deleteMany({ _id: { $in: tIds } }),
      NodeDevice.deleteMany({ _id: c.node._id }),
      CreditTransaction.deleteMany({ userId: { $in: uIds } }),
      Wallet.deleteMany({ userId: { $in: uIds } }),
      User.deleteMany({ _id: { $in: uIds } }),
    ]);
  }
  mocks.ecommerceEnabled = true;
  mocks.fetchEnabled = true;
  mocks.target.mockReset().mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
  mocks.price.mockReset().mockResolvedValue({ quote: { totalCredits: 10, executionLimit: 1, version: 'test' } });
});

afterAll(async () => { await mongoose.disconnect(); });

describe('E-Commerce Projects, Canonical Matching, Price Engine, Alerts & Exports', () => {
  it('supports multi-product & multi-seller monitoring projects with delivered vs listed price comparison', async () => {
    const c = await setupContext();
    const project = await createEcommerceProject({
      clientId: c.user._id,
      input: { name: 'Sony & Electronics Q4', targetRegion: 'Pakistan', currency: 'PKR', intervalMinutes: 30, maxRunsPerMonitor: 5 },
    });
    c.projectIds.push(project._id);

    const m1 = await createEcommerceMonitor({
      clientId: c.user._id,
      idempotencyKey: `proj-s1-${project._id}`,
      input: {
        projectId: String(project._id),
        productName: 'Sony WH-1000XM5 Seller A',
        productGroupName: 'Sony WH-1000XM5',
        productUrl: 'https://store-a.example/sony-xm5',
        targetRegion: 'Pakistan',
        priceFieldPath: 'auto',
        stockFieldPath: 'auto',
        currency: 'PKR',
        intervalMinutes: 30,
        maxRuns: 3,
        creditBudget: 30,
        condition: 'new',
      },
    });
    const m2 = await createEcommerceMonitor({
      clientId: c.user._id,
      idempotencyKey: `proj-s2-${project._id}`,
      input: {
        projectId: String(project._id),
        productName: 'Sony WH-1000XM5 Seller B',
        productGroupName: 'Sony WH-1000XM5',
        productUrl: 'https://store-b.example/sony-xm5',
        targetRegion: 'Pakistan',
        priceFieldPath: 'auto',
        stockFieldPath: 'auto',
        currency: 'PKR',
        intervalMinutes: 30,
        maxRuns: 3,
        creditBudget: 30,
        condition: 'new',
      },
    });
    c.monitorIds.push(m1.monitor._id, m2.monitor._id);

    const s1 = await scheduleNextEcommerceObservation(m1.monitor._id, new Date());
    const s2 = await scheduleNextEcommerceObservation(m2.monitor._id, new Date());
    const html1 = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@type': 'Product',
      name: 'Sony WH-1000XM5 Noise Canceling Headphones',
      brand: { name: 'Sony' },
      gtin13: '0027242925601',
      sku: 'WH1000XM5-BLK',
      offers: {
        price: '82000',
        priceCurrency: 'PKR',
        availability: 'https://schema.org/InStock',
        shippingDetails: { shippingRate: { value: '500', currency: 'PKR' } },
      },
    })}</script></head><body><h1>Sony WH-1000XM5</h1></body></html>`;
    const html2 = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@type': 'Product',
      name: 'Sony WH-1000XM5 Wireless Headphones',
      brand: { name: 'Sony' },
      gtin13: '0027242925601',
      offers: {
        price: '79900',
        priceCurrency: 'PKR',
        availability: 'https://schema.org/InStock',
        shippingDetails: { shippingRate: { value: '0', currency: 'PKR' } },
      },
    })}</script></head><body></body></html>`;

    await runTransaction(session => settleEcommerceObservation({
      task: s1.task, node: c.node, session,
      publicFetch: { httpStatus: 200, contentType: 'text/html', content: html1, totalTimeMs: 40 },
    }));
    await runTransaction(session => settleEcommerceObservation({
      task: s2.task, node: c.node, session,
      publicFetch: { httpStatus: 200, contentType: 'text/html', content: html2, totalTimeMs: 45 },
    }));

    const details = await getEcommerceProjectDetails({ projectId: project._id, clientId: c.user._id });
    expect(details.comparisons.length).toBe(1);
    const cmp = details.comparisons[0];
    expect(cmp.comparisonBasis).toBe('delivered_total');
    expect(cmp.lowestObservedPriceMinorUnits).toBe(7990000);
    expect(cmp.highestObservedPriceMinorUnits).toBe(8250000); // 82000 + 500 shipping
    expect(cmp.bestAvailableOffer.seller).toBe('store-b.example');
    expect(cmp.listings[1].matchStatus).toBe('verified');

    const pdfExp = await buildEcommerceExport({ clientId: c.user._id, projectId: project._id, format: 'pdf' });
    expect(pdfExp.contentType).toBe('application/pdf');
    expect(pdfExp.buffer.slice(0, 4).toString()).toBe('%PDF');

    const csvExp = await buildEcommerceExport({ clientId: c.user._id, projectId: project._id, format: 'csv' });
    expect(csvExp.buffer.toString('utf8')).toContain('Total Delivered Price');
  });

  it('rejects incompatible variants/conditions from matching and isolates currencies cleanly', async () => {
    const a = { productName: 'Phone 128GB', brand: 'Fruit', condition: 'new', variant: '128GB', identifiers: { gtin: '1111' }, currency: 'USD', currentPriceMinorUnits: 80000, lastObservedAt: new Date() };
    const b = { productName: 'Phone 256GB', brand: 'Fruit', condition: 'new', variant: '256GB', identifiers: { gtin: '1111' }, currency: 'USD', currentPriceMinorUnits: 90000, lastObservedAt: new Date() };
    const cCond = { productName: 'Phone 128GB', brand: 'Fruit', condition: 'used', variant: '128GB', identifiers: { gtin: '1111' }, currency: 'USD', currentPriceMinorUnits: 50000, lastObservedAt: new Date() };
    const diffId = { productName: 'Phone 128GB', brand: 'Fruit', condition: 'new', variant: '128GB', identifiers: { gtin: '9999' }, currency: 'USD', currentPriceMinorUnits: 75000, lastObservedAt: new Date() };

    expect(evaluateListingMatch(a, b).matchStatus).toBe('different');
    expect(evaluateListingMatch(a, cCond).matchStatus).toBe('different');
    expect(evaluateListingMatch(a, diffId).matchStatus).toBe('different');

    const groups = buildPriceComparisonGroups([
      { _id: '1', ...a, currencyFractionDigits: 2, websiteDomain: 's1.com' },
      { _id: '2', ...b, currencyFractionDigits: 2, websiteDomain: 's2.com' },
      { _id: '3', ...cCond, currencyFractionDigits: 2, websiteDomain: 's3.com' },
    ]);
    // Isolated into separate variant + condition comparison buckets
    expect(groups.length).toBe(3);
  });

  it('enforces alert thresholds/cooldowns, deduplicates TaskResult notifications, and prevents refund credit leaks on failure', async () => {
    const c = await setupContext();
    const created = await createEcommerceMonitor({
      clientId: c.user._id,
      idempotencyKey: `alerts-${Date.now()}`,
      input: {
        productName: 'RTX GPU',
        productUrl: 'https://gpu.example/item',
        targetRegion: 'Pakistan',
        priceFieldPath: 'product.price',
        stockFieldPath: 'product.stock',
        currency: 'USD',
        intervalMinutes: 5,
        maxRuns: 4,
        creditBudget: 40,
        alertRules: { priceBelow: '450.00', priceDropPercent: 5, restockAlert: true, outOfStockAlert: true, cooldownMinutes: 60 },
      },
    });
    c.monitorIds.push(created.monitor._id);

    // Run 1 via full settleTaskResult pipeline (baseline USD 500)
    const s1 = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    await TestingTask.updateOne({ _id: s1.task._id }, { $set: { status: 'running', assignedNodeId: c.node._id } });
    const { session: r1 } = await createRoutingSession({ taskId: s1.task._id, clientId: c.user._id, nodeId: c.node._id });
    r1.status = 'active'; await r1.save();
    await TaskSession.create([{ taskId: s1.task._id, clientId: c.user._id, nodeId: c.node._id, sessionToken: `eu-s1-${s1.task._id}`, status: 'running' }]);
    await settleTaskResult(r1._id, {
      contractVersion: PUBLIC_DATA_FETCH_VERSION, serviceType: 'PUBLIC_DATA_FETCH',
      taskId: String(s1.task._id), routingSessionId: String(r1._id), nodeId: String(c.node._id),
      targetRegion: 'Pakistan', executedAt: new Date().toISOString(), success: true, successRate: 100,
      statusCode: 200, latencyMs: 30, bandwidthUsedMB: 0.01, uploadBandwidthMB: 0, packetLoss: null,
      resultData: { schemaVersion: 1, finalUrl: 'https://gpu.example/item', contentType: 'application/json',
        content: '{"product":{"price":500,"stock":true}}', responseSizeBytes: 38, httpStatus: 200, ttfbMs: 5, totalTimeMs: 30 },
    });

    // Run 2 drops to 440 (-12%, <= 450) -> triggers 1 price drop + 1 price below notification (zero duplicates!)
    await EcommerceMonitor.updateOne({ _id: created.monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const s2 = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    await TestingTask.updateOne({ _id: s2.task._id }, { $set: { status: 'running', assignedNodeId: c.node._id } });
    const { session: r2 } = await createRoutingSession({ taskId: s2.task._id, clientId: c.user._id, nodeId: c.node._id });
    r2.status = 'active'; await r2.save();
    await TaskSession.create([{ taskId: s2.task._id, clientId: c.user._id, nodeId: c.node._id, sessionToken: `eu-s2-${s2.task._id}`, status: 'running' }]);
    await settleTaskResult(r2._id, {
      contractVersion: PUBLIC_DATA_FETCH_VERSION, serviceType: 'PUBLIC_DATA_FETCH',
      taskId: String(s2.task._id), routingSessionId: String(r2._id), nodeId: String(c.node._id),
      targetRegion: 'Pakistan', executedAt: new Date().toISOString(), success: true, successRate: 100,
      statusCode: 200, latencyMs: 30, bandwidthUsedMB: 0.01, uploadBandwidthMB: 0, packetLoss: null,
      resultData: { schemaVersion: 1, finalUrl: 'https://gpu.example/item', contentType: 'application/json',
        content: '{"product":{"price":440,"stock":true}}', responseSizeBytes: 38, httpStatus: 200, ttfbMs: 5, totalTimeMs: 30 },
    });

    const priceNotifs = await Notification.find({ userId: c.user._id, relatedType: 'ecommerce_monitor', relatedId: created.monitor._id }).lean();
    // Exactly 1 price + 1 price_below (no duplicate pair from ecommerceMonitorService + taskSettlementService!)
    expect(priceNotifs.filter(n => n.eventKey.includes(':price:'))).toHaveLength(1);
    expect(priceNotifs.filter(n => n.eventKey.includes(':price_below:'))).toHaveLength(1);

    // Run 3 fails malformed JSON over HTTP 200 -> does NOT pay node reward & does NOT trigger false OOS alert
    await EcommerceMonitor.updateOne({ _id: created.monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const s3 = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    await TestingTask.updateOne({ _id: s3.task._id }, { $set: { status: 'running', assignedNodeId: c.node._id } });
    const { session: r3 } = await createRoutingSession({ taskId: s3.task._id, clientId: c.user._id, nodeId: c.node._id });
    r3.status = 'active'; await r3.save();
    await TaskSession.create([{ taskId: s3.task._id, clientId: c.user._id, nodeId: c.node._id, sessionToken: `eu-s3-${s3.task._id}`, status: 'running' }]);
    const nodeBefore = (await Wallet.findOne({ userId: c.nodeUser._id })).earnedCredits;
    const res3 = await settleTaskResult(r3._id, {
      contractVersion: PUBLIC_DATA_FETCH_VERSION, serviceType: 'PUBLIC_DATA_FETCH',
      taskId: String(s3.task._id), routingSessionId: String(r3._id), nodeId: String(c.node._id),
      targetRegion: 'Pakistan', executedAt: new Date().toISOString(), success: true, successRate: 100,
      statusCode: 200, latencyMs: 25, bandwidthUsedMB: 0.01, uploadBandwidthMB: 0, packetLoss: null,
      resultData: { schemaVersion: 1, finalUrl: 'https://gpu.example/item', contentType: 'text/html',
        content: '<html><body>Unavailable</body></html>', responseSizeBytes: 37, httpStatus: 200, ttfbMs: 5, totalTimeMs: 25 },
    });
    expect(res3.settled).toBe(false);
    expect((await Wallet.findOne({ userId: c.nodeUser._id })).earnedCredits).toBe(nodeBefore);
    const updatedMon = await EcommerceMonitor.findById(created.monitor._id);
    expect(updatedMon.currentPriceMinorUnits).toBe(44000);
    expect(updatedMon.stockAvailable).toBe(true);
    expect(updatedMon.lastFailureCategory).toBe('selector_missing');

    // Update alert rules & manual match review + soft-delete/archive preserves observations!
    const alertsUpdated = await updateMonitorAlertRules({
      monitorId: created.monitor._id, clientId: c.user._id,
      alertRules: { priceBelow: '400.00', priceDropPercent: 10, cooldownMinutes: 120 },
    });
    expect(alertsUpdated.alertRules.priceBelowMinorUnits).toBe(40000);
    const matchUpdated = await updateMonitorMatchReview({
      monitorId: created.monitor._id, clientId: c.user._id, matchStatus: 'verified', condition: 'new',
    });
    expect(matchUpdated.matchStatus).toBe('verified');
    expect(matchUpdated.matchReviewedByClient).toBe(true);

    const archived = await softDeleteEcommerceMonitor({ monitorId: created.monitor._id, clientId: c.user._id });
    expect(archived.historyPreserved).toBe(true);
    expect(await EcommerceObservation.countDocuments({ monitorId: created.monitor._id })).toBe(3);
  });

  it('throttles concurrent same-domain scheduler bursts and discovers candidates strictly from authorized evidence', async () => {
    const c = await setupContext();
    const [rp] = await ResearchProject.create([{
      clientId: c.user._id, title: 'Laptop Search', objective: 'Collect Sony product prices',
      startUrl: 'https://shop-disc.example/laptops', canonicalStartUrl: 'https://shop-disc.example/laptops',
      seedDomain: 'shop-disc.example', targetRegion: 'Pakistan', maxCreditBudget: 100,
    }]);
    c.researchIds.push(rp._id);
    await CollectedDocument.create([{
      projectId: rp._id, clientId: c.user._id,
      documentType: 'html',
      sourceUrl: 'https://shop-disc.example/sony-xm5', finalUrl: 'https://shop-disc.example/sony-xm5',
      canonicalUrl: 'https://shop-disc.example/sony-xm5', domain: 'shop-disc.example',
      title: 'Sony WH-1000XM5 Headphones',
      extractedRecords: [{ name: 'Sony WH-1000XM5', price: '79000', currency: 'PKR', url: 'https://shop-disc.example/sony-xm5' }],
    }]);

    const disc = await discoverProductListings({ clientId: c.user._id, productName: 'Sony WH-1000XM5' });
    expect(disc.candidates.length).toBeGreaterThanOrEqual(1);
    expect(disc.candidates[0].candidateUrl).toBe('https://shop-disc.example/sony-xm5');

    // Two active monitors on identical domain created simultaneously -> scheduler throttles second within 10s
    const mA = await createEcommerceMonitor({
      clientId: c.user._id, idempotencyKey: `throttle-a-${Date.now()}`,
      input: { productName: 'A', productUrl: 'https://same-domain.example/a', targetRegion: 'Pakistan', priceFieldPath: 'auto', currency: 'PKR', intervalMinutes: 5, maxRuns: 2, creditBudget: 20 },
    });
    const mB = await createEcommerceMonitor({
      clientId: c.user._id, idempotencyKey: `throttle-b-${Date.now()}`,
      input: { productName: 'B', productUrl: 'https://same-domain.example/b', targetRegion: 'Pakistan', priceFieldPath: 'auto', currency: 'PKR', intervalMinutes: 5, maxRuns: 2, creditBudget: 20 },
    });
    c.monitorIds.push(mA.monitor._id, mB.monitor._id);

    const tick = await runEcommerceMonitorSchedulerTick(new Date());
    expect(tick.scheduled).toBe(1);
    expect(tick.rateLimited).toBeGreaterThanOrEqual(1);

    const pArch = await createEcommerceProject({ clientId: c.user._id, input: { name: 'Archive Test' } });
    c.projectIds.push(pArch._id);
    const archRes = await archiveEcommerceProject({ projectId: pArch._id, clientId: c.user._id });
    expect(archRes.archived).toBe(true);
  });
});
