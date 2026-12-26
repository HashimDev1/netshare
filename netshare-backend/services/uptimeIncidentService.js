/**
 * One outage of one website, from the last good check before it to the first good check after it.
 *
 * Everything is read from stored checks, so an old outage can be opened as well as the current one.
 * Facts only: the page writes the sentences.
 */
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import MonitorDecision from '../models/MonitorDecision.js';
import Notification from '../models/Notification.js';
import UptimeAlarm from '../models/UptimeAlarm.js';
import { atOf, byAddress, failedStep, isDown, measuredUptimeRuns, placeOf, stepTimes, topicOf } from './monitorDecisionRules.js';
import { publicAlarm } from './uptimeAlarmService.js';

const RUN_FIELDS = 'monitorId sequence status heldBack outcomeCategory availabilitySuccess contentMatched httpStatus expectedStatusCode failureCategory errorReason responseLatencyMs dnsLookupMs tcpConnectMs tlsHandshakeMs ttfbMs executionSource nodeRegion region scheduledAt startedAt completedAt';
const CHECKS_BEFORE = 8;
const CHECKS_AFTER = 3;
const RECENT_LIMIT = 40;
const ERROR_CHANGES_SHOWN = 6;
const EARLIER_SHOWN = 5;

const timeOf = value => new Date(value ?? NaN).getTime();
const signature = run => `${failedStep(run)}:${run.httpStatus ?? ''}`;
const failureOf = run => ({ step: failedStep(run), httpStatus: run.httpStatus ?? null });

/** Outages in one list of measured checks, oldest first: { runs, before, end }. */
export const outagesOf = measured => {
  const outages = [];
  let open = null;
  let before = null;
  for (const run of [...measured].reverse()) {
    if (isDown(run)) {
      if (!open) outages.push(open = { runs: [], before, end: null });
      open.runs.push(run);
    } else {
      if (open) open.end = run;
      open = null;
      before = run;
    }
  }
  return outages;
};

/** What every place saw while this outage lasted: its first result and its newest one. */
const placesDuring = (monitor, own, peers) => {
  const seen = new Map();
  // What this monitor saw itself always wins over another monitor that checks from the same place.
  const ownLabels = new Set(own.map(run => placeOf(run, monitor).label));
  const entries = [...own.map(run => ({ run, monitor })), ...peers].sort((a, b) => timeOf(atOf(a.run)) - timeOf(atOf(b.run)));
  for (const { run, monitor: source } of entries) {
    const place = { ...placeOf(run, source), step: isDown(run) ? failedStep(run) : null };
    if (source !== monitor && ownLabels.has(place.label)) continue;
    const known = seen.get(place.label);
    seen.set(place.label, { first: known?.first || place, latest: place });
  }
  return seen;
};

const peerRunsDuring = async (monitor, from, to) => {
  const monitors = (await RegionalUptimeMonitor.find({ clientId: monitor.clientId, deletedAt: null, _id: { $ne: monitor._id } })
    .select('targetUrl targetRegion latencyThresholdMs expectedStatusCode').limit(500).lean())
    .filter(peer => byAddress(peer.targetUrl) === byAddress(monitor.targetUrl)).slice(0, 10);
  if (!monitors.length) return [];
  const runs = await RegionalUptimeRun.find({ monitorId: { $in: monitors.map(peer => peer._id) }, completedAt: { $gte: from, $lte: to } }).select(RUN_FIELDS).sort({ completedAt: -1 }).limit(500).lean();
  return monitors.flatMap(peer => measuredUptimeRuns(runs.filter(run => String(run.monitorId) === String(peer._id)), peer).map(run => ({ run, monitor: peer })));
};

/** The answers of the places that were asked to look, in the shape of a check, so they join the other places. */
const secondLooks = (alarm, monitor) => (alarm?.answers || []).filter((answer) => ['up', 'down'].includes(answer.state)).map((answer) => ({
  monitor: { ...monitor },
  run: {
    outcome: answer.state === 'up' ? 'available' : 'target_unavailable', httpStatus: answer.httpStatus, failureCategory: answer.failureCategory, contentMatched: answer.contentMatched,
    expectedStatusCode: monitor.expectedStatusCode, executionSource: answer.source, nodeRegion: answer.place, completedAt: answer.at,
  },
}));

const eventsOf = ({ monitor, outage, places, notices, decision, failedAgain, alarm }) => {
  const { runs, before, end } = outage;
  const [first, second] = runs;
  const last = runs[runs.length - 1];
  const label = run => placeOf(run, monitor).label || null;
  const events = [];
  if (before) events.push({ kind: 'last_good', at: atOf(before), place: label(before) });
  events.push({ kind: 'first_failed', at: atOf(first), place: label(first), ...failureOf(first) });
  if (second && second !== failedAgain) events.push({ kind: 'failed_again', at: atOf(second), place: label(second), ...failureOf(second) });
  if (alarm?.askedAt && alarm.answers.length) events.push({ kind: 'asked', at: alarm.askedAt, count: alarm.answers.length });
  const changes = runs.filter((run, index) => index > 1 && run !== failedAgain && signature(run) !== signature(runs[index - 1]));
  for (const run of changes.slice(-ERROR_CHANGES_SHOWN)) events.push({ kind: 'error_changed', at: atOf(run), place: label(run), ...failureOf(run) });
  for (const [name, { first: seen }] of places) {
    if (name !== label(first)) events.push({ kind: 'other_place', at: seen.at, place: name, state: seen.state, step: seen.step, httpStatus: seen.httpStatus });
  }
  for (const notice of notices) events.push({ kind: 'told', at: notice.createdAt, email: notice.emailStatus === 'accepted' });
  if (decision) events.push(decision.state === 'done' ? { kind: 'marked_fixed', at: decision.decidedAt } : { kind: 'reminder', at: decision.decidedAt, until: decision.until });
  if (failedAgain) events.push({ kind: 'still_failing', at: atOf(failedAgain), ...failureOf(failedAgain) });
  if (!end && runs.length > 2 && last !== failedAgain) events.push({ kind: 'latest_failed', at: atOf(last), checks: runs.length });
  if (end) events.push({ kind: 'back', at: atOf(end), place: label(end), latencyMs: end.responseLatencyMs ?? null });
  return events.sort((a, b) => timeOf(a.at) - timeOf(b.at));
};

