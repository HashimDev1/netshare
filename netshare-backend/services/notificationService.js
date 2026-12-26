import Notification from '../models/Notification.js';
import TestingTask from '../models/TestingTask.js';
import TopUpRequest from '../models/TopUpRequest.js';
import WithdrawalRequest from '../models/WithdrawalRequest.js';
import MarketplaceOrder from '../models/MarketplaceOrder.js';
import NodeDevice from '../models/NodeDevice.js';
import User from '../models/User.js';
import { getIO } from './socketService.js';
import { getEmailDeliveryAvailability, sendNotificationEmail } from './emailService.js';
import { DEFAULT_NOTIFICATION_PREFERENCES, resolveNotificationPreferences } from '../utils/publicUser.js';

export { DEFAULT_NOTIFICATION_PREFERENCES, resolveNotificationPreferences };

const OPTIONAL_EMAIL_MAX_AGE_MS = 15 * 60 * 1000;
const RECONCILE_FINANCIAL_LOOKBACK_MS = 24 * 60 * 60 * 1000;

const CRITICAL_TRANSACTIONAL_TYPES = new Set([
  'withdrawal',
  'topup',
  'order',
  'security',
]);

const EMAIL_ELIGIBLE_TYPES = new Set([
  'withdrawal',
  'topup',
  'order',
  'security',
  'task',
  'uptime_monitor',
  'regional_uptime_monitor',
  'content_monitor',
  'content_change_monitor',
  'ecommerce_monitor',
  'ssl_monitor',
  'intelligence',
  'intelligence_project',
  'monitoring_summary',
  'admin_alert',
  'node_warning',
  'dispute',
]);

const isTaskCompletionNotification = (doc) =>
  doc?.relatedType === 'task' && (
    String(doc.eventKey || '').endsWith(':completed') ||
    String(doc.eventKey || '').endsWith(':settled')
  );

const isTaskFailureNotification = (doc) =>
  doc?.relatedType === 'task' && String(doc.eventKey || '').endsWith(':failed');

const shouldSendNotificationEmail = (doc) => {
  if (!doc || doc.emailStatus === 'skipped') return false;
  if (doc.relatedType === 'task') {
    return isTaskCompletionNotification(doc) || isTaskFailureNotification(doc);
  }
  return EMAIL_ELIGIBLE_TYPES.has(doc.relatedType);
};

const isOptionalEmailEnabledForUser = (doc, rawPrefs) => {
  const prefs = resolveNotificationPreferences(rawPrefs);
  if (!prefs.emailAlerts) return false;

  if (doc.relatedType === 'task') {
    if (isTaskCompletionNotification(doc)) return prefs.taskCompletionEmails;
    if (isTaskFailureNotification(doc)) return prefs.taskFailureEmails;
    return false;
  }
  if (doc.relatedType === 'intelligence' || doc.relatedType === 'intelligence_project') {
    return prefs.researchProjectEmails;
  }
  if (doc.relatedType === 'ecommerce_monitor') {
    return prefs.priceAlertEmails;
  }
  if (doc.relatedType === 'uptime_monitor' || doc.relatedType === 'regional_uptime_monitor') {
    return prefs.uptimeAlertEmails;
  }
  if (doc.relatedType === 'content_monitor' || doc.relatedType === 'content_change_monitor') {
    // With the morning email, page changes come once a day and not one by one.
    return prefs.contentChangeEmails && !prefs.monitoringSummaryEmails;
  }
  if (doc.relatedType === 'ssl_monitor') {
    return prefs.sslAlertEmails;
  }
  if (doc.relatedType === 'monitoring_summary') {
    return prefs.monitoringSummaryEmails;
  }
  return true;
};

/**
 * Dispatches at most one notification email per persisted Notification eventKey.
 * Uses an atomic findOneAndUpdate claim so retries never send duplicates.
 */
