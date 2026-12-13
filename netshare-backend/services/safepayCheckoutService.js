import crypto from "node:crypto";
import mongoose from "mongoose";
import User from "../models/User.js";
import Cart from "../models/Cart.js";
import Wallet from "../models/Wallet.js";
import MarketplaceProduct from "../models/MarketplaceProduct.js";
import MarketplaceOrder from "../models/MarketplaceOrder.js";
import TopUpRequest from "../models/TopUpRequest.js";
import PaymentEvent from "../models/PaymentEvent.js";
import CreditTransaction from "../models/CreditTransaction.js";
import TestingTask from "../models/TestingTask.js";
import SslCertificateMonitor from "../models/SslCertificateMonitor.js";
import RegionalUptimeMonitor from "../models/RegionalUptimeMonitor.js";
import ContentChangeMonitor from "../models/ContentChangeMonitor.js";
import EcommerceMonitor from "../models/EcommerceMonitor.js";
import { validateTarget } from "./targetValidationService.js";
import { resolveSupportedCountry } from "./geoIpService.js";
import AdminLog from "../models/AdminLog.js";
import { estimateTaskPrice } from "./pricingService.js";
import { runTransaction } from "../lib/mongoTransaction.js";
import { enqueueTask } from "./taskQueueService.js";
import { statusNotification, emitUserEvent, notifyAndPush } from "./notificationService.js";
import {
  safepayProvider,
  toMinorUnits,
  fromMinorUnits,
} from "./paymentProviders/safepayProvider.js";
import { getProductPricePkr } from "./cartService.js";
import {
  applyOrderDeliveryOutcome,
  assignInventoryDeliverablesForOrder,
  notifyAdminsPendingFulfillment,
  sanitizeOrderForResponse,
} from "./digitalDeliveryService.js";
import { sendMarketplaceOrderEmail } from "./emailService.js";
import { handleTopUpWebhookEvent } from "./safepayTopUpService.js";
import config from "../config/env.js";

const checkoutErr = (status, message, code = undefined) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

const generateOrderNumber = () => {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `NS-ORD-${datePart}-${rand}`;
};

export const safeOrderView = (orderDoc, { includeSecrets = false } = {}) => {
  if (!orderDoc) return null;
  return sanitizeOrderForResponse(orderDoc, { includeSecrets });
};

const summarizeOrderName = (items = []) => {
  if (!items.length) return "NetShare Marketplace Order";
  if (items.length === 1) return `${items[0].quantity}x ${items[0].name}`;
  return `${items[0].quantity}x ${items[0].name} (+${items.length - 1} more)`;
};

/**
 * Initiates a Safepay Express Checkout order from the client's authenticated Cart.
 * Strictly ignores any frontend-supplied prices, totals, or discounts.
 */
