import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import Notification from '../models/Notification.js';
import { dispatchPendingContentChangeAlerts, getContentChangeMonitor, listContentChangeMonitors } from '../services/contentChangeMonitorService.js';

const clientId = new mongoose.Types.ObjectId();
const hoursAgo = hours => new Date(Date.now() - hours * 3600_000);
let monitor;
const addRun = (sequence, status, at, extra = {}) => ContentChangeRun.create({
  monitorId: monitor._id, sequence, taskId: new mongoose.Types.ObjectId(), region: 'Cloud', costCredits: 1, scheduledAt: at, completedAt: at, status, ...extra,
});

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  monitor = await ContentChangeMonitor.create({
    clientId, targetUrl: 'https://example.com/pricing', targetRegion: 'Cloud', intervalMinutes: 60, maxRuns: 10, perRunCredits: 1, creditBudget: 10, availableCredits: 10,
    lastNormalizedText: 'text that the list does not need',
  });
});
afterAll(async () => {
  await ContentChangeRun.deleteMany({ monitorId: monitor._id });
  await ContentChangeMonitor.deleteMany({ clientId });
  await Notification.deleteMany({ userId: clientId });
  await mongoose.disconnect();
});

describe('content change dashboard', () => {
  it('counts stored checks per day and explains failures', async () => {
    await addRun(1, 'first_observation', hoursAgo(24 * 20));
    await addRun(2, 'changed', hoursAgo(24 * 3), { changeImportance: 'high' });
    await addRun(3, 'changed', hoursAgo(2), { changeImportance: 'low' });
    await addRun(4, 'changed', hoursAgo(1), { changeImportance: 'high' });
    await addRun(5, 'failed', hoursAgo(1), { errorReason: 'HTTP 404' });
    const [row] = await listContentChangeMonitors({ clientId });
    expect(row.activity).toMatchObject({ changes24h: 2, highImportance24h: 1, highImportance14d: 2, failed24h: 1 });
    expect(row.activity.days).toHaveLength(14);
    expect(row.activity.days.reduce((sum, day) => sum + day.changes, 0)).toBe(3);
    expect(row.lastNormalizedText).toBeUndefined();
    const { runs } = await getContentChangeMonitor({ monitorId: monitor._id, clientId });
    expect(runs[0].failure).toMatchObject({ code: 'http_404', message: 'The page was not found (HTTP 404).' });
  });

  it('delivers the alert of a cloud check once', async () => {
    const run = await addRun(6, 'changed', hoursAgo(0), {
      pendingAlert: { eventKey: `content_change:${monitor._id}:changed:x`, type: 'monitor_change', title: 'Price raised', message: 'm', relatedType: 'content_change_monitor', relatedId: monitor._id, skipEmail: true },
    });
    await dispatchPendingContentChangeAlerts();
    await dispatchPendingContentChangeAlerts();
    expect(await Notification.countDocuments({ userId: clientId })).toBe(1);
    expect((await ContentChangeRun.findById(run._id).lean()).pendingAlert).toBeUndefined();
  });
});