export const dispatchNotificationEmailOnce = async (doc) => {
  try {
    if (!doc?._id || !shouldSendNotificationEmail(doc)) return null;
    const emailAvailability = getEmailDeliveryAvailability();
    if (!emailAvailability.available) return null;

    const claimed = await Notification.findOneAndUpdate(
      { _id: doc._id, emailStatus: null },
      { $set: { emailStatus: 'pending' } },
      { new: true }
    );
    if (!claimed) return null;

    const isCriticalFinancialOrSecurity = CRITICAL_TRANSACTIONAL_TYPES.has(claimed.relatedType);
    const createdAtMs = claimed.createdAt ? new Date(claimed.createdAt).getTime() : Date.now();
    if (!isCriticalFinancialOrSecurity && Number.isFinite(createdAtMs) && (Date.now() - createdAtMs) > OPTIONAL_EMAIL_MAX_AGE_MS) {
      await Notification.updateOne({ _id: doc._id }, { $set: { emailStatus: 'skipped' } });
      return null;
    }

    const user = await User.findById(doc.userId).select('email status notificationPreferences').lean();
    if (!user?.email || user.status === 'blocked') {
      await Notification.updateOne({ _id: doc._id }, { $set: { emailStatus: 'skipped' } });
      return null;
    }

    if (!isCriticalFinancialOrSecurity && !isOptionalEmailEnabledForUser(claimed, user.notificationPreferences)) {
      await Notification.updateOne({ _id: doc._id }, { $set: { emailStatus: 'skipped' } });
      return null;
    }

    const result = await sendNotificationEmail(user.email, claimed);
    const accepted = Boolean(result?.acceptedByEmailProvider ?? result?.acceptedBySmtp);
    await Notification.updateOne(
      { _id: doc._id },
      {
        $set: {
          emailStatus: accepted ? 'accepted' : 'failed',
          emailMessageId: result.messageId || null,
          emailSentAt: new Date(),
          emailError: accepted ? null : 'Recipient rejected by email provider',
        },
      }
    );
    return result;
  } catch (err) {
    if (doc?._id) {
      await Notification.updateOne(
        { _id: doc._id },
        { $set: { emailStatus: 'failed', emailError: String(err.message || 'SMTP failure').slice(0, 300) } }
      ).catch(() => {});
    }
    return null;
  }
};

export const buildNotificationLink = (relatedType, relatedId) => {
  const id = relatedId ? String(relatedId) : '';
  switch (relatedType) {
    case 'task':
      return id ? `/client/tasks/${id}` : '/client/tasks';
    case 'topup':
    case 'withdrawal':
    case 'wallet':
      return '/client/wallet';
    case 'uptime_monitor':
    case 'regional_uptime_monitor':
      return id ? `/client/uptime-monitors/${id}` : '/client/uptime-monitors';
    case 'content_monitor':
    case 'content_change_monitor':
      return id ? `/client/content-monitors/${id}` : '/client/content-monitors';
    case 'ecommerce_monitor':
      return id ? `/client/ecommerce-monitors/${id}` : '/client/ecommerce-monitors';
    case 'ssl_monitor':
      return id ? `/client/ssl-monitors/${id}` : '/client/ssl-monitors';
    case 'dispute':
      return '/disputes';
    case 'order':
      return '/client/orders';
    case 'intelligence_project':
    case 'intelligence':
      return '/client/agent';
    case 'admin_alert':
    case 'alert':
      return '/admin';
    case 'node_warning':
    case 'node':
      return '/node';
    case 'node_earnings':
      return '/node/wallet';
    default:
      return '/client/notifications';
  }
};

export const emitUserEvent = (userId, eventName, payload = {}) => {
  try {
    const io = getIO();
    if (!io || !userId) return false;
    const uid = String(userId);
    io.to(`user_${uid}`).emit(eventName, payload);
    return true;
  } catch {
    return false;
  }
};

export const emitNodeAvailabilityUpdate = (node) => {
  try {
    const io = getIO();
    if (!io || !node) return false;
    const nodeId = String(node._id || node.nodeId || '');
    if (!nodeId) return false;
    const maxConcurrent = Number(node.maxConcurrentTasks) || 1;
    const activeTasks = Math.max(0, Number(node.currentActiveTasks) || 0);
    const payload = {
      nodeId,
      status: node.status,
      currentActiveTasks: activeTasks,
      maxConcurrentTasks: maxConcurrent,
      availableSlots: Math.max(0, maxConcurrent - activeTasks),
      timestamp: new Date().toISOString(),
    };
    if (typeof io.to === 'function') {
      io.to('admin_room')?.emit?.('node_status_change', payload);
      io.to(`node_${nodeId}`)?.emit?.('node_status_change', payload);
      io.to(`node_watch_${nodeId}`)?.emit?.('node_status_change', payload);
    }
    if (typeof io.emit === 'function') {
      io.emit('global_node_status', payload);
      io.emit('availability_updated', payload);
    }
    return true;
  } catch {
    return false;
  }
};