export const initiateSafepayCheckout = async (
  userId,
  { idempotencyKey = null, successUrl = null, cancelUrl = null, selectedItemIds = null, directItem = null } = {}
) => {
  const cleanIdemKey =
    typeof idempotencyKey === "string" && idempotencyKey.trim()
      ? idempotencyKey.trim().slice(0, 128)
      : undefined;

  const user = await User.findById(userId).select("name email status").lean();
  if (!user) throw checkoutErr(404, "Client account not found");

  let checkoutSource = "cart";
  let sourceEntries = [];
  let purchasedCartItemIds = [];

  if (directItem && directItem.productId) {
    checkoutSource = "direct_buy_now";
    const qty = Number(directItem.quantity || 1);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
      throw checkoutErr(400, "Quantity must be an integer between 1 and 100");
    }
    const directProd = await MarketplaceProduct.findById(directItem.productId);
    if (!directProd) throw checkoutErr(404, "Marketplace product not found");
    sourceEntries = [
      {
        itemId: null,
        productId: directProd,
        quantity: qty,
        configSnapshot: directItem.config || null,
        configKey: directItem.config ? "direct" : "default",
      },
    ];
  } else {
    const cart = await Cart.findOne({ userId }).populate("items.productId");
    if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
      throw checkoutErr(400, "Your shopping cart is empty");
    }
    if (Array.isArray(selectedItemIds) && selectedItemIds.length > 0) {
      const selectedSet = new Set(selectedItemIds.map((id) => String(id)));
      sourceEntries = cart.items.filter((entry) => selectedSet.has(String(entry.itemId)));
      if (sourceEntries.length === 0) {
        throw checkoutErr(400, "None of the selected cart items were found in your cart");
      }
    } else {
      sourceEntries = cart.items;
    }
    purchasedCartItemIds = sourceEntries.map((entry) => String(entry.itemId));
  }

  const lineItems = [];
  let subtotalMinor = 0;
  let totalCommissionMinor = 0;
  let totalNodePoolMinor = 0;
  let anyDemoProduct = false;

  for (const entry of sourceEntries) {
    const product = entry.productId && typeof entry.productId === "object" && entry.productId._id
      ? entry.productId
      : await MarketplaceProduct.findById(entry.productId);

    if (!product || product.status !== "active") {
      throw checkoutErr(409, `Service "${product?.name || entry.productId}" is unavailable or disabled`);
    }
    if (product.isDemo && (config.isProduction || safepayProvider.environment === "production")) {
      throw checkoutErr(403, `Demonstration product "${product.name}" cannot be purchased with production payments`);
    }
    if (product.isDemo) anyDemoProduct = true;
    if (Number(product.stock || 0) < entry.quantity) {
      throw checkoutErr(409, `Insufficient stock for "${product.name}" (available: ${product.stock || 0})`);
    }
    if (product.allowsQuantity === false && entry.quantity > 1) {
      throw checkoutErr(400, `Quantity cannot exceed 1 for "${product.name}"`);
    }

    const unitPricePkr = getProductPricePkr(product);
    if (unitPricePkr <= 0) {
      throw checkoutErr(409, `Service "${product.name}" does not have a valid PKR price`);
    }

    const unitPriceMinor = toMinorUnits(unitPricePkr, "PKR");
    const lineSubtotalMinor = unitPriceMinor * entry.quantity;
    const commissionBps = Number.isFinite(Number(product.commissionBps))
      ? Number(product.commissionBps)
      : 1500;
    const commissionMinor = Math.round((lineSubtotalMinor * commissionBps) / 10000);
    const nodeRewardPoolMinor = Math.max(0, lineSubtotalMinor - commissionMinor);

    subtotalMinor += lineSubtotalMinor;
    totalCommissionMinor += commissionMinor;
    totalNodePoolMinor += nodeRewardPoolMinor;

    lineItems.push({
      productId: product._id,
      name: product.name,
      description: product.description,
      category: product.category || "other",
      fulfillmentType: product.fulfillmentType || "digital_good",
      serviceType: product.serviceType || null,
      creditGrant: Number(product.creditGrant || 0),
      allowsQuantity: product.allowsQuantity !== false,
      configSnapshot: entry.configSnapshot || null,
      configKey: entry.configKey || "default",
      quantity: entry.quantity,
      unitPricePkr,
      unitPriceMinor,
      subtotalPkr: fromMinorUnits(lineSubtotalMinor, "PKR"),
      subtotalMinor: lineSubtotalMinor,
      commissionBps,
      commissionMinor,
      nodeRewardPoolMinor,
    });
  }

  const totalMinor = subtotalMinor;
  const totalPkr = fromMinorUnits(totalMinor, "PKR");
  const requestHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify(
        lineItems.map((l) => ({
          productId: String(l.productId),
          quantity: l.quantity,
          configKey: l.configKey,
          unitPriceMinor: l.unitPriceMinor,
        }))
      )
    )
    .digest("hex");

  if (cleanIdemKey) {
    const existing = await MarketplaceOrder.findOne({
      userId,
      idempotencyKey: cleanIdemKey,
    });
    if (existing) {
      if (existing.requestHash && existing.requestHash !== requestHash) {
        throw checkoutErr(409, "Idempotency-Key already used with different cart items");
      }
      if (existing.paymentStatus === "paid") {
        throw checkoutErr(409, "Order is already paid");
      }

      const issuedAt = new Date(
        existing.safepayLastCheckedAt || existing.updatedAt || existing.createdAt || 0
      ).getTime();
      const sessionAgeMs = Date.now() - (Number.isFinite(issuedAt) ? issuedAt : 0);
      const isFreshPending =
        existing.paymentStatus === "pending" &&
        Boolean(existing.safepayCheckoutUrl) &&
        Boolean(existing.safepayTrackerToken) &&
        sessionAgeMs < 60 * 1000;

      if (isFreshPending) {
        return {
          order: safeOrderView(existing),
          checkoutUrl: existing.safepayCheckoutUrl,
          trackerToken: existing.safepayTrackerToken,
          deduplicated: true,
        };
      }

      // Mint a fresh Safepay Time-Based Token (tbt) so returning users never hit "Session expired!"
      let trackerUsable = false;
      if (existing.paymentStatus === "pending" && existing.safepayTrackerToken) {
        try {
          const statusReport = await safepayProvider.fetchPaymentStatus(
            existing.safepayTrackerToken
          );
          if (statusReport?.state === "TRACKER_ENDED") {
            const confirmed = await confirmPaidOrderTransaction(existing._id, "safepay_reporter");
            return {
              order: confirmed,
              checkoutUrl: existing.safepayCheckoutUrl,
              trackerToken: existing.safepayTrackerToken,
              deduplicated: true,
            };
          }
          trackerUsable = statusReport?.state === "TRACKER_STARTED";
        } catch {
          trackerUsable = false;
        }
      }

      if (trackerUsable) {
        const freshTbt = await safepayProvider.createPassportToken();
        const refreshedUrl = safepayProvider.createCheckoutUrl({
          trackerToken: existing.safepayTrackerToken,
          tbt: freshTbt,
          orderNumber: existing.orderNumber,
          successUrl,
          cancelUrl,
        });
        existing.safepayCheckoutUrl = refreshedUrl;
        existing.safepayLastCheckedAt = new Date();
        await existing.save();
        return {
          order: safeOrderView(existing),
          checkoutUrl: refreshedUrl,
          trackerToken: existing.safepayTrackerToken,
          deduplicated: true,
        };
      }

      const freshSession = await safepayProvider.createPaymentSession({
        orderId: existing._id,
        orderNumber: existing.orderNumber,
        amountMinor: existing.totalMinor,
        currency: existing.currency || "PKR",
        metadata: { client_id: String(userId), refreshed: true },
      });
      const freshUrl = safepayProvider.createCheckoutUrl({
        trackerToken: freshSession.trackerToken,
        tbt: freshSession.tbt,
        orderNumber: existing.orderNumber,
        successUrl,
        cancelUrl,
      });
      existing.safepayTrackerToken = freshSession.trackerToken;
      existing.safepayEnvironment = freshSession.environment;
      existing.safepayCheckoutUrl = freshUrl;
      existing.safepayLastState = freshSession.trackerState;
      existing.safepayLastCheckedAt = new Date();
      existing.paymentStatus = "pending";
      existing.orderStatus = "pending_payment";
      existing.status = "pending_payment";
      await existing.save();

      return {
        order: safeOrderView(existing),
        checkoutUrl: freshUrl,
        trackerToken: freshSession.trackerToken,
        deduplicated: true,
      };
    }
  }

  const orderId = new mongoose.Types.ObjectId();
  const orderNumber = generateOrderNumber();

  const session = await safepayProvider.createPaymentSession({
    orderId,
    orderNumber,
    amountMinor: totalMinor,
    currency: "PKR",
    metadata: {
      client_id: String(userId),
      line_count: lineItems.length,
    },
  });

  const checkoutUrl = safepayProvider.createCheckoutUrl({
    trackerToken: session.trackerToken,
    tbt: session.tbt,
    orderNumber,
    successUrl,
    cancelUrl,
  });

  try {
    const order = await MarketplaceOrder.create({
      _id: orderId,
      orderNumber,
      userId,
      productId: lineItems[0].productId,
      productName: summarizeOrderName(lineItems),
      creditsSpent: 0,
      items: lineItems,
      currency: "PKR",
      subtotalPkr: totalPkr,
      subtotalMinor,
      discountPkr: 0,
      discountMinor: 0,
      totalPkr,
      totalMinor,
      paymentProvider: "safepay",
      safepayTrackerToken: session.trackerToken,
      safepayEnvironment: session.environment,
      safepayCheckoutUrl: checkoutUrl,
      safepayIntent: "CYBERSOURCE",
      safepayLastState: session.trackerState,
      paymentStatus: "pending",
      orderStatus: "pending_payment",
      status: "pending_payment",
      idempotencyKey: cleanIdemKey,
      requestHash,
      customerSnapshot: {
        name: user.name || "",
        email: user.email || "",
      },
      platformCommissionMinor: totalCommissionMinor,
      nodeRewardPoolMinor: totalNodePoolMinor,
      checkoutSource,
      purchasedCartItemIds,
      isDemoOrder: anyDemoProduct,
    });

    return {
      order: safeOrderView(order),
      checkoutUrl,
      trackerToken: session.trackerToken,
      deduplicated: false,
    };
  } catch (error) {
    if (error.code === 11000 && cleanIdemKey) {
      const concurrent = await MarketplaceOrder.findOne({ userId, idempotencyKey: cleanIdemKey });
      if (concurrent) {
        return {
          order: safeOrderView(concurrent),
          checkoutUrl: concurrent.safepayCheckoutUrl,
          trackerToken: concurrent.safepayTrackerToken,
          deduplicated: true,
        };
      }
    }
    throw error;
  }
};

