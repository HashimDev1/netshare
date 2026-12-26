import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

const mail = vi.hoisted(() => ({ send: vi.fn(), available: true }));
vi.mock('../services/emailService.js', async (importOriginal) => ({
  ...(await importOriginal()), sendMorningEmail: mail.send, getEmailDeliveryAvailability: () => ({ available: mail.available }),
}));

import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import Notification from '../models/Notification.js';
import RivalBoard from '../models/RivalBoard.js';
import User from '../models/User.js';
import { readRivalBoard, updateRivalBoard } from '../services/rivalBoardService.js';
import { buildMorning, heldText, localTime, morningTitle, sendMorningEmails, setMorningEmail } from '../services/morningEmailService.js';

const oid = () => new mongoose.Types.ObjectId();
const HOUR = 3_600_000;
// Eight in the morning in Pakistan.
const now = new Date('2026-03-10T03:10:00Z');
const ago = (hours) => new Date(now.getTime() - hours * HOUR);
let user;

const watch = (targetUrl, text, extra = {}) => ContentChangeMonitor.create({
  clientId: user._id, name: new URL(targetUrl).hostname, targetUrl, targetRegion: 'Cloud', intervalMinutes: 1440, maxRuns: 90, scheduledRuns: 5, perRunCredits: 1,
  creditBudget: 90, availableCredits: 80, status: 'active', nextRunAt: new Date(now.getTime() + HOUR), lastRunAt: ago(1), lastNormalizedText: text, ...extra,
});
const check = (monitor, sequence, hours, extra = {}) => ContentChangeRun.create({
  monitorId: monitor._id, sequence, taskId: oid(), region: 'Cloud', costCredits: 1, scheduledAt: ago(hours), completedAt: ago(hours), status: 'changed', changeImportance: 'high', headline: `Change ${sequence}`, ...extra,
});
const wipe = async () => {
  await Promise.all([User.deleteMany({ email: /@boards\.test$/ }), ContentChangeMonitor.deleteMany({}), ContentChangeRun.deleteMany({}), RivalBoard.deleteMany({}), Notification.deleteMany({})]);
};

beforeAll(async () => { await mongoose.connect(process.env.MONGO_URI); await RivalBoard.init(); });
beforeEach(async () => {
  await wipe();
  mail.available = true;
  mail.send.mockReset().mockResolvedValue({ acceptedByEmailProvider: true, messageId: 'm1' });
  user = await User.create({ name: 'Shop owner', email: 'owner@boards.test', password: 'fixture', role: 'platform_client', status: 'active', isVerified: true });
});
afterAll(async () => { await wipe(); await mongoose.disconnect(); });

const row = (board, id) => board.questions.find((question) => question.id === id);

describe('rival board', () => {
  it('puts the answers of every shop side by side, with the client\'s own shop first', async () => {
    await watch('https://www.rival.test/shipping', 'Free delivery on orders over Rs 2,000');
    await watch('https://rival.test/returns', 'Return any item within 14 days');
    await watch('https://mine.test/help', 'Free delivery on orders over Rs 3,000\nReturn any item within 30 days\nCash on delivery');
    await updateRivalBoard({ clientId: user._id, change: { show: 'rival.test' } });
    const board = await updateRivalBoard({ clientId: user._id, change: { own: 'https://www.mine.test/' } });
    expect(board.sites.map((entry) => [entry.site, entry.isOwn, entry.pages.length])).toEqual([['mine.test', true, 1], ['rival.test', false, 2]]);
    expect(row(board, 'free_delivery').answers).toMatchObject([{ text: 'From Rs 3,000', versus: null }, { text: 'From Rs 2,000', versus: 'better', url: 'https://www.rival.test/shipping', line: 'Free delivery on orders over Rs 2,000' }]);
    expect(row(board, 'returns').answers[1]).toMatchObject({ text: '14 days', versus: 'worse' });
    expect(row(board, 'warranty').answers).toEqual([null, null]);
  });

  it('says what an answer was a week ago', async () => {
    const page = await watch('https://rival.test/returns', 'Return any item within 14 days');
    await check(page, 1, 24 * 20, { status: 'first_observation', normalizedPreview: 'Return any item within 60 days' });
    await check(page, 2, 24 * 9, { status: 'no_change', normalizedPreview: 'Return any item within 30 days' });
    await check(page, 3, 24, { normalizedPreview: 'Return any item within 14 days' });
    const board = await updateRivalBoard({ clientId: user._id, change: { show: 'rival.test' } });
    expect(row({ questions: (await readRivalBoard({ clientId: user._id, now: now.getTime() })).questions }, 'returns').answers[0]).toMatchObject({ text: '14 days', before: '30 days' });
    expect(board.more).toEqual([]);
  });

  it('answers a question in the client\'s own words and keeps to its limits', async () => {
    await watch('https://rival.test/', 'Gift wrapping costs Rs 200');
    await updateRivalBoard({ clientId: user._id, change: { show: 'rival.test' } });
    const board = await updateRivalBoard({ clientId: user._id, change: { ask: ' Gift  Wrapping ' } });
    const own = board.questions.at(-1);
    expect(own).toMatchObject({ words: 'gift wrapping', answers: [{ text: 'Gift wrapping costs Rs 200' }] });
    await expect(updateRivalBoard({ clientId: user._id, change: { ask: 'gift wrapping' } })).rejects.toThrow('already');
    await expect(updateRivalBoard({ clientId: user._id, change: { ask: 'a' } })).rejects.toMatchObject({ status: 400 });
    expect((await updateRivalBoard({ clientId: user._id, change: { drop: own.id } })).questions).toHaveLength(5);
    expect(await updateRivalBoard({ clientId: user._id, change: { hide: 'rival.test' } })).toMatchObject({ sites: [], more: ['rival.test'] });
    for (const letter of 'abcdef') await updateRivalBoard({ clientId: user._id, change: { show: `${letter}.test` } });
    await expect(updateRivalBoard({ clientId: user._id, change: { show: 'g.test' } })).rejects.toThrow('up to 6');
  });

  it('does not show another client\'s pages', async () => {
    await watch('https://rival.test/', 'Free shipping');
    expect(await readRivalBoard({ clientId: oid() })).toMatchObject({ sites: [], more: [] });
  });
});

