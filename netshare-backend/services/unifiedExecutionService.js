import config from '../config/env.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { refundFailedTaskCredits } from './walletService.js';
import { enqueueTask } from './taskQueueService.js';
import { notifyAndPush, emitUserEvent } from './notificationService.js';
import { executeCloudTask } from './cloudExecutionService.js';
import { emitMonitorUpdated } from './monitorLiveEvents.js';
import { getRegionAvailability, ensureRegionAvailable } from './regionAvailabilityService.js';
import { resolveSupportedCountry } from './geoIpService.js';
import {
  EXTERNAL_PROVIDERS,
  executeExternalProviderTask,
  getExternalProviderStatuses,
} from './externalExecutionProviders.js';
import { settleRegionalUptimeRun, failRegionalUptimeRun } from './regionalUptimeMonitorService.js';
import { settleContentChangeRun, failContentChangeRun } from './contentChangeMonitorService.js';
import { settleEcommerceObservation, failEcommerceObservation } from './ecommerceMonitorService.js';
import { settleSslCertificateRun, failSslCertificateRun } from './sslCertificateMonitorService.js';
import {
  settleIntelligenceTaskTransaction,
  failIntelligenceTaskTransaction,
  finalizeSettledIntelligenceDocument,
  finalizeSettledProjectServiceTask,
} from './intelligenceCollectionService.js';

export const EXECUTION_MODES = Object.freeze({
  CLOUD: 'cloud',
  NODE: 'node',
  EXTERNAL: 'external',
  HYBRID: 'hybrid',
});

export const VALID_EXECUTION_MODES = new Set(Object.values(EXECUTION_MODES));

export const getExecutionArchitectureCapabilities = () => ({
  modes: [
    EXECUTION_MODES.CLOUD,
    EXECUTION_MODES.NODE,
    EXECUTION_MODES.EXTERNAL,
    EXECUTION_MODES.HYBRID,
  ],
  cloud: {
    enabled: Boolean(config.hybrid?.cloudExecutionEnabled),
    serverBrowserEnabled: Boolean(config.hybrid?.serverBrowserEnabled),
    supportedServices: [
      'performance_testing',
      'PUBLIC_DATA_FETCH',
      'INTELLIGENCE_DOCUMENT_FETCH',
      'accessibility_testing',
      'localization_testing',
      'SSL_CERTIFICATE_CHECK',
      'SSL_CERTIFICATE_MONITOR',
      'REGIONAL_UPTIME_MONITOR',
      'CONTENT_CHANGE_MONITOR',
      'ECOMMERCE_MONITOR',
    ],
  },
  node: {
    enabled: true,
    supportedServices: [
      'performance_testing',
      'PUBLIC_DATA_FETCH',
      'INTELLIGENCE_DOCUMENT_FETCH',
      'accessibility_testing',
      'localization_testing',
      'BROWSER_PAGE_INSPECT',
      'SSL_CERTIFICATE_CHECK',
      'SSL_CERTIFICATE_MONITOR',
      'REGIONAL_UPTIME_MONITOR',
      'CONTENT_CHANGE_MONITOR',
      'ECOMMERCE_MONITOR',
      'ad_verification',
    ],
  },
  external: getExternalProviderStatuses(),
});

export const normalizeExecutionSource = (rawMode) => {
  const mode = String(rawMode || EXECUTION_MODES.NODE).trim().toLowerCase();
  if (VALID_EXECUTION_MODES.has(mode)) return mode;
  return EXECUTION_MODES.NODE;
};

/**
 * Shared authoritative execution-source + region resolver for monitors, research projects, and tasks.
 * Never silently labels Cloud execution as a country's Android node; Cloud runs record region 'Cloud'.
 */
