import crypto from "node:crypto";
import mongoose from "mongoose";
import Cart from "../models/Cart.js";
import Wallet from "../models/Wallet.js";
import MarketplaceProduct from "../models/MarketplaceProduct.js";
import MarketplaceOrder from "../models/MarketplaceOrder.js";
import PaymentEvent from "../models/PaymentEvent.js";
import CreditTransaction from "../models/CreditTransaction.js";
import User from "../models/User.js";
import AdminLog from "../models/AdminLog.js";
import envConfig from "../config/env.js";
import { deductCredits } from "../services/walletService.js";
import { emitUserEvent, notifyAndPush } from "../services/notificationService.js";
import { changeOrderStatus } from "../services/orderStatusService.js";
import { runTransaction } from "../lib/mongoTransaction.js";
import {
  getCartForUser,
  addItemToCart,
  updateCartItemQuantity,
  removeCartItem,
  clearCart,
  getProductPricePkr,
} from "../services/cartService.js";
import {
  initiateSafepayCheckout,
  retrySafepayOrderCheckout,
  verifyOrderPaymentStatus,
} from "../services/safepayCheckoutService.js";
import {
  safepayProvider,
  fromMinorUnits,
} from "../services/paymentProviders/safepayProvider.js";
import {
  addProductDigitalInventory,
  applyOrderDeliveryOutcome,
  computeInventorySummary,
  notifyAdminsPendingFulfillment,
  recoverExistingPendingPaidOrders,
  removeProductDigitalInventoryItem,
  retryOrderFulfillment,
  revealAdminProductInventoryItem,
  revealOrderDeliveredItem,
  sanitizeOrderForResponse,
  serializeInventoryItem,
  updateProductDigitalInventoryStatus,
  adminDeliverOrderItems,
  assignInventoryDeliverablesForOrder,
  getAvailableDigitalCountsByProductIds,
} from "../services/digitalDeliveryService.js";
import { sendMarketplaceOrderEmail } from "../services/emailService.js";
import { decryptVaultSecret, maskSecretValue } from "../lib/digitalVaultCrypto.js";

const respondError = (res, fallbackMessage, error) =>
  res.status(error.status || 500).json({
    message: error.status ? error.message : fallbackMessage,
    ...(error.code ? { code: error.code } : {}),
    error: error.message,
  });

const serializeProduct = (productDoc, { availableDigitalStock = 0, includeInventory = false } = {}) => {
  const obj = typeof productDoc.toObject === "function" ? productDoc.toObject() : { ...productDoc };
  const rawInventory = Array.isArray(obj.digitalInventory) ? obj.digitalInventory : null;
  const inventorySummary = rawInventory ? computeInventorySummary(rawInventory) : null;
  if (!includeInventory) {
    delete obj.digitalInventory;
  } else if (rawInventory) {
    // Admin list/view NEVER receives plaintext secrets by default; explicit reveal endpoint is required.
    obj.digitalInventory = rawInventory.map((entry) =>
      serializeInventoryItem(entry, { includeSecrets: false })
    );
  }
  const computedAvailable = rawInventory
    ? rawInventory.filter(
        (entry) => entry.status === "available" && Boolean(entry.isDemo) === Boolean(obj.isDemo)
      ).length
    : Number(availableDigitalStock || 0);
  return {
    ...obj,
    pricePkr: getProductPricePkr(obj),
    currency: obj.currency || "PKR",
    allowsQuantity: obj.allowsQuantity !== false,
    maxQuantity: obj.maxQuantity ?? 20,
    fulfillmentType: obj.fulfillmentType || "digital_good",
    deliveryInstructions: obj.deliveryInstructions || "",
    isDemo: Boolean(obj.isDemo),
    availableDigitalStock: computedAvailable,
    ...(inventorySummary ? { inventorySummary } : {}),
  };
};

// ============================
// CLIENT / NODE MARKETPLACE CATALOG & CART APIs
// ============================

// GET /api/marketplace/products
export const getProducts = async (req, res) => {
  try {
    const { search, category, includeUnavailable } = req.query;
    const query = includeUnavailable === "1" ? {} : { status: "active", stock: { $gt: 0 } };

    if (search) {
      query.name = { $regex: String(search), $options: "i" };
    }
    if (category) {
      query.category = String(category);
    }

    const products = await MarketplaceProduct.find(query).sort({ createdAt: -1 });
    const countMap = await getAvailableDigitalCountsByProductIds(products.map((p) => p._id));
    return res.json({
      products: products.map((p) =>
        serializeProduct(p, { availableDigitalStock: countMap.get(String(p._id)) || 0 })
      ),
      paymentProvider: safepayProvider.getConfigStatus(),
    });
  } catch (error) {
    return respondError(res, "Failed to fetch marketplace products", error);
  }
};

// GET /api/marketplace/products/:id
export const getProductById = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid product ID" });
    }
    const product = await MarketplaceProduct.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    const countMap = await getAvailableDigitalCountsByProductIds([product._id]);
    return res.json({
      product: serializeProduct(product, {
        availableDigitalStock: countMap.get(String(product._id)) || 0,
      }),
    });
  } catch (error) {
    return respondError(res, "Failed to fetch product", error);
  }
};

// GET /api/marketplace/cart
export const getCart = async (req, res) => {
  try {
    const cart = await getCartForUser(req.user._id);
    return res.json({ cart, paymentProvider: safepayProvider.getConfigStatus() });
  } catch (error) {
    return respondError(res, "Failed to load cart", error);
  }
};

