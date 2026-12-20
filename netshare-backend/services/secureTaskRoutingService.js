/**
 * secureTaskRoutingService.js
 *
 * Real Controlled Task Routing Coordinator (Phase 2D).
 * Implements the end-to-end secure path:
 *   TestingTask → RoutingSession → WebRTC DataChannel → Node VpnService TUN → Settlement
 *
 * Key guarantees:
 * 1. Strict task authorization: only authorized host, port, method are dispatched.
 * 2. Independent node & backend SSRF filtering (blocks 127.0.0.1, RFC1918, metadata, unsafe redirects).
 * 3. Atomic, idempotent credit settlement and TaskResult persistence (exactly once).
 * 4. Safe timeout, disconnect, and failure teardown (RoutingSession + WebRTC peer resources).
 * 5. Zero simulated / fake VPN channels.
 */

import { URL } from 'url';
import { assertPageLoadDispatchable, buildPageLoadRequest, isPageLoadTask } from './pageLoadService.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import NodeDevice from '../models/NodeDevice.js';
import { trafficPolicyFor } from './trafficPolicyService.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import { notifyAndPush, emitUserEvent, emitNodeAvailabilityUpdate } from './notificationService.js';
import {
  createRoutingSession,
  transitionRoutingSession,
  failRoutingSession,
  authorizeSignalingEvent,
} from './routingSessionService.js';
import {
  createPeer,
  createOffer,
  setRemoteAnswer,
  addRemoteIceCandidate,
  sendMessage,
  closePeer,
  getPeerCandidatePair,
} from './webrtcPeerService.js';
import { issueSessionIceServers, recordObservedCandidatePair } from './webrtcTurnService.js';
import {
  validateTarget,
  validateTaskExecutionTarget,
  validateRedirect,
} from './targetValidationService.js';
import { calculateReward } from './rewardService.js';
import { addCredits, refundFailedTaskCredits } from './walletService.js';
import logger from '../lib/logger.js';
import config from '../config/env.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { cleanupScreenshotArtifactsForTask } from './screenshotArtifactService.js';
import { settleTaskResult } from './taskSettlementService.js';
import { releaseUnstartedAssignment } from './allocationClaimService.js';
import { enqueueTask, getRedisRuntimeSettings } from './taskQueueService.js';
import { failRegionalUptimeRun } from './regionalUptimeMonitorService.js';
import { failEcommerceObservation } from './ecommerceMonitorService.js';
import { failContentChangeRun } from './contentChangeMonitorService.js';
import { PUBLIC_DATA_FETCH, buildPublicDataFetchRequest, validatePublicDataFetchTarget } from './publicDataFetchService.js';
import {
  BROWSER_PAGE_INSPECT, buildBrowserPageInspectRequest,
  isBrowserPageInspectAvailable, validateBrowserPageInspectTarget,
} from './browserPageInspectService.js';
import { failSslCertificateRun } from './sslCertificateMonitorService.js';
import { SSL_CERTIFICATE_CHECK, buildSslCheckRequest, validateSslCheckTarget } from './sslCheckService.js';
import {
  INTELLIGENCE_DOCUMENT_FETCH,
  buildIntelligenceDocumentFetchRequest,
  validateIntelligenceDocumentTarget,
} from './intelligenceDocumentFetchService.js';
import { failIntelligenceTaskTransaction, handleIntelligenceRouteFailurePostCommit } from './intelligenceCollectionService.js';

// Global settlement lock / set to prevent race conditions during duplicate settlement calls
const androidRouteContexts = new Map();
const inFlightRouteTerminations = new Map();

