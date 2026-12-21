import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import MonitorDecision from '../models/MonitorDecision.js';
import Notification from '../models/Notification.js';
import { getUptimeIncident } from '../services/uptimeIncidentService.js';
import { decideMonitorItem, listMonitorDecisions } from '../services/monitorDecisionService.js';

const oid = () => new mongoose.Types.ObjectId();
const clientId = oid();
const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000);
const site = (extra = {}) => RegionalUptimeMonitor.create({
  clientId, targetUrl: 'https://shop.example/checkout', targetRegion: 'Cloud', expectedStatusCode: 200, intervalMinutes: 60, maxRuns: 400, scheduledRuns: 10,
  perRunCredits: 1, creditBudget: 400, availableCredits: 390, status: 'active', nextRunAt: new Date(Date.now() + 60_000), ...extra,
});
const visit = (monitor, sequence, minutes, outcomeCategory, extra = {}) => RegionalUptimeRun.create({
  monitorId: monitor._id, sequence, taskId: oid(), region: 'Cloud', expectedStatusCode: 200, costCredits: 1, executionSource: 'cloud',
  scheduledAt: minutesAgo(minutes), startedAt: minutesAgo(minutes), completedAt: minutesAgo(minutes), status: 'completed', outcomeCategory,
  availabilitySuccess: outcomeCategory === 'check_error' ? null : ['available', 'degraded_performance'].includes(outcomeCategory),
  httpStatus: outcomeCategory === 'target_unavailable' ? 503 : outcomeCategory === 'check_error' ? null : 200, ...extra,
});
const open = (monitor, sequence = null) => getUptimeIncident({ monitorId: monitor._id, clientId, sequence });
const kinds = result => result.incident.events.map(event => event.kind);

const wipe = async () => {
  await RegionalUptimeRun.deleteMany({ monitorId: { $in: await RegionalUptimeMonitor.find({ clientId }).distinct('_id') } });
  await Promise.all([RegionalUptimeMonitor.deleteMany({ clientId }), MonitorDecision.deleteMany({ clientId }), Notification.deleteMany({ userId: clientId })]);
};
beforeAll(async () => { await mongoose.connect(process.env.MONGO_URI); await MonitorDecision.init(); });
beforeEach(wipe);
afterAll(async () => { await wipe(); await mongoose.disconnect(); });