// POST /api/marketplace/cart/items
export const addCartItem = async (req, res) => {
  try {
    const cart = await addItemToCart(req.user._id, req.body || {});
    return res.status(201).json({ message: "Item added to cart", cart });
  } catch (error) {
    return respondError(res, "Failed to add item to cart", error);
  }
};

// PATCH /api/marketplace/cart/items/:itemId
export const updateCartItem = async (req, res) => {
  try {
    const cart = await updateCartItemQuantity(req.user._id, req.params.itemId, req.body?.quantity);
    return res.json({ message: "Cart item updated", cart });
  } catch (error) {
    return respondError(res, "Failed to update cart item", error);
  }
};

// DELETE /api/marketplace/cart/items/:itemId
export const removeCartItemHandler = async (req, res) => {
  try {
    const cart = await removeCartItem(req.user._id, req.params.itemId);
    return res.json({ message: "Item removed from cart", cart });
  } catch (error) {
    return respondError(res, "Failed to remove cart item", error);
  }
};

// DELETE /api/marketplace/cart
export const clearCartHandler = async (req, res) => {
  try {
    const cart = await clearCart(req.user._id);
    return res.json({ message: "Cart cleared", cart });
  } catch (error) {
    return respondError(res, "Failed to clear cart", error);
  }
};

// POST /api/marketplace/checkout
export const checkoutCartWithSafepay = async (req, res) => {
  try {
    if (req.body?.termsAccepted === false) {
      return res.status(400).json({ message: "Please accept the checkout terms to proceed" });
    }
    const idempotencyKey =
      req.headers["idempotency-key"] ||
      req.body?.idempotencyKey ||
      null;
    const result = await initiateSafepayCheckout(req.user._id, {
      idempotencyKey,
      selectedItemIds: req.body?.selectedItemIds || null,
      directItem: req.body?.directItem || null,
    });
    return res.status(result.deduplicated ? 200 : 201).json({
      message: result.deduplicated
        ? "Existing Safepay checkout session returned"
        : "Safepay checkout session created",
      ...result,
    });
  } catch (error) {
    return respondError(res, "Checkout initialization failed", error);
  }
};

// Direct single-item Buy Now credit redemption (preserves cart items!)
// POST /api/marketplace/orders
export const createMarketplaceOrder = async (req, res) => {
  try {
    const { productId, quantity: rawQty = 1, config = null } = req.body || {};
    if (!productId) {
      return res.status(400).json({ message: "productId is required" });
    }
    const quantity = Number(rawQty);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      return res.status(400).json({ message: "Quantity must be an integer between 1 and 100" });
    }

    const txResult = await runTransaction(async (session) => {
      const product = await MarketplaceProduct.findOneAndUpdate(
        { _id: productId, status: "active", stock: { $gte: quantity } },
        { $inc: { stock: -quantity } },
        { new: true, session }
      );
      if (!product) {
        throw Object.assign(new Error("Product unavailable or out of stock"), { status: 409 });
      }
      if (product.isDemo && (envConfig.isProduction || envConfig.safepay?.environment === "production")) {
        throw Object.assign(new Error("Demonstration products cannot be purchased in production mode"), { status: 403 });
      }
      if (product.allowsQuantity === false && quantity > 1) {
        throw Object.assign(new Error(`Quantity cannot exceed 1 for "${product.name}"`), { status: 400 });
      }

      const unitCredits = Number(product.requiredCredits || 0);
      const totalCredits = unitCredits * quantity;
      const unitPricePkr = getProductPricePkr(product);
      const subtotalPkr = unitPricePkr * quantity;
      const fType = product.fulfillmentType || "digital_good";
      const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
      const summaryName = quantity > 1 ? `${quantity}x ${product.name}` : product.name;

      const lineItem = {
        productId: product._id,
        name: product.name,
        description: product.description,
        category: product.category || "other",
        fulfillmentType: fType,
        serviceType: product.serviceType || null,
        creditGrant: Number(product.creditGrant || 0),
        allowsQuantity: product.allowsQuantity !== false,
        configSnapshot: config || null,
        configKey: config ? "direct" : "default",
        quantity,
        unitPricePkr,
        unitPriceMinor: Math.round(unitPricePkr * 100),
        subtotalPkr,
        subtotalMinor: Math.round(subtotalPkr * 100),
      };

      const [created] = await MarketplaceOrder.create(
        [
          {
            orderNumber: `NS-ORD-${datePart}-${rand}`,
            userId: req.user._id,
            productId: product._id,
            productName: summaryName,
            items: [lineItem],
            creditsSpent: totalCredits,
            subtotalPkr,
            totalPkr: subtotalPkr,
            currency: "CREDITS",
            paymentProvider: "credits",
            paymentStatus: "paid",
            paidAt: new Date(),
            orderStatus: "confirmed",
            status: "pending",
            deliveryStatus: fType === "digital_good" ? "pending_delivery" : "not_applicable",
            checkoutSource: "direct_buy_now",
            purchasedCartItemIds: [],
            isDemoOrder: Boolean(product.isDemo),
            customerSnapshot: {
              name: req.user?.name || "",
              email: req.user?.email || "",
            },
          },
        ],
        { session }
      );
      const updatedWallet = await deductCredits({
        userId: req.user._id,
        orderId: created._id,
        category: "marketplace_order",
        amount: totalCredits,
        description: `Marketplace purchase: ${summaryName}`,
        idempotencyKey: `marketplace-purchase:${created._id}`,
        session,
      });

      let deliveryShortageProducts = [];
      if (fType === "digital_good") {
        const deliverySummary = await assignInventoryDeliverablesForOrder({
          order: created,
          lineItems: [lineItem],
          session,
        });
        applyOrderDeliveryOutcome(created, deliverySummary, { creditsMode: true });
        deliveryShortageProducts = deliverySummary.shortageProducts || [];
        await created.save({ session });
      } else {
        await created.save({ session });
      }
      return { order: created, walletBalance: updatedWallet?.balance ?? null, deliveryShortageProducts };
    });

    const { order, walletBalance, deliveryShortageProducts } = txResult;
    emitUserEvent(req.user._id, "wallet:updated", { reason: "marketplace_direct_purchase" });

    if (deliveryShortageProducts.length > 0) {
      await notifyAdminsPendingFulfillment(order, deliveryShortageProducts);
    }

    await notifyAndPush({
      userId: req.user._id,
      eventKey: `order:paid:${order._id}`,
      type: "order_status",
      title: order.orderStatus === "completed"
        ? "Marketplace Order Confirmed & Delivered"
        : "Marketplace Order Confirmed",
      relatedType: "order",
      relatedId: order._id,
      skipEmail: true,
      message: `Order ${order.orderNumber} (${order.productName}) was paid with ${order.creditsSpent} credits.`,
      link: `/client/orders/${order._id}`,
    }).catch(() => {});

    if (req.user?.email) {
      const hasDeliv = (order.deliveredItems?.length || 0) > 0;
      const mailRes = await sendMarketplaceOrderEmail(req.user.email, {
        eventKind: hasDeliv ? "digital_delivered" : "credits_redeemed",
        order,
      }).catch(() => null);
      if (mailRes?.acceptedBySmtp) {
        const setFields = { fulfillmentEmailSentAt: new Date() };
        if (hasDeliv) setFields.digitalDeliveredEmailSentAt = new Date();
        await MarketplaceOrder.updateOne({ _id: order._id }, { $set: setFields }).catch(() => {});
      }
    }

    return res.status(201).json({
      message: "Marketplace order created successfully",
      order: sanitizeOrderForResponse(order, { includeSecrets: false }),
      walletBalance,
    });
  } catch (error) {
    return respondError(res, "Marketplace order failed", error);
  }
};

