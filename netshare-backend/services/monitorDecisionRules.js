/**
 * Decides which stored results need the client, for the "Needs you" page.
 *
 * Pure functions: they only read stored checks, and send facts instead of sentences (the page words them).
 * A check NetShare could not run says nothing about a website and never becomes an item.
 */
import { deriveRunOutcome } from './regionalUptimeMonitorService.js';
import { describeMonitorFailure } from './monitorFailureReasons.js';
import { buildPriceComparisonGroups } from './ecommerceIdentityService.js';
import { withSharedProductNames } from './productNameService.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const DECISION_RULES = Object.freeze({
  slowChecksInRow: 2,
  unreadableChecksInRow: 3,
  neverReadChecksInRow: 2,
  changeMaxAgeMs: 14 * DAY_MS,
  priceMaxAgeMs: 7 * DAY_MS,
  endingWithinMs: DAY_MS,
  endedMaxAgeMs: 7 * DAY_MS,
});

/** Lower comes first. */
const PRIORITY = Object.freeze({
  uptime_down: 0, price_target: 1, content_change_high: 2, price_move: 3, content_change: 4, uptime_slow: 5, unreadable: 6, coverage: 7,
});

const isNum = value => typeof value === 'number' && Number.isFinite(value);
const timeOf = value => new Date(value ?? NaN).getTime();
export const atOf = run => run.completedAt || run.scheduledAt || null;
const newestFirst = runs => [...(runs || [])].sort((a, b) => (b.sequence || 0) - (a.sequence || 0));
export const topicOf = (kind, monitor, name) => `${kind}:${monitor._id}:${name}`;
export const byAddress = url => String(url || '').trim().replace(/\/+$/, '').toLowerCase();
/** The newest checks in a row that pass `test`, newest first. */
const streak = (runs, test) => {
  const end = runs.findIndex(run => !test(run));
  return end === -1 ? runs : runs.slice(0, end);
};

// ── Uptime ───────────────────────────────────────────────────────────

/** Finished checks that say something about the website, newest first. */
export const measuredUptimeRuns = (runs, monitor) => newestFirst(runs)
  .map(run => ({ ...run, outcome: deriveRunOutcome(run, monitor) }))
  .filter(run => ['completed', 'failed'].includes(run.status) && !run.heldBack && !['check_error', 'unknown'].includes(run.outcome));

export const isDown = run => ['target_unavailable', 'unexpected_response'].includes(run.outcome);
const isSlow = run => run.outcome === 'degraded_performance';

/** The step of a page visit that failed: address | connect | secure | answer | content. */
export const failedStep = run => {
  if (run.httpStatus != null) return run.contentMatched === false && run.httpStatus === run.expectedStatusCode ? 'content' : 'answer';
  if (run.failureCategory === 'dns_failure') return 'address';
  if (run.failureCategory === 'tls_failure') return 'secure';
  // A connection that was open before the time ran out was waiting for the answer.
  if (run.failureCategory === 'timeout' && isNum(run.tcpConnectMs)) return 'answer';
  return 'connect';
};

export const stepTimes = run => ({ address: run.dnsLookupMs ?? null, connect: run.tcpConnectMs ?? null, secure: run.tlsHandshakeMs ?? null, answer: run.ttfbMs ?? null });
export const placeOf = (run, monitor) => ({
  label: run.executionSource === 'cloud' ? 'Cloud' : run.nodeRegion || run.region || monitor.targetRegion,
  source: run.executionSource || null,
  state: isDown(run) ? 'down' : isSlow(run) ? 'slow' : 'up',
  httpStatus: run.httpStatus ?? null,
  at: atOf(run),
});

