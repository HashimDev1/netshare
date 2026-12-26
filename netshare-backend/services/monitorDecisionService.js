/**
 * The "Needs you" page: results that need a decision, what the client decided, and whether the next
 * check proved that it worked.
 *
 * Items are worked out from stored checks on every read, so they disappear by themselves when a website
 * recovers. Only the client's decision is stored.
 */
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import MonitorDecision from '../models/MonitorDecision.js';
import { triggerRegionalUptimeCheckNow } from './regionalUptimeMonitorService.js';
import { enqueueTask } from './taskQueueService.js';
import { emitUserEvent } from './notificationService.js';
import { buildCoverageItem, buildDecisionItems, DECISION_RULES, importantChanges, measuredUptimeRuns, sortDecisionItems } from './monitorDecisionRules.js';

const MONITOR_LIMIT = 200;
const DONE_LIST_MS = 24 * 60 * 60_000;
const MAX_LATER_MS = 7 * 24 * 60 * 60_000;
const HEAVY_TEXT = '-baselineNormalizedText -lastNormalizedText -baselineContentPreview -lastContentPreview -specifications';

const fail = (message, status) => Object.assign(new Error(message), { status });

const byMonitor = (monitors, runs) => {
  const lists = new Map(monitors.map(monitor => [String(monitor._id), []]));
  for (const run of runs) lists.get(String(run.monitorId))?.push(run);
  return monitors.map(monitor => ({ monitor, runs: lists.get(String(monitor._id)) }));
};

const ids = monitors => monitors.map(monitor => monitor._id);

const UPTIME_FIELDS = 'monitorId sequence status heldBack outcomeCategory availabilitySuccess contentMatched httpStatus expectedStatusCode failureCategory errorReason responseLatencyMs dnsLookupMs tcpConnectMs tlsHandshakeMs ttfbMs executionSource nodeRegion region scheduledAt startedAt completedAt';
const CONTENT_FIELDS = 'monitorId sequence status visualOrNoiseOnly muted reviewedAt changeImportance changeCategory matchedKeywords headline meaningfulSummary relevanceReason recommendedAction failureCategory errorReason httpStatus scheduledAt completedAt';
const PRICE_FIELDS = 'monitorId sequence status currency currencyFractionDigits priceMinorUnits previousPriceMinorUnits priceDirection stockAvailable stockChanged triggeredAlerts failureCategory errorReason httpStatus detectedCurrency scheduledAt completedAt';

/**
 * Finished checks since the last good one of each monitor, `before` checks ahead of it, and the checks matching `also`.
 * An outage is therefore always read from its first failed check, without loading the whole history.
 */
const recentRuns = async ({ Model, monitors, good, finished, fields, before = 0, also = null }) => {
  if (!monitors.length) return [];
  const monitorIds = ids(monitors);
  const last = await Model.aggregate([{ $match: { monitorId: { $in: monitorIds }, ...good } }, { $group: { _id: '$monitorId', sequence: { $max: '$sequence' } } }]);
  const lastGood = new Map(last.map(row => [String(row._id), row.sequence]));
  const wanted = monitorIds.map(monitorId => ({ monitorId, sequence: { $gte: (lastGood.get(String(monitorId)) || 0) - before } }));
  if (also) wanted.push({ monitorId: { $in: monitorIds }, ...also });
  return Model.find({ $or: wanted, status: { $in: finished } }).select(fields).lean();
};

