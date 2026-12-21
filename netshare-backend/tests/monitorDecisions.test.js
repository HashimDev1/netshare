import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import MonitorDecision from '../models/MonitorDecision.js';
import { failedStep } from '../services/monitorDecisionRules.js';
import { countMonitorDecisions, decideMonitorItem, listMonitorDecisions } from '../services/monitorDecisionService.js';

const oid = () => new mongoose.Types.ObjectId();
const clientId = oid();
const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000);
const plan = (extra = {}) => ({
  clientId, targetRegion: 'Cloud', intervalMinutes: 60, maxRuns: 400, scheduledRuns: 10, perRunCredits: 1, creditBudget: 400, availableCredits: 390,
  status: 'active', nextRunAt: new Date(Date.now() + 60_000), ...extra,
});

const site = (extra = {}) => RegionalUptimeMonitor.create(plan({ targetUrl: 'https://shop.example/checkout', expectedStatusCode: 200, ...extra }));
const visit = (monitor, sequence, minutes, outcomeCategory, extra = {}) => RegionalUptimeRun.create({
  monitorId: monitor._id, sequence, taskId: oid(), region: 'Cloud', expectedStatusCode: 200, costCredits: 1, executionSource: 'cloud',
  scheduledAt: minutesAgo(minutes), startedAt: minutesAgo(minutes), completedAt: minutesAgo(minutes), status: 'completed', outcomeCategory,
  availabilitySuccess: outcomeCategory === 'check_error' ? null : ['available', 'degraded_performance'].includes(outcomeCategory),
  httpStatus: outcomeCategory === 'target_unavailable' ? 503 : outcomeCategory === 'check_error' ? null : 200, ...extra,
});
const page = (extra = {}) => ContentChangeMonitor.create(plan({ name: 'Rates', targetUrl: 'https://courier.example/rates', ...extra }));
const read = (monitor, sequence, minutes, status, extra = {}) => ContentChangeRun.create({
  monitorId: monitor._id, sequence, taskId: oid(), region: 'Cloud', costCredits: 1, scheduledAt: minutesAgo(minutes), completedAt: minutesAgo(minutes), status, ...extra,
});
const shop = (seller, currentPriceMinorUnits, extra = {}) => EcommerceMonitor.create(plan({
  productName: 'Q30', productGroupName: 'Q30', productUrl: `https://${seller}.example/q30`, seller, priceFieldPath: 'auto', currency: 'PKR', currencyFractionDigits: 2,
  currentPriceMinorUnits, stockAvailable: true, lastObservedAt: new Date(), ...extra,
}));
const price = (monitor, sequence, minutes, extra = {}) => EcommerceObservation.create({
  monitorId: monitor._id, sequence, taskId: oid(), region: 'Cloud', costCredits: 1, scheduledAt: minutesAgo(minutes), completedAt: minutesAgo(minutes),
  status: 'observed', currency: 'PKR', currencyFractionDigits: 2, priceDirection: 'unchanged', ...extra,
});

const board = () => listMonitorDecisions({ clientId });
const decide = (itemId, action, extra = {}) => decideMonitorItem({ clientId, itemId, action, ...extra });
const models = [RegionalUptimeMonitor, ContentChangeMonitor, EcommerceMonitor, MonitorDecision];
const wipe = async () => {
  for (const [Monitor, Run] of [[RegionalUptimeMonitor, RegionalUptimeRun], [ContentChangeMonitor, ContentChangeRun], [EcommerceMonitor, EcommerceObservation]]) {
    await Run.deleteMany({ monitorId: { $in: await Monitor.find({ clientId }).distinct('_id') } });
  }
  await Promise.all(models.map(Model => Model.deleteMany({ clientId })));
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  await MonitorDecision.init();
});
beforeEach(wipe);
afterAll(async () => {
  await wipe();
  await mongoose.disconnect();
});