/**
 * Generates a fresh Safepay session/checkout URL for an unpaid/failed order without
 * creating a duplicate order or duplicate ledger charge.
 */
export const retrySafepayOrderCheckout = async (userId, orderIdOrNumber) => {
  const query = mongoose.isValidObjectId(orderIdOrNumber)
    ? { _id: orderIdOrNumber, userId }
    : { orderNumber: orderIdOrNumber, userId };

  const order = await MarketplaceOrder.findOne(query);
  if (!order) throw checkoutErr(404, "Order not found");
  if (order.paymentProvider !== "safepay") {
    throw checkoutErr(400, "Only Safepay orders support payment retry");
  }
  if (order.paymentStatus === "paid") {
    throw checkoutErr(409, "Order is already paid");
  }
  if (!["pending", "failed", "cancelled"].includes(order.paymentStatus)) {
    throw checkoutErr(409, `Order cannot be retried from payment status "${order.paymentStatus}"`);
  }

  // Re-validate product availability and live prices before allowing retry
  let expectedTotalMinor = 0;
  for (const item of order.items || []) {
    const product = await MarketplaceProduct.findById(item.productId).lean();
    if (!product || product.status !== "active" || Number(product.stock || 0) < item.quantity) {
      throw checkoutErr(409, `Service "${item.name}" is no longer available in requested quantity`);
    }
    expectedTotalMinor += toMinorUnits(getProductPricePkr(product), "PKR") * item.quantity;
  }
  if (expectedTotalMinor !== order.totalMinor) {
    throw checkoutErr(409, "Service pricing changed since this order was created; please place a new cart checkout");
  }

  const session = await safepayProvider.createPaymentSession({
    orderId: order._id,
    orderNumber: order.orderNumber,
    amountMinor: order.totalMinor,
    currency: order.currency || "PKR",
    metadata: { client_id: String(userId), retry: true },
  });

  const checkoutUrl = safepayProvider.createCheckoutUrl({
    trackerToken: session.trackerToken,
    tbt: session.tbt,
    orderNumber: order.orderNumber,
  });

  order.safepayTrackerToken = session.trackerToken;
  order.safepayEnvironment = session.environment;
  order.safepayCheckoutUrl = checkoutUrl;
  order.safepayLastState = session.trackerState;
  order.paymentStatus = "pending";
  order.orderStatus = "pending_payment";
  order.status = "pending_payment";
  await order.save();

  return {
    order: safeOrderView(order),
    checkoutUrl,
    trackerToken: session.trackerToken,
  };
};

/**
 * Atomically marks a verified paid order as confirmed, records immutable ledger
 * entries (client payment, marketplace order, platform commission, and credit top-up
 * if applicable), reserves stock, activates purchased task services once, and notifies client.
 */
