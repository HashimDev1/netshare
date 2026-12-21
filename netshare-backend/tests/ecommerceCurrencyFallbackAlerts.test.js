import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  target: vi.fn().mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' }),
  price: vi.fn().mockResolvedValue({ quote: { totalCredits: 10, executionLimit: 1, version: 'test' } }),
}));
vi.mock('../config/env.js', async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, default: { ...actual.default, ecommerceMonitorEnabled: true, publicDataFetchEnabled: true, hybrid: { ...actual.default.hybrid, cloudExecutionEnabled: true } } };
});
vi.mock('../services/targetValidationService.js', async importOriginal => ({ ...(await importOriginal()), validateTarget: mocks.target }));
vi.mock('../services/pricingService.js', async importOriginal => ({ ...(await importOriginal()), estimateTaskPrice: mocks.price }));

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import Notification from '../models/Notification.js';
import CreditTransaction from '../models/CreditTransaction.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import EcommerceProject from '../models/EcommerceProject.js';
import TestingTask from '../models/TestingTask.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import {
  createEcommerceMonitor, createEcommerceProject, dispatchPendingEcommerceAlerts, listEcommerceMonitors, failEcommerceObservation, getEcommerceMonitor,
  scheduleNextEcommerceObservation, settleEcommerceObservation,
} from '../services/ecommerceMonitorService.js';

const users = [];
const newMonitor = async (input = {}) => {
  const [user] = await User.create([{
    name: 'Round 2 client', email: `r2_${new mongoose.Types.ObjectId()}@test.io`, password: 'fixture',
    role: 'platform_client', status: 'active', isVerified: true,
  }]);
  users.push(user._id);
  await Wallet.create([{ userId: user._id, balance: 500 }]);
  const { monitor } = await createEcommerceMonitor({
    clientId: user._id, idempotencyKey: `r2-key-${user._id}`,
    input: {
      productName: 'Lamp', productUrl: 'https://shop.example.com/lamp', targetRegion: 'Cloud', executionMode: 'cloud',
      priceFieldPath: 'auto', stockFieldPath: 'auto', intervalMinutes: 60, maxRuns: 10, creditBudget: 100, ...input,
    },
  });
  return { user, id: monitor._id, monitor };
};
const page = (price, stock = 'In stock (5 available)') => ({
  httpStatus: 200, contentType: 'text/html', finalUrl: 'https://shop.example.com/lamp', observedExitCountryCode: 'CLOUD', observedConnectionClass: 'cloud',
  content: `<main class="product"><h1>Desk Lamp</h1><p class="price">${price}</p><p class="stock">${stock}</p></main>`,
});
const schedule = async id => {
  await EcommerceMonitor.updateOne({ _id: id }, { $set: { nextRunAt: new Date(0) } });
  return scheduleNextEcommerceObservation(id);
};
/** Settles the way the cloud executor does: no device and no notifications inside the transaction. */
const cloudCheck = async (id, publicFetch) => {
  const { task } = await schedule(id);
  return runTransaction(session => settleEcommerceObservation({ task, node: null, publicFetch, session, emitNotifications: false }));
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  await Promise.all([EcommerceMonitor.init(), EcommerceObservation.init(), Notification.init()]);
});
afterEach(async () => {
  const monitors = await EcommerceMonitor.find({ clientId: { $in: users } }).select('_id').lean();
  await EcommerceObservation.deleteMany({ monitorId: { $in: monitors.map(m => m._id) } });
  await Promise.all([EcommerceMonitor, EcommerceProject, TestingTask].map(model => model.deleteMany({ clientId: { $in: users } })));
  await Promise.all([Wallet, Notification, CreditTransaction].map(model => model.deleteMany({ userId: { $in: users } })));
  await User.deleteMany({ _id: { $in: users } });
  users.length = 0;
});
afterAll(() => mongoose.disconnect());

describe('monitor currency', () => {
  it('adopts the page currency when the client chose none', async () => {
    const { id, user, monitor } = await newMonitor({ alertRules: { priceBelow: '1500' } });
    expect(monitor.currencyPending).toBe(true);
    await cloudCheck(id, page('¥1,980'));
    const { monitor: after, observations } = await getEcommerceMonitor({ monitorId: id, clientId: user._id });
    expect(after).toMatchObject({ currency: 'JPY', currencySource: 'detected', currencyPending: false, currentPrice: '1980', stockQuantity: 5, extractedTitle: 'Desk Lamp' });
    expect(after.alertRules.priceBelow).toBe('1500');
    expect(observations[0]).toMatchObject({ currency: 'JPY', detectedCurrency: 'JPY', sourceLabel: 'Cloud', failure: null });
  });

  it('marks another currency as a mismatch, keeps the printed text and stores no price', async () => {
    const { id, user } = await newMonitor({ currency: 'USD' });
    await cloudCheck(id, page('£20.00'));
    const { monitor, observations } = await getEcommerceMonitor({ monitorId: id, clientId: user._id });
    expect(observations[0]).toMatchObject({ status: 'failed', failureCategory: 'currency_mismatch', detectedCurrency: 'GBP', detectedPriceText: '£20.00', priceMinorUnits: null });
    expect(observations[0].failure.message).toBe('The page shows prices in GBP, but this monitor tracks USD, so the price was not compared.');
    expect(monitor.lastFailure.code).toBe('currency_mismatch');
    expect(monitor.currentPriceMinorUnits).toBeNull();
    expect(monitor.availableCredits).toBe(100);
  });
});

