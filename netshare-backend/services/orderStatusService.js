import MarketplaceOrder from '../models/MarketplaceOrder.js';
import Wallet from '../models/Wallet.js';
import CreditTransaction from '../models/CreditTransaction.js';
import AdminLog from '../models/AdminLog.js';
import User from '../models/User.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { dispatchNotificationByEventKey, statusNotification } from './notificationService.js';
import { sendMarketplaceOrderEmail } from './emailService.js';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export const changeOrderStatus = async (id, adminId, status, note = '') => {
  const order = await runTransaction(async session => {
  if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) fail(400, 'Invalid order ID');
  if (!['pending', 'fulfilled', 'cancelled', 'rejected'].includes(status) || typeof note !== 'string' || note.length > 1000) fail(400, 'Invalid order status or note');
  const order = await MarketplaceOrder.findById(id).session(session);
  if (!order) fail(404, 'Marketplace order not found');
  if (order.status === status) return order;
  if (!['pending', 'confirmed', 'processing'].includes(order.status)) fail(409, 'Order already finalized');
  if (order.paymentProvider === 'safepay' && status !== 'fulfilled') {
    fail(409, 'Safepay order cancellations and refunds must be processed through Safepay');
  }
  order.status = status; order.fulfilmentNote = note.trim();
  if (status === 'fulfilled') {
    order.fulfilledBy = adminId;
    order.fulfilledAt = new Date();
    if (order.orderStatus === 'confirmed' || order.orderStatus === 'processing') order.orderStatus = 'completed';
  }
  if (status === 'cancelled' || status === 'rejected') {
    const existingWallet = await Wallet.findOne({ userId: order.userId }).session(session);
    const balanceBefore = Number(existingWallet?.balance || 0);
    const wallet = await Wallet.findOneAndUpdate({ userId: order.userId },
      { $inc: { balance: order.creditsSpent } }, { new: true, session });
    if (!wallet) fail(409, 'Refund wallet not found');
    const balanceAfter = Number(wallet.balance || 0);
    const [transaction] = await CreditTransaction.create([{
      userId: order.userId,
      orderId: order._id,
      category: 'refund',
      type: 'credit',
      amount: order.creditsSpent,
      balanceBefore,
      balanceAfter,
      description: `Refund for marketplace order ${order.orderNumber || id}`,
      status: 'completed',
      idempotencyKey: `order:refund:${id}`,
    }], { session });
    order.refundedAt = new Date(); order.refundedCredits = order.creditsSpent; order.refundTransactionId = transaction._id;
    order.orderStatus = status === 'cancelled' ? 'cancelled' : 'refunded';
    order.paymentStatus = 'refunded';
  }
  await order.save({ session });
  await AdminLog.create([{ adminId, action: 'UPDATE_MARKETPLACE_ORDER', targetType: 'system', targetId: order._id,
    details: `Order ${status}; ${order.fulfilmentNote}` }], { session });
  const usesDedicatedCancellationEmail = ['cancelled', 'rejected'].includes(order.status);
  await statusNotification('order', order, session, { skipEmail: usesDedicatedCancellationEmail });
  return order;
  });
  if (!['cancelled', 'rejected'].includes(order.status)) {
    await dispatchNotificationByEventKey(order.userId, `order:${order._id}:${order.status}`);
  } else {
    const owner = await User.findById(order.userId).select('email').lean().catch(() => null);
    if (owner?.email) {
      await sendMarketplaceOrderEmail(owner.email, {
        eventKind: order.status === 'cancelled' ? 'order_cancelled' : 'order_refunded',
        order,
        extraMessage: order.fulfilmentNote || '',
      }).catch(() => {});
    }
  }
  return order;
};
