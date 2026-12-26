import crypto from 'node:crypto';
import mongoose from 'mongoose';
import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectionApproval from '../models/CollectionApproval.js';
import AgentSession from '../models/AgentSession.js';
import Wallet from '../models/Wallet.js';
import { estimateTaskPrice } from './pricingService.js';
import {
  queueAndDispatchFrontierItems,
  queueAndDispatchProjectServiceTask,
} from './intelligenceCollectionService.js';
import {
  BROWSER_PAGE_INSPECT,
  isBrowserPageInspectAvailable,
} from './browserPageInspectService.js';
import { SSL_CERTIFICATE_CHECK } from './sslCheckService.js';
import { validatePublicCollectionUrl } from './intelligenceUrlService.js';
import config from '../config/env.js';
import {
  createRegionalUptimeMonitor,
  validateRegionalUptimeMonitorSubmission,
} from './regionalUptimeMonitorService.js';
import {
  createContentChangeMonitor,
  validateContentChangeMonitorSubmission,
} from './contentChangeMonitorService.js';
import {
  createEcommerceMonitor,
  validateEcommerceMonitorSubmission,
} from './ecommerceMonitorService.js';
import {
  createSslCertificateMonitor,
  validateSslCertificateMonitorSubmission,
} from './sslCertificateMonitorService.js';
import { notifyAndPush, emitUserEvent } from './notificationService.js';
import logger from '../lib/logger.js';
import { canAfford } from './walletService.js';

export const APPROVAL_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes authoritative server time

const fail = (message, status = 400, code = 'INVALID_APPROVAL') =>
  Object.assign(new Error(message), { status, statusCode: status, code, isOperational: true });

export const normalizeMonitorPayloadFromConfig = (rawCfg = {}, project = null, defaultPerRunCredits = 10) => {
  const cfg = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};
  const kind = String(cfg.kind || 'ecommerce').trim().toLowerCase();
  const targetUrl = String(cfg.targetUrl || cfg.productUrl || project?.startUrl || '').trim();
  const targetRegion = String(cfg.targetRegion || project?.targetRegion || 'Pakistan').trim();
  const intervalMinutes = Number.isInteger(Number(cfg.intervalMinutes)) ? Number(cfg.intervalMinutes) : 60;
  const maxRuns = Number.isInteger(Number(cfg.maxRuns)) ? Number(cfg.maxRuns) : 10;
  const explicitBudget = cfg.creditBudget ?? cfg.maxBudgetCredits;
  const perRun = Math.max(1, Number.isFinite(Number(defaultPerRunCredits)) ? Math.round(Number(defaultPerRunCredits)) : 10);
  const creditBudget = (explicitBudget !== undefined && explicitBudget !== null && Number.isInteger(Number(explicitBudget)))
    ? Number(explicitBudget)
    : Math.max(perRun, Math.min(50000, maxRuns * perRun));

  if (kind === 'uptime') {
    return {
      kind,
      payload: {
        targetUrl,
        targetRegion,
        expectedStatusCode: Number.isInteger(Number(cfg.expectedStatusCode)) ? Number(cfg.expectedStatusCode) : 200,
        intervalMinutes,
        maxRuns,
        creditBudget,
      },
    };
  }
  if (kind === 'content_change') {
    return {
      kind,
      payload: { targetUrl, targetRegion, intervalMinutes, maxRuns, creditBudget },
    };
  }
  if (kind === 'ssl') {
    return {
      kind,
      payload: {
        targetUrl,
        targetRegion,
        warningDays: Number.isInteger(Number(cfg.warningDays)) ? Number(cfg.warningDays) : 30,
        intervalMinutes,
        maxRuns,
        creditBudget,
      },
    };
  }
  return {
    kind: 'ecommerce',
    payload: {
      productName: String(cfg.productName || project?.title || 'Monitored Product').trim().slice(0, 120),
      productUrl: targetUrl,
      targetRegion,
      priceFieldPath: String(cfg.priceFieldPath || 'auto').trim(),
      currency: String(cfg.currency || 'USD').trim().toUpperCase(),
      ...(cfg.stockFieldPath ? { stockFieldPath: String(cfg.stockFieldPath).trim() } : {}),
      intervalMinutes,
      maxRuns,
      creditBudget,
    },
  };
};

