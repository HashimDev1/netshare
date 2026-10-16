import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import NodeDevice from '../models/NodeDevice.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import ParticipationSession from '../models/ParticipationSession.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { addCredits } from './walletService.js';
import { calculateReward } from './rewardService.js';
import { closePeer } from './webrtcPeerService.js';
import config from '../config/env.js';
import { recordAlert } from './anomalyService.js';
import logger from '../lib/logger.js';
import { PUBLIC_DATA_FETCH, PUBLIC_DATA_FETCH_VERSION, assertPublicDataFetchIdentity, validatePublicDataFetchResult } from './publicDataFetchService.js';
import {
  BROWSER_PAGE_INSPECT, BROWSER_PAGE_INSPECT_VERSION,
  assertBrowserPageInspectIdentity, validateBrowserPageInspectResult,
} from './browserPageInspectService.js';
import {
  cleanupScreenshotArtifactsForTask,
  registerScreenshotArtifact,
  verifyScreenshotArtifact,
} from './screenshotArtifactService.js';
import { settleRegionalUptimeRun } from './regionalUptimeMonitorService.js';

const invalid = (message, code = 'INVALID_RESULT') => Object.assign(new Error(message), { code });

const finiteMetric = (value, max) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
const shortText = (value, max = 1000) => value == null ? null : String(value).slice(0, max);
export const storedTunEvidence = value => {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('Invalid TUN evidence');
  const counters = {};
  for (const key of ['bytesInDelta', 'bytesOutDelta', 'packetsInDelta', 'packetsOutDelta']) {
    if (value[key] == null) { counters[key] = null; continue; }
    if (!Number.isSafeInteger(value[key]) || !finiteMetric(value[key], 1024 ** 4)) throw invalid('Invalid TUN counter');
    counters[key] = value[key];
  }
  return { active: value.active === true, confirmed: value.confirmed === true, ...counters };
};
const safeError = value => shortText(value)?.replace(/([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+/gi, '$1[redacted]')
  .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');

const validatedResultData = (task, node, data) => {
  if (data?.schemaVersion !== 2) {
    const legacy = data && typeof data === 'object' ? data : {};
    return {
      targetRegion: task.targetRegion, nodeRegion: node.region,
      responseSizeBytes: finiteMetric(legacy.responseSizeBytes, 1024 * 1024 * 1024) ? legacy.responseSizeBytes : null,
      contentType: shortText(legacy.contentType, 200),
      ttfbMs: finiteMetric(legacy.ttfbMs, 300000) ? legacy.ttfbMs : null,
      totalTimeMs: finiteMetric(legacy.totalTimeMs, 300000) ? legacy.totalTimeMs : null,
      error: safeError(legacy.error),
    };
  }
  const records = data.executions;
  if (!Array.isArray(records) || records.length > task.executionLimit || records.length > 100 ||
      data.requestedExecutions !== task.executionLimit || data.attemptedExecutions !== records.length ||
      !Number.isInteger(data.completedExecutions) || data.completedExecutions < 0 ||
      data.completedExecutions > records.length || !finiteMetric(data.totalDurationMs, 300000)) {
    throw invalid('Invalid execution records');
  }
  const target = new URL(task.targetUrl);
  const safeRecords = records.map((record, index) => {
    if (record?.execution !== index + 1 || typeof record.success !== 'boolean' ||
        !Number.isInteger(record.statusCode) || !finiteMetric(record.statusCode, 599) ||
        (record.latencyMs != null && !finiteMetric(record.latencyMs, 300000)) ||
        (record.responseSizeBytes != null && !finiteMetric(record.responseSizeBytes, 1024 * 1024 * 1024)) ||
        (record.downloadBandwidthMB != null && !finiteMetric(record.downloadBandwidthMB, 1024)) ||
        (record.uploadBandwidthMB != null && !finiteMetric(record.uploadBandwidthMB, 1024))) {
      throw invalid('Invalid execution record metrics');
    }
    let finalUrl = null;
    if (record.finalUrl != null) {
      if (typeof record.finalUrl !== 'string' || record.finalUrl.length > 2048) throw invalid('Invalid final URL');
      let parsed;
      try { parsed = new URL(record.finalUrl); } catch { throw invalid('Invalid final URL'); }
      if (parsed.protocol !== target.protocol || parsed.host !== target.host || parsed.username || parsed.password) {
        throw invalid('Final URL escaped the authorized target');
      }
      if ([...parsed.searchParams.keys()].some(key => /(?:token|api[_-]?key|password|secret|credential|signature|auth)/i.test(key))) {
        throw invalid('Final URL contains credential-like parameters');
      }
      finalUrl = parsed.toString();
    }
    const startedAt = record.startedAt == null ? null : new Date(record.startedAt);
    const completedAt = record.completedAt == null ? null : new Date(record.completedAt);
    if ((startedAt && !Number.isFinite(startedAt.getTime())) ||
        (completedAt && !Number.isFinite(completedAt.getTime()))) throw invalid('Invalid execution timestamp');
    const evidence = record.serviceEvidence;
    return {
      execution: record.execution, startedAt: startedAt?.toISOString() ?? null,
      completedAt: completedAt?.toISOString() ?? null, success: record.success,
      statusCode: record.statusCode, finalUrl,
      contentType: shortText(record.contentType, 200), latencyMs: record.latencyMs ?? null,
      responseSizeBytes: record.responseSizeBytes ?? null,
      downloadBandwidthMB: record.downloadBandwidthMB ?? null,
      uploadBandwidthMB: record.uploadBandwidthMB ?? null,
      tunForwarding: storedTunEvidence(record.tunForwarding),
      ttfbMs: finiteMetric(record.ttfbMs, 300000) ? record.ttfbMs : null,
      serviceEvidence: evidence && typeof evidence === 'object' ? {
        contentLanguage: shortText(evidence.contentLanguage, 100),
        htmlLanguage: shortText(evidence.htmlLanguage, 100),
        responseHeaders: evidence.responseHeaders && typeof evidence.responseHeaders === 'object'
          ? Object.fromEntries(['content-language', 'content-type', 'vary'].filter(key => typeof evidence.responseHeaders[key] === 'string')
            .map(key => [key, shortText(evidence.responseHeaders[key], 500)])) : null,
        httpReachable: evidence.httpReachable === true,
        httpSuccess: evidence.httpSuccess === true,
        responseSizeBytes: finiteMetric(evidence.responseSizeBytes, 1024 * 1024 * 1024) ? evidence.responseSizeBytes : null,
        durationMs: finiteMetric(evidence.durationMs, 300000) ? evidence.durationMs : null,
      } : null,
      error: safeError(record.error),
    };
  });
  if (safeRecords.filter(record => record.success).length !== data.completedExecutions) {
    throw invalid('Execution success count mismatch');
  }
  return {
    schemaVersion: 2, serviceType: task.serviceType, method: task.method || 'GET',
    targetRegion: task.targetRegion, nodeRegion: node.region,
    requestedExecutions: task.executionLimit, attemptedExecutions: safeRecords.length,
    completedExecutions: data.completedExecutions, totalDurationMs: data.totalDurationMs,
    averageLatencyMs: finiteMetric(data.averageLatencyMs, 300000) ? data.averageLatencyMs : null,
    totalResponseSizeBytes: finiteMetric(data.totalResponseSizeBytes, 1024 * 1024 * 1024) ? data.totalResponseSizeBytes : null,
    packetLossMeasured: false, executions: safeRecords, error: safeError(data.error),
  };
};

// Every persisted effect commits together. A crash cannot leave a result without
// its reward, or a reward without its result. Mongo retries write conflicts.
export const settleTaskResult = async (routingSessionId, payload) => {
  if (!payload?.taskId || !routingSessionId) throw invalid('Task and routing session are required', 'SESSION_REQUIRED');
  if (typeof payload.success !== 'boolean') throw invalid('Explicit success is required');
  const bandwidth = payload.bandwidthUsedMB ?? payload.downloadBandwidthMB;
  const latency = payload.latencyMs;
  const upload = payload.uploadBandwidthMB ?? 0;
  const successRate = payload.successRate ?? (payload.success ? 100 : 0);
  const packetLoss = payload.packetLoss ?? null;
  const statusCode = payload.statusCode;
  for (const [name, value, max] of [['bandwidth', bandwidth, 1024], ['latency', latency, 300000],
    ['upload', upload, 1024], ['successRate', successRate, 100], ['packetLoss', packetLoss, 100],
    ['statusCode', statusCode, 599]]) {
    if (name === 'packetLoss' && value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) throw invalid(`Invalid ${name}`);
  }
  if (!Number.isInteger(statusCode) || (payload.success && (statusCode < 200 || statusCode >= 400))) {
    throw invalid('Successful result must contain a successful HTTP status');
  }

  let outcome;
  try { outcome = await runTransaction(async transaction => {
    const task = await TestingTask.findById(payload.taskId).session(transaction);
    if (!task) throw invalid('Task not found', 'TASK_NOT_FOUND');
    const route = await RoutingSession.findById(routingSessionId).session(transaction);
    if (!route) throw invalid('RoutingSession not found', 'SESSION_NOT_FOUND');
    if (String(route.taskId) !== String(task._id) || String(route.clientId) !== String(task.clientId) ||
      !task.assignedNodeId || String(route.nodeId) !== String(task.assignedNodeId)) {
      throw invalid('Task result does not match RoutingSession identity bindings', 'BINDING_MISMATCH');
    }
    if ((payload.routingSessionId && String(payload.routingSessionId) !== String(route._id)) ||
        (payload.targetRegion && payload.targetRegion !== task.targetRegion)) {
      throw invalid('Result payload does not match the assigned route', 'BINDING_MISMATCH');
    }
    if (task.serviceType === PUBLIC_DATA_FETCH) assertPublicDataFetchIdentity(task, route, payload);
    if (task.serviceType === BROWSER_PAGE_INSPECT) assertBrowserPageInspectIdentity(task, route, payload);
    const existing = await TaskResult.findOne({ taskId: task._id }).session(transaction);
    if (existing) return { taskResult: existing, settled: false };
    if (!['assigned', 'running'].includes(task.status) || ['failed', 'expired', 'completed'].includes(route.status) ||
      route.expiresAt <= new Date() || (config.isProduction && route.status !== 'active')) {
      throw invalid('Task route is not active', 'INACTIVE_ROUTE');
    }
    const node = await NodeDevice.findById(route.nodeId).session(transaction);
    if (!node) throw invalid('Node not found', 'NODE_NOT_FOUND');
    if (bandwidth + upload > Math.max(0, node.bandwidthLimitMB - node.usedBandwidthMB)) throw invalid('Bandwidth limit exceeded');
    const publicFetch = task.serviceType === PUBLIC_DATA_FETCH
      ? await validatePublicDataFetchResult(task, route, payload) : null;
    const browserInspect = task.serviceType === BROWSER_PAGE_INSPECT
      ? await validateBrowserPageInspectResult(task, route, payload, { verifyScreenshotArtifact }) : null;
    const resultData = browserInspect ? {
      schemaVersion: BROWSER_PAGE_INSPECT_VERSION,
      serviceType: BROWSER_PAGE_INSPECT,
      targetRegion: task.targetRegion,
      nodeRegion: node.region,
      finalUrl: browserInspect.finalUrl,
      httpStatus: browserInspect.httpStatus,
      pageTitle: browserInspect.pageTitle,
      viewport: browserInspect.viewport,
      textSizeBytes: browserInspect.textSizeBytes,
      screenshotArtifactId: browserInspect.screenshotArtifact?.artifactId ?? null,
      resourceCount: browserInspect.resourceCount,
      blockedResourceCount: browserInspect.blockedResourceCount,
      transferredBytes: browserInspect.transferredBytes,
      ttfbMs: browserInspect.ttfbMs,
      pageLoadTimeMs: browserInspect.pageLoadTimeMs,
      totalTimeMs: browserInspect.totalTimeMs,
      error: browserInspect.error,
    } : publicFetch ? {
      schemaVersion: PUBLIC_DATA_FETCH_VERSION,
      serviceType: PUBLIC_DATA_FETCH,
      targetRegion: task.targetRegion,
      nodeRegion: node.region,
      finalUrl: publicFetch.finalUrl,
      contentType: publicFetch.contentType,
      responseSizeBytes: publicFetch.responseSizeBytes,
      httpStatus: publicFetch.httpStatus,
      ttfbMs: publicFetch.ttfbMs,
      totalTimeMs: publicFetch.totalTimeMs,
      error: publicFetch.error,
    } : validatedResultData(task, node, payload.resultData);
    if (resultData.schemaVersion === 2 &&
        (payload.success !== (resultData.completedExecutions === task.executionLimit &&
          resultData.attemptedExecutions === task.executionLimit) ||
         successRate !== Math.round(resultData.completedExecutions / task.executionLimit * 100))) {
      throw invalid('Result summary does not match execution records');
    }

    const [result] = await TaskResult.create([{
      taskId: task._id, clientId: task.clientId, nodeId: node._id, nodeUserId: node.userId,
      serviceType: task.serviceType, targetUrl: task.targetUrl, success: payload.success,
      successRate, latencyMs: latency, packetLoss, bandwidthUsedMB: bandwidth,
      statusCode, resultData, completedAt: new Date(),
      ...(publicFetch ? { publicFetch: {
        contractVersion: PUBLIC_DATA_FETCH_VERSION,
        content: publicFetch.content,
        contentType: publicFetch.contentType,
        httpStatus: publicFetch.httpStatus,
        sourceNodeId: node._id,
        executedAt: publicFetch.executedAt,
        responseSizeBytes: publicFetch.responseSizeBytes,
        ttfbMs: publicFetch.ttfbMs,
        totalTimeMs: publicFetch.totalTimeMs,
        finalUrl: publicFetch.finalUrl,
      } } : {}),
      ...(browserInspect ? { browserPageInspect: {
        contractVersion: BROWSER_PAGE_INSPECT_VERSION,
        finalUrl: browserInspect.finalUrl,
        httpStatus: browserInspect.httpStatus,
        pageTitle: browserInspect.pageTitle,
        viewport: browserInspect.viewport,
        textContent: browserInspect.textContent,
        textSizeBytes: browserInspect.textSizeBytes,
        screenshotArtifact: browserInspect.screenshotArtifact,
        sourceNodeId: node._id,
        executedAt: browserInspect.executedAt,
        resourceCount: browserInspect.resourceCount,
        blockedResourceCount: browserInspect.blockedResourceCount,
        transferredBytes: browserInspect.transferredBytes,
        ttfbMs: browserInspect.ttfbMs,
        pageLoadTimeMs: browserInspect.pageLoadTimeMs,
        totalTimeMs: browserInspect.totalTimeMs,
        error: browserInspect.error,
      } } : {}),
    }], { session: transaction });
    if (browserInspect?.screenshotArtifact) {
      await registerScreenshotArtifact({
        reference: browserInspect.screenshotArtifact,
        taskId: task._id,
        nodeId: node._id,
        routingSessionId: route._id,
        taskResultId: result._id,
        session: transaction,
      });
    }
    const regionalUptimeRun = task.regionalUptimeRunId
      ? await settleRegionalUptimeRun({ task, node, payload, session: transaction })
      : null;
    // Uptime probes measure unexpected HTTP codes as useful completed samples.
    // Only a real HTTP response counts as completed node work; transport failures
    // remain failed and release the reserved monitor unit.
    const taskWorkCompleted = Boolean(payload.success || (regionalUptimeRun &&
      Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599));
    let reward = 0;
    if (taskWorkCompleted) {
      reward = Math.max(1, calculateReward({ bandwidthUsedMB: bandwidth, node, targetRegion: task.targetRegion }).reward);
      await addCredits({ userId: node.userId, taskId: task._id, amount: reward,
        description: `Secure task reward: ${task._id}`, idempotencyKey: `task-reward:${task._id}`,
        withdrawable: true, session: transaction });
    }
    await BandwidthUsage.create([{ nodeId: node._id, taskId: task._id, sessionId: String(route._id),
      uploadBandwidthMB: upload, downloadBandwidthMB: bandwidth, totalBandwidthMB: upload + bandwidth,
      networkAvailability: 'available', timestamp: new Date() }], { session: transaction });
    task.status = taskWorkCompleted ? 'settled' : 'failed';
    task.resultSummary = { successRate, averageResponseTimeMs: latency, bandwidthConsumedMB: bandwidth,
      message: taskWorkCompleted ? `Secure task completed. Reward: ${reward} credits.` : (resultData?.error || 'Secure task failed') };
    await task.save({ session: transaction });
    await TaskSession.updateOne({ taskId: task._id }, { $set: { status: taskWorkCompleted ? 'completed' : 'failed',
      bandwidthUsedMB: bandwidth, latencyMs: latency }, $push: { logs: { message: task.resultSummary.message } } }, { session: transaction });
    const previousState = route.status;
    route.status = taskWorkCompleted ? 'completed' : 'failed';
    route.endedAt = new Date();
    route.closeReason = taskWorkCompleted ? 'task_completed' : 'task_failed';
    route.stateHistory.push({ from: previousState, to: route.status, reason: task.resultSummary.message, timestamp: new Date() });
    await route.save({ session: transaction });
    node.usedBandwidthMB += bandwidth + upload;
    node.currentActiveTasks = Math.max(0, node.currentActiveTasks - 1);
    // Never resurrect a disconnected, disabled or blocked node.
    if (['active', 'busy'].includes(node.status)) node.status = node.currentActiveTasks >= node.maxConcurrentTasks ? 'busy' : 'active';
    await node.save({ session: transaction });
    await ParticipationSession.updateOne({ deviceId: node._id, status: 'active' }, {
      $inc: { bandwidthUsed: bandwidth + upload, bandwidthUsedMB: bandwidth + upload, creditsEarned: reward },
      $set: { latency, packetLoss, activeTasksCount: node.currentActiveTasks },
    }, { session: transaction });
    return { taskResult: result, settled: taskWorkCompleted };
  }); } catch (error) {
    if (!error.code || error.status === 503 || error.status === 409) {
      await recordAlert({ dedupKey: `settlement-review:${payload.taskId}`, alertType: 'settlement_failure',
        relatedTaskId: payload.taskId, severity: 'high', description: 'Secure task settlement failed; administrative review required.',
        evidence: { taskId: String(payload.taskId), routingSessionId: String(routingSessionId), financialEffects: 'rolled_back' },
      }).catch(alertError => logger.error({ err: alertError, taskId: payload.taskId }, 'Settlement review alert could not be persisted'));
    }
    throw error;
  }
  if (payload.serviceType === BROWSER_PAGE_INSPECT) {
    const keepArtifactId = outcome.taskResult?.browserPageInspect?.screenshotArtifact?.artifactId ?? null;
    await cleanupScreenshotArtifactsForTask(
      payload.taskId,
      payload.success ? 'superseded' : 'task_failed',
      keepArtifactId,
    ).catch(error => logger.error({ err: error, taskId: payload.taskId }, 'Screenshot artifact cleanup failed after settlement'));
  }
  closePeer(String(routingSessionId), 'task_result_committed');
  return outcome;
};