const terminateAndroidRouteOnce = async (routingSessionId, {
  reason = 'webrtc_failure',
  detail = '',
  errorCode = null,
  errorMessage = '',
  notifyNode = true,
} = {}) => {
  const key = routingSessionId ? String(routingSessionId) : '';
  if (key && inFlightRouteTerminations.has(key)) {
    return inFlightRouteTerminations.get(key);
  }

  const context = key ? androidRouteContexts.get(key) : null;
  if (context) {
    if (context.completed || context.terminated) {
      return { terminated: false, alreadyTerminal: true };
    }
    if (context.executionTimer) {
      clearTimeout(context.executionTimer);
      context.executionTimer = null;
    }
    context.terminated = true;
    androidRouteContexts.delete(key);
  }

  const run = (async () => {
    let taskId = context?.taskId || null;
    let routeDoc = null;
    if (key) {
      routeDoc = await RoutingSession.findById(key).select('taskId nodeId status').lean();
      if (!taskId && routeDoc?.taskId) {
        taskId = routeDoc.taskId.toString();
      }
      if (routeDoc?.status === 'completed') {
        closePeer(key, 'already_completed');
        return { terminated: false, alreadyCompleted: true };
      }
    }

    let taskDoc = null;
    if (taskId) {
      taskDoc = await TestingTask.findById(taskId)
        .select('status expiresAt recoveryAttempts maxRecoveryAttempts intelligenceProjectId')
        .lean();
      if (taskDoc && ['completed', 'settled'].includes(taskDoc.status)) {
        if (key) closePeer(key, 'already_settled');
        return { terminated: false, alreadyCompleted: true };
      }
    }

    const RECOVERABLE_CLOSE_REASONS = new Set([
      'node_disconnected',
      'ice_failed',
      'dc_open_timeout',
      'negotiation_timeout',
    ]);
    const isPreExecution =
      routeDoc &&
      ['created', 'negotiating'].includes(routeDoc.status) &&
      taskDoc?.status === 'assigned' &&
      !taskDoc.intelligenceProjectId &&
      (!taskDoc.expiresAt || new Date(taskDoc.expiresAt) > new Date());
    if (RECOVERABLE_CLOSE_REASONS.has(reason) && isPreExecution && routeDoc.nodeId) {
      const configuredMax = getRedisRuntimeSettings(process.env).maxRecoveryAttempts;
      const cap = Math.min(taskDoc.maxRecoveryAttempts ?? 2, configuredMax);
      if ((taskDoc.recoveryAttempts || 0) < cap) {
        const recoveredTask = await releaseUnstartedAssignment(taskId, routeDoc.nodeId, key, reason, {
          incrementRecovery: true,
          maxRecoveryAttempts: cap,
        });
        if (recoveredTask) {
          closePeer(key, reason);
          await enqueueTask(recoveredTask, { fromRecovery: true, force: true }).catch((err) => {
            logger.warn({ err: err?.message, taskId }, 'Failed to re-enqueue recovered task; background recovery will retry');
          });
          emitUserEvent(recoveredTask.clientId, 'task:status', {
            taskId: String(recoveredTask._id),
            status: 'pending',
            reason: `requeued_${reason}`,
          });
          return { terminated: true, recoveredToPending: true, alreadyCompleted: false };
        }
      }
    }

    if (notifyNode && context?.emitToNode && key) {
      try {
        context.emitToNode('secure_route:error', {
          routingSessionId: key,
          code: errorCode || reason,
          message: errorMessage || detail || reason,
        });
      } catch (_) { }
    }

    await handleTaskFailure(key || null, taskId, reason, detail);
    if (key) {
      await failRoutingSession(key, reason, detail).catch(() => { });
    }
    return { terminated: true, alreadyCompleted: false };
  })().finally(() => {
    if (key) inFlightRouteTerminations.delete(key);
  });

  if (key) inFlightRouteTerminations.set(key, run);
  return run;
};

/**
 * Prepares and validates an authorized task envelope for dispatch.
 * Enforces authorized host, port, method, and SSRF blocks.
 *
 * @param {string} taskId
 * @param {string} clientId
 * @param {string} nodeId
 * @returns {Promise<{ task: object, session: object, authToken: string, taskEnvelope: object }>}
 */