export const confirmPaidOrderTransaction = async (orderId, verificationSource = "safepay_webhook") => {
  const createdTaskIdsToEnqueue = [];
  let confirmedOrder = null;
  let newlyConfirmed = false;
  let newlyDelivered = false;
  let shortageProducts = [];

  await runTransaction(async (session) => {
    const order = await MarketplaceOrder.findById(orderId).session(session);
    if (!order) throw checkoutErr(404, "Order not found");

    const needsDigitalRetry =
      order.paymentStatus === "paid" &&
      ["pending_delivery", "partially_delivered"].includes(order.deliveryStatus);

    if (order.paymentStatus === "paid" && order.ledgerRecordedAt && order.activatedAt && !needsDigitalRetry) {
      confirmedOrder = order;
      return;
    }

    if (order.paymentStatus !== "paid") {
      newlyConfirmed = true;
    }

    const txIds = [...(order.paymentTransactionIds || [])];
    const items = Array.isArray(order.items) ? order.items : [];
    let stockShortage = false;

    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx];

      if (!order.activatedAt) {
        const updatedProduct = await MarketplaceProduct.findOneAndUpdate(
          { _id: item.productId, stock: { $gte: item.quantity } },
          { $inc: { stock: -item.quantity } },
          { new: true, session }
        );
        if (!updatedProduct) {
          stockShortage = true;
        }
      }

      if (!order.ledgerRecordedAt && item.fulfillmentType === "credit_topup") {
        const creditsToGrant = Number(item.creditGrant || 0) * item.quantity;
        if (creditsToGrant > 0) {
          const existingWallet = await Wallet.findOne({ userId: order.userId }).session(session);
          const balanceBefore = Number(existingWallet?.balance || 0);
          const updatedWallet = await Wallet.findOneAndUpdate(
            { userId: order.userId },
            { $inc: { balance: creditsToGrant } },
            { upsert: true, new: true, session }
          );
          const balanceAfter = Number(updatedWallet?.balance ?? balanceBefore + creditsToGrant);
          const topupKey = `safepay:topup:${order._id}:${idx}`;
          if (!(await CreditTransaction.exists({ idempotencyKey: topupKey }).session(session))) {
            const [topupTx] = await CreditTransaction.create(
              [
                {
                  userId: order.userId,
                  orderId: order._id,
                  category: "topup",
                  currency: "CREDITS",
                  provider: "safepay",
                  type: "credit",
                  amount: creditsToGrant,
                  balanceBefore,
                  balanceAfter,
                  description: `Safepay wallet credit pack (${order.orderNumber}): ${item.name}`,
                  status: "completed",
                  idempotencyKey: topupKey,
                },
              ],
              { session }
            );
            txIds.push(topupTx._id);
          }
        }
      }

      if (
        !order.activatedAt &&
        item.fulfillmentType === "task_service" &&
        item.configSnapshot?.targetUrl &&
        item.configSnapshot?.targetRegion &&
        (item.serviceType !== "BROWSER_PAGE_INSPECT" || config.browserPageInspectEnabled === true) &&
        (item.serviceType !== "PUBLIC_DATA_FETCH" || config.publicDataFetchEnabled === true) &&
        (item.serviceType !== "SSL_CERTIFICATE_CHECK" || config.sslCertificateMonitorEnabled === true)
      ) {
        const isSingleExecOnly = ["PUBLIC_DATA_FETCH", "BROWSER_PAGE_INSPECT", "SSL_CERTIFICATE_CHECK"].includes(item.serviceType);
        const executionLimit = isSingleExecOnly ? 1 : Number(item.configSnapshot.executionLimit || item.quantity || 1);
        const [task] = await TestingTask.create(
          [
            {
              clientId: order.userId,
              targetUrl: item.configSnapshot.targetUrl,
              serviceType: item.serviceType || "performance_testing",
              targetRegion: item.configSnapshot.targetRegion,
              executionLimit: Math.min(100, Math.max(1, executionLimit)),
              estimatedCost: Math.max(1, Number(item.creditGrant || item.unitPricePkr || 1)),
              status: "pending",
              pricingSnapshot: {
                source: "marketplace_safepay_order",
                orderId: String(order._id),
                orderNumber: order.orderNumber,
                totalMinor: item.subtotalMinor,
              },
            },
          ],
          { session }
        );
        createdTaskIdsToEnqueue.push(task._id);
        order.activatedTasks.push(task._id);
      }

      if (
        !order.activatedAt &&
        item.fulfillmentType === "monitor_service" &&
        item.configSnapshot?.targetUrl &&
        item.configSnapshot?.targetRegion
      ) {
        let targetCheck;
        try { targetCheck = await validateTarget(item.configSnapshot.targetUrl); } catch { targetCheck = { valid: false }; }
        const country = resolveSupportedCountry(item.configSnapshot.targetRegion);
        if (targetCheck?.valid && country) {
          const maxRuns = Math.min(500, Math.max(1, Number(item.configSnapshot.executionLimit || item.quantity || 12)));
          const perRunCredits = Math.max(1, Math.round(Number(item.creditGrant || item.unitPricePkr || 10) / maxRuns));
          const creditBudget = perRunCredits * maxRuns;
          const pricingSnapshot = {
            source: "marketplace_safepay_order",
            orderId: String(order._id),
            orderNumber: order.orderNumber,
            totalMinor: item.subtotalMinor,
          };

          if (item.serviceType === "SSL_CERTIFICATE_MONITOR" && config.sslCertificateMonitorEnabled === true) {
            const parsedUrl = new URL(item.configSnapshot.targetUrl);
            if (parsedUrl.protocol === "https:") {
              const [sslMon] = await SslCertificateMonitor.create([{
                clientId: order.userId,
                clientRequestKey: `safepay-ssl:${order._id}:${idx}`,
                targetUrl: parsedUrl.toString(),
                hostname: parsedUrl.hostname.toLowerCase(),
                targetRegion: country.countryName,
                warningDays: 30,
                intervalMinutes: 60,
                maxRuns,
                perRunCredits,
                creditBudget,
                availableCredits: creditBudget,
                pricingSnapshot,
                status: "active",
                nextRunAt: new Date(),
              }], { session });
              order.activatedTasks.push(sslMon._id);
            }
          } else if (item.serviceType === "REGIONAL_UPTIME_MONITOR" && config.regionalUptimeMonitorEnabled === true) {
            const [upMon] = await RegionalUptimeMonitor.create([{
              clientId: order.userId,
              clientRequestKey: `safepay-uptime:${order._id}:${idx}`,
              targetUrl: item.configSnapshot.targetUrl,
              targetRegion: country.countryName,
              expectedStatusCode: 200,
              intervalMinutes: 15,
              maxRuns,
              perRunCredits,
              creditBudget,
              availableCredits: creditBudget,
              pricingSnapshot,
              status: "active",
              nextRunAt: new Date(),
            }], { session });
            order.activatedTasks.push(upMon._id);
          } else if (item.serviceType === "CONTENT_CHANGE_MONITOR" && config.contentChangeMonitorEnabled === true && config.publicDataFetchEnabled === true) {
            const [ccMon] = await ContentChangeMonitor.create([{
              clientId: order.userId,
              clientRequestKey: `safepay-content:${order._id}:${idx}`,
              targetUrl: item.configSnapshot.targetUrl,
              targetRegion: country.countryName,
              intervalMinutes: 60,
              maxRuns,
              perRunCredits,
              creditBudget,
              availableCredits: creditBudget,
              pricingSnapshot,
              status: "active",
              nextRunAt: new Date(),
            }], { session });
            order.activatedTasks.push(ccMon._id);
          } else if (item.serviceType === "ECOMMERCE_MONITOR" && config.ecommerceMonitorEnabled === true && config.publicDataFetchEnabled === true) {
            const [ecMon] = await EcommerceMonitor.create([{
              clientId: order.userId,
              clientRequestKey: `safepay-ecom:${order._id}:${idx}`,
              productUrl: item.configSnapshot.targetUrl,
              targetRegion: country.countryName,
              productName: item.productName || "Monitored Product",
              priceFieldPath: "auto",
              currency: "PKR",
              currencyFractionDigits: 2,
              intervalMinutes: 60,
              maxRuns,
              perRunCredits,
              creditBudget,
              availableCredits: creditBudget,
              pricingSnapshot,
              status: "active",
              nextRunAt: new Date(),
            }], { session });
            order.activatedTasks.push(ecMon._id);
          }
        }
      }
    }

    if (!order.ledgerRecordedAt) {
      const paymentKey = `safepay:payment:${order._id}`;
      if (!(await CreditTransaction.exists({ idempotencyKey: paymentKey }).session(session))) {
        const [payTx] = await CreditTransaction.create(
          [
            {
              userId: order.userId,
              orderId: order._id,
              category: "client_payment",
              currency: "PKR",
              amountMinor: order.totalMinor,
              provider: "safepay",
              type: "credit",
              amount: order.totalPkr,
              description: `Safepay payment verified (${verificationSource}) for ${order.orderNumber}`,
              status: "completed",
              idempotencyKey: paymentKey,
            },
          ],
          { session }
        );
        txIds.push(payTx._id);
      }

      const orderChargeKey = `safepay:order:${order._id}`;
      if (!(await CreditTransaction.exists({ idempotencyKey: orderChargeKey }).session(session))) {
        const [ordTx] = await CreditTransaction.create(
          [
            {
              userId: order.userId,
              orderId: order._id,
              category: "marketplace_order",
              currency: "PKR",
              amountMinor: order.totalMinor,
              provider: "safepay",
              type: "debit",
              amount: order.totalPkr,
              description: `Marketplace order confirmed: ${order.orderNumber}`,
              status: "completed",
              idempotencyKey: orderChargeKey,
            },
          ],
          { session }
        );
        txIds.push(ordTx._id);
      }

      if (Number(order.platformCommissionMinor || 0) > 0) {
        const commKey = `safepay:commission:${order._id}`;
        if (!(await CreditTransaction.exists({ idempotencyKey: commKey }).session(session))) {
          const commPkr = fromMinorUnits(order.platformCommissionMinor, "PKR");
          const [commTx] = await CreditTransaction.create(
            [
              {
                userId: order.userId,
                orderId: order._id,
                category: "platform_commission",
                currency: "PKR",
                amountMinor: order.platformCommissionMinor,
                provider: "safepay",
                type: "credit",
                amount: commPkr,
                description: `Platform commission allocation for ${order.orderNumber} (node reward pool released only after task completion)`,
                status: "completed",
                idempotencyKey: commKey,
              },
            ],
            { session }
          );
          txIds.push(commTx._id);
        }
      }

      order.paymentTransactionIds = txIds;
      order.ledgerRecordedAt = new Date();
    }

    let deliverySummary = {
      requiredDigitalUnits: 0,
      pendingDeliveryUnits: 0,
      assignedNowCount: 0,
      autoGeneratedDemoCount: 0,
      deliveryStatus: order.deliveryStatus || "not_applicable",
      shortageProducts: [],
    };

    const shouldAllocateDigital =
      !order.activatedAt ||
      ["pending_delivery", "partially_delivered"].includes(order.deliveryStatus);
    if (shouldAllocateDigital) {
      deliverySummary = await assignInventoryDeliverablesForOrder({
        order,
        lineItems: items,
        session,
      });
      if (deliverySummary.assignedNowCount > 0) {
        newlyDelivered = true;
      }
      if (Array.isArray(deliverySummary.shortageProducts) && deliverySummary.shortageProducts.length > 0) {
        shortageProducts = deliverySummary.shortageProducts;
      }
    }

    order.paymentStatus = "paid";
    order.paidAt = order.paidAt || new Date();
    order.safepayLastState = "TRACKER_ENDED";
    order.safepayLastCheckedAt = new Date();
    if (!order.activatedAt) {
      order.activatedAt = new Date();
    }

    if (stockShortage) {
      order.orderStatus = "partially_completed";
      order.status = "partially_completed";
      order.reconciliationMismatch = true;
      order.reconciliationNote =
        "Payment verified, but stock shortage occurred on one or more items; manual admin fulfillment required.";
    } else if (createdTaskIdsToEnqueue.length > 0) {
      order.orderStatus = "processing";
      order.status = "processing";
    } else if (
      deliverySummary.requiredDigitalUnits > 0 ||
      deliverySummary.deliveryStatus === "partially_delivered" ||
      deliverySummary.deliveryStatus === "delivered"
    ) {
      applyOrderDeliveryOutcome(order, deliverySummary, { creditsMode: false });
    } else if (items.every((i) => i.fulfillmentType === "credit_topup")) {
      order.orderStatus = "completed";
      order.status = "completed";
    } else {
      order.orderStatus = "confirmed";
      order.status = "confirmed";
      if (deliverySummary.pendingDeliveryUnits > 0 && !order.fulfilmentNote) {
        order.fulfilmentNote =
          "Payment verified; digital credentials/vouchers are awaiting authorized digital inventory fulfillment.";
      }
    }

    await order.save({ session });
    if (order.checkoutSource !== "direct_buy_now") {
      if (Array.isArray(order.purchasedCartItemIds) && order.purchasedCartItemIds.length > 0) {
        await Cart.updateOne(
          { userId: order.userId },
          { $pull: { items: { itemId: { $in: order.purchasedCartItemIds } } } },
          { session }
        );
      } else {
        await Cart.updateOne({ userId: order.userId }, { $set: { items: [] } }, { session });
      }
    }

    await statusNotification("order", order, session, { skipEmail: true });
    confirmedOrder = order;
  });

  // Enqueue any activated testing tasks AFTER transaction commit
  for (const taskId of createdTaskIdsToEnqueue) {
    await enqueueTask({ _id: taskId }).catch(() => {});
  }

  if (confirmedOrder) {
    if (shortageProducts.length > 0) {
      await notifyAdminsPendingFulfillment(confirmedOrder, shortageProducts);
    }

    if (newlyConfirmed || newlyDelivered) {
      emitUserEvent(confirmedOrder.userId, "order:updated", {
        orderId: String(confirmedOrder._id),
        orderNumber: confirmedOrder.orderNumber,
        paymentStatus: confirmedOrder.paymentStatus,
        orderStatus: confirmedOrder.orderStatus,
        deliveryStatus: confirmedOrder.deliveryStatus,
      });
      emitUserEvent(confirmedOrder.userId, "wallet:updated", {
        reason: "safepay_order_confirmed",
        orderId: String(confirmedOrder._id),
      });
      await notifyAndPush({
        userId: confirmedOrder.userId,
        type: "order_status",
        title:
          confirmedOrder.deliveredItems?.length > 0
            ? "Payment verified & deliverables ready"
            : "Payment verified",
        message:
          confirmedOrder.deliveredItems?.length > 0
            ? `Order ${confirmedOrder.orderNumber} (${confirmedOrder.totalPkr} PKR) is confirmed with ${confirmedOrder.deliveredItems.length} digital deliverable(s) ready to view.`
            : confirmedOrder.deliveryStatus === "pending_delivery"
              ? `Order ${confirmedOrder.orderNumber} (${confirmedOrder.totalPkr} PKR) payment is verified and awaiting authorized digital delivery.`
              : `Order ${confirmedOrder.orderNumber} (${confirmedOrder.totalPkr} PKR) has been confirmed.`,
        link: `/client/orders/${confirmedOrder._id}`,
        relatedType: "order",
        relatedId: confirmedOrder._id,
        skipEmail: true,
        eventKey: newlyDelivered
          ? `order:delivered:${confirmedOrder._id}:${confirmedOrder.deliveredItems.length}`
          : `order:paid:${confirmedOrder._id}`,
      });

      const hasDeliverables = (confirmedOrder.deliveredItems?.length || 0) > 0;
      const alreadySentTargetEmail = hasDeliverables
        ? Boolean(confirmedOrder.digitalDeliveredEmailSentAt)
        : Boolean(confirmedOrder.fulfillmentEmailSentAt);

      if (!alreadySentTargetEmail) {
        const orderOwner = await User.findById(confirmedOrder.userId).select("email").lean().catch(() => null);
        if (orderOwner?.email) {
          const emailRes = await sendMarketplaceOrderEmail(orderOwner.email, {
            eventKind: hasDeliverables ? "digital_delivered" : "safepay_paid",
            order: confirmedOrder,
          }).catch(() => null);
          if (emailRes?.acceptedBySmtp) {
            const setFields = { fulfillmentEmailSentAt: confirmedOrder.fulfillmentEmailSentAt || new Date() };
            if (hasDeliverables) setFields.digitalDeliveredEmailSentAt = new Date();
            await MarketplaceOrder.updateOne(
              { _id: confirmedOrder._id },
              { $set: setFields }
            ).catch(() => {});
          }
        }
      }
    }
  }

  return safeOrderView(confirmedOrder);
};