describe('device allocation timeout', () => {
  const timeout = 'pending_allocation_timeout. No eligible active node became available before allocation deadline';
  const timeOutOnDevice = async (id) => {
    const { task } = await schedule(id);
    // The region had a device when the check was scheduled.
    await TestingTask.updateOne({ _id: task._id }, { $set: { executionSource: 'node', targetRegion: 'Pakistan' } });
    await EcommerceObservation.updateOne({ taskId: task._id }, { $set: { executionSource: 'node', region: 'Pakistan' } });
    const stale = await TestingTask.findById(task._id);
    await runTransaction(session => failEcommerceObservation({ task: stale, reason: timeout, session, emitNotifications: false }));
    return stale;
  };

  it('auto: the same check moves to the cloud once and settles there', async () => {
    const { id, user } = await newMonitor({ currency: 'USD', executionMode: 'auto' });
    await EcommerceMonitor.updateOne({ _id: id }, { $set: { targetRegion: 'Pakistan' } });
    const oldTask = await timeOutOnDevice(id);
    const observation = await EcommerceObservation.findOne({ monitorId: id });
    expect(observation).toMatchObject({ status: 'queued', executionSource: 'cloud', region: 'Cloud', sequence: 1 });
    expect(String(observation.taskId)).not.toBe(String(oldTask._id));
    const cloudTask = await TestingTask.findById(observation.taskId);
    expect(cloudTask).toMatchObject({ status: 'pending', executionSource: 'cloud' });
    await runTransaction(session => settleEcommerceObservation({ task: cloudTask, node: null, publicFetch: page('$20.00'), session, emitNotifications: false }));
    const { monitor, observations } = await getEcommerceMonitor({ monitorId: id, clientId: user._id });
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({ status: 'observed', price: '20.00', sourceLabel: 'Cloud' });
    expect(monitor).toMatchObject({ inFlightRuns: 0, inFlightCredits: 0, spentCredits: 10, availableCredits: 90, completedRuns: 1, failedRuns: 0 });
  });

  it('node: the check fails with a plain-English reason and returns its credits', async () => {
    const { id, user } = await newMonitor({ currency: 'USD' });
    await EcommerceMonitor.updateOne({ _id: id }, { $set: { executionMode: 'node', targetRegion: 'Pakistan' } });
    await timeOutOnDevice(id);
    const { monitor, observations } = await getEcommerceMonitor({ monitorId: id, clientId: user._id });
    expect(observations[0]).toMatchObject({ status: 'failed', failureCategory: 'pending_allocation_timeout' });
    expect(observations[0].failure.message).toBe('No NetShare device in the chosen region was free to run this check in time.');
    expect(monitor).toMatchObject({ inFlightRuns: 0, availableCredits: 100, failedRuns: 1 });
  });
});

describe('alerts of cloud checks', () => {
  it('are delivered once, and the cooldown is respected', async () => {
    const { id, user } = await newMonitor({ currency: 'USD', alertRules: { cooldownMinutes: 60 } });
    const titles = async () => (await Notification.find({ userId: user._id }).sort({ createdAt: 1 }).lean()).map(n => n.title);
    await cloudCheck(id, page('$20.00'));
    await cloudCheck(id, page('$18.00'));
    expect(await titles()).toEqual([]);
    expect(await dispatchPendingEcommerceAlerts()).toBe(1);
    expect(await dispatchPendingEcommerceAlerts()).toBe(0);
    await cloudCheck(id, page('$17.00'));
    await cloudCheck(id, page('$17.00', 'Out of stock'));
    await dispatchPendingEcommerceAlerts();
    expect(await titles()).toEqual(['Price Drop Detected', 'Product Out Of Stock']);
    const [first] = await Notification.find({ userId: user._id }).sort({ createdAt: 1 }).lean();
    expect(first.message).toBe('Desk Lamp at shop.example.com dropped from USD 20.00 to USD 18.00.');
  });
});

