/**
 * Alarms of the uptime monitors.
 *
 * A failed check raises an alarm (see decideUptimeAlert). Before it is sent, other places open the same page:
 * the same country again on another phone when there is one, up to three other countries, and the cloud.
 * Their answers say who is affected. When the place that failed can open the page after all, the alarm is
 * held back and listed instead of sent.
 */
import mongoose from 'mongoose';
import config from '../config/env.js';
import logger from '../lib/logger.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import TaskResult from '../models/TaskResult.js';
import TestingTask from '../models/TestingTask.js';
import UptimeAlarm from '../models/UptimeAlarm.js';
import { normalizeCountry } from './geoIpService.js';
import { emitUserEvent, notifyAndPush } from './notificationService.js';
import { getRegionAvailability } from './regionAvailabilityService.js';
import { incidentLink } from './regionalUptimeMonitorService.js';
import { enqueueTask } from './taskQueueService.js';
import { classifyUptimeFailureReason } from './uptimeCheckErrors.js';

export const ALARM_RULES = Object.freeze({ otherCountries: 3, answerWithinMs: 90_000, batch: 25, listDays: 7, listed: 100 });

const DAY_MS = 24 * 60 * 60_000;
const DONE = ['completed', 'settled', 'failed', 'cancelled'];
const samePlace = (a, b) => {
  const [left, right] = [a, b].map((place) => normalizeCountry(place));
  return left.countryCode !== 'UNKNOWN' ? left.countryCode === right.countryCode : String(a).toLowerCase() === String(b).toLowerCase();
};
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
const listed = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const inPlace = (name) => (name === 'Cloud' ? 'the NetShare cloud' : name);

// ── Asking ────────────────────────────────────────────────────────────

/** Which places to ask, from the live phones. Pure, so the choice can be tested. */
export const planQuestions = ({ alarm, regions, cloud }) => {
  const free = regions.filter((region) => region.available && region.eligibleNodes > 0);
  const home = free.find((region) => samePlace(region.countryName, alarm.place));
  const questions = [];
  if (alarm.source === 'cloud') questions.push({ place: 'Cloud', source: 'cloud', isHome: true });
  // With one phone in the country the same phone looks again. It still tells a short hiccup from an outage.
  else if (home) questions.push({ place: home.countryName, source: 'node', isHome: true, excludeNodeIds: home.eligibleNodes > 1 && alarm.nodeId ? [alarm.nodeId] : [] });
  for (const region of free.filter((entry) => entry !== home).sort((a, b) => b.eligibleNodes - a.eligibleNodes).slice(0, ALARM_RULES.otherCountries)) {
    questions.push({ place: region.countryName, source: 'node', isHome: false });
  }
  if (cloud && alarm.source !== 'cloud') questions.push({ place: 'Cloud', source: 'cloud', isHome: false });
  return questions;
};

const ask = async (alarm, monitor, now) => {
  // Only one server instance asks.
  const claimed = await UptimeAlarm.findOneAndUpdate({ _id: alarm._id, status: 'asking', askedAt: null }, { $set: { askedAt: now } }, { new: true });
  if (!claimed) return null;
  const regions = await getRegionAvailability().catch((error) => { logger.warn({ err: error }, 'No phones could be listed for an alarm'); return []; });
  const questions = planQuestions({ alarm: claimed, regions, cloud: Boolean(config.hybrid?.cloudExecutionEnabled) });
  const tasks = questions.map((question) => ({
    _id: new mongoose.Types.ObjectId(), clientId: monitor.clientId, targetUrl: monitor.targetUrl, method: 'GET',
    serviceType: monitor.expectedContent ? 'PUBLIC_DATA_FETCH' : 'performance_testing', ...(monitor.expectedContent ? { maxPageBytes: 262144 } : {}),
    targetRegion: question.place, executionSource: question.source, requestedExecutionMode: question.source, executionLimit: 1,
    estimatedCost: monitor.perRunCredits, pricingSnapshot: monitor.pricingSnapshot, status: 'pending', taskSource: 'scheduler',
    excludeNodeIds: question.excludeNodeIds || [], expiresAt: new Date(now.getTime() + ALARM_RULES.answerWithinMs),
    regionalUptimeMonitorId: monitor._id, uptimeAlarmId: claimed._id,
  }));
  const answers = questions.map((question, index) => ({ taskId: tasks[index]._id, place: question.place, source: question.source, isHome: question.isHome }));
  await UptimeAlarm.updateOne({ _id: claimed._id }, { $set: { answers } });
  if (tasks.length) await TestingTask.insertMany(tasks);
  for (const task of tasks) await enqueueTask(task).catch((error) => logger.warn({ err: error, taskId: String(task._id) }, 'A second look could not be queued'));
  claimed.answers = answers;
  return claimed;
};