export const resolveExecutionRegionAndSource = async ({
  targetRegion,
  executionMode = 'auto',
  serviceType = null,
} = {}) => {
  const normalizedMode = ['auto', 'cloud', 'node'].includes(String(executionMode || 'auto').trim().toLowerCase())
    ? String(executionMode || 'auto').trim().toLowerCase()
    : 'auto';
  const rawRegion = String(targetRegion || '').trim();
  const wantsCloudExplicit = rawRegion.toLowerCase() === 'cloud';
  const isBrowserService = serviceType === 'BROWSER_PAGE_INSPECT';
  const cloudOperational = Boolean(config.hybrid?.cloudExecutionEnabled) &&
    (!isBrowserService || Boolean(config.hybrid?.serverBrowserEnabled));

  if (normalizedMode === 'cloud' || wantsCloudExplicit) {
    if (!cloudOperational) {
      throw Object.assign(
        new Error(isBrowserService
          ? 'Cloud execution is unavailable for Browser Page Inspection because SERVER_BROWSER_ENABLED is false.'
          : 'Cloud execution is disabled on this deployment.'),
        { status: 400, code: 'CLOUD_EXECUTION_UNAVAILABLE' }
      );
    }
    return {
      targetRegion: 'Cloud',
      executionSource: EXECUTION_MODES.CLOUD,
      executionMode: normalizedMode === 'cloud' ? 'cloud' : 'auto',
    };
  }

  let countryName = '';
  if (rawRegion) {
    const country = resolveSupportedCountry(rawRegion);
    if (!country) {
      throw Object.assign(new Error('Target region is not supported'), {
        status: 400,
        code: 'UNSUPPORTED_REGION',
      });
    }
    countryName = country.countryName;
  }

  if (normalizedMode === 'node') {
    if (!countryName) {
      throw Object.assign(new Error('Target region is required for node execution'), {
        status: 400,
        code: 'MISSING_TARGET_REGION',
      });
    }
    await ensureRegionAvailable(countryName);
    return {
      targetRegion: countryName,
      executionSource: EXECUTION_MODES.NODE,
      executionMode: 'node',
    };
  }

  // Automatic mode: use eligible node if online in target country, else route cleanly to Cloud if operational
  if (countryName) {
    const [avail] = await getRegionAvailability([countryName]);
    if (avail?.available && Number(avail.eligibleNodes) > 0) {
      return {
        targetRegion: countryName,
        executionSource: EXECUTION_MODES.NODE,
        executionMode: 'auto',
      };
    }
    if (cloudOperational) {
      return {
        targetRegion: 'Cloud',
        executionSource: EXECUTION_MODES.CLOUD,
        executionMode: 'auto',
      };
    }
    await ensureRegionAvailable(countryName);
  }

  if (cloudOperational) {
    return {
      targetRegion: 'Cloud',
      executionSource: EXECUTION_MODES.CLOUD,
      executionMode: 'auto',
    };
  }

  throw Object.assign(
    new Error('No eligible participant nodes are currently available and Cloud execution is disabled.'),
    { status: 400, code: 'REGION_UNAVAILABLE' }
  );
};

/**
 * Non-throwing run-time resolution for scheduled monitors & research tasks.
 */
export const resolveScheduledTaskExecution = async ({
  targetRegion,
  executionMode = 'auto',
  serviceType = null,
} = {}) => {
  const mode = ['auto', 'cloud', 'node'].includes(String(executionMode || 'auto').trim().toLowerCase())
    ? String(executionMode || 'auto').trim().toLowerCase()
    : 'auto';
  const rawRegion = String(targetRegion || '').trim() || 'Cloud';
  const isBrowserService = serviceType === 'BROWSER_PAGE_INSPECT';
  const cloudOperational = Boolean(config.hybrid?.cloudExecutionEnabled) &&
    (!isBrowserService || Boolean(config.hybrid?.serverBrowserEnabled));

  if (mode === 'cloud' || rawRegion.toLowerCase() === 'cloud') {
    if (cloudOperational) {
      return { executionSource: EXECUTION_MODES.CLOUD, targetRegion: 'Cloud' };
    }
    return { executionSource: EXECUTION_MODES.NODE, targetRegion: rawRegion };
  }
  if (mode === 'node') {
    return { executionSource: EXECUTION_MODES.NODE, targetRegion: rawRegion };
  }

  try {
    const [avail] = await getRegionAvailability([rawRegion]);
    if (avail?.available && Number(avail.eligibleNodes) > 0) {
      return { executionSource: EXECUTION_MODES.NODE, targetRegion: avail.countryName || rawRegion };
    }
  } catch {
    // Fall through cleanly
  }
  if (cloudOperational) {
    return { executionSource: EXECUTION_MODES.CLOUD, targetRegion: 'Cloud' };
  }
  return { executionSource: EXECUTION_MODES.NODE, targetRegion: rawRegion };
};

