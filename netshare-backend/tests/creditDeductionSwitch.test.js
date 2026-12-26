import mongoose from 'mongoose';
import { vi } from 'vitest';

vi.mock('../config/env.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { default: { ...actual.default, regionalUptimeMonitorEnabled: true } };
});
vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: vi.fn().mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' }),
  validateRedirect: vi.fn(),
  validateTaskExecutionTarget: vi.fn(),
}));
vi.mock('../services/pricingService.js', () => ({
  estimateTaskPrice: vi.fn().mockResolvedValue({ quote: { totalCredits: 10, executionLimit: 1, version: 'test' } }),
  PRICING_VERSION: 'test',
}));

import User from '../models/User.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import Wallet from '../models/Wallet.js';
import CreditTransaction from '../models/CreditTransaction.js';
import {
  canAfford, deductCredits, isCreditDeductionEnabled, refundCredits, refundFailedTaskCredits,
} from '../services/walletService.js';
import { cancelRegionalUptimeMonitor, createRegionalUptimeMonitor } from '../services/regionalUptimeMonitorService.js';

const id = () => new mongoose.Types.ObjectId();
let userId;
const balance = async () => (await Wallet.findOne({ userId })).balance;
const charge = (taskId, extra = {}) => deductCredits({
  userId, taskId, amount: 40, description: 'Service', idempotencyKey: `switch-test:${taskId}`, ...extra,
});

beforeAll(async () => {
  if (mongoose.connection.readyState === 0) await mongoose.connect(process.env.MONGO_URI);
});
beforeEach(async () => {
  userId = id();
  await Wallet.create({ userId, balance: 10 });
  process.env.CREDIT_DEDUCTION_ENABLED = 'false';
});
afterEach(async () => {
  process.env.CREDIT_DEDUCTION_ENABLED = 'true';
  await Promise.all([Wallet.deleteMany({ userId }), CreditTransaction.deleteMany({ userId })]);
});
afterAll(() => mongoose.disconnect());

describe('credit deduction switch', () => {
  it('is off unless it is set to true', () => {
    expect(isCreditDeductionEnabled({})).toBe(false);
    expect(isCreditDeductionEnabled({ CREDIT_DEDUCTION_ENABLED: 'false' })).toBe(false);
    expect(isCreditDeductionEnabled({ CREDIT_DEDUCTION_ENABLED: ' True ' })).toBe(true);
  });

  it('starts a service that costs more than the balance and takes nothing', async () => {
    expect(canAfford({ balance: 0 }, 40)).toBe(true);
    expect(canAfford(null, 40)).toBe(false);
    const taskId = id();
    await charge(taskId);
    await charge(taskId);
    expect(await balance()).toBe(10);
    const rows = await CreditTransaction.find({ userId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 0, balanceBefore: 10, balanceAfter: 10, metadata: { waived: true, waivedCredits: 40 } });
  });

  it('never pays back a charge that was not taken, even after charging is on again', async () => {
    const taskId = id();
    await charge(taskId);
    await refundFailedTaskCredits({ _id: taskId, clientId: userId, estimatedCost: 40 });
    process.env.CREDIT_DEDUCTION_ENABLED = 'true';
    await refundCredits({ userId, taskId, amount: 40, description: 'Unused', idempotencyKey: `switch-refund:${taskId}` });
    expect(await balance()).toBe(10);
  });

  it('still pays back a charge that was taken before the switch', async () => {
    process.env.CREDIT_DEDUCTION_ENABLED = 'true';
    const taskId = id();
    await charge(taskId, { amount: 10 });
    expect(await balance()).toBe(0);
    process.env.CREDIT_DEDUCTION_ENABLED = 'false';
    await refundCredits({ userId, taskId, amount: 10, description: 'Unused', idempotencyKey: `switch-refund:${taskId}` });
    expect(await balance()).toBe(10);
  });

  it('starts and cancels a monitor with an empty wallet', async () => {
    await Wallet.updateOne({ userId }, { $set: { balance: 0 } });
    await User.create({ _id: userId, name: 'Switch Test', email: `switch-${userId}@example.com`, password: 'Password123!', role: 'platform_client', status: 'active', isVerified: true });
    const { monitor } = await createRegionalUptimeMonitor({
      clientId: userId, idempotencyKey: `switch-monitor-${userId}`,
      input: { targetUrl: 'https://example.com', targetRegion: 'Cloud', executionMode: 'cloud', expectedStatusCode: 200, intervalMinutes: 5, maxRuns: 1, creditBudget: 10 },
    });
    expect(monitor.status).toBe('active');
    await cancelRegionalUptimeMonitor({ monitorId: monitor._id, clientId: userId });
    expect(await balance()).toBe(0);
    await Promise.all([User.deleteOne({ _id: userId }), RegionalUptimeMonitor.deleteMany({ clientId: userId })]);
  });

  it('works inside a transaction', async () => {
    const taskId = id();
    await mongoose.connection.transaction((session) => charge(taskId, { session }));
    expect(await balance()).toBe(10);
    expect(await CreditTransaction.countDocuments({ userId, taskId })).toBe(1);
  });

  it('charges marketplace purchases and refuses low balances as before', async () => {
    await deductCredits({ userId, orderId: id(), category: 'marketplace_order', amount: 4, description: 'Purchase' });
    expect(await balance()).toBe(6);
    process.env.CREDIT_DEDUCTION_ENABLED = 'true';
    expect(canAfford({ balance: 6 }, 40)).toBe(false);
    await expect(charge(id())).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
  });
});