// POST /api/marketplace/checkout-credits
export const checkoutCartWithCredits = async (req, res) => {
  try {
    if (req.body?.termsAccepted === false) {
      return res.status(400).json({ message: "Please accept the checkout terms to proceed" });
    }
    const rawIdemKey =
      req.headers["idempotency-key"] ||
      req.body?.idempotencyKey ||
      null;
    const cleanIdemKey =
      typeof rawIdemKey === "string" && rawIdemKey.trim()
        ? rawIdemKey.trim().slice(0, 128)
        : undefined;

    const selectedItemIds = Array.isArray(req.body?.selectedItemIds)
      ? req.body.selectedItemIds.map((id) => String(id))
      : null;
    const directItem = req.body?.directItem && req.body.directItem.productId
      ? req.body.directItem
      : null;

    if (cleanIdemKey) {
      const existingOrder = await MarketplaceOrder.findOne({
        userId: req.user._id,
        idempotencyKey: cleanIdemKey,
      });
      if (existingOrder) {
        return res.status(200).json({
          message: "Order already completed for this checkout request",
          order: sanitizeOrderForResponse(existingOrder, { includeSecrets: false }),
          deduplicated: true,
        });
      }
    }

    const result = await runTransaction(async (session) => {
      let cart = null;
      let sourceEntries = [];
      let checkoutSource = "cart";
      let purchasedCartItemIds = [];

      if (directItem) {
        checkoutSource = "direct_buy_now";
        const directQty = Number(directItem.quantity || 1);
        if (!Number.isInteger(directQty) || directQty < 1 || directQty > 100) {
          throw Object.assign(new Error("Quantity must be an integer between 1 and 100"), { status: 400 });
        }
        sourceEntries = [
          {
            itemId: null,
            productId: directItem.productId,
            quantity: directQty,
            configSnapshot: directItem.config || null,
            configKey: directItem.config ? "direct" : "default",
          },
        ];
      } else {
        cart = await Cart.findOne({ userId: req.user._id }).session(session);
        if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
          throw Object.assign(new Error("Your shopping cart is empty"), { status: 400 });
        }
        if (selectedItemIds && selectedItemIds.length > 0) {
          const selectedSet = new Set(selectedItemIds);
          sourceEntries = cart.items.filter((entry) => selectedSet.has(String(entry.itemId)));
          if (sourceEntries.length === 0) {
            throw Object.assign(new Error("None of the selected cart items were found in your cart"), { status: 400 });
          }
        } else {
          sourceEntries = cart.items;
        }
        purchasedCartItemIds = sourceEntries.map((entry) => String(entry.itemId));
      }

      const lineItems = [];
      let totalCredits = 0;
      let totalPkr = 0;
      let hasDigitalGood = false;
      let anyDemoProduct = false;

      for (const entry of sourceEntries) {
        const product = await MarketplaceProduct.findById(entry.productId).session(session);
        if (!product || product.status !== "active") {
          throw Object.assign(
            new Error(`Product "${product?.name || entry.productId}" is unavailable`),
            { status: 409 }
          );
        }
        if (product.isDemo) anyDemoProduct = true;
        if (product.allowsQuantity === false && entry.quantity > 1) {
          throw Object.assign(
            new Error(`Quantity cannot exceed 1 for "${product.name}"`),
            { status: 400 }
          );
        }
        const updatedProduct = await MarketplaceProduct.findOneAndUpdate(
          { _id: product._id, status: "active", stock: { $gte: entry.quantity } },
          { $inc: { stock: -entry.quantity } },
          { new: true, session }
        );
        if (!updatedProduct) {
          throw Object.assign(
            new Error(`Insufficient stock for "${product.name}"`),
            { status: 409 }
          );
        }

        const unitCredits = Number(product.requiredCredits || 0);
        if (!Number.isFinite(unitCredits) || unitCredits <= 0) {
          throw Object.assign(
            new Error(`Product "${product.name}" does not have a valid credit price`),
            { status: 409 }
          );
        }

        const unitPricePkr = getProductPricePkr(product);
        const subtotalPkr = unitPricePkr * entry.quantity;
        totalCredits += unitCredits * entry.quantity;
        totalPkr += subtotalPkr;

        const fType = product.fulfillmentType || "digital_good";
        if (fType === "digital_good") hasDigitalGood = true;

        lineItems.push({
          productId: product._id,
          name: product.name,
          description: product.description,
          category: product.category || "other",
          fulfillmentType: fType,
          serviceType: product.serviceType || null,
          creditGrant: Number(product.creditGrant || 0),
          allowsQuantity: product.allowsQuantity !== false,
          configSnapshot: entry.configSnapshot || null,
          configKey: entry.configKey || "default",
          quantity: entry.quantity,
          unitPricePkr,
          unitPriceMinor: Math.round(unitPricePkr * 100),
          subtotalPkr,
          subtotalMinor: Math.round(subtotalPkr * 100),
        });
      }

      const requestHash = crypto
        .createHash("sha256")
        .update(
          JSON.stringify(
            lineItems.map((l) => ({
              productId: String(l.productId),
              quantity: l.quantity,
              configKey: l.configKey,
            }))
          )
        )
        .digest("hex");

      if (cleanIdemKey) {
        const existing = await MarketplaceOrder.findOne({
          userId: req.user._id,
          idempotencyKey: cleanIdemKey,
        }).session(session);
        if (existing) {
          if (existing.requestHash && existing.requestHash !== requestHash) {
            throw Object.assign(
              new Error("Idempotency-Key already used for different cart items"),
              { status: 409 }
            );
          }
          throw Object.assign(new Error("DUPLICATE_IDEMPOTENT_ORDER"), {
            status: 200,
            existingOrder: existing,
          });
        }
      }

      const wallet = await Wallet.findOne({ userId: req.user._id }).session(session);
      if (!wallet || wallet.balance < totalCredits) {
        throw Object.assign(new Error("Insufficient wallet credits for this purchase"), {
          status: 409,
          code: "INSUFFICIENT_FUNDS",
        });
      }

      const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
      const summaryName =
        lineItems.length === 1
          ? `${lineItems[0].quantity}x ${lineItems[0].name}`
          : `${lineItems[0].quantity}x ${lineItems[0].name} (+${lineItems.length - 1} more)`;

      const [created] = await MarketplaceOrder.create(
        [
          {
            orderNumber: `NS-ORD-${datePart}-${rand}`,
            userId: req.user._id,
            productId: lineItems[0].productId,
            productName: summaryName,
            items: lineItems,
            creditsSpent: totalCredits,
            subtotalPkr: totalPkr,
            totalPkr,
            currency: "CREDITS",
            paymentProvider: "credits",
            paymentStatus: "paid",
            paidAt: new Date(),
            orderStatus: "confirmed",
            status: "pending",
            deliveryStatus: hasDigitalGood ? "pending_delivery" : "not_applicable",
            checkoutSource,
            purchasedCartItemIds,
            isDemoOrder: anyDemoProduct,
            customerSnapshot: {
              name: req.user?.name || "",
              email: req.user?.email || "",
            },
            idempotencyKey: cleanIdemKey,
            requestHash,
          },
        ],
        { session }
      );

      const updatedWallet = await deductCredits({
        userId: req.user._id,
        orderId: created._id,
        category: "marketplace_order",
        amount: totalCredits,
        description: `Marketplace purchase: ${summaryName}`,
        idempotencyKey: `marketplace-purchase:${created._id}`,
        session,
      });

      let deliveryShortageProducts = [];
      if (hasDigitalGood) {
        const deliverySummary = await assignInventoryDeliverablesForOrder({
          order: created,
          lineItems,
          session,
        });
        applyOrderDeliveryOutcome(created, deliverySummary, { creditsMode: true });
        deliveryShortageProducts = deliverySummary.shortageProducts || [];
        await created.save({ session });
      } else {
        await created.save({ session });
      }

      if (checkoutSource === "cart" && cart) {
        const purchasedSet = new Set(purchasedCartItemIds);
        cart.items = cart.items.filter((entry) => !purchasedSet.has(String(entry.itemId)));
        await cart.save({ session });
      }

      return { order: created, walletBalance: updatedWallet?.balance ?? null, deliveryShortageProducts };
    });

    const { order, walletBalance, deliveryShortageProducts } = result;
    emitUserEvent(req.user._id, "wallet:updated", { reason: "marketplace_credit_purchase" });

    if (deliveryShortageProducts.length > 0) {
      await notifyAdminsPendingFulfillment(order, deliveryShortageProducts);
    }

    await notifyAndPush({
      userId: req.user._id,
      eventKey: `order:paid:${order._id}`,
      type: "order_status",
      title: order.orderStatus === "completed"
        ? "Marketplace Order Confirmed & Delivered"
        : "Marketplace Order Confirmed",
      relatedType: "order",
      relatedId: order._id,
      skipEmail: true,
      message: `Order ${order.orderNumber} (${order.productName}) was paid with ${order.creditsSpent} credits.`,
      link: `/client/orders/${order._id}`,
    }).catch(() => {});

    if (req.user?.email) {
      const hasDeliv = (order.deliveredItems?.length || 0) > 0;
      const mailRes = await sendMarketplaceOrderEmail(req.user.email, {
        eventKind: hasDeliv ? "digital_delivered" : "credits_redeemed",
        order,
      }).catch(() => null);
      if (mailRes?.acceptedBySmtp) {
        const setFields = { fulfillmentEmailSentAt: new Date() };
        if (hasDeliv) setFields.digitalDeliveredEmailSentAt = new Date();
        await MarketplaceOrder.updateOne({ _id: order._id }, { $set: setFields }).catch(() => {});
      }
    }

    return res.status(201).json({
      message: "Marketplace order paid with wallet credits",
      order: sanitizeOrderForResponse(order, { includeSecrets: false }),
      walletBalance,
    });
  } catch (error) {
    if (error.message === "DUPLICATE_IDEMPOTENT_ORDER" && error.existingOrder) {
      return res.status(200).json({
        message: "Order already completed for this checkout request",
        order: sanitizeOrderForResponse(error.existingOrder, { includeSecrets: false }),
        deduplicated: true,
      });
    }
    return respondError(res, "Wallet credit checkout failed", error);
  }
};

