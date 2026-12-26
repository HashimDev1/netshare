import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({ regions: [], cloud: true }));
vi.mock('../config/env.js', async (importOriginal) => {
  const actual = await importOriginal();
  const cfg = { ...actual.default, regionalUptimeMonitorEnabled: true };
  Object.defineProperty(cfg, 'hybrid', { get: () => ({ ...actual.default.hybrid, cloudExecutionEnabled: mocks.cloud }) });
  return { default: cfg };
});
vi.mock('../services/regionAvailabilityService.js', () => ({ getRegionAvailability: async () => mocks.regions, ensureRegionAvailable: async () => {} }));
vi.mock('../services/taskQueueService.js', () => ({ enqueueTask: vi.fn(async () => {}) }));

import Notification from '../models/Notification.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import TaskResult from '../models/TaskResult.js';
import TestingTask from '../models/TestingTask.js';
import UptimeAlarm from '../models/UptimeAlarm.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { failRegionalUptimeRun, settleRegionalUptimeRun, updateRegionalUptimeAlertPreferences } from '../services/regionalUptimeMonitorService.js';
import { alarmWords, judgeAlarm, listUptimeAlarms, planQuestions, processUptimeAlarms, readAnswer, setConfirmFirst } from '../services/uptimeAlarmService.js';
import { getUptimeIncident } from '../services/uptimeIncidentService.js';
import { listMonitorDecisions } from '../services/monitorDecisionService.js';
import { persistNonNodeTaskOutcome } from '../services/unifiedExecutionService.js';

const oid = () => new mongoose.Types.ObjectId();
const clientId = oid();
const phone = oid();
const live = (countryName, eligibleNodes = 1) => ({ countryName, eligibleNodes, available: eligibleNodes > 0 });
const node = { _id: phone, egressVerified: true, egressCountryName: 'Pakistan', egressCountryCode: 'PK', egressConnectionClass: 'direct' };

const site = (extra = {}) => RegionalUptimeMonitor.create({
  clientId, name: 'Time House', targetUrl: 'https://timehouse.example/', targetRegion: 'Pakistan', expectedStatusCode: 200, intervalMinutes: 5, maxRuns: 100,
  perRunCredits: 1, creditBudget: 100, availableCredits: 100, status: 'active', nextRunAt: new Date(Date.now() + 300_000), ...extra,
});
const check = async (monitor, { ok = false, reason = null, by = node, source = 'node' } = {}) => {
  const fresh = await RegionalUptimeMonitor.findByIdAndUpdate(monitor._id, { $inc: { scheduledRuns: 1, inFlightRuns: 1, inFlightCredits: 1, availableCredits: -1 } }, { returnDocument: 'after' });
  const taskId = oid();
  const run = await RegionalUptimeRun.create({ monitorId: monitor._id, sequence: fresh.scheduledRuns, taskId, region: 'Pakistan', expectedStatusCode: 200, costCredits: 1, scheduledAt: new Date() });
  const task = { _id: taskId, clientId, regionalUptimeRunId: run._id, regionalUptimeMonitorId: monitor._id, executionSource: source, targetRegion: source === 'cloud' ? 'Cloud' : 'Pakistan', assignedNodeId: source === 'node' ? phone : null };
  if (reason) return runTransaction((session) => failRegionalUptimeRun({ task, reason, session }));
  return runTransaction((session) => settleRegionalUptimeRun({ task, node: source === 'node' ? by : null, payload: { statusCode: ok ? 200 : 503, latencyMs: 300, executionSource: source }, session, emitNotifications: false }));
};
/** Lets the asked places answer: { Pakistan: 200, Germany: 200, Cloud: null }. null: no answer, a text: an error. */
const answer = async (saw, nodeId = oid()) => {
  for (const task of await TestingTask.find({ clientId, uptimeAlarmId: { $ne: null }, status: 'pending' })) {
    if (!(task.targetRegion in saw)) continue;
    const seen = saw[task.targetRegion];
    const cloud = task.executionSource === 'cloud';
    if (seen !== null) {
      await TaskResult.create({
        taskId: task._id, clientId, nodeId: cloud ? null : nodeId, nodeUserId: cloud ? null : oid(), executionSource: task.executionSource, serviceType: task.serviceType, targetUrl: task.targetUrl,
        success: seen === 200, statusCode: typeof seen === 'number' ? seen : 0, latencyMs: 400, observedNetworkType: 'wifi', targetRegion: task.targetRegion, completedAt: new Date(), resultData: typeof seen === 'string' ? { error: seen } : {},
      });
    }
    await TestingTask.updateOne({ _id: task._id }, { $set: { status: seen === 200 ? 'settled' : 'failed', resultSummary: { message: 'Task failed: node_disconnected.' } } });
  }
};
const alarmOf = (monitor) => UptimeAlarm.findOne({ monitorId: monitor._id }).sort({ sequence: -1 }).lean();
const told = (monitor) => Notification.find({ userId: clientId, relatedId: monitor._id }).sort({ createdAt: 1 }).lean();
const later = () => new Date(Date.now() + 120_000);