export const prepareAuthorizedTaskSession = async ({ taskId, clientId, nodeId }) => {
  const task = await TestingTask.findById(taskId);
  if (!task) {
    throw Object.assign(new Error(`Task ${taskId} not found`), { code: 'TASK_NOT_FOUND' });
  }

  if (task.clientId.toString() !== clientId.toString()) {
    throw Object.assign(new Error('Task client mismatch'), { code: 'CLIENT_MISMATCH' });
  }

  // 1. Strict target security validation before dispatch
  const validation = await validateTarget(task.targetUrl);
  if (!validation.valid) {
    throw Object.assign(new Error(`Target security validation failed: ${validation.reason}`), {
      code: 'SECURITY_REJECTED',
      reason: validation.reason,
    });
  }

  const parsedUrl = new URL(task.targetUrl);
  const authorizedHost = parsedUrl.hostname.toLowerCase();
  const defaultPort = parsedUrl.protocol === 'https:' ? 443 : 80;
  const authorizedPort = parsedUrl.port ? parseInt(parsedUrl.port, 10) : defaultPort;
  const authorizedMethod = (task.method || 'GET').toUpperCase();
  const allowedMethod = task.serviceType === 'performance_testing'
    ? ['GET', 'HEAD'].includes(authorizedMethod)
    : authorizedMethod === 'GET';
  if (!allowedMethod) {
    throw Object.assign(
      new Error(task.serviceType === 'performance_testing' ? 'Only GET or HEAD requests are supported' : 'Only GET requests are supported'),
      { code: 'UNSUPPORTED_METHOD' }
    );
  }
  if (task.serviceType === PUBLIC_DATA_FETCH) {
    if (!config.publicDataFetchEnabled) throw Object.assign(new Error('Service unavailable'), { code: 'FEATURE_DISABLED' });
    await validatePublicDataFetchTarget(task.targetUrl);
    if (task.executionLimit !== 1) throw Object.assign(new Error('Public fetch requires one execution'), { code: 'INVALID_TASK' });
  } else if (task.serviceType === BROWSER_PAGE_INSPECT) {
    if (!isBrowserPageInspectAvailable(config.browserPageInspectEnabled)) {
      throw Object.assign(new Error('Service unavailable'), { code: 'FEATURE_DISABLED' });
    }
    await validateBrowserPageInspectTarget(task.targetUrl);
    if (task.executionLimit !== 1) throw Object.assign(new Error('Browser inspection requires one execution'), { code: 'INVALID_TASK' });
  } else if (task.serviceType === SSL_CERTIFICATE_CHECK) {
    if (config.sslCertificateMonitorEnabled !== true) {
      throw Object.assign(new Error('Service unavailable'), { code: 'FEATURE_DISABLED' });
    }
    await validateSslCheckTarget(task.targetUrl);
    if (task.executionLimit !== 1) throw Object.assign(new Error('SSL certificate check requires one execution'), { code: 'INVALID_TASK' });
  } else if (task.serviceType === INTELLIGENCE_DOCUMENT_FETCH) {
    if (config.intelligenceEnabled !== true) {
      throw Object.assign(new Error('Service unavailable'), { code: 'FEATURE_DISABLED' });
    }
    await validateIntelligenceDocumentTarget(task.targetUrl);
    if (task.executionLimit !== 1) throw Object.assign(new Error('Intelligence document fetch requires one execution'), { code: 'INVALID_TASK' });
  } else if (isPageLoadTask(task)) {
    assertPageLoadDispatchable(task);
  } else if (!['accessibility_testing', 'performance_testing', 'localization_testing'].includes(task.serviceType)) {
    throw Object.assign(new Error(`Unsupported test behavior: ${task.serviceType}`), { code: 'UNSUPPORTED_SERVICE' });
  }

  // 2. Create or bind RoutingSession
  const { session, authToken } = await createRoutingSession({
    taskId: task._id,
    nodeId,
    clientId,
  });

  const perRequestTimeoutMs = Math.min(30000, Math.max(1000, Number(task.timeoutMs || 25000)));
  const repeatIntervalMs = task.serviceType === 'performance_testing'
    ? Math.min(10000, Math.max(0, Number(task.repeatIntervalMs || 0)))
    : 0;
  const execCount = Math.max(1, Number(task.executionLimit || 1));
  const envelopeTimeoutMs = task.serviceType === 'performance_testing' && execCount > 1
    ? Math.min(120000, Math.max(perRequestTimeoutMs, execCount * perRequestTimeoutMs + (execCount - 1) * repeatIntervalMs))
    : perRequestTimeoutMs;

  // 3. Build immutable task authorization envelope
  const taskEnvelope = {
    trafficPolicy: trafficPolicyFor(await NodeDevice.findById(nodeId)),
    taskId: task._id.toString(),
    routingSessionId: session._id.toString(),
    targetUrl: task.targetUrl,
    authorizedHost,
    authorizedPort,
    authorizedMethod,
    serviceType: task.serviceType || 'performance_testing',
    targetRegion: task.targetRegion,
    executionLimit: execCount,
    timeoutMs: envelopeTimeoutMs,
    ...(repeatIntervalMs > 0 ? { repeatIntervalMs } : {}),
    issuedAt: new Date().toISOString(),
    ...(task.serviceType === PUBLIC_DATA_FETCH ? { publicDataFetch: buildPublicDataFetchRequest(task, session) } : {}),
    ...(task.serviceType === BROWSER_PAGE_INSPECT ? { browserPageInspect: buildBrowserPageInspectRequest(task, session) } : {}),
    ...(task.serviceType === SSL_CERTIFICATE_CHECK ? { sslCheck: buildSslCheckRequest(task, session) } : {}),
    ...(task.serviceType === INTELLIGENCE_DOCUMENT_FETCH ? { intelligenceDocumentFetch: buildIntelligenceDocumentFetchRequest(task, session) } : {}),
    ...(isPageLoadTask(task) ? { pageLoad: buildPageLoadRequest(task) } : {}),
  };

  return { task, session, authToken, taskEnvelope };
};

