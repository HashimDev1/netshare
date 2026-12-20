import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({ ecommerceEnabled: true, fetchEnabled: true, target: vi.fn(), price: vi.fn() }));
vi.mock('../config/env.js', async importOriginal => {
  const actual = await importOriginal();
  const config = { ...actual.default };
  Object.defineProperty(config, 'ecommerceMonitorEnabled', { get: () => mocks.ecommerceEnabled });
  Object.defineProperty(config, 'publicDataFetchEnabled', { get: () => mocks.fetchEnabled });
  return { default: config };
});
vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: mocks.target, validateRedirect: vi.fn(), validateTaskExecutionTarget: vi.fn(),
}));
vi.mock('../services/pricingService.js', () => ({ estimateTaskPrice: mocks.price, PRICING_VERSION: 'test' }));

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import TestingTask from '../models/TestingTask.js';
import NodeDevice from '../models/NodeDevice.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import CreditTransaction from '../models/CreditTransaction.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import { PUBLIC_DATA_FETCH_VERSION } from '../services/publicDataFetchService.js';
import {
  createEcommerceMonitor, scheduleNextEcommerceObservation, settleEcommerceObservation,
  failEcommerceObservation, cancelEcommerceMonitor, getEcommerceMonitor, getEcommerceHistory,
  isEcommerceMonitorExecutable, validateEcommerceFieldPath, validateEcommerceMonitorSubmission,
  validateEcommerceMonitorTarget, priceToMinorUnits, minorUnitsToDecimal,
} from '../services/ecommerceMonitorService.js';
import { runEcommerceMonitorSchedulerTick } from '../services/ecommerceMonitorScheduler.js';