const loadEvidence = async (clientId, now) => {
  const query = { clientId, deletedAt: null, $or: [{ status: { $in: ['active', 'paused'] } }, { terminalAt: { $gte: new Date(now - DECISION_RULES.endedMaxAgeMs) } }] };
  const find = Model => Model.find(query).select(HEAVY_TEXT).sort({ createdAt: -1 }).limit(MONITOR_LIMIT).lean();
  const [uptime, content, shops] = await Promise.all([find(RegionalUptimeMonitor), find(ContentChangeMonitor), find(EcommerceMonitor)]);
  const [uptimeRuns, contentRuns, observations] = await Promise.all([
    recentRuns({
      Model: RegionalUptimeRun, monitors: uptime.filter(monitor => monitor.status === 'active'), good: { outcomeCategory: 'available' },
      finished: ['completed', 'failed'], fields: UPTIME_FIELDS, before: 30,
    }),
    recentRuns({
      Model: ContentChangeRun, monitors: content, good: { status: { $in: ['first_observation', 'no_change', 'changed'] } },
      finished: ['first_observation', 'no_change', 'changed', 'failed'], fields: CONTENT_FIELDS,
      also: { status: 'changed', completedAt: { $gte: new Date(now - DECISION_RULES.changeMaxAgeMs) } },
    }),
    recentRuns({
      Model: EcommerceObservation, monitors: shops, good: { status: 'observed' }, finished: ['observed', 'failed'], fields: PRICE_FIELDS,
      also: {
        completedAt: { $gte: new Date(now - DECISION_RULES.priceMaxAgeMs) },
        $or: [{ priceDirection: { $in: ['increase', 'decrease'] } }, { stockChanged: true }, { triggeredAlerts: 'price_below' }],
      },
    }),
  ]);
  const contentChange = byMonitor(content, contentRuns);
  // The edits themselves are large, so they are read for the one change of each monitor that can be shown.
  const shown = new Map(contentChange.map(({ runs }) => importantChanges(runs, now)[0]).filter(Boolean).map(run => [String(run._id), run]));
  if (shown.size) {
    const edits = await ContentChangeRun.find({ _id: { $in: [...shown.keys()] } }).select('diffHunks').lean();
    for (const { _id, diffHunks } of edits) shown.get(String(_id)).diffHunks = diffHunks;
  }
  return { uptime: byMonitor(uptime, uptimeRuns), contentChange, ecommerce: byMonitor(shops, observations) };
};

const timeOf = value => new Date(value ?? NaN).getTime();
const startOf = run => timeOf(run.startedAt || run.scheduledAt);

/** The first check that began after the decision: { state: 'up' | 'down', at }, or null when none has finished. */
const proofAfter = (item, decidedAt, evidence) => {
  const entries = evidence.uptime.filter(({ monitor }) => (item.monitorIds || []).includes(String(monitor._id)));
  const runs = entries.flatMap(({ monitor, runs: list }) => measuredUptimeRuns(list, monitor)).filter(run => startOf(run) >= timeOf(decidedAt)).sort((a, b) => startOf(b) - startOf(a));
  if (!runs.length) return null;
  const good = run => (item.kind === 'uptime_slow' ? run.outcome === 'available' : ['available', 'degraded_performance'].includes(run.outcome));
  return { state: good(runs[0]) ? 'up' : 'down', at: runs[0].completedAt || runs[0].scheduledAt };
};

const publicItem = ({ topics, changeSequences, ...item }) => item;
const needsProof = item => ['uptime_down', 'uptime_slow'].includes(item.kind);

const arrange = (evidence, decisions, now) => {
  const { items, coverage } = buildDecisionItems(evidence, now);
  const decided = new Map(decisions.map(decision => [decision.topic, decision]));
  const covers = ({ topic, sequence }) => {
    const decision = decided.get(topic);
    return decision && decision.sequence >= sequence && (decision.state === 'done' || timeOf(decision.until) > now) ? decision : null;
  };
  const board = { open: [], waiting: [], later: [], done: [] };

  for (const item of items) {
    const found = item.topics.map(covers);
    const decision = found.every(Boolean) ? found[0] : null;
    if (!decision) {
      const last = decided.get(item.topics[0].topic);
      const seen = last?.state === 'done' ? last.sequence : 0;
      board.open.push(item.changeSequences ? { ...item, facts: { ...item.facts, olderChanges: item.changeSequences.filter(sequence => sequence > seen).length - 1 } } : item);
    } else if (decision.state === 'later') board.later.push({ ...item, until: decision.until });
    else if (needsProof(item)) {
      const proof = proofAfter(item, decision.decidedAt, evidence);
      if (proof?.state === 'down') board.open.push({ ...item, failedAgainAt: proof.at });
      else board.waiting.push({ ...item, decidedAt: decision.decidedAt });
    }
  }

  const handled = coverage.map(row => ({ row, decision: covers(row) }));
  const openCoverage = buildCoverageItem(handled.filter(entry => !entry.decision).map(entry => entry.row));
  if (openCoverage) board.open.push(openCoverage);
  const snoozed = handled.filter(entry => entry.decision?.state === 'later');
  const laterCoverage = buildCoverageItem(snoozed.map(entry => entry.row));
  // Under its own id, so it can stand next to an open one.
  if (laterCoverage) board.later.push({ ...laterCoverage, id: 'coverage:later', until: snoozed[0].decision.until });

  const stillShown = new Set([...board.open, ...board.waiting].map(item => item.id));
  const listed = new Set();
  for (const decision of decisions) {
    if (decision.state !== 'done' || !decision.item || now - timeOf(decision.decidedAt) > DONE_LIST_MS) continue;
    if (listed.has(decision.itemId) || (stillShown.has(decision.itemId) && needsProof(decision.item))) continue;
    listed.add(decision.itemId);
    const proof = needsProof(decision.item) ? proofAfter(decision.item, decision.decidedAt, evidence) : null;
    board.done.push({ ...decision.item, decidedAt: decision.decidedAt, provenAt: proof?.state === 'up' ? proof.at : null, needsProof: needsProof(decision.item) });
  }

  board.open = sortDecisionItems(board.open);
  return board;
};

