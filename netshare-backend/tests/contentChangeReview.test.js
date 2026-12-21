import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import MonitorDecision from '../models/MonitorDecision.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { settleContentChangeRun } from '../services/contentChangeMonitorService.js';
import { getContentReview, reviewContentChange, setMutedSection } from '../services/contentChangeReviewService.js';
import { decideMonitorItem, listMonitorDecisions } from '../services/monitorDecisionService.js';

const oid = () => new mongoose.Types.ObjectId();
const clientId = oid();
const hoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000);
const PRICE = { type: 'modified', section: 'Plans', before: 'Pro plan $29 per month', after: 'Pro plan $25 per month' };
const NEWS = { type: 'modified', section: 'News', before: 'We opened an office in Lahore', after: 'We opened an office in Karachi' };

let monitor;
const change = (sequence, hours, extra = {}) => ContentChangeRun.create({
  monitorId: monitor._id, sequence, taskId: oid(), region: 'Cloud', costCredits: 1, scheduledAt: hoursAgo(hours), completedAt: hoursAgo(hours),
  status: 'changed', changeImportance: 'high', headline: `Change ${sequence}`, diffHunks: [PRICE], ...extra,
});
const owner = () => ({ monitorId: monitor._id, clientId });
const states = (review) => Object.fromEntries(review.changes.map((entry) => [entry.sequence, entry.state]));
const openItems = async () => (await listMonitorDecisions({ clientId })).open.filter((item) => item.kind === 'content_change');
const wipe = async () => {
  await ContentChangeRun.deleteMany({ monitorId: { $in: await ContentChangeMonitor.find({ clientId }).distinct('_id') } });
  await Promise.all([ContentChangeMonitor.deleteMany({ clientId }), MonitorDecision.deleteMany({ clientId })]);
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  await MonitorDecision.init();
});
beforeEach(async () => {
  await wipe();
  monitor = await ContentChangeMonitor.create({
    clientId, name: 'Rival prices', targetUrl: 'https://rival.example/pricing', targetRegion: 'Cloud', intervalMinutes: 60, maxRuns: 400, scheduledRuns: 10, perRunCredits: 1,
    creditBudget: 400, availableCredits: 390, status: 'active', nextRunAt: new Date(Date.now() + 60_000),
  });
});
afterAll(async () => {
  await wipe();
  await mongoose.disconnect();
});

