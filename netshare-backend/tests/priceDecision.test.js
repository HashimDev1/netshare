import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import MonitorDecision from '../models/MonitorDecision.js';
import { getPriceDecision, recordOwnPrice, savePricePlan, saveTargetPrice } from '../services/priceDecisionService.js';
import { listMonitorDecisions } from '../services/monitorDecisionService.js';

const oid = () => new mongoose.Types.ObjectId();
const clientId = oid();
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000);
// Paused, so that no test starts a real check.
const shop = (seller, price, extra = {}) => EcommerceMonitor.create({
  clientId, productName: 'Q30', productGroupName: 'Q30', productUrl: `https://${seller}.example/q30`, seller, priceFieldPath: 'auto', currency: 'PKR', currencyFractionDigits: 2,
  targetRegion: 'Cloud', intervalMinutes: 60, maxRuns: 400, scheduledRuns: 10, perRunCredits: 1, creditBudget: 400, availableCredits: 390, status: 'paused',
  currentPriceMinorUnits: price, stockAvailable: true, lastObservedAt: new Date(), ...extra,
});
const seen = (monitor, sequence, minutes, price, extra = {}) => EcommerceObservation.create({
  monitorId: monitor._id, sequence, taskId: oid(), region: 'Cloud', costCredits: 1, scheduledAt: minutesAgo(minutes), startedAt: minutesAgo(minutes), completedAt: minutesAgo(minutes),
  status: 'observed', currency: 'PKR', currencyFractionDigits: 2, priceDirection: 'unchanged', priceMinorUnits: price, stockAvailable: true, ...extra,
});
const wipe = async () => {
  await EcommerceObservation.deleteMany({ monitorId: { $in: await EcommerceMonitor.find({ clientId }).distinct('_id') } });
  await Promise.all([EcommerceMonitor.deleteMany({ clientId }), MonitorDecision.deleteMany({ clientId })]);
};
const priceItems = async () => (await listMonitorDecisions({ clientId })).open.filter((item) => item.monitorKind === 'ecommerce');

let hub;
let lane;
let owner;
beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  await MonitorDecision.init();
});
beforeEach(async () => {
  await wipe();
  hub = await shop('hub', 1850000);
  lane = await shop('lane', 1790000);
  owner = { monitorId: lane._id, clientId };
});
afterAll(async () => {
  await wipe();
  await mongoose.disconnect();
});

describe('shops of one product', () => {
  it('lists shops that can sell first and keeps old prices apart', async () => {
    await shop('sold', 1700000, { stockAvailable: false });
    await shop('old', 1600000, { lastObservedAt: minutesAgo(3 * 24 * 60) });
    await shop('usd', 100, { currency: 'USD' });
    const { shops, product, plan, proof, range } = await getPriceDecision(owner);
    expect(shops.map((entry) => [entry.seller, entry.recent, entry.stock])).toEqual([['lane', true, true], ['hub', true, true], ['sold', true, false], ['old', false, true]]);
    expect(product).toMatchObject({ name: 'Q30', currency: 'PKR', fractionDigits: 2, delivered: false });
    expect([plan, proof, range]).toEqual([null, null, null]);
  });

  it('counts a page that is watched twice once, with its newest price', async () => {
    await shop('hub', 1990000, { status: 'completed', lastObservedAt: minutesAgo(200), productUrl: 'https://hub.example/q30/' });
    expect((await getPriceDecision(owner)).shops.map((entry) => entry.price)).toEqual([1790000, 1850000]);
  });

  it('compares prices with delivery when every shop states it', async () => {
    await EcommerceMonitor.updateOne({ _id: hub._id }, { $set: { shippingMinorUnits: 0 } });
    expect((await getPriceDecision(owner)).product.delivered).toBe(false);
    await EcommerceMonitor.updateOne({ _id: lane._id }, { $set: { shippingMinorUnits: 90000 } });
    const { product, shops } = await getPriceDecision(owner);
    expect(product.delivered).toBe(true);
    expect(shops.map((entry) => [entry.seller, entry.price, entry.fee])).toEqual([['hub', 1850000, 0], ['lane', 1880000, 90000]]);
  });

  it('finds the lowest and highest price of 30 days, only while it could be bought', async () => {
    await seen(lane, 1, 60 * 24 * 40, 1000000);
    await seen(lane, 2, 60 * 24 * 9, 1720000);
    await seen(lane, 3, 60, 1500000, { stockAvailable: false });
    await seen(hub, 1, 30, 1890000);
    const { range } = await getPriceDecision(owner);
    expect(range).toMatchObject({ days: 30, low: { price: 1720000, seller: 'lane' }, high: { price: 1890000, seller: 'hub' } });
    expect(range.since).toEqual(range.low.at);
  });
});

it('tells the newest price move of a shop, not an old one', async () => {
  await seen(hub, 1, 60 * 24 * 9, 1850000, { priceDirection: 'increase', previousPriceMinorUnits: 1800000 });
  await seen(lane, 1, 300, 1800000, { priceDirection: 'decrease', previousPriceMinorUnits: 1850000 });
  await seen(lane, 2, 200, 1790000, { priceDirection: 'decrease', previousPriceMinorUnits: 1800000 });
  await seen(lane, 3, 100, 1790000);
  expect((await getPriceDecision(owner)).shops.map((entry) => entry.lastMove)).toEqual([{ from: 1800000, to: 1790000, at: expect.any(Date) }, null]);
});

