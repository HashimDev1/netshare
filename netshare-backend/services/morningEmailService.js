/**
 * One email a day instead of one for every page change.
 *
 * It holds the changes that matter, with the old and the new words, and says how many small ones were left out.
 * On a day without an important change nothing is sent.
 */
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import MonitorDecision from '../models/MonitorDecision.js';
import Notification from '../models/Notification.js';
import RivalBoard from '../models/RivalBoard.js';
import User from '../models/User.js';
import logger from '../lib/logger.js';
import { getEmailDeliveryAvailability, sendMorningEmail } from './emailService.js';
import { importantChanges, topicOf } from './monitorDecisionRules.js';
import { notifyAndPush } from './notificationService.js';
import { siteOf } from './rivalBoardService.js';
import { answerFrom, compareAnswers, questionsOf } from './shopAnswers.js';
import { resolveNotificationPreferences } from '../utils/publicUser.js';

export const MORNING = Object.freeze({ hour: 8, latestHour: 12, items: 6, link: '/client/content-monitors/morning' });
const DAY_MS = 24 * 60 * 60_000;
const RANK = { critical: 3, high: 2, medium: 1, low: 0 };
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const clip = (text, size = 220) => (text && text.length > size ? `${text.slice(0, size - 1).trimEnd()}…` : text || null);

export const isTimeZone = (value) => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return typeof value === 'string' && value.length > 0 && value.length <= 64; } catch { return false; } };

/** The date and the hour on the client's wall clock. */
export const localTime = (now, timeZone) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: isTimeZone(timeZone) ? timeZone : 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((part) => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
};

const QUESTION_NAMES = { free_delivery: 'free delivery', delivery_time: 'delivery time', returns: 'returns', warranty: 'warranty', pay_on_delivery: 'pay on delivery' };

/** What the client's own shop offers on the same question. Only when both sides can be compared. */
const ownOffer = ({ board, ownPages, run }) => {
  if (!ownPages.length) return null;
  for (const question of questionsOf(board.questions)) {
    for (const hunk of run.diffHunks || []) {
      // The section names the subject when the line itself only says "within 7 days".
      const theirs = answerFrom([hunk.section && `# ${hunk.section}`, hunk.after].filter(Boolean).join('\n'), question);
      const mine = theirs && ownPages.map((page) => answerFrom(page.lastNormalizedText, question)).find(Boolean);
      const versus = mine && compareAnswers(question, mine, theirs);
      if (versus) return { question: question.id, text: mine.text, versus };
    }
  }
  return null;
};
const offerText = ({ question, text, versus }) => `Your ${QUESTION_NAMES[question]}: ${text.charAt(0).toLowerCase()}${text.slice(1)}. ${versus === 'better' ? 'Their offer is now stronger.' : versus === 'worse' ? 'Yours is stronger, so you can say so on your product pages.' : 'You offer the same.'}`;

/** What happened on the client's pages in the last day. */
export const buildMorning = async ({ clientId, now = Date.now() }) => {
  const [monitors, board] = await Promise.all([
    ContentChangeMonitor.find({ clientId, deletedAt: null }).select('name targetUrl lastNormalizedText').lean(),
    RivalBoard.findOne({ clientId }).lean(),
  ]);
  const byId = new Map(monitors.map((monitor) => [String(monitor._id), monitor]));
  const [runs, decisions] = await Promise.all([
    ContentChangeRun.find({ monitorId: { $in: monitors.map((monitor) => monitor._id) }, completedAt: { $gte: new Date(now - DAY_MS), $lte: new Date(now) }, $or: [{ status: 'changed' }, { status: 'no_change', visualOrNoiseOnly: true }] })
      .select('monitorId sequence status completedAt headline meaningfulSummary changeImportance matchedKeywords diffHunks visualOrNoiseOnly muted reviewedAt relevanceReason').sort({ completedAt: -1 }).limit(2000).lean(),
    MonitorDecision.find({ clientId, state: 'done', topic: { $in: monitors.map((monitor) => topicOf('content_change', monitor, 'change')) } }).select('topic sequence').lean(),
  ]);
  const readUpTo = new Map(decisions.map((decision) => [decision.topic, decision.sequence]));
  const changed = runs.filter((run) => run.status === 'changed');
  const matter = importantChanges(changed, now).filter((run) => run.sequence > (readUpTo.get(topicOf('content_change', { _id: run.monitorId }, 'change')) || 0))
    .sort((a, b) => (RANK[b.changeImportance] || 0) - (RANK[a.changeImportance] || 0) || b.completedAt - a.completedAt);
  const ownPages = board?.ownSite ? monitors.filter((monitor) => siteOf(monitor.targetUrl) === board.ownSite) : [];
  const muted = changed.filter((run) => run.muted).length;
  const seen = changed.filter((run) => !run.muted && run.reviewedAt).length;
  const held = { counters: runs.length - changed.length, small: changed.filter((run) => !run.muted && !run.reviewedAt && !importantChanges([run], now).length).length, muted };
  return {
    total: matter.length, seen,
    items: matter.slice(0, MORNING.items).map((run) => {
      const monitor = byId.get(String(run.monitorId));
      const [hunk] = run.diffHunks || [];
      const offer = siteOf(monitor.targetUrl) === board?.ownSite ? null : ownOffer({ board, ownPages, run });
      return {
        id: `${run.monitorId}:${run.sequence}`, site: monitor.name || siteOf(monitor.targetUrl), url: monitor.targetUrl, at: run.completedAt,
        headline: run.headline || run.meaningfulSummary || 'This page changed', before: clip(hunk?.before), after: clip(hunk?.after),
        note: offer ? offerText(offer) : run.relevanceReason || null, link: `/client/content-monitors/${run.monitorId}/review?change=${run.sequence}`,
      };
    }),
    held: { ...held, total: held.counters + held.small + held.muted },
  };
};

