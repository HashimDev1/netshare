/**
 * Review of the changes on one watched page: which ones still need a look, which were read, and which
 * sections of the page the client doesn't want to hear about.
 *
 * A change counts as read when it was marked here, or when the client handled the page on the "Needs you"
 * list, which covers every change up to that one.
 */
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import MonitorDecision from '../models/MonitorDecision.js';
import { isMutedChange, priceChangesOf } from './contentDiffEngine.js';
import { DECISION_RULES, importantChanges, topicOf } from './monitorDecisionRules.js';
import { emitUserEvent } from './notificationService.js';

const CHANGES_SHOWN = 30;
const EDITS_SHOWN = 12;
const MUTED_LIMIT = 20;
const HISTORY_LIMIT = 200;
const FIELDS = 'sequence status completedAt scheduledAt headline meaningfulSummary changeCategory changeImportance recommendedAction matchedKeywords diffHunks visualOrNoiseOnly muted reviewedAt';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const findMonitor = ({ monitorId, clientId }) => ContentChangeMonitor.findOne({ _id: monitorId, clientId, deletedAt: null })
  .select('name targetUrl status objectiveCategory intervalMinutes nextRunAt inFlightRuns watchKeywords mutedSections clientId').lean();
const readUpTo = async (monitor) => {
  const decision = await MonitorDecision.findOne({ clientId: monitor.clientId, topic: topicOf('content_change', monitor, 'change'), state: 'done' }).lean();
  return decision ? decision.sequence : 0;
};
const announce = (clientId) => emitUserEvent(clientId, 'decisions:updated', {});

/** review: still needs a look | reviewed | muted | small: too small, or too old, to ask about */
const stateOf = (run, readSequence, now) => {
  if (run.muted) return 'muted';
  if (run.reviewedAt) return 'reviewed';
  if (!importantChanges([run], now).length) return 'small';
  return run.sequence <= readSequence ? 'reviewed' : 'review';
};

const publicChange = (run, state) => {
  const hunks = run.diffHunks || [];
  return {
    sequence: run.sequence, state, at: run.completedAt || run.scheduledAt, headline: run.headline || run.meaningfulSummary || null,
    category: run.changeCategory || null, importance: run.changeImportance || null, suggestion: run.recommendedAction || null, keywords: run.matchedKeywords || [],
    prices: priceChangesOf(hunks),
    edits: hunks.slice(0, EDITS_SHOWN).map(({ section, before, after }) => ({ section: section || null, before: before || null, after: after || null })),
    moreEdits: Math.max(0, hunks.length - EDITS_SHOWN),
    sections: [...new Set(hunks.map((hunk) => hunk.section).filter(Boolean))],
  };
};

export const getContentReview = async ({ monitorId, clientId, now = Date.now() }) => {
  const monitor = await findMonitor({ monitorId, clientId });
  if (!monitor) return null;
  const [runs, readSequence, checks, quietChecks] = await Promise.all([
    ContentChangeRun.find({ monitorId: monitor._id, status: 'changed' }).select(FIELDS).sort({ sequence: -1 }).limit(HISTORY_LIMIT).lean(),
    readUpTo(monitor),
    ContentChangeRun.countDocuments({ monitorId: monitor._id, status: { $in: ['first_observation', 'no_change', 'changed'] } }),
    ContentChangeRun.countDocuments({ monitorId: monitor._id, status: 'no_change', visualOrNoiseOnly: true }),
  ]);
  const changes = runs.map((run) => ({ run, state: stateOf(run, readSequence, now) }));
  // What still needs a look is never cut off by newer changes that don't.
  const waiting = changes.filter((change) => change.state === 'review');
  const others = changes.filter((change) => change.state !== 'review').slice(0, Math.max(0, CHANGES_SHOWN - waiting.length));
  return {
    monitor: {
      id: String(monitor._id), name: monitor.name || null, url: monitor.targetUrl, status: monitor.status, goal: monitor.objectiveCategory || 'general', intervalMinutes: monitor.intervalMinutes,
      nextRunAt: monitor.status === 'active' ? monitor.nextRunAt || null : null, watchKeywords: monitor.watchKeywords || [], mutedSections: monitor.mutedSections || [],
    },
    changes: [...waiting, ...others].map(({ run, state }) => publicChange(run, state)),
    counts: { checks, quietChecks, changes: runs.length },
  };
};

