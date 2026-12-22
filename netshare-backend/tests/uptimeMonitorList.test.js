import { afterAll, beforeAll, expect, it } from 'vitest';
import mongoose from 'mongoose';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import { listRegionalUptimeMonitors } from '../services/regionalUptimeMonitorService.js';

const clientId = new mongoose.Types.ObjectId();
let monitor;
const wipe = () => Promise.all([RegionalUptimeMonitor.deleteMany({ clientId }), monitor && RegionalUptimeRun.deleteMany({ monitorId: monitor._id })]);

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  monitor = await RegionalUptimeMonitor.create({
    clientId, name: 'Shop', targetUrl: 'https://shop.example/', targetRegion: 'Cloud', expectedStatusCode: 200, intervalMinutes: 5, maxRuns: 100, perRunCredits: 1, creditBudget: 100, availableCredits: 60, status: 'active',
  });
  await RegionalUptimeRun.insertMany(Array.from({ length: 35 }, (_, index) => ({
    monitorId: monitor._id, sequence: index + 1, taskId: new mongoose.Types.ObjectId(), region: 'Cloud', expectedStatusCode: 200, costCredits: 1, scheduledAt: new Date(), completedAt: new Date(),
    status: 'completed', availabilitySuccess: true, outcomeCategory: 'available', responseLatencyMs: 100, executionNodeId: new mongoose.Types.ObjectId(),
  })));
});
afterAll(async () => { await wipe(); await mongoose.disconnect(); });

it('gives the last 30 checks with every monitor, and nothing about who ran them', async () => {
  const [listed] = await listRegionalUptimeMonitors({ clientId });
  expect(listed.recentRuns).toHaveLength(30);
  expect(listed.recentRuns.map((run) => run.sequence).slice(0, 2)).toEqual([35, 34]);
  expect(listed.recentRuns[0]).toMatchObject({ outcomeCategory: 'available', responseLatencyMs: 100 });
  for (const hidden of ['executionNodeId', 'taskId', 'costCredits', '_id']) expect(listed.recentRuns[0]).not.toHaveProperty(hidden);
});
