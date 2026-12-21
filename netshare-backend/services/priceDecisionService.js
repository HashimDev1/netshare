/**
 * One product at all watched shops, for the decision a client has to make about it: which price to ask when
 * they sell it, or whether to buy it now.
 *
 * The client's own shop is a watched page like any other, marked by a `pricePlan`. NetShare never changes a
 * price itself. The client says which price they set, and the next check of their page proves it.
 */
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import { triggerEcommerceMonitorCheckNow } from './ecommerceMonitorService.js';
import { byAddress, DECISION_RULES, productShops } from './monitorDecisionRules.js';
import { decideMonitorItem, listMonitorDecisions } from './monitorDecisionService.js';
import { emitUserEvent } from './notificationService.js';

const DAY_MS = 24 * 60 * 60_000;
const RANGE_DAYS = 30;
const MONITOR_LIMIT = 200;
export const PRICE_STRATEGIES = ['match', 'beat', 'keep'];

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const isAmount = (value) => Number.isSafeInteger(value) && value > 0;
const announce = (clientId) => emitUserEvent(clientId, 'decisions:updated', {});

/**
 * Every shop that sells the product of this monitor, and the client's own one with its plan.
 * `pages` are all monitors of these shops: a page can be watched twice, for example after a monitor has ended.
 */
const loadProduct = async ({ monitorId, clientId, now }) => {
  const monitor = await EcommerceMonitor.findOne({ _id: monitorId, clientId, deletedAt: null }).lean();
  if (!monitor) return null;
  const siblings = await EcommerceMonitor.find({ clientId, projectId: monitor.projectId || null, deletedAt: null }).sort({ createdAt: -1 }).limit(MONITOR_LIMIT).lean();
  if (!siblings.some((entry) => String(entry._id) === String(monitor._id))) siblings.push(monitor);
  const byId = new Map(siblings.map((entry) => [String(entry._id), entry]));
  const { delivered, shops: found } = productShops(monitor, siblings, now);
  const addresses = new Set(found.map((shop) => byAddress(shop.url)));
  const pages = siblings.filter((entry) => entry.currency === monitor.currency && addresses.has(byAddress(entry.productUrl)));
  const planned = pages.find((entry) => entry.pricePlan);
  const shops = found.map((shop) => ({ ...shop, isMine: Boolean(planned) && byAddress(shop.url) === byAddress(planned.productUrl), monitor: byId.get(shop.monitorId) }));
  return { monitor, delivered, shops, pages, own: shops.find((shop) => shop.isMine)?.monitor || null, plan: planned?.pricePlan || null };
};

/** Lowest and highest price at which someone could buy it in the last 30 days, without delivery. */
const priceRange = async ({ shops, currency, now }) => {
  const sellers = new Map(shops.map((shop) => [shop.monitorId, shop.seller]));
  const match = {
    monitorId: { $in: shops.map((shop) => shop.monitor._id) }, status: 'observed', currency, priceMinorUnits: { $ne: null }, stockAvailable: { $ne: false },
    completedAt: { $gte: new Date(now - RANGE_DAYS * DAY_MS) },
  };
  const edge = (direction) => EcommerceObservation.findOne(match).sort({ priceMinorUnits: direction, completedAt: -1 }).select('monitorId priceMinorUnits completedAt').lean();
  const [low, high, first] = await Promise.all([edge(1), edge(-1), EcommerceObservation.findOne(match).sort({ completedAt: 1 }).select('completedAt').lean()]);
  if (!low) return null;
  const point = (row) => ({ price: row.priceMinorUnits, seller: sellers.get(String(row.monitorId)), at: row.completedAt });
  return { days: RANGE_DAYS, since: first.completedAt, low: point(low), high: point(high) };
};

/** The newest price move of each shop in the last days, by monitor id. */
const lastMoves = async ({ shops, currency, now }) => {
  const rows = await EcommerceObservation.aggregate([
    { $match: {
      monitorId: { $in: shops.map((shop) => shop.monitor._id) }, status: 'observed', currency, priceDirection: { $in: ['increase', 'decrease'] },
      previousPriceMinorUnits: { $ne: null }, completedAt: { $gte: new Date(now - DECISION_RULES.priceMaxAgeMs) },
    } },
    { $sort: { sequence: -1 } },
    { $group: { _id: '$monitorId', from: { $first: '$previousPriceMinorUnits' }, to: { $first: '$priceMinorUnits' }, at: { $first: '$completedAt' } } },
  ]);
  return new Map(rows.map(({ _id, ...move }) => [String(_id), move]));
};

/** What the newest check that began after the client changed their price has seen. */
const proofOf = async (monitor, expected) => {
  if (!expected?.setAt) return null;
  const seen = await EcommerceObservation.findOne({
    monitorId: monitor._id, status: 'observed', priceMinorUnits: { $ne: null },
    $or: [{ startedAt: { $gte: expected.setAt } }, { startedAt: null, scheduledAt: { $gte: expected.setAt } }],
  }).sort({ sequence: -1 }).select('priceMinorUnits completedAt').lean();
  return {
    price: expected.priceMinorUnits, setAt: expected.setAt,
    state: !seen ? 'waiting' : seen.priceMinorUnits === expected.priceMinorUnits ? 'confirmed' : 'different',
    seen: seen ? { price: seen.priceMinorUnits, at: seen.completedAt } : null,
  };
};