export const validateNormalizedMonitorConfig = (normalized) => {
  if (normalized.kind === 'uptime') return validateRegionalUptimeMonitorSubmission(normalized.payload);
  if (normalized.kind === 'content_change') return validateContentChangeMonitorSubmission(normalized.payload);
  if (normalized.kind === 'ssl') return validateSslCertificateMonitorSubmission(normalized.payload);
  return validateEcommerceMonitorSubmission(normalized.payload);
};

export const requestCollectionApproval = async ({
  projectId,
  clientId,
  agentSessionId = null,
  requestedBy = 'client',
  actionType,
  title,
  summary,
  frontierItemIds = [],
  monitorConfig = null,
  customEstimatedCredits = null,
  now = new Date(),
}) => {
  const project = await ResearchProject.findOne({ _id: projectId, clientId, deletedAt: null });
  if (!project) throw fail('Research project not found.', 404, 'PROJECT_NOT_FOUND');
  if (['cancelled', 'failed'].includes(project.status)) {
    throw fail(`Cannot request approval for a ${project.status} project.`, 409, 'PROJECT_INACTIVE');
  }

  let items = [];
  const isFrontierAction = !['create_monitor', 'page_inspect', 'ssl_check', 'service_audit'].includes(actionType);
  let validatedServiceTarget = null;

  let normalizedMonitor = null;
  if (actionType === 'create_monitor') {
    const monRegion = String(monitorConfig?.targetRegion || project.targetRegion || 'Pakistan').trim();
    const monPrice = await estimateTaskPrice({ targetRegion: monRegion, executionLimit: 1 }).catch(() => null);
    const perRunCredits = Math.max(1, Number(monPrice?.quote?.totalCredits ?? 10));
    normalizedMonitor = normalizeMonitorPayloadFromConfig(monitorConfig || {}, project, perRunCredits);
    validateNormalizedMonitorConfig(normalizedMonitor);
    if (normalizedMonitor.payload.creditBudget < perRunCredits) {
      throw fail(`Monitor credit budget (${normalizedMonitor.payload.creditBudget}) must cover at least one run (${perRunCredits} credits).`, 400, 'INVALID_APPROVAL');
    }
    if (normalizedMonitor.payload.creditBudget > perRunCredits * normalizedMonitor.payload.maxRuns) {
      throw fail(`Monitor credit budget (${normalizedMonitor.payload.creditBudget}) cannot exceed maximum run cost (${perRunCredits * normalizedMonitor.payload.maxRuns} credits).`, 400, 'INVALID_APPROVAL');
    }
    validatedServiceTarget = await validatePublicCollectionUrl(normalizedMonitor.payload.targetUrl || normalizedMonitor.payload.productUrl || project.startUrl, { allowHttp: false });
    if (!validatedServiceTarget.valid) throw fail(validatedServiceTarget.reason, 400, 'SECURITY_REJECTED');
  } else if (actionType === 'page_inspect') {
    if (!isBrowserPageInspectAvailable(config.browserPageInspectEnabled)) {
      throw fail('Browser Page Inspection service is unavailable on this deployment.', 404, 'SERVICE_UNAVAILABLE');
    }
    validatedServiceTarget = await validatePublicCollectionUrl(monitorConfig?.targetUrl || project.startUrl, { allowHttp: false });
    if (!validatedServiceTarget.valid) throw fail(validatedServiceTarget.reason, 400, 'SECURITY_REJECTED');
  } else if (actionType === 'ssl_check') {
    if (config.sslCertificateMonitorEnabled !== true) {
      throw fail('SSL Certificate Verification service is unavailable on this deployment.', 404, 'SERVICE_UNAVAILABLE');
    }
    validatedServiceTarget = await validatePublicCollectionUrl(monitorConfig?.targetUrl || project.startUrl, { allowHttp: false });
    if (!validatedServiceTarget.valid) throw fail(validatedServiceTarget.reason, 400, 'SECURITY_REJECTED');
  } else if (actionType === 'service_audit') {
    const allowedAudits = ['performance_testing', 'accessibility_testing', 'localization_testing'];
    if (!allowedAudits.includes(monitorConfig?.serviceType)) {
      throw fail('serviceType must be one of performance_testing, accessibility_testing, or localization_testing.', 400, 'INVALID_APPROVAL');
    }
    validatedServiceTarget = await validatePublicCollectionUrl(monitorConfig?.targetUrl || project.startUrl, { allowHttp: true });
    if (!validatedServiceTarget.valid) throw fail(validatedServiceTarget.reason, 400, 'SECURITY_REJECTED');
  }

  // Prevent duplicate pending approvals & duplicate billing for identical in-flight requests
  if (!isFrontierAction && validatedServiceTarget?.url) {
    const dupQuery = {
      projectId: project._id,
      clientId,
      actionType,
      status: 'pending',
      targetUrls: validatedServiceTarget.url,
      expiresAt: { $gt: now },
    };
    if (actionType === 'create_monitor') {
      dupQuery['monitorConfig.kind'] = (monitorConfig?.kind || 'ecommerce');
    } else if (actionType === 'service_audit') {
      dupQuery['monitorConfig.serviceType'] = monitorConfig?.serviceType;
    }
    const existingDup = await CollectionApproval.findOne(dupQuery);
    if (existingDup) {
      return existingDup;
    }
  }

  if (isFrontierAction) {
    const query = {
      projectId: project._id,
      status: { $in: ['discovered', 'selected'] },
    };
    if (Array.isArray(frontierItemIds) && frontierItemIds.length > 0) {
      query._id = { $in: frontierItemIds };
    } else if (actionType === 'discover_links') {
      query.depth = 0;
    } else {
      query.selected = true;
    }
    items = await CrawlFrontierItem.find(query).sort({ isRobotsFile: -1, depth: 1, createdAt: 1 });
    if (items.length === 0) {
      throw fail('No eligible uncollected frontier links remain for this approval request.', 400, 'NO_ELIGIBLE_ITEMS');
    }
    const nonRobotItems = items.filter(i => !i.isRobotsFile);
    const remainingPages = Math.max(0, project.maxPages - project.stats.collectedPages - project.stats.queuedPages);
    if (nonRobotItems.length > remainingPages && actionType !== 'discover_links') {
      items = [
        ...items.filter(i => i.isRobotsFile),
        ...nonRobotItems.slice(0, Math.max(0, remainingPages)),
      ];
      if (items.length === 0) {
        throw fail(`Project maxPages limit (${project.maxPages}) has already been reached.`, 400, 'PAGE_LIMIT_REACHED');
      }
    }
    if (items.some(i => !i.isRobotsFile && i.depth > project.crawlDepth)) {
      throw fail(`Selected items exceed project crawlDepth limit (${project.crawlDepth}).`, 400, 'DEPTH_LIMIT_EXCEEDED');
    }
  }

  const priceRes = await estimateTaskPrice({
    targetRegion: monitorConfig?.targetRegion || project.targetRegion,
    executionLimit: 1,
  });
  const unitEstimatedCredits = Math.max(1, Number(priceRes?.quote?.totalCredits ?? 8));
  const itemCount = isFrontierAction ? items.length : 1;
  const estimatedCredits = customEstimatedCredits != null
    ? Number(customEstimatedCredits)
    : (normalizedMonitor ? Number(normalizedMonitor.payload.creditBudget) : unitEstimatedCredits * itemCount);

  const remainingProjectBudget = Math.max(0, project.maxCreditBudget - project.spentCredits - project.reservedCredits);
  if (actionType !== 'create_monitor' && estimatedCredits > remainingProjectBudget) {
    throw fail(
      `Estimated cost (${estimatedCredits} credits) exceeds remaining project budget (${remainingProjectBudget} credits).`,
      400,
      'BUDGET_EXCEEDED'
    );
  }

  const wallet = await Wallet.findOne({ userId: clientId });
  if (!canAfford(wallet, estimatedCredits)) {
    throw fail(
      `Insufficient wallet credits (${wallet?.balance ?? 0} available; ${estimatedCredits} required).`,
      400,
      'INSUFFICIENT_CREDITS'
    );
  }

  // Large spending, monitoring subscriptions, or external commitments ALWAYS require explicit approval.
  const largeThreshold = project.autoApprovePolicy?.largeSpendThresholdCredits ?? 100;
  const largeSpendRequired = actionType === 'create_monitor' || estimatedCredits > largeThreshold;
  const optInEnabled = project.autoApprovePolicy?.enabled === true;
  const autoLimit = project.autoApprovePolicy?.spendingLimitCredits ?? 0;
  const autoApproveEligible = Boolean(
    optInEnabled &&
    !largeSpendRequired &&
    estimatedCredits <= autoLimit
  );

  // Supersede older pending approvals touching the same frontier items
  if (items.length > 0) {
    const itemIds = items.map(i => i._id);
    await CollectionApproval.updateMany(
      {
        projectId: project._id,
        status: 'pending',
        frontierItemIds: { $in: itemIds },
      },
      {
        $set: {
          status: 'superseded',
          decidedBy: 'system',
          decidedAt: now,
        },
      }
    );
  }

  const expiresAt = new Date(now.getTime() + APPROVAL_TIMEOUT_MS);
  const approval = await CollectionApproval.create({
    projectId: project._id,
    clientId,
    agentSessionId,
    requestedBy,
    actionType,
    title: String(title || `${actionType} authorization`).slice(0, 200),
    summary: String(summary || `Authorize spending up to ${estimatedCredits} credits across ${itemCount} item(s).`).slice(0, 1000),
    targetUrls: !isFrontierAction
      ? [String(validatedServiceTarget?.url || monitorConfig?.targetUrl || project.startUrl)]
      : items.map(i => i.url).slice(0, 100),
    frontierItemIds: items.map(i => i._id),
    monitorConfig,
    itemCount,
    unitEstimatedCredits,
    estimatedCredits,
    largeSpendRequired,
    autoApproveEligible,
    requestedAt: now,
    expiresAt,
    status: 'pending',
    executionIdempotencyKey: `approval:${project._id}:${crypto.randomBytes(12).toString('hex')}`,
  });

  if (project.status === 'draft' || project.status === 'awaiting_selection') {
    project.status = 'awaiting_approval';
    await project.save();
  }

  notifyAndPush({
    userId: clientId,
    eventKey: `intelligence:approval:${approval._id}:requested`,
    type: 'intelligence_approval',
    title: 'Collection Approval Requested',
    relatedType: 'intelligence_project',
    relatedId: project._id,
    message: `${approval.title}: ${estimatedCredits} credits (${autoApproveEligible ? 'auto-approves after 3m unless rejected' : 'expires after 3m unless approved'}).`,
  }).catch(() => {});

  emitUserEvent(String(clientId), 'intelligence:updated', {
    projectId: String(project._id),
    approvalId: String(approval._id),
  });

  return approval;
};

