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
import TestingTask from '../models/TestingTask.js';
import Notification from '../models/Notification.js';
import AdminLog from '../models/AdminLog.js';
import generateToken from '../utils/generateToken.js';
import {
  setSafepayClientFactoryForTest,
  toMinorUnits,
  fromMinorUnits,
} from '../services/paymentProviders/safepayProvider.js';
import { getMemoryQueue } from '../services/taskQueueService.js';

const runId = `sfpy_${Date.now()}`;
const WEBHOOK_SECRET = 'whsec_test_safepay_sandbox_secret_12345';

let clientA, clientB, nodeUser, adminUser;
let tokenClientA, tokenClientB, tokenAdmin;
let prodTopup, prodTaskSvc, prodSingleFixed, prodDisabled;
let trackerCounter = 0;
let passportCounter = 0;
let mockTrackerReports = new Map();
let capturedSessionPayloads = [];

const signWebhook = (rawJsonString, secret = WEBHOOK_SECRET) =>
  crypto.createHmac('sha512', secret).update(Buffer.from(rawJsonString, 'utf8')).digest('hex');

const installSafepayMock = () => {
  setSafepayClientFactoryForTest((cfg) => ({
    payments: {
      session: {
        setup: vi.fn(async (payload) => {
          capturedSessionPayloads.push(payload);
          trackerCounter += 1;
          const token = `track_${runId}_${trackerCounter}`;
          mockTrackerReports.set(token, {
            data: {
              tracker: {
                token,
                state: 'TRACKER_STARTED',
                purchase_totals: {
                  quote_amount: { currency: payload.currency, amount: payload.amount },
                },
              },
            },
          });
          return {
            data: {
              tracker: { token, state: 'TRACKER_STARTED', environment: cfg.environment },
            },
          };
        }),
      },
    },
    client: {
      passport: {
        create: vi.fn(async () => {
          passportCounter += 1;
          return { data: `tbt_${runId}_${trackerCounter}_${passportCounter}` };
        }),
      },
    },
    checkout: {
      createCheckoutUrl: vi.fn(({ env, tracker, tbt, source, order_id, redirect_url, cancel_url }) =>
        `https://sandbox.api.getsafepay.com/embedded/?env=${env}&source=${source}&tracker=${tracker}&tbt=${encodeURIComponent(tbt)}&order_id=${order_id}&redirect_url=${encodeURIComponent(redirect_url)}&cancel_url=${encodeURIComponent(cancel_url)}`
      ),
    },
    reporter: {
      payments: {
        fetch: vi.fn(async (trackerToken) => {
          return (
            mockTrackerReports.get(trackerToken) || {
              data: { tracker: { token: trackerToken, state: 'TRACKER_STARTED' } },
            }
          );
        }),
      },
    },
  }));
};

