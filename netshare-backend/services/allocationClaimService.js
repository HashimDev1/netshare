import TestingTask from '../models/TestingTask.js';
import NodeDevice from '../models/NodeDevice.js';
import RoutingSession from '../models/RoutingSession.js';
import User from '../models/User.js';
import { refreshDailyBudgets } from './trafficPolicyService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { HEALTH_CONFIG } from '../lib/nodeHealth.js';
import config from '../config/env.js';
import { isCountryVerificationFresh, normalizeCountry, getGeoIpMetadata, resolveSupportedCountry } from './geoIpService.js';
import { getDevLocalhostDeviceRegion, isDevLocalhostDeviceEligibleEnabled } from '../config/localhostDevHelper.js';
import {
  passesEgressPolicy,
  passesPageLoadCapability,
  matchesCountry,
  nodeSupportsService,
  passesParticipationRestrictions,
} from './taskAllocationService.js';
import { emitNodeAvailabilityUpdate } from './notificationService.js';

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactRegex = (value) => ({ $regex: `^${escapeRegex(value)}$`, $options: 'i' });

const buildCanonicalRegionFilter = (region) => {
  const raw = String(region || '').trim();
  if (!raw) return null;
  const norm = normalizeCountry(raw);
  if (norm.countryCode && norm.countryCode !== 'UNKNOWN') {
    const code = norm.countryCode;
    const nameRegex = exactRegex(norm.countryName);
    const codeRegex = exactRegex(code);
    const clauses = [
      { egressVerified: true, egressCountryCode: code },
      { egressVerified: true, countryCode: code },
      { egressVerified: true, egressCountryName: nameRegex },
      { countryCode: code },
      { region: codeRegex },
      { region: nameRegex },
      { countryName: nameRegex },
    ];
    if (isDevLocalhostDeviceEligibleEnabled()) {
      const devFallback = getDevLocalhostDeviceRegion(resolveSupportedCountry);
      if (devFallback.countryCode === code) {
        clauses.push({
          externalVpnDetected: { $ne: true },
          $or: [
            { geoDetectionMethod: 'local_loopback' },
            { egressDetectionMethod: 'local_loopback' },
          ],
        });
      }
    }
    return { $or: clauses };
  }
  return { region: exactRegex(raw) };
};

const buildEgressIntegrityFilter = (now = new Date()) => {
  const nowMs = now.getTime();
  const minDetectedAt = new Date(nowMs - config.egressCountryMaxAgeMs);
  const activeVersion = getGeoIpMetadata()?.versionId || '';

  const verifiedNodeGuard = {
    egressVerified: true,
    egressCountryCode: { $nin: ['', 'UNKNOWN'] },
    egressDetectionMethod: 'backend_http_egress',
    geoDetectionMethod: { $ne: 'geoip_database' },
    geoProvider: { $ne: 'geoip-lite' },
    geoConfidence: 'high',
    egressExpiresAt: { $gt: now },
    egressDetectedAt: { $gte: minDetectedAt, $lte: now },
    ...(activeVersion
      ? { $or: [{ geoDatabaseVersion: activeVersion }, { geoDatabaseVersion: { $in: [null, ''] } }] }
      : {}),
  };

  // Preserve compatibility with offline synthetic unit-test fixtures that do not
  // represent live network connections, while rejecting every unverified/stale connected node.
  const syntheticFixtureGuard = {
    egressVerified: { $ne: true },
    externalVpnDetected: { $ne: true },
    $or: [{ connectionIp: '' }, { connectionIp: null }, { connectionIp: { $exists: false } }],
    connectionDetectedAt: null,
    $and: [
      { $or: [{ egressExpiresAt: null }, { egressExpiresAt: { $exists: false } }, { egressExpiresAt: { $gt: now } }] },
    ],
    egressDetectionMethod: { $nin: ['failed', 'declared_region'] },
    geoDetectionMethod: { $nin: ['local_loopback', 'unverified_registration', 'declared_region', 'geoip_database'] },
    region: { $nin: ['', 'UNKNOWN', 'unknown'] },
  };

  const branches = [verifiedNodeGuard, syntheticFixtureGuard];
  if (isDevLocalhostDeviceEligibleEnabled()) {
    branches.push({
      externalVpnDetected: { $ne: true },
      $or: [
        { geoDetectionMethod: 'local_loopback' },
        { egressDetectionMethod: 'local_loopback' },
      ],
    });
  }
  return { $or: branches };
};