export const approveCollectionRequest = async ({
  approvalId,
  clientId,
  isAutoTimeout = false,
  now = new Date(),
}) => {
  const existing = await CollectionApproval.findOne({ _id: approvalId, clientId });
  if (!existing) throw fail('Approval request not found.', 404, 'APPROVAL_NOT_FOUND');

  if (existing.status !== 'pending') {
    throw fail(`Approval cannot be executed because its status is '${existing.status}'.`, 409, 'APPROVAL_FINALIZED');
  }

  // Enforce server-authoritative 3-minute expiry for manual approvals
  if (!isAutoTimeout && now.getTime() > new Date(existing.expiresAt).getTime()) {
    await CollectionApproval.updateOne(
      { _id: existing._id, status: 'pending' },
      { $set: { status: 'expired', decidedBy: 'system', decidedAt: now } }
    );
    throw fail('Approval request expired after the 3-minute timeout.', 409, 'APPROVAL_EXPIRED');
  }

  const project = existing.projectId
    ? await ResearchProject.findOne({ _id: existing.projectId, clientId, deletedAt: null })
    : null;
  if (existing.projectId && !project) throw fail('Associated project not found.', 404, 'PROJECT_NOT_FOUND');
  if (!project && !['create_monitor', 'page_inspect', 'ssl_check', 'service_audit'].includes(existing.actionType)) {
    throw fail('Associated project not found.', 404, 'PROJECT_NOT_FOUND');
  }

  if (isAutoTimeout) {
    if (!project || !project.autoApprovePolicy?.enabled || !existing.autoApproveEligible || existing.largeSpendRequired) {
      await CollectionApproval.updateOne(
        { _id: existing._id, status: 'pending' },
        { $set: { status: 'expired', decidedBy: 'system', decidedAt: now } }
      );
      throw fail('Approval expired because opt-in auto-approval is disabled or ineligible.', 409, 'APPROVAL_EXPIRED');
    }
    if (existing.estimatedCredits > (project.autoApprovePolicy.spendingLimitCredits ?? 0)) {
      await CollectionApproval.updateOne(
        { _id: existing._id, status: 'pending' },
        { $set: { status: 'expired', decidedBy: 'system', decidedAt: now } }
      );
      throw fail('Approval exceeds configured auto-approval spending limit.', 409, 'APPROVAL_EXPIRED');
    }
  }

  // Revalidate budget and wallet balance immediately before atomic claim
  if (project && existing.actionType !== 'create_monitor') {
    const remainingBudget = Math.max(0, project.maxCreditBudget - project.spentCredits - project.reservedCredits);
    if (existing.estimatedCredits > remainingBudget) {
      throw fail('Project budget is exhausted or insufficient for this approval.', 400, 'BUDGET_EXCEEDED');
    }
  }
  const wallet = await Wallet.findOne({ userId: clientId });
  if (!canAfford(wallet, existing.estimatedCredits)) {
    throw fail('Insufficient wallet credits for execution.', 400, 'INSUFFICIENT_CREDITS');
  }

  const targetStatus = isAutoTimeout ? 'auto_approved' : 'approved';
  const claimed = await CollectionApproval.findOneAndUpdate(
    { _id: existing._id, clientId, status: 'pending' },
    {
      $set: {
        status: targetStatus,
        decidedBy: isAutoTimeout ? 'auto_timeout' : 'client',
        decidedAt: now,
      },
    },
    { new: true }
  );
  if (!claimed) {
    throw fail('Approval state changed concurrently and could not be executed.', 409, 'APPROVAL_CONFLICT');
  }

  try {
    let summary;
    if (claimed.actionType === 'create_monitor') {
      const cfg = claimed.monitorConfig || {};
      const monRegion = String(cfg.targetRegion || project?.targetRegion || 'Pakistan').trim();
      const monPrice = await estimateTaskPrice({ targetRegion: monRegion, executionLimit: 1 }).catch(() => null);
      const perRunCredits = Math.max(1, Number(monPrice?.quote?.totalCredits ?? 10));
      const normalized = normalizeMonitorPayloadFromConfig(
        cfg,
        project || { targetUrl: cfg.targetUrl, targetRegion: monRegion, objective: claimed.summary },
        perRunCredits
      );
      const idempotencyKey = `intel_${claimed._id}`;
      let monitorRes;
      if (normalized.kind === 'uptime') monitorRes = await createRegionalUptimeMonitor({ clientId, input: normalized.payload, idempotencyKey });
      else if (normalized.kind === 'content_change') monitorRes = await createContentChangeMonitor({ clientId, input: normalized.payload, idempotencyKey });
      else if (normalized.kind === 'ssl') monitorRes = await createSslCertificateMonitor({ clientId, input: normalized.payload, idempotencyKey });
      else monitorRes = await createEcommerceMonitor({ clientId, input: normalized.payload, idempotencyKey });
      const createdMonitorId = String(monitorRes._id || monitorRes.monitor?._id || '');
      summary = { kind: normalized.kind, monitorId: createdMonitorId, dispatchedTasks: [] };
    } else if (claimed.actionType === 'page_inspect' || claimed.actionType === 'ssl_check' || claimed.actionType === 'service_audit') {
      const cfg = claimed.monitorConfig || {};
      const dispatchType = claimed.actionType === 'page_inspect'
        ? BROWSER_PAGE_INSPECT
        : claimed.actionType === 'ssl_check'
          ? SSL_CERTIFICATE_CHECK
          : cfg.serviceType;
      summary = await queueAndDispatchProjectServiceTask({
        projectId: project?._id || null,
        clientId,
        serviceType: dispatchType,
        targetUrl: cfg.targetUrl || project?.startUrl,
        targetRegion: cfg.targetRegion || project?.targetRegion || 'Pakistan',
        browserPageInspect: {
          ...(cfg.captureScreenshot !== undefined ? { captureScreenshot: Boolean(cfg.captureScreenshot) } : {}),
          ...(cfg.viewport ? { viewport: cfg.viewport } : {}),
        },
      });
    } else {
      if (claimed.actionType === 'automatic_crawl' && project.collectionMode !== 'automatic') {
        project.collectionMode = 'automatic';
        await project.save();
      }
      if (claimed.frontierItemIds?.length) {
        await CrawlFrontierItem.updateMany(
          { _id: { $in: claimed.frontierItemIds }, projectId: project._id, status: 'discovered' },
          { $set: { selected: true, status: 'selected' } }
        );
      }
      summary = await queueAndDispatchFrontierItems({
        projectId: project._id,
        clientId,
        frontierItemIds: claimed.frontierItemIds,
        approvalId: claimed._id,
        preferDocumentFetch: Boolean(claimed.monitorConfig?.preferDocumentFetch),
        forceRefresh: Boolean(claimed.monitorConfig?.forceRefresh),
      });
    }

    claimed.executionDispatchedAt = new Date();
    claimed.executionSummary = summary;
    await claimed.save();

    if (claimed.actionType === 'create_monitor') {
      const remainingPending = await CollectionApproval.countDocuments({
        ...(project?._id ? { projectId: project._id } : { agentSessionId: claimed.agentSessionId }),
        status: 'pending',
        _id: { $ne: claimed._id },
      });
      if (remainingPending === 0 && project?._id) {
        await ResearchProject.updateOne(
          { _id: project._id, status: 'awaiting_approval' },
          { $set: { status: (project.stats?.collectedPages || 0) > 0 ? 'completed' : 'awaiting_selection' } }
        ).catch(() => {});
      }
      if (claimed.agentSessionId) {
        await AgentSession.updateOne(
          { _id: claimed.agentSessionId, clientId },
          {
            $set: {
              ...(remainingPending === 0 ? { runStatus: 'completed', 'pendingResume.status': 'completed' } : {}),
            },
            $push: {
              liveActivity: {
                phase: 'completed',
                label: `Recurring ${summary?.kind || ''} monitor activated (${summary?.monitorId || 'ok'})`,
                status: 'completed',
                toolName: 'CreateMonitoringRequest',
                timestamp: new Date(),
              },
            },
          }
        ).catch(() => {});
        emitUserEvent(String(clientId), 'intelligence:agent_activity', {
          projectId: project?._id ? String(project._id) : null,
          sessionId: String(claimed.agentSessionId),
          phase: 'completed',
          label: `Monitor created (${summary?.kind || 'monitor'})`,
          status: 'completed',
          runStatus: remainingPending === 0 ? 'completed' : 'awaiting_approval',
          timestamp: new Date(),
        });
      }
    }

    if (claimed.agentSessionId && (summary?.dispatchedTasks?.length || 0) > 0) {
      const actionToolMap = {
        page_inspect: { toolName: 'RunPageInspection', label: 'Approval granted — running browser page inspection on Android network' },
        ssl_check: { toolName: 'CheckSslCertificate', label: 'Approval granted — verifying SSL/TLS certificate on Android network' },
        service_audit: {
          toolName: 'RunServiceAudit',
          label: `Approval granted — running ${String(claimed.monitorConfig?.serviceType || 'technical audit').replace(/_/g, ' ')} on Android network`,
        },
      };
      const meta = actionToolMap[claimed.actionType] || {
        toolName: 'CollectWebPage',
        label: `Approval granted — collecting ${claimed.frontierItemIds?.length || 1} page(s) on Android network`,
      };
      await AgentSession.updateOne(
        { _id: claimed.agentSessionId, clientId },
        {
          $set: { runStatus: 'collecting' },
          $push: {
            liveActivity: {
              phase: 'collecting',
              label: meta.label,
              status: 'running',
              toolName: meta.toolName,
              timestamp: new Date(),
            },
          },
        }
      ).catch(() => {});
      emitUserEvent(String(clientId), 'intelligence:agent_activity', {
        projectId: String(project._id),
        sessionId: String(claimed.agentSessionId),
        phase: 'collecting',
        label: 'Approval granted — Android nodes collecting pages',
        status: 'running',
        runStatus: 'collecting',
        timestamp: new Date(),
      });
    }

    emitUserEvent(String(clientId), 'intelligence:updated', {
      projectId: String(project._id),
      approvalId: String(claimed._id),
    });
    return { approval: claimed, execution: summary };
  } catch (err) {
    claimed.status = 'failed';
    claimed.executionError = String(err.message || 'Execution failed').slice(0, 1000);
    await claimed.save();
    throw err;
  }
};

