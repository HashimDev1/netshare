import Notification from '../models/Notification.js';
import TestingTask from '../models/TestingTask.js';
import TopUpRequest from '../models/TopUpRequest.js';
import WithdrawalRequest from '../models/WithdrawalRequest.js';
import MarketplaceOrder from '../models/MarketplaceOrder.js';
import NodeDevice from '../models/NodeDevice.js';
import User from '../models/User.js';
import { getIO } from './socketService.js';
import { getEmailDeliveryAvailability, sendNotificationEmail } from './emailService.js';

const EMAIL_ELIGIBLE_TYPES = new Set([
  'withdrawal',
  'topup',
  'order',
  'uptime_monitor',
  'regional_uptime_monitor',
  'content_monitor',
  'content_change_monitor',
  'ecommerce_monitor',
  'ssl_monitor',
  'intelligence',
  'intelligence_project',
  'admin_alert',
  'node_warning',
  'dispute',
  'security',
]);

const shouldSendNotificationEmail = (doc) => {
  if (!doc) return false;
  if (EMAIL_ELIGIBLE_TYPES.has(doc.relatedType)) return true;
  if (doc.relatedType === 'task' && [':completed', ':failed'].some((suffix) => String(doc.eventKey || '').endsWith(suffix))) {
    return true;
  }
  return false;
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

    const user = await User.findById(doc.userId).select('email status notificationPreferences').lean();
    if (!user?.email || user.status === 'blocked') {
      await Notification.updateOne({ _id: doc._id }, { $set: { emailStatus: 'skipped' } });
      return null;
    }

    const isCriticalFinancialOrSecurity = ['withdrawal', 'topup', 'order', 'security'].includes(doc.relatedType);
    if (!isCriticalFinancialOrSecurity && user.notificationPreferences?.emailAlerts === false) {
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
      return '/admin';
    case 'node_warning':
      return '/node';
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
    io.to(`client_${uid}`).emit(eventName, payload);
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

export const statusNotification = (relatedType, record, session = null) => notifyOnce({
  userId: record.userId || record.clientId,
  eventKey: `${relatedType}:${record._id}:${record.status}`,
  type: `${relatedType}_status`,
  title: humanTitle(relatedType, record.status),
  relatedType,
  relatedId: record._id,
  link: buildNotificationLink(relatedType, record._id),
  message: `${relatedType === 'topup' ? 'Top-up' : relatedType} ${record._id}: ${record.status}.`,
  createdAt: new Date(),
  updatedAt: new Date(),
}, session);

// Durable-source reconciliation retries missed delivery after crashes and preserves read state.
// Cursor traversal bounds memory; no date cutoff silently discards older pending delivery.
export const reconcileNotifications = async () => {
  for (const [type, model, statuses] of [
    ['task', TestingTask, ['completed', 'settled', 'failed']],
    ['topup', TopUpRequest, ['approved', 'rejected']],
    ['withdrawal', WithdrawalRequest, ['pending', 'approved', 'rejected', 'processed']],
    ['order', MarketplaceOrder, ['pending', 'fulfilled', 'cancelled', 'rejected']],
  ]) {
    for await (const record of model.find({ status: { $in: statuses } }).lean().cursor()) {
      if (type === 'task' && record.status === 'settled') record.status = 'completed';
      const note = await statusNotification(type, record);
      if (note && note.emailStatus == null) {
        await dispatchNotificationEmailOnce(note);
      }
      if (type === 'task' && record.assignedNodeId) {
        const node = await NodeDevice.findById(record.assignedNodeId).select('userId').lean();
        if (node && String(node.userId) !== String(record.clientId)) {
          const nodeNote = await statusNotification(type, { ...record, userId: node.userId });
          if (nodeNote && nodeNote.emailStatus == null) {
            await dispatchNotificationEmailOnce(nodeNote);
          }
        }
      }
    }
  }
};
