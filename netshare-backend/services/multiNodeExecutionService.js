import mongoose from 'mongoose';
import { URL } from 'node:url';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import NodeDevice from '../models/NodeDevice.js';
import ExecutionSettlement from '../models/ExecutionSettlement.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { estimateTaskPrice } from './pricingService.js';
import { deductCredits, canAfford } from './walletService.js';
import { enqueueTask } from './taskQueueService.js';
import { buildGroupObservations } from './unifiedObservationService.js';
import { buildConsolidatedReport } from './consolidatedReportService.js';

export const ALLOCATION_STRATEGIES = Object.freeze({
  SINGLE_NODE: 'single_node',
  MULTI_NODE_VERIFICATION: 'multi_node_verification',
  DISTRIBUTED_WORKLOAD: 'distributed_workload',
});

export const MULTI_NODE_LIMITS = Object.freeze({
  maxMultiNodeVerificationCount: 10,
  maxDistributedWorkloadUrls: 25,
  maxRegionsPerGroup: 10,
  maxDomainConcurrentChildren: 1,
  domainStaggerDelayMs: 1200,
  maxGroupEnqueueConcurrency: 4,
});

const safeHostname = (rawUrl) => {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
};

export const normalizeAllocationStrategy = ({
  allocationStrategy,
  distributionMode,
  nodeCount = 1,
  targetUrls = [],
  targetRegions = [],
} = {}) => {
  const raw = String(allocationStrategy || '').trim().toLowerCase();
  if (raw === ALLOCATION_STRATEGIES.MULTI_NODE_VERIFICATION) return ALLOCATION_STRATEGIES.MULTI_NODE_VERIFICATION;
  if (raw === ALLOCATION_STRATEGIES.DISTRIBUTED_WORKLOAD) return ALLOCATION_STRATEGIES.DISTRIBUTED_WORKLOAD;
  if (raw === ALLOCATION_STRATEGIES.SINGLE_NODE) return ALLOCATION_STRATEGIES.SINGLE_NODE;
  if (Array.isArray(targetUrls) && targetUrls.length > 1) return ALLOCATION_STRATEGIES.DISTRIBUTED_WORKLOAD;
  if (distributionMode === 'multi_node' || Number(nodeCount) > 1 || (Array.isArray(targetRegions) && targetRegions.length > 1)) {
    return ALLOCATION_STRATEGIES.MULTI_NODE_VERIFICATION;
  }
  return ALLOCATION_STRATEGIES.SINGLE_NODE;
};

/**
 * Queries already-assigned/completed sibling tasks inside the same executionGroupId
 * so worker allocation enforces:
 * - No repeat assignment to the same physical device for verification groups.
 * - Network diversity preference (avoid already-used public IPs & participant accounts).
 * - Bounded per-domain active concurrency for distributed workloads.
 */
export const getSiblingGroupConstraints = async (task) => {
  if (!task?.executionGroupId) {
    return {
      excludeNodeIds: Array.isArray(task?.excludeNodeIds) ? task.excludeNodeIds.map(String) : [],
      avoidNetworkIps: [],
      avoidUserIds: [],
      sameDomainActiveCount: 0,
    };
  }

  const siblings = await TestingTask.find({
    executionGroupId: task.executionGroupId,
    _id: { $ne: task._id },
  })
    .select('targetUrl status assignedNodeId executionSource')
    .lean();

  const excludeSet = new Set(
    (Array.isArray(task.excludeNodeIds) ? task.excludeNodeIds : []).map(String)
  );
  const assignedIds = [];
  const taskHost = safeHostname(task.targetUrl);
  let sameDomainActiveCount = 0;

  for (const sib of siblings) {
    if (sib.assignedNodeId && task.allocationStrategy === ALLOCATION_STRATEGIES.MULTI_NODE_VERIFICATION) {
      const nid = String(sib.assignedNodeId);
      excludeSet.add(nid);
      assignedIds.push(sib.assignedNodeId);
    }
    if (
      taskHost &&
      safeHostname(sib.targetUrl) === taskHost &&
      ['assigned', 'running'].includes(sib.status) &&
      sib.executionSource === 'node'
    ) {
      sameDomainActiveCount += 1;
    }
  }

  const avoidNetworkIps = new Set();
  const avoidUserIds = new Set();
  if (assignedIds.length > 0) {
    const usedNodes = await NodeDevice.find({ _id: { $in: assignedIds } })
      .select('userId egressIp connectionIp observedIp')
      .lean();
    for (const n of usedNodes) {
      const ip = String(n.egressIp || n.connectionIp || n.observedIp || '').trim();
      if (ip) avoidNetworkIps.add(ip);
      if (n.userId) avoidUserIds.add(String(n.userId));
    }
  }

  return {
    excludeNodeIds: [...excludeSet],
    avoidNetworkIps: [...avoidNetworkIps],
    avoidUserIds: [...avoidUserIds],
    sameDomainActiveCount,
  };
};