export const rejectCollectionRequest = async ({ approvalId, clientId, reason = '' }) => {
  const updated = await CollectionApproval.findOneAndUpdate(
    { _id: approvalId, clientId, status: 'pending' },
    {
      $set: {
        status: 'rejected',
        decidedBy: 'client',
        decidedAt: new Date(),
        rejectionReason: String(reason || 'Rejected by client').slice(0, 500),
      },
    },
    { new: true }
  );
  if (!updated) {
    const existing = await CollectionApproval.findOne({ _id: approvalId, clientId });
    if (!existing) throw fail('Approval request not found.', 404, 'APPROVAL_NOT_FOUND');
    throw fail(`Cannot reject approval in status '${existing.status}'.`, 409, 'APPROVAL_FINALIZED');
  }
  const otherPending = await CollectionApproval.countDocuments({
    projectId: updated.projectId,
    status: 'pending',
    _id: { $ne: updated._id },
  });
  if (otherPending === 0) {
    await ResearchProject.updateOne(
      { _id: updated.projectId, status: 'awaiting_approval' },
      { $set: { status: 'awaiting_selection' } }
    );
    await AgentSession.updateMany(
      {
        clientId,
        $or: [
          { 'pendingResume.approvalId': updated._id },
          { 'pendingResume.approvalIds': updated._id },
        ],
      },
      { $set: { runStatus: 'idle', 'pendingResume.status': 'cancelled_by_client' } }
    ).catch(() => {});
  }
  emitUserEvent(String(clientId), 'intelligence:updated', {
    projectId: String(updated.projectId),
    approvalId: String(updated._id),
  });
  return updated;
};