/**
 * Dispatches an authorized task over an active WebRTC DataChannel.
 *
 * @param {string} routingSessionId
 * @param {object} taskEnvelope
 * @returns {Promise<{ success: boolean, msgId: string }>}
 */
export const dispatchTaskOverDataChannel = async (routingSessionId, taskEnvelope) => {
  const msgId = await sendMessage(routingSessionId, 'task_request', taskEnvelope);
  logger.info({ routingSessionId, taskId: taskEnvelope.taskId, msgId }, 'Task dispatched over WebRTC DataChannel');
  return { success: true, msgId };
};

/**
 * Starts the production Android execution path. Socket.IO is used only as the
 * authenticated signaling carrier; task data and results are DataChannel-only.
 */
export const startAndroidSecureRouting = async ({ taskId, clientId, nodeId, emitToNode }) => {
  const prepared = await prepareAuthorizedTaskSession({ taskId, clientId, nodeId });
  const routingSessionId = prepared.session._id.toString();

  const context = {
    taskId: prepared.task._id.toString(),
    nodeId: nodeId.toString(),
    taskEnvelope: prepared.taskEnvelope,
    authToken: prepared.authToken,
    emitToNode,
    completed: false,
    terminated: false,
    executionTimer: null,
  };
  androidRouteContexts.set(routingSessionId, context);

  const executionDeadlineMs = Number(prepared.taskEnvelope?.timeoutMs || 25000) + 25000;
  context.executionTimer = setTimeout(() => {
    terminateAndroidRouteOnce(routingSessionId, {
      reason: 'execution_timeout',
      detail: 'Task execution exceeded deadline before completion',
      errorCode: 'EXECUTION_TIMEOUT',
      errorMessage: 'Task execution timed out before result delivery',
    }).catch(() => { });
  }, executionDeadlineMs);
  if (typeof context.executionTimer.unref === 'function') {
    context.executionTimer.unref();
  }

  try {
    let issuedIce = null;
    try {
      issuedIce = await issueSessionIceServers({
        sessionId: routingSessionId,
        nodeId: nodeId.toString(),
      });
    } catch (iceErr) {
      logger.warn({ routingSessionId, err: iceErr.message }, 'Falling back to static ICE config after TURN issuance failure');
    }

    createPeer(routingSessionId, {
      onIceCandidate: ({ candidate, mid }) => {
        if (context.completed || context.terminated) return;
        emitToNode('secure_route:ice_candidate', {
          routingSessionId,
          candidate,
          mid,
        });
      },
      onOpen: async () => {
        if (context.completed || context.terminated) return;
        const selectedPair = getPeerCandidatePair(routingSessionId);
        if (selectedPair) {
          recordObservedCandidatePair(selectedPair);
        }
        try {
          const claimed = await TestingTask.findOneAndUpdate(
            { _id: context.taskId, assignedNodeId: nodeId, status: 'assigned' },
            { status: 'running' }
          );
          if (!claimed) {
            await abortAndroidSecureRouting(routingSessionId, 'task_no_longer_assigned');
            return;
          }
          await TaskSession.findOneAndUpdate(
            { taskId: context.taskId },
            {
              status: 'running',
              $push: { logs: { message: 'Android WebRTC DataChannel opened; secure task dispatched.' } },
            }
          );
          await dispatchTaskOverDataChannel(routingSessionId, context.taskEnvelope);
          notifyAndPush({
            userId: claimed.clientId,
            eventKey: `task:${claimed._id}:running`,
            type: 'task_status',
            title: 'Task Started',
            relatedType: 'task',
            relatedId: claimed._id,
            message: `Task execution started over secure node tunnel (${claimed.serviceType}).`,
          }).catch(() => { });
          emitUserEvent(claimed.clientId, 'task:status', {
            taskId: String(claimed._id),
            status: 'running',
            routingSessionId: String(routingSessionId),
          });
        } catch (error) {
          await terminateAndroidRouteOnce(routingSessionId, {
            reason: 'datachannel_dispatch_failed',
            detail: error.message,
            errorCode: 'DATACHANNEL_DISPATCH_FAILED',
            errorMessage: error.message,
          });
        }
      },
      onMessage: async ({ msg }) => {
        if (msg.type !== 'task_result' || context.completed || context.terminated) return;
        try {
          // Receipt acknowledgement is sent before settlement closes the peer.
          await sendMessage(routingSessionId, 'ack', { receivedMsgId: msg.msgId });
          const outcome = await settleTaskResult(routingSessionId, msg.payload);
          if (context.executionTimer) {
            clearTimeout(context.executionTimer);
            context.executionTimer = null;
          }
          context.completed = true;
          androidRouteContexts.delete(routingSessionId);
          emitToNode('secure_route:settled', {
            routingSessionId,
            taskId: context.taskId,
            settled: outcome.settled,
          });
        } catch (error) {
          await terminateAndroidRouteOnce(routingSessionId, {
            reason: 'task_result_rejected',
            detail: error.message,
            errorCode: error.code || 'SETTLEMENT_FAILED',
            errorMessage: error.message,
          });
        }
      },
      onError: async (error) => {
        await terminateAndroidRouteOnce(routingSessionId, {
          reason: error.code || 'webrtc_failure',
          detail: error.message || '',
          errorCode: error.code || 'WEBRTC_FAILURE',
          errorMessage: error.message || 'WebRTC connection failed',
        });
      },
      onClose: async () => {
        await terminateAndroidRouteOnce(routingSessionId, {
          reason: 'datachannel_closed',
          detail: 'DataChannel closed before task completion',
          errorCode: 'DATACHANNEL_CLOSED',
          errorMessage: 'DataChannel closed before task completion',
        });
      },
    }, issuedIce ? { backendNativeIceServers: issuedIce.backendNativeIceServers } : {});

    await transitionRoutingSession(routingSessionId, 'negotiating', {
      reason: 'Backend offer created for Android secure node',
      rotate: false,
    });
    const sdp = await createOffer(routingSessionId);
    emitToNode('secure_route:offer', {
      routingSessionId,
      authToken: prepared.authToken,
      sdp,
      iceServers: issuedIce?.iceServers || config.webrtc.iceServers,
      ...(issuedIce?.iceTransportPolicy === 'relay' ? { iceTransportPolicy: 'relay' } : {}),
    });

    return { ...prepared, routingSessionId };
  } catch (error) {
    if (context.executionTimer) {
      clearTimeout(context.executionTimer);
      context.executionTimer = null;
    }
    androidRouteContexts.delete(routingSessionId);
    closePeer(routingSessionId, 'android_route_start_failed');
    await handleTaskFailure(routingSessionId, context.taskId, 'webrtc_start_failed', error.message);
    throw error;
  }
};