// GET /api/marketplace/my-orders
export const getMyOrders = async (req, res) => {
  try {
    const orders = await MarketplaceOrder.find({ userId: req.user._id })
      .populate("productId")
      .populate("activatedTasks", "_id status serviceType targetRegion targetUrl createdAt")
      .sort({ createdAt: -1 });

    // List responses NEVER expose unmasked secrets; customers reveal secrets explicitly on Order Details
    return res.json({
      orders: orders.map((o) => sanitizeOrderForResponse(o, { includeSecrets: false })),
    });
  } catch (error) {
    return respondError(res, "Failed to fetch marketplace orders", error);
  }
};

// GET /api/marketplace/orders/:id
export const getMyOrderById = async (req, res) => {
  try {
    const { id } = req.params;
    const query = mongoose.isValidObjectId(id) ? { _id: id } : { orderNumber: id };
    const order = await MarketplaceOrder.findOne(query)
      .populate("productId")
      .populate("activatedTasks", "_id status serviceType targetRegion targetUrl createdAt");

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }
    if (req.user.role !== "admin" && String(order.userId) !== String(req.user._id)) {
      return res.status(403).json({ message: "Forbidden: you do not own this order" });
    }

    const transactions = await CreditTransaction.find({ orderId: order._id })
      .sort({ createdAt: -1 })
      .lean();
    const events = req.user.role === "admin"
      ? await PaymentEvent.find({ orderId: order._id }).sort({ createdAt: -1 }).lean()
      : await PaymentEvent.find({ orderId: order._id })
          .select("eventType processingStatus amountMinor currency createdAt processedAt")
          .sort({ createdAt: -1 })
          .lean();

    const includeSecrets = req.query?.masked !== "1" && req.query?.masked !== "true";
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    return res.json({
      order: sanitizeOrderForResponse(order, { includeSecrets }),
      transactions,
      events,
    });
  } catch (error) {
    return respondError(res, "Failed to fetch order details", error);
  }
};