export const cancelCollectionRequest = async ({ approvalId, clientId }) => {
  const updated = await CollectionApproval.findOneAndUpdate(
    { _id: approvalId, clientId, status: 'pending' },
    {
      $set: {
        status: 'cancelled',
        decidedBy: 'client',
        decidedAt: new Date(),
      },
    },
    { new: true }
  );
  if (!updated) throw fail('Pending approval not found or already finalized.', 409, 'APPROVAL_FINALIZED');
  const otherPending = await CollectionApproval.countDocuments({
    projectId: updated.projectId,
    status: 'pending',
    _id: { $ne: updated._id },
  });
  if (otherPending === 0) {
    await ResearchProject.updateOne(
      { _id: updated.projectId, status: 'awaiting_approval' },
      { $set: { status: 'awaiting_selection' } }
    );
    await AgentSession.updateMany(
      {
        clientId,
        $or: [
          { 'pendingResume.approvalId': updated._id },
          { 'pendingResume.approvalIds': updated._id },
        ],
      },
      { $set: { runStatus: 'idle', 'pendingResume.status': 'cancelled_by_client' } }
    ).catch(() => {});
  }
  emitUserEvent(String(clientId), 'intelligence:updated', {
    projectId: String(updated.projectId),
    approvalId: String(updated._id),
  });
  return updated;
};