const parseWebhookAmountMinor = (rawAmount, currency, { fromNotificationString = false } = {}) => {
  if (rawAmount === undefined || rawAmount === null || rawAmount === "") return null;
  if (fromNotificationString || (typeof rawAmount === "string" && rawAmount.includes("."))) {
    const parsed = Number(rawAmount);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    try {
      return toMinorUnits(parsed, currency || "PKR");
    } catch {
      return null;
    }
  }
  const num = Number(rawAmount);
  return Number.isInteger(num) ? num : null;
};

const extractSafepayWebhookPayload = (event) => {
  const eventType = String(event?.type || "unknown");
  const rawData = event?.data && typeof event.data === "object" ? event.data : {};
  const notification =
    event?.notification && typeof event.notification === "object"
      ? event.notification
      : rawData.notification && typeof rawData.notification === "object"
        ? rawData.notification
        : null;
  const source = notification || rawData;
  const trackerObj = source.tracker && typeof source.tracker === "object" ? source.tracker : null;
  const trackerToken =
    typeof source.tracker === "string"
      ? source.tracker
      : typeof trackerObj?.token === "string"
        ? trackerObj.token
        : null;
  const currency =
    typeof source.currency === "string"
      ? source.currency.toUpperCase()
      : null;
  const amountMinor = parseWebhookAmountMinor(source.amount, currency, {
    fromNotificationString: Boolean(notification && typeof source.amount === "string"),
  });
  const state = String(source.state || trackerObj?.state || "").toUpperCase();

  let outcome = "ignored";
  if (
    eventType === "payment.succeeded" ||
    eventType === "payment.completed" ||
    (eventType === "payment:created" && ["PAID", "TRACKER_ENDED", "SUCCEEDED"].includes(state))
  ) {
    outcome = "succeeded";
  } else if (
    eventType === "payment.failed" ||
    (["payment:failed", "payment:created"].includes(eventType) && ["FAILED", "DECLINED", "REJECTED"].includes(state))
  ) {
    outcome = "failed";
  } else if (["payment.refunded", "void.succeeded", "authorization.reversed"].includes(eventType)) {
    outcome = "refunded";
  }

  return { eventType, outcome, state, data: source, trackerToken, currency, amountMinor };
};