export const acceptAndroidSecureAnswer = async ({ routingSessionId, authToken, sdp, nodeId }) => {
  const context = androidRouteContexts.get(routingSessionId);
  if (!context) throw Object.assign(new Error('Android route context not found'), { code: 'ROUTE_NOT_FOUND' });
  await authorizeSignalingEvent(routingSessionId, authToken, { nodeId });
  await setRemoteAnswer(routingSessionId, sdp);
  const session = await RoutingSession.findById(routingSessionId);
  if (session?.status === 'negotiating') {
    await transitionRoutingSession(routingSessionId, 'active', {
      reason: 'Android SDP answer applied',
      rotate: false,
    });
  }
};

export const acceptAndroidSecureIceCandidate = async ({
  routingSessionId,
  authToken,
  candidate,
  mid,
  nodeId,
}) => {
  if (!androidRouteContexts.has(routingSessionId)) {
    throw Object.assign(new Error('Android route context not found'), { code: 'ROUTE_NOT_FOUND' });
  }
  await authorizeSignalingEvent(routingSessionId, authToken, { nodeId });
  return addRemoteIceCandidate(routingSessionId, candidate, mid || '0');
};

export const abortAndroidSecureRouting = async (routingSessionId, reason = 'route_aborted') => {
  const key = String(routingSessionId || '');
  const context = androidRouteContexts.get(key);
  if (!context) return false;
  if (context.executionTimer) {
    clearTimeout(context.executionTimer);
    context.executionTimer = null;
  }
  context.terminated = true;
  androidRouteContexts.delete(key);
  if (context.emitToNode) {
    try {
      context.emitToNode('secure_route:error', {
        routingSessionId: key,
        code: reason,
        message: 'Secure Android route closed before completion',
      });
    } catch (_) { }
  }
  closePeer(key, reason);
  try {
    await failRoutingSession(key, reason, 'Secure Android route closed before completion');
  } catch (_) { }
  return true;
};

