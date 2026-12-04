import mongoose from "mongoose";
import MarketplaceProduct from "../models/MarketplaceProduct.js";
import MarketplaceOrder from "../models/MarketplaceOrder.js";
import PaymentEvent from "../models/PaymentEvent.js";
import CreditTransaction from "../models/CreditTransaction.js";
import User from "../models/User.js";
import AdminLog from "../models/AdminLog.js";
import { deductCredits } from "../services/walletService.js";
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
  removeProductDigitalInventoryItem,
  adminDeliverOrderItems,
  assignInventoryDeliverablesForOrder,
  getAvailableDigitalCountsByProductIds,
} from "../services/digitalDeliveryService.js";

const respondError = (res, fallbackMessage, error) =>
  res.status(error.status || 500).json({
    message: error.status ? error.message : fallbackMessage,
    ...(error.code ? { code: error.code } : {}),
    error: error.message,
  });

const serializeProduct = (productDoc, { availableDigitalStock = 0, includeInventory = false } = {}) => {
  const obj = typeof productDoc.toObject === "function" ? productDoc.toObject() : { ...productDoc };
  const rawInventory = Array.isArray(obj.digitalInventory) ? obj.digitalInventory : null;
  if (!includeInventory) {
    delete obj.digitalInventory;
  }
  const computedAvailable = rawInventory
    ? rawInventory.filter((entry) => entry.status === "available").length
    : Number(availableDigitalStock || 0);
  return {
    ...obj,
    pricePkr: getProductPricePkr(obj),
    currency: obj.currency || "PKR",
    allowsQuantity: obj.allowsQuantity !== false,
    maxQuantity: obj.maxQuantity ?? 20,
    fulfillmentType: obj.fulfillmentType || "digital_good",
    deliveryInstructions: obj.deliveryInstructions || "",
    availableDigitalStock: computedAvailable,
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

// Legacy credit-based single-item redemption (preserved for existing workflows/tests)
// POST /api/marketplace/orders
export const createMarketplaceOrder = async (req, res) => {
  try {
    const { productId } = req.body;
    if (!productId) {
      return res.status(400).json({ message: "productId is required" });
    }

    const order = await runTransaction(async (session) => {
      const product = await MarketplaceProduct.findOneAndUpdate(
        { _id: productId, status: "active", stock: { $gt: 0 } },
        { $inc: { stock: -1 } },
        { new: true, session }
      );
      if (!product) {
        throw Object.assign(new Error("Product unavailable or out of stock"), { status: 409 });
      }
      const [created] = await MarketplaceOrder.create(
        [
          {
            userId: req.user._id,
            productId: product._id,
            productName: product.name,
            creditsSpent: product.requiredCredits,
            currency: "CREDITS",
            paymentProvider: "credits",
            paymentStatus: "paid",
            orderStatus: "confirmed",
            status: "pending",
            deliveryStatus:
              (product.fulfillmentType || "digital_good") === "digital_good"
                ? "pending_delivery"
                : "not_applicable",
          },
        ],
        { session }
      );
      await deductCredits({
        userId: req.user._id,
        orderId: created._id,
        category: "marketplace_order",
        amount: product.requiredCredits,
        description: `Marketplace purchase: ${product.name}`,
        idempotencyKey: `marketplace-purchase:${created._id}`,
        session,
      });

      if ((product.fulfillmentType || "digital_good") === "digital_good") {
        const deliverySummary = await assignInventoryDeliverablesForOrder({
          order: created,
          lineItems: [
            {
              productId: product._id,
              name: product.name,
              quantity: 1,
              fulfillmentType: product.fulfillmentType || "digital_good",
            },
          ],
          session,
        });
        if (deliverySummary.pendingDeliveryUnits === 0 && created.deliveredItems.length > 0) {
          created.orderStatus = "completed";
          created.status = "fulfilled";
          created.fulfilledAt = new Date();
          created.fulfilmentNote =
            "Digital vouchers/logins assigned automatically from stock vault.";
        }
        await created.save({ session });
      }
      return created;
    });

    return res.status(201).json({
      message: "Marketplace order created successfully",
      order,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Marketplace order failed",
      error: error.message,
    });
  }
};

// GET /api/marketplace/my-orders
export const getMyOrders = async (req, res) => {
  try {
    const orders = await MarketplaceOrder.find({ userId: req.user._id })
      .populate("productId")
      .populate("activatedTasks", "_id status serviceType targetRegion targetUrl createdAt")
      .sort({ createdAt: -1 });

    return res.json({ orders });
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

    return res.json({ order, transactions, events });
  } catch (error) {
    return respondError(res, "Failed to fetch order details", error);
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
    return res.json({ message: "Order cancelled", order });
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
      deliverableLines.push("", "Delivered Vouchers / Logins / Access:");
      order.deliveredItems.forEach((d, i) => {
        deliverableLines.push(`${i + 1}. ${d.label || d.productName} [${d.deliveryType}]`);
        if (d.code) deliverableLines.push(`   Code / Key: ${d.code}`);
        if (d.loginEmail) deliverableLines.push(`   Login / Username: ${d.loginEmail}`);
        if (d.loginPassword) deliverableLines.push(`   Password / PIN: ${d.loginPassword}`);
        if (d.accessUrl) deliverableLines.push(`   Access URL: ${d.accessUrl}`);
        if (d.notes) deliverableLines.push(`   Notes: ${d.notes}`);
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

    return res.json({ orders });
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
    });
  } catch (error) {
    return respondError(res, "Failed to update digital inventory", error);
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
