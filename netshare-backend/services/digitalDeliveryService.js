import mongoose from "mongoose";
import MarketplaceProduct from "../models/MarketplaceProduct.js";
import MarketplaceOrder from "../models/MarketplaceOrder.js";
import AdminLog from "../models/AdminLog.js";
import { runTransaction } from "../lib/mongoTransaction.js";
import { emitUserEvent, notifyAndPush, statusNotification } from "./notificationService.js";

const VALID_DELIVERY_TYPES = new Set([
  "voucher_code",
  "account_login",
  "license_key",
  "access_link",
]);

const fail = (status, message) => Object.assign(new Error(message), { status });

const sanitizeHttpUrl = (raw) => {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw fail(400, "Access URL must be a valid http:// or https:// URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw fail(400, "Access URL must start with http:// or https://");
  }
  return parsed.toString();
};

export const normalizeDeliverableInput = (raw = {}, fallbackLabel = "") => {
  if (!raw || typeof raw !== "object") {
    throw fail(400, "Deliverable entry must be an object");
  }
  const deliveryType = VALID_DELIVERY_TYPES.has(raw.deliveryType)
    ? raw.deliveryType
    : "voucher_code";
  const label = String(raw.label || fallbackLabel || "").trim().slice(0, 160);
  const code = String(raw.code || "").trim().slice(0, 500);
  const loginEmail = String(raw.loginEmail || "").trim().slice(0, 200);
  const loginPassword = String(raw.loginPassword || "").slice(0, 200);
  const accessUrl = sanitizeHttpUrl(raw.accessUrl);
  const notes = String(raw.notes || "").trim().slice(0, 1000);

  if (!code && !loginEmail && !loginPassword && !accessUrl && !notes) {
    throw fail(
      400,
      "Each deliverable must include at least one voucher code, login credential, access URL, or delivery note"
    );
  }

  return {
    deliveryType,
    label,
    code,
    loginEmail,
    loginPassword,
    accessUrl,
    notes,
  };
};

/**
 * Safely computes available (unassigned) digital vault counts per product without
 * selecting or returning secret voucher codes or account passwords.
 */
export const getAvailableDigitalCountsByProductIds = async (productIds = []) => {
  const validIds = productIds
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  if (validIds.length === 0) return new Map();

  const rows = await MarketplaceProduct.aggregate([
    { $match: { _id: { $in: validIds } } },
    {
      $project: {
        availableCount: {
          $size: {
            $filter: {
              input: { $ifNull: ["$digitalInventory", []] },
              as: "entry",
              cond: { $eq: ["$$entry.status", "available"] },
            },
          },
        },
      },
    },
  ]);

  const map = new Map();
  for (const row of rows) {
    map.set(String(row._id), Number(row.availableCount || 0));
  }
  return map;
};

/**
 * Atomically claims available stocked digital deliverables (voucher codes, logins,
 * license keys) from MarketplaceProduct.digitalInventory inside an active DB session.
 */