// ── Reading the answers ───────────────────────────────────────────────────

/** What one finished second look says about the page. */
export const readAnswer = ({ answer, task, result, monitor }) => {
  const at = result?.completedAt || task?.updatedAt || null;
  const status = Number.isInteger(result?.statusCode) && result.statusCode >= 100 ? result.statusCode : null;
  const base = {
    ...answer, at, nodeId: result?.nodeId || task?.assignedNodeId || null, httpStatus: status,
    network: result?.observedNetworkType && result.observedNetworkType !== 'unknown' ? String(result.observedNetworkType).slice(0, 40) : null,
    latencyMs: Number.isFinite(result?.latencyMs) ? result.latencyMs : null,
  };
  if (status != null) {
    const right = status === monitor.expectedStatusCode;
    const text = String(result.publicFetch?.content || result.resultData?.content || '').toLowerCase();
    const contentMatched = monitor.expectedContent && right ? text.includes(monitor.expectedContent.toLowerCase()) : null;
    const up = right && contentMatched !== false;
    return { ...base, state: up ? 'up' : 'down', contentMatched, failureCategory: up ? null : right ? 'content_mismatch' : 'http_error' };
  }
  const evidence = classifyUptimeFailureReason(result?.resultData?.error || result?.publicFetch?.error || task?.resultSummary?.message);
  return evidence?.kind === 'target' ? { ...base, state: 'down', failureCategory: evidence.category } : { ...base, state: 'no_answer', failureCategory: evidence?.category || null };
};

const collect = async (alarm, monitor) => {
  const waiting = alarm.answers.filter((answer) => answer.state === 'asking');
  if (!waiting.length) return alarm.answers;
  const ids = waiting.map((answer) => answer.taskId);
  const [tasks, results] = await Promise.all([
    TestingTask.find({ _id: { $in: ids }, status: { $in: DONE } }).select('status assignedNodeId resultSummary updatedAt').lean(),
    TaskResult.find({ taskId: { $in: ids } }).select('taskId nodeId statusCode latencyMs resultData publicFetch.content publicFetch.error observedNetworkType completedAt').lean(),
  ]);
  return alarm.answers.map((answer) => {
    const task = tasks.find((entry) => String(entry._id) === String(answer.taskId));
    if (answer.state !== 'asking' || !task) return answer;
    return readAnswer({ answer, task, monitor, result: results.find((entry) => String(entry.taskId) === String(answer.taskId)) });
  });
};

/** Decides one alarm from the answers. Doubt always sends it: a missed outage costs more than a false alarm. */
export const judgeAlarm = ({ alarm, answers }) => {
  const said = (home, state) => answers.filter((answer) => answer.isHome === home && answer.state === state);
  const [awayUp, awayDown] = [said(false, 'up'), said(false, 'down')];
  const works = said(true, 'up')[0];
  if (works && !awayDown.length) {
    const other = alarm.nodeId && works.nodeId && String(alarm.nodeId) !== String(works.nodeId);
    return { status: 'held', verdict: other ? 'other_phone' : 'worked_again' };
  }
  if (!awayUp.length && !awayDown.length) return { status: 'sent', verdict: 'unknown' };
  if (!awayDown.length) return { status: 'sent', verdict: 'here_only' };
  return { status: 'sent', verdict: awayUp.length || works ? 'some' : 'everywhere' };
};