// POST /api/marketplace/orders/:id/delivered/:itemId/reveal
export const revealMyOrderDeliveredItem = async (req, res) => {
  try {
    const deliveredItem = await revealOrderDeliveredItem(
      req.params.id,
      req.params.itemId,
      req.user._id,
      req.user.role === "admin"
    );
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    return res.json({ deliveredItem });
  } catch (error) {
    return respondError(res, "Failed to reveal digital credential", error);
  }
};

// POST /api/marketplace/orders/:id/verify
export const verifyMyOrderPayment = async (req, res) => {
  try {
    const result = await verifyOrderPaymentStatus(req.user._id, req.params.id, {
      isAdmin: req.user.role === "admin",
    });
    return res.json(result);
  } catch (error) {
    return respondError(res, "Payment verification failed", error);
  }
};

// POST /api/marketplace/orders/:id/retry
export const retryMyOrderPayment = async (req, res) => {
  try {
    const result = await retrySafepayOrderCheckout(req.user._id, req.params.id);
    return res.json({
      message: "New Safepay checkout session created",
      ...result,
    });
  } catch (error) {
    return respondError(res, "Failed to retry checkout", error);
  }
};

// POST /api/marketplace/orders/:id/cancel
export const cancelMyUnpaidOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const query = mongoose.isValidObjectId(id) ? { _id: id } : { orderNumber: id };
    const order = await MarketplaceOrder.findOne(query);
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (String(order.userId) !== String(req.user._id)) {
      return res.status(403).json({ message: "Forbidden: you do not own this order" });
    }
    if (order.paymentStatus === "paid") {
      return res.status(409).json({ message: "Paid orders cannot be cancelled here" });
    }
    order.paymentStatus = "cancelled";
    order.orderStatus = "cancelled";
    order.status = "cancelled";
    await order.save();
    if (req.user?.email) {
      await sendMarketplaceOrderEmail(req.user.email, {
        eventKind: "order_cancelled",
        order,
      }).catch(() => {});
    }
    return res.json({
      message: "Order cancelled",
      order: sanitizeOrderForResponse(order, { includeSecrets: false }),
    });
  } catch (error) {
    return respondError(res, "Failed to cancel order", error);
  }
};