/**
 * Builds child task specifications cleanly for:
 * - multi_node_verification (same country N nodes or multi-country M nodes)
 * - distributed_workload (multi-URL research/monitoring divided into independent child tasks)
 */
export const planChildGroupSpecs = ({
  strategy,
  targetUrl,
  targetUrls = [],
  targetRegion,
  targetRegions = [],
  nodeCount = 1,
  executionLimit = 1,
  preferredNetworkTypes = [],
}) => {
  const cleanRegions = [...new Set(
    (Array.isArray(targetRegions) && targetRegions.length ? targetRegions : [targetRegion])
      .map((r) => String(r || '').trim())
      .filter(Boolean)
  )].slice(0, MULTI_NODE_LIMITS.maxRegionsPerGroup);

  const cleanUrls = [...new Set(
    (Array.isArray(targetUrls) && targetUrls.length ? targetUrls : [targetUrl])
      .map((u) => String(u || '').trim())
      .filter(Boolean)
  )].slice(0, MULTI_NODE_LIMITS.maxDistributedWorkloadUrls);

  const cleanNetTypes = (Array.isArray(preferredNetworkTypes) ? preferredNetworkTypes : [])
    .map((t) => String(t || '').trim().toLowerCase())
    .filter(Boolean);

  const specs = [];
  if (strategy === ALLOCATION_STRATEGIES.DISTRIBUTED_WORKLOAD) {
    const regionsPool = cleanRegions.length ? cleanRegions : ['Global'];
    cleanUrls.forEach((url, idx) => {
      const regionName = regionsPool[idx % regionsPool.length];
      specs.push({
        targetUrl: url,
        targetRegion: regionName,
        executionLimit: 1,
        preferredNetworkTypes: cleanNetTypes,
        workloadIndex: idx + 1,
        workloadTotal: cleanUrls.length,
      });
    });
    return specs;
  }

  // multi_node_verification
  const safeNodesPerRequest = Math.min(
    MULTI_NODE_LIMITS.maxMultiNodeVerificationCount,
    Math.max(1, Number(nodeCount) || 1)
  );
  // If multiple regions and nodeCount===1, run 1 node per region; if 1 region and nodeCount>1 (or executionLimit>1 via multi_node), run nodeCount independent children in that region.
  const totalSlots = cleanRegions.length > 1 && safeNodesPerRequest === 1
    ? cleanRegions.length
    : cleanRegions.length * (safeNodesPerRequest > 1 ? safeNodesPerRequest : Math.min(MULTI_NODE_LIMITS.maxMultiNodeVerificationCount, Math.max(1, Number(executionLimit) || 1)));

  if (cleanRegions.length > 1 && safeNodesPerRequest === 1) {
    cleanRegions.forEach((regionName, idx) => {
      specs.push({
        targetUrl: cleanUrls[0],
        targetRegion: regionName,
        executionLimit: 1,
        preferredNetworkTypes: cleanNetTypes[idx] ? [cleanNetTypes[idx]] : cleanNetTypes,
        workloadIndex: idx + 1,
        workloadTotal: cleanRegions.length,
      });
    });
  } else {
    let idx = 0;
    const perRegionCount = safeNodesPerRequest > 1 ? safeNodesPerRequest : Math.min(MULTI_NODE_LIMITS.maxMultiNodeVerificationCount, Math.max(1, Number(executionLimit) || 1));
    for (const regionName of cleanRegions) {
      for (let i = 0; i < perRegionCount; i += 1) {
        idx += 1;
        specs.push({
          targetUrl: cleanUrls[0],
          targetRegion: regionName,
          executionLimit: 1,
          preferredNetworkTypes: cleanNetTypes[idx - 1] ? [cleanNetTypes[idx - 1]] : cleanNetTypes,
          workloadIndex: idx,
          workloadTotal: totalSlots,
        });
      }
    }
  }

  return specs;
};