export const handleSecureRouteClose = async ({
  routingSessionId,
  closeReason = 'node_disconnected',
  detail = '',
} = {}) => {
  if (!routingSessionId) return { terminated: false, alreadyCompleted: false };
  return terminateAndroidRouteOnce(String(routingSessionId), {
    reason: closeReason,
    detail,
    errorCode: closeReason,
    errorMessage: detail || closeReason,
    notifyNode: true,
  });
};

export const abortAndroidRoutesForNode = async (nodeId, reason = 'node_disconnected') => {
  const abortedSessionIds = new Set();
  const matches = [...androidRouteContexts.entries()]
    .filter(([, context]) => context.nodeId === nodeId.toString());
  for (const [routingSessionId, context] of matches) {
    abortedSessionIds.add(routingSessionId.toString());
    await terminateAndroidRouteOnce(routingSessionId, {
      reason,
      detail: 'Node disconnected during active secure route',
      errorCode: reason,
      errorMessage: 'Node disconnected during active secure route',
      notifyNode: false,
    });
  }
  const dbRoutes = await RoutingSession.find({
    nodeId,
    status: { $in: ['created', 'negotiating', 'active', 'recovering'] },
  });
  for (const dbRoute of dbRoutes) {
    const id = dbRoute._id.toString();
    if (!abortedSessionIds.has(id)) {
      await terminateAndroidRouteOnce(id, {
        reason,
        detail: 'Node disconnected during active secure route',
        errorCode: reason,
        errorMessage: 'Node disconnected during active secure route',
        notifyNode: false,
      });
    }
  }
  return matches.length + dbRoutes.length;
};

/**
 * Handles incoming task_result message received via WebRTC DataChannel or signaling.
 * Enforces EXACTLY-ONCE settlement and TaskResult persistence.
 *
 * @param {string} routingSessionId
 * @param {object} resultPayload
 * @returns {Promise<{ taskResult: object, settled: boolean }>}
 */
export { settleTaskResult } from './taskSettlementService.js';

const normalizeRouteCloseReason = (reason) => {
  if ([
    'node_disconnected',
    'client_disconnected',
    'ice_failed',
    'dc_open_timeout',
    'idle_timeout',
    'negotiation_timeout',
    'session_timeout',
    'task_failed',
  ].includes(reason)) {
    return reason;
  }
  if (reason === 'ICE_TIMEOUT') return 'negotiation_timeout';
  if (reason === 'ICE_FAILED') return 'ice_failed';
  if (reason === 'DC_OPEN_TIMEOUT') return 'dc_open_timeout';
  if (reason === 'IDLE_TIMEOUT') return 'idle_timeout';
  return 'task_failed';
};

/**
 * Handles task failure cleanly, ensuring resources are freed and status is recorded.
 *
 * @param {string} routingSessionId
 * @param {string} taskId
 * @param {string} reason
 * @param {string} [detail]
 */
