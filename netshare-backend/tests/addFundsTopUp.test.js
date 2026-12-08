import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "../server.js";
import User from "../models/User.js";
import Wallet from "../models/Wallet.js";
import NodeDevice from "../models/NodeDevice.js";
import TopUpRequest from "../models/TopUpRequest.js";
import TopUpQuote from "../models/TopUpQuote.js";
import PaymentEvent from "../models/PaymentEvent.js";
import PricingPolicy from "../models/PricingPolicy.js";
import CreditTransaction from "../models/CreditTransaction.js";
import AdminLog from "../models/AdminLog.js";
import Notification from "../models/Notification.js";
import TestingTask from "../models/TestingTask.js";
import generateToken from "../utils/generateToken.js";
import { invalidatePricingPolicyCache } from "../services/pricingService.js";
import { setSafepayClientFactoryForTest } from "../services/paymentProviders/safepayProvider.js";

const WEBHOOK_SECRET = "whsec_topup_e2e_secret_9001";
const validPngBase64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString("base64");

const signWebhook = (rawJsonString) =>
  crypto.createHmac("sha512", WEBHOOK_SECRET).update(Buffer.from(rawJsonString, "utf8")).digest("hex");

describe("NetShare Complete Add Funds, Wallet Top-Up & Payment Workflow", () => {
  let clientUser;
  let nodeUser;
  let adminUser;
  let nodeDevice;
  let clientToken;
  let nodeToken;
  let adminToken;
  let seq = 0;
  const gatewayState = new Map();

  beforeAll(async () => {
    process.env.SAFEPAY_API_KEY = "sp_test_key";
    process.env.SAFEPAY_SECRET_KEY = "sp_test_secret";
    process.env.SAFEPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
    process.env.SAFEPAY_ENV = "sandbox";

    setSafepayClientFactoryForTest(() => ({
      client: { passport: { create: async () => ({ data: "tbt_topup_test" }) } },
      checkout: {
        createCheckoutUrl: ({ tracker, order_id, redirect_url }) =>
          `https://sandbox.getsafepay.com/checkout?tracker=${tracker}&ref=${order_id}&redirect=${encodeURIComponent(redirect_url)}`,
      },
      payments: {
        session: {
          setup: async (payload) => {
            const tracker = `track_topup_${++seq}_${Date.now()}`;
            gatewayState.set(tracker, {
              state: "TRACKER_STARTED",
              currency: payload.currency,
              amountMinor: payload.amount,
            });
            return { data: { tracker: { token: tracker, state: "TRACKER_STARTED" } } };
          },
        },
      },
      reporter: {
        payments: {
          fetch: async (trackerToken) => {
            const st = gatewayState.get(trackerToken) || { state: "TRACKER_STARTED", currency: "PKR", amountMinor: 0 };
            return {
              data: {
                tracker: {
                  token: trackerToken,
                  state: st.state,
                  purchase_totals: {
                    quote_amount: { currency: st.currency, amount: st.amountMinor },
                  },
                },
              },
            };
          },
        },
      },
    }));

    const ts = Date.now();
    [clientUser, nodeUser, adminUser] = await User.create([
      { name: "TopUp Client", email: `topup_client_${ts}@test.io`, password: "hash", role: "platform_client", isVerified: true },
      { name: "TopUp Node", email: `topup_node_${ts}@test.io`, password: "hash", role: "both", isVerified: true },
      { name: "TopUp Admin", email: `topup_admin_${ts}@test.io`, password: "hash", role: "admin", isVerified: true },
    ]);

    clientToken = generateToken(clientUser._id, clientUser.role);
    nodeToken = generateToken(nodeUser._id, nodeUser.role);
    adminToken = generateToken(adminUser._id, adminUser.role);

    await Wallet.create([
      { userId: clientUser._id, balance: 0, purchasedCredits: 0, earnedCredits: 0, withdrawableCredits: 0 },
      { userId: nodeUser._id, balance: 0, purchasedCredits: 0, earnedCredits: 0, withdrawableCredits: 0 },
      { userId: adminUser._id, balance: 0 },
    ]);

    const now = new Date();
    nodeDevice = await NodeDevice.create({
      userId: nodeUser._id,
      deviceName: `TopUpNode_${ts}`,
      deviceId: `topup_dev_${ts}`,
      region: "Pakistan",
      countryCode: "PK",
      countryName: "Pakistan",
      egressCountryCode: "PK",
      egressCountryName: "Pakistan",
      egressVerified: true,
      egressDetectionMethod: "backend_http_egress",
      egressDetectedAt: now,
      egressExpiresAt: new Date(now.getTime() + 3600_000),
      egressConnectionClass: "direct",
      geoConfidence: "high",
      status: "active",
      bandwidthLimitMB: 2048,
      maxConcurrentTasks: 5,
      lastSeenAt: now,
    });

    await Promise.all([TopUpRequest.init(), TopUpQuote.init(), PaymentEvent.init(), CreditTransaction.init()]);
  });

  afterAll(async () => {
    setSafepayClientFactoryForTest(null);
    const userIds = [clientUser?._id, nodeUser?._id, adminUser?._id].filter(Boolean);
    await TestingTask.deleteMany({ clientId: { $in: userIds } });
    await PaymentEvent.deleteMany({ topUpId: { $in: (await TopUpRequest.find({ userId: { $in: userIds } }).select("_id")).map((x) => x._id) } });
    await CreditTransaction.deleteMany({ userId: { $in: userIds } });
    await TopUpQuote.deleteMany({ userId: { $in: userIds } });
    await TopUpRequest.deleteMany({ userId: { $in: userIds } });
    await AdminLog.deleteMany({ adminId: { $in: userIds } });
    await Notification.deleteMany({ userId: { $in: userIds } });
    await PricingPolicy.deleteMany({ updatedBy: adminUser?._id });
    invalidatePricingPolicyCache();
    await NodeDevice.deleteMany({ _id: nodeDevice?._id });
    await Wallet.deleteMany({ userId: { $in: userIds } });
    await User.deleteMany({ _id: { $in: userIds } });
  });

  it("enforces admin-configured purchase rate, packages, fees, bonus credits & rejects price tampering", async () => {
    // Rejects manual bank transfer when no destination is configured
    const quoteNoBank = await request(app)
      .post("/api/wallet/top-ups/quote")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({ creditsRequested: 100, paymentMethod: "bank_transfer" })
      .expect(200);

    const failManual = await request(app)
      .post("/api/wallet/top-ups")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({
        amount: 100,
        quoteReference: quoteNoBank.body.quote.quoteReference,
        paymentMethod: "bank_transfer",
        referenceNumber: `BANK_UNCONF_${Date.now()}`,
        proofMime: "image/png",
        proofBase64: validPngBase64,
      });
    expect(failManual.status).toBe(400);

    // Admin configures distinct purchase rate (2.5 PKR/cr), 50 bonus on 500 pack, 2% Safepay fee, and Bank Destination
    await request(app)
      .put("/api/admin/billing/pricing-policy")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        nodeRevenueSharePercent: 70,
        platformRevenueSharePercent: 30,
        pkrPerCredit: 1,
        topUpSettings: {
          pkrPerPurchasedCredit: 2.5,
          minTopUpCredits: 50,
          maxTopUpCredits: 25000,
          creditPackages: [
            { credits: 100, bonusCredits: 0, label: "Starter" },
            { credits: 500, bonusCredits: 50, label: "Promo Pack" },
            { credits: 1000, bonusCredits: 150, label: "Growth" },
          ],
          safepayEnabled: true,
          manualTransferEnabled: true,
          fees: { safepayPercent: 2, safepayFixedPkr: 10, manualPercent: 0, manualFixedPkr: 0 },
          bankDestination: {
            bankName: "Meezan Bank",
            accountTitle: "NetShare Billing",
            accountNumber: "010203040506",
            iban: "PK36MEZN00010203040506",
            instructions: "Include top-up ref in transfer memo",
          },
        },
        changeNote: "Configure 2.5 PKR top-up rate and Meezan destination",
        confirmChange: true,
      })
      .expect(201);

    const cfgRes = await request(app)
      .get("/api/wallet/top-up-config")
      .set("Authorization", `Bearer ${clientToken}`)
      .expect(200);
    expect(cfgRes.body.conversionRatePkrPerCredit).toBe(2.5);
    expect(cfgRes.body.methods.manualBank.available).toBe(true);
    expect(cfgRes.body.methods.manualBank.destination.bankName).toBe("Meezan Bank");

    // Out-of-range rejected
    await request(app)
      .post("/api/wallet/top-ups/quote")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({ creditsRequested: 10, paymentMethod: "safepay" })
      .expect(400);

    // 500 cr @ 2.5 = 1250 PKR + 2% (25) + 10 fixed = 1285 PKR + 50 bonus credits -> 550 total credits
    const qRes = await request(app)
      .post("/api/wallet/top-ups/quote")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({ creditsRequested: 500, paymentMethod: "safepay" })
      .expect(200);
    expect(qRes.body.quote.subtotalPkr).toBe(1250);
    expect(qRes.body.quote.feePkr).toBe(35);
    expect(qRes.body.quote.totalPayablePkr).toBe(1285);
    expect(qRes.body.quote.bonusCredits).toBe(50);
    expect(qRes.body.quote.totalCreditsToReceive).toBe(550);

    // Price tampering rejected
    await request(app)
      .post("/api/wallet/top-ups/safepay")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({
        quoteReference: qRes.body.quote.quoteReference,
        creditsRequested: 500,
        expectedAmountPkr: 100,
      })
      .expect(400);
  });

  it("executes Safepay sandbox top-up with cancel guard, webhook idempotency & non-withdrawable purchased credits", async () => {
    const qRes = await request(app)
      .post("/api/wallet/top-ups/quote")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({ creditsRequested: 500, paymentMethod: "safepay" })
      .expect(200);

    // Cancelled payment leaves wallet untouched
    const cancelInit = await request(app)
      .post("/api/wallet/top-ups/safepay")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({ quoteReference: qRes.body.quote.quoteReference, idempotencyKey: `idem_cancel_${Date.now()}` })
      .expect(201);
    await request(app)
      .post(`/api/wallet/top-ups/${cancelInit.body.topUp._id}/cancel`)
      .set("Authorization", `Bearer ${clientToken}`)
      .expect(200);
    expect((await Wallet.findOne({ userId: clientUser._id })).balance).toBe(0);

    // Valid Safepay checkout + webhook settlement (only credits once even on duplicate webhook)
    const initRes = await request(app)
      .post("/api/wallet/top-ups/safepay")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({ quoteReference: qRes.body.quote.quoteReference, idempotencyKey: `idem_ok_${Date.now()}` })
      .expect(201);
    expect(initRes.body.topUp.paymentPurpose).toBe("wallet_topup");
    expect(initRes.body.topUp.status).toBe("pending_payment");
    expect(initRes.body.topUp.isSandbox).toBe(true);
    expect((await Wallet.findOne({ userId: clientUser._id })).balance).toBe(0);

    const tracker = initRes.body.trackerToken;
    gatewayState.set(tracker, { state: "PAID", currency: "PKR", amountMinor: 128500 });

    const webhookPayload = JSON.stringify({
      type: "payment.succeeded",
      token: `evt_sp_topup_${Date.now()}`,
      data: { tracker, state: "PAID", currency: "PKR", amount: 128500 },
    });
    const sig = signWebhook(webhookPayload);

    await request(app)
      .post("/api/payments/safepay/webhook")
      .set("Content-Type", "application/json")
      .set("X-SFPY-SIGNATURE", sig)
      .send(webhookPayload)
      .expect(200);

    // Replay same webhook + call verify -> still only credited ONCE
    const dupRes = await request(app)
      .post("/api/payments/safepay/webhook")
      .set("Content-Type", "application/json")
      .set("X-SFPY-SIGNATURE", sig)
      .send(webhookPayload)
      .expect(200);
    expect(dupRes.body.duplicate).toBe(true);

    const verifyRes = await request(app)
      .post(`/api/wallet/top-ups/${initRes.body.topUp._id}/verify`)
      .set("Authorization", `Bearer ${clientToken}`)
      .expect(200);
    expect(verifyRes.body.verified).toBe(true);
    expect(verifyRes.body.topUp.canonicalStatus).toBe("completed");

    const w = await Wallet.findOne({ userId: clientUser._id });
    expect(w.balance).toBe(550);
    expect(w.purchasedCredits).toBe(500);
    expect(w.promotionalCredits).toBe(50);
    expect(w.earnedCredits).toBe(0);
    expect(w.withdrawableCredits).toBe(0);

    // Purchased credits cannot be withdrawn as earnings even by node_participant / both role
    const nodeQuote = await request(app)
      .post("/api/wallet/top-ups/quote")
      .set("Authorization", `Bearer ${nodeToken}`)
      .send({ creditsRequested: 100, paymentMethod: "safepay" })
      .expect(200);
    const nodeInit = await request(app)
      .post("/api/wallet/top-ups/safepay")
      .set("Authorization", `Bearer ${nodeToken}`)
      .send({ quoteReference: nodeQuote.body.quote.quoteReference, idempotencyKey: `idem_node_${Date.now()}` })
      .expect(201);
    gatewayState.set(nodeInit.body.trackerToken, { state: "PAID", currency: "PKR", amountMinor: 26500 });
    await request(app)
      .post(`/api/wallet/top-ups/${nodeInit.body.topUp._id}/verify`)
      .set("Authorization", `Bearer ${nodeToken}`)
      .expect(200);
    expect((await Wallet.findOne({ userId: nodeUser._id })).purchasedCredits).toBe(100);
    expect((await Wallet.findOne({ userId: nodeUser._id })).withdrawableCredits).toBe(0);

    const wdBlocked = await request(app)
      .post("/api/wallet/withdrawals")
      .set("Authorization", `Bearer ${nodeToken}`)
      .send({ amount: 50, method: "bank_transfer", accountDetails: "03001234567" });
    expect(wdBlocked.status).toBe(409);

    // Download receipt
    const receiptRes = await request(app)
      .get(`/api/wallet/top-ups/${initRes.body.topUp._id}/receipt`)
      .set("Authorization", `Bearer ${clientToken}`)
      .expect(200);
    expect(receiptRes.text).toContain("NETSHARE WALLET TOP-UP RECEIPT");
    expect(receiptRes.text).toContain("Safepay Sandbox");

    // Submit a real task using purchased credits
    const taskRes = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({ targetUrl: "https://example.com", serviceType: "performance_testing", targetRegion: "Pakistan", executionLimit: 1 })
      .expect(201);
    expect(taskRes.body.task.estimatedCost).toBeGreaterThanOrEqual(8);
    expect((await Wallet.findOne({ userId: clientUser._id })).balance).toBeLessThan(550);
  });

  it("handles manual bank transfer verification, duplicate receipt flagging, request-info & idempotent approval", async () => {
    const qRes = await request(app)
      .post("/api/wallet/top-ups/quote")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({ creditsRequested: 100, paymentMethod: "bank_transfer" })
      .expect(200);

    const ref = `BANK-REF-${Date.now()}`;
    const balBefore = (await Wallet.findOne({ userId: clientUser._id })).balance;
    const purBefore = (await Wallet.findOne({ userId: clientUser._id })).purchasedCredits;

    const sub = await request(app)
      .post("/api/wallet/top-ups")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({
        amount: 100,
        quoteReference: qRes.body.quote.quoteReference,
        paymentMethod: "bank_transfer",
        referenceNumber: ref,
        proofMime: "image/png",
        proofBase64: validPngBase64,
      })
      .expect(201);
    expect(sub.body.request.canonicalStatus).toBe("pending_verification");
    expect((await Wallet.findOne({ userId: clientUser._id })).balance).toBe(balBefore);

    // Duplicate reference rejected
    await request(app)
      .post("/api/wallet/top-ups")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({
        amount: 100,
        quoteReference: qRes.body.quote.quoteReference,
        paymentMethod: "bank_transfer",
        referenceNumber: ref.toLowerCase(),
        proofMime: "image/png",
        proofBase64: validPngBase64,
      })
      .expect(409);

    // Second request with DIFFERENT ref but SAME receipt bytes triggers duplicate proof detection for admin
    const subDupHash = await request(app)
      .post("/api/wallet/top-ups")
      .set("Authorization", `Bearer ${clientToken}`)
      .send({
        amount: 100,
        quoteReference: qRes.body.quote.quoteReference,
        paymentMethod: "bank_transfer",
        referenceNumber: `${ref}-2`,
        proofMime: "image/png",
        proofBase64: validPngBase64,
      })
      .expect(201);
    expect(subDupHash.body.request.duplicateProofDetected).toBe(true);

    // Admin requests info, then approves first & rejects second
    await request(app)
      .post(`/api/admin/payments/top-ups/${sub.body.request._id}/request-info`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ adminNote: "Please confirm sender bank branch" })
      .expect(200);

    const approve1 = await request(app)
      .post(`/api/admin/payments/top-ups/${sub.body.request._id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ adminNote: "Confirmed 250 PKR received in Meezan statement" })
      .expect(200);
    expect(approve1.body.request.canonicalStatus).toBe("completed");

    // Duplicate approval blocked
    await request(app)
      .post(`/api/admin/payments/top-ups/${sub.body.request._id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ adminNote: "Duplicate click" })
      .expect(409);

    const wAfter = await Wallet.findOne({ userId: clientUser._id });
    expect(wAfter.balance).toBe(balBefore + 100);
    expect(wAfter.purchasedCredits).toBe(purBefore + 100);
    expect(wAfter.earnedCredits).toBe(0);

    // Reject second without crediting
    await request(app)
      .post(`/api/admin/payments/top-ups/${subDupHash.body.request._id}/reject`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ adminNote: "Duplicate screenshot receipt rejected" })
      .expect(200);
    expect((await Wallet.findOne({ userId: clientUser._id })).balance).toBe(balBefore + 100);

    // Restore default pricing policy cleanly
    await request(app)
      .put("/api/admin/billing/pricing-policy")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        nodeRevenueSharePercent: 70,
        platformRevenueSharePercent: 30,
        pkrPerCredit: 1,
        changeNote: "Restore standard 1 PKR test policy",
        confirmChange: true,
      })
      .expect(201);
  });
});