/**
 * Persists a non-node (cloud or external) outcome inside a transaction:
 * - Stores TaskResult with nodeId: null and nodeUserId: null (ZERO participant credits created).
 * - Updates TestingTask status ('settled' on success, 'failed' on error).
 * - Refunds reserved client credits when execution fails.
 */
export const persistNonNodeTaskOutcome = async (task, outcome) => {
  const source = outcome?.executionSource || task?.executionSource || EXECUTION_MODES.CLOUD;
  if (source === EXECUTION_MODES.NODE) {
    throw new Error('persistNonNodeTaskOutcome must never be used for node executions');
  }

  const completed = Boolean(outcome?.success);
  const statusCode = Number.isInteger(outcome?.statusCode) ? outcome.statusCode : (completed ? 200 : 0);
  const latencyMs = typeof outcome?.latencyMs === 'number' && Number.isFinite(outcome.latencyMs) ? outcome.latencyMs : null;
  const provenance = source === EXECUTION_MODES.EXTERNAL ? 'external_provider' : 'cloud_executor';
  const summaryMessage = completed
    ? `Completed via ${outcome?.providerIdentity || source} (HTTP ${statusCode || 'OK'})`
    : (outcome?.error || `${source} execution failed`);

  const persisted = await runTransaction(async (session) => {
    const freshTask = await TestingTask.findById(task._id).session(session);
    if (!freshTask) return { duplicate: true, task: null, result: null };
    if (['settled', 'completed', 'failed', 'cancelled'].includes(freshTask.status)) {
      const existingResult = await TaskResult.findOne({ taskId: freshTask._id }).session(session);
      return { duplicate: true, task: freshTask, result: existingResult };
    }

    const [createdResult] = await TaskResult.create([{
      taskId: freshTask._id,
      nodeId: null,
      nodeUserId: null,
      clientId: freshTask.clientId,
      executionSource: source,
      providerIdentity: outcome?.providerIdentity || (source === EXECUTION_MODES.CLOUD ? 'netshare-cloud' : 'external'),
      providerMetadata: outcome?.providerMetadata || null,
      serviceType: freshTask.serviceType,
      targetUrl: freshTask.targetUrl,
      success: completed,
      successRate: outcome?.successRate ?? (completed ? 100 : 0),
      latencyMs,
      packetLoss: null,
      bandwidthUsedMB: Number(outcome?.bandwidthUsedMB || 0),
      statusCode,
      provenance,
      resultData: outcome?.resultData || {},
      targetRegion: freshTask.targetRegion,
      observedExitCountry: outcome?.observedExitCountry || (source === EXECUTION_MODES.CLOUD ? 'Cloud' : 'External'),
      observedExitCountryCode: outcome?.observedExitCountryCode || (source === EXECUTION_MODES.CLOUD ? 'CLOUD' : 'EXT'),
      observedConnectionClass: outcome?.observedConnectionClass || source,
      ...(outcome?.publicFetch ? { publicFetch: outcome.publicFetch } : {}),
      ...(outcome?.sslCheck ? { sslCheck: outcome.sslCheck } : {}),
      ...(outcome?.accessibilityAudit ? { accessibilityAudit: outcome.accessibilityAudit } : {}),
      ...(outcome?.cloudPerformance ? { cloudPerformance: outcome.cloudPerformance } : {}),
      completedAt: new Date(),
    }], { session });

    let intelligenceCollection = null;
    let monitorAlert = null;
    if (freshTask.regionalUptimeRunId) {
      if (completed || (statusCode >= 100 && statusCode <= 599)) {
        const run = await settleRegionalUptimeRun({
          task: freshTask,
          node: null,
          payload: {
            ...outcome,
            statusCode,
            latencyMs,
            observedExitCountry: outcome?.observedExitCountry || (source === EXECUTION_MODES.CLOUD ? 'Cloud' : 'External'),
            observedExitCountryCode: outcome?.observedExitCountryCode || (source === EXECUTION_MODES.CLOUD ? 'CLOUD' : 'EXT'),
            observedConnectionClass: outcome?.observedConnectionClass || source,
          },
          publicFetch: outcome?.publicFetch || null,
          session,
          emitNotifications: false,
        });
        monitorAlert = run?._alertDecision || null;
      } else {
        await failRegionalUptimeRun({ task: freshTask, reason: summaryMessage, session });
      }
    }
    if (freshTask.contentChangeRunId) {
      if (completed && outcome?.publicFetch) {
        await settleContentChangeRun({
          task: freshTask,
          node: null,
          payload: {
            ...outcome,
            statusCode: outcome.publicFetch.httpStatus,
            latencyMs: outcome.publicFetch.totalTimeMs,
            resultData: {
              ...(outcome?.resultData || {}),
              content: outcome.publicFetch.content,
              contentType: outcome.publicFetch.contentType,
              responseSizeBytes: outcome.publicFetch.responseSizeBytes,
              error: outcome.publicFetch.error,
              observedExitCountry: outcome?.observedExitCountry || 'Cloud',
              observedExitCountryCode: outcome?.observedExitCountryCode || 'CLOUD',
              observedConnectionClass: outcome?.observedConnectionClass || source,
            },
          },
          session,
          emitNotifications: false,
        });
      } else {
        await failContentChangeRun({ task: freshTask, reason: summaryMessage, session });
      }
    }
    if (freshTask.ecommerceObservationId) {
      if (completed && outcome?.publicFetch) {
        await settleEcommerceObservation({
          task: freshTask,
          node: null,
          publicFetch: outcome.publicFetch,
          session,
          emitNotifications: false,
        });
      } else {
        await failEcommerceObservation({ task: freshTask, reason: summaryMessage, session, emitNotifications: false });
      }
    }
    if (freshTask.sslCertificateRunId) {
      if (outcome?.sslCheck?.fingerprintSha256) {
        const run = await settleSslCertificateRun({
          task: freshTask,
          node: null,
          sslCheck: outcome.sslCheck,
          session,
          emitNotifications: false,
        });
        monitorAlert = run?._alertDecision || null;
      } else {
        await failSslCertificateRun({ task: freshTask, reason: summaryMessage, session });
      }
    }
    if (freshTask.intelligenceProjectId) {
      if (completed) {
        intelligenceCollection = await settleIntelligenceTaskTransaction({
          task: freshTask,
          taskWorkCompleted: true,
          session,
        });
      } else {
        await failIntelligenceTaskTransaction({ task: freshTask, reason: summaryMessage, session });
      }
    }

    if (!completed) {
      await refundFailedTaskCredits(freshTask, {
        reason: summaryMessage,
        session,
      });
    }

    freshTask.status = completed ? 'settled' : 'failed';
    freshTask.settlementStatus = completed ? 'settled' : 'refunded';
    freshTask.resultSummary = {
      successRate: createdResult.successRate,
      averageResponseTimeMs: latencyMs ?? 0,
      bandwidthConsumedMB: createdResult.bandwidthUsedMB,
      message: summaryMessage,
    };
    await freshTask.save({ session });

    return { duplicate: false, task: freshTask, result: createdResult, intelligenceCollection, monitorAlert };
  });

  if (!persisted.duplicate && persisted.task) {
    if (persisted.intelligenceCollection) {
      const hook = persisted.intelligenceCollection.frontierItemId
        ? finalizeSettledIntelligenceDocument({
            taskId: persisted.task._id,
            projectId: persisted.intelligenceCollection.projectId,
            frontierItemId: persisted.intelligenceCollection.frontierItemId,
            taskWorkCompleted: completed,
          })
        : finalizeSettledProjectServiceTask({
            taskId: persisted.task._id,
            projectId: persisted.intelligenceCollection.projectId,
            taskWorkCompleted: completed,
          });
      await hook.catch(() => {});
    }
    emitUserEvent(persisted.task.clientId, 'task:status', {
      taskId: String(persisted.task._id),
      status: persisted.task.status,
      serviceType: persisted.task.serviceType,
      executionSource: source,
    });
    // Without this an open monitor page never learns that a cloud check has finished.
    emitMonitorUpdated(persisted.task);
    if (!completed) {
      emitUserEvent(persisted.task.clientId, 'wallet:updated', { reason: 'task_refunded' });
    }
    if (persisted.monitorAlert?.shouldAlert) {
      const { shouldAlert, ...event } = persisted.monitorAlert;
      notifyAndPush({ userId: persisted.task.clientId, ...event }).catch(() => {});
    }
    if (!persisted.task.uptimeAlarmId) notifyAndPush({
      userId: persisted.task.clientId,
      eventKey: `task:${persisted.task._id}:${persisted.task.status}`,
      type: 'task_status',
      title: completed ? 'Task Completed' : 'Task Failed',
      relatedType: 'task',
      relatedId: persisted.task._id,
      skipEmail: true,
      message: summaryMessage,
    }).catch(() => {});
  }

  return persisted;
};