beforeAll(async () => {
  [clientA, clientB, nodeUser, adminUser] = await User.create([
    { name: 'Market Client A', email: `${runId}_ca@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
    { name: 'Market Client B', email: `${runId}_cb@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
    { name: 'Market Node', email: `${runId}_n@test.io`, password: 'Password123!', role: 'node_participant', isVerified: true, status: 'active' },
    { name: 'Market Admin', email: `${runId}_adm@test.io`, password: 'Password123!', role: 'admin', isVerified: true, status: 'active' },
  ]);

  tokenClientA = generateToken(clientA._id);
  tokenClientB = generateToken(clientB._id);
  tokenAdmin = generateToken(adminUser._id);

  await Wallet.create([
    { userId: clientA._id, balance: 100, spentCredits: 0, earnedCredits: 0 },
    { userId: clientB._id, balance: 50, spentCredits: 0, earnedCredits: 0 },
    { userId: nodeUser._id, balance: 0, spentCredits: 0, earnedCredits: 0, withdrawableCredits: 0 },
  ]);

  [prodTopup, prodTaskSvc, prodSingleFixed, prodDisabled] = await MarketplaceProduct.create([
    {
      name: `${runId} Credit Starter Pack`,
      description: 'Adds 250 spendable NetShare credits on verified PKR payment.',
      category: 'credit_pack',
      fulfillmentType: 'credit_topup',
      requiredCredits: 250,
      pricePkr: 500,
      creditGrant: 250,
      allowsQuantity: true,
      maxQuantity: 5,
      stock: 10,
      commissionBps: 2000,
      status: 'active',
    },
    {
      name: `${runId} Regional Performance Run`,
      description: 'Launches an automated performance check when paid via Safepay.',
      category: 'testing_service',
      fulfillmentType: 'task_service',
      serviceType: 'performance_testing',
      requiredCredits: 100,
      pricePkr: 1200,
      creditGrant: 25,
      allowsQuantity: true,
      maxQuantity: 10,
      requiresTargetConfig: true,
      stock: 10,
      commissionBps: 1500,
      status: 'active',
    },
    {
      name: `${runId} Fixed Enterprise Audit`,
      description: 'Single-quantity consultation bundle.',
      category: 'digital_tool',
      fulfillmentType: 'digital_good',
      requiredCredits: 300,
      pricePkr: 3000,
      allowsQuantity: false,
      stock: 3,
      commissionBps: 1000,
      status: 'active',
    },
    {
      name: `${runId} Disabled Listing`,
      description: 'Not available for purchase.',
      category: 'other',
      requiredCredits: 100,
      pricePkr: 100,
      stock: 5,
      status: 'inactive',
    },
  ]);

  await Promise.all([Cart.init(), MarketplaceOrder.init(), PaymentEvent.init(), CreditTransaction.init()]);
});

beforeEach(() => {
  process.env.SAFEPAY_ENV = 'sandbox';
  process.env.SAFEPAY_HOST = 'https://sandbox.api.getsafepay.com';
  process.env.SAFEPAY_API_KEY = 'sec_test_api_key_123';
  process.env.SAFEPAY_SECRET_KEY = 'sk_test_secret_key_123';
  process.env.SAFEPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
  capturedSessionPayloads = [];
  mockTrackerReports = new Map();
  installSafepayMock();
});

afterEach(() => {
  setSafepayClientFactoryForTest(null);
});

afterAll(async () => {
  const userIds = [clientA._id, clientB._id, nodeUser._id, adminUser._id];
  const orders = await MarketplaceOrder.find({ userId: { $in: userIds } }).select('_id').lean();
  const orderIds = orders.map((o) => o._id);

  const memQueue = getMemoryQueue();
  memQueue.jobs = [];

  await PaymentEvent.deleteMany({ orderId: { $in: orderIds } });
  await CreditTransaction.deleteMany({ userId: { $in: userIds } });
  await TestingTask.deleteMany({ clientId: { $in: userIds } });
  await Notification.deleteMany({ userId: { $in: userIds } });
  await AdminLog.deleteMany({ $or: [{ adminId: { $in: userIds } }, { targetId: { $in: orderIds } }] });
  await MarketplaceOrder.deleteMany({ _id: { $in: orderIds } });
  await Cart.deleteMany({ userId: { $in: userIds } });
  await MarketplaceProduct.deleteMany({ _id: { $in: [prodTopup._id, prodTaskSvc._id, prodSingleFixed._id, prodDisabled._id] } });
  await Wallet.deleteMany({ userId: { $in: userIds } });
  await User.deleteMany({ _id: { $in: userIds } });
});

describe('Marketplace Cart, Order Management, Safepay Checkout & Webhooks', () => {
  it('converts PKR and multi-exponent currencies safely using exact integer minor units', () => {
    expect(toMinorUnits(500, 'PKR')).toBe(50000);
    expect(toMinorUnits(19.99, 'USD')).toBe(1999);
    expect(toMinorUnits(1500, 'JPY')).toBe(1500);
    expect(toMinorUnits(2.5, 'KWD')).toBe(2500);
    expect(fromMinorUnits(50000, 'PKR')).toBe(500);
    expect(fromMinorUnits(1500, 'JPY')).toBe(1500);
  });

  it('supports cart add, quantity adjustment rules, separate config lines, item removal, isolation & restoration', async () => {
    // Reject invalid service ID & disabled service
    expect((await request(app).post('/api/marketplace/cart/items').set('Authorization', `Bearer ${tokenClientA}`).send({ productId: 'not-an-id', quantity: 1 })).status).toBe(400);
    expect((await request(app).post('/api/marketplace/cart/items').set('Authorization', `Bearer ${tokenClientA}`).send({ productId: prodDisabled._id, quantity: 1 })).status).toBe(409);

    // Reject quantity > 1 for fixed quantity product
    expect((await request(app).post('/api/marketplace/cart/items').set('Authorization', `Bearer ${tokenClientA}`).send({ productId: prodSingleFixed._id, quantity: 2 })).status).toBe(400);

    // Add valid item + increment qty + separate config lines
    const add1 = await request(app)
      .post('/api/marketplace/cart/items')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .send({ productId: prodTopup._id, quantity: 1, unitPricePkr: 1 /* client price ignored */ });
    expect(add1.status).toBe(201);
    expect(add1.body.cart.totalPkr).toBe(500);
    expect(add1.body.cart.totalMinor).toBe(50000);

    // Add two distinct configurations of the task service -> must remain separate lines
    const cfgA = await request(app)
      .post('/api/marketplace/cart/items')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .send({ productId: prodTaskSvc._id, quantity: 1, config: { targetUrl: 'https://example.com/a', targetRegion: 'Pakistan' } });
    expect(cfgA.status).toBe(201);
    expect(cfgA.body.cart.lineCount).toBe(2);

    const cfgB = await request(app)
      .post('/api/marketplace/cart/items')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .send({ productId: prodTaskSvc._id, quantity: 1, config: { targetUrl: 'https://example.com/b', targetRegion: 'Pakistan' } });
    expect(cfgB.status).toBe(201);
    expect(cfgB.body.cart.lineCount).toBe(3);

    // Update quantity on first item
    const topupItemId = cfgB.body.cart.items.find((i) => i.productId === String(prodTopup._id)).itemId;
    const upd = await request(app)
      .patch(`/api/marketplace/cart/items/${topupItemId}`)
      .set('Authorization', `Bearer ${tokenClientA}`)
      .send({ quantity: 2 });
    expect(upd.status).toBe(200);
    expect(upd.body.cart.totalPkr).toBe(2 * 500 + 2 * 1200);

    // Client B cannot access or delete Client A's cart
    expect((await request(app).get('/api/marketplace/cart').set('Authorization', `Bearer ${tokenClientB}`)).body.cart.lineCount).toBe(0);
    expect((await request(app).delete(`/api/marketplace/cart/items/${topupItemId}`).set('Authorization', `Bearer ${tokenClientB}`)).status).toBe(404);

    // Refresh restores persisted cart
    const restored = await request(app).get('/api/marketplace/cart').set('Authorization', `Bearer ${tokenClientA}`);
    expect(restored.status).toBe(200);
    expect(restored.body.cart.totalMinor).toBe(340000);

    // Remove one line cleanly
    const cfgBItemId = cfgB.body.cart.items[2].itemId;
    const removed = await request(app).delete(`/api/marketplace/cart/items/${cfgBItemId}`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(removed.status).toBe(200);
    expect(removed.body.cart.lineCount).toBe(2);

    // Clear cart cleanly
    expect((await request(app).delete('/api/marketplace/cart').set('Authorization', `Bearer ${tokenClientA}`)).body.cart.lineCount).toBe(0);
  });

  it('refuses Safepay checkout when required credentials are missing (fail-closed)', async () => {
    delete process.env.SAFEPAY_SECRET_KEY;
    await request(app).post('/api/marketplace/cart/items').set('Authorization', `Bearer ${tokenClientA}`).send({ productId: prodTopup._id, quantity: 1 });
    const res = await request(app)
      .post('/api/marketplace/checkout')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .send({ termsAccepted: true });
    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/not configured/i);
    await request(app).delete('/api/marketplace/cart').set('Authorization', `Bearer ${tokenClientA}`);
  });

  it('creates Safepay checkout ignoring manipulated totals, verifies webhook HMAC-SHA512, prevents duplicates & amount mismatch, enforces ownership, and handles safe retry', async () => {
    // 1. Add credit pack (500 PKR x 2 = 1000 PKR) + configured task service (1200 PKR) = 2200 PKR (220000 paisas)
    await request(app).post('/api/marketplace/cart/items').set('Authorization', `Bearer ${tokenClientA}`).send({ productId: prodTopup._id, quantity: 2 });
    await request(app).post('/api/marketplace/cart/items').set('Authorization', `Bearer ${tokenClientA}`).send({
      productId: prodTaskSvc._id,
      quantity: 1,
      config: { targetUrl: 'https://example.com/safepay-test', targetRegion: 'Pakistan', executionLimit: 2 },
    });

    const idemKey = `${runId}_chk_1`;
    const chk = await request(app)
      .post('/api/marketplace/checkout')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', idemKey)
      .send({ termsAccepted: true, totalPkr: 1, discountPkr: 2199 /* manipulated fields must be ignored */ });
    expect(chk.status).toBe(201);
    expect(chk.body.order.totalPkr).toBe(2200);
    expect(chk.body.order.totalMinor).toBe(220000);
    expect(chk.body.order.currency).toBe('PKR');
    expect(chk.body.order.paymentStatus).toBe('pending');
    expect(chk.body.order.orderStatus).toBe('pending_payment');
    expect(chk.body.checkoutUrl).toContain('sandbox.api.getsafepay.com/embedded/');
    expect(chk.body.checkoutUrl).toContain('source=hosted');
    expect(chk.body.checkoutUrl).toContain(chk.body.trackerToken);
    expect(capturedSessionPayloads[0]).toMatchObject({
      merchant_api_key: 'sec_test_api_key_123',
      intent: 'CYBERSOURCE',
      mode: 'payment',
      currency: 'PKR',
      amount: 220000,
    });

    // Exact Idempotency-Key retry returns existing order without calling Safepay twice
    const chkDedup = await request(app)
      .post('/api/marketplace/checkout')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', idemKey)
      .send({ termsAccepted: true });
    expect(chkDedup.status).toBe(200);
    expect(chkDedup.body.deduplicated).toBe(true);
    expect(chkDedup.body.order._id).toBe(chk.body.order._id);
    expect(capturedSessionPayloads).toHaveLength(1);

    const orderId = chk.body.order._id;
    const tracker = chk.body.trackerToken;

    // Ownership enforcement
    expect((await request(app).get(`/api/marketplace/orders/${orderId}`).set('Authorization', `Bearer ${tokenClientB}`)).status).toBe(403);
    expect((await request(app).post(`/api/marketplace/orders/${orderId}/verify`).set('Authorization', `Bearer ${tokenClientB}`)).status).toBe(403);

    // Admin cannot manually mark paymentStatus paid
    expect((await request(app).put(`/api/marketplace/admin/orders/${orderId}/status`).set('Authorization', `Bearer ${tokenAdmin}`).send({ paymentStatus: 'paid' })).status).toBe(403);

    // Redirect verification while reporter still shows TRACKER_STARTED must NOT mark paid
    const earlyVerify = await request(app).post(`/api/marketplace/orders/${orderId}/verify`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(earlyVerify.status).toBe(200);
    expect(earlyVerify.body.verified).toBe(false);
    expect(earlyVerify.body.order.paymentStatus).toBe('pending');

    // Invalid webhook signature rejected cleanly
    const badRaw = JSON.stringify({ token: `evt_bad_${runId}`, type: 'payment.succeeded', data: { tracker, currency: 'PKR', amount: 220000 } });
    const badHook = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-SIGNATURE', 'deadbeef')
      .send(badRaw);
    expect(badHook.status).toBe(401);

    // Amount mismatch webhook rejected & flagged without marking paid
    const mismatchRaw = JSON.stringify({ token: `evt_mismatch_${runId}`, type: 'payment.succeeded', data: { tracker, currency: 'PKR', amount: 100 } });
    const mismatchHook = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-SIGNATURE', signWebhook(mismatchRaw))
      .send(mismatchRaw);
    expect(mismatchHook.status).toBe(200);
    expect(mismatchHook.body.processingStatus).toBe('mismatch');
    expect((await MarketplaceOrder.findById(orderId)).paymentStatus).toBe('pending');
    expect((await MarketplaceOrder.findById(orderId)).reconciliationMismatch).toBe(true);

    // Payment failed webhook updates paymentStatus without activating tasks or crediting wallet
    const failedRaw = JSON.stringify({ token: `evt_fail_${runId}`, type: 'payment.failed', data: { tracker, state: 'TRACKER_ENROLLED' } });
    const failedHook = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-SIGNATURE', signWebhook(failedRaw))
      .send(failedRaw);
    expect(failedHook.status).toBe(200);
    expect((await MarketplaceOrder.findById(orderId)).paymentStatus).toBe('failed');
    expect((await Wallet.findOne({ userId: clientA._id })).balance).toBe(100);
    expect(await TestingTask.countDocuments({ clientId: clientA._id })).toBe(0);

    // Safe checkout retry issues a new tracker for the same order without creating a duplicate order
    const retryRes = await request(app).post(`/api/marketplace/orders/${orderId}/retry`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.order._id).toBe(orderId);
    const retryTracker = retryRes.body.trackerToken;
    expect(retryTracker).not.toBe(tracker);

    // Valid payment.succeeded webhook confirms order, records immutable ledger, adds 500 credits ONCE, activates 1 task ONCE, and never credits any node yet
    const okRaw = JSON.stringify({
      token: `evt_ok_${runId}`,
      type: 'payment.succeeded',
      data: { tracker: retryTracker, state: 'TRACKER_ENDED', currency: 'PKR', amount: 220000 },
    });
    const okHook = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-SIGNATURE', signWebhook(okRaw))
      .send(okRaw);
    expect(okHook.status).toBe(200);
    expect(okHook.body.processingStatus).toBe('processed');

    // Duplicate webhook & concurrent Safepay Reporter verification must both remain completely idempotent
    const dupHook = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-SIGNATURE', signWebhook(okRaw))
      .send(okRaw);
    expect(dupHook.status).toBe(200);
    expect(dupHook.body.duplicate).toBe(true);

    mockTrackerReports.set(retryTracker, {
      data: {
        tracker: {
          token: retryTracker,
          state: 'TRACKER_ENDED',
          purchase_totals: { quote_amount: { currency: 'PKR', amount: 220000 } },
        },
      },
    });
    const postVerify = await request(app).post(`/api/marketplace/orders/${orderId}/verify`).set('Authorization', `Bearer ${tokenClientA}`);
    expect(postVerify.status).toBe(200);
    expect(postVerify.body.verified).toBe(true);

    const paidOrder = await MarketplaceOrder.findById(orderId).lean();
    expect(paidOrder.paymentStatus).toBe('paid');
    expect(paidOrder.orderStatus).toBe('processing');
    expect(paidOrder.activatedTasks).toHaveLength(1);
    expect((await Wallet.findOne({ userId: clientA._id })).balance).toBe(100 + 2 * 250);
    expect((await Wallet.findOne({ userId: nodeUser._id })).balance).toBe(0);
    expect((await MarketplaceProduct.findById(prodTopup._id)).stock).toBe(8);
    expect((await MarketplaceProduct.findById(prodTaskSvc._id)).stock).toBe(9);
    expect(await CreditTransaction.countDocuments({ orderId: paidOrder._id, category: 'topup' })).toBe(1);
    expect(await CreditTransaction.countDocuments({ orderId: paidOrder._id, category: 'client_payment' })).toBe(1);
    expect((await Cart.findOne({ userId: clientA._id })).items).toHaveLength(0);

    // Admin analytics reflects accurate Safepay sales, commission, and node pool without premature node payout
    const adminAnalytics = await request(app).get('/api/marketplace/admin/analytics').set('Authorization', `Bearer ${tokenAdmin}`);
    expect(adminAnalytics.status).toBe(200);
    expect(adminAnalytics.body.analytics.paidOrdersCount).toBeGreaterThanOrEqual(1);
    expect(adminAnalytics.body.analytics.totalSalesPkr).toBeGreaterThanOrEqual(2200);
    expect(adminAnalytics.body.analytics.totalCommissionPkr).toBeGreaterThanOrEqual(380); // 20% of 1000 + 15% of 1200 = 200 + 180
  });

  it('auto-provisions a zero-balance wallet on GET /api/wallet when an existing verified account lacks a wallet document', async () => {
    const legacyUser = await User.create({
      name: 'Legacy User',
      email: `${runId}_legacy@test.io`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
      status: 'active',
    });
    try {
      expect(await Wallet.findOne({ userId: legacyUser._id })).toBeNull();
      const walletRes = await request(app)
        .get('/api/wallet')
        .set('Authorization', `Bearer ${generateToken(legacyUser._id)}`);
      expect(walletRes.status).toBe(200);
      expect(walletRes.body.wallet.balance).toBe(0);
      expect(await Wallet.countDocuments({ userId: legacyUser._id })).toBe(1);
    } finally {
      await Wallet.deleteMany({ userId: legacyUser._id });
      await User.deleteMany({ _id: legacyUser._id });
    }
  });

  it('auto-delivers stocked digital vouchers/logins on Safepay completion, protects vault secrets from public catalog, and supports admin manual delivery', async () => {
    const voucherProd = await MarketplaceProduct.create({
      name: `${runId} Voucher & Login Bundle`,
      description: 'Pre-stocked digital voucher and subscription test.',
      category: 'voucher',
      fulfillmentType: 'digital_good',
      requiredCredits: 200,
      pricePkr: 800,
      allowsQuantity: true,
      maxQuantity: 5,
      stock: 10,
      deliveryInstructions: 'Redeem at official portal.',
      status: 'active',
    });

    try {
      // Admin adds 1 pre-stocked voucher code + 1 login credential via inventory API
      const invRes = await request(app)
        .post(`/api/marketplace/admin/products/${voucherProd._id}/inventory`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({
          entries: [
            {
              deliveryType: 'voucher_code',
              label: 'Test Gift Voucher #1',
              code: 'NS-VOUCHER-9988-ABCD',
              accessUrl: 'https://redeem.example.com',
            },
            {
              deliveryType: 'account_login',
              label: 'Test Login #1',
              loginEmail: 'member1@example.net',
              loginPassword: 'SecretPass!2026',
              accessUrl: 'https://portal.example.net/login',
            },
          ],
        });
      expect(invRes.status).toBe(201);
      expect(invRes.body.availableDigitalStock).toBe(2);

      // Security check: client catalog NEVER exposes raw digitalInventory codes/passwords
      const catalogRes = await request(app)
        .get('/api/marketplace/products')
        .set('Authorization', `Bearer ${tokenClientA}`);
      expect(catalogRes.status).toBe(200);
      const foundCatalog = catalogRes.body.products.find((p) => String(p._id) === String(voucherProd._id));
      expect(foundCatalog).toBeDefined();
      expect(foundCatalog.digitalInventory).toBeUndefined();
      expect(foundCatalog.availableDigitalStock).toBe(2);

      // Client purchases 2 units via Safepay checkout
      await request(app)
        .post('/api/marketplace/cart/items')
        .set('Authorization', `Bearer ${tokenClientA}`)
        .send({ productId: voucherProd._id, quantity: 2 });

      const chk = await request(app)
        .post('/api/marketplace/checkout')
        .set('Authorization', `Bearer ${tokenClientA}`)
        .set('Idempotency-Key', `${runId}_digital_auto`)
        .send({ termsAccepted: true });
      expect(chk.status).toBe(201);
      const orderId = chk.body.order._id;
      const tracker = chk.body.trackerToken;

      // Cannot deliver manually before payment succeeds
      const earlyDeliver = await request(app)
        .post(`/api/marketplace/admin/orders/${orderId}/deliver`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ deliverables: [{ deliveryType: 'voucher_code', code: 'EARLY-CODE' }] });
      expect(earlyDeliver.status).toBe(409);

      // Safepay confirms payment -> assigns both stocked items automatically & marks completed
      const hookPayload = JSON.stringify({
        token: `evt_digital_${runId}`,
        type: 'payment.succeeded',
        data: { tracker, state: 'TRACKER_ENDED', currency: 'PKR', amount: 160000 },
      });
      const hookRes = await request(app)
        .post('/api/payments/safepay/webhook')
        .set('Content-Type', 'application/json')
        .set('X-SFPY-SIGNATURE', signWebhook(hookPayload))
        .send(hookPayload);
      expect(hookRes.status).toBe(200);

      const detailsRes = await request(app)
        .get(`/api/marketplace/orders/${orderId}`)
        .set('Authorization', `Bearer ${tokenClientA}`);
      expect(detailsRes.status).toBe(200);
      expect(detailsRes.body.order.orderStatus).toBe('completed');
      expect(detailsRes.body.order.deliveryStatus).toBe('delivered');
      expect(detailsRes.body.order.deliveredItems).toHaveLength(2);
      expect(detailsRes.body.order.deliveredItems[0].code).toBe('NS-VOUCHER-9988-ABCD');
      expect(detailsRes.body.order.deliveredItems[1].loginEmail).toBe('member1@example.net');
      expect(detailsRes.body.order.deliveredItems[1].loginPassword).toBe('SecretPass!2026');

      // Receipt masks delivered secrets for owner and forbids other clients
      const receiptOwner = await request(app)
        .get(`/api/marketplace/orders/${orderId}/receipt`)
        .set('Authorization', `Bearer ${tokenClientA}`);
      expect(receiptOwner.status).toBe(200);
      expect(receiptOwner.text).toContain('••••••••ABCD');
      expect(receiptOwner.text).not.toContain('NS-VOUCHER-9988-ABCD');
      expect(receiptOwner.text).not.toContain('member1@example.net');
      expect(receiptOwner.text).not.toContain('SecretPass!2026');
      expect(
        (await request(app).get(`/api/marketplace/orders/${orderId}/receipt`).set('Authorization', `Bearer ${tokenClientB}`)).status
      ).toBe(403);

      // Now vault is empty -> next purchase marks pending_delivery until admin fulfills
      await request(app)
        .post('/api/marketplace/cart/items')
        .set('Authorization', `Bearer ${tokenClientA}`)
        .send({ productId: voucherProd._id, quantity: 1 });
      const chk2 = await request(app)
        .post('/api/marketplace/checkout')
        .set('Authorization', `Bearer ${tokenClientA}`)
        .set('Idempotency-Key', `${runId}_digital_manual`)
        .send({ termsAccepted: true });
      expect(chk2.status).toBe(201);
      const order2Id = chk2.body.order._id;
      const hook2Payload = JSON.stringify({
        token: `evt_digital2_${runId}`,
        type: 'payment.succeeded',
        data: { tracker: chk2.body.trackerToken, state: 'TRACKER_ENDED', currency: 'PKR', amount: 80000 },
      });
      await request(app)
        .post('/api/payments/safepay/webhook')
        .set('Content-Type', 'application/json')
        .set('X-SFPY-SIGNATURE', signWebhook(hook2Payload))
        .send(hook2Payload);

      const pendingOrder = await request(app)
        .get(`/api/marketplace/orders/${order2Id}`)
        .set('Authorization', `Bearer ${tokenClientA}`);
      expect(pendingOrder.body.order.deliveryStatus).toBe('pending_delivery');
      expect(pendingOrder.body.order.deliveredItems).toHaveLength(0);

      // Admin manually delivers login credentials for order 2
      const manualRes = await request(app)
        .post(`/api/marketplace/admin/orders/${order2Id}/deliver`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({
          deliverables: [
            {
              deliveryType: 'account_login',
              label: 'Manual ChatGPT Subscription',
              loginEmail: 'manual@example.com',
              loginPassword: 'ManualPassword!99',
              accessUrl: 'https://chat.openai.com',
              notes: 'Keep 2FA disabled.',
            },
          ],
          fulfilmentNote: 'Delivered subscription login manually.',
        });
      expect(manualRes.status).toBe(200);
      expect(manualRes.body.order.deliveryStatus).toBe('delivered');
      expect(manualRes.body.order.orderStatus).toBe('completed');
      expect(manualRes.body.order.deliveredItems[0].loginEmail).toBe('manual@example.com');
    } finally {
      const cleanupOrders = await MarketplaceOrder.find({ 'items.productId': voucherProd._id }).select('_id').lean();
      const cleanupIds = cleanupOrders.map((o) => o._id);
      await PaymentEvent.deleteMany({ orderId: { $in: cleanupIds } });
      await CreditTransaction.deleteMany({ orderId: { $in: cleanupIds } });
      await MarketplaceOrder.deleteMany({ _id: { $in: cleanupIds } });
      await MarketplaceProduct.deleteMany({ _id: voucherProd._id });
    }
  });

  it('refreshes Safepay time-based passport token (tbt) when reusing an older unpaid checkout order via Idempotency-Key', async () => {
    await request(app)
      .post('/api/marketplace/cart/items')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .send({ productId: prodTopup._id, quantity: 1 });

    const idemKey = `${runId}_stale_tbt`;
    const first = await request(app)
      .post('/api/marketplace/checkout')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', idemKey)
      .send({ termsAccepted: true });
    expect(first.status).toBe(201);
    const oldUrl = first.body.checkoutUrl;

    // Backdate order timestamps to >2 minutes ago to simulate returning to checkout after Safepay tbt expiration
    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000);
    await MarketplaceOrder.updateOne(
      { _id: first.body.order._id },
      { $set: { createdAt: twoMinutesAgo, updatedAt: twoMinutesAgo, safepayLastCheckedAt: twoMinutesAgo } },
      { timestamps: false }
    );

    const second = await request(app)
      .post('/api/marketplace/checkout')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', idemKey)
      .send({ termsAccepted: true });
    expect(second.status).toBe(200);
    expect(second.body.deduplicated).toBe(true);
    expect(second.body.order._id).toBe(first.body.order._id);
    expect(second.body.trackerToken).toBe(first.body.trackerToken);
    expect(second.body.checkoutUrl).not.toBe(oldUrl);

    await request(app).delete('/api/marketplace/cart').set('Authorization', `Bearer ${tokenClientA}`);
  });

  it('rejects currency mismatch, handles unknown transaction references, supports cancelled & refunded states, and verifies Safepay notification webhook format', async () => {
    await request(app)
      .post('/api/marketplace/cart/items')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .send({ productId: prodTopup._id, quantity: 1 });

    const chk = await request(app)
      .post('/api/marketplace/checkout')
      .set('Authorization', `Bearer ${tokenClientA}`)
      .set('Idempotency-Key', `${runId}_edge_cases`)
      .send({ termsAccepted: true });
    expect(chk.status).toBe(201);
    const orderId = chk.body.order._id;
    const tracker = chk.body.trackerToken;

    // 1. Unknown transaction reference webhook is recorded cleanly as ignored with zero ledger impact
    const unknownRaw = JSON.stringify({
      token: `evt_unknown_${runId}`,
      type: 'payment.succeeded',
      data: { tracker: 'track_does_not_exist_999', currency: 'PKR', amount: 50000 },
    });
    const unknownHook = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-SIGNATURE', signWebhook(unknownRaw))
      .send(unknownRaw);
    expect(unknownHook.status).toBe(200);
    expect(unknownHook.body.processingStatus).toBe('ignored');
    expect((await request(app).post('/api/marketplace/orders/track_does_not_exist_999/verify').set('Authorization', `Bearer ${tokenClientA}`)).status).toBe(404);

    // 2. Currency mismatch (USD instead of PKR) triggers mismatch flag and does NOT settle or credit wallet
    const balanceBefore = (await Wallet.findOne({ userId: clientA._id })).balance;
    const usdRaw = JSON.stringify({
      token: `evt_usd_mismatch_${runId}`,
      type: 'payment.succeeded',
      data: { tracker, currency: 'USD', amount: 50000 },
    });
    const usdHook = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-SIGNATURE', signWebhook(usdRaw))
      .send(usdRaw);
    expect(usdHook.status).toBe(200);
    expect(usdHook.body.processingStatus).toBe('mismatch');
    expect((await MarketplaceOrder.findById(orderId)).paymentStatus).toBe('pending');
    expect((await MarketplaceOrder.findById(orderId)).reconciliationMismatch).toBe(true);
    expect((await Wallet.findOne({ userId: clientA._id })).balance).toBe(balanceBefore);

    // 3. Cancelled checkout flow: Client B cannot cancel Client A's order; Client A cancels cleanly; Reporter TRACKER_CANCELLED stays cancelled
    expect((await request(app).post(`/api/marketplace/orders/${orderId}/cancel`).set('Authorization', `Bearer ${tokenClientB}`)).status).toBe(403);
    const cancelRes = await request(app)
      .post(`/api/marketplace/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${tokenClientA}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.order.paymentStatus).toBe('cancelled');
    expect(cancelRes.body.order.orderStatus).toBe('cancelled');

    mockTrackerReports.set(tracker, {
      data: { tracker: { token: tracker, state: 'TRACKER_CANCELLED' } },
    });
    const cancelledVerify = await request(app)
      .post(`/api/marketplace/orders/${orderId}/verify`)
      .set('Authorization', `Bearer ${tokenClientA}`);
    expect(cancelledVerify.status).toBe(200);
    expect(cancelledVerify.body.verified).toBe(false);
    expect(cancelledVerify.body.order.paymentStatus).toBe('cancelled');

    // 4. Retry & verify Safepay notification webhook format (sha256=<hmac> with X-SFPY-TIMESTAMP + notification.amount="500.00")
    const retryRes = await request(app)
      .post(`/api/marketplace/orders/${orderId}/retry`)
      .set('Authorization', `Bearer ${tokenClientA}`);
    expect(retryRes.status).toBe(200);
    const newTracker = retryRes.body.trackerToken;

    const tsHeader = new Date().toISOString();
    const notifyRaw = JSON.stringify({
      token: `evt_notify_${runId}`,
      type: 'payment:created',
      notification: {
        tracker: newTracker,
        state: 'PAID',
        amount: '500.00',
        currency: 'PKR',
      },
    });
    const notifySig = crypto
      .createHmac('sha256', Buffer.from(WEBHOOK_SECRET, 'utf8'))
      .update(Buffer.from(`${tsHeader}.${notifyRaw}`, 'utf8'))
      .digest('hex');

    const notifyHook = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-EVENT-ID', `evt_notify_${runId}`)
      .set('X-SFPY-TIMESTAMP', tsHeader)
      .set('X-SFPY-SIGNATURE', `sha256=${notifySig}`)
      .send(notifyRaw);
    expect(notifyHook.status).toBe(200);
    expect(notifyHook.body.processingStatus).toBe('processed');
    expect((await MarketplaceOrder.findById(orderId)).paymentStatus).toBe('paid');
    expect((await Wallet.findOne({ userId: clientA._id })).balance).toBe(balanceBefore + 250);

    // 5. Paid order cannot be cancelled; payment.refunded webhook marks refunded
    expect((await request(app).post(`/api/marketplace/orders/${orderId}/cancel`).set('Authorization', `Bearer ${tokenClientA}`)).status).toBe(409);

    const refundRaw = JSON.stringify({
      token: `evt_refund_${runId}`,
      type: 'payment.refunded',
      data: { tracker: newTracker, state: 'VOIDED', currency: 'PKR', amount: 50000 },
    });
    const refundHook = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-SIGNATURE', signWebhook(refundRaw))
      .send(refundRaw);
    expect(refundHook.status).toBe(200);
    expect(refundHook.body.processingStatus).toBe('processed');
    expect((await MarketplaceOrder.findById(orderId)).paymentStatus).toBe('refunded');
    expect((await MarketplaceOrder.findById(orderId)).orderStatus).toBe('refunded');

    await request(app).delete('/api/marketplace/cart').set('Authorization', `Bearer ${tokenClientA}`);
  });
});