const loadBoard = async (clientId, now) => {
  const [evidence, decisions] = await Promise.all([loadEvidence(clientId, now), MonitorDecision.find({ clientId }).sort({ decidedAt: -1 }).limit(1000).lean()]);
  return { evidence, board: arrange(evidence, decisions, now) };
};

export const listMonitorDecisions = async ({ clientId, now = Date.now() }) => {
  const { evidence, board } = await loadBoard(clientId, now);
  const active = Object.values(evidence).flat().map(entry => entry.monitor).filter(monitor => monitor.status === 'active');
  const next = active.map(monitor => timeOf(monitor.nextRunAt)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  return {
    open: board.open.map(publicItem),
    waiting: board.waiting.map(publicItem),
    later: board.later.map(publicItem),
    done: board.done.map(publicItem),
    watching: { monitors: active.length, nextCheckAt: next ? new Date(next) : null },
  };
};

export const countMonitorDecisions = async ({ clientId, now = Date.now() }) => (await loadBoard(clientId, now)).board.open.length;

const announce = clientId => emitUserEvent(clientId, 'decisions:updated', {});

/** Asks every monitor of the item for a check now. Returns how many checks started. */
const startProof = async (item, clientId) => {
  let started = 0;
  for (const monitorId of item.monitorIds.slice(0, 5)) {
    try {
      const result = await triggerRegionalUptimeCheckNow({ monitorId, clientId, now: new Date() });
      if (!result?.task) continue;
      await enqueueTask(result.task).catch(() => {});
      started += 1;
    } catch {
      // Paused, out of budget or already checking: the next planned check gives the proof instead.
    }
  }
  return started;
};

export const decideMonitorItem = async ({ clientId, itemId, action, until = null, now = Date.now() }) => {
  if (!['done', 'later', 'reopen'].includes(action)) throw fail('Choose done, later or reopen', 400);
  const id = String(itemId || '').slice(0, 120);

  if (action === 'reopen') {
    // "coverage:later" is only the name of the waiting part of the one coverage item.
    const { deletedCount } = await MonitorDecision.deleteMany({ clientId, itemId: id === 'coverage:later' ? 'coverage' : id });
    if (!deletedCount) throw fail('This item is not on your list any more', 404);
    announce(clientId);
    return { checksStarted: 0 };
  }

  let hideUntil = null;
  if (action === 'later') {
    hideUntil = timeOf(until);
    if (!Number.isFinite(hideUntil) || hideUntil <= now || hideUntil > now + MAX_LATER_MS) throw fail('Choose a time within the next 7 days', 400);
  }
  const { board } = await loadBoard(clientId, now);
  // Monitors of one address share an item, which can be named by any of them.
  const item = board.open.find(entry => entry.id === id || (id && entry.topics.some(({ topic }) => topic === id)));
  if (!item) throw fail('This item is not on your list any more', 404);

  const { failedAgainAt, ...snapshot } = publicItem(item);
  const decidedAt = new Date(now);
  await MonitorDecision.bulkWrite(item.topics.map(({ topic, sequence }) => ({
    updateOne: {
      filter: { clientId, topic },
      update: { $set: { sequence, itemId: item.id, state: action, until: hideUntil ? new Date(hideUntil) : null, decidedAt, item: snapshot } },
      upsert: true,
    },
  })));
  const checksStarted = action === 'done' && needsProof(item) ? await startProof(item, clientId) : 0;
  announce(clientId);
  return { checksStarted };
};