const wipe = async () => {
  const ids = await RegionalUptimeMonitor.find({ clientId }).distinct('_id');
  await Promise.all([RegionalUptimeRun.deleteMany({ monitorId: { $in: ids } }), UptimeAlarm.deleteMany({ clientId }), TestingTask.deleteMany({ clientId }), TaskResult.deleteMany({ clientId }), Notification.deleteMany({ userId: clientId })]);
  await RegionalUptimeMonitor.deleteMany({ clientId });
};
beforeAll(async () => { await mongoose.connect(process.env.MONGO_URI); await Promise.all([UptimeAlarm.init(), Notification.init(), RegionalUptimeRun.init()]); });
beforeEach(async () => { await wipe(); mocks.regions = [live('Pakistan', 2), live('Germany'), live('United Arab Emirates')]; mocks.cloud = true; });
afterAll(async () => { await wipe(); await mongoose.disconnect(); });

describe('uptime alarms', () => {
  it('asks other places before it tells anyone, and says who is affected', async () => {
    const monitor = await site();
    await check(monitor);
    await processUptimeAlarms();
    expect(await told(monitor)).toHaveLength(0);
    const tasks = await TestingTask.find({ uptimeAlarmId: { $ne: null }, clientId }).lean();
    expect(tasks.map((task) => task.targetRegion).sort()).toEqual(['Cloud', 'Germany', 'Pakistan', 'United Arab Emirates']);
    // The second phone in Pakistan must not be the one that failed.
    expect(tasks.find((task) => task.targetRegion === 'Pakistan').excludeNodeIds.map(String)).toEqual([String(phone)]);

    await answer({ Pakistan: 'connect ETIMEDOUT', Germany: 200, 'United Arab Emirates': 200, Cloud: 200 });
    await processUptimeAlarms();
    expect(await alarmOf(monitor)).toMatchObject({ status: 'sent', verdict: 'here_only' });
    const [notice] = await told(monitor);
    expect(notice).toMatchObject({ type: 'monitor_outage', title: 'Time House is down in Pakistan only', link: `/client/uptime-monitors/${monitor._id}/incidents/1` });
    expect(notice.message).toContain('A second look there failed too. It opens from');

    const { incident } = await getUptimeIncident({ monitorId: monitor._id, clientId, sequence: 1 });
    expect(incident.alarm).toMatchObject({ verdict: 'here_only' });
    expect(incident.facts.places.map((place) => [place.label, place.state]).sort()).toEqual([['Cloud', 'up'], ['Germany', 'up'], ['Pakistan', 'down'], ['United Arab Emirates', 'up']]);
    expect(incident.events.find((event) => event.kind === 'asked').count).toBe(4);
  });

  it('holds the alarm back when another phone in the same country opens the page', async () => {
    const monitor = await site();
    await check(monitor);
    await processUptimeAlarms();
    await answer({ Pakistan: 200, Germany: 200, 'United Arab Emirates': 200, Cloud: 200 });
    expect(await processUptimeAlarms()).toEqual({ sent: 0, held: 1 });
    expect(await alarmOf(monitor)).toMatchObject({ status: 'held', verdict: 'other_phone' });
    expect(await told(monitor)).toHaveLength(0);
    expect((await listMonitorDecisions({ clientId })).open).toHaveLength(0);
    expect(await getUptimeIncident({ monitorId: monitor._id, clientId })).toBeNull();
    // Nobody was told that it was down, so nobody is told that it works again.
    expect((await check(monitor, { ok: true }))._alertDecision).toBeNull();
    // A real outage right after it raises its own alarm.
    await check(monitor);
    expect(await alarmOf(monitor)).toMatchObject({ sequence: 3, status: 'asking' });
  });

  it('sends the alarm when nobody can answer in time', async () => {
    const monitor = await site();
    await check(monitor);
    await processUptimeAlarms();
    await processUptimeAlarms(later());
    expect(await alarmOf(monitor)).toMatchObject({ status: 'sent', verdict: 'unknown' });
    expect((await told(monitor))[0].message).toContain('No other place could look at it.');
  });

  it('sends it at once when there is nobody to ask', async () => {
    mocks.regions = [];
    mocks.cloud = false;
    const monitor = await site();
    await check(monitor);
    expect(await processUptimeAlarms()).toEqual({ sent: 1, held: 0 });
  });

  it('gives one alarm for one outage and tells when it is over', async () => {
    const monitor = await site();
    await check(monitor);
    await processUptimeAlarms();
    await answer({ Pakistan: 503, Germany: 503, 'United Arab Emirates': 503, Cloud: 503 });
    await processUptimeAlarms();
    expect((await alarmOf(monitor)).verdict).toBe('everywhere');
    await check(monitor);
    await check(monitor);
    expect(await UptimeAlarm.countDocuments({ monitorId: monitor._id })).toBe(1);
    expect((await check(monitor, { ok: true }))._alertDecision).toMatchObject({ type: 'monitor_recovery' });
    expect((await RegionalUptimeMonitor.findById(monitor._id)).openAlarmId).toBeNull();
  });

  it('forgets the alarm when the page works again before anyone was told', async () => {
    const monitor = await site();
    await check(monitor);
    await processUptimeAlarms();
    expect((await check(monitor, { ok: true }))._alertDecision).toBeNull();
    expect(await alarmOf(monitor)).toMatchObject({ status: 'held', verdict: 'worked_again' });
    await processUptimeAlarms(later());
    expect(await told(monitor)).toHaveLength(0);
  });

  it('raises an alarm for a refused connection, but not for a check NetShare could not run', async () => {
    const monitor = await site({ targetRegion: 'Cloud' });
    await check(monitor, { reason: 'node_disconnected', source: 'node' });
    expect(await alarmOf(monitor)).toBeNull();
    await check(monitor, { reason: 'connect ECONNREFUSED 93.184.216.34:443', source: 'cloud' });
    expect(await alarmOf(monitor)).toMatchObject({ status: 'asking', place: 'Cloud', source: 'cloud' });
  });

  it('waits for the number of failures the client chose', async () => {
    const monitor = await site({ alertPreferences: { consecutiveFailuresThreshold: 2 } });
    await check(monitor);
    expect(await alarmOf(monitor)).toBeNull();
    await check(monitor);
    await processUptimeAlarms();
    await answer({ Pakistan: 200, Germany: 200, 'United Arab Emirates': 200, Cloud: 200 });
    await processUptimeAlarms();
    expect(await RegionalUptimeRun.countDocuments({ monitorId: monitor._id, heldBack: true })).toBe(2);
  });

  it('can send every failure, and lists what was sent and held back', async () => {
    const monitor = await site();
    expect(await setConfirmFirst({ clientId, confirmFirst: false })).toMatchObject({ confirmFirst: false, watching: 1 });
    await updateRegionalUptimeAlertPreferences({ monitorId: monitor._id, clientId, alertPreferences: { cooldownMinutes: 5 } });
    await check(monitor);
    expect(await processUptimeAlarms()).toEqual({ sent: 1, held: 0 });
    expect(await TestingTask.countDocuments({ clientId, uptimeAlarmId: { $ne: null } })).toBe(0);
    const { alarms } = await listUptimeAlarms({ clientId });
    expect(alarms).toMatchObject([{ name: 'Time House', status: 'sent', place: 'Pakistan', answers: [] }]);
    expect((await listUptimeAlarms({ clientId: oid() })).alarms).toEqual([]);
    await expect(setConfirmFirst({ clientId, confirmFirst: 'yes' })).rejects.toThrow('Choose');
  });

  it('reads a second look that the cloud ran, without telling the client about it', async () => {
    mocks.regions = [];
    const monitor = await site();
    await check(monitor);
    await processUptimeAlarms();
    const task = await TestingTask.findOne({ clientId, uptimeAlarmId: { $ne: null } });
    await persistNonNodeTaskOutcome(task, { success: true, statusCode: 200, latencyMs: 210, executionSource: 'cloud', resultData: {} });
    await processUptimeAlarms();
    expect(await alarmOf(monitor)).toMatchObject({ status: 'sent', verdict: 'here_only', answers: [{ place: 'Cloud', state: 'up', latencyMs: 210 }] });
    expect((await Notification.find({ userId: clientId }).lean()).map((entry) => entry.type)).toEqual(['monitor_outage']);
  });
});