describe('morning email', () => {
  const turnOn = (extra = {}) => User.updateOne({ _id: user._id }, { $set: { 'notificationPreferences.monitoringSummaryEmails': true, timeZone: 'Asia/Karachi', ...extra } });
  const changes = async () => {
    const rival = await watch('https://rival.test/returns', 'Return any item within 7 days');
    const mine = await watch('https://mine.test/returns', 'Return any item within 14 days');
    await RivalBoard.create({ clientId: user._id, ownSite: 'mine.test', sites: ['mine.test', 'rival.test'] });
    await check(rival, 2, 30);
    await check(rival, 3, 5, { diffHunks: [{ type: 'modified', section: 'Returns', before: 'Return any item within 14 days', after: 'Return any item within 7 days' }] });
    await check(rival, 4, 4, { changeImportance: 'low' });
    await check(rival, 5, 3, { muted: true });
    await check(mine, 2, 2, { status: 'no_change', visualOrNoiseOnly: true });
  };

  it('keeps what matters and counts what it left out', async () => {
    await changes();
    const morning = await buildMorning({ clientId: user._id, now: now.getTime() });
    expect(morning.items).toHaveLength(1);
    expect(morning.items[0]).toMatchObject({
      headline: 'Change 3', before: 'Return any item within 14 days', after: 'Return any item within 7 days',
      note: 'Your returns: 14 days. Yours is stronger, so you can say so on your product pages.',
    });
    expect(morning.held).toEqual({ counters: 1, small: 1, muted: 1, total: 3 });
    expect(morningTitle(morning)).toBe('1 of 4 changes matters to you today');
    expect(heldText(morning)).toBe('Left out: 1 check found only new dates or counters, 1 small wording change, 1 change in parts you muted.');
  });

  it('goes out once, at eight o\'clock where the client is', async () => {
    await changes();
    await turnOn();
    expect(await sendMorningEmails(new Date(now.getTime() - HOUR), { force: true })).toBe(0);
    expect(await sendMorningEmails(now, { force: true })).toBe(1);
    expect(await sendMorningEmails(new Date(now.getTime() + 60_000), { force: true })).toBe(0);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send.mock.calls[0][0]).toBe('owner@boards.test');
    expect(await Notification.find({ userId: user._id }).lean()).toMatchObject([{ type: 'monitoring_summary', emailStatus: 'accepted', link: '/client/content-monitors/morning' }]);
  });

  it('stays silent on a day without an important change', async () => {
    const page = await watch('https://rival.test/', 'x');
    await check(page, 2, 3, { changeImportance: 'low' });
    await turnOn();
    expect(await sendMorningEmails(now, { force: true })).toBe(0);
    expect(mail.send).not.toHaveBeenCalled();
    expect(await Notification.countDocuments({ userId: user._id })).toBe(0);
  });

  it('sends nothing to a client who did not ask for it', async () => {
    await changes();
    expect(await sendMorningEmails(now, { force: true })).toBe(0);
  });

  it('starts tomorrow when it is switched on after eight', async () => {
    await expect(setMorningEmail({ user, enabled: true, timeZone: 'Mars/Base' })).rejects.toMatchObject({ status: 400 });
    expect(await setMorningEmail({ user, enabled: true, timeZone: 'Asia/Karachi', now: now.getTime() })).toMatchObject({ enabled: true, timeZone: 'Asia/Karachi' });
    expect((await User.findById(user._id)).lastMorningEmailOn).toBe('2026-03-10');
    expect(await setMorningEmail({ user, enabled: false, now: now.getTime() })).toMatchObject({ enabled: false });
  });

  it('reads the client\'s wall clock', () => {
    expect(localTime(new Date('2026-03-10T20:30:00Z'), 'Asia/Karachi')).toEqual({ day: '2026-03-11', hour: 1 });
    expect(localTime(new Date('2026-03-10T00:30:00Z'), null)).toEqual({ day: '2026-03-10', hour: 0 });
  });
});
