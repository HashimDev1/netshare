import Notification from '../models/Notification.js';
import TestingTask from '../models/TestingTask.js';
import TopUpRequest from '../models/TopUpRequest.js';
import WithdrawalRequest from '../models/WithdrawalRequest.js';
import MarketplaceOrder from '../models/MarketplaceOrder.js';
import NodeDevice from '../models/NodeDevice.js';
import { getIO } from './socketService.js';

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
      return id ? `/client/uptime-monitors/${id}` : '/client/uptime-monitors';
    case 'content_monitor':
      return id ? `/client/content-monitors/${id}` : '/client/content-monitors';
    case 'ecommerce_monitor':
      return id ? `/client/ecommerce-monitors/${id}` : '/client/ecommerce-monitors';
    case 'ssl_monitor':
      return id ? `/client/ssl-monitors/${id}` : '/client/ssl-monitors';
    case 'dispute':
      return '/disputes';
    case 'order':
      return '/client/orders';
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

export const notifyOnce = async (event, session = null) => {
  const resolvedLink = event.link || buildNotificationLink(event.relatedType, event.relatedId);
  const insert = {
    ...event,
    link: resolvedLink,
    createdAt: event.createdAt || new Date(),
    updatedAt: new Date(),
  };
  try {
    return await Notification.findOneAndUpdate(
      { userId: event.userId, eventKey: event.eventKey },
      { $setOnInsert: insert },
      { upsert: true, new: true, session, setDefaultsOnInsert: true, timestamps: false }
    );
  } catch (error) {
    if (error.code !== 11000 || session) throw error;
    return Notification.findOne({ userId: event.userId, eventKey: event.eventKey });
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
      await statusNotification(type, record);
      if (type === 'task' && record.assignedNodeId) {
        const node = await NodeDevice.findById(record.assignedNodeId).select('userId').lean();
        if (node && String(node.userId) !== String(record.clientId)) {
          await statusNotification(type, { ...record, userId: node.userId });
        }
      }
    }
  }
};