/**
 * Authoritative server-side timeout processor.
 * Runs in scheduler loop; auto-approves ONLY when opt-in policy & limits still hold,
 * otherwise transitions expired requests safely to 'expired'.
 */
export const processDueCollectionApprovals = async (now = new Date()) => {
  const due = await CollectionApproval.find({
    status: 'pending',
    expiresAt: { $lte: now },
  }).limit(25);

  const summary = { checked: due.length, autoApproved: 0, expired: 0, failed: 0 };

  for (const app of due) {
    try {
      const project = await ResearchProject.findById(app.projectId);
      const canAuto = Boolean(
        project &&
        !project.deletedAt &&
        !['cancelled', 'failed'].includes(project.status) &&
        project.autoApprovePolicy?.enabled === true &&
        app.autoApproveEligible === true &&
        app.largeSpendRequired !== true &&
        app.estimatedCredits <= (project.autoApprovePolicy.spendingLimitCredits ?? 0)
      );

      if (canAuto) {
        await approveCollectionRequest({ approvalId: app._id, clientId: app.clientId, isAutoTimeout: true, now });
        summary.autoApproved += 1;
      } else {
        const res = await CollectionApproval.updateOne(
          { _id: app._id, status: 'pending' },
          { $set: { status: 'expired', decidedBy: 'system', decidedAt: now } }
        );
        if (res.modifiedCount > 0) summary.expired += 1;
        const otherPending = await CollectionApproval.countDocuments({
          projectId: app.projectId,
          status: 'pending',
          _id: { $ne: app._id },
        });
        if (otherPending === 0) {
          await ResearchProject.updateOne(
            { _id: app.projectId, status: 'awaiting_approval' },
            { $set: { status: 'awaiting_selection' } }
          );
          await AgentSession.updateMany(
            {
              clientId: app.clientId,
              $or: [
                { 'pendingResume.approvalId': app._id },
                { 'pendingResume.approvalIds': app._id },
              ],
            },
            { $set: { runStatus: 'idle', 'pendingResume.status': 'cancelled_by_client' } }
          ).catch(() => {});
        }
      }
    } catch (err) {
      summary.failed += 1;
      logger.warn({ err: err.message, approvalId: app._id }, 'Due approval processing failed');
    }
  }
  return summary;
};