/**
 * Enqueues child tasks with bounded global concurrency and per-domain staggered delays
 * so neither worker capacity nor target origin hosts are overwhelmed.
 */
export const enqueueGroupBounded = async (tasks = []) => {
  const domainCounts = new Map();
  const results = [];
  const batchSize = MULTI_NODE_LIMITS.maxGroupEnqueueConcurrency;

  for (let i = 0; i < tasks.length; i += batchSize) {
    const chunk = tasks.slice(i, i + batchSize);
    const chunkResults = await Promise.all(
      chunk.map((task) => {
        const host = safeHostname(task.targetUrl);
        const seen = domainCounts.get(host) || 0;
        domainCounts.set(host, seen + 1);
        const delayMs = seen * MULTI_NODE_LIMITS.domainStaggerDelayMs;
        return enqueueTask(task, { delayMs }).catch(() => ({
          queueType: 'persistent-pending',
          jobId: null,
        }));
      })
    );
    results.push(...chunkResults);
  }
  return results;
};

/**
 * Persists a Multi-Node Verification or Distributed Workload parent execution group atomically
 * inside a single MongoDB transaction with accurate per-child credit reservations.
 */
export const createGroupExecutions = async ({
  clientId,
  serviceType,
  targetUrl,
  targetUrls = [],
  targetRegion,
  targetRegions = [],
  allocationStrategy,
  nodeCount = 1,
  executionLimit = 1,
  method = 'GET',
  timeoutMs = 25000,
  repeatIntervalMs = 0,
  executionSource = 'node',
  externalProvider = null,
  preferredNetworkTypes = [],
  requireDistinctNetworks = false,
  maxCreditBudget = null,
  browserOptions = null,
  clientRequestKey = null,
  requestHash = null,
} = {}) => {
  const specs = planChildGroupSpecs({
    strategy: allocationStrategy,
    targetUrl,
    targetUrls,
    targetRegion,
    targetRegions,
    nodeCount,
    executionLimit,
    preferredNetworkTypes,
  });

  if (specs.length === 0) {
    throw Object.assign(new Error('No valid child executions could be planned for group'), { status: 400 });
  }

  const quotes = await Promise.all(
    specs.map((spec) =>
      estimateTaskPrice({
        targetRegion: spec.targetRegion,
        executionLimit: spec.executionLimit,
        serviceType,
      })
    )
  );
  const totalCost = quotes.reduce((sum, q) => sum + Number(q?.quote?.totalCredits || 0), 0);

  if (maxCreditBudget != null && Number(maxCreditBudget) < totalCost) {
    throw Object.assign(
      new Error(`Estimated group cost (${totalCost} credits across ${specs.length} child executions) exceeds maximum budget (${maxCreditBudget} credits).`),
      { status: 400 }
    );
  }

  const wallet = await Wallet.findOne({ userId: clientId }).lean();
  if (!canAfford(wallet, totalCost)) {
    throw Object.assign(
      new Error(`Insufficient credits (${wallet?.balance ?? 0} available, ${totalCost} required for ${specs.length} child executions).`),
      { status: 400 }
    );
  }

  const executionGroupId = new mongoose.Types.ObjectId();
  const createdTasks = await runTransaction(async (session) => {
    const owner = await User.findOneAndUpdate(
      { _id: clientId, status: 'active', isVerified: true, role: { $in: ['platform_client', 'both'] } },
      { $set: { updatedAt: new Date() } },
      { session }
    );
    if (!owner) throw Object.assign(new Error('Account cannot submit tasks'), { status: 403 });

    const rows = [];
    for (let idx = 0; idx < specs.length; idx += 1) {
      const spec = specs[idx];
      const q = quotes[idx];
      const childCost = q.quote.totalCredits;
      const [child] = await TestingTask.create([{
        clientId,
        ...(idx === 0 && clientRequestKey ? { clientRequestKey, requestHash } : {}),
        targetUrl: spec.targetUrl,
        method,
        timeoutMs,
        repeatIntervalMs,
        serviceType,
        ...(browserOptions ? { browserPageInspect: browserOptions } : {}),
        targetRegion: spec.targetRegion,
        executionLimit: spec.executionLimit,
        executionGroupId,
        allocationStrategy,
        preferredNetworkTypes: spec.preferredNetworkTypes,
        requireDistinctNetworks: Boolean(requireDistinctNetworks),
        workloadIndex: spec.workloadIndex,
        workloadTotal: spec.workloadTotal,
        executionSource,
        requestedExecutionMode: executionSource,
        externalProvider,
        estimatedCost: childCost,
        pricingSnapshot: {
          ...q.quote,
          groupTotalCredits: totalCost,
          workloadIndex: spec.workloadIndex,
          workloadTotal: spec.workloadTotal,
          allocationStrategy,
        },
        status: 'pending',
      }], { session });

      await deductCredits({
        userId: clientId,
        taskId: child._id,
        category: 'task_charge',
        amount: childCost,
        description: `${allocationStrategy.replace(/_/g, ' ')} child reserved (${spec.workloadIndex}/${spec.workloadTotal})`,
        idempotencyKey: `task-submission:${child._id}`,
        session,
      });
      rows.push(child);
    }
    return rows;
  });

  const queueResults = await enqueueGroupBounded(createdTasks);
  return {
    executionGroupId,
    allocationStrategy,
    totalCost,
    tasks: createdTasks,
    queueResults,
    primaryQuote: quotes[0],
  };
};