describe('alarm rules', () => {
  const home = (state, nodeId = 'b') => ({ place: 'Pakistan', source: 'node', isHome: true, state, nodeId });
  const away = (place, state) => ({ place, source: 'node', isHome: false, state });
  const alarm = { place: 'Pakistan', source: 'node', nodeId: 'a', reason: 'Timed out' };

  it('looks again from the same phone when it is the only one in the country', () => {
    const [first, ...others] = planQuestions({ alarm, regions: [live('Pakistan', 1), live('Germany', 0), live('India'), live('France', 4), live('Spain', 3), live('Italy', 2)], cloud: false });
    expect(first).toMatchObject({ place: 'Pakistan', isHome: true, excludeNodeIds: [] });
    expect(others.map((question) => question.place)).toEqual(['France', 'Spain', 'Italy']);
  });

  it.each([
    ['other_phone', [home('up'), away('Germany', 'up')]],
    ['worked_again', [home('up', 'a')]],
    ['here_only', [home('down'), away('Germany', 'up')]],
    ['here_only', [home('no_answer'), away('Germany', 'up')]],
    ['some', [home('down'), away('Germany', 'up'), away('India', 'down')]],
    ['some', [home('up'), away('India', 'down')]],
    ['everywhere', [home('no_answer'), away('India', 'down')]],
    ['unknown', [home('down')]],
  ])('decides %s', (verdict, answers) => { expect(judgeAlarm({ alarm, answers }).verdict).toBe(verdict); });

  it('does not call a page down for visitors when only the cloud is refused', () => {
    const words = alarmWords({ alarm: { place: 'Cloud', source: 'cloud', reason: 'HTTP 403' }, monitor: { name: 'Shop', targetUrl: 'https://shop.example' }, verdict: 'here_only', answers: [away('Germany', 'up'), away('India', 'up')] });
    expect(words.title).toBe('Shop works from phones, but not from the cloud');
    expect(words.message).toContain('Germany and India');
  });

  it('checks the expected text in a second look', () => {
    const monitor = { expectedStatusCode: 200, expectedContent: 'Buy now' };
    const read = (content) => readAnswer({ answer: {}, monitor, result: { statusCode: 200, publicFetch: { content } } });
    expect(read('<b>buy NOW</b>').state).toBe('up');
    expect(read('Maintenance')).toMatchObject({ state: 'down', failureCategory: 'content_mismatch' });
  });
});
