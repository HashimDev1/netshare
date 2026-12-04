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
import { createRegionalUptimeMonitor } from './regionalUptimeMonitorService.js';
import { createContentChangeMonitor } from './contentChangeMonitorService.js';
import { createEcommerceMonitor } from './ecommerceMonitorService.js';
import { createSslCertificateMonitor } from './sslCertificateMonitorService.js';
import { notifyAndPush, emitUserEvent } from './notificationService.js';
import logger from '../lib/logger.js';

export const APPROVAL_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes authoritative server time

const fail = (message, status = 400, code = 'INVALID_APPROVAL') =>
  Object.assign(new Error(message), { status, statusCode: status, code, isOperational: true });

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
  const isFrontierAction = !['create_monitor', 'page_inspect', 'ssl_check'].includes(actionType);
  let validatedServiceTarget = null;

  if (actionType === 'page_inspect') {
    if (!isBrowserPageInspectAvailable(config.browserPageInspectEnabled)) {
      throw fail('Browser Page Inspection service is unavailable on this deployment.', 404, 'SERVICE_UNAVAILABLE');
    }
    validatedServiceTarget = await validatePublicCollectionUrl(monitorConfig?.targetUrl || project.startUrl, { allowHttp: true });
    if (!validatedServiceTarget.valid) throw fail(validatedServiceTarget.reason, 400, 'SECURITY_REJECTED');
  } else if (actionType === 'ssl_check') {
    if (config.sslCertificateMonitorEnabled !== true) {
      throw fail('SSL Certificate Verification service is unavailable on this deployment.', 404, 'SERVICE_UNAVAILABLE');
    }
    validatedServiceTarget = await validatePublicCollectionUrl(monitorConfig?.targetUrl || project.startUrl, { allowHttp: false });
    if (!validatedServiceTarget.valid) throw fail(validatedServiceTarget.reason, 400, 'SECURITY_REJECTED');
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
    : unitEstimatedCredits * itemCount;

  const remainingProjectBudget = Math.max(0, project.maxCreditBudget - project.spentCredits - project.reservedCredits);
  if (actionType !== 'create_monitor' && estimatedCredits > remainingProjectBudget) {
    throw fail(
      `Estimated cost (${estimatedCredits} credits) exceeds remaining project budget (${remainingProjectBudget} credits).`,
      400,
      'BUDGET_EXCEEDED'
    );
  }

  const wallet = await Wallet.findOne({ userId: clientId });
  if (!wallet || wallet.balance < estimatedCredits) {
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

  const project = await ResearchProject.findOne({ _id: existing.projectId, clientId, deletedAt: null });
  if (!project) throw fail('Associated project not found.', 404, 'PROJECT_NOT_FOUND');

  if (isAutoTimeout) {
    if (!project.autoApprovePolicy?.enabled || !existing.autoApproveEligible || existing.largeSpendRequired) {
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
  const remainingBudget = Math.max(0, project.maxCreditBudget - project.spentCredits - project.reservedCredits);
  if (existing.actionType !== 'create_monitor' && existing.estimatedCredits > remainingBudget) {
    throw fail('Project budget is exhausted or insufficient for this approval.', 400, 'BUDGET_EXCEEDED');
  }
  const wallet = await Wallet.findOne({ userId: clientId });
  if (!wallet || wallet.balance < existing.estimatedCredits) {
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
      const kind = cfg.kind || 'ecommerce';
      const idempotencyKey = `intel_${claimed._id}`;
      let monitorRes;
      if (kind === 'uptime') monitorRes = await createRegionalUptimeMonitor({ clientId, input: cfg, idempotencyKey });
      else if (kind === 'content_change') monitorRes = await createContentChangeMonitor({ clientId, input: cfg, idempotencyKey });
      else if (kind === 'ssl') monitorRes = await createSslCertificateMonitor({ clientId, input: cfg, idempotencyKey });
      else monitorRes = await createEcommerceMonitor({ clientId, input: cfg, idempotencyKey });
      summary = { kind, monitorId: String(monitorRes._id || monitorRes.monitor?._id || '') };
    } else if (claimed.actionType === 'page_inspect' || claimed.actionType === 'ssl_check') {
      const cfg = claimed.monitorConfig || {};
      summary = await queueAndDispatchProjectServiceTask({
        projectId: project._id,
        clientId,
        serviceType: claimed.actionType === 'page_inspect' ? BROWSER_PAGE_INSPECT : SSL_CERTIFICATE_CHECK,
        targetUrl: cfg.targetUrl || project.startUrl,
        targetRegion: cfg.targetRegion || project.targetRegion,
        browserPageInspect: cfg.captureScreenshot !== undefined ? { captureScreenshot: Boolean(cfg.captureScreenshot) } : null,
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
      });
    }

    claimed.executionDispatchedAt = new Date();
    claimed.executionSummary = summary;
    await claimed.save();

    if (claimed.agentSessionId && (summary?.dispatchedTasks?.length || 0) > 0) {
      await AgentSession.updateOne(
        { _id: claimed.agentSessionId, clientId },
        {
          $set: { runStatus: 'collecting' },
          $push: {
            liveActivity: {
              phase: 'collecting',
              label: `Approval granted — collecting ${claimed.frontierItemIds?.length || 1} page(s) on Android network`,
              status: 'running',
              toolName: 'CollectWebPage',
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
  await ResearchProject.updateOne(
    { _id: updated.projectId, status: 'awaiting_approval' },
    { $set: { status: 'awaiting_selection' } }
  );
  await AgentSession.updateMany(
    { projectId: updated.projectId, 'pendingResume.approvalId': updated._id },
    { $set: { runStatus: 'idle', 'pendingResume.status': 'cancelled_by_client' } }
  ).catch(() => {});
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
  await ResearchProject.updateOne(
    { _id: updated.projectId, status: 'awaiting_approval' },
    { $set: { status: 'awaiting_selection' } }
  );
  await AgentSession.updateMany(
    { projectId: updated.projectId, 'pendingResume.approvalId': updated._id },
    { $set: { runStatus: 'idle', 'pendingResume.status': 'cancelled_by_client' } }
  ).catch(() => {});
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
        await ResearchProject.updateOne(
          { _id: app.projectId, status: 'awaiting_approval' },
          { $set: { status: 'awaiting_selection' } }
        );
        await AgentSession.updateMany(
          { projectId: app.projectId, 'pendingResume.approvalId': app._id },
          { $set: { runStatus: 'idle', 'pendingResume.status': 'cancelled_by_client' } }
        ).catch(() => {});
      }
    } catch (err) {
      summary.failed += 1;
      logger.warn({ err: err.message, approvalId: app._id }, 'Due approval processing failed');
    }
  }
  return summary;
};