describe('content change review', () => {
  it('sorts stored changes by what the client still has to look at', async () => {
    await change(2, 24 * 20);
    await change(3, 5, { changeImportance: 'low' });
    await change(4, 4);
    await change(5, 3, { muted: true });
    await change(6, 2, { reviewedAt: hoursAgo(1) });
    await change(7, 1, { status: 'no_change', visualOrNoiseOnly: true });
    const review = await getContentReview(owner());
    expect(states(review)).toEqual({ 2: 'small', 3: 'small', 4: 'review', 5: 'muted', 6: 'reviewed' });
    expect(review.changes[0].sequence).toBe(4);
    expect(review.counts).toEqual({ checks: 6, quietChecks: 1, changes: 5 });
    expect(review.changes[0]).toMatchObject({ sections: ['Plans'], moreEdits: 0, prices: [{ fromAmount: 29, toAmount: 25, percentChange: expect.any(Number) }] });
  });

  it('keeps a waiting change in the answer when many newer ones are small', async () => {
    await change(1, 100);
    for (let sequence = 2; sequence <= 42; sequence += 1) await change(sequence, 100 - sequence, { changeImportance: 'low' });
    const { changes } = await getContentReview(owner());
    expect(changes).toHaveLength(30);
    expect(changes[0]).toMatchObject({ sequence: 1, state: 'review' });
  });

  it('marks one change, or every earlier one, and leaves newer ones waiting', async () => {
    for (const sequence of [1, 2, 3, 4]) await change(sequence, 10 - sequence, sequence === 1 ? { changeImportance: 'low' } : {});
    expect(states(await reviewContentChange({ ...owner(), sequence: 2 }))).toEqual({ 1: 'small', 2: 'reviewed', 3: 'review', 4: 'review' });
    expect((await openItems())[0].facts).toMatchObject({ change: 4, olderChanges: 1 });
    await reviewContentChange({ ...owner(), sequence: 2, reviewed: false });
    expect(states(await reviewContentChange({ ...owner(), sequence: 3, older: true }))).toEqual({ 1: 'small', 2: 'reviewed', 3: 'reviewed', 4: 'review' });
    await reviewContentChange({ ...owner(), sequence: 4 });
    expect(await openItems()).toEqual([]);
  });

  it('brings back one change that was handled on the Needs you list, and only that one', async () => {
    for (const sequence of [1, 2, 3]) await change(sequence, 10 - sequence);
    await decideMonitorItem({ clientId, itemId: (await openItems())[0].id, action: 'done' });
    expect(states(await getContentReview(owner()))).toEqual({ 1: 'reviewed', 2: 'reviewed', 3: 'reviewed' });
    expect(states(await reviewContentChange({ ...owner(), sequence: 2, reviewed: false }))).toEqual({ 1: 'reviewed', 2: 'review', 3: 'reviewed' });
    expect((await openItems())[0].facts.change).toBe(2);
  });

  it('mutes a section for stored changes and brings them back', async () => {
    await change(1, 3, { diffHunks: [NEWS] });
    await change(2, 2, { diffHunks: [NEWS, PRICE] });
    const muted = await setMutedSection({ ...owner(), section: 'News', muted: true });
    expect(muted.monitor.mutedSections).toEqual(['News']);
    // The second change also has an edit elsewhere on the page.
    expect(states(muted)).toEqual({ 1: 'muted', 2: 'review' });
    const back = await setMutedSection({ ...owner(), section: 'News', muted: false });
    expect(back.monitor.mutedSections).toEqual([]);
    expect(states(back)).toEqual({ 1: 'review', 2: 'review' });
  });

  it('refuses unclear requests and never shows the monitor of someone else', async () => {
    await change(1, 3);
    await expect(reviewContentChange({ ...owner(), sequence: 'all' })).rejects.toMatchObject({ status: 400 });
    await expect(reviewContentChange({ ...owner(), sequence: 9 })).rejects.toMatchObject({ status: 404 });
    await expect(setMutedSection({ ...owner(), section: ' ', muted: true })).rejects.toMatchObject({ status: 400 });
    await expect(setMutedSection({ ...owner(), section: 'News' })).rejects.toMatchObject({ status: 400 });
    const other = { monitorId: monitor._id, clientId: oid() };
    expect(await getContentReview(other)).toBeNull();
    expect(await reviewContentChange({ ...other, sequence: 1 })).toBeNull();
    expect(await setMutedSection({ ...other, section: 'News', muted: true })).toBeNull();
  });
});

describe('alerts of new changes', () => {
  const html = (city, price) => `<html><body><h2>News</h2><p>We opened an office in ${city} for all our customers</p><h2>Plans</h2><p>Pro plan $${price} per month</p></body></html>`;
  const settle = async (sequence, content) => {
    const task = { _id: oid(), clientId, contentChangeMonitorId: monitor._id };
    const run = await ContentChangeRun.create({ monitorId: monitor._id, sequence, taskId: task._id, region: 'Cloud', costCredits: 1, scheduledAt: new Date(), status: 'running' });
    await ContentChangeMonitor.updateOne({ _id: monitor._id }, { $inc: { inFlightRuns: 1, inFlightCredits: 1 } });
    const payload = { statusCode: 200, latencyMs: 90, resultData: { content, contentType: 'text/html' } };
    await runTransaction((session) => settleContentChangeRun({ task: { ...task, contentChangeRunId: run._id }, node: null, payload, session, emitNotifications: false }));
    return ContentChangeRun.findById(run._id).lean();
  };

  it('stay quiet for a muted section and link to the change otherwise', async () => {
    await ContentChangeMonitor.updateOne({ _id: monitor._id }, { $set: { mutedSections: ['News'], sensitivity: 'high', 'alertPreferences.cooldownMinutes': 0 } });
    await settle(1, html('Lahore', 29));
    const news = await settle(2, html('Karachi', 29));
    expect(news).toMatchObject({ status: 'changed', muted: true });
    expect(news.pendingAlert).toBeUndefined();
    const price = await settle(3, html('Karachi', 25));
    expect(price).toMatchObject({ status: 'changed', muted: false });
    expect(price.pendingAlert.link).toBe(`/client/content-monitors/${monitor._id}/review?change=3`);
  });
});