describe('own price', () => {
  it('stores the own shop and rules, and moves them to another page', async () => {
    let state = await savePricePlan({ ...owner, input: { ownMonitorId: String(hub._id), costMinorUnits: 1550000, marginPercent: 10, strategy: 'match' } });
    expect(state.plan).toEqual({ monitorId: String(hub._id), costMinorUnits: 1550000, marginPercent: 10, strategy: 'match' });
    expect(state.shops.filter((entry) => entry.isMine).map((entry) => entry.seller)).toEqual(['hub']);
    state = await savePricePlan({ ...owner, input: { ownMonitorId: String(lane._id) } });
    expect(state.plan).toMatchObject({ monitorId: String(lane._id), costMinorUnits: 1550000 });
    expect(await EcommerceMonitor.countDocuments({ clientId, pricePlan: { $exists: true } })).toBe(1);
    expect((await savePricePlan({ ...owner, input: { ownMonitorId: null } })).plan).toBeNull();
  });

  it('keeps the plan when the own page is watched again by a new monitor', async () => {
    await savePricePlan({ ...owner, input: { ownMonitorId: String(hub._id), costMinorUnits: 1550000 } });
    await EcommerceMonitor.updateOne({ _id: hub._id }, { $set: { status: 'completed', lastObservedAt: minutesAgo(100) } });
    const again = await shop('hub', 1840000);
    const { plan, shops } = await getPriceDecision(owner);
    expect(plan).toMatchObject({ monitorId: String(again._id), costMinorUnits: 1550000 });
    expect(shops.find((entry) => entry.isMine).price).toBe(1840000);
  });

  it('proves a new price with the next check that began after it', async () => {
    await savePricePlan({ ...owner, input: { ownMonitorId: String(hub._id) } });
    await seen(hub, 1, 1, 1850000);
    let state = await recordOwnPrice({ ...owner, priceMinorUnits: 1790000 });
    expect(state).toMatchObject({ checkStarted: false, proof: { price: 1790000, state: 'waiting', seen: null } });
    await seen(hub, 2, -1, 1850000);
    state = await getPriceDecision(owner);
    expect(state.proof).toMatchObject({ state: 'different', seen: { price: 1850000 } });
    await seen(hub, 3, -2, 1790000);
    expect((await getPriceDecision(owner)).proof.state).toBe('confirmed');
    // Keeping today's price leaves nothing to prove.
    expect((await recordOwnPrice({ ...owner, priceMinorUnits: 1850000 })).proof).toBeNull();
  });

  it('takes the price moves of this product off the Needs you list', async () => {
    await savePricePlan({ ...owner, input: { ownMonitorId: String(hub._id) } });
    await seen(lane, 1, 5, 1790000, { priceDirection: 'decrease', previousPriceMinorUnits: 1850000 });
    await seen(hub, 1, 5, 1850000, { priceDirection: 'increase', previousPriceMinorUnits: 1800000 });
    const other = await shop('other', 500000, { productName: 'Lamp', productGroupName: 'Lamp' });
    await seen(other, 1, 5, 500000, { priceDirection: 'decrease', previousPriceMinorUnits: 600000 });
    const items = await priceItems();
    // The client's own price change is no news to them.
    expect(items.map((item) => item.monitorId).sort()).toEqual([String(lane._id), String(other._id)].sort());
    expect(items.find((item) => item.monitorId === String(lane._id)).facts.shops.find((entry) => entry.isMine).seller).toBe('hub');
    await recordOwnPrice({ ...owner, priceMinorUnits: 1850000 });
    expect((await priceItems()).map((item) => item.monitorId)).toEqual([String(other._id)]);
  });

  it('refuses unclear input and never shows the monitor of someone else', async () => {
    for (const input of [{ ownMonitorId: 'x' }, { strategy: 'match' }, { ownMonitorId: String(hub._id), costMinorUnits: -1 }, { ownMonitorId: String(hub._id), marginPercent: 95 }, { ownMonitorId: String(hub._id), strategy: 'lowest' }]) {
      await expect(savePricePlan({ ...owner, input })).rejects.toMatchObject({ status: 400 });
    }
    await expect(recordOwnPrice({ ...owner, priceMinorUnits: 1790000 })).rejects.toMatchObject({ status: 400 });
    await expect(recordOwnPrice({ ...owner, priceMinorUnits: 1.5 })).rejects.toMatchObject({ status: 400 });
    await expect(saveTargetPrice({ ...owner, priceMinorUnits: 0 })).rejects.toMatchObject({ status: 400 });
    const other = { monitorId: lane._id, clientId: oid() };
    expect(await getPriceDecision(other)).toBeNull();
    expect(await savePricePlan({ ...other, input: { ownMonitorId: String(hub._id) } })).toBeNull();
    expect(await recordOwnPrice({ ...other, priceMinorUnits: 1 })).toBeNull();
    expect(await saveTargetPrice({ ...other, priceMinorUnits: 1 })).toBeNull();
  });
});

it('sets one target price for every shop and keeps the other alert rules', async () => {
  await EcommerceMonitor.updateOne({ _id: hub._id }, { $set: { 'alertRules.priceDropPercent': 5 } });
  expect((await saveTargetPrice({ ...owner, priceMinorUnits: 1750000 })).target).toBe(1750000);
  const stored = await EcommerceMonitor.findById(hub._id).lean();
  expect(stored.alertRules).toMatchObject({ priceBelowMinorUnits: 1750000, priceDropPercent: 5, restockAlert: true });
  expect((await saveTargetPrice({ ...owner, priceMinorUnits: null })).target).toBeNull();
});