const uptimeItems = entries => {
  const groups = new Map();
  for (const { monitor, runs } of entries) {
    if (monitor.status !== 'active') continue;
    const measured = measuredUptimeRuns(runs, monitor);
    if (!measured.length) continue;
    const key = byAddress(monitor.targetUrl);
    groups.set(key, [...(groups.get(key) || []), { monitor, measured }]);
  }
  const items = [];
  for (const group of groups.values()) {
    const describe = (test, name, minimum) => {
      const hit = group.map(entry => ({ ...entry, bad: streak(entry.measured, test) })).filter(entry => entry.bad.length >= minimum);
      if (!hit.length) return;
      // Told from the monitor that saw it first.
      const lead = hit.map(entry => ({ ...entry, first: entry.bad[entry.bad.length - 1] })).sort((a, b) => timeOf(atOf(a.first)) - timeOf(atOf(b.first)))[0];
      const { monitor, measured, bad, first } = lead;
      const latest = measured[0];
      // A place is named once. A good result counts only when it was measured after the problem began.
      const places = hit.map(entry => placeOf(entry.measured[0], entry.monitor));
      for (const place of group.filter(entry => !hit.some(bad => bad.monitor === entry.monitor)).map(entry => placeOf(entry.measured[0], entry.monitor))) {
        if (timeOf(place.at) >= timeOf(atOf(first))) places.push(place);
      }
      items.push({
        id: topicOf('uptime', monitor, name),
        topics: hit.map(entry => ({ topic: topicOf('uptime', entry.monitor, name), sequence: entry.bad[entry.bad.length - 1].sequence })),
        kind: `uptime_${name}`,
        monitorKind: 'uptime',
        monitorId: String(monitor._id),
        monitorIds: hit.map(entry => String(entry.monitor._id)),
        name: monitor.name || null,
        url: monitor.targetUrl,
        since: atOf(first),
        at: atOf(latest),
        nextCheckAt: monitor.nextRunAt || null,
        checking: hit.some(entry => entry.monitor.inFlightRuns > 0),
        facts: {
          checksInRow: bad.length,
          places: places.filter((place, index) => places.findIndex(other => other.label === place.label) === index),
          recent: measured.slice(0, 24).reverse().map(run => ({ at: atOf(run), state: placeOf(run, monitor).state })),
          ...(name === 'down'
            ? {
              incident: first.sequence, step: failedStep(latest), stepTimes: stepTimes(latest), httpStatus: latest.httpStatus ?? null,
              expectedStatusCode: latest.expectedStatusCode ?? monitor.expectedStatusCode ?? null,
              failureCategory: latest.failureCategory || null, expectedContent: monitor.expectedContent || null,
            }
            : { latencyMs: latest.responseLatencyMs ?? null, limitMs: monitor.latencyThresholdMs ?? null, stepTimes: stepTimes(latest) }),
        },
      });
    };
    describe(isDown, 'down', 1);
    if (!items.some(item => item.kind === 'uptime_down' && byAddress(item.url) === byAddress(group[0].monitor.targetUrl))) describe(isSlow, 'slow', DECISION_RULES.slowChecksInRow);
  }
  return items;
};

// ── Pages that can't be read (content change and shops) ─────────────────────

const unreadableItem = ({ kind, monitor, runs, isGood, url, name }) => {
  if (monitor.status !== 'active') return null;
  const done = newestFirst(runs).filter(run => run.status === 'failed' || isGood(run));
  const failed = streak(done, run => run.status === 'failed');
  const lastGood = done[failed.length] || null;
  if (failed.length < (lastGood ? DECISION_RULES.unreadableChecksInRow : DECISION_RULES.neverReadChecksInRow)) return null;
  const latest = failed[0];
  const first = failed[failed.length - 1];
  const failure = describeMonitorFailure({ ...latest, monitorCurrency: monitor.currency });
  const topic = topicOf(kind, monitor, 'unreadable');
  return {
    id: topic, topics: [{ topic, sequence: first.sequence }], kind: 'unreadable', monitorKind: kind, monitorId: String(monitor._id), monitorIds: [String(monitor._id)],
    name, url, since: atOf(first), at: atOf(latest),
    facts: { checksInRow: failed.length, reason: failure.message, suggestion: failure.suggestedAction, lastGoodAt: lastGood ? atOf(lastGood) : null },
  };
};

// ── Content change ──────────────────────────────────────────────────────

const HUNKS = 4;
const isRead = run => ['first_observation', 'no_change', 'changed'].includes(run.status);

/** Recent changes worth a look, newest first. Small wording and layout changes stay on the monitor's own page. */
export const importantChanges = (runs, now = Date.now()) => newestFirst(runs).filter(run => run.status === 'changed' && !run.visualOrNoiseOnly && !run.muted && !run.reviewedAt
  && now - timeOf(atOf(run)) <= DECISION_RULES.changeMaxAgeMs
  && (['medium', 'high', 'critical'].includes(run.changeImportance) || run.matchedKeywords?.length > 0));

const contentItems = (entries, now) => entries.flatMap(({ monitor, runs }) => {
  const name = monitor.name || null;
  const broken = unreadableItem({ kind: 'content_change', monitor, runs, isGood: isRead, url: monitor.targetUrl, name });
  const important = importantChanges(runs, now);
  const latest = important[0];
  if (!latest) return broken ? [broken] : [];
  const topic = topicOf('content_change', monitor, 'change');
  return [...(broken ? [broken] : []), {
    id: topic, topics: [{ topic, sequence: latest.sequence }], kind: 'content_change', monitorKind: 'content_change', monitorId: String(monitor._id), monitorIds: [String(monitor._id)],
    name, url: monitor.targetUrl, since: atOf(latest), at: atOf(latest),
    // Which of these are still unread depends on the last decision, so the service counts them.
    changeSequences: important.map(run => run.sequence),
    facts: {
      change: latest.sequence,
      headline: latest.headline || latest.meaningfulSummary || null,
      category: latest.changeCategory || null,
      importance: latest.changeImportance || null,
      reason: latest.relevanceReason || null,
      suggestion: latest.recommendedAction || null,
      keywords: latest.matchedKeywords || [],
      edits: (latest.diffHunks || []).slice(0, HUNKS).map(({ section, before, after }) => ({ section: section || null, before: before || null, after: after || null })),
      moreEdits: Math.max(0, (latest.diffHunks || []).length - HUNKS),
    },
  }];
});