const baseInput = (overrides = {}) => ({
  productName: 'Example Widget', productUrl: 'https://example.com/api/product.json', targetRegion: 'Pakistan',
  priceFieldPath: 'product.price', stockFieldPath: 'product.stock', currency: 'PKR',
  intervalMinutes: 5, maxRuns: 2, creditBudget: 20, ...overrides,
});
let contexts = [];
const attachVerifiedNode = async (context, { countryCode = 'PK', countryName = 'Pakistan', verified = true, expired = false, connect = true } = {}) => {
  const suffix = new mongoose.Types.ObjectId();
  const [nodeUser] = await User.create([{ name: 'Phase 16A node', email: `p16a_node_${suffix}@test.io`, password: 'fixture',
    role: 'node_participant', status: 'active', isVerified: true }]);
  context.relatedUsers.push(nodeUser._id);
  const now = Date.now();
  const [node] = await NodeDevice.create([{
    userId: nodeUser._id, deviceName: `Phase 16A fixture ${suffix}`, deviceId: `p16a_dev_${suffix}`,
    region: verified ? countryName : 'UNKNOWN',
    countryCode: verified ? countryCode : 'UNKNOWN',
    countryName: verified ? countryName : 'Unknown',
    egressVerified: verified,
    egressCountryCode: verified ? countryCode : 'UNKNOWN',
    egressCountryName: verified ? countryName : 'Unknown',
    egressDetectionMethod: verified ? 'backend_http_egress' : 'failed',
    egressDetectedAt: verified ? new Date(now - (expired ? 1_200_000 : 1_000)) : null,
    egressExpiresAt: verified ? new Date(now + (expired ? -5_000 : 600_000)) : null,
    geoConfidence: verified ? 'high' : 'none',
    status: 'active', bandwidthLimitMB: 2048, usedBandwidthMB: 0, maxConcurrentTasks: 3, currentActiveTasks: 0,
    healthScore: 0.95, lastSeenAt: new Date(now),
  }]);
  context.nodes.push(node._id);
  if (connect) {
    const sock = { id: `sock_p16a_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
    context.sockets.push(sock);
    await connectNode(sock, node);
  }
  return node;
};
const client = async (role, { withVerifiedNode = true } = {}) => {
  const suffix = new mongoose.Types.ObjectId();
  const [user] = await User.create([{ name: 'Phase 16A', email: `p16a_${suffix}@test.io`, password: 'fixture',
    role: role || 'platform_client', status: 'active', isVerified: true }]);
  const [wallet] = await Wallet.create([{ userId: user._id, balance: 100 }]);
  const context = { user, wallet, monitors: [], tasks: [], relatedUsers: [], nodes: [], sockets: [] }; contexts.push(context);
  if (withVerifiedNode) await attachVerifiedNode(context);
  return context;
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const model of [EcommerceMonitor, EcommerceObservation, CreditTransaction]) await model.init();
});
afterEach(async () => {
  for (const context of contexts.splice(0)) {
    for (const sock of context.sockets) await disconnectNode(sock, 'test_cleanup');
    const ids = context.monitors.map(item => item._id);
    const taskIds = [...context.tasks.map(item => item._id), ...await TestingTask.find({ clientId: context.user._id }).distinct('_id')];
    const userIds = [context.user._id, ...context.relatedUsers];
    await EcommerceObservation.deleteMany({ monitorId: { $in: ids } });
    await TaskResult.deleteMany({ taskId: { $in: taskIds } });
    await TaskSession.deleteMany({ taskId: { $in: taskIds } });
    await RoutingSession.deleteMany({ taskId: { $in: taskIds } });
    await BandwidthUsage.deleteMany({ taskId: { $in: taskIds } });
    await TestingTask.deleteMany({ _id: { $in: taskIds } });
    await EcommerceMonitor.deleteMany({ _id: { $in: ids } });
    await NodeDevice.deleteMany({ $or: [{ _id: { $in: context.nodes } }, { userId: { $in: userIds.slice(1) } }] });
    await CreditTransaction.deleteMany({ userId: { $in: userIds } });
    await Wallet.deleteMany({ userId: { $in: userIds } });
    await User.deleteMany({ _id: { $in: userIds } });
  }
  mocks.ecommerceEnabled = true; mocks.fetchEnabled = true;
  mocks.target.mockReset().mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
  mocks.price.mockReset().mockResolvedValue({ quote: { totalCredits: 10, executionLimit: 1, version: 'test' } });
});
afterAll(async () => { await mongoose.disconnect(); });

describe('Phase 16A e-commerce monitor backend', () => {
  it('gates creation and scheduler behind both disabled-by-default capabilities', async () => {
    mocks.ecommerceEnabled = false;
    await expect(createEcommerceMonitor({ clientId: new mongoose.Types.ObjectId(), input: baseInput(), idempotencyKey: 'p16a-disabled-1' }))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(await runEcommerceMonitorSchedulerTick()).toEqual({ scheduled: 0, enqueued: 0 });
    mocks.ecommerceEnabled = true; mocks.fetchEnabled = false;
    expect(isEcommerceMonitorExecutable()).toBe(false);
    await expect(createEcommerceMonitor({ clientId: new mongoose.Types.ObjectId(), input: baseInput(), idempotencyKey: 'p16a-disabled-2' }))
      .rejects.toMatchObject({ code: 'PUBLIC_DATA_FETCH_UNAVAILABLE' });
    expect(await runEcommerceMonitorSchedulerTick()).toEqual({ scheduled: 0, enqueued: 0 });
  });

  it('validates HTTPS 443 inputs, supported regions, safe JSON paths and currencies', async () => {
    expect(validateEcommerceMonitorSubmission(baseInput()).currencyFractionDigits).toBe(2);
    expect(validateEcommerceMonitorSubmission(baseInput({ targetRegion: 'DE' })).targetRegion).toBe('Germany');
    for (const path of ['__proto__.polluted', 'product.constructor.name', 'product.prototype', 'a.$where', 'a[999999999999999999999]']) {
      expect(() => validateEcommerceFieldPath(path)).toThrow();
    }
    expect(validateEcommerceFieldPath('items[0].offer.price')).toBe('items.0.offer.price');
    for (const overrides of [
      { productUrl: 'http://example.com/p' }, { productUrl: 'https://example.com:8443/p' },
      { productUrl: 'https://user:pass@example.com/p' }, { targetRegion: 'Mars' }, { currency: 'XXX' },
    ]) expect(() => validateEcommerceMonitorSubmission(baseInput(overrides))).toThrow();
    await validateEcommerceMonitorTarget('https://example.com/api');
    expect(mocks.target).toHaveBeenCalledWith('https://example.com/api', { allowedPorts: [443] });
    const participant = await client('node_participant');
    await expect(createEcommerceMonitor({ clientId: participant.user._id, input: baseInput(), idempotencyKey: 'p16a-role-denied' }))
      .rejects.toMatchObject({ code: 'ACCOUNT_NOT_AUTHORIZED' });
  });

  it('converts prices to exact minor units and rejects precision loss', () => {
    expect(priceToMinorUnits('19.90', 'PKR')).toBe(1990);
    expect(priceToMinorUnits('1.005', 'KWD')).toBe(1005);
    expect(priceToMinorUnits('42', 'JPY')).toBe(42);
    expect(minorUnitsToDecimal(1990, 2)).toBe('19.90');
    expect(() => priceToMinorUnits('1.001', 'PKR')).toThrow(/fractional digits/i);
    expect(() => priceToMinorUnits('-1', 'USD')).toThrow();
    expect(() => priceToMinorUnits('9007199254740992', 'USD')).toThrow(/range/i);
  });

  it('reserves credits idempotently, schedules one linked PUBLIC_DATA_FETCH task and stores actual price history', async () => {
    const { user, wallet, monitors, tasks } = await client();
    const created = await createEcommerceMonitor({ clientId: user._id, input: baseInput(), idempotencyKey: 'p16a-idem-key-001' });
    monitors.push({ _id: created.monitor._id });
    expect((await Wallet.findById(wallet._id)).balance).toBe(80);
    const retry = await createEcommerceMonitor({ clientId: user._id, input: baseInput(), idempotencyKey: 'p16a-idem-key-001' });
    expect(String(retry.monitor._id)).toBe(String(created.monitor._id));
    const scheduled = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    tasks.push(scheduled.task);
    expect(scheduled.task.serviceType).toBe('PUBLIC_DATA_FETCH');
    expect(scheduled.task.executionLimit).toBe(1);
    const [observation] = await EcommerceObservation.find({ monitorId: created.monitor._id });
    await runTransaction(session => settleEcommerceObservation({ task: scheduled.task, node: { _id: new mongoose.Types.ObjectId(), region: 'Pakistan' },
      publicFetch: { httpStatus: 200, contentType: 'application/json; charset=utf-8', content: '{"product":{"price":19.90,"stock":3}}',
        totalTimeMs: 45, responseSizeBytes: 32 }, session }));
    const details = await getEcommerceMonitor({ monitorId: created.monitor._id, clientId: user._id });
    expect(details.monitor.currentPrice).toBe('19.90');
    expect(details.monitor.stockAvailable).toBe(true);
    expect(details.observations[0].currency).toBe('PKR');
    expect(observation.sequence).toBe(1);

    const second = await scheduleNextEcommerceObservation(created.monitor._id, new Date(Date.now() + 6 * 60_000));
    tasks.push(second.task);
    await runTransaction(session => settleEcommerceObservation({ task: second.task, node: { _id: new mongoose.Types.ObjectId(), region: 'Pakistan' },
      publicFetch: { httpStatus: 200, contentType: 'application/json', content: '{"product":{"price":21,"stock":"out_of_stock"}}',
        totalTimeMs: 50, responseSizeBytes: 48 }, session }));
    const history = await getEcommerceHistory({ monitorId: created.monitor._id, clientId: user._id, limit: 10 });
    expect(history.observations.map(item => item.price)).toEqual(['19.90', '21.00']);
    expect(history.observations[1].direction).toBe('increase');
    expect(history.observations[1].priceChangePercent).toBe('5.53');
    expect(history.observations[1].stockAvailable).toBe(false);
    expect((await Wallet.findById(wallet._id)).balance).toBe(80);
  });

  it('atomically prevents concurrent scheduler claims from creating duplicate runs', async () => {
    const { user, monitors, tasks } = await client();
    const created = await createEcommerceMonitor({ clientId: user._id, input: baseInput(), idempotencyKey: 'p16a-race-001' });
    monitors.push({ _id: created.monitor._id });
    const results = await Promise.allSettled([
      scheduleNextEcommerceObservation(created.monitor._id, new Date()),
      scheduleNextEcommerceObservation(created.monitor._id, new Date()),
    ]);
    tasks.push(...results.filter(result => result.status === 'fulfilled' && result.value).map(result => result.value.task));
    expect(await EcommerceObservation.countDocuments({ monitorId: created.monitor._id })).toBe(1);
    expect(await TestingTask.countDocuments({ ecommerceMonitorId: created.monitor._id })).toBe(1);
  });

  it('settles persisted PUBLIC_DATA_FETCH evidence once and persists the linked commerce observation', async () => {
    const context = await client();
    const { user, monitors, tasks, relatedUsers } = context;
    const created = await createEcommerceMonitor({ clientId: user._id,
      input: baseInput({ maxRuns: 1, creditBudget: 10 }), idempotencyKey: 'p16a-settlement-001' });
    monitors.push({ _id: created.monitor._id });
    const scheduled = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    tasks.push(scheduled.task);

    const suffix = new mongoose.Types.ObjectId();
    const [nodeUser] = await User.create([{ name: 'Commerce node', email: `p16a_node_${suffix}@test.io`,
      password: 'fixture', role: 'node_participant', status: 'active', isVerified: true }]);
    relatedUsers.push(nodeUser._id);
    await Wallet.create([{ userId: nodeUser._id, balance: 0 }]);
    const [node] = await NodeDevice.create([{ userId: nodeUser._id, deviceName: 'Commerce fixture', region: 'Pakistan',
      countryCode: 'PK', countryName: 'Pakistan', egressVerified: true, egressCountryCode: 'PK', egressCountryName: 'Pakistan',
      egressDetectionMethod: 'backend_http_egress', egressDetectedAt: new Date(), egressExpiresAt: new Date(Date.now() + 600_000),
      status: 'active', bandwidthLimitMB: 100, usedBandwidthMB: 0, maxConcurrentTasks: 1, currentActiveTasks: 1 }]);
    scheduled.task.status = 'running'; scheduled.task.assignedNodeId = node._id; await scheduled.task.save();
    const { session: route } = await createRoutingSession({ taskId: scheduled.task._id, clientId: user._id, nodeId: node._id });
    route.status = 'active'; await route.save();
    await TaskSession.create([{ taskId: scheduled.task._id, clientId: user._id, nodeId: node._id,
      sessionToken: `p16a-${suffix}`, status: 'running' }]);
    await EcommerceObservation.updateOne({ _id: scheduled.observation._id }, { $set: { status: 'running', startedAt: new Date() } });

    const content = '{"product":{"price":12.34,"stock":true}}';
    const resultPayload = { contractVersion: PUBLIC_DATA_FETCH_VERSION, serviceType: 'PUBLIC_DATA_FETCH',
      taskId: String(scheduled.task._id), routingSessionId: String(route._id), nodeId: String(node._id),
      targetRegion: 'Pakistan', executedAt: new Date().toISOString(), success: true, successRate: 100,
      statusCode: 200, latencyMs: 45, bandwidthUsedMB: 0.01, uploadBandwidthMB: 0, packetLoss: null,
      resultData: { schemaVersion: 1, finalUrl: scheduled.task.targetUrl, contentType: 'application/json',
        content, responseSizeBytes: Buffer.byteLength(content), httpStatus: 200, ttfbMs: 10, totalTimeMs: 45 } };
    const first = await settleTaskResult(route._id, resultPayload);
    const duplicate = await settleTaskResult(route._id, resultPayload);
    expect(first.settled).toBe(true);
    expect(duplicate.settled).toBe(false);
    expect(await TaskResult.countDocuments({ taskId: scheduled.task._id })).toBe(1);
    expect(await EcommerceObservation.findById(scheduled.observation._id)).toMatchObject({ status: 'observed', priceMinorUnits: 1234, stockAvailable: true });
    expect((await EcommerceMonitor.findById(created.monitor._id)).toObject()).toMatchObject({ status: 'completed', spentCredits: 10, inFlightCredits: 0 });
  });

  it('does not count malformed JSON as a price change and releases the reserved observation cost', async () => {
    const { user, wallet, monitors, tasks } = await client();
    const created = await createEcommerceMonitor({ clientId: user._id, input: baseInput(), idempotencyKey: 'p16a-failure-001' });
    monitors.push({ _id: created.monitor._id });
    const scheduled = await scheduleNextEcommerceObservation(created.monitor._id, new Date()); tasks.push(scheduled.task);
    await runTransaction(session => settleEcommerceObservation({ task: scheduled.task, node: { _id: new mongoose.Types.ObjectId(), region: 'Pakistan' },
      publicFetch: { httpStatus: 200, contentType: 'application/json', content: '{not json', totalTimeMs: 12, responseSizeBytes: 9 }, session }));
    const monitor = await EcommerceMonitor.findById(created.monitor._id);
    expect(monitor.currentPriceMinorUnits).toBeNull();
    expect(monitor.failedRuns).toBe(1);
    expect(monitor.availableCredits).toBe(20);
    expect((await Wallet.findById(wallet._id)).balance).toBe(80);
    const failureTask = await TestingTask.findById(scheduled.task._id);
    await runTransaction(session => failEcommerceObservation({ task: failureTask, reason: 'should be idempotent', session }));
    expect((await EcommerceObservation.findOne({ taskId: scheduled.task._id })).status).toBe('failed');
  });

  it('enforces owner scoped reads and cancels/refunds unstarted work once', async () => {
    const { user, wallet, monitors } = await client();
    const other = await client();
    const created = await createEcommerceMonitor({ clientId: user._id, input: baseInput(), idempotencyKey: 'p16a-cancel-001' });
    monitors.push({ _id: created.monitor._id });
    expect(await getEcommerceMonitor({ monitorId: created.monitor._id, clientId: other.user._id })).toBeNull();
    const cancelled = await cancelEcommerceMonitor({ monitorId: created.monitor._id, clientId: user._id });
    expect(cancelled.cancelled).toBe(true);
    expect((await Wallet.findById(wallet._id)).balance).toBe(100);
    expect((await cancelEcommerceMonitor({ monitorId: created.monitor._id, clientId: user._id })).cancelled).toBe(false);
    expect((await Wallet.findById(wallet._id)).balance).toBe(100);
  });

  it('rejects valid ISO countries without live verified nodes and allows verified dynamic countries', async () => {
    const ctx = await client('platform_client', { withVerifiedNode: false });
    const { user, wallet, monitors } = ctx;

    await expect(createEcommerceMonitor({ clientId: user._id, input: baseInput({ targetRegion: 'France', executionMode: 'node' }), idempotencyKey: 'p16a-no-nodes-fr' }))
      .rejects.toMatchObject({ status: 400, code: 'REGION_UNAVAILABLE' });
    expect((await Wallet.findById(wallet._id)).balance).toBe(100);

    await attachVerifiedNode(ctx, { countryCode: 'DE', countryName: 'Germany', verified: false });
    await attachVerifiedNode(ctx, { countryCode: 'DE', countryName: 'Germany', verified: true, expired: true });
    await expect(createEcommerceMonitor({ clientId: user._id, input: baseInput({ targetRegion: 'Germany', executionMode: 'node' }), idempotencyKey: 'p16a-unverified-de' }))
      .rejects.toMatchObject({ status: 400, code: 'REGION_UNAVAILABLE' });

    await attachVerifiedNode(ctx, { countryCode: 'CA', countryName: 'Canada' });
    const created = await createEcommerceMonitor({ clientId: user._id, input: baseInput({ targetRegion: 'CA', executionMode: 'node' }), idempotencyKey: 'p16a-verified-ca' });
    monitors.push({ _id: created.monitor._id });
    expect(created.monitor.targetRegion).toBe('Canada');
  });

  it('tracks HTML product pages via JSON-LD auto, OpenGraph meta, and CSS selectors', async () => {
    const { user, monitors, tasks } = await client();
    const jsonLdMonitor = await createEcommerceMonitor({
      clientId: user._id,
      input: baseInput({
        productUrl: 'https://shop.example/p/1',
        priceFieldPath: 'auto',
        stockFieldPath: 'auto',
        maxRuns: 2,
        creditBudget: 20,
      }),
      idempotencyKey: 'ecom-html-jsonld-1',
    });
    monitors.push({ _id: jsonLdMonitor.monitor._id });
    const s1 = await scheduleNextEcommerceObservation(jsonLdMonitor.monitor._id, new Date());
    tasks.push(s1.task);
    const htmlJsonLd = '<!doctype html><html><head><script type="application/ld+json">{"@type":"Product","name":"Chair","offers":{"price":"1499.50","availability":"https://schema.org/InStock"}}</script></head><body><h1>Chair</h1></body></html>';
    await runTransaction(session => settleEcommerceObservation({
      task: s1.task,
      node: { _id: new mongoose.Types.ObjectId(), region: 'Pakistan' },
      publicFetch: { httpStatus: 200, contentType: 'text/html; charset=utf-8', content: htmlJsonLd, totalTimeMs: 42, responseSizeBytes: Buffer.byteLength(htmlJsonLd) },
      session,
    }));
    const updated1 = await EcommerceMonitor.findById(jsonLdMonitor.monitor._id);
    expect(updated1.currentPriceMinorUnits).toBe(149950);
    expect(updated1.stockAvailable).toBe(true);

    const cssMonitor = await createEcommerceMonitor({
      clientId: user._id,
      input: baseInput({
        productUrl: 'https://shop.example/p/2',
        priceFieldPath: 'css:.price_color',
        stockFieldPath: 'meta:og:availability',
        currency: 'USD',
        maxRuns: 1,
        creditBudget: 10,
      }),
      idempotencyKey: 'ecom-html-css-1',
    });
    monitors.push({ _id: cssMonitor.monitor._id });
    const s2 = await scheduleNextEcommerceObservation(cssMonitor.monitor._id, new Date());
    tasks.push(s2.task);
    const htmlCss = '<html><head><meta property="og:availability" content="OutOfStock"></head><body><span class="price_color">$51.77</span></body></html>';
    await runTransaction(session => settleEcommerceObservation({
      task: s2.task,
      node: { _id: new mongoose.Types.ObjectId(), region: 'Pakistan' },
      publicFetch: { httpStatus: 200, contentType: 'text/html', content: htmlCss, totalTimeMs: 31, responseSizeBytes: Buffer.byteLength(htmlCss) },
      session,
    }));
    const updated2 = await EcommerceMonitor.findById(cssMonitor.monitor._id);
    expect(updated2.currentPriceMinorUnits).toBe(5177);
    expect(updated2.stockAvailable).toBe(false);

    // Also accepts real retail stock strings like "In stock (22 available)" without falsely failing
    const retailCssMonitor = await createEcommerceMonitor({
      clientId: user._id,
      input: baseInput({
        productUrl: 'https://shop.example/p/3',
        priceFieldPath: 'css:.price_color',
        stockFieldPath: 'css:.instock',
        currency: 'GBP',
        maxRuns: 1,
        creditBudget: 10,
      }),
      idempotencyKey: 'ecom-html-retail-1',
    });
    monitors.push({ _id: retailCssMonitor.monitor._id });
    const s3 = await scheduleNextEcommerceObservation(retailCssMonitor.monitor._id, new Date());
    tasks.push(s3.task);
    const htmlRetail = '<html><head><meta property="og:title" content="Book Title" /></head><body><p class="price_color">£51.77</p><p class="instock availability">In stock (22 available)</p></body></html>';
    await runTransaction(session => settleEcommerceObservation({
      task: s3.task,
      node: { _id: new mongoose.Types.ObjectId(), region: 'Pakistan' },
      publicFetch: { httpStatus: 200, contentType: 'text/html', content: htmlRetail, totalTimeMs: 30, responseSizeBytes: Buffer.byteLength(htmlRetail) },
      session,
    }));
    const updated3 = await EcommerceMonitor.findById(retailCssMonitor.monitor._id);
    expect(updated3.currentPriceMinorUnits).toBe(5177);
    expect(updated3.stockAvailable).toBe(true);
  });

  it('extracts product image, original compare-at discount, description changes, and classifies CAPTCHA/JS pages honestly', async () => {
    const { user, monitors, tasks } = await client();
    const created = await createEcommerceMonitor({
      clientId: user._id,
      input: baseInput({
        productName: 'Gaming Monitor 27"',
        productUrl: 'https://shop.example/p/monitor-27',
        priceFieldPath: 'auto',
        stockFieldPath: 'auto',
        currency: 'USD',
        maxRuns: 4,
        creditBudget: 40,
      }),
      idempotencyKey: 'ecom-rich-meta-1',
    });
    monitors.push({ _id: created.monitor._id });
    expect(created.monitor.websiteDomain).toBe('shop.example');

    // Run 1: Image, compare-at discount (400 -> 300 = 25% OFF), and description extracted
    const s1 = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    tasks.push(s1.task);
    const html1 = `<!doctype html><html><head>
      <meta property="og:title" content="UltraSharp 27 QHD" />
      <meta property="og:image" content="/media/monitor-27.jpg" />
      <meta property="product:original_price:amount" content="400.00" />
      <script type="application/ld+json">{"@type":"Product","name":"UltraSharp 27 QHD","description":"144Hz IPS display panel.","offers":{"price":"300.00","availability":"https://schema.org/InStock"}}</script>
    </head><body></body></html>`;
    await runTransaction(session => settleEcommerceObservation({
      task: s1.task,
      node: { _id: new mongoose.Types.ObjectId(), region: 'Pakistan' },
      publicFetch: { httpStatus: 200, contentType: 'text/html', content: html1, totalTimeMs: 40, responseSizeBytes: Buffer.byteLength(html1) },
      session,
    }));
    const after1 = await EcommerceMonitor.findById(created.monitor._id);
    expect(after1.extractedTitle).toBe('UltraSharp 27 QHD');
    expect(after1.productImageUrl).toBe('https://shop.example/media/monitor-27.jpg');
    expect(after1.originalPriceMinorUnits).toBe(40000);
    expect(after1.currentPriceMinorUnits).toBe(30000);
    expect(after1.discountPercent).toBe(25);
    expect(after1.productDescription).toBe('144Hz IPS display panel.');
    expect(after1.descriptionChanged).toBe(false);

    // Run 2: Description & stock change detected
    await EcommerceMonitor.updateOne({ _id: created.monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const s2 = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    tasks.push(s2.task);
    const html2 = `<!doctype html><html><head>
      <script type="application/ld+json">{"@type":"Product","name":"UltraSharp 27 QHD","description":"165Hz IPS display panel with HDR400.","offers":{"price":"270.00","availability":"https://schema.org/OutOfStock"}}</script>
    </head><body></body></html>`;
    const obs2 = await runTransaction(session => settleEcommerceObservation({
      task: s2.task,
      node: { _id: new mongoose.Types.ObjectId(), region: 'Pakistan' },
      publicFetch: { httpStatus: 200, contentType: 'text/html', content: html2, totalTimeMs: 44, responseSizeBytes: Buffer.byteLength(html2) },
      session,
    }));
    expect(obs2.descriptionChanged).toBe(true);
    expect(obs2.stockChanged).toBe(true);
    expect(obs2.priceDirection).toBe('decrease');

    // Run 3: Cloudflare CAPTCHA challenge never fakes price & marks captcha_blocked
    await EcommerceMonitor.updateOne({ _id: created.monitor._id }, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
    const s3 = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    tasks.push(s3.task);
    const cfHtml = '<html><head><title>Just a moment...</title></head><body><div>Checking your browser before accessing shop.example</div></body></html>';
    const obs3 = await runTransaction(session => settleEcommerceObservation({
      task: s3.task,
      node: { _id: new mongoose.Types.ObjectId(), region: 'Pakistan' },
      publicFetch: { httpStatus: 403, contentType: 'text/html', content: cfHtml, totalTimeMs: 35, responseSizeBytes: Buffer.byteLength(cfHtml) },
      session,
    }));
    expect(obs3.status).toBe('failed');
    expect(obs3.failureCategory).toBe('captcha_blocked');
    const after3 = await EcommerceMonitor.findById(created.monitor._id);
    expect(after3.currentPriceMinorUnits).toBe(27000); // Previous validated price preserved
    expect(after3.lastFailureCategory).toBe('captcha_blocked');
  });
});