/**
 * Aggregates status, regional & network coverage, partial success, and financial summary
 * across all child tasks sharing an executionGroupId.
 */
export const getExecutionGroupSummary = async (executionGroupId, requester) => {
  const tasks = await TestingTask.find({ executionGroupId })
    .populate('assignedNodeId', 'deviceName region countryName countryCode egressCountryName egressCountryCode lastNetworkType egressConnectionClass')
    .sort({ workloadIndex: 1, createdAt: 1 })
    .lean();

  if (!tasks.length) return null;
  const ownerId = String(tasks[0].clientId);
  if (requester?.role !== 'admin' && String(requester?._id) !== ownerId) {
    throw Object.assign(new Error('Access denied'), { status: 403 });
  }

  const taskIds = tasks.map((t) => t._id);
  const [results, settlements] = await Promise.all([
    TaskResult.find({ taskId: { $in: taskIds } }).lean(),
    ExecutionSettlement.find({ taskId: { $in: taskIds } }).lean(),
  ]);
  const resByTask = new Map(results.map((r) => [String(r.taskId), r]));
  const settleByTask = new Map(settlements.map((s) => [String(s.taskId), s]));

  let completedCount = 0;
  let failedCount = 0;
  let pendingOrRunningCount = 0;
  let totalReservedCredits = 0;
  let totalSettledCredits = 0;
  let totalRefundedCredits = 0;
  const distinctNodeIds = new Set();
  const regionsCovered = new Set();
  const networkTypesObserved = new Set();
  const sourcesObserved = new Set();

  const items = tasks.map((t) => {
    const r = resByTask.get(String(t._id)) || null;
    const s = settleByTask.get(String(t._id)) || null;
    totalReservedCredits += Number(t.estimatedCost || 0);
    if (t.settlementStatus === 'refunded') {
      totalRefundedCredits += Number(t.estimatedCost || 0);
    } else if (['completed', 'settled'].includes(t.status)) {
      totalSettledCredits += Number(s?.clientDebitCredits ?? t.estimatedCost ?? 0);
    }

    if (['completed', 'settled'].includes(t.status)) completedCount += 1;
    else if (['failed', 'cancelled'].includes(t.status)) failedCount += 1;
    else pendingOrRunningCount += 1;

    if (t.assignedNodeId?._id) distinctNodeIds.add(String(t.assignedNodeId._id));
    const exitRegion = r?.observedExitCountry && r.observedExitCountry !== 'Unknown'
      ? r.observedExitCountry
      : t.targetRegion;
    if (exitRegion) regionsCovered.add(exitRegion);
    const netType = t.assignedNodeId?.lastNetworkType || r?.observedNetworkType || null;
    if (netType && netType !== 'unknown') networkTypesObserved.add(netType);
    sourcesObserved.add(r?.executionSource || t.executionSource || 'node');

    return {
      taskId: String(t._id),
      workloadIndex: t.workloadIndex,
      workloadTotal: t.workloadTotal,
      serviceType: t.serviceType,
      targetUrl: t.targetUrl,
      targetRegion: t.targetRegion,
      verifiedRegion: exitRegion,
      executionSource: r?.executionSource || t.executionSource || 'node',
      providerIdentity: r?.providerIdentity || t.externalProvider || null,
      status: t.status,
      settlementStatus: t.settlementStatus,
      httpStatus: r?.statusCode ?? null,
      latencyMs: r?.latencyMs ?? null,
      networkType: netType,
      nodeRef: t.assignedNodeId?._id ? `node…${String(t.assignedNodeId._id).slice(-6)}` : null,
      estimatedCost: t.estimatedCost,
      error: t.status === 'failed' ? (t.resultSummary?.message || r?.resultData?.error || 'Failed') : null,
    };
  });

  const allTerminal = pendingOrRunningCount === 0;
  const partialSuccess = completedCount > 0 && failedCount > 0;
  const status = !allTerminal
    ? 'in_progress'
    : completedCount === tasks.length
      ? 'completed'
      : completedCount > 0
        ? 'partial_success'
        : 'failed';

  return {
    executionGroupId: String(executionGroupId),
    allocationStrategy: tasks[0].allocationStrategy || ALLOCATION_STRATEGIES.SINGLE_NODE,
    serviceType: tasks[0].serviceType,
    status,
    partialSuccess,
    plannedCount: tasks.length,
    completedCount,
    failedCount,
    pendingOrRunningCount,
    distinctNodeCount: distinctNodeIds.size,
    regionsCovered: [...regionsCovered],
    networkTypesObserved: [...networkTypesObserved],
    sourcesObserved: [...sourcesObserved],
    observationsSummary: buildGroupObservations(tasks, resByTask),
    consolidatedReport: buildConsolidatedReport({
      executionGroupId,
      tasks,
      resultsByTaskId: resByTask,
      billing: {
        totalReservedCredits,
        totalSettledCredits,
        totalRefundedCredits,
      },
    }),
    billing: {
      totalReservedCredits,
      totalSettledCredits,
      totalRefundedCredits,
    },
    items,
  };
};

export default {
  ALLOCATION_STRATEGIES,
  MULTI_NODE_LIMITS,
  normalizeAllocationStrategy,
  getSiblingGroupConstraints,
  planChildGroupSpecs,
  enqueueGroupBounded,
  createGroupExecutions,
  getExecutionGroupSummary,
};