/**
 * @param sequence  a failed check of the outage, or the good check that ended it. null opens the newest outage.
 * @returns {Promise<object|null>}  null when the monitor or the outage doesn't exist
 */
export const getUptimeIncident = async ({ monitorId, clientId, sequence = null, now = Date.now() }) => {
  const monitor = await RegionalUptimeMonitor.findOne({ _id: monitorId, clientId, deletedAt: null }).lean();
  if (!monitor) return null;
  // A monitor runs at most 500 checks, so its whole history fits in one read.
  const measured = measuredUptimeRuns(await RegionalUptimeRun.find({ monitorId: monitor._id }).select(RUN_FIELDS).lean(), monitor);
  const outages = outagesOf(measured);
  const outage = sequence == null ? outages[outages.length - 1]
    : outages.find(entry => entry.end?.sequence === sequence || (entry.runs[0].sequence <= sequence && sequence <= entry.runs[entry.runs.length - 1].sequence));
  if (!outage) return null;

  const { runs, before, end } = outage;
  const first = runs[0];
  const last = runs[runs.length - 1];
  const from = new Date(timeOf(atOf(first)));
  const to = end ? new Date(timeOf(atOf(end))) : new Date(now);
  const topic = topicOf('uptime', monitor, 'down');
  const [peers, notices, decision, alarm] = await Promise.all([
    peerRunsDuring(monitor, from, to),
    Notification.find({ userId: clientId, relatedId: monitor._id, type: 'monitor_outage', createdAt: { $gte: new Date(from.getTime() - 60_000), $lte: to } }).select('createdAt emailStatus').sort({ createdAt: 1 }).limit(5).lean(),
    MonitorDecision.findOne({ clientId, topic, sequence: first.sequence }).lean(),
    UptimeAlarm.findOne({ monitorId: monitor._id, status: { $ne: 'held' }, sequence: { $gte: first.sequence, $lte: last.sequence } }).sort({ sequence: 1 }).lean(),
  ]);
  const places = placesDuring(monitor, runs, [...peers, ...secondLooks(alarm, monitor)]);
  const failedAgain = decision?.state === 'done' ? runs.find(run => timeOf(run.startedAt || run.scheduledAt) >= timeOf(decision.decidedAt)) || null : null;

  const oldestFirst = [...measured].reverse();
  const start = oldestFirst.indexOf(first);
  const stop = oldestFirst.indexOf(last);
  const around = oldestFirst.slice(Math.max(0, start - CHECKS_BEFORE), stop + 1 + CHECKS_AFTER);
  // A long outage keeps its beginning and its end.
  const recent = around.length <= RECENT_LIMIT ? around : [...around.slice(0, RECENT_LIMIT / 2), ...around.slice(-RECENT_LIMIT / 2)];

  const others = outages.filter(entry => entry !== outage).reverse();
  return {
    monitor: {
      id: String(monitor._id), name: monitor.name || null, url: monitor.targetUrl, status: monitor.status, intervalMinutes: monitor.intervalMinutes,
      nextRunAt: monitor.status === 'active' ? monitor.nextRunAt || null : null, checking: monitor.inFlightRuns > 0, restart: { targetRegion: monitor.targetRegion, intervalMinutes: monitor.intervalMinutes },
    },
    incident: {
      sequence: first.sequence, itemId: topic, ongoing: !end, startedAt: atOf(first), lastGoodAt: before ? atOf(before) : null, lastFailedAt: atOf(last), endedAt: end ? atOf(end) : null,
      facts: {
        checksInRow: runs.length, ...failureOf(last), stepTimes: stepTimes(last), expectedStatusCode: last.expectedStatusCode ?? monitor.expectedStatusCode ?? null, expectedContent: monitor.expectedContent || null,
        places: [...places.values()].map(place => place.latest),
        recent: recent.map(run => ({ at: atOf(run), state: placeOf(run, monitor).state })), skipped: around.length - recent.length,
      },
      events: eventsOf({ monitor, outage, places, notices, decision, failedAgain, alarm }),
      alarm: alarm ? publicAlarm(alarm) : null,
    },
    decision: decision ? { state: decision.state, decidedAt: decision.decidedAt, until: decision.until || null, failedAgainAt: failedAgain ? atOf(failedAgain) : null } : null,
    others: {
      count: others.length,
      outages: others.slice(0, EARLIER_SHOWN).map(entry => ({
        sequence: entry.runs[0].sequence, startedAt: atOf(entry.runs[0]), endedAt: entry.end ? atOf(entry.end) : null, checks: entry.runs.length, ...failureOf(entry.runs[entry.runs.length - 1]),
      })),
    },
  };
};