export const morningTitle = ({ total, held, seen }) => `${total} of ${plural(total + held.total + seen, 'change')} ${total === 1 ? 'matters' : 'matter'} to you today`;
export const heldText = ({ held }) => {
  if (!held.total) return null;
  const parts = [held.counters && `${plural(held.counters, 'check')} found only new dates or counters`, held.small && `${plural(held.small, 'small wording change')}`, held.muted && `${plural(held.muted, 'change')} in parts you muted`].filter(Boolean);
  return `Left out: ${parts.join(', ')}.`;
};

export const getMorningPage = async ({ user, now = Date.now() }) => {
  const morning = await buildMorning({ clientId: user._id, now });
  return {
    ...morning, title: morning.total ? morningTitle(morning) : null, heldText: heldText(morning), enabled: resolveNotificationPreferences(user.notificationPreferences).monitoringSummaryEmails,
    timeZone: user.timeZone || null, hour: MORNING.hour, emailReady: getEmailDeliveryAvailability().available,
  };
};

export const setMorningEmail = async ({ user, enabled, timeZone, now = Date.now() }) => {
  if (typeof enabled !== 'boolean') throw Object.assign(new Error('Choose on or off'), { status: 400 });
  if (enabled && !isTimeZone(timeZone)) throw Object.assign(new Error('Your time zone could not be read'), { status: 400 });
  const local = localTime(now, timeZone);
  const saved = await User.findByIdAndUpdate(user._id, {
    $set: {
      'notificationPreferences.monitoringSummaryEmails': enabled,
      // Switched on after eight, the first one comes tomorrow.
      ...(enabled ? { timeZone, ...(local.hour >= MORNING.hour ? { lastMorningEmailOn: local.day } : {}) } : {}),
    },
  }, { returnDocument: 'after' }).lean();
  return getMorningPage({ user: saved, now });
};

let checkedAt = 0;

/** Called with every scheduler tick, looks at most once a minute. The date on the user makes it one email a day. */
export const sendMorningEmails = async (now = new Date(), { force = false } = {}) => {
  if (!force && now.getTime() - checkedAt < 60_000) return 0;
  checkedAt = now.getTime();
  const users = await User.find({ 'notificationPreferences.monitoringSummaryEmails': true, status: 'active' }).select('email timeZone lastMorningEmailOn notificationPreferences').lean();
  let sent = 0;
  for (const user of users) {
    const local = localTime(now, user.timeZone);
    if (local.hour < MORNING.hour || local.hour >= MORNING.latestHour || user.lastMorningEmailOn === local.day) continue;
    try {
      const claimed = await User.updateOne({ _id: user._id, lastMorningEmailOn: { $ne: local.day } }, { $set: { lastMorningEmailOn: local.day } });
      if (!claimed.modifiedCount) continue;
      const morning = await buildMorning({ clientId: user._id, now: now.getTime() });
      if (!morning.total) continue;
      const title = morningTitle(morning);
      const notice = await notifyAndPush({
        userId: user._id, eventKey: `morning:${local.day}`, type: 'monitoring_summary', relatedType: 'monitoring_summary', link: MORNING.link, title,
        message: morning.items.map((item) => `${item.site}: ${item.headline}`).join('. ').slice(0, 900), skipEmail: true,
      });
      sent += 1;
      const wantsEmail = resolveNotificationPreferences(user.notificationPreferences).emailAlerts;
      if (!wantsEmail || !user.email || !getEmailDeliveryAvailability().available) continue;
      try {
        const result = await sendMorningEmail(user.email, { title, items: morning.items, heldText: heldText(morning), link: MORNING.link });
        const accepted = Boolean(result?.acceptedByEmailProvider ?? result?.acceptedBySmtp);
        await Notification.updateOne({ _id: notice._id }, { $set: { emailStatus: accepted ? 'accepted' : 'failed', emailMessageId: result?.messageId || null, emailSentAt: new Date() } });
      } catch (error) {
        await Notification.updateOne({ _id: notice._id }, { $set: { emailStatus: 'failed', emailError: String(error.message || 'Email failure').slice(0, 300) } });
      }
    } catch (error) {
      logger.warn({ err: error, userId: String(user._id) }, 'A morning email could not be prepared');
    }
  }
  return sent;
};
