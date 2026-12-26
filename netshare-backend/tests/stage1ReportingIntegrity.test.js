import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  ecommerceEnabled: true,
  fetchEnabled: true,
  uptimeEnabled: true,
  target: vi.fn().mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' }),
  price: vi.fn().mockResolvedValue({ quote: { totalCredits: 10, executionLimit: 1, version: 'test' } }),
}));

vi.mock('../config/env.js', async importOriginal => {
  const actual = await importOriginal();
  const config = { ...actual.default };
  Object.defineProperty(config, 'ecommerceMonitorEnabled', { get: () => mocks.ecommerceEnabled });
  Object.defineProperty(config, 'publicDataFetchEnabled', { get: () => mocks.fetchEnabled });
  Object.defineProperty(config, 'regionalUptimeMonitorEnabled', { get: () => mocks.uptimeEnabled });
  return { default: config };
});
vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: mocks.target,
  validateRedirect: vi.fn(),
  validateTaskExecutionTarget: vi.fn(),
}));
vi.mock('../services/pricingService.js', () => ({
  estimateTaskPrice: mocks.price,
  PRICING_VERSION: 'test',
}));

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import CreditTransaction from '../models/CreditTransaction.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import { processUptimeAlarms } from '../services/uptimeAlarmService.js';
import Notification from '../models/Notification.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import {
  buildEcommerceExport,
  createEcommerceMonitor,
  getEcommerceMonitor,
  scheduleNextEcommerceObservation,
  settleEcommerceObservation,
} from '../services/ecommerceMonitorService.js';
import {
  buildPriceComparisonGroups,
  evaluateListingMatch,
  isMonitorObservationStale,
} from '../services/ecommerceIdentityService.js';
import {
  buildUptimeReportExport,
  classifyProbeVerification,
  createRegionalUptimeMonitor,
  enrichRunsWithVerification,
  findIndependentCorroboration,
  getRegionalUptimeMonitor,
  scheduleNextRegionalUptimeRun,
  settleRegionalUptimeRun,
  uptimeSummary,
} from '../services/regionalUptimeMonitorService.js';

let ctx = null;

