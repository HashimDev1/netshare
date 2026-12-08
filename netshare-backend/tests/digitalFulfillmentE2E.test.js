import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../server.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import Cart from '../models/Cart.js';
import MarketplaceProduct from '../models/MarketplaceProduct.js';
import MarketplaceOrder from '../models/MarketplaceOrder.js';
import PaymentEvent from '../models/PaymentEvent.js';
import CreditTransaction from '../models/CreditTransaction.js';
import Notification from '../models/Notification.js';
import AdminLog from '../models/AdminLog.js';
import generateToken from '../utils/generateToken.js';
import { decryptVaultSecret, isEncryptedSecret } from '../lib/digitalVaultCrypto.js';
import { setSafepayClientFactoryForTest } from '../services/paymentProviders/safepayProvider.js';
import { recoverExistingPendingPaidOrders } from '../services/digitalDeliveryService.js';

const runId = `df_e2e_${Date.now()}`;
const WEBHOOK_SECRET = 'whsec_digital_e2e_secret_777';

let customer1, customer2, adminUser;
let token1, token2, tokenAdmin;
let prodDemoSub, prodDemoVoucher, prodCommercialSub;
let createdProductIds = [];
let trackerSeq = 0;
let reporterStateByTracker = new Map();

const signWebhook = (rawJsonString) =>
  crypto.createHmac('sha512', WEBHOOK_SECRET).update(Buffer.from(rawJsonString, 'utf8')).digest('hex');

const installSafepayMock = () => {
  setSafepayClientFactoryForTest((cfg) => ({
    payments: {
      session: {
        setup: vi.fn(async () => {
          trackerSeq += 1;
          const token = `track_${runId}_${trackerSeq}`;
          reporterStateByTracker.set(token, 'TRACKER_STARTED');
          return {
            data: {
              tracker: {
                token,
                state: 'TRACKER_STARTED',
                environment: cfg.environment,
              },
            },
          };
        }),
      },
    },
    client: {
      passport: {
        create: vi.fn(async () => ({ data: `tbt_${runId}_${trackerSeq}` })),
      },
    },
    checkout: {
      createCheckoutUrl: vi.fn(({ env, tracker, tbt, order_id }) =>
        `https://sandbox.api.getsafepay.com/embedded/?env=${env}&tracker=${tracker}&tbt=${tbt}&order_id=${order_id}`
      ),
    },
    reporter: {
      payments: {
        fetch: vi.fn(async (tracker) => ({
          data: {
            tracker: {
              token: tracker,
              state: reporterStateByTracker.get(tracker) || 'TRACKER_STARTED',
            },
          },
        })),
      },
    },
  }));
};