/** Marks one change, or with `older` also every earlier one that still waits. Newer changes the client hasn't seen stay. */
export const reviewContentChange = async ({ monitorId, clientId, sequence, reviewed = true, older = false, now = Date.now() }) => {
  const monitor = await findMonitor({ monitorId, clientId });
  if (!monitor) return null;
  if (!Number.isInteger(sequence) || sequence < 1) throw fail('Choose a change');
  if (typeof reviewed !== 'boolean' || typeof older !== 'boolean' || (older && !reviewed)) throw fail('Choose reviewed or not reviewed');
  const query = { monitorId: monitor._id, status: 'changed' };
  if (!(await ContentChangeRun.exists({ ...query, sequence }))) throw fail('This change was not found', 404);

  const mark = async (last, except) => {
    const runs = await ContentChangeRun.find({ ...query, reviewedAt: null, sequence: { $lte: last, $ne: except }, completedAt: { $gte: new Date(now - DECISION_RULES.changeMaxAgeMs) } }).select(FIELDS).lean();
    const ids = importantChanges(runs, now).map((run) => run._id);
    await ContentChangeRun.updateMany({ _id: { $in: ids } }, { $set: { reviewedAt: new Date(now) } });
  };
  if (reviewed) {
    await ContentChangeRun.updateOne({ ...query, sequence, reviewedAt: null }, { $set: { reviewedAt: new Date(now) } });
    if (older) await mark(sequence, sequence);
  } else {
    const readSequence = await readUpTo(monitor);
    if (sequence <= readSequence) {
      // The earlier decision covered this change and others. The others stay read.
      await mark(readSequence, sequence);
      await MonitorDecision.deleteOne({ clientId, topic: topicOf('content_change', monitor, 'change') });
    }
    await ContentChangeRun.updateOne({ ...query, sequence }, { $set: { reviewedAt: null } });
  }
  announce(clientId);
  return getContentReview({ monitorId, clientId, now });
};

export const setMutedSection = async ({ monitorId, clientId, section, muted, now = Date.now() }) => {
  const monitor = await findMonitor({ monitorId, clientId });
  if (!monitor) return null;
  const name = typeof section === 'string' ? section.trim() : '';
  if (!name || name.length > 400 || typeof muted !== 'boolean') throw fail('Choose a section of the page');
  const others = (monitor.mutedSections || []).filter((entry) => entry !== name);
  if (muted && others.length >= MUTED_LIMIT) throw fail(`You can mute up to ${MUTED_LIMIT} sections`);
  const mutedSections = muted ? [...others, name] : others;
  await ContentChangeMonitor.updateOne({ _id: monitor._id }, { $set: { mutedSections } });

  // Changes that were already found follow the new choice too.
  const since = new Date(now - DECISION_RULES.changeMaxAgeMs);
  const runs = await ContentChangeRun.find({ monitorId: monitor._id, status: 'changed', completedAt: { $gte: since } }).select('diffHunks muted').sort({ sequence: -1 }).limit(HISTORY_LIMIT).lean();
  const updates = runs.map((run) => ({ run, next: isMutedChange(run.diffHunks, mutedSections) })).filter(({ run, next }) => Boolean(run.muted) !== next);
  if (updates.length) await ContentChangeRun.bulkWrite(updates.map(({ run, next }) => ({ updateOne: { filter: { _id: run._id }, update: { $set: { muted: next } } } })));
  announce(clientId);
  return getContentReview({ monitorId, clientId, now });
};