// ── E-commerce ─────────────────────────────────────────────────────────

const moveOf = observation => {
  if (observation.status !== 'observed') return null;
  const alerts = observation.triggeredAlerts || [];
  if (alerts.includes('price_below')) return 'target';
  if (observation.stockChanged && observation.stockAvailable === false) return 'sold_out';
  if (observation.stockChanged && observation.stockAvailable === true) return 'back_in_stock';
  if (observation.priceDirection === 'decrease') return 'price_down';
  if (observation.priceDirection === 'increase') return 'price_up';
  return null;
};

/**
 * Every shop that sells the same product, cheapest first and shops without stock or a recent price last.
 * Delivered prices are used only when every shop with a recent price states one. `fee` is then the delivery part of `price`.
 */
export const productShops = (monitor, monitors, now) => {
  const siblings = withSharedProductNames(monitors).sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  const group = buildPriceComparisonGroups(siblings, { excludeStale: true, now: new Date(now) }).find(entry => entry.listings.some(listing => listing.monitorId === String(monitor._id)));
  const isThis = listing => listing.monitorId === String(monitor._id);
  const newest = new Map();
  // A page can be watched twice, for example after a monitor has ended. Its newest price counts.
  const age = listing => (isThis(listing) ? Infinity : timeOf(listing.lastObservedAt) || 0);
  for (const listing of (group?.listings || []).filter(entry => entry.match.status !== 'different')) {
    const known = newest.get(byAddress(listing.productUrl));
    if (!known || age(listing) > age(known)) newest.set(byAddress(listing.productUrl), listing);
  }
  const listings = [...newest.values()];
  const recent = listings.filter(listing => !listing.isStale && listing.listedPriceMinorUnits != null);
  const delivered = recent.length > 0 && recent.every(listing => listing.deliveredPriceMinorUnits != null);
  const shops = listings.map(listing => {
    const fee = delivered ? listing.shippingMinorUnits || 0 : 0;
    return {
      monitorId: listing.monitorId, seller: listing.seller, url: listing.productUrl, stock: listing.stockAvailable, fee,
      price: listing.listedPriceMinorUnits == null ? null : listing.listedPriceMinorUnits + fee, recent: recent.includes(listing), isThis: isThis(listing),
    };
  });
  const rank = shop => (!shop.recent ? 2 : shop.stock === false ? 1 : 0);
  return { delivered, shops: shops.sort((a, b) => rank(a) - rank(b) || (a.price ?? 0) - (b.price ?? 0)) };
};

const shopsOf = (monitor, monitors, now) => {
  const mine = new Set(monitors.filter(other => other.pricePlan).map(other => byAddress(other.productUrl)));
  const { delivered, shops } = productShops(monitor, monitors, now);
  return {
    delivered,
    shops: shops.filter(shop => shop.recent).map(({ fee, recent, ...shop }) => ({ ...shop, isMine: mine.has(byAddress(shop.url)) })),
  };
};

const priceItems = (entries, now) => {
  const monitors = entries.map(entry => entry.monitor);
  return entries.flatMap(({ monitor, runs }) => {
    const name = monitor.productGroupName || monitor.productName;
    const seller = monitor.seller || monitor.websiteDomain || null;
    const broken = unreadableItem({ kind: 'ecommerce', monitor, runs, isGood: run => run.status === 'observed', url: monitor.productUrl, name });
    const found = newestFirst(runs).find(run => moveOf(run) && now - timeOf(atOf(run)) <= DECISION_RULES.priceMaxAgeMs);
    // A price from a page that can't be read any more is not something to act on.
    if (broken) return [{ ...broken, seller }];
    if (!found) return [];
    const move = moveOf(found);
    // The client changes the price of their own shop themselves, so that is no news.
    if (monitor.pricePlan && move !== 'sold_out' && move !== 'back_in_stock') return [];
    const topic = topicOf('ecommerce', monitor, 'move');
    return [{
      id: topic, topics: [{ topic, sequence: found.sequence }], kind: move === 'target' ? 'price_target' : 'price_move', monitorKind: 'ecommerce', monitorId: String(monitor._id), monitorIds: [String(monitor._id)],
      name, seller, url: monitor.productUrl, since: atOf(found), at: atOf(found),
      facts: {
        move, currency: found.currency, fractionDigits: found.currencyFractionDigits,
        before: found.previousPriceMinorUnits ?? null, after: found.priceMinorUnits ?? null, now: monitor.currentPriceMinorUnits ?? null,
        stock: typeof monitor.stockAvailable === 'boolean' ? monitor.stockAvailable : null,
        target: monitor.alertRules?.priceBelowMinorUnits ?? null,
        ...shopsOf(monitor, monitors, now),
      },
    }];
  });
};