beforeAll(async () => {
  [customer1, customer2, adminUser] = await User.create([
    { name: 'Customer One', email: `${runId}_c1@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
    { name: 'Customer Two', email: `${runId}_c2@test.io`, password: 'Password123!', role: 'node_participant', isVerified: true, status: 'active' },
    { name: 'Fulfill Admin', email: `${runId}_adm@test.io`, password: 'Password123!', role: 'admin', isVerified: true, status: 'active' },
  ]);

  token1 = generateToken(customer1._id);
  token2 = generateToken(customer2._id);
  tokenAdmin = generateToken(adminUser._id);

  await Wallet.create([
    { userId: customer1._id, balance: 2000, spentCredits: 0, earnedCredits: 2000, withdrawableCredits: 0 },
    { userId: customer2._id, balance: 1500, spentCredits: 0, earnedCredits: 1500, withdrawableCredits: 0 },
  ]);

  [prodDemoSub, prodDemoVoucher, prodCommercialSub] = await MarketplaceProduct.create([
    {
      name: `${runId} Demo Subscription`,
      description: 'Automated FYP demo subscription credentials.',
      category: 'subscription',
      fulfillmentType: 'digital_good',
      requiredCredits: 50,
      pricePkr: 500,
      stock: 50,
      status: 'active',
      isDemo: true,
      deliveryInstructions: 'Demo sign-in test instructions.',
    },
    {
      name: `${runId} Demo Voucher`,
      description: 'Automated non-redeemable FYP demo voucher.',
      category: 'voucher',
      fulfillmentType: 'digital_good',
      requiredCredits: 30,
      pricePkr: 300,
      stock: 50,
      status: 'active',
      isDemo: true,
    },
    {
      name: `${runId} Real Commercial License`,
      description: 'Commercial product that must never use demo generator when out of stock.',
      category: 'subscription',
      fulfillmentType: 'digital_good',
      requiredCredits: 100,
      pricePkr: 1000,
      stock: 10,
      status: 'active',
      isDemo: false,
    },
  ]);

  createdProductIds = [prodDemoSub._id, prodDemoVoucher._id, prodCommercialSub._id];
  await Promise.all([Cart.init(), MarketplaceOrder.init(), PaymentEvent.init(), CreditTransaction.init()]);
});

beforeEach(() => {
  process.env.SAFEPAY_ENV = 'sandbox';
  process.env.SAFEPAY_HOST = 'https://sandbox.api.getsafepay.com';
  process.env.SAFEPAY_API_KEY = 'sec_e2e_key';
  process.env.SAFEPAY_SECRET_KEY = 'sk_e2e_secret';
  process.env.SAFEPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
  installSafepayMock();
});

afterEach(() => {
  setSafepayClientFactoryForTest(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  const userIds = [customer1._id, customer2._id, adminUser._id];
  const orders = await MarketplaceOrder.find({ userId: { $in: userIds } }).select('_id').lean();
  const orderIds = orders.map((o) => o._id);

  await PaymentEvent.deleteMany({ orderId: { $in: orderIds } });
  await CreditTransaction.deleteMany({ userId: { $in: userIds } });
  await Notification.deleteMany({ userId: { $in: userIds } });
  await AdminLog.deleteMany({ $or: [{ adminId: { $in: userIds } }, { targetId: { $in: orderIds } }, { targetId: { $in: createdProductIds } }] });
  await MarketplaceOrder.deleteMany({ _id: { $in: orderIds } });
  await Cart.deleteMany({ userId: { $in: userIds } });
  await MarketplaceProduct.deleteMany({ _id: { $in: createdProductIds } });
  await Wallet.deleteMany({ userId: { $in: userIds } });
  await User.deleteMany({ _id: { $in: userIds } });
});

describe('Automatic Digital Delivery & Unique Subscription Credentials (Tests A–I)', () => {
  let orderC1CreditsId;
  let orderC1Credentials;
  let orderC2SafepayId;
  let orderC2Credentials;

  it('Test A & I: Customer 1 purchases demo subscription & voucher from cart using credits, gets unique deliverables, clears cart, and updates transactions/orders', async () => {
    const addSub = await request(app)
      .post('/api/marketplace/cart/items')
      .set('Authorization', `Bearer ${token1}`)
      .send({ productId: String(prodDemoSub._id), quantity: 1 });
    expect([200, 201]).toContain(addSub.status);

    const addVoucher = await request(app)
      .post('/api/marketplace/cart/items')
      .set('Authorization', `Bearer ${token1}`)
      .send({ productId: String(prodDemoVoucher._id), quantity: 1 });
    expect([200, 201]).toContain(addVoucher.status);

    const checkoutRes = await request(app)
      .post('/api/marketplace/checkout-credits')
      .set('Authorization', `Bearer ${token1}`)
      .set('Idempotency-Key', `${runId}_chk_a`)
      .send({ termsAccepted: true });

    expect(checkoutRes.status).toBe(201);
    const createdOrder = checkoutRes.body.order;
    orderC1CreditsId = createdOrder._id;
    expect(createdOrder.paymentStatus).toBe('paid');
    expect(createdOrder.orderStatus).toBe('completed');
    expect(createdOrder.deliveryStatus).toBe('delivered');
    expect(createdOrder.deliveredItems).toHaveLength(2);
    // Secret password/code must stay masked in initial checkout JSON
    expect(createdOrder.deliveredItems[0].loginPassword).toBe('');
    expect(createdOrder.deliveredItems[1].code).toBe('');

    // Verify encrypted at rest in MongoDB
    const rawOrder = await MarketplaceOrder.findById(orderC1CreditsId).lean();
    expect(isEncryptedSecret(rawOrder.deliveredItems[0].loginPassword)).toBe(true);
    expect(isEncryptedSecret(rawOrder.deliveredItems[1].code)).toBe(true);

    // Reveal items as owner with Cache-Control: no-store
    const revealSub = await request(app)
      .post(`/api/marketplace/orders/${orderC1CreditsId}/delivered/${createdOrder.deliveredItems[0]._id}/reveal`)
      .set('Authorization', `Bearer ${token1}`)
      .send({});
    expect(revealSub.status).toBe(200);
    expect(revealSub.headers['cache-control']).toContain('no-store');
    expect(revealSub.body.deliveredItem.loginEmail).toMatch(/^ns-demo-[a-f0-9]+@example\.com$/);
    expect(revealSub.body.deliveredItem.loginPassword).toMatch(/^NsDemo#/);
    expect(revealSub.body.deliveredItem.subscriptionReference).toMatch(/^NS-SUB-/);
    orderC1Credentials = revealSub.body.deliveredItem;

    const revealVoucher = await request(app)
      .post(`/api/marketplace/orders/${orderC1CreditsId}/delivered/${createdOrder.deliveredItems[1]._id}/reveal`)
      .set('Authorization', `Bearer ${token1}`)
      .send({});
    expect(revealVoucher.status).toBe(200);
    expect(revealVoucher.body.deliveredItem.code).toMatch(/^DEMO-NS-/);

    // Cart cleared (Test I)
    const cartAfter = await request(app)
      .get('/api/marketplace/cart')
      .set('Authorization', `Bearer ${token1}`);
    expect(cartAfter.status).toBe(200);
    expect(cartAfter.body.cart.items).toHaveLength(0);

    // My Orders updated & hides secrets cleanly
    const myOrders = await request(app)
      .get('/api/marketplace/my-orders')
      .set('Authorization', `Bearer ${token1}`);
    expect(myOrders.status).toBe(200);
    const listed = myOrders.body.orders.find((o) => String(o._id) === String(orderC1CreditsId));
    expect(listed.deliveryStatus).toBe('delivered');
    expect(listed.deliveredItems[0].loginPassword).toBe('');
  });

  it('Test B: Customer 2 purchases same demo subscription through Safepay sandbox and receives different unique credentials', async () => {
    const chk = await request(app)
      .post('/api/marketplace/checkout')
      .set('Authorization', `Bearer ${token2}`)
      .set('Idempotency-Key', `${runId}_sfp_b`)
      .send({
        termsAccepted: true,
        directItem: { productId: String(prodDemoSub._id), quantity: 1 },
      });
    expect(chk.status).toBe(201);
    const { order, trackerToken } = chk.body;
    orderC2SafepayId = order._id;

    // Frontend verification before gateway confirms -> must remain pending
    const preVerify = await request(app)
      .post(`/api/marketplace/orders/${orderC2SafepayId}/verify`)
      .set('Authorization', `Bearer ${token2}`)
      .send({});
    expect(preVerify.status).toBe(200);
    expect(preVerify.body.verified).toBe(false);

    // Gateway authoritatively completes payment via signed webhook
    const payload = JSON.stringify({
      type: 'payment:created',
      data: { tracker: trackerToken, notification: { amount: '500.00', currency: 'PKR', tracker: trackerToken, state: 'TRACKER_ENDED' } },
    });
    const whRes = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-sfpy-signature', signWebhook(payload))
      .send(payload);
    expect(whRes.status).toBe(200);
    expect(whRes.body.received).toBe(true);

    const detail = await request(app)
      .get(`/api/marketplace/orders/${orderC2SafepayId}?masked=1`)
      .set('Authorization', `Bearer ${token2}`);
    expect(detail.status).toBe(200);
    expect(detail.body.order.paymentStatus).toBe('paid');
    expect(detail.body.order.orderStatus).toBe('completed');
    expect(detail.body.order.deliveryStatus).toBe('delivered');
    expect(detail.body.order.deliveredItems).toHaveLength(1);

    const rev = await request(app)
      .post(`/api/marketplace/orders/${orderC2SafepayId}/delivered/${detail.body.order.deliveredItems[0]._id}/reveal`)
      .set('Authorization', `Bearer ${token2}`)
      .send({});
    expect(rev.status).toBe(200);
    orderC2Credentials = rev.body.deliveredItem;

    // Strict per-customer uniqueness check
    expect(orderC2Credentials.loginEmail).not.toBe(orderC1Credentials.loginEmail);
    expect(orderC2Credentials.loginPassword).not.toBe(orderC1Credentials.loginPassword);
    expect(orderC2Credentials.subscriptionReference).not.toBe(orderC1Credentials.subscriptionReference);
  });

  it('Test C: Customer 1 purchases 2 more units of the same subscription and receives 2 additional distinct credentials', async () => {
    const orderAgain = await request(app)
      .post('/api/marketplace/orders')
      .set('Authorization', `Bearer ${token1}`)
      .send({ productId: String(prodDemoSub._id), quantity: 2 });
    if (orderAgain.status !== 201) {
      throw new Error(`Unexpected ${orderAgain.status}: ${JSON.stringify(orderAgain.body)}`);
    }
    expect(orderAgain.status).toBe(201);
    expect(orderAgain.body.order.deliveryStatus).toBe('delivered');
    expect(orderAgain.body.order.deliveredItems).toHaveLength(2);

    const rawSecond = await MarketplaceOrder.findById(orderAgain.body.order._id).lean();
    const emailU1 = rawSecond.deliveredItems[0].loginEmail;
    const emailU2 = rawSecond.deliveredItems[1].loginEmail;
    const pwU1 = decryptVaultSecret(rawSecond.deliveredItems[0].loginPassword);
    const pwU2 = decryptVaultSecret(rawSecond.deliveredItems[1].loginPassword);

    expect(emailU1).not.toBe(emailU2);
    expect(pwU1).not.toBe(pwU2);
    expect(emailU1).not.toBe(orderC1Credentials.loginEmail);
    expect(emailU2).not.toBe(orderC2Credentials.loginEmail);
  });

  it('Test D & G: Refreshing Order Details returns identical unchanged credentials, receipt omits plaintext secrets, and another customer gets 403 Forbidden', async () => {
    const refresh1 = await request(app)
      .get(`/api/marketplace/orders/${orderC1CreditsId}?masked=1`)
      .set('Authorization', `Bearer ${token1}`);
    const refresh2 = await request(app)
      .get(`/api/marketplace/orders/${orderC1CreditsId}?masked=1`)
      .set('Authorization', `Bearer ${token1}`);
    expect(refresh1.body.order.deliveredItems[0]._id).toBe(refresh2.body.order.deliveredItems[0]._id);
    expect(refresh1.body.order.deliveredItems[0].loginEmail).toBe(orderC1Credentials.loginEmail);
    expect(refresh1.body.order.deliveredItems[0].subscriptionReference).toBe(orderC1Credentials.subscriptionReference);

    // Receipt must not embed sensitive passwords, voucher codes, or plaintext usernames
    const receiptRes = await request(app)
      .get(`/api/marketplace/orders/${orderC1CreditsId}/receipt`)
      .set('Authorization', `Bearer ${token1}`);
    expect(receiptRes.status).toBe(200);
    expect(receiptRes.text).not.toContain(orderC1Credentials.loginEmail);
    expect(receiptRes.text).not.toContain(orderC1Credentials.loginPassword);

    // Cross-customer isolation (Test G)
    const hijackOrder = await request(app)
      .get(`/api/marketplace/orders/${orderC1CreditsId}`)
      .set('Authorization', `Bearer ${token2}`);
    expect(hijackOrder.status).toBe(403);

    const hijackReveal = await request(app)
      .post(`/api/marketplace/orders/${orderC1CreditsId}/delivered/${orderC1Credentials._id}/reveal`)
      .set('Authorization', `Bearer ${token2}`)
      .send({});
    expect(hijackReveal.status).toBe(403);
  });

  it('Test E: Replaying Safepay callback creates zero duplicate orders, zero duplicate ledger transactions, and preserves original credentials', async () => {
    const origOrder = await MarketplaceOrder.findById(orderC2SafepayId).lean();
    const txCountBefore = await CreditTransaction.countDocuments({ orderId: orderC2SafepayId });

    const payload = JSON.stringify({
      type: 'payment:created',
      data: {
        tracker: origOrder.safepayTrackerToken,
        notification: { amount: '500.00', currency: 'PKR', tracker: origOrder.safepayTrackerToken, state: 'TRACKER_ENDED' },
      },
    });
    const replayRes = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-sfpy-signature', signWebhook(payload))
      .send(payload);
    expect(replayRes.status).toBe(200);

    const txCountAfter = await CreditTransaction.countDocuments({ orderId: orderC2SafepayId });
    expect(txCountAfter).toBe(txCountBefore);

    const afterOrder = await MarketplaceOrder.findById(orderC2SafepayId).lean();
    expect(afterOrder.deliveredItems).toHaveLength(1);
    expect(afterOrder.deliveredItems[0].loginEmail).toBe(orderC2Credentials.loginEmail);
    expect(afterOrder.deliveredItems[0].subscriptionReference).toBe(orderC2Credentials.subscriptionReference);
  });

  it('Test F: Recovers an existing paid pending demo order cleanly without charging customer again, plus admin Retry Fulfillment', async () => {
    const stuckOrder = await MarketplaceOrder.create({
      orderNumber: `NS-ORD-${runId}-STUCK`,
      userId: customer1._id,
      productId: prodDemoSub._id,
      productName: prodDemoSub.name,
      items: [{
        productId: prodDemoSub._id,
        name: prodDemoSub.name,
        category: 'subscription',
        fulfillmentType: 'digital_good',
        quantity: 1,
        unitPricePkr: 500,
        unitPriceMinor: 50000,
        subtotalPkr: 500,
        subtotalMinor: 50000,
      }],
      creditsSpent: 50,
      currency: 'CREDITS',
      paymentProvider: 'credits',
      paymentStatus: 'paid',
      paidAt: new Date(),
      orderStatus: 'confirmed',
      status: 'pending',
      deliveryStatus: 'pending_delivery',
      isDemoOrder: true,
    });

    const walletBefore = await Wallet.findOne({ userId: customer1._id }).lean();
    const txBefore = await CreditTransaction.countDocuments({ userId: customer1._id });

    // Recover via admin Retry Fulfillment endpoint
    const retryRes = await request(app)
      .post(`/api/marketplace/admin/orders/${stuckOrder._id}/retry-fulfillment`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({});
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.assignedNowCount).toBe(1);
    expect(retryRes.body.deliveryStatus).toBe('delivered');
    expect(retryRes.body.order.orderStatus).toBe('completed');

    // Second stuck order via recoverExistingPendingPaidOrders()
    const stuckOrder2 = await MarketplaceOrder.create({
      orderNumber: `NS-ORD-${runId}-STUCK2`,
      userId: customer2._id,
      productId: prodDemoVoucher._id,
      productName: prodDemoVoucher.name,
      items: [{
        productId: prodDemoVoucher._id,
        name: prodDemoVoucher.name,
        category: 'voucher',
        fulfillmentType: 'digital_good',
        quantity: 1,
        unitPricePkr: 300,
        unitPriceMinor: 30000,
        subtotalPkr: 300,
        subtotalMinor: 30000,
      }],
      creditsSpent: 0,
      totalPkr: 300,
      totalMinor: 30000,
      currency: 'PKR',
      paymentProvider: 'safepay',
      safepayEnvironment: 'sandbox',
      paymentStatus: 'paid',
      paidAt: new Date(),
      orderStatus: 'confirmed',
      status: 'confirmed',
      deliveryStatus: 'pending_delivery',
      isDemoOrder: true,
    });

    const batchOut = await recoverExistingPendingPaidOrders({ allowEmail: false });
    expect(batchOut.recovered.some((r) => String(r.orderId) === String(stuckOrder2._id))).toBe(true);

    const walletAfter = await Wallet.findOne({ userId: customer1._id }).lean();
    const txAfter = await CreditTransaction.countDocuments({ userId: customer1._id });
    expect(walletAfter.balance).toBe(walletBefore.balance);
    expect(txAfter).toBe(txBefore);
  });

  it('Test H: Genuine commercial product without inventory keeps pending_delivery, never generates fake credentials, and notifies admins', async () => {
    const commRes = await request(app)
      .post('/api/marketplace/orders')
      .set('Authorization', `Bearer ${token1}`)
      .send({ productId: String(prodCommercialSub._id), quantity: 1 });

    expect(commRes.status).toBe(201);
    const commOrder = commRes.body.order;
    expect(commOrder.paymentStatus).toBe('paid');
    expect(commOrder.orderStatus).toBe('confirmed');
    expect(commOrder.deliveryStatus).toBe('pending_delivery');
    expect(commOrder.deliveredItems).toHaveLength(0);
    expect(commOrder.isDemoOrder).toBe(false);

    const adminNotif = await Notification.findOne({
      userId: adminUser._id,
      relatedId: commOrder._id,
    }).lean();
    expect(adminNotif).toBeTruthy();
    expect(adminNotif.title).toContain('Commercial Digital Inventory');
  });
});