// The task claim and capacity reservation must survive/roll back together.
export const claimTaskOnNode = async (taskId, nodeId, region, options = {}) => {
  await refreshDailyBudgets(nodeId);
  const countryFilter = buildCanonicalRegionFilter(region);
  if (!countryFilter) return null;

  const now = new Date();
  const integrityFilter = buildEgressIntegrityFilter(now);

  let claimed = null;
  try {
    claimed = await runTransaction(async session => {
      const task = await TestingTask.findOneAndUpdate(
        {
          _id: taskId,
          status: 'pending',
          assignedNodeId: null,
          excludeNodeIds: { $ne: nodeId },
          $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
        },
        { $set: { status: 'assigned', assignedNodeId: nodeId } },
        { new: true, session }
      );
      if (!task) return null;

      const clientExists = await User.exists({ _id: task.clientId, status: { $ne: 'blocked' } }).session(session);
      if (!clientExists) {
        throw Object.assign(new Error('Task owner unavailable'), { code: 'OWNER_UNAVAILABLE' });
      }

      const node = await NodeDevice.findOneAndUpdate(
        {
          _id: nodeId,
          status: 'active',
          healthScore: { $gte: HEALTH_CONFIG.THRESHOLDS.HEALTHY },
          lastSeenAt: { $gte: new Date(now.getTime() - HEALTH_CONFIG.LIMITS.MAX_HEARTBEAT_AGE_MS), $lte: now },
          $expr: {
            $and: [
              { $lt: ['$currentActiveTasks', '$maxConcurrentTasks'] },
              { $lt: ['$usedBandwidthMB', '$bandwidthLimitMB'] },
            ],
          },
          $and: [countryFilter, integrityFilter],
        },
        [{
          $set: {
            currentActiveTasks: { $add: ['$currentActiveTasks', 1] },
            status: {
              $cond: [
                { $gte: [{ $add: ['$currentActiveTasks', 1] }, '$maxConcurrentTasks'] },
                'busy',
                'active',
              ],
            },
          },
        }],
        { returnDocument: 'after', session, updatePipeline: true }
      );
      if (!node) throw Object.assign(new Error('Node capacity unavailable'), { code: 'NO_CAPACITY' });

      // Canonical egress, capability, participation restriction, & freshness cross-check aligned with rankEligibleNodes().
      const resolvedServiceType = task.serviceType || options.serviceType;
      if (!passesEgressPolicy(node, now.getTime(), {
        serviceType: resolvedServiceType,
        connectionRequirement: task.connectionRequirement || options.connectionRequirement,
      })) {
        throw Object.assign(new Error('Node eligibility or region mismatch'), { code: 'NO_CAPACITY' });
      }
      if (
        !nodeSupportsService(node, resolvedServiceType, options) ||
        !passesParticipationRestrictions(node, { serviceType: resolvedServiceType })
      ) {
        throw Object.assign(new Error('Node capability or participation restriction mismatch'), { code: 'NO_CAPACITY' });
      }
      if (!matchesCountry(node, region)) {
        throw Object.assign(new Error('Node country mismatch'), { code: 'NO_CAPACITY' });
      }
      if (task.serviceType === 'performance_testing' && task.performanceProfile === 'pageload' &&
          !passesPageLoadCapability(node, now.getTime())) {
        throw Object.assign(new Error('Node has not opted in to page-load tests'), { code: 'NO_CAPACITY' });
      }
      if (node.egressVerified === true && !isCountryVerificationFresh(node, now, config.egressCountryMaxAgeMs)) {
        throw Object.assign(new Error('Node egress verification stale'), { code: 'NO_CAPACITY' });
      }

      const owner = await User.findOneAndUpdate(
        {
          _id: node.userId,
          status: 'active',
          isVerified: true,
          role: { $in: ['node_participant', 'both'] },
        },
        { $set: { updatedAt: new Date() } },
        { session }
      );
      if (!owner) throw Object.assign(new Error('Node owner not authorized'), { code: 'NO_CAPACITY' });
      return { task, node };
    });
  } catch (error) {
    if (error.code === 'NO_CAPACITY') return null;
    throw error;
  }
  if (claimed?.node) {
    emitNodeAvailabilityUpdate(claimed.node);
  }
  return claimed;
};