describe('uptime decisions', () => {
  it('opens one item from the first failed check and ignores checks that could not run', async () => {
    const monitor = await site();
    await visit(monitor, 1, 60, 'available');
    await visit(monitor, 2, 40, 'target_unavailable');
    await visit(monitor, 3, 30, 'check_error');
    await visit(monitor, 4, 20, 'target_unavailable', { dnsLookupMs: 24, tcpConnectMs: 61 });
    const { open } = await board();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: 'uptime_down', id: `uptime:${monitor._id}:down`, facts: { checksInRow: 2, step: 'answer', httpStatus: 503, stepTimes: { address: 24, connect: 61 } } });
    expect(new Date(open[0].since).getTime()).toBe((await RegionalUptimeRun.findOne({ monitorId: monitor._id, sequence: 2 })).completedAt.getTime());
    expect(open[0].topics).toBeUndefined();
  });

  it('says nothing when the website is up or only a check failed to run', async () => {
    const monitor = await site();
    await visit(monitor, 1, 60, 'target_unavailable');
    await visit(monitor, 2, 40, 'available');
    await visit(monitor, 3, 20, 'check_error');
    expect((await board()).open).toEqual([]);
  });

  it('shows two monitors of one address as one item with both places', async () => {
    const [cloud, phone] = [await site(), await site({ targetUrl: 'https://shop.example/checkout/', targetRegion: 'Pakistan' })];
    await visit(cloud, 1, 30, 'target_unavailable');
    await visit(phone, 1, 20, 'available', { executionSource: 'node', nodeRegion: 'Pakistan' });
    const { open } = await board();
    expect(open).toHaveLength(1);
    expect(open[0].facts.places.map(place => [place.label, place.state]).sort()).toEqual([['Cloud', 'down'], ['Pakistan', 'up']]);
  });

  it('names a place once, and ignores a good result from before the problem began', async () => {
    const [first, second, old] = [await site(), await site(), await site({ targetRegion: 'Pakistan' })];
    await visit(old, 1, 90, 'available', { executionSource: 'node', nodeRegion: 'Pakistan' });
    await visit(first, 1, 30, 'target_unavailable');
    await visit(second, 1, 20, 'available');
    const { open } = await board();
    expect(open).toHaveLength(1);
    expect(open[0].facts.places.map(place => [place.label, place.state])).toEqual([['Cloud', 'down']]);
  });

  it('waits for proof, comes back when the next check still fails, and is confirmed when it works', async () => {
    const monitor = await site();
    await visit(monitor, 1, 60, 'available');
    await visit(monitor, 2, 20, 'target_unavailable');
    const id = `uptime:${monitor._id}:down`;
    await decide(id, 'done');
    // Already on its way when the client pressed the button, so it proves nothing.
    await visit(monitor, 3, 1, 'target_unavailable', { completedAt: new Date(Date.now() + 1000) });
    let now = await board();
    expect([now.open.length, now.waiting.length, now.done.length]).toEqual([0, 1, 0]);

    await visit(monitor, 4, -1, 'target_unavailable');
    now = await board();
    expect(now.waiting).toEqual([]);
    expect(now.open[0]).toMatchObject({ id, failedAgainAt: expect.any(Date) });

    await decide(id, 'done', { now: Date.now() + 2 * 60_000 });
    await visit(monitor, 5, -3, 'available');
    now = await board();
    expect([now.open.length, now.waiting.length]).toEqual([0, 0]);
    expect(now.done[0]).toMatchObject({ id, needsProof: true, provenAt: expect.any(Date) });

    // A new outage is a new question.
    await visit(monitor, 6, -10, 'target_unavailable');
    expect((await board()).open[0].facts.checksInRow).toBe(1);
  });

  it('mentions a slow website only after two slow checks in a row', async () => {
    const monitor = await site({ latencyThresholdMs: 500 });
    await visit(monitor, 1, 40, 'degraded_performance', { responseLatencyMs: 900 });
    expect((await board()).open).toEqual([]);
    await visit(monitor, 2, 20, 'degraded_performance', { responseLatencyMs: 950 });
    expect((await board()).open[0]).toMatchObject({ kind: 'uptime_slow', facts: { latencyMs: 950, limitMs: 500 } });
  });

  it.each([
    [{ failureCategory: 'dns_failure' }, 'address'],
    [{ failureCategory: 'target_unreachable' }, 'connect'],
    [{ failureCategory: 'tls_failure' }, 'secure'],
    [{ failureCategory: 'timeout', tcpConnectMs: 40 }, 'answer'],
    [{ failureCategory: 'timeout' }, 'connect'],
    [{ httpStatus: 404, expectedStatusCode: 200, contentMatched: false }, 'answer'],
    [{ httpStatus: 200, expectedStatusCode: 200, contentMatched: false }, 'content'],
  ])('names the step that failed: %o', (run, step) => expect(failedStep(run)).toBe(step));
});

describe('content change decisions', () => {
  it('shows the newest important change, and asks again only for a newer one', async () => {
    const monitor = await page();
    await read(monitor, 1, 300, 'first_observation');
    await read(monitor, 2, 200, 'changed', { changeImportance: 'high', headline: 'Old price' });
    await read(monitor, 3, 100, 'changed', { changeImportance: 'high', headline: 'New price', diffHunks: [{ section: 'City', before: 'Rs 200', after: 'Rs 250' }] });
    await read(monitor, 4, 50, 'changed', { changeImportance: 'low', headline: 'Wording' });
    const id = `content_change:${monitor._id}:change`;
    let { open } = await board();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ id, facts: { headline: 'New price', olderChanges: 1, edits: [{ section: 'City', before: 'Rs 200', after: 'Rs 250' }] } });

    await decide(id, 'done');
    const now = await board();
    expect(now.open).toEqual([]);
    expect(now.done[0]).toMatchObject({ id, needsProof: false });

    await read(monitor, 5, 5, 'changed', { changeImportance: 'medium', headline: 'Third' });
    ({ open } = await board());
    expect(open[0].facts).toMatchObject({ headline: 'Third', olderChanges: 0 });
  });

  it('reports a page that stopped being readable, with the reason in plain words', async () => {
    const monitor = await page();
    await read(monitor, 1, 300, 'first_observation');
    for (const sequence of [2, 3]) await read(monitor, sequence, 100 - sequence, 'failed', { failureCategory: 'http_404', httpStatus: 404 });
    expect((await board()).open).toEqual([]);
    await read(monitor, 4, 10, 'failed', { failureCategory: 'http_404', httpStatus: 404 });
    expect((await board()).open[0]).toMatchObject({ kind: 'unreadable', facts: { checksInRow: 3, reason: 'The page was not found (HTTP 404).' } });
  });
});