export const notifyOnce = async (event, session = null) => {
  const { skipEmail = false, ...restEvent } = event;
  const resolvedLink = restEvent.link || buildNotificationLink(restEvent.relatedType, restEvent.relatedId);
  const insert = {
    ...restEvent,
    ...(skipEmail ? { emailStatus: 'skipped' } : {}),
    link: resolvedLink,
    createdAt: restEvent.createdAt || new Date(),
    updatedAt: new Date(),
  };
  try {
    const doc = await Notification.findOneAndUpdate(
      { userId: event.userId, eventKey: event.eventKey },
      { $setOnInsert: insert },
      { upsert: true, new: true, session, setDefaultsOnInsert: true, timestamps: false }
    );
    if (doc && !session) {
      void dispatchNotificationEmailOnce(doc);
    }
    return doc;
  } catch (error) {
    if (error.code !== 11000 || session) throw error;
    return Notification.findOne({ userId: event.userId, eventKey: event.eventKey });
  }
};

export const dispatchNotificationByEventKey = async (userId, eventKey) => {
  try {
    if (!userId || !eventKey) return null;
    const doc = await Notification.findOne({ userId, eventKey });
    if (!doc) return null;
    return await dispatchNotificationEmailOnce(doc);
  } catch {
    return null;
  }
};

export const notifyAndPush = async (event) => {
  const doc = await notifyOnce(event);
  if (doc) {
    emitUserEvent(event.userId, 'notification:new', {
      _id: doc._id,
      type: doc.type,
      title: doc.title || null,
      message: doc.message,
      link: doc.link || buildNotificationLink(doc.relatedType, doc.relatedId),
      relatedType: doc.relatedType,
      relatedId: doc.relatedId,
      status: doc.status,
      createdAt: doc.createdAt,
    });
  }
  return doc;
};

const humanTitle = (relatedType, status) => {
  const label = relatedType === 'topup' ? 'Top-up'
    : relatedType === 'task' ? 'Task'
      : relatedType === 'withdrawal' ? 'Withdrawal'
        : relatedType === 'order' ? 'Order'
          : relatedType === 'dispute' ? 'Dispute'
            : relatedType;
  return `${label} ${status}`;
};

export const statusNotification = (relatedType, record, session = null, options = {}) => notifyOnce({
  userId: record.userId || record.clientId,
  eventKey: `${relatedType}:${record._id}:${record.status}`,
  type: `${relatedType}_status`,
  title: humanTitle(relatedType, record.status),
  relatedType,
  relatedId: record._id,
  link: buildNotificationLink(relatedType, record._id),
  message: `${relatedType === 'topup' ? 'Top-up' : relatedType} ${record._id}: ${record.status}.`,
  skipEmail: Boolean(options?.skipEmail),
  createdAt: new Date(),
  updatedAt: new Date(),
}, session);

// Bounded crash-recovery reconciliation: only recent records within lookback windows are scanned
// so restarts or node reconnections never flood historical notifications or re-send backlog emails.
// Node participants receive strictly node-scoped earnings/account notifications, never client task links.
export const reconcileNotifications = async () => {
  const nowMs = Date.now();
  const recentTaskCutoff = new Date(nowMs - OPTIONAL_EMAIL_MAX_AGE_MS);
  const recentFinancialCutoff = new Date(nowMs - RECONCILE_FINANCIAL_LOOKBACK_MS);

  for (const [type, model, query, skipEmail] of [
    [
      'task',
      TestingTask,
      {
        status: { $in: ['completed', 'settled', 'failed'] },
        updatedAt: { $gte: recentTaskCutoff },
        regionalUptimeRunId: null,
        uptimeAlarmId: null,
        contentChangeRunId: null,
        ecommerceObservationId: null,
        sslCertificateRunId: null,
        intelligenceProjectId: null,
      },
      true,
    ],
    ['topup', TopUpRequest, { status: { $in: ['approved', 'rejected'] }, updatedAt: { $gte: recentFinancialCutoff } }, false],
    ['withdrawal', WithdrawalRequest, { status: { $in: ['pending', 'approved', 'rejected', 'processed'] }, updatedAt: { $gte: recentFinancialCutoff } }, false],
    ['order', MarketplaceOrder, { status: { $in: ['pending', 'fulfilled', 'cancelled', 'rejected'] }, updatedAt: { $gte: recentFinancialCutoff } }, false],
  ]) {
    for await (const record of model.find(query).lean().cursor()) {
      if (type === 'task' && record.status === 'settled') record.status = 'completed';
      const note = await statusNotification(type, record, null, { skipEmail });
      if (note && !skipEmail && note.emailStatus == null) {
        await dispatchNotificationEmailOnce(note);
      }
    }
  }
};