// GET /api/marketplace/orders/:id/receipt
export const downloadOrderReceipt = async (req, res) => {
  try {
    const { id } = req.params;
    const query = mongoose.isValidObjectId(id) ? { _id: id } : { orderNumber: id };
    const order = await MarketplaceOrder.findOne(query).lean();
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (req.user.role !== "admin" && String(order.userId) !== String(req.user._id)) {
      return res.status(403).json({ message: "Forbidden: you do not own this order" });
    }

    const deliverableLines = [];
    if (Array.isArray(order.deliveredItems) && order.deliveredItems.length > 0) {
      deliverableLines.push("", "Delivered Digital Products Summary (credentials masked for security):");
      order.deliveredItems.forEach((d, i) => {
        const plainCode = d.code ? decryptVaultSecret(d.code) : "";
        const maskedCode = plainCode ? maskSecretValue(plainCode) : "";
        deliverableLines.push(`${i + 1}. ${d.label || d.productName} [${d.deliveryType}]`);
        if (d.subscriptionReference) deliverableLines.push(`   Reference: ${d.subscriptionReference}`);
        if (maskedCode) deliverableLines.push(`   Code / Key: ${maskedCode} (Reveal securely in Order Details)`);
        if (d.loginEmail) deliverableLines.push("   Login / Username: [Protected - reveal and copy in Order Details]");
        if (d.loginPassword) deliverableLines.push("   Password / PIN: [Hidden for security - reveal in NetShare Order Details]");
        if (d.accessUrl) deliverableLines.push(`   Access URL: ${d.accessUrl}`);
        if (d.expiryDate) deliverableLines.push(`   Valid Until: ${new Date(d.expiryDate).toISOString().slice(0, 10)}`);
      });
    }

    const lines = [
      "NetShare Marketplace Order Receipt",
      `Order Number: ${order.orderNumber || order._id}`,
      `Date: ${new Date(order.createdAt).toISOString()}`,
      `Customer: ${order.customerSnapshot?.name || "Client"} (${order.customerSnapshot?.email || ""})`,
      `Payment Provider: ${order.paymentProvider || "credits"}`,
      `Payment Status: ${order.paymentStatus || "pending"}`,
      `Order Status: ${order.orderStatus || order.status}`,
      ...(order.deliveryStatus && order.deliveryStatus !== "not_applicable"
        ? [`Delivery Status: ${order.deliveryStatus}`]
        : []),
      ...(order.safepayTrackerToken ? [`Safepay Tracker: ${order.safepayTrackerToken}`] : []),
      "",
      "Line Items:",
      ...(order.items?.length
        ? order.items.map(
            (item, i) =>
              `${i + 1}. ${item.name} x${item.quantity} @ ${item.unitPricePkr} PKR = ${item.subtotalPkr} PKR`
          )
        : [`1. ${order.productName} = ${order.creditsSpent} credits`]),
      ...deliverableLines,
      "",
      order.paymentProvider === "safepay"
        ? `Total: ${order.totalPkr} ${order.currency || "PKR"}`
        : `Total: ${order.creditsSpent} credits`,
    ].join("\n");

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="receipt-${order.orderNumber || order._id}.txt"`
    );
    return res.send(lines);
  } catch (error) {
    return respondError(res, "Failed to generate receipt", error);
  }
};

// ============================
// ADMIN APIs
// ============================

// GET /api/marketplace/admin/products
export const getAdminProducts = async (req, res) => {
  try {
    const { search, category, status } = req.query;
    const query = {};

    if (search) query.name = { $regex: String(search), $options: "i" };
    if (category) query.category = String(category);
    if (status) query.status = String(status);

    const products = await MarketplaceProduct.find(query)
      .select("+digitalInventory")
      .sort({ createdAt: -1 });
    return res.json({
      products: products.map((p) => serializeProduct(p, { includeInventory: true })),
    });
  } catch (error) {
    return respondError(res, "Failed to fetch admin marketplace products", error);
  }
};

// POST /api/marketplace/admin/products
export const createProduct = async (req, res) => {
  try {
    const {
      name,
      description,
      category,
      requiredCredits,
      pricePkr,
      fulfillmentType,
      creditGrant,
      serviceType,
      allowsQuantity,
      maxQuantity,
      requiresTargetConfig,
      commissionBps,
      imageUrl,
      stock,
      status,
      deliveryInstructions,
      isDemo,
    } = req.body;

    if (!name || !description || !requiredCredits) {
      return res.status(400).json({
        message: "name, description and requiredCredits are required",
      });
    }

    const product = await MarketplaceProduct.create({
      name,
      description,
      category,
      requiredCredits,
      ...(pricePkr !== undefined && pricePkr !== "" ? { pricePkr: Number(pricePkr) } : {}),
      ...(fulfillmentType ? { fulfillmentType } : {}),
      ...(creditGrant !== undefined ? { creditGrant: Number(creditGrant) } : {}),
      ...(serviceType ? { serviceType } : {}),
      ...(allowsQuantity !== undefined ? { allowsQuantity: Boolean(allowsQuantity) } : {}),
      ...(maxQuantity !== undefined ? { maxQuantity: Number(maxQuantity) } : {}),
      ...(requiresTargetConfig !== undefined
        ? { requiresTargetConfig: Boolean(requiresTargetConfig) }
        : {}),
      ...(commissionBps !== undefined ? { commissionBps: Number(commissionBps) } : {}),
      ...(deliveryInstructions !== undefined
        ? { deliveryInstructions: String(deliveryInstructions).trim() }
        : {}),
      ...(isDemo !== undefined ? { isDemo: Boolean(isDemo) } : {}),
      imageUrl,
      stock,
      status,
    });

    await AdminLog.create({
      adminId: req.user._id,
      action: "CREATE_MARKETPLACE_PRODUCT",
      details: `Admin created marketplace product: ${product.name}`,
      targetType: "system",
      targetId: product._id,
    });

    return res.status(201).json({
      message: "Marketplace product created successfully",
      product: serializeProduct(product),
    });
  } catch (error) {
    return respondError(res, "Failed to create marketplace product", error);
  }
};

// PUT /api/marketplace/admin/products/:id
export const updateProduct = async (req, res) => {
  try {
    const product = await MarketplaceProduct.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    const fields = [
      "name",
      "description",
      "category",
      "requiredCredits",
      "pricePkr",
      "fulfillmentType",
      "creditGrant",
      "serviceType",
      "allowsQuantity",
      "maxQuantity",
      "requiresTargetConfig",
      "commissionBps",
      "imageUrl",
      "stock",
      "status",
      "deliveryInstructions",
      "isDemo",
    ];
    for (const key of fields) {
      if (req.body[key] !== undefined) {
        product[key] = req.body[key] === "" && key === "pricePkr" ? null : req.body[key];
      }
    }

    await product.save();

    await AdminLog.create({
      adminId: req.user._id,
      action: "UPDATE_MARKETPLACE_PRODUCT",
      details: `Admin updated marketplace product: ${product.name}`,
      targetType: "system",
      targetId: product._id,
    });

    return res.json({
      message: "Marketplace product updated successfully",
      product: serializeProduct(product),
    });
  } catch (error) {
    return respondError(res, "Failed to update marketplace product", error);
  }
};

// GET /api/marketplace/admin/orders
export const getAllMarketplaceOrders = async (req, res) => {
  try {
    const { status, orderStatus, paymentStatus, userId, search, mismatchOnly } = req.query;
    const query = {};

    if (status) query.status = String(status);
    if (orderStatus) query.orderStatus = String(orderStatus);
    if (paymentStatus) query.paymentStatus = String(paymentStatus);
    if (mismatchOnly === "1") query.reconciliationMismatch = true;
    if (userId && mongoose.isValidObjectId(userId)) query.userId = userId;

    if (search && String(search).trim()) {
      const q = String(search).trim();
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matchingUsers = await User.find({
        $or: [
          { name: { $regex: escaped, $options: "i" } },
          { email: { $regex: escaped, $options: "i" } },
        ],
      })
        .select("_id")
        .lean();
      const userIds = matchingUsers.map((u) => u._id);
      query.$or = [
        ...(mongoose.isValidObjectId(q) ? [{ _id: q }] : []),
        { orderNumber: { $regex: escaped, $options: "i" } },
        { safepayTrackerToken: { $regex: escaped, $options: "i" } },
        { productName: { $regex: escaped, $options: "i" } },
        ...(userIds.length > 0 ? [{ userId: { $in: userIds } }] : []),
      ];
    }

    const orders = await MarketplaceOrder.find(query)
      .populate("userId", "name email role")
      .populate("productId")
      .populate("fulfilledBy", "name email")
      .sort({ createdAt: -1 })
      .limit(200);

    return res.json({
      orders: orders.map((o) => sanitizeOrderForResponse(o, { includeSecrets: false })),
    });
  } catch (error) {
    return respondError(res, "Failed to fetch marketplace orders", error);
  }
};

// GET /api/marketplace/admin/analytics
export const getAdminMarketplaceAnalytics = async (req, res) => {
  try {
    const [
      salesAgg,
      nodeRewardsAgg,
      failedPayments,
      refundedOrders,
      reconciliationMismatches,
      recentEvents,
    ] = await Promise.all([
      MarketplaceOrder.aggregate([
        { $match: { paymentProvider: "safepay", paymentStatus: "paid" } },
        {
          $group: {
            _id: null,
            paidOrdersCount: { $sum: 1 },
            totalSalesMinor: { $sum: "$totalMinor" },
            totalCommissionMinor: { $sum: "$platformCommissionMinor" },
            totalNodePoolMinor: { $sum: "$nodeRewardPoolMinor" },
          },
        },
      ]),
      CreditTransaction.aggregate([
        {
          $match: {
            status: "completed",
            $or: [
              { category: "node_reward" },
              { description: /Task reward/i },
            ],
          },
        },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            totalCredits: { $sum: "$amount" },
          },
        },
      ]),
      MarketplaceOrder.countDocuments({ paymentStatus: "failed" }),
      MarketplaceOrder.countDocuments({
        $or: [{ paymentStatus: "refunded" }, { orderStatus: "refunded" }, { refundedAt: { $ne: null } }],
      }),
      MarketplaceOrder.countDocuments({ reconciliationMismatch: true }),
      PaymentEvent.find({})
        .sort({ createdAt: -1 })
        .limit(50)
        .populate("orderId", "orderNumber totalPkr currency paymentStatus orderStatus")
        .lean(),
    ]);

    const sales = salesAgg[0] || {
      paidOrdersCount: 0,
      totalSalesMinor: 0,
      totalCommissionMinor: 0,
      totalNodePoolMinor: 0,
    };

    const nodeRewards = nodeRewardsAgg[0] || { count: 0, totalCredits: 0 };

    return res.json({
      analytics: {
        paidOrdersCount: sales.paidOrdersCount,
        totalSalesMinor: sales.totalSalesMinor,
        totalSalesPkr: fromMinorUnits(sales.totalSalesMinor, "PKR"),
        totalCommissionMinor: sales.totalCommissionMinor,
        totalCommissionPkr: fromMinorUnits(sales.totalCommissionMinor, "PKR"),
        totalNodePoolMinor: sales.totalNodePoolMinor,
        totalNodePoolPkr: fromMinorUnits(sales.totalNodePoolMinor, "PKR"),
        releasedNodeRewardsCount: nodeRewards.count,
        releasedNodeRewardCredits: nodeRewards.totalCredits,
        failedPaymentsCount: failedPayments,
        refundsAndReversalsCount: refundedOrders,
        reconciliationMismatchesCount: reconciliationMismatches,
        provider: safepayProvider.getConfigStatus(),
      },
      events: recentEvents,
    });
  } catch (error) {
    return respondError(res, "Failed to load marketplace analytics", error);
  }
};

// POST /api/marketplace/admin/orders/:id/reconcile
export const adminReconcileOrderPayment = async (req, res) => {
  try {
    const result = await verifyOrderPaymentStatus(req.user._id, req.params.id, { isAdmin: true });
    await AdminLog.create({
      adminId: req.user._id,
      action: "ADMIN_RECONCILE_SAFEPAY_ORDER",
      targetType: "system",
      targetId: result.order._id,
      details: `Admin ran Safepay Reporter verification: verified=${result.verified}, state=${result.state || result.order.safepayLastState}`,
    });
    return res.json({ message: "Safepay verification completed", ...result });
  } catch (error) {
    return respondError(res, "Failed to verify Safepay payment status", error);
  }
};

// PUT /api/marketplace/admin/orders/:id/status
export const updateOrderStatus = async (req, res) => {
  try {
    // Strictly prevent admins from manually marking unpaid Safepay orders as paid
    if (req.body?.paymentStatus !== undefined) {
      return res.status(403).json({
        message: "Manual paymentStatus override is forbidden; use verified Safepay webhook or Reporter reconciliation.",
      });
    }
    const order = await changeOrderStatus(
      req.params.id,
      req.user._id,
      req.body?.status,
      req.body?.fulfilmentNote
    );

    return res.json({
      message: "Marketplace order status updated successfully",
      order,
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.message,
      error: error.message,
    });
  }
};

// POST /api/marketplace/admin/products/:id/inventory
export const adminAddProductInventory = async (req, res) => {
  try {
    const entries = Array.isArray(req.body?.entries)
      ? req.body.entries
      : req.body?.entry
        ? [req.body.entry]
        : [];
    const result = await addProductDigitalInventory(
      req.params.id,
      req.user._id,
      entries,
      req.body?.deliveryInstructions
    );
    return res.status(201).json({
      message: "Digital inventory updated",
      ...result,
      product: serializeProduct(result.product, { includeInventory: true }),
    });
  } catch (error) {
    return respondError(res, "Failed to update digital inventory", error);
  }
};

// PATCH /api/marketplace/admin/products/:id/inventory/:itemId
export const adminToggleProductInventoryStatus = async (req, res) => {
  try {
    const result = await updateProductDigitalInventoryStatus(
      req.params.id,
      req.params.itemId,
      req.user._id,
      req.body?.status
    );
    return res.json({
      message: "Digital inventory status updated",
      ...result,
    });
  } catch (error) {
    return respondError(res, "Failed to update digital inventory status", error);
  }
};

// POST /api/marketplace/admin/products/:id/inventory/:itemId/reveal
export const adminRevealProductInventoryItem = async (req, res) => {
  try {
    const item = await revealAdminProductInventoryItem(
      req.params.id,
      req.params.itemId,
      req.user._id
    );
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    return res.json({ item });
  } catch (error) {
    return respondError(res, "Failed to reveal inventory credential", error);
  }
};

// DELETE /api/marketplace/admin/products/:id/inventory/:itemId
export const adminDeleteProductInventoryItem = async (req, res) => {
  try {
    const result = await removeProductDigitalInventoryItem(
      req.params.id,
      req.params.itemId,
      req.user._id
    );
    return res.json({
      message: "Digital inventory item removed",
      ...result,
    });
  } catch (error) {
    return respondError(res, "Failed to remove digital inventory item", error);
  }
};

// POST /api/marketplace/admin/orders/:id/deliver
export const adminDeliverMarketplaceOrder = async (req, res) => {
  try {
    const order = await adminDeliverOrderItems({
      orderId: req.params.id,
      adminId: req.user._id,
      deliverables: req.body?.deliverables || [],
      fulfilmentNote: req.body?.fulfilmentNote || "",
    });
    return res.json({
      message: "Digital deliverables saved and sent to customer",
      order,
    });
  } catch (error) {
    return respondError(res, "Failed to deliver order items", error);
  }
};

// POST /api/marketplace/admin/orders/:id/retry-fulfillment
export const adminRetryMarketplaceOrderFulfillment = async (req, res) => {
  try {
    const result = await retryOrderFulfillment(req.params.id, req.user._id, { isAdmin: true });
    return res.json({
      message:
        result.assignedNowCount > 0
          ? `Fulfilled ${result.assignedNowCount} digital deliverable(s) (${result.deliveryStatus}).`
          : `No additional deliverable inventory was available (${result.deliveryStatus}).`,
      ...result,
    });
  } catch (error) {
    return respondError(res, "Failed to retry order fulfillment", error);
  }
};

// POST /api/marketplace/admin/orders/recover-pending
export const adminRecoverPendingFulfillments = async (req, res) => {
  try {
    const result = await recoverExistingPendingPaidOrders({
      actorId: req.user._id,
      allowEmail: Boolean(req.body?.sendEmails),
    });
    return res.json({
      message: `Recovered ${result.recoveredCount} of ${result.scannedCount} paid order(s) awaiting digital delivery.`,
      ...result,
    });
  } catch (error) {
    return respondError(res, "Failed to recover pending paid orders", error);
  }
};