/**
 * Executes a single cloud or external task and persists its result without assigning any Android node.
 * Preserves isolation: `'node'` tasks MUST NEVER silently fall back to `'cloud'`.
 */
export const executeNonNodeTask = async (
  task,
  { allowLocalTestTarget = false, fetchFn = globalThis.fetch, cloudPerformanceOptions = undefined } = {}
) => {
  const source = normalizeExecutionSource(task?.executionSource);
  if (source === EXECUTION_MODES.NODE) {
    throw new Error('Node execution source cannot be substituted by cloud/external executor');
  }

  let outcome;
  try {
    if (source === EXECUTION_MODES.CLOUD) {
      outcome = await executeCloudTask({ task, allowLocalTestTarget, cloudPerformanceOptions });
    } else if (source === EXECUTION_MODES.EXTERNAL) {
      const provider = task?.externalProvider || EXTERNAL_PROVIDERS.GLOBALPING;
      outcome = await executeExternalProviderTask({ provider, task, fetchFn });
    } else {
      outcome = {
        success: false,
        statusCode: 0,
        latencyMs: null,
        executionSource: source,
        providerIdentity: 'unified-dispatcher',
        error: `Unsupported single non-node executionSource '${source}'`,
        resultData: { error: `Unsupported single non-node executionSource '${source}'` },
      };
    }
  } catch (err) {
    outcome = {
      success: false,
      statusCode: 0,
      latencyMs: null,
      executionSource: source,
      providerIdentity: source === EXECUTION_MODES.EXTERNAL ? (task?.externalProvider || 'external') : 'netshare-cloud',
      error: err.message,
      resultData: { error: err.message, errorCode: err.code || 'EXECUTION_ERROR' },
    };
  }

  return persistNonNodeTaskOutcome(task, outcome);
};

/**
 * Unified dispatch entry point used by controllers and queue workers.
 * Routes node tasks through the existing participant queue, and cloud/external tasks cleanly
 * through non-node executors while preserving executionGroupId linkage for hybrid runs.
 */
export const dispatchTaskBySource = async (task, { enqueueOnly = true } = {}) => {
  const source = normalizeExecutionSource(task?.executionSource);
  if (source === EXECUTION_MODES.NODE) {
    return enqueueTask(task);
  }
  if (enqueueOnly) {
    // Cloud/External tasks can also execute via the resilient task worker queue or inline fallback
    return enqueueTask(task);
  }
  return executeNonNodeTask(task);
};

export default {
  EXECUTION_MODES,
  VALID_EXECUTION_MODES,
  getExecutionArchitectureCapabilities,
  normalizeExecutionSource,
  persistNonNodeTaskOutcome,
  executeNonNodeTask,
  dispatchTaskBySource,
};