/** The words of the alarm: who can't open the page, and who can. */
export const alarmWords = ({ alarm, monitor, answers, verdict }) => {
  const name = monitor.name || hostOf(monitor.targetUrl);
  const names = (state) => [...new Set(answers.filter((answer) => !answer.isHome && answer.state === state).map((answer) => inPlace(answer.place)))];
  const [up, down] = [names('up'), names('down')];
  const place = inPlace(alarm.place);
  const failed = `${monitor.targetUrl} did not open from ${place}${alarm.reason ? `: ${alarm.reason.replace(/\.$/, '')}` : ''}.`;
  const again = answers.some((answer) => answer.isHome && answer.state === 'down') ? ' A second look there failed too.' : '';
  if (verdict === 'here_only') {
    return alarm.source === 'cloud'
      ? { title: `${name} works from phones, but not from the cloud`, message: `${failed}${again} It opens in ${listed(up)}, so visitors may see nothing wrong.` }
      : { title: `${name} is down in ${place} only`, message: `${failed}${again} It opens from ${listed(up)}.` };
  }
  if (verdict === 'everywhere') return { title: `${name} is down everywhere we looked`, message: `${failed}${again} It does not open from ${listed(down)} either.` };
  if (verdict === 'some') return { title: `${name} is down for some visitors`, message: `${failed}${again} It also fails from ${listed(down)}${up.length ? `, and opens from ${listed(up)}` : ''}.` };
  return { title: `${name} is down`, message: `${failed}${again} No other place could look at it.` };
};

const settle = async ({ alarm, monitor, answers, now, verdict: forced }) => {
  const decision = forced ? { status: 'sent', verdict: forced } : judgeAlarm({ alarm, answers });
  const decided = await UptimeAlarm.findOneAndUpdate({ _id: alarm._id, status: 'asking' }, { $set: { ...decision, answers, decidedAt: now } }, { new: true }).lean();
  if (!decided) return null;
  if (decision.status === 'held') {
    await RegionalUptimeRun.updateMany({ monitorId: monitor._id, availabilitySuccess: false, sequence: { $gt: alarm.sequence - alarm.failedChecks, $lte: alarm.sequence } }, { $set: { heldBack: true } });
    // The row of failures starts again, so a real outage right after this one raises its own alarm.
    await RegionalUptimeMonitor.updateOne({ _id: monitor._id, openAlarmId: alarm._id }, { $set: { openAlarmId: null, consecutiveFailures: 0 } });
  } else {
    const words = alarmWords({ alarm, monitor, answers, verdict: decision.verdict });
    await notifyAndPush({
      userId: monitor.clientId, eventKey: `regional_uptime:${monitor._id}:down:${alarm.runId}`, type: 'monitor_outage', relatedType: 'regional_uptime_monitor', relatedId: monitor._id,
      link: incidentLink(monitor, alarm), skipEmail: monitor.alertPreferences?.emailEnabled === false, title: words.title.slice(0, 160), message: words.message,
    });
    await RegionalUptimeMonitor.updateOne({ _id: monitor._id }, { $set: { lastAlertedAt: now } });
  }
  emitUserEvent(monitor.clientId, 'monitor:updated', { kind: 'uptime', monitorId: String(monitor._id) });
  emitUserEvent(monitor.clientId, 'decisions:updated', {});
  return decided;
};