export const assignInventoryDeliverablesForOrder = async ({
  order,
  lineItems = [],
  session = null,
}) => {
  const items = Array.isArray(lineItems) && lineItems.length > 0
    ? lineItems
    : order.productId
      ? [
          {
            productId: order.productId,
            name: order.productName,
            quantity: 1,
            fulfillmentType: "digital_good",
          },
        ]
      : [];

  let requiredDigitalUnits = 0;
  let assignedNowCount = 0;
  const now = new Date();
  const existingDelivered = Array.isArray(order.deliveredItems) ? order.deliveredItems : [];

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const qty = Math.max(1, Number(item.quantity || 1));
    const fType = item.fulfillmentType || "digital_good";

    if (fType === "digital_good") {
      requiredDigitalUnits += qty;
    }

    if (!["digital_good", "monitor_service"].includes(fType)) {
      continue;
    }

    const alreadyAssignedForLine = existingDelivered.filter(
      (d) =>
        String(d.productId) === String(item.productId) &&
        Number(d.lineItemIndex ?? 0) === idx
    ).length;

    const needed = Math.max(0, qty - alreadyAssignedForLine);
    if (needed === 0) continue;

    const productQuery = MarketplaceProduct.findById(item.productId).select(
      "+digitalInventory deliveryInstructions name"
    );
    if (session) productQuery.session(session);
    const product = await productQuery;
    if (!product || !Array.isArray(product.digitalInventory)) continue;

    let claimedForProduct = 0;
    for (const invEntry of product.digitalInventory) {
      if (claimedForProduct >= needed) break;
      if (invEntry.status !== "available") continue;

      invEntry.status = "assigned";
      invEntry.assignedOrderId = order._id;
      invEntry.assignedUserId = order.userId;
      invEntry.assignedAt = now;

      order.deliveredItems.push({
        productId: product._id,
        lineItemIndex: idx,
        productName: item.name || product.name,
        deliveryType: invEntry.deliveryType || "voucher_code",
        label: invEntry.label || item.name || product.name,
        code: invEntry.code || "",
        loginEmail: invEntry.loginEmail || "",
        loginPassword: invEntry.loginPassword || "",
        accessUrl: invEntry.accessUrl || "",
        notes: invEntry.notes || product.deliveryInstructions || "",
        source: "inventory_vault",
        deliveredBy: null,
        deliveredAt: now,
      });

      claimedForProduct += 1;
      assignedNowCount += 1;
    }

    if (claimedForProduct > 0) {
      await product.save(session ? { session } : {});
    }
  }

  const totalDelivered = Array.isArray(order.deliveredItems) ? order.deliveredItems.length : 0;
  let deliveryStatus = "not_applicable";
  if (requiredDigitalUnits > 0) {
    if (totalDelivered >= requiredDigitalUnits) {
      deliveryStatus = "delivered";
    } else if (totalDelivered > 0) {
      deliveryStatus = "partially_delivered";
    } else {
      deliveryStatus = "pending_delivery";
    }
  } else if (totalDelivered > 0) {
    deliveryStatus = "delivered";
  }

  order.deliveryStatus = deliveryStatus;

  return {
    requiredDigitalUnits,
    totalDelivered,
    assignedNowCount,
    pendingDeliveryUnits: Math.max(0, requiredDigitalUnits - totalDelivered),
    deliveryStatus,
  };
};

/**
 * Adds one or more digital deliverables to a product's pre-stocked vault (Admin only).
 */
export const addProductDigitalInventory = async (productId, adminId, entries = [], deliveryInstructions = undefined) => {
  if (!mongoose.isValidObjectId(productId)) {
    throw fail(400, "Invalid product ID");
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw fail(400, "Provide at least one voucher code or login entry");
  }
  if (entries.length > 100) {
    throw fail(400, "Cannot add more than 100 entries in a single request");
  }

  const product = await MarketplaceProduct.findById(productId).select("+digitalInventory");
  if (!product) {
    throw fail(404, "Marketplace product not found");
  }

  const normalized = entries.map((entry) => normalizeDeliverableInput(entry, product.name));
  for (const item of normalized) {
    product.digitalInventory.push({
      ...item,
      status: "available",
    });
  }

  if (deliveryInstructions !== undefined) {
    product.deliveryInstructions = String(deliveryInstructions || "").trim().slice(0, 1000);
  }

  await product.save();

  await AdminLog.create({
    adminId,
    action: "ADD_PRODUCT_DIGITAL_INVENTORY",
    targetType: "system",
    targetId: product._id,
    details: `Added ${normalized.length} digital inventory item(s) to ${product.name}`,
  });

  const availableCount = product.digitalInventory.filter((i) => i.status === "available").length;
  return {
    productId: product._id,
    availableDigitalStock: availableCount,
    deliveryInstructions: product.deliveryInstructions || "",
    digitalInventory: product.digitalInventory,
  };
};

export const removeProductDigitalInventoryItem = async (productId, itemId, adminId) => {
  if (!mongoose.isValidObjectId(productId) || !mongoose.isValidObjectId(itemId)) {
    throw fail(400, "Invalid product or inventory item ID");
  }

  const product = await MarketplaceProduct.findById(productId).select("+digitalInventory");
  if (!product) {
    throw fail(404, "Marketplace product not found");
  }

  const entry = product.digitalInventory.id(itemId);
  if (!entry) {
    throw fail(404, "Digital inventory item not found");
  }
  if (entry.status === "assigned") {
    throw fail(409, "Assigned voucher/login records cannot be deleted from audit history");
  }

  entry.deleteOne();
  await product.save();

  await AdminLog.create({
    adminId,
    action: "REMOVE_PRODUCT_DIGITAL_INVENTORY",
    targetType: "system",
    targetId: product._id,
    details: `Removed unassigned digital inventory item ${itemId} from ${product.name}`,
  });

  return {
    productId: product._id,
    availableDigitalStock: product.digitalInventory.filter((i) => i.status === "available").length,
    digitalInventory: product.digitalInventory,
  };
};

/**
 * Admin manually delivers structured voucher codes, login credentials, license keys,
 * or activation links for any paid Safepay or credits order.
 */