describe('dashboard and seller history', () => {
  it('ranks sellers of one product, keeps gaps, and lists every seller on the detail page', async () => {
    const { id, user } = await newMonitor({ currency: 'USD', seller: 'Shop A', productGroupName: 'Desk Lamp' });
    const project = await createEcommerceProject({ clientId: user._id, input: { name: 'Lamps', currency: 'USD' } });
    const second = await createEcommerceMonitor({
      clientId: user._id, idempotencyKey: `r2-second-${user._id}`,
      input: {
        productName: 'Lamp', productGroupName: 'Desk Lamp', seller: 'Shop B', productUrl: 'https://other.example.com/lamp', targetRegion: 'Cloud',
        executionMode: 'cloud', priceFieldPath: 'auto', stockFieldPath: 'auto', currency: 'USD', intervalMinutes: 60, maxRuns: 5, creditBudget: 50, projectId: String(project._id),
      },
    });
    await EcommerceMonitor.updateOne({ _id: id }, { $set: { projectId: project._id } });
    await cloudCheck(id, page('$20.00'));
    await cloudCheck(id, page('$25.00'));
    await cloudCheck(second.monitor._id, page('$20.00'));
    const listed = async () => {
      const rows = await listEcommerceMonitors({ clientId: user._id });
      return ['Shop A', 'Shop B'].map(seller => rows.find(row => row.seller === seller));
    };
    let [a, b] = await listed();
    expect(a.position).toMatchObject({ rank: 2, total: 2, place: 'most_expensive', cheapestSeller: 'Shop B', gapMinorUnits: 500, gapPercent: 25 });
    expect(b.position).toMatchObject({ rank: 1, place: 'cheapest', gapMinorUnits: 0 });
    // A shop that has nothing to sell has no place among the sellers.
    await cloudCheck(id, page('$25.00', 'Out of stock'));
    [a, b] = await listed();
    expect([a.position, b.position]).toEqual([null, null]);
    expect(a.activity.priceTrend.map(point => point.priceMinorUnits)).toEqual([2000, 2500, null]);
    expect(a.activity).toMatchObject({ priceChanges24h: 1, lastChange: { kind: 'out_of_stock' } });
    const detail = await getEcommerceMonitor({ monitorId: id, clientId: user._id });
    expect(detail.sellerHistory.map(entry => [entry.seller, entry.observations.length])).toEqual([['Shop A', 3], ['Shop B', 1]]);
    expect(detail.comparisons[0].listings[1].match).toMatchObject({ status: 'likely' });
  });
});

describe('projects', () => {
  const createClient = async () => (await newMonitor({ currency: 'USD' })).user;
  const createProject = (user, input) => createEcommerceProject({ clientId: user._id, input: { name: 'Price watch', ...input } });

  it('accepts Cloud in any case, countries, and rejects unknown regions', async () => {
    const user = await createClient();
    expect((await createProject(user, { targetRegion: 'Cloud' })).targetRegion).toBe('Cloud');
    expect((await createProject(user, { targetRegion: ' cLoUd ' })).targetRegion).toBe('Cloud');
    expect((await createProject(user, { targetRegion: 'PK' })).targetRegion).toBe('Pakistan');
    await expect(createProject(user, { targetRegion: 'Atlantis' })).rejects.toThrow('Target region is not supported');
  });

  it('stores an empty currency as null, keeps a chosen one, and rejects an invalid one', async () => {
    const user = await createClient();
    for (const input of [{}, { currency: null }, { currency: '' }, { currency: '  ' }]) {
      const project = await createProject(user, input);
      expect((await EcommerceProject.findById(project._id).lean()).currency).toBeNull();
    }
    expect((await createProject(user, { currency: 'gbp' })).currency).toBe('GBP');
    await expect(createProject(user, { currency: 'ZZZZ' })).rejects.toThrow('Currency must be a supported ISO 4217 currency code');
    await expect(createProject(user, { currency: 5 })).rejects.toThrow('Currency must be a supported ISO 4217 currency code');
  });

  it('a monitor in a Cloud project without a currency adopts the currency of its page', async () => {
    const user = await createClient();
    const project = await createProject(user, { targetRegion: 'Cloud', currency: '' });
    const { monitor } = await createEcommerceMonitor({
      clientId: user._id, idempotencyKey: `r2-project-${user._id}`,
      input: {
        productName: 'Lamp', productUrl: 'https://uk.example.com/lamp', targetRegion: project.targetRegion, priceFieldPath: 'auto', stockFieldPath: 'auto',
        intervalMinutes: 60, maxRuns: 5, creditBudget: 50, projectId: String(project._id),
      },
    });
    expect(monitor).toMatchObject({ targetRegion: 'Cloud', currencyPending: true });
    await cloudCheck(monitor._id, page('£20.00'));
    const { monitor: after, observations } = await getEcommerceMonitor({ monitorId: monitor._id, clientId: user._id });
    expect(String(after.projectId)).toBe(String(project._id));
    expect(after).toMatchObject({ currency: 'GBP', currencySource: 'detected', currencyPending: false, currentPrice: '20.00' });
    expect(observations[0]).toMatchObject({ status: 'observed', currency: 'GBP', detectedCurrency: 'GBP' });
    expect((await EcommerceProject.findById(project._id).lean()).currency).toBeNull();
  });
});