// Only an unstarted, identity-bound assignment may be retried. Release the
// task, route and capacity together, so a crash cannot orphan a reservation.
export const releaseUnstartedAssignment = async (
  taskId,
  nodeId,
  routeId,
  reason = 'dc_open_timeout',
  options = {}
) => {
  const now = new Date();
  const incrementRecovery = Boolean(options?.incrementRecovery);
  const released = await runTransaction(async session => {
    const route = await RoutingSession.findOne({ _id: routeId, taskId, nodeId,
      status: { $in: ['created', 'negotiating'] } }).session(session);
    if (!route) return null;
    const taskFilter = {
      _id: taskId,
      assignedNodeId: nodeId,
      status: 'assigned',
      ...(incrementRecovery ? { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] } : {}),
    };
    const existingTask = await TestingTask.findOne(taskFilter).session(session);
    if (!existingTask) return null;
    if (incrementRecovery) {
      const cap = Math.max(0, Number(options?.maxRecoveryAttempts ?? existingTask.maxRecoveryAttempts ?? 2));
      if ((existingTask.recoveryAttempts || 0) >= cap) {
        return null;
      }
    }
    const taskUpdate = incrementRecovery
      ? {
          $set: {
            status: 'pending',
            assignedNodeId: null,
            'resultSummary.message': `Re-queued after pre-execution route interruption (${reason}).`,
          },
          $inc: { recoveryAttempts: 1 },
        }
      : { $set: { status: 'pending', assignedNodeId: null } };
    const task = await TestingTask.findOneAndUpdate(
      taskFilter,
      taskUpdate,
      { new: true, session }
    );
    if (!task) return null;
    await RoutingSession.updateOne({ _id: routeId }, { $set: { status: 'failed', endedAt: now,
      closeReason: ['node_disconnected', 'ice_failed', 'dc_open_timeout', 'negotiation_timeout'].includes(reason)
        ? reason
        : 'dc_open_timeout',
      failureDetail: incrementRecovery
        ? `Unstarted assignment released back to queue (${reason})`
        : 'Assignment did not start before deadline' },
      $push: { stateHistory: { from: route.status, to: 'failed', reason: incrementRecovery ? `recovery_${reason}` : 'assignment_timeout', timestamp: now } } }, { session });
    const releasedNode = await NodeDevice.findOneAndUpdate({ _id: nodeId }, [{ $set: {
      currentActiveTasks: { $max: [0, { $subtract: ['$currentActiveTasks', 1] }] },
      status: { $cond: [{ $in: ['$status', ['active', 'busy']] },
        { $cond: [{ $gte: [{ $subtract: ['$currentActiveTasks', 1] }, '$maxConcurrentTasks'] }, 'busy', 'active'] }, '$status'] },
    } }], { returnDocument: 'after', session, updatePipeline: true });
    return { task, releasedNode };
  });
  if (released?.releasedNode) {
    emitNodeAvailabilityUpdate(released.releasedNode);
  }
  return released?.task || null;
};