export const adminDeliverOrderItems = async ({
  orderId,
  adminId,
  deliverables = [],
  fulfilmentNote = "",
}) => {
  if (!Array.isArray(deliverables) || deliverables.length === 0) {
    throw fail(400, "At least one voucher, login, or access deliverable is required");
  }
  if (deliverables.length > 100) {
    throw fail(400, "Maximum 100 deliverable entries per fulfillment request");
  }

  const cleanNote = String(fulfilmentNote || "").trim().slice(0, 1000);
  let deliveredOrder = null;

  await runTransaction(async (session) => {
    const query = mongoose.isValidObjectId(orderId) ? { _id: orderId } : { orderNumber: orderId };
    const order = await MarketplaceOrder.findOne(query).session(session);
    if (!order) throw fail(404, "Marketplace order not found");

    if (["cancelled", "rejected", "refunded"].includes(order.orderStatus) ||
        ["cancelled", "rejected", "refunded"].includes(order.status) ||
        order.paymentStatus === "refunded") {
      throw fail(409, "Cancelled or refunded orders cannot receive digital deliverables");
    }

    if (order.paymentProvider === "safepay" && order.paymentStatus !== "paid") {
      throw fail(409, "Cannot deliver digital items before Safepay payment is verified");
    }

    const fallbackProductName = order.productName || "Marketplace Item";
    const fallbackProductId = order.productId || order.items?.[0]?.productId || null;
    const now = new Date();

    const normalizedList = deliverables.map((entry, idx) => {
      const clean = normalizeDeliverableInput(entry, fallbackProductName);
      const lineIdx = Number.isInteger(Number(entry.lineItemIndex)) ? Number(entry.lineItemIndex) : idx;
      const matchedLine = Array.isArray(order.items) ? order.items[lineIdx] || order.items[0] : null;
      return {
        productId: matchedLine?.productId || fallbackProductId,
        lineItemIndex: matchedLine ? (order.items.indexOf(matchedLine) >= 0 ? order.items.indexOf(matchedLine) : 0) : 0,
        productName: clean.label || matchedLine?.name || fallbackProductName,
        deliveryType: clean.deliveryType,
        label: clean.label || matchedLine?.name || fallbackProductName,
        code: clean.code,
        loginEmail: clean.loginEmail,
        loginPassword: clean.loginPassword,
        accessUrl: clean.accessUrl,
        notes: clean.notes,
        source: "admin_fulfillment",
        deliveredBy: adminId,
        deliveredAt: now,
      };
    });

    for (const item of normalizedList) {
      order.deliveredItems.push(item);
    }

    order.deliveryStatus = "delivered";
    order.fulfilledBy = adminId;
    order.fulfilledAt = order.fulfilledAt || now;
    order.fulfilmentNote = cleanNote || order.fulfilmentNote || "Digital deliverables added by admin.";

    const hasRunningTasks = Array.isArray(order.activatedTasks) && order.activatedTasks.length > 0 && order.orderStatus === "processing";
    if (!hasRunningTasks && !order.reconciliationMismatch) {
      order.orderStatus = "completed";
      order.status = "fulfilled";
    }

    await order.save({ session });

    await AdminLog.create(
      [
        {
          adminId,
          action: "DELIVER_MARKETPLACE_ORDER",
          targetType: "system",
          targetId: order._id,
          details: `Delivered ${normalizedList.length} digital item(s) for ${order.orderNumber || order._id}`,
        },
      ],
      { session }
    );

    await statusNotification("order", order, session);
    deliveredOrder = order;
  });

  if (deliveredOrder) {
    emitUserEvent(deliveredOrder.userId, "order:updated", {
      orderId: String(deliveredOrder._id),
      orderNumber: deliveredOrder.orderNumber,
      paymentStatus: deliveredOrder.paymentStatus,
      orderStatus: deliveredOrder.orderStatus,
      deliveryStatus: deliveredOrder.deliveryStatus,
    });
    await notifyAndPush({
      userId: deliveredOrder.userId,
      type: "order_status",
      title: "Digital deliverables ready",
      message: `Your vouchers / logins for order ${deliveredOrder.orderNumber || deliveredOrder._id} are now available.`,
      link: `/client/orders/${deliveredOrder._id}`,
      relatedType: "order",
      relatedId: deliveredOrder._id,
      eventKey: `order:delivered:${deliveredOrder._id}:${deliveredOrder.deliveredItems.length}`,
    });
  }

  return deliveredOrder;
};
