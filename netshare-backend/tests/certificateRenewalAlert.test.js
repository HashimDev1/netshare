import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { getSslCertificateMonitor, settleSslCertificateRun } from '../services/sslCertificateMonitorService.js';

const DAY = 86_400_000;
const clientId = new mongoose.Types.ObjectId();
const hex = (letter) => letter.repeat(64);
const base = Date.now() - 60_000;
const day = (offset) => new Date(base + offset * DAY);
let monitor;
let sequence;

const makeMonitor = () => SslCertificateMonitor.create({
  clientId, targetUrl: 'https://shop.example/', hostname: 'shop.example', targetRegion: 'Cloud', intervalMinutes: 1440, maxRuns: 300, scheduledRuns: 5, perRunCredits: 1,
  creditBudget: 300, availableCredits: 200, status: 'active',
});
/** Settles one check that saw a 90-day certificate made `madeDaysAgo` days ago. */
const settle = async (letter, madeDaysAgo) => {
  sequence += 1;
  const taskId = new mongoose.Types.ObjectId();
  const run = await SslCertificateRun.create({ monitorId: monitor._id, clientId, sequence, taskId, status: 'running', creditsCharged: 1 });
  await SslCertificateMonitor.updateOne({ _id: monitor._id }, { $set: { inFlightRuns: 1, inFlightCredits: 1 } });
  const validTo = day(90 - madeDaysAgo);
  const settled = await runTransaction((session) => settleSslCertificateRun({
    task: { _id: taskId, clientId, sslCertificateRunId: run._id, sslCertificateMonitorId: monitor._id, executionSource: 'cloud' }, node: null, session, emitNotifications: false,
    sslCheck: { fingerprintSha256: hex(letter), validFrom: day(-madeDaysAgo), validTo, daysRemaining: Math.floor((validTo - Date.now()) / DAY), trusted: true, hostnameMatch: true, chainTrusted: true, issuer: 'CN=R11', subject: 'CN=shop.example' },
  }));
  return settled._alertDecision;
};
/** An earlier certificate, seen by a check of the same address. */
const seen = (letter, from, to) => SslCertificateRun.create({ monitorId: monitor._id, clientId, sequence: sequence += 1, taskId: new mongoose.Types.ObjectId(), status: 'completed', fingerprintSha256: hex(letter), validFrom: day(from), validTo: day(to) });

beforeAll(async () => { await mongoose.connect(process.env.MONGO_URI); });
beforeEach(async () => {
  await Promise.all([SslCertificateMonitor.deleteMany({ clientId }), SslCertificateRun.deleteMany({ clientId })]);
  sequence = 0;
  monitor = await makeMonitor();
});
afterAll(async () => {
  await Promise.all([SslCertificateMonitor.deleteMany({ clientId }), SslCertificateRun.deleteMany({ clientId })]);
  await mongoose.disconnect();
});

describe('a late certificate renewal', () => {
  it('is told once, long before the certificate runs out', async () => {
    await seen('a', -126, -36); // the current certificate replaced it 30 days before its end
    const first = await settle('b', 66);
    expect(first).toMatchObject({ shouldAlert: true, title: 'The certificate of shop.example did not renew itself' });
    expect(first.message).toBe('It usually renews 30 days before the end, and is now 6 days late. It still works for 23 days, so visitors see nothing yet.');
    expect((await settle('b', 66)).shouldAlert).toBe(false);
    const page = await getSslCertificateMonitor({ monitorId: monitor._id, clientId });
    expect(page.renewal).toMatchObject({ state: 'late', daysLate: 6, usualDaysBefore: 30 });
    expect(page.monitor.renewalExpectedAt).toBeInstanceOf(Date);
  });

  it('does not count down while the renewal is still on time', async () => {
    await seen('a', -121, -31);
    expect((await settle('b', 61)).shouldAlert).toBe(false);
  });

  it('learns from the other monitors of the same address', async () => {
    await seen('a', -126, -36);
    monitor = await makeMonitor();
    expect((await settle('b', 66)).title).toContain('did not renew itself');
  });

  it('keeps the countdown, once a day, when it has never seen a renewal', async () => {
    const alert = await settle('b', 66);
    expect(alert).toMatchObject({ shouldAlert: true, title: 'SSL Certificate Expiring Soon' });
    expect(alert.eventKey).toMatch(/:expiring_soon:b{64}:\d{4}-\d{2}-\d{2}$/);
    expect((await getSslCertificateMonitor({ monitorId: monitor._id, clientId })).renewal).toBeNull();
  });
});