// ── Monitoring that stops ──────────────────────────────────────────────────

const coverageOf = (kind, monitor, now) => {
  const url = monitor.targetUrl || monitor.productUrl;
  const base = {
    kind, monitorId: String(monitor._id), name: monitor.name || monitor.productGroupName || monitor.productName || null, seller: monitor.seller || null, url,
    // What the page needs to offer the same monitor again.
    restart: { targetRegion: monitor.targetRegion, intervalMinutes: monitor.intervalMinutes, objectiveCategory: monitor.objectiveCategory || null },
  };
  const topic = topicOf(kind, monitor, 'coverage');
  if (['completed', 'budget_exhausted'].includes(monitor.status)) {
    if (monitor.inFlightRuns > 0 || now - timeOf(monitor.terminalAt) > DECISION_RULES.endedMaxAgeMs || !monitor.terminalAt) return null;
    return { ...base, topic, sequence: 2, state: 'ended', reason: monitor.status === 'budget_exhausted' ? 'budget' : 'checks', at: monitor.terminalAt };
  }
  if (monitor.status !== 'active') return null;
  const byBudget = Math.floor((monitor.availableCredits || 0) / Math.max(1, monitor.perRunCredits || 1));
  const byCount = Math.max(0, (monitor.maxRuns || 0) - (monitor.scheduledRuns || 0));
  const left = Math.min(byBudget, byCount);
  const planned = left + (monitor.scheduledRuns || 0);
  const next = timeOf(monitor.nextRunAt);
  if (!Number.isFinite(next) || left < 1) return null;
  const endsAt = Math.max(next, now) + (left - 1) * monitor.intervalMinutes * MINUTE_MS;
  // A short monitor always ends soon, so it is only mentioned near its end.
  if (endsAt - now > DECISION_RULES.endingWithinMs || left > planned / 4) return null;
  return { ...base, topic, sequence: 1, state: 'ending', reason: byBudget < byCount ? 'budget' : 'checks', checksLeft: left, at: new Date(endsAt) };
};

const coverageRows = (monitorsByKind, now) => {
  const rows = [];
  for (const [kind, monitors] of Object.entries(monitorsByKind)) {
    const watched = new Set(monitors.filter(monitor => ['active', 'paused'].includes(monitor.status)).map(monitor => byAddress(monitor.targetUrl || monitor.productUrl)));
    for (const monitor of monitors) {
      const row = coverageOf(kind, monitor, now);
      // Already watched again by another monitor.
      if (row && !(row.state === 'ended' && watched.has(byAddress(row.url)))) rows.push(row);
    }
  }
  const order = row => (row.state === 'ending' ? 0 : 1);
  return rows.sort((a, b) => order(a) - order(b) || (order(a) ? timeOf(b.at) - timeOf(a.at) : timeOf(a.at) - timeOf(b.at)));
};

/** One item for all monitors that stop, built from the rows the client has not handled yet. */
export const buildCoverageItem = rows => (rows.length ? {
  id: 'coverage', topics: rows.map(({ topic, sequence }) => ({ topic, sequence })), kind: 'coverage', monitorKind: null, monitorId: null, monitorIds: rows.map(row => row.monitorId),
  name: null, url: null, since: rows[0].at, at: rows[0].at, facts: { monitors: rows.map(({ topic, sequence, ...row }) => row) },
} : null);

// ── All together ────────────────────────────────────────────────────────

const priorityOf = item => PRIORITY[item.kind === 'content_change' && ['high', 'critical'].includes(item.facts.importance) ? 'content_change_high' : item.kind];

export const sortDecisionItems = items => [...items].sort((a, b) => priorityOf(a) - priorityOf(b) || timeOf(b.at) - timeOf(a.at));

/**
 * @param entries.uptime / contentChange / ecommerce  [{ monitor, runs }] as plain objects
 * @returns {{ items: object[], coverage: object[] }}  coverage rows are combined later, by buildCoverageItem
 */
export const buildDecisionItems = ({ uptime = [], contentChange = [], ecommerce = [] }, now = Date.now()) => ({
  items: [...uptimeItems(uptime), ...contentItems(contentChange, now), ...priceItems(ecommerce, now)],
  coverage: coverageRows({
    uptime: uptime.map(entry => entry.monitor), content_change: contentChange.map(entry => entry.monitor), ecommerce: ecommerce.map(entry => entry.monitor),
  }, now),
});
