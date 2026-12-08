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
import { isEncryptedSecret } from '../lib/digitalVaultCrypto.js';
import { setSafepayClientFactoryForTest } from '../services/paymentProviders/safepayProvider.js';
import { renderMarketplaceOrderEmail } from '../services/emailService.js';

const runId = `mkt_${Date.now()}`;
const WEBHOOK_SECRET = 'whsec_test_full_workflow_secret_9876';

let buyerA, buyerB, nodeBuyer, adminUser;
let tokenA, tokenB, tokenNode, tokenAdmin;
let prodVoucher, prodLogin, prodOutOfStock, prodDemo;
let createdProductIds = [];
let trackerSeq = 0;

const signWebhook = (rawJsonString) =>
  crypto.createHmac('sha512', WEBHOOK_SECRET).update(Buffer.from(rawJsonString, 'utf8')).digest('hex');

const installSafepayMock = () => {
  setSafepayClientFactoryForTest((cfg) => ({
    payments: {
      session: {
        setup: vi.fn(async () => {
          trackerSeq += 1;
          return {
            data: {
              tracker: {
                token: `track_${runId}_${trackerSeq}`,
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
          data: { tracker: { token: tracker, state: 'TRACKER_STARTED' } },
        })),
      },
    },
  }));
};

beforeAll(async () => {
  [buyerA, buyerB, nodeBuyer, adminUser] = await User.create([
    { name: 'Buyer Alpha', email: `${runId}_a@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
    { name: 'Buyer Beta', email: `${runId}_b@test.io`, password: 'Password123!', role: 'platform_client', isVerified: true, status: 'active' },
    { name: 'Node Buyer', email: `${runId}_n@test.io`, password: 'Password123!', role: 'node_participant', isVerified: true, status: 'active' },
    { name: 'Market Admin', email: `${runId}_adm@test.io`, password: 'Password123!', role: 'admin', isVerified: true, status: 'active' },
  ]);

  tokenA = generateToken(buyerA._id);
  tokenB = generateToken(buyerB._id);
  tokenNode = generateToken(nodeBuyer._id);
  tokenAdmin = generateToken(adminUser._id);

  await Wallet.create([
    { userId: buyerA._id, balance: 1000, spentCredits: 0, earnedCredits: 1000, withdrawableCredits: 0 },
    { userId: buyerB._id, balance: 20, spentCredits: 0, earnedCredits: 20, withdrawableCredits: 0 },
    { userId: nodeBuyer._id, balance: 500, spentCredits: 0, earnedCredits: 500, withdrawableCredits: 500 },
  ]);

  [prodVoucher, prodLogin, prodOutOfStock, prodDemo] = await MarketplaceProduct.create([
    {
      name: `${runId} Voucher Pack`,
      description: 'Digital voucher code delivered automatically when stocked.',
      category: 'voucher',
      fulfillmentType: 'digital_good',
      requiredCredits: 50,
      pricePkr: 500,
      stock: 20,
      status: 'active',
      deliveryInstructions: 'Apply voucher in your gift portal.',
    },
    {
      name: `${runId} Pro Subscription`,
      description: 'Subscription credentials encrypted at rest.',
      category: 'subscription',
      fulfillmentType: 'digital_good',
      requiredCredits: 120,
      pricePkr: 1200,
      stock: 15,
      status: 'active',
    },
    {
      name: `${runId} Manual Fulfilled Suite`,
      description: 'Has catalog stock but zero pre-stocked vault credentials.',
      category: 'digital_tool',
      fulfillmentType: 'digital_good',
      requiredCredits: 80,
      pricePkr: 800,
      stock: 10,
      status: 'active',
    },
    {
      name: `[DEMO] ${runId} Demo Subscription`,
      description: 'Isolated synthetic demo product.',
      category: 'subscription',
      fulfillmentType: 'digital_good',
      requiredCredits: 10,
      pricePkr: 100,
      stock: 10,
      status: 'active',
      isDemo: true,
    },
  ]);

  createdProductIds = [prodVoucher._id, prodLogin._id, prodOutOfStock._id, prodDemo._id];
  await Promise.all([Cart.init(), MarketplaceOrder.init(), PaymentEvent.init(), CreditTransaction.init()]);
});

beforeEach(() => {
  process.env.SAFEPAY_ENV = 'sandbox';
  process.env.SAFEPAY_HOST = 'https://sandbox.api.getsafepay.com';
  process.env.SAFEPAY_API_KEY = 'sec_full_test_key';
  process.env.SAFEPAY_SECRET_KEY = 'sk_full_test_secret';
  process.env.SAFEPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
  installSafepayMock();
});

afterEach(() => {
  setSafepayClientFactoryForTest(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  const userIds = [buyerA._id, buyerB._id, nodeBuyer._id, adminUser._id];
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

describe('Marketplace Complete Purchase, Encryption, Fulfillment, Demo Isolation & Edge Cases', () => {
  it('encrypts vault inventory & delivered secrets at rest, masks list views, supports explicit no-store reveal, and isolates demo stock', async () => {
    // Bulk import encrypted vouchers and login entries cleanly
    const bulkAdd = await request(app)
      .post(`/api/marketplace/admin/products/${prodVoucher._id}/inventory`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({
        entries: [
          { deliveryType: 'voucher_code', label: 'Vault V1', code: 'SECRET-VOUCHER-1111', licenseTerms: 'Single Use', expiryDate: '2027-12-31' },
          { deliveryType: 'voucher_code', label: 'Vault V2', code: 'SECRET-VOUCHER-2222' },
          { deliveryType: 'voucher_code', label: 'Disabled V3', code: 'SECRET-VOUCHER-3333' },
        ],
      });
    expect(bulkAdd.status).toBe(201);
    expect(bulkAdd.body.addedCount).toBe(3);
    // Masked in default admin product view!
    const adminList = await request(app)
      .get('/api/marketplace/admin/products')
      .set('Authorization', `Bearer ${tokenAdmin}`);
    const voucherAdminView = adminList.body.products.find((p) => String(p._id) === String(prodVoucher._id));
    expect(voucherAdminView.digitalInventory).toHaveLength(3);
    expect(voucherAdminView.digitalInventory[0].code).toBe('');
    expect(voucherAdminView.digitalInventory[0].codeMasked).toContain('1111');
    expect(voucherAdminView.digitalInventory[0].hasCode).toBe(true);

    // Disable V3 so it cannot be assigned on purchase
    const v3Id = voucherAdminView.digitalInventory[2]._id;
    const disableRes = await request(app)
      .patch(`/api/marketplace/admin/products/${prodVoucher._id}/inventory/${v3Id}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ status: 'disabled' });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.availableDigitalStock).toBe(2);

    // Admin explicit reveal returns plaintext with Cache-Control: no-store
    const adminRevealRes = await request(app)
      .post(`/api/marketplace/admin/products/${prodVoucher._id}/inventory/${voucherAdminView.digitalInventory[0]._id}/reveal`)
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(adminRevealRes.status).toBe(200);
    expect(adminRevealRes.headers['cache-control']).toMatch(/no-store/i);
    expect(adminRevealRes.body.item.code).toBe('SECRET-VOUCHER-1111');

    // Verify raw MongoDB document stores ciphertext (NOT plaintext!)
    const rawDbProd = await MarketplaceProduct.findById(prodVoucher._id).select('+digitalInventory').lean();
    expect(isEncryptedSecret(rawDbProd.digitalInventory[0].code)).toBe(true);
    expect(rawDbProd.digitalInventory[0].code).not.toContain('SECRET-VOUCHER');

    // Seed demo product vault and verify demo isolation
    await request(app)
      .post(`/api/marketplace/admin/products/${prodDemo._id}/inventory`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({
        entries: [
          { deliveryType: 'account_login', label: 'Demo Pass', loginEmail: 'demo@sandbox.test', loginPassword: 'DemoPassword!22', isDemo: true },
        ],
      });
    // Manually insert a mismatched isDemo=true item inside prodLogin to ensure non-demo product ignores demo stock
    await MarketplaceProduct.updateOne(
      { _id: prodLogin._id },
      {
        $push: {
          digitalInventory: {
            deliveryType: 'account_login',
            loginEmail: 'leaked-demo@sandbox.test',
            loginPassword: 'ShouldNeverBeAssigned',
            isDemo: true,
            status: 'available',
          },
        },
      }
    );

    const catRes = await request(app).get('/api/marketplace/products').set('Authorization', `Bearer ${tokenA}`);
    const catLogin = catRes.body.products.find((p) => String(p._id) === String(prodLogin._id));
    expect(catLogin.availableDigitalStock).toBe(0);
  });

  it('completes Scenario A: wallet redemption, partial cart selection, Buy Now cart preservation, ledger balanceBefore/After & no-store reveal', async () => {
    // Email template sanity check: verify renderMarketplaceOrderEmail never embeds passwords or codes
    const sentMailArgs = renderMarketplaceOrderEmail({
      eventKind: 'digital_delivered',
      order: {
        _id: '507f1f77bcf86cd799439011',
        orderNumber: 'NS-ORD-EMAIL-SAFE',
        paymentProvider: 'credits',
        paymentStatus: 'paid',
        creditsSpent: 50,
        deliveryStatus: 'delivered',
        items: [{ name: `${runId} Voucher Pack`, quantity: 1 }],
        deliveredItems: [{ code: 'TOP-SECRET-CODE-999', loginPassword: 'TopSecretPassword!' }],
      },
    });
    expect(sentMailArgs.subject).toContain('NS-ORD-EMAIL-SAFE');
    expect(sentMailArgs.html).not.toContain('TOP-SECRET-CODE-999');
    expect(sentMailArgs.text).not.toContain('TOP-SECRET-CODE-999');
    expect(sentMailArgs.html).not.toContain('TopSecretPassword!');
    expect(sentMailArgs.text).not.toContain('TopSecretPassword!');

    // Add TWO distinct items to Buyer A's cart: Voucher Pack (selected) + Manual Fulfilled Suite (left in cart)
    await request(app).delete('/api/marketplace/cart').set('Authorization', `Bearer ${tokenA}`);
    const addV = await request(app)
      .post('/api/marketplace/cart/items')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ productId: prodVoucher._id, quantity: 1 });
    const addM = await request(app)
      .post('/api/marketplace/cart/items')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ productId: prodOutOfStock._id, quantity: 1 });

    const itemVoucherId = addM.body.cart.items.find((i) => i.productId === String(prodVoucher._id)).itemId;
    const itemManualId = addM.body.cart.items.find((i) => i.productId === String(prodOutOfStock._id)).itemId;
    expect(addV.status).toBe(201);
    expect(addM.body.cart.lineCount).toBe(2);

    // Partial checkout of ONLY itemVoucherId with wallet credits
    const chk = await request(app)
      .post('/api/marketplace/checkout-credits')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', `${runId}_partial_crd_1`)
      .send({ termsAccepted: true, selectedItemIds: [itemVoucherId] });
    expect(chk.status).toBe(201);
    expect(chk.body.walletBalance).toBe(950);
    expect(chk.body.order.orderStatus).toBe('completed');
    expect(chk.body.order.deliveryStatus).toBe('delivered');
    // Checkout response must mask code/password by default
    expect(chk.body.order.deliveredItems[0].code).toBe('');
    expect(chk.body.order.deliveredItems[0].hasCode).toBe(true);

    // Verify ONLY itemVoucherId was removed from Cart while itemManualId stayed!
    const cartAfter = await request(app).get('/api/marketplace/cart').set('Authorization', `Bearer ${tokenA}`);
    expect(cartAfter.body.cart.lineCount).toBe(1);
    expect(cartAfter.body.cart.items[0].itemId).toBe(itemManualId);

    // Verify direct Buy Now (demo product) preserves unrelated cart item!
    const buyNow = await request(app)
      .post('/api/marketplace/checkout-credits')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ termsAccepted: true, directItem: { productId: prodDemo._id, quantity: 1 } });
    expect(buyNow.status).toBe(201);
    expect(buyNow.body.order.isDemoOrder).toBe(true);
    expect(buyNow.body.walletBalance).toBe(940);

    const cartAfterBuyNow = await request(app).get('/api/marketplace/cart').set('Authorization', `Bearer ${tokenA}`);
    expect(cartAfterBuyNow.body.cart.lineCount).toBe(1);

    // Verify CreditTransaction balanceBefore / balanceAfter & orderId link
    const txRes = await request(app).get('/api/wallet/transactions').set('Authorization', `Bearer ${tokenA}`);
    const voucherTx = txRes.body.transactions.find((t) => String(t.orderId) === String(chk.body.order._id));
    expect(voucherTx).toBeDefined();
    expect(voucherTx.balanceBefore).toBe(1000);
    expect(voucherTx.balanceAfter).toBe(950);

    // Verify my-orders list masks delivered secrets cleanly
    const listRes = await request(app).get('/api/marketplace/my-orders').set('Authorization', `Bearer ${tokenA}`);
    const listedDemoOrder = listRes.body.orders.find((o) => String(o._id) === String(buyNow.body.order._id));
    expect(listedDemoOrder.deliveredItems[0].loginPassword).toBe('');
    expect(listedDemoOrder.deliveredItems[0].hasPassword).toBe(true);

    // Verify explicit reveal endpoint decrypts and sets Cache-Control: no-store, and blocks other users (403)
    const deliveredId = listedDemoOrder.deliveredItems[0]._id;
    const forbiddenReveal = await request(app)
      .post(`/api/marketplace/orders/${buyNow.body.order._id}/delivered/${deliveredId}/reveal`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(forbiddenReveal.status).toBe(403);

    const ownerReveal = await request(app)
      .post(`/api/marketplace/orders/${buyNow.body.order._id}/delivered/${deliveredId}/reveal`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(ownerReveal.status).toBe(200);
    expect(ownerReveal.headers['cache-control']).toMatch(/no-store/i);
    expect(ownerReveal.body.deliveredItem.loginPassword).toBe('DemoPassword!22');

    // Verify receipt does NOT leak plaintext loginPassword
    const receiptRes = await request(app)
      .get(`/api/marketplace/orders/${buyNow.body.order._id}/receipt`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(receiptRes.status).toBe(200);
    expect(receiptRes.text).not.toContain('DemoPassword!22');
    expect(receiptRes.text).toContain('Hidden for security');
  });

  it('completes Scenario B & C: Safepay selective cart clear, failed/cancelled cart preservation, insufficient funds, concurrent race, partial & manual delivery', async () => {
    // Node participant wallet-credit insufficient balance check
    const walletBeforeB = await Wallet.findOne({ userId: buyerB._id }).lean();
    expect(walletBeforeB.balance).toBe(20);
    await request(app).post('/api/marketplace/cart/items').set('Authorization', `Bearer ${tokenB}`).send({ productId: prodLogin._id, quantity: 1 });
    const insuf = await request(app)
      .post('/api/marketplace/checkout-credits')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ termsAccepted: true });
    expect(insuf.status).toBe(409);
    expect(insuf.body.code).toBe('INSUFFICIENT_FUNDS');
    // Cart preserved & wallet unchanged after insufficient funds failure
    expect((await Wallet.findOne({ userId: buyerB._id }).lean()).balance).toBe(20);
    expect((await request(app).get('/api/marketplace/cart').set('Authorization', `Bearer ${tokenB}`)).body.cart.lineCount).toBe(1);

    // Concurrent race test on an isolated product with strictly 1 vault item -> 2 buyers race simultaneously
    const prodRaceSingle = await MarketplaceProduct.create({
      name: `${runId} Single Vault Race`,
      description: 'Strictly 1 pre-stocked key to test concurrency isolation.',
      category: 'software',
      fulfillmentType: 'digital_good',
      requiredCredits: 25,
      pricePkr: 250,
      stock: 10,
      status: 'active',
    });
    createdProductIds.push(prodRaceSingle._id);
    await request(app)
      .post(`/api/marketplace/admin/products/${prodRaceSingle._id}/inventory`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ entries: [{ deliveryType: 'license_key', label: 'Unique Key', code: 'RACE-UNIQUE-1' }] });

    const raceA = request(app)
      .post('/api/marketplace/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ productId: prodRaceSingle._id, quantity: 1 });
    const raceN = request(app)
      .post('/api/marketplace/orders')
      .set('Authorization', `Bearer ${tokenNode}`)
      .send({ productId: prodRaceSingle._id, quantity: 1 });
    const [resRaceA, resRaceN] = await Promise.all([raceA, raceN]);
    expect([resRaceA.status, resRaceN.status]).toEqual([201, 201]);

    const deliveredTotal =
      (resRaceA.body.order.deliveredItems?.length || 0) +
      (resRaceN.body.order.deliveredItems?.length || 0);
    // Strictly ONE order received RACE-UNIQUE-1 (never duplicated!), the other stayed pending_delivery cleanly
    expect(deliveredTotal).toBe(1);

    // Partial fulfillment test: quantity 2 with 1 remaining item in vault
    await request(app)
      .post(`/api/marketplace/admin/products/${prodRaceSingle._id}/inventory`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ entries: [{ deliveryType: 'license_key', label: 'Partial Key #1', code: 'PARTIAL-KEY-1' }] });
    const partialRes = await request(app)
      .post('/api/marketplace/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ productId: prodRaceSingle._id, quantity: 2 });
    expect(partialRes.status).toBe(201);
    expect(partialRes.body.order.deliveryStatus).toBe('partially_delivered');
    expect(partialRes.body.order.orderStatus).toBe('partially_completed');
    expect(partialRes.body.order.deliveredItems).toHaveLength(1);
    const completePartial = await request(app)
      .post(`/api/marketplace/admin/orders/${partialRes.body.order._id}/deliver`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ deliverables: [{ deliveryType: 'license_key', label: 'Partial Key #2', code: 'PARTIAL-KEY-2' }] });
    expect(completePartial.status).toBe(200);
    expect(completePartial.body.order.deliveryStatus).toBe('delivered');
    expect(completePartial.body.order.orderStatus).toBe('completed');
    expect(completePartial.body.order.deliveredItems).toHaveLength(2);

    // Cancelled Safepay checkout keeps cart intact and deducts zero credits
    const safepayPending = await request(app)
      .post('/api/marketplace/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', `${runId}_sfpy_cancel`)
      .send({ termsAccepted: true });
    expect(safepayPending.status).toBe(201);
    const balanceBeforeSafepay = (await Wallet.findOne({ userId: buyerA._id }).lean()).balance;

    await request(app)
      .post(`/api/marketplace/orders/${safepayPending.body.order._id}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`);
    // Buyer A's cart item (prodOutOfStock) is still preserved!
    expect((await request(app).get('/api/marketplace/cart').set('Authorization', `Bearer ${tokenA}`)).body.cart.lineCount).toBe(1);

    // Retry and pay via Safepay webhook -> zero wallet credit deduction & clears Buyer A's purchased item cleanly
    const retryRes = await request(app)
      .post(`/api/marketplace/orders/${safepayPending.body.order._id}/retry`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(retryRes.status).toBe(200);
    const tracker = retryRes.body.trackerToken;

    const hookPayload = JSON.stringify({
      token: `evt_${runId}_paid`,
      type: 'payment.succeeded',
      data: { tracker, state: 'TRACKER_ENDED', currency: 'PKR', amount: 80000 },
    });
    const hookRes = await request(app)
      .post('/api/payments/safepay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-SFPY-SIGNATURE', signWebhook(hookPayload))
      .send(hookPayload);
    expect(hookRes.status).toBe(200);

    // Zero wallet credit deduction for Safepay payment
    expect((await Wallet.findOne({ userId: buyerA._id }).lean()).balance).toBe(balanceBeforeSafepay);
    // Cart cleared cleanly after verified payment
    expect((await request(app).get('/api/marketplace/cart').set('Authorization', `Bearer ${tokenA}`)).body.cart.lineCount).toBe(0);

    // Order is paid & pending_delivery (awaiting digital delivery)
    const awaitingOrder = await request(app)
      .get(`/api/marketplace/orders/${safepayPending.body.order._id}?masked=1`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(awaitingOrder.body.order.paymentStatus).toBe('paid');
    expect(awaitingOrder.body.order.deliveryStatus).toBe('pending_delivery');

    // Admin manually delivers credential -> transitions order to delivered + completed!
    const deliverRes = await request(app)
      .post(`/api/marketplace/admin/orders/${safepayPending.body.order._id}/deliver`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({
        deliverables: [
          {
            deliveryType: 'license_key',
            label: 'Manual Tool License',
            code: 'MANUAL-KEY-7777',
            licenseTerms: 'Annual Single Seat',
            notes: 'Enter key in settings.',
          },
        ],
        fulfilmentNote: 'Fulfilled manually by QA admin.',
      });
    expect(deliverRes.status).toBe(200);
    expect(deliverRes.body.order.deliveryStatus).toBe('delivered');
    expect(deliverRes.body.order.orderStatus).toBe('completed');
    expect(deliverRes.body.order.deliveredItems[0].code).toBe('MANUAL-KEY-7777');
  });
});