describe('uptime incident', () => {
  it('runs from the first failed check to the first good one and skips checks that could not run', async () => {
    const monitor = await site();
    await visit(monitor, 1, 90, 'available');
    await visit(monitor, 2, 60, 'target_unavailable');
    await visit(monitor, 3, 50, 'check_error');
    await visit(monitor, 4, 40, 'target_unavailable', { dnsLookupMs: 24 });
    await visit(monitor, 5, 30, 'available', { responseLatencyMs: 210 });
    const result = await open(monitor);
    expect(result.incident).toMatchObject({ sequence: 2, ongoing: false, facts: { checksInRow: 2, step: 'answer', httpStatus: 503, stepTimes: { address: 24 } } });
    expect(result.incident.endedAt - result.incident.startedAt).toBeCloseTo(30 * 60_000, -3);
    expect(kinds(result)).toEqual(['last_good', 'first_failed', 'failed_again', 'back']);
    expect(result.incident.facts.recent.map(run => run.state)).toEqual(['up', 'down', 'down', 'up']);
  });

  it('opens an outage by any of its failed checks or by the check that ended it, and nothing else', async () => {
    const monitor = await site();
    await visit(monitor, 1, 90, 'available');
    await visit(monitor, 2, 80, 'target_unavailable');
    await visit(monitor, 3, 70, 'target_unavailable');
    await visit(monitor, 4, 60, 'available');
    await visit(monitor, 5, 50, 'available');
    await visit(monitor, 6, 40, 'target_unavailable');
    for (const sequence of [2, 3, 4]) expect((await open(monitor, sequence)).incident.sequence).toBe(2);
    expect((await open(monitor)).incident).toMatchObject({ sequence: 6, ongoing: true, endedAt: null });
    expect((await open(monitor, 2)).others).toMatchObject({ count: 1, outages: [{ sequence: 6, checks: 1 }] });
    expect(await open(monitor, 1)).toBeNull();
    expect(await open(monitor, 5)).toBeNull();
    expect(await getUptimeIncident({ monitorId: monitor._id, clientId: oid() })).toBeNull();
  });

  it('shows what other places saw while it lasted, not before or after', async () => {
    const [cloud, phone] = [await site(), await site({ targetUrl: 'https://shop.example/checkout/', targetRegion: 'Pakistan' })];
    const pakistan = { executionSource: 'node', nodeRegion: 'Pakistan' };
    await visit(cloud, 1, 60, 'available');
    await visit(cloud, 2, 50, 'target_unavailable');
    await visit(cloud, 3, 20, 'available');
    await visit(phone, 1, 55, 'target_unavailable', pakistan);
    await visit(phone, 2, 40, 'available', pakistan);
    await visit(phone, 3, 10, 'target_unavailable', pakistan);
    await visit(await site(), 1, 30, 'available');
    const { incident } = await open(cloud);
    expect(incident.facts.places.map(place => [place.label, place.state])).toEqual([['Cloud', 'down'], ['Pakistan', 'up']]);
    expect(incident.events.filter(event => event.kind === 'other_place')).toHaveLength(1);
  });

  it('tells when the error changed and when the client was told', async () => {
    const monitor = await site();
    await visit(monitor, 1, 60, 'target_unavailable');
    await visit(monitor, 2, 50, 'target_unavailable');
    await visit(monitor, 3, 40, 'target_unavailable', { status: 'failed', httpStatus: null, failureCategory: 'timeout' });
    await visit(monitor, 4, 30, 'target_unavailable', { status: 'failed', httpStatus: null, failureCategory: 'timeout' });
    const told = { userId: clientId, type: 'monitor_outage', message: 'Down', relatedId: monitor._id };
    await Notification.create([{ ...told, eventKey: 'a', createdAt: minutesAgo(45), emailStatus: 'accepted' }, { ...told, eventKey: 'b', createdAt: minutesAgo(500) }], { ordered: true });
    const result = await open(monitor);
    expect(kinds(result)).toEqual(['first_failed', 'failed_again', 'told', 'error_changed', 'latest_failed']);
    expect(result.incident.events[2].email).toBe(true);
    expect(result.incident.events[3]).toMatchObject({ step: 'connect', httpStatus: null });
    expect(result.incident.lastGoodAt).toBeNull();
  });

  it('follows the decision made on the Needs you list, also from another monitor of the address', async () => {
    const [first, second] = [await site({ status: 'active' }), await site()];
    await visit(first, 1, 50, 'target_unavailable');
    await visit(second, 1, 40, 'target_unavailable');
    const [item] = (await listMonitorDecisions({ clientId })).open;
    expect(item.facts.incident).toBe(1);
    await decideMonitorItem({ clientId, itemId: (await open(second)).incident.itemId, action: 'done', now: minutesAgo(30).getTime() });
    expect((await open(second)).decision).toMatchObject({ state: 'done', failedAgainAt: null });
    expect((await listMonitorDecisions({ clientId })).waiting[0].id).toBe(item.id);
    await visit(second, 2, 10, 'target_unavailable');
    const result = await open(second);
    expect(result.decision.failedAgainAt).not.toBeNull();
    expect(kinds(result).slice(-2)).toEqual(['marked_fixed', 'still_failing']);
  });

  it('keeps the start and the end of a long outage', async () => {
    const monitor = await site();
    const docs = Array.from({ length: 60 }, (_, index) => ({
      monitorId: monitor._id, sequence: index + 1, taskId: oid(), region: 'Cloud', expectedStatusCode: 200, costCredits: 1, executionSource: 'cloud', scheduledAt: minutesAgo(300 - index), startedAt: minutesAgo(300 - index),
      completedAt: minutesAgo(300 - index), status: 'completed', outcomeCategory: index ? 'target_unavailable' : 'available', availabilitySuccess: !index, httpStatus: index ? 503 : 200,
    }));
    await RegionalUptimeRun.insertMany(docs);
    const { facts } = (await open(monitor)).incident;
    expect(facts.recent).toHaveLength(40);
    expect(facts.skipped).toBe(20);
    expect(facts.recent[0].state).toBe('up');
  });
});