/** One step for every open alarm: ask, read the answers, then send it or hold it back. */
export const processUptimeAlarms = async (now = new Date()) => {
  const open = await UptimeAlarm.find({ status: 'asking' }).sort({ failedAt: 1 }).limit(ALARM_RULES.batch).lean();
  const done = { sent: 0, held: 0 };
  for (const entry of open) {
    try {
      const monitor = await RegionalUptimeMonitor.findOne({ _id: entry.monitorId, deletedAt: null }).lean();
      if (!monitor) { await UptimeAlarm.deleteOne({ _id: entry._id }); continue; }
      let alarm = entry;
      let decided = null;
      if (monitor.alertPreferences?.confirmFirst === false) decided = await settle({ alarm, monitor, answers: [], now, verdict: 'unknown' });
      else {
        if (!alarm.askedAt) alarm = await ask(alarm, monitor, now);
        if (!alarm) continue;
        const answers = await collect(alarm, monitor);
        const late = now.getTime() - new Date(alarm.askedAt).getTime() >= ALARM_RULES.answerWithinMs;
        if (!late && answers.some((answer) => answer.state === 'asking')) {
          await UptimeAlarm.updateOne({ _id: alarm._id, status: 'asking' }, { $set: { answers } });
          continue;
        }
        decided = await settle({ alarm, monitor, now, answers: answers.map((answer) => (answer.state === 'asking' ? { ...answer, state: 'no_answer' } : answer)) });
      }
      if (decided) done[decided.status] += 1;
    } catch (error) {
      logger.warn({ err: error, alarmId: String(entry._id) }, 'An uptime alarm will be tried again');
    }
  }
  return done;
};

// ── For the pages ─────────────────────────────────────────────────────────

const publicAnswer = ({ place, source, isHome, state, network, httpStatus, failureCategory, contentMatched, latencyMs, at }) => ({ place, source, isHome, state, network, httpStatus, failureCategory, contentMatched, latencyMs, at });
export const publicAlarm = (alarm) => ({
  id: String(alarm._id), sequence: alarm.sequence, place: alarm.place, source: alarm.source, reason: alarm.reason, failedAt: alarm.failedAt, status: alarm.status, verdict: alarm.verdict,
  askedAt: alarm.askedAt, decidedAt: alarm.decidedAt, answers: (alarm.answers || []).map(publicAnswer),
});

/** The alarms of the last days, and how the client wants to get them. */
export const listUptimeAlarms = async ({ clientId, now = Date.now() }) => {
  const [alarms, monitors] = await Promise.all([
    UptimeAlarm.find({ clientId, failedAt: { $gte: new Date(now - ALARM_RULES.listDays * DAY_MS) } }).sort({ failedAt: -1 }).limit(ALARM_RULES.listed).lean(),
    RegionalUptimeMonitor.find({ clientId, deletedAt: null }).select('name targetUrl status alertPreferences').lean(),
  ]);
  const byId = new Map(monitors.map((monitor) => [String(monitor._id), monitor]));
  const watching = monitors.filter((monitor) => ['active', 'paused'].includes(monitor.status));
  return {
    days: ALARM_RULES.listDays,
    alarms: alarms.filter((alarm) => byId.has(String(alarm.monitorId))).map((alarm) => {
      const monitor = byId.get(String(alarm.monitorId));
      return { ...publicAlarm(alarm), monitorId: String(monitor._id), name: monitor.name || null, url: monitor.targetUrl };
    }),
    watching: watching.length,
    confirmFirst: !watching.length || watching.some((monitor) => monitor.alertPreferences?.confirmFirst !== false),
  };
};

/** One choice for every website: look twice first, or send every failure. */
export const setConfirmFirst = async ({ clientId, confirmFirst }) => {
  if (typeof confirmFirst !== 'boolean') throw Object.assign(new Error('Choose how you want to get alarms'), { status: 400 });
  await RegionalUptimeMonitor.updateMany({ clientId, deletedAt: null }, { $set: { 'alertPreferences.confirmFirst': confirmFirst } });
  return listUptimeAlarms({ clientId });
};