describe('price decisions', () => {
  it('shows a price drop next to the other sellers, cheapest in stock first', async () => {
    const [a, b, c] = [await shop('Audio', 1850000), await shop('Gadget', 1790000), await shop('Mega', 1740000, { stockAvailable: false })];
    for (const monitor of [a, b, c]) await price(monitor, 1, 200, { priceDirection: 'initial', priceMinorUnits: 1850000, stockAvailable: true });
    await price(b, 2, 20, { priceDirection: 'decrease', previousPriceMinorUnits: 1850000, priceMinorUnits: 1790000, stockAvailable: true });
    const { open } = await board();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: 'price_move', seller: 'Gadget', facts: { move: 'price_down', before: 1850000, after: 1790000 } });
    expect(open[0].facts.shops.map(entry => [entry.seller, entry.isThis])).toEqual([['Gadget', true], ['Audio', false], ['Mega', false]]);
  });

  it('puts a reached target price before an ordinary move', async () => {
    const [a, b] = [await shop('Audio', 1700000, { alertRules: { priceBelowMinorUnits: 1750000 } }), await shop('Gadget', 1790000)];
    await price(b, 1, 5, { priceDirection: 'increase', previousPriceMinorUnits: 1700000, priceMinorUnits: 1790000 });
    await price(a, 1, 50, { priceDirection: 'decrease', previousPriceMinorUnits: 1800000, priceMinorUnits: 1700000, triggeredAlerts: ['price_drop', 'price_below'] });
    expect((await board()).open.map(item => item.kind)).toEqual(['price_target', 'price_move']);
  });
});

describe('monitoring that stops', () => {
  it('combines monitors near their end and leaves out new, long and replaced ones', async () => {
    await site({ name: 'ending', maxRuns: 40, scheduledRuns: 35 });
    await page({ name: 'fresh', maxRuns: 4, scheduledRuns: 0 });
    await page({ name: 'ended', targetUrl: 'https://a.example/', status: 'budget_exhausted', terminalAt: minutesAgo(60) });
    await page({ name: 'replaced', targetUrl: 'https://b.example/', status: 'completed', terminalAt: minutesAgo(60) });
    await page({ name: 'again', targetUrl: 'https://b.example/' });
    const { open, watching } = await board();
    expect(open).toHaveLength(1);
    expect(open[0].facts.monitors.map(row => [row.name, row.state, row.reason])).toEqual([['ending', 'ending', 'checks'], ['ended', 'ended', 'budget']]);
    expect(watching.monitors).toBe(3);
    await decide('coverage', 'done');
    expect((await board()).open).toEqual([]);
    await page({ name: 'later one', targetUrl: 'https://c.example/', status: 'completed', terminalAt: minutesAgo(1) });
    expect((await board()).open[0].facts.monitors.map(row => row.name)).toEqual(['later one']);
  });
});

describe('deciding', () => {
  it('hides an item until the chosen time and can bring it back', async () => {
    const monitor = await site();
    await visit(monitor, 1, 20, 'target_unavailable');
    const id = `uptime:${monitor._id}:down`;
    await decide(id, 'later', { until: new Date(Date.now() + 3600_000) });
    const now = await board();
    expect([now.open.length, now.later.length, await countMonitorDecisions({ clientId })]).toEqual([0, 1, 0]);
    expect((await listMonitorDecisions({ clientId, now: Date.now() + 2 * 3600_000 })).open).toHaveLength(1);
    await decide(id, 'reopen');
    expect(await countMonitorDecisions({ clientId })).toBe(1);
  });

  it('refuses unknown items, wrong times and other clients', async () => {
    const monitor = await site();
    await visit(monitor, 1, 20, 'target_unavailable');
    const id = `uptime:${monitor._id}:down`;
    await expect(decide(id, 'approve')).rejects.toMatchObject({ status: 400 });
    await expect(decide(id, 'later', { until: 'soon' })).rejects.toMatchObject({ status: 400 });
    await expect(decide(id, 'later', { until: minutesAgo(5) })).rejects.toMatchObject({ status: 400 });
    await expect(decide('uptime:x:down', 'done')).rejects.toMatchObject({ status: 404 });
    await expect(decideMonitorItem({ clientId: oid(), itemId: id, action: 'done' })).rejects.toMatchObject({ status: 404 });
    expect(await MonitorDecision.countDocuments({ clientId })).toBe(0);
  });
});