export const handleTaskFailure = async (routingSessionId, taskId, reason, detail = '', options = {}) => {
  const suppressNotifications = Boolean(options?.suppressNotifications);
  let taskWasFailed = false;
  let failedTaskMeta = null;
  let failedNodeMeta = null;
  try {
    await runTransaction(async transaction => {
      const task = taskId ? await TestingTask.findById(taskId).session(transaction) : null;
      const route = routingSessionId ? await RoutingSession.findById(routingSessionId).session(transaction) : null;
      // Terminal states are immutable; late failure/duplicate events do not
      // release another task's capacity or overwrite a successful settlement.
      const allowPendingTimeout =
        task?.status === 'pending' &&
        ['pending_allocation_timeout', 'cloud_execution_timeout'].includes(reason) &&
        !route &&
        !task.assignedNodeId;
      if (!task || (!['assigned', 'running'].includes(task.status) && !allowPendingTimeout)) return;
      if (route && (String(route.taskId) !== String(task._id) ||
        String(route.nodeId) !== String(task.assignedNodeId))) return;
      task.status = 'failed';
      taskWasFailed = true;
      failedTaskMeta = {
        taskId: String(task._id),
        clientId: String(task.clientId),
        serviceType: task.serviceType,
        estimatedCost: task.estimatedCost || 0,
        isMonitor: Boolean(task.regionalUptimeRunId || task.contentChangeRunId || task.ecommerceObservationId || task.sslCertificateRunId),
        regionalUptimeMonitorId: task.regionalUptimeMonitorId ? String(task.regionalUptimeMonitorId) : null,
        contentChangeMonitorId: task.contentChangeMonitorId ? String(task.contentChangeMonitorId) : null,
        ecommerceMonitorId: task.ecommerceMonitorId ? String(task.ecommerceMonitorId) : null,
        sslCertificateMonitorId: task.sslCertificateMonitorId ? String(task.sslCertificateMonitorId) : null,
        intelligenceProjectId: task.intelligenceProjectId ? String(task.intelligenceProjectId) : null,
      };
      task.resultSummary = { message: `Task failed: ${reason}. ${detail}` };
      await task.save({ session: transaction });
      if (task.regionalUptimeRunId) {
        await failRegionalUptimeRun({ task, reason: `${reason}. ${detail}`.trim(), session: transaction, emitNotifications: !suppressNotifications });
      }
      if (task.ecommerceObservationId) {
        await failEcommerceObservation({ task, reason: `${reason}. ${detail}`.trim(), session: transaction, emitNotifications: !suppressNotifications });
      }
      if (task.contentChangeRunId) {
        await failContentChangeRun({ task, reason: `${reason}. ${detail}`.trim(), session: transaction, emitNotifications: !suppressNotifications });
      }
      if (task.sslCertificateRunId) {
        await failSslCertificateRun({ task, reason: `${reason}. ${detail}`.trim(), session: transaction, emitNotifications: !suppressNotifications });
      }
      if (task.intelligenceProjectId) {
        await failIntelligenceTaskTransaction({ task, reason: `${reason}. ${detail}`.trim(), session: transaction });
      }
      await refundFailedTaskCredits(task, {
        reason: `${reason}. ${detail}`.trim(),
        session: transaction,
      });
      await TaskSession.updateOne({ taskId }, {
        $set: { status: 'failed' },
        $push: { logs: { message: task.resultSummary.message } }
      }, { session: transaction });
      if (route && !['completed', 'failed', 'expired'].includes(route.status)) {
        const previous = route.status;
        route.status = 'failed';
        route.endedAt = new Date();
        route.closeReason = normalizeRouteCloseReason(reason);
        route.failureDetail = reason;
        route.stateHistory.push({ from: previous, to: 'failed', reason, timestamp: new Date() });
        await route.save({ session: transaction });
      }
      const node = task.assignedNodeId
        ? await NodeDevice.findById(task.assignedNodeId).session(transaction)
        : null;
      if (node) {
        node.currentActiveTasks = Math.max(0, node.currentActiveTasks - 1);
        if (['active', 'busy'].includes(node.status)) node.status =
          node.currentActiveTasks >= node.maxConcurrentTasks ? 'busy' : 'active';
        await node.save({ session: transaction });
        failedNodeMeta = {
          _id: String(node._id),
          status: node.status,
          currentActiveTasks: node.currentActiveTasks,
          maxConcurrentTasks: node.maxConcurrentTasks || 1,
        };
      }
    });
  } finally {
    if (taskId && taskWasFailed) {
      await cleanupScreenshotArtifactsForTask(taskId, 'task_failed')
        .catch(error => logger.error({ err: error, taskId }, 'Screenshot artifact cleanup failed after task failure'));
      if (failedTaskMeta) {
        const refundNote = !failedTaskMeta.isMonitor && failedTaskMeta.estimatedCost > 0
          ? ` Refunded ${failedTaskMeta.estimatedCost} credits.`
          : '';
        if (!suppressNotifications) {
          const isBatchChildTask = Boolean(failedTaskMeta.isMonitor || failedTaskMeta.intelligenceProjectId);
          notifyAndPush({
            userId: failedTaskMeta.clientId,
            eventKey: `task:${failedTaskMeta.taskId}:failed`,
            type: 'task_status',
            title: 'Task Failed',
            relatedType: 'task',
            relatedId: failedTaskMeta.taskId,
            skipEmail: isBatchChildTask,
            message: `Task failed (${reason}).${refundNote}`,
          }).catch(() => { });
          if (!failedTaskMeta.isMonitor && failedTaskMeta.estimatedCost > 0) {
            notifyAndPush({
              userId: failedTaskMeta.clientId,
              eventKey: `wallet:refund:${failedTaskMeta.taskId}`,
              type: 'wallet_refund',
              title: 'Task Credits Refunded',
              relatedType: 'wallet',
              relatedId: failedTaskMeta.taskId,
              skipEmail: true,
              message: `Refunded ${failedTaskMeta.estimatedCost} credits for failed task ${failedTaskMeta.taskId}.`,
            }).catch(() => { });
            emitUserEvent(failedTaskMeta.clientId, 'wallet:updated', { reason: 'task_refund' });
          }
        }
        emitUserEvent(failedTaskMeta.clientId, 'task:status', { taskId: failedTaskMeta.taskId, status: 'failed' });
        if (failedNodeMeta) {
          emitNodeAvailabilityUpdate(failedNodeMeta);
        }
        if (failedTaskMeta.regionalUptimeMonitorId) {
          if (!suppressNotifications) {
            notifyAndPush({
              userId: failedTaskMeta.clientId,
              eventKey: `uptime_monitor:${failedTaskMeta.regionalUptimeMonitorId}:outage:${failedTaskMeta.taskId}`,
              type: 'monitor_outage',
              title: 'Uptime Check Failed',
              relatedType: 'uptime_monitor',
              relatedId: failedTaskMeta.regionalUptimeMonitorId,
              message: `Regional uptime probe failed (${reason}).`,
            }).catch(() => { });
          }
          emitUserEvent(failedTaskMeta.clientId, 'monitor:updated', { kind: 'uptime', monitorId: failedTaskMeta.regionalUptimeMonitorId });
        } else if (failedTaskMeta.contentChangeMonitorId) {
          if (!suppressNotifications) {
            notifyAndPush({
              userId: failedTaskMeta.clientId,
              eventKey: `content_monitor:${failedTaskMeta.contentChangeMonitorId}:error:${failedTaskMeta.taskId}`,
              type: 'monitor_error',
              title: 'Content Change Check Failed',
              relatedType: 'content_monitor',
              relatedId: failedTaskMeta.contentChangeMonitorId,
              message: `Scheduled content change check failed (${reason}).`,
            }).catch(() => { });
          }
          emitUserEvent(failedTaskMeta.clientId, 'monitor:updated', { kind: 'content_change', monitorId: failedTaskMeta.contentChangeMonitorId });
        } else if (failedTaskMeta.ecommerceMonitorId) {
          emitUserEvent(failedTaskMeta.clientId, 'monitor:updated', { kind: 'ecommerce', monitorId: failedTaskMeta.ecommerceMonitorId });
        } else if (failedTaskMeta.sslCertificateMonitorId) {
          emitUserEvent(failedTaskMeta.clientId, 'monitor:updated', { kind: 'ssl', monitorId: failedTaskMeta.sslCertificateMonitorId });
        } else if (failedTaskMeta.intelligenceProjectId) {
          await handleIntelligenceRouteFailurePostCommit(failedTaskMeta.intelligenceProjectId).catch(() => { });
          emitUserEvent(failedTaskMeta.clientId, 'intelligence:updated', { projectId: failedTaskMeta.intelligenceProjectId });
        }
      }
    }
    if (routingSessionId) closePeer(String(routingSessionId), `task_failure: ${reason}`);
  }
};

export default {
  prepareAuthorizedTaskSession,
  dispatchTaskOverDataChannel,
  startAndroidSecureRouting,
  acceptAndroidSecureAnswer,
  acceptAndroidSecureIceCandidate,
  abortAndroidSecureRouting,
  abortAndroidRoutesForNode,
  handleSecureRouteClose,
  settleTaskResult,
  handleTaskFailure,
};