export const getPriceDecision = async ({ monitorId, clientId, now = Date.now() }) => {
  const product = await loadProduct({ monitorId, clientId, now });
  if (!product) return null;
  const { monitor, delivered, shops, own } = product;
  const { costMinorUnits = null, marginPercent = null, strategy = null, expected = null } = product.plan || {};
  const [range, moves, proof] = await Promise.all([priceRange({ shops, currency: monitor.currency, now }), lastMoves({ shops, currency: monitor.currency, now }), own ? proofOf(own, expected) : null]);
  return {
    product: {
      name: monitor.productGroupName || monitor.productName, currency: monitor.currency, fractionDigits: monitor.currencyFractionDigits, projectId: monitor.projectId ? String(monitor.projectId) : null,
      region: monitor.targetRegion, delivered,
    },
    shops: shops.map(({ monitor: entry, ...shop }) => ({
      ...shop, at: entry.lastObservedAt || null, checking: entry.inFlightRuns > 0, watching: entry.status === 'active', nextCheckAt: entry.status === 'active' ? entry.nextRunAt || null : null,
      lastMove: moves.get(shop.monitorId) || null,
    })),
    plan: own ? { monitorId: String(own._id), costMinorUnits, marginPercent, strategy } : null,
    proof, range,
    target: shops.map((shop) => shop.monitor.alertRules?.priceBelowMinorUnits).find((value) => value != null) ?? null,
  };
};

const readPlan = (input) => {
  const patch = {};
  if ('costMinorUnits' in input) {
    if (input.costMinorUnits !== null && !isAmount(input.costMinorUnits)) throw fail('Enter what the product costs you');
    patch.costMinorUnits = input.costMinorUnits;
  }
  if ('marginPercent' in input) {
    if (input.marginPercent !== null && !(typeof input.marginPercent === 'number' && input.marginPercent >= 0 && input.marginPercent <= 90)) throw fail('Enter a profit between 0 and 90 percent');
    patch.marginPercent = input.marginPercent;
  }
  if ('strategy' in input) {
    if (input.strategy !== null && !PRICE_STRATEGIES.includes(input.strategy)) throw fail('Choose match, beat or keep');
    patch.strategy = input.strategy;
  }
  return patch;
};

/** ownMonitorId: the watched page that is the client's own shop, or null for none. */
export const savePricePlan = async ({ monitorId, clientId, input = {}, now = Date.now() }) => {
  const product = await loadProduct({ monitorId, clientId, now });
  if (!product) return null;
  const { shops, pages, own: current } = product;
  const ownId = 'ownMonitorId' in input ? input.ownMonitorId : current && String(current._id);
  const patch = readPlan(input);
  const own = ownId === null ? null : shops.find((shop) => shop.monitorId === ownId)?.monitor;
  if (own === undefined || (!own && Object.keys(patch).length)) throw fail('Choose your own shop first');
  if (own) {
    // Another page means another price to prove. What the product costs stays the same.
    const moved = !current || String(current._id) !== ownId;
    const plan = { costMinorUnits: null, marginPercent: null, strategy: null, ...product.plan, ...(moved ? { expected: null } : {}), ...patch };
    await EcommerceMonitor.updateOne({ _id: own._id, clientId }, { $set: { pricePlan: plan } });
  }
  await EcommerceMonitor.updateMany({ _id: { $in: pages.map((entry) => entry._id).filter((id) => String(id) !== ownId) }, clientId }, { $unset: { pricePlan: 1 } });
  announce(clientId);
  return getPriceDecision({ monitorId, clientId, now });
};

/** The price moves of this product are decided, so they leave the "Needs you" list. */
const closeItems = async ({ clientId, shops, now }) => {
  const watched = new Set(shops.map((shop) => shop.monitorId));
  const { open } = await listMonitorDecisions({ clientId, now });
  for (const item of open.filter((entry) => ['price_move', 'price_target'].includes(entry.kind) && watched.has(entry.monitorId))) {
    // Someone may have closed it at the same moment.
    await decideMonitorItem({ clientId, itemId: item.id, action: 'done', now }).catch((error) => { if (error.status !== 404) throw error; });
  }
};

/** priceMinorUnits: the price the client has set in their shop. The same as now means that they keep it. */
export const recordOwnPrice = async ({ monitorId, clientId, priceMinorUnits, now = Date.now() }) => {
  if (!isAmount(priceMinorUnits)) throw fail('Enter the price you set');
  const product = await loadProduct({ monitorId, clientId, now });
  if (!product) return null;
  const { own } = product;
  if (!own) throw fail('Choose your own shop first');
  const kept = own.currentPriceMinorUnits === priceMinorUnits;
  const expected = kept ? null : { priceMinorUnits, setAt: new Date(now) };
  await EcommerceMonitor.updateOne({ _id: own._id, clientId }, { $set: { pricePlan: { ...product.plan, expected } } });
  await closeItems({ clientId, shops: product.shops, now });
  let checkStarted = false;
  if (!kept) {
    // Paused, out of budget or already checking: the next planned check gives the proof instead.
    checkStarted = await triggerEcommerceMonitorCheckNow({ monitorId: own._id, clientId }).then((result) => Boolean(result?.queued), () => false);
  }
  announce(clientId);
  return { ...(await getPriceDecision({ monitorId, clientId, now: Math.max(now, Date.now()) })), checkStarted };
};

/** One price for every shop of this product. null switches the alert off. */
export const saveTargetPrice = async ({ monitorId, clientId, priceMinorUnits, now = Date.now() }) => {
  if (priceMinorUnits !== null && !isAmount(priceMinorUnits)) throw fail('Enter the price you would pay');
  const product = await loadProduct({ monitorId, clientId, now });
  if (!product) return null;
  await EcommerceMonitor.updateMany(
    { _id: { $in: product.shops.map((shop) => shop.monitor._id) }, clientId },
    { $set: { 'alertRules.priceBelowMinorUnits': priceMinorUnits } },
  );
  return getPriceDecision({ monitorId, clientId, now });
};