/**
 * Handles and stores verified Safepay webhooks idempotently.
 */
export const processSafepayWebhook = async ({ rawBody, headers }) => {
  const { event } = safepayProvider.verifyWebhookEvent({ rawBody, headers });

  const rawBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(String(rawBody || ""), "utf8");
  const rawPayloadHash = crypto.createHash("sha256").update(rawBuffer).digest("hex");

  const headerEventId = String(
    headers["x-sfpy-event-id"] || headers["X-SFPY-EVENT-ID"] || ""
  ).trim();
  const eventId = headerEventId || String(event.token || `sfpy:${rawPayloadHash}`);
  const {
    eventType,
    outcome,
    state,
    data,
    trackerToken,
    currency,
    amountMinor,
  } = extractSafepayWebhookPayload(event);

  let paymentEvent;
  try {
    paymentEvent = await PaymentEvent.create({
      eventId,
      provider: "safepay",
      eventType,
      trackerToken,
      signatureValid: true,
      amountMinor: Number.isFinite(amountMinor) ? amountMinor : null,
      currency,
      rawPayloadHash,
      payload: event,
      processingStatus: "received",
      deliveryAttempts: 1,
    });
  } catch (error) {
    if (error.code === 11000) {
      const existing = await PaymentEvent.findOneAndUpdate(
        { eventId },
        { $inc: { deliveryAttempts: 1 } },
        { new: true }
      );
      if (existing && ["processed", "ignored", "mismatch"].includes(existing.processingStatus)) {
        return { duplicate: true, event: existing, order: null };
      }
      paymentEvent = existing;
    } else {
      throw error;
    }
  }

  const order = trackerToken
    ? await MarketplaceOrder.findOne({ safepayTrackerToken: trackerToken })
    : null;

  if (!order && trackerToken) {
    const topUp = await TopUpRequest.findOne({ safepayTrackerToken: trackerToken });
    if (topUp) {
      return handleTopUpWebhookEvent({
        topUp,
        outcome,
        state,
        currency,
        amountMinor,
        eventType,
        eventId,
        paymentEvent,
      });
    }
  }

  if (!order) {
    paymentEvent.processingStatus = "ignored";
    paymentEvent.processingError = "No matching internal order or top-up found for tracker token";
    paymentEvent.processedAt = new Date();
    await paymentEvent.save();
    return { duplicate: false, event: paymentEvent, order: null };
  }

  paymentEvent.orderId = order._id;
  paymentEvent.purpose = "marketplace_order";

  try {
    if (outcome === "succeeded") {
      if (
        !currency ||
        currency !== (order.currency || "PKR") ||
        !Number.isInteger(amountMinor) ||
        amountMinor !== order.totalMinor
      ) {
        paymentEvent.processingStatus = "mismatch";
        paymentEvent.processingError = `Amount/currency mismatch: expected ${order.totalMinor} ${order.currency || "PKR"}, got ${amountMinor} ${currency}`;
        paymentEvent.processedAt = new Date();
        await paymentEvent.save();

        order.reconciliationMismatch = true;
        order.reconciliationNote = paymentEvent.processingError;
        await order.save();

        await AdminLog.create({
          adminId: order.userId,
          action: "SAFEPAY_RECONCILIATION_MISMATCH",
          targetType: "system",
          targetId: order._id,
          details: paymentEvent.processingError,
        });

        return { duplicate: false, event: paymentEvent, order: safeOrderView(order) };
      }

      const updatedOrder = await confirmPaidOrderTransaction(order._id, "safepay_webhook");
      paymentEvent.processingStatus = "processed";
      paymentEvent.processedAt = new Date();
      await paymentEvent.save();
      return { duplicate: false, event: paymentEvent, order: updatedOrder };
    }

    if (outcome === "failed") {
      if (order.paymentStatus !== "paid") {
        order.paymentStatus = "failed";
        order.safepayLastState = String(state || data.state || "FAILED");
        order.safepayLastCheckedAt = new Date();
        await order.save();
        emitUserEvent(order.userId, "order:updated", {
          orderId: String(order._id),
          orderNumber: order.orderNumber,
          paymentStatus: "failed",
          orderStatus: order.orderStatus,
        });
        await notifyAndPush({
          userId: order.userId,
          type: "order_status",
          title: "Payment failed",
          message: `Payment failed for order ${order.orderNumber}. You can safely retry checkout from My Orders.`,
          link: `/client/orders/${order._id}`,
          relatedType: "order",
          relatedId: order._id,
          eventKey: `order:failed:${order._id}:${eventId}`,
        });
      }
      paymentEvent.processingStatus = "processed";
      paymentEvent.processedAt = new Date();
      await paymentEvent.save();
      return { duplicate: false, event: paymentEvent, order: safeOrderView(order) };
    }

    if (outcome === "refunded") {
      order.paymentStatus = "refunded";
      order.orderStatus = "refunded";
      order.status = "refunded";
      order.refundedAt = order.refundedAt || new Date();
      order.safepayLastState = String(state || data.state || eventType.toUpperCase());
      order.safepayLastCheckedAt = new Date();
      await order.save();
      paymentEvent.processingStatus = "processed";
      paymentEvent.processedAt = new Date();
      await paymentEvent.save();
      return { duplicate: false, event: paymentEvent, order: safeOrderView(order) };
    }

    paymentEvent.processingStatus = "ignored";
    paymentEvent.processedAt = new Date();
    await paymentEvent.save();
    return { duplicate: false, event: paymentEvent, order: safeOrderView(order) };
  } catch (err) {
    paymentEvent.processingStatus = "failed";
    paymentEvent.processingError = err.message;
    await paymentEvent.save();
    throw err;
  }
};