const createCtx = async () => {
  const suffix = new mongoose.Types.ObjectId();
  const [user] = await User.create([{
    name: 'Stage1 Client', email: `s1_client_${suffix}@test.io`,
    password: 'fixture', role: 'platform_client', status: 'active', isVerified: true,
  }]);
  await Wallet.create([{ userId: user._id, balance: 500 }]);
  const [nodeUser] = await User.create([{
    name: 'Stage1 Node', email: `s1_node_${suffix}@test.io`,
    password: 'fixture', role: 'node_participant', status: 'active', isVerified: true,
  }]);
  const now = Date.now();
  const [pkNode] = await NodeDevice.create([{
    userId: nodeUser._id, deviceName: `s1_pk_${suffix}`, deviceId: `s1_pk_${suffix}`,
    region: 'Pakistan', countryCode: 'PK', countryName: 'Pakistan',
    egressVerified: true, egressCountryCode: 'PK', egressCountryName: 'Pakistan',
    egressDetectionMethod: 'backend_http_egress', egressDetectedAt: new Date(now),
    egressExpiresAt: new Date(now + 600_000), geoConfidence: 'high',
    egressConnectionClass: 'direct', status: 'active', healthScore: 0.95, lastSeenAt: new Date(now),
  }]);
  const [deNode] = await NodeDevice.create([{
    userId: nodeUser._id, deviceName: `s1_de_${suffix}`, deviceId: `s1_de_${suffix}`,
    region: 'Germany', countryCode: 'DE', countryName: 'Germany',
    egressVerified: true, egressCountryCode: 'DE', egressCountryName: 'Germany',
    egressDetectionMethod: 'backend_http_egress', egressDetectedAt: new Date(now),
    egressExpiresAt: new Date(now + 600_000), geoConfidence: 'high',
    egressConnectionClass: 'direct', status: 'active', healthScore: 0.95, lastSeenAt: new Date(now),
  }]);
  const pkSock = { id: `sock_s1pk_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
  const deSock = { id: `sock_s1de_${suffix}`, user: nodeUser, join: () => {}, emit: () => {}, disconnect: () => {} };
  await connectNode(pkSock, pkNode);
  await connectNode(deSock, deNode);
  return { user, nodeUser, pkNode, deNode, pkSock, deSock, ecMonitors: [], upMonitors: [] };
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const M of [EcommerceMonitor, EcommerceObservation, RegionalUptimeMonitor, RegionalUptimeRun, Notification]) await M.init();
});

afterEach(async () => {
  if (!ctx) return;
  const c = ctx;
  ctx = null;
  await disconnectNode(c.pkSock, 'cleanup');
  await disconnectNode(c.deSock, 'cleanup');
  const uIds = [c.user._id, c.nodeUser._id];
  const tIds = await TestingTask.find({ clientId: c.user._id }).distinct('_id');
  await Promise.all([
    EcommerceObservation.deleteMany({ monitorId: { $in: c.ecMonitors } }),
    EcommerceMonitor.deleteMany({ _id: { $in: c.ecMonitors } }),
    RegionalUptimeRun.deleteMany({ monitorId: { $in: c.upMonitors } }),
    RegionalUptimeMonitor.deleteMany({ _id: { $in: c.upMonitors } }),
    Notification.deleteMany({ userId: { $in: uIds } }),
    TestingTask.deleteMany({ _id: { $in: tIds } }),
    NodeDevice.deleteMany({ _id: { $in: [c.pkNode._id, c.deNode._id] } }),
    CreditTransaction.deleteMany({ userId: { $in: uIds } }),
    Wallet.deleteMany({ userId: { $in: uIds } }),
    User.deleteMany({ _id: { $in: uIds } }),
  ]);
});

afterAll(async () => { await mongoose.disconnect(); });

describe('Stage 1 — E-commerce Reporting Integrity', () => {
  it('preserves valid price and marks availability Unverified when optional JSON stock field is missing', async () => {
    ctx = await createCtx();
    const created = await createEcommerceMonitor({
      clientId: ctx.user._id,
      idempotencyKey: `s1-json-miss-stock-${Date.now()}`,
      input: {
        productName: 'Headphones A',
        productUrl: 'https://store-c.example/api/item.json',
        targetRegion: 'Pakistan',
        priceFieldPath: 'product.price',
        stockFieldPath: 'product.stock',
        currency: 'PKR',
        intervalMinutes: 5,
        maxRuns: 2,
        creditBudget: 20,
      },
    });
    ctx.ecMonitors.push(created.monitor._id);

    const sched = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    await runTransaction(session => settleEcommerceObservation({
      task: sched.task,
      node: ctx.pkNode,
      publicFetch: {
        httpStatus: 200,
        contentType: 'application/json',
        content: '{"product":{"price":11900}}',
        totalTimeMs: 42,
      },
      session,
    }));

    const detail = await getEcommerceMonitor({ monitorId: created.monitor._id, clientId: ctx.user._id });
    expect(detail.monitor.currentPrice).toBe('11900.00');
    expect(detail.monitor.stockAvailable).toBeNull();
    expect(detail.monitor.availabilityLabel).toBe('Unverified');
    expect(detail.monitor.stockVerificationStatus).toBe('unverified');
    expect(detail.monitor.stockWarning).toMatch(/Unverified/i);
    expect(detail.monitor.failedRuns).toBe(0);
    expect(detail.observations[0].status).toBe('observed');
    expect(detail.observations[0].availabilityLabel).toBe('Unverified');
    expect(detail.observations[0].stockAvailable).toBeNull();

    // Exports must label missing stock as Unverified (not Unknown or Out of Stock)
    const csv = await buildEcommerceExport({ clientId: ctx.user._id, monitorId: created.monitor._id, format: 'csv' });
    const csvText = csv.buffer.toString('utf8');
    expect(csvText).toContain('Unverified');
    expect(csvText).not.toContain('"Out of Stock"');

    const html = await buildEcommerceExport({ clientId: ctx.user._id, monitorId: created.monitor._id, format: 'html' });
    const htmlText = html.buffer.toString('utf8');
    expect(htmlText).toContain('Unverified');
    expect(htmlText).not.toContain('<td>Unknown</td>');

    const pdf = await buildEcommerceExport({ clientId: ctx.user._id, monitorId: created.monitor._id, format: 'pdf' });
    expect(pdf.contentType).toBe('application/pdf');
    expect(pdf.buffer.subarray(0, 4).toString()).toBe('%PDF');

    const json = await buildEcommerceExport({ clientId: ctx.user._id, monitorId: created.monitor._id, format: 'json' });
    const parsedJson = JSON.parse(json.buffer.toString('utf8'));
    expect(parsedJson.monitors[0].availabilityLabel).toBe('Unverified');
  });

  it('preserves valid price and marks availability Unverified when optional HTML stock selector is missing', async () => {
    ctx = await createCtx();
    const created = await createEcommerceMonitor({
      clientId: ctx.user._id,
      idempotencyKey: `s1-html-miss-stock-${Date.now()}`,
      input: {
        productName: 'Laptop X',
        productUrl: 'https://shop.example/laptop-x',
        targetRegion: 'Pakistan',
        priceFieldPath: 'css:.price',
        stockFieldPath: 'css:.stock-badge',
        currency: 'USD',
        intervalMinutes: 5,
        maxRuns: 2,
        creditBudget: 20,
      },
    });
    ctx.ecMonitors.push(created.monitor._id);

    const sched = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    await runTransaction(session => settleEcommerceObservation({
      task: sched.task,
      node: ctx.pkNode,
      publicFetch: {
        httpStatus: 200,
        contentType: 'text/html',
        content: '<html><head><title>Laptop X</title></head><body><span class="price">$999.00</span></body></html>',
        totalTimeMs: 55,
      },
      session,
    }));

    const detail = await getEcommerceMonitor({ monitorId: created.monitor._id, clientId: ctx.user._id });
    expect(detail.monitor.currentPrice).toBe('999.00');
    expect(detail.monitor.stockAvailable).toBeNull();
    expect(detail.monitor.availabilityLabel).toBe('Unverified');
    expect(detail.monitor.stockWarning).toMatch(/Unverified/i);
  });

  it('preserves valid price when stock extraction returns an unrecognizable value', async () => {
    ctx = await createCtx();
    const created = await createEcommerceMonitor({
      clientId: ctx.user._id,
      idempotencyKey: `s1-bad-stock-${Date.now()}`,
      input: {
        productName: 'Tablet Z',
        productUrl: 'https://shop.example/tablet-z',
        targetRegion: 'Pakistan',
        priceFieldPath: 'css:.price',
        stockFieldPath: 'css:.availability',
        currency: 'USD',
        intervalMinutes: 5,
        maxRuns: 2,
        creditBudget: 20,
      },
    });
    ctx.ecMonitors.push(created.monitor._id);

    const sched = await scheduleNextEcommerceObservation(created.monitor._id, new Date());
    await runTransaction(session => settleEcommerceObservation({
      task: sched.task,
      node: ctx.pkNode,
      publicFetch: {
        httpStatus: 200,
        contentType: 'text/html',
        content: '<html><body><span class="price">$450.00</span><span class="availability">Call store for details</span></body></html>',
        totalTimeMs: 48,
      },
      session,
    }));

    const detail = await getEcommerceMonitor({ monitorId: created.monitor._id, clientId: ctx.user._id });
    expect(detail.monitor.currentPrice).toBe('450.00');
    expect(detail.monitor.stockAvailable).toBeNull();
    expect(detail.monitor.availabilityLabel).toBe('Unverified');
    expect(detail.monitor.stockWarning).toMatch(/could not be verified|Unverified/i);
  });

  it('distinguishes verified In Stock, Out of Stock, incompatible variants, different currencies, and stale observations', () => {
    const now = new Date();
    const old = new Date(now.getTime() - 72 * 3600_000);
    const base = {
      productGroupName: 'Wireless Phone',
      brand: 'Acme',
      condition: 'new',
      variant: '128GB Black',
      currencyFractionDigits: 2,
      lastObservedAt: now,
    };

    const a = { _id: 'm1', ...base, productName: 'Phone A', seller: 'Store A', currency: 'USD', currentPriceMinorUnits: 50000, stockAvailable: true };
    const b = { _id: 'm2', ...base, productName: 'Phone B', seller: 'Store B', currency: 'USD', currentPriceMinorUnits: 55000, stockAvailable: false };
    const diffVar = { _id: 'm3', ...base, productName: 'Phone 256GB', seller: 'Store C', variant: '256GB Black', currency: 'USD', currentPriceMinorUnits: 60000, stockAvailable: true };
    const diffCur = { _id: 'm4', ...base, productName: 'Phone PKR', seller: 'Store D', currency: 'PKR', currentPriceMinorUnits: 14000000, stockAvailable: true };
    const stale = { _id: 'm5', ...base, productName: 'Phone Stale', seller: 'Store E', currency: 'USD', currentPriceMinorUnits: 40000, stockAvailable: true, lastObservedAt: old, intervalMinutes: 60 };

    expect(evaluateListingMatch(a, diffVar).matchStatus).toBe('different');
    expect(isMonitorObservationStale(stale, now)).toBe(true);
    expect(isMonitorObservationStale(a, now)).toBe(false);

    const groups = buildPriceComparisonGroups([a, b, diffVar, diffCur, stale], { excludeStale: true, now });
    // The colour does not separate offers, the storage size does. Separate buckets: USD 128GB, USD 256GB, PKR 128GB
    expect(groups).toHaveLength(3);
    const usd128 = groups.find(g => g.currency === 'USD' && g.variant === '128gb');
    expect(usd128.listings.find(l => l.monitorId === 'm1').availabilityLabel).toBe('In Stock');
    expect(usd128.listings.find(l => l.monitorId === 'm2').availabilityLabel).toBe('Out of Stock');
    expect(usd128.listings.find(l => l.monitorId === 'm5').isStale).toBe(true);
    // Stale listing m5 excluded from lowest current price recommendation
    expect(usd128.lowestObservedPriceMinorUnits).toBe(50000);
  });
});

describe('Stage 1 — Regional Uptime Verification & Outage Classification', () => {
  it('classifies Probe Failure, Repeated Probe Failure, Confirmed Outage, and Node Unavailable accurately', () => {
    const t0 = new Date('2026-12-20T10:00:00Z');
    const t1 = new Date('2026-12-20T10:05:00Z');
    const mon = { _id: 'mon-1', targetUrl: 'https://example.com/health', targetRegion: 'Pakistan' };

    // 1. Single failed probe without corroboration -> Probe Failure
    const r1 = {
      monitorId: 'mon-1', sequence: 1, status: 'completed', httpStatus: 503,
      outcomeCategory: 'target_unavailable', availabilitySuccess: false,
      nodeRegion: 'Pakistan', observedConnectionClass: 'direct', completedAt: t0,
    };
    const [e1] = enrichRunsWithVerification([r1], mon, []);
    expect(e1.verificationStatus).toBe('probe_failure');
    expect(e1.verificationLabel).toBe('Probe Failure');
    expect(e1.consecutiveFailures).toBe(1);
    expect(e1.corroborationCount).toBe(0);
    expect(e1.probeSource).toBe('Android Node (Direct)');

    // 2. Repeated failure from ONE monitor without corroboration -> Repeated Probe Failure
    const r2 = { ...r1, sequence: 2, completedAt: t1 };
    const enriched2 = enrichRunsWithVerification([r1, r2], mon, []);
    expect(enriched2[1].verificationStatus).toBe('repeated_probe_failure');
    expect(enriched2[1].verificationLabel).toBe('Repeated Probe Failure');
    expect(enriched2[1].consecutiveFailures).toBe(2);
    expect(enriched2[1].corroborationCount).toBe(0);

    // 3. Independently corroborated by a distinct region/monitor in same window -> Confirmed Outage
    const peerFail = {
      monitorId: 'mon-2', sequence: 1, status: 'completed', httpStatus: 503,
      outcomeCategory: 'target_unavailable', availabilitySuccess: false,
      nodeRegion: 'Germany', observedConnectionClass: 'direct', completedAt: new Date(t1.getTime() + 60_000),
    };
    const corr = findIndependentCorroboration({ run: r2, monitor: mon, peerRuns: [peerFail] });
    expect(corr.corroborated).toBe(true);
    expect(corr.corroborationCount).toBe(1);
    const verConfirmed = classifyProbeVerification({ run: r2, monitor: mon, consecutiveFailures: 2, corroboration: corr });
    expect(verConfirmed.verificationStatus).toBe('confirmed_outage');
    expect(verConfirmed.verificationLabel).toBe('Confirmed Outage');

    // 4. No device for the check -> check error (NOT target down, does NOT increment streak)
    const nodeDown = {
      monitorId: 'mon-1', sequence: 3, status: 'failed', httpStatus: null,
      failureCategory: 'node_unavailable', outcomeCategory: 'node_unavailable',
      availabilitySuccess: false, errorReason: 'No eligible node available',
      nodeRegion: 'Pakistan', observedConnectionClass: 'direct', completedAt: new Date(t1.getTime() + 300_000),
    };
    const enrichedNodeDown = enrichRunsWithVerification([r1, nodeDown], mon, [peerFail]);
    expect(enrichedNodeDown[1].verificationStatus).toBe('check_error');
    expect(enrichedNodeDown[1].verificationLabel).toBe('Check error');
    expect(enrichedNodeDown[1].errorReason).toBe('NetShare couldn\'t run this check: no device was available in this region before the deadline.');
    expect(enrichedNodeDown[1].isTargetOutage).toBe(false);
    expect(enrichedNodeDown[1].consecutiveFailures).toBe(0);

    const summary = uptimeSummary([r1, r2, nodeDown], mon, new Date('2026-12-20T10:15:00Z'), [peerFail]);
    expect(summary.incidents).toHaveLength(1);
    expect(summary.incidents[0].verificationLabel).toBe('Confirmed Outage');
    expect(summary.keyFindings.some(f => /could not run/.test(f))).toBe(true);
  });

  it('persists corroboration end-to-end across two regional monitors and exports verification columns', async () => {
    ctx = await createCtx();
    const pkMon = await createRegionalUptimeMonitor({
      clientId: ctx.user._id,
      idempotencyKey: `s1-up-pk-${Date.now()}`,
      input: {
        targetUrl: 'https://status.example/health',
        targetRegion: 'Pakistan',
        expectedStatusCode: 200,
        intervalMinutes: 5,
        maxRuns: 3,
        creditBudget: 30,
      },
    });
    const deMon = await createRegionalUptimeMonitor({
      clientId: ctx.user._id,
      idempotencyKey: `s1-up-de-${Date.now()}`,
      input: {
        targetUrl: 'https://status.example/health',
        targetRegion: 'Germany',
        expectedStatusCode: 200,
        intervalMinutes: 5,
        maxRuns: 3,
        creditBudget: 30,
      },
    });
    ctx.upMonitors.push(pkMon.monitor._id, deMon.monitor._id);

    const now = new Date();
    const pkSched = await scheduleNextRegionalUptimeRun(pkMon.monitor._id, now);
    await runTransaction(session => settleRegionalUptimeRun({
      task: pkSched.task,
      node: ctx.pkNode,
      payload: { statusCode: 503, latencyMs: 120, resultData: { error: 'HTTP 503' } },
      session,
      emitNotifications: true,
    }));
    const pkAfterOne = await getRegionalUptimeMonitor({ monitorId: pkMon.monitor._id, clientId: ctx.user._id });
    expect(pkAfterOne.runs[0].verificationLabel).toBe('Probe Failure');
    expect(pkAfterOne.runs[0].corroborationCount).toBe(0);

    // Corroborate from Germany monitor
    const deSched = await scheduleNextRegionalUptimeRun(deMon.monitor._id, now);
    await runTransaction(session => settleRegionalUptimeRun({
      task: deSched.task,
      node: ctx.deNode,
      payload: { statusCode: 503, latencyMs: 140, resultData: { error: 'HTTP 503' } },
      session,
      emitNotifications: true,
    }));

    const deDetail = await getRegionalUptimeMonitor({ monitorId: deMon.monitor._id, clientId: ctx.user._id });
    expect(deDetail.runs[0].verificationLabel).toBe('Confirmed Outage');
    expect(deDetail.runs[0].corroborationCount).toBe(1);

    // Each alarm waits until other places had their time to look. How sure the outage is stays on the runs above.
    await processUptimeAlarms(new Date());
    await processUptimeAlarms(new Date(Date.now() + 120_000));
    const notifTitles = (await Notification.find({ userId: ctx.user._id, type: 'monitor_outage' }).lean()).map(n => n.title);
    expect(notifTitles).toHaveLength(2);
    expect(notifTitles.every(t => / is down$/.test(t))).toBe(true);

    // Verify all 4 exports include verification columns / valid payloads
    const csv = await buildUptimeReportExport({ monitor: deDetail.monitor, summary: deDetail.summary, runs: deDetail.runs, format: 'csv' });
    expect(csv.body).toContain('verificationLabel');
    expect(csv.body).toContain('Confirmed Outage');
    expect(csv.body).toContain('probeSource');

    const html = await buildUptimeReportExport({ monitor: deDetail.monitor, summary: deDetail.summary, runs: deDetail.runs, format: 'html' });
    expect(html.body).toContain('Verification Status');
    expect(html.body).toContain('Confirmed Outage');

    const pdf = await buildUptimeReportExport({ monitor: deDetail.monitor, summary: deDetail.summary, runs: deDetail.runs, format: 'pdf' });
    expect(pdf.contentType).toBe('application/pdf');
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');

    const json = await buildUptimeReportExport({ monitor: deDetail.monitor, summary: deDetail.summary, runs: deDetail.runs, format: 'json' });
    expect(JSON.parse(json.body).runs[0].verificationLabel).toBe('Confirmed Outage');
  });

  it('rejects non-independent corroboration (same task, same node, both Cloud, retries, node_unavailable, other tenant)', async () => {
    const t0 = new Date('2026-12-20T12:00:00Z');
    const t1 = new Date('2026-12-20T12:02:00Z');
    const sharedTaskId = new mongoose.Types.ObjectId();
    const sameNodeId = new mongoose.Types.ObjectId();
    const otherNodeId = new mongoose.Types.ObjectId();

    const baseRun = {
      monitorId: 'mon-a', taskId: sharedTaskId, executionNodeId: sameNodeId, executionSource: 'node',
      sequence: 1, status: 'completed', httpStatus: 503, outcomeCategory: 'target_unavailable',
      availabilitySuccess: false, nodeRegion: 'Pakistan', observedConnectionClass: 'direct', completedAt: t0,
    };

    // 1. Multiple records from same taskId -> NOT independent
    expect(findIndependentCorroboration({
      run: baseRun,
      peerRuns: [{ ...baseRun, monitorId: 'mon-b', nodeRegion: 'Germany', executionNodeId: otherNodeId, completedAt: t1 }],
    }).corroborated).toBe(false);

    // 2. Multiple retries from one probe/monitor -> NOT independent
    expect(findIndependentCorroboration({
      run: baseRun,
      peerRuns: [{ ...baseRun, taskId: new mongoose.Types.ObjectId(), sequence: 2, completedAt: t1 }],
    }).corroborated).toBe(false);

    // 3. Two monitors on the SAME Android executionNodeId -> NOT independent
    expect(findIndependentCorroboration({
      run: baseRun,
      peerRuns: [{ ...baseRun, monitorId: 'mon-b', taskId: new mongoose.Types.ObjectId(), nodeRegion: 'Germany', completedAt: t1 }],
    }).corroborated).toBe(false);

    // 4. Two monitors BOTH on NetShare Cloud -> NOT independent
    const cloudA = {
      monitorId: 'mon-c1', taskId: new mongoose.Types.ObjectId(), executionNodeId: null, executionSource: 'cloud',
      sequence: 1, status: 'completed', httpStatus: 503, outcomeCategory: 'target_unavailable',
      availabilitySuccess: false, nodeRegion: 'Cloud', observedConnectionClass: 'cloud', completedAt: t0,
    };
    const cloudB = { ...cloudA, monitorId: 'mon-c2', taskId: new mongoose.Types.ObjectId(), completedAt: t1 };
    expect(findIndependentCorroboration({ run: cloudA, peerRuns: [cloudB] }).corroborated).toBe(false);

    // 5. Same-region Android nodes without distinct source class -> NOT independent
    expect(findIndependentCorroboration({
      run: baseRun,
      peerRuns: [{ ...baseRun, monitorId: 'mon-b', taskId: new mongoose.Types.ObjectId(), executionNodeId: otherNodeId, nodeRegion: 'Pakistan', completedAt: t1 }],
    }).corroborated).toBe(false);

    // 6. Node unavailable peer -> NEVER corroborates
    expect(findIndependentCorroboration({
      run: baseRun,
      peerRuns: [{ ...cloudB, outcomeCategory: 'node_unavailable', failureCategory: 'node_unavailable' }],
    }).corroborated).toBe(false);

    // 7. Android node + NetShare Cloud (distinct executionSource & taskId) -> INDEPENDENT
    expect(findIndependentCorroboration({
      run: baseRun,
      peerRuns: [cloudB],
    }).corroborated).toBe(true);

    // 8. Tenant isolation: another user's failed monitor on the exact same URL must NOT corroborate
    ctx = await createCtx();
    const [otherUser] = await User.create([{
      name: 'Other Tenant', email: `s1_other_${Date.now()}@test.io`,
      password: 'fixture', role: 'platform_client', status: 'active', isVerified: true,
    }]);
    await Wallet.create([{ userId: otherUser._id, balance: 100 }]);
    try {
      const m1 = await createRegionalUptimeMonitor({
        clientId: ctx.user._id,
        idempotencyKey: `s1-tenant-a-${Date.now()}`,
        input: { targetUrl: 'https://tenant-iso.example/health', targetRegion: 'Pakistan', executionMode: 'node', expectedStatusCode: 200, intervalMinutes: 5, maxRuns: 2, creditBudget: 20 },
      });
      const m2 = await createRegionalUptimeMonitor({
        clientId: otherUser._id,
        idempotencyKey: `s1-tenant-b-${Date.now()}`,
        input: { targetUrl: 'https://tenant-iso.example/health', targetRegion: 'Germany', executionMode: 'node', expectedStatusCode: 200, intervalMinutes: 5, maxRuns: 2, creditBudget: 20 },
      });
      ctx.upMonitors.push(m1.monitor._id, m2.monitor._id);

      const s1 = await scheduleNextRegionalUptimeRun(m1.monitor._id, new Date());
      const s2 = await scheduleNextRegionalUptimeRun(m2.monitor._id, new Date());
      await runTransaction(session => settleRegionalUptimeRun({
        task: s1.task, node: ctx.pkNode, payload: { statusCode: 503, latencyMs: 100 }, session, emitNotifications: false,
      }));
      await runTransaction(session => settleRegionalUptimeRun({
        task: s2.task, node: ctx.deNode, payload: { statusCode: 503, latencyMs: 100 }, session, emitNotifications: false,
      }));

      const d1 = await getRegionalUptimeMonitor({ monitorId: m1.monitor._id, clientId: ctx.user._id });
      const d2 = await getRegionalUptimeMonitor({ monitorId: m2.monitor._id, clientId: otherUser._id });
      expect(d1.runs[0].verificationLabel).toBe('Probe Failure');
      expect(d2.runs[0].verificationLabel).toBe('Probe Failure');
      expect(d1.runs[0].corroborationCount).toBe(0);
      expect(d2.runs[0].corroborationCount).toBe(0);
    } finally {
      await TestingTask.deleteMany({ clientId: otherUser._id });
      await Wallet.deleteMany({ userId: otherUser._id });
      await User.deleteMany({ _id: otherUser._id });
    }
  });
});