/**
 * Independently verifies order payment status against Safepay's Reporter API.
 * Used when the customer returns from Safepay redirect or polls order status.
 */
export const verifyOrderPaymentStatus = async (userId, orderIdOrNumber, { isAdmin = false } = {}) => {
  const query = mongoose.isValidObjectId(orderIdOrNumber)
    ? { _id: orderIdOrNumber }
    : { orderNumber: orderIdOrNumber };

  const order = await MarketplaceOrder.findOne(query);
  if (!order) throw checkoutErr(404, "Order not found");
  if (!isAdmin && String(order.userId) !== String(userId)) {
    throw checkoutErr(403, "Forbidden: you do not own this order");
  }

  if (order.paymentProvider !== "safepay") {
    return { order: safeOrderView(order), verified: true };
  }

  if (order.paymentStatus === "paid" && order.ledgerRecordedAt && order.activatedAt) {
    return { order: safeOrderView(order), verified: true };
  }

  if (!order.safepayTrackerToken) {
    return { order: safeOrderView(order), verified: false, state: "NO_TRACKER" };
  }

  const report = await safepayProvider.fetchPaymentStatus(order.safepayTrackerToken);
  order.safepayLastCheckedAt = new Date();
  order.safepayLastState = report.state || order.safepayLastState;

  if (report.state === "TRACKER_ENDED") {
    if (
      !report.currency ||
      report.currency.toUpperCase() !== (order.currency || "PKR") ||
      !Number.isInteger(report.amountMinor) ||
      report.amountMinor !== order.totalMinor
    ) {
      const mismatchMsg = `Safepay reporter amount/currency mismatch: expected ${order.totalMinor} ${order.currency}, got ${report.amountMinor} ${report.currency}`;
      order.reconciliationMismatch = true;
      order.reconciliationNote = mismatchMsg;
      await order.save();
      await PaymentEvent.findOneAndUpdate(
        { eventId: `reporter:mismatch:${order.safepayTrackerToken}:${report.amountMinor}:${report.currency}` },
        {
          $setOnInsert: {
            provider: "safepay",
            eventType: "reporter.verified",
            trackerToken: order.safepayTrackerToken,
            orderId: order._id,
            signatureValid: true,
            amountMinor: report.amountMinor,
            currency: report.currency,
            payload: report.raw || {},
            processingStatus: "mismatch",
            processingError: mismatchMsg,
            processedAt: new Date(),
          },
        },
        { upsert: true }
      );
      throw checkoutErr(409, mismatchMsg);
    }

    await PaymentEvent.findOneAndUpdate(
      { eventId: `reporter:${order.safepayTrackerToken}:TRACKER_ENDED` },
      {
        $setOnInsert: {
          provider: "safepay",
          eventType: "reporter.verified",
          trackerToken: order.safepayTrackerToken,
          orderId: order._id,
          signatureValid: true,
          amountMinor: report.amountMinor,
          currency: report.currency,
          payload: report.raw || {},
          processingStatus: "processed",
          processedAt: new Date(),
        },
      },
      { upsert: true }
    );

    const confirmed = await confirmPaidOrderTransaction(order._id, "safepay_reporter");
    return { order: confirmed, verified: true, state: report.state };
  }

  if (["TRACKER_CANCELLED", "TRACKER_EXPIRED", "TRACKER_VOIDED", "TRACKER_REVERSED"].includes(report.state)) {
    if (order.paymentStatus !== "paid") {
      order.paymentStatus = "cancelled";
      order.orderStatus = "cancelled";
      order.status = "cancelled";
    }
  }

  await order.save();
  return { order: safeOrderView(order), verified: false, state: report.state };
};

export default {
  initiateSafepayCheckout,
  retrySafepayOrderCheckout,
  confirmPaidOrderTransaction,
  processSafepayWebhook,
  verifyOrderPaymentStatus,
};
