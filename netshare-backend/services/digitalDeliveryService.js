import crypto from "node:crypto";
import mongoose from "mongoose";
import config from "../config/env.js";
import MarketplaceProduct from "../models/MarketplaceProduct.js";
import MarketplaceOrder from "../models/MarketplaceOrder.js";
import AdminLog from "../models/AdminLog.js";
import User from "../models/User.js";
import { runTransaction } from "../lib/mongoTransaction.js";
import { emitUserEvent, notifyAndPush } from "./notificationService.js";
import { sendMarketplaceOrderEmail } from "./emailService.js";
import {
  decryptVaultSecret,
  encryptVaultSecret,
  maskSecretValue,
} from "../lib/digitalVaultCrypto.js";

const VALID_DELIVERY_TYPES = new Set([
  "voucher_code",
  "account_login",
  "license_key",
  "access_link",
]);

const fail = (status, message) => Object.assign(new Error(message), { status });

const sanitizeEntry = (raw = {}, { defaultDemo = false } = {}) => {
  const deliveryType = VALID_DELIVERY_TYPES.has(raw.deliveryType)
    ? raw.deliveryType
    : "voucher_code";

  const code = String(raw.code || "").trim().slice(0, 500);
  const loginEmail = String(raw.loginEmail || "").trim().slice(0, 240);
  const loginPassword = String(raw.loginPassword || "").trim().slice(0, 240);
  const accessUrl = String(raw.accessUrl || "").trim().slice(0, 600);
  const label = String(raw.label || "").trim().slice(0, 140);
  const notes = String(raw.notes || "").trim().slice(0, 500);
  const licenseTerms = String(raw.licenseTerms || "").trim().slice(0, 500);
  const expiryDate = raw.expiryDate ? new Date(raw.expiryDate) : null;
  const validExpiry = expiryDate && !Number.isNaN(expiryDate.getTime()) ? expiryDate : null;
  const isDemo = raw.isDemo !== undefined ? Boolean(raw.isDemo) : Boolean(defaultDemo);

  if (accessUrl) {
    let parsed;
    try {
      parsed = new URL(accessUrl);
    } catch {
      throw fail(400, "Deliverable accessUrl must be a valid HTTP or HTTPS URL");
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw fail(400, "Deliverable accessUrl must use HTTP or HTTPS");
    }
  }

  if (["voucher_code", "license_key"].includes(deliveryType) && !code) {
    throw fail(400, "Voucher or license key entries require a non-empty code");
  }
  if (deliveryType === "account_login" && (!loginEmail || !loginPassword)) {
    throw fail(400, "Account login entries require both loginEmail and loginPassword");
  }
  if (deliveryType === "access_link" && !accessUrl && !code) {
    throw fail(400, "Access link entries require an accessUrl or code");
  }

  return {
    deliveryType,
    label,
    code,
    loginEmail,
    loginPassword,
    accessUrl,
    notes,
    expiryDate: validExpiry,
    licenseTerms,
    isDemo,
  };
};

export const computeInventorySummary = (inventory = []) => {
  const summary = {
    total: 0,
    available: 0,
    reserved: 0,
    assigned: 0,
    disabled: 0,
    revoked: 0,
  };
  for (const item of Array.isArray(inventory) ? inventory : []) {
    summary.total += 1;
    const status = item?.status || "available";
    if (status === "available") summary.available += 1;
    else if (status === "reserved") summary.reserved += 1;
    else if (status === "assigned") summary.assigned += 1;
    else if (status === "disabled") summary.disabled += 1;
    else if (status === "revoked") summary.revoked += 1;
  }
  return summary;
};

export const serializeInventoryItem = (itemDoc, { includeSecrets = false } = {}) => {
  const obj = typeof itemDoc?.toObject === "function" ? itemDoc.toObject() : { ...(itemDoc || {}) };
  let plainCode = "";
  let plainPassword = "";
  try {
    plainCode = obj.code ? decryptVaultSecret(obj.code) : "";
  } catch {
    plainCode = "";
  }
  try {
    plainPassword = obj.loginPassword ? decryptVaultSecret(obj.loginPassword) : "";
  } catch {
    plainPassword = "";
  }

  const hasCode = Boolean(plainCode);
  const hasPassword = Boolean(plainPassword);
  const codeMasked = hasCode ? maskSecretValue(plainCode) : "";
  const loginPasswordMasked = hasPassword ? maskSecretValue(plainPassword, { preserveTail: false }) : "";

  return {
    ...obj,
    code: includeSecrets ? plainCode : "",
    loginPassword: includeSecrets ? plainPassword : "",
    codeMasked,
    loginPasswordMasked,
    hasCode,
    hasPassword,
    isDemo: Boolean(obj.isDemo),
  };
};

export const serializeDeliveredItem = (itemDoc, { includeSecrets = true } = {}) => {
  const obj = typeof itemDoc?.toObject === "function" ? itemDoc.toObject() : { ...(itemDoc || {}) };
  let plainCode = "";
  let plainPassword = "";
  try {
    plainCode = obj.code ? decryptVaultSecret(obj.code) : "";
  } catch {
    plainCode = "";
  }
  try {
    plainPassword = obj.loginPassword ? decryptVaultSecret(obj.loginPassword) : "";
  } catch {
    plainPassword = "";
  }

  const hasCode = Boolean(plainCode);
  const hasPassword = Boolean(plainPassword);
  const codeMasked = hasCode ? maskSecretValue(plainCode) : "";
  const loginPasswordMasked = hasPassword ? maskSecretValue(plainPassword, { preserveTail: false }) : "";

  return {
    ...obj,
    code: includeSecrets ? plainCode : "",
    loginPassword: includeSecrets ? plainPassword : "",
    codeMasked,
    loginPasswordMasked,
    hasCode,
    hasPassword,
    isDemo: Boolean(obj.isDemo),
  };
};

export const sanitizeOrderForResponse = (orderDoc, { includeSecrets = true } = {}) => {
  if (!orderDoc) return null;
  const obj = typeof orderDoc.toObject === "function" ? orderDoc.toObject() : { ...orderDoc };
  if (Array.isArray(obj.deliveredItems)) {
    obj.deliveredItems = obj.deliveredItems.map((d) =>
      serializeDeliveredItem(d, { includeSecrets })
    );
  }
  return obj;
};

/**
 * Computes available pre-stocked digital credential counts per product without returning raw secrets.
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
        isDemo: { $ifNull: ["$isDemo", false] },
        availableDigitalStock: {
          $size: {
            $filter: {
              input: { $ifNull: ["$digitalInventory", []] },
              as: "item",
              cond: {
                $and: [
                  { $eq: ["$$item.status", "available"] },
                  {
                    $eq: [
                      { $ifNull: ["$$item.isDemo", false] },
                      { $ifNull: ["$isDemo", false] },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    },
  ]);

  return new Map(rows.map((r) => [String(r._id), Number(r.availableDigitalStock || 0)]));
};

/**
 * Computes required vs delivered digital unit counts for an order and updates deliveryStatus.
 */
const computeOrderDeliveryCounts = (order) => {
  const lineItems = Array.isArray(order.items) && order.items.length > 0
    ? order.items
    : order.productId
      ? [{ productId: order.productId, quantity: 1, fulfillmentType: "digital_good" }]
      : [];

  let requiredDigitalUnits = 0;
  for (const li of lineItems) {
    if ((li.fulfillmentType || "digital_good") === "digital_good") {
      requiredDigitalUnits += Math.max(1, Number(li.quantity || 1));
    }
  }

  const deliveredCount = Array.isArray(order.deliveredItems) ? order.deliveredItems.length : 0;
  const pendingDeliveryUnits = Math.max(0, requiredDigitalUnits - deliveredCount);

  if (requiredDigitalUnits === 0 && deliveredCount === 0) {
    return {
      requiredDigitalUnits: 0,
      deliveredCount: 0,
      pendingDeliveryUnits: 0,
      deliveryStatus: "not_applicable",
    };
  }

  if (deliveredCount === 0) {
    return {
      requiredDigitalUnits,
      deliveredCount,
      pendingDeliveryUnits,
      deliveryStatus: "pending_delivery",
    };
  }

  if (pendingDeliveryUnits > 0) {
    return {
      requiredDigitalUnits,
      deliveredCount,
      pendingDeliveryUnits,
      deliveryStatus: "partially_delivered",
    };
  }

  return {
    requiredDigitalUnits,
    deliveredCount,
    pendingDeliveryUnits: 0,
    deliveryStatus: "delivered",
  };
};

const isDemoAutoFulfillmentAllowed = ({ product = null, order = null } = {}) => {
  if (config.isProduction) return false;
  if (config.safepay?.environment === "production") return false;
  if (order?.safepayEnvironment === "production") return false;
  if (config.marketplace?.demoFulfillmentEnabled !== true) return false;
  return Boolean(product?.isDemo === true || order?.isDemoOrder === true);
};

const determineDemoDeliveryType = (product = {}) => {
  const cat = String(product.category || "").toLowerCase();
  const name = String(product.name || "").toLowerCase();
  if (cat === "subscription" || cat === "digital_tool" || /subscription|plus|advanced|pro access|plan/i.test(name)) {
    return "account_login";
  }
  if (cat === "software" && !/voucher/i.test(name)) {
    return "license_key";
  }
  return "voucher_code";
};

const buildUniqueDemoDeliverable = ({ product, order, lineItemIndex = 0 }) => {
  const now = new Date();
  const datePart = now.toISOString().slice(0, 10).replace(/-/g, "");
  const uniqueHex = crypto.randomBytes(6).toString("hex");
  const deliveryType = determineDemoDeliveryType(product);
  const validityDays = Math.max(1, Number(config.marketplace?.demoValidityDays || 30));
  const expiryDate = new Date(now.getTime() + validityDays * 86400000);
  const subRef = `NS-SUB-${datePart}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

  let plainCode = "";
  let loginEmail = "";
  let plainPassword = "";
  let tokenBasis = subRef;
  let notes = "";
  let licenseTerms = "";

  if (deliveryType === "account_login") {
    loginEmail = `ns-demo-${uniqueHex}@example.com`;
    plainPassword = `NsDemo#${crypto.randomBytes(8).toString("base64url")}!`;
    tokenBasis = `acct:${loginEmail}`;
    licenseTerms = `FYP Sandbox Demonstration (${validityDays}-day validity window, single nonfunctional demo seat)`;
    notes = [
      product.deliveryInstructions,
      `Subscription Ref: ${subRef}. Nonfunctional FYP demonstration credentials automatically generated in sandbox/development mode. Does not provide access to any third-party external provider.`,
    ]
      .filter(Boolean)
      .join(" ");
  } else if (deliveryType === "license_key") {
    const seg1 = crypto.randomBytes(2).toString("hex").toUpperCase();
    const seg2 = crypto.randomBytes(2).toString("hex").toUpperCase();
    const seg3 = crypto.randomBytes(3).toString("hex").toUpperCase();
    plainCode = `DEMO-NS-${seg1}-${seg2}-${seg3}`;
    tokenBasis = `lic:${plainCode}`;
    licenseTerms = `FYP Demonstration License (${validityDays}-day sandbox validity)`;
    notes = [
      product.deliveryInstructions,
      `Reference: ${subRef}. Nonfunctional demonstration license key generated in sandbox/development mode; not valid for commercial software activation.`,
    ]
      .filter(Boolean)
      .join(" ");
  } else {
    plainCode = `DEMO-NS-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
    tokenBasis = `vch:${plainCode}`;
    licenseTerms = `FYP Demonstration Voucher (valid until ${expiryDate.toISOString().slice(0, 10)}, non-redeemable)`;
    notes = [
      product.deliveryInstructions,
      `Reference: ${subRef}. Non-redeemable FYP demonstration voucher code generated in sandbox/development mode. Cannot be redeemed with external providers.`,
    ]
      .filter(Boolean)
      .join(" ");
  }

  const generatedTokenHash = crypto.createHash("sha256").update(tokenBasis).digest("hex");

  return {
    inventoryDoc: {
      deliveryType,
      label: `${product.name} (Demo)`,
      code: plainCode ? encryptVaultSecret(plainCode) : "",
      loginEmail,
      loginPassword: plainPassword ? encryptVaultSecret(plainPassword) : "",
      accessUrl: "",
      notes,
      expiryDate,
      licenseTerms,
      isDemo: true,
      status: "assigned",
      assignedOrderId: order._id,
      assignedUserId: order.userId,
      assignedAt: now,
    },
    deliveredDoc: {
      productId: product._id,
      lineItemIndex,
      productName: product.name,
      deliveryType,
      label: `${product.name} (Demo)`,
      code: plainCode ? encryptVaultSecret(plainCode) : "",
      loginEmail,
      loginPassword: plainPassword ? encryptVaultSecret(plainPassword) : "",
      accessUrl: "",
      notes,
      expiryDate,
      licenseTerms,
      subscriptionReference: subRef,
      activationTimestamp: now,
      generatedTokenHash,
      isDemo: true,
      source: "demo_auto_generator",
      deliveredAt: now,
    },
  };
};

export const applyOrderDeliveryOutcome = (order, deliverySummary, { creditsMode = false } = {}) => {
  if (!order || !deliverySummary) return;
  const now = new Date();
  order.deliveryStatus = deliverySummary.deliveryStatus;
  if (deliverySummary.deliveryStatus === "delivered") {
    order.orderStatus = "completed";
    order.status = "fulfilled";
    order.fulfilledAt = order.fulfilledAt || now;
    if (deliverySummary.autoGeneratedDemoCount > 0) {
      order.fulfilmentNote =
        "Nonfunctional demonstration digital credentials/vouchers generated and assigned automatically in sandbox/dev test mode.";
    } else {
      order.fulfilmentNote =
        order.fulfilmentNote ||
        "Digital vouchers/logins assigned automatically from verified inventory vault.";
    }
  } else if (deliverySummary.deliveryStatus === "partially_delivered") {
    order.orderStatus = "partially_completed";
    order.status = "processing";
    order.fulfilmentNote =
      "Partial digital deliverables assigned automatically; remaining units queued for authorized fulfillment.";
  } else if (deliverySummary.pendingDeliveryUnits > 0) {
    order.orderStatus = "confirmed";
    order.status = "confirmed";
    order.fulfilmentNote = creditsMode
      ? "Paid with credits; digital credentials/vouchers are awaiting authorized digital inventory fulfillment."
      : "Payment verified; digital credentials/vouchers are awaiting authorized digital inventory fulfillment.";
  }
};

export const notifyAdminsPendingFulfillment = async (order, shortageProducts = []) => {
  if (!order || !Array.isArray(shortageProducts) || shortageProducts.length === 0) return;
  const admins = await User.find({ role: "admin", status: { $ne: "blocked" } })
    .select("_id")
    .limit(10)
    .lean()
    .catch(() => []);
  const names = shortageProducts.map((p) => p.name).filter(Boolean).join(", ");
  for (const adm of admins) {
    await notifyAndPush({
      userId: adm._id,
      eventKey: `admin:pending_fulfillment:${order._id}:${adm._id}`,
      type: "order_status",
      relatedType: "order",
      relatedId: order._id,
      title: "Paid Order Awaiting Commercial Digital Inventory",
      message: `Order ${order.orderNumber || order._id} is paid and confirmed, but needs authorized digital inventory (${names}).`,
      link: "/admin/marketplace/orders",
    }).catch(() => {});
  }
};

/**
 * Atomically allocates pre-stocked digital deliverables inside an active DB session/transaction,
 * and in explicit dev/sandbox demo mode generates unique nonfunctional demo credentials/vouchers.
 * Enforces strict demo/production isolation and encrypts credentials stored on the order.
 */
export const assignInventoryDeliverablesForOrder = async ({
  order,
  lineItems = [],
  session = null,
}) => {
  const items = Array.isArray(lineItems) && lineItems.length > 0
    ? lineItems
    : (Array.isArray(order.items) && order.items.length > 0
        ? order.items
        : (order.productId
            ? [{ productId: order.productId, name: order.productName || "Digital Item", quantity: 1, fulfillmentType: "digital_good" }]
            : []));
  let requiredDigitalUnits = 0;
  let assignedNowCount = 0;
  let autoGeneratedDemoCount = 0;
  let anyDemoProduct = Boolean(order.isDemoOrder);
  const shortageProducts = [];

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const fType = item.fulfillmentType || "digital_good";
    if (!["digital_good", "monitor_service"].includes(fType)) {
      continue;
    }

    const qty = Math.max(1, Number(item.quantity || 1));
    const productQuery = MarketplaceProduct.findById(item.productId).select("+digitalInventory");
    const product = session ? await productQuery.session(session) : await productQuery;
    if (!product) {
      if (fType === "digital_good") {
        requiredDigitalUnits += qty;
        shortageProducts.push({ productId: item.productId, name: item.name || "Unknown Product", missing: qty });
      }
      continue;
    }

    const productIsDemo = Boolean(product.isDemo);
    if (productIsDemo) anyDemoProduct = true;

    const alreadyDeliveredForLine = (order.deliveredItems || []).filter(
      (d) =>
        String(d.productId) === String(product._id) &&
        Number(d.lineItemIndex || 0) === idx
    ).length;

    const isVaultProduct = fType === "digital_good";
    if (isVaultProduct) {
      requiredDigitalUnits += qty;
    }

    const needed = Math.max(0, qty - alreadyDeliveredForLine);
    if (needed === 0) continue;

    // Enforce strict demo vs production inventory isolation
    const availablePool = (product.digitalInventory || []).filter(
      (inv) => inv.status === "available" && Boolean(inv.isDemo) === productIsDemo
    );

    let productModified = false;
    let fulfilledForLine = 0;

    if (availablePool.length > 0) {
      const toAssign = availablePool.slice(0, needed);
      const now = new Date();

      for (const inv of toAssign) {
        inv.status = "assigned";
        inv.assignedOrderId = order._id;
        inv.assignedUserId = order.userId;
        inv.assignedAt = now;

        const plainCode = inv.code ? decryptVaultSecret(inv.code) : "";
        const plainPw = inv.loginPassword ? decryptVaultSecret(inv.loginPassword) : "";
        const tokenHashSource = plainCode
          ? `vault:${inv._id}:${plainCode}`
          : (inv.loginEmail ? `vault:${inv._id}:${inv.loginEmail}` : `vault:${inv._id}`);

        order.deliveredItems.push({
          productId: product._id,
          lineItemIndex: idx,
          productName: product.name,
          deliveryType: inv.deliveryType || "voucher_code",
          label: inv.label || product.name,
          code: plainCode ? encryptVaultSecret(plainCode) : "",
          loginEmail: inv.loginEmail || "",
          loginPassword: plainPw ? encryptVaultSecret(plainPw) : "",
          accessUrl: inv.accessUrl || "",
          notes: inv.notes || product.deliveryInstructions || "",
          expiryDate: inv.expiryDate || null,
          licenseTerms: inv.licenseTerms || "",
          subscriptionReference: `NS-INV-${String(inv._id).slice(-8).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
          activationTimestamp: now,
          generatedTokenHash: crypto.createHash("sha256").update(tokenHashSource).digest("hex"),
          isDemo: productIsDemo,
          source: "inventory_vault",
          deliveredAt: now,
        });
        assignedNowCount += 1;
        fulfilledForLine += 1;
        productModified = true;
      }
    }

    const remainingNeeded = Math.max(0, needed - fulfilledForLine);
    if (remainingNeeded > 0 && isVaultProduct) {
      if (isDemoAutoFulfillmentAllowed({ product, order })) {
        for (let u = 0; u < remainingNeeded; u += 1) {
          const generated = buildUniqueDemoDeliverable({
            product,
            order,
            lineItemIndex: idx,
          });
          product.digitalInventory.push(generated.inventoryDoc);
          order.deliveredItems.push(generated.deliveredDoc);
          assignedNowCount += 1;
          autoGeneratedDemoCount += 1;
          productModified = true;
        }
      } else {
        shortageProducts.push({
          productId: String(product._id),
          name: product.name,
          missing: remainingNeeded,
        });
      }
    }

    if (productModified) {
      if (session) {
        await product.save({ session });
      } else {
        await product.save();
      }
    }
  }

  order.isDemoOrder = anyDemoProduct;
  const counts = computeOrderDeliveryCounts(order);
  order.deliveryStatus = counts.deliveryStatus;

  return {
    requiredDigitalUnits: counts.requiredDigitalUnits || requiredDigitalUnits,
    pendingDeliveryUnits: counts.pendingDeliveryUnits,
    assignedNowCount,
    autoGeneratedDemoCount,
    deliveryStatus: order.deliveryStatus,
    isDemoOrder: order.isDemoOrder,
    shortageProducts,
  };
};

/**
 * Admin: add one or bulk digital voucher/account entries (encrypted at rest) into product inventory.
 */
export const addProductDigitalInventory = async (
  productId,
  adminId,
  entries = [],
  deliveryInstructions = undefined
) => {
  if (!mongoose.isValidObjectId(productId)) {
    throw fail(400, "Invalid product ID");
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw fail(400, "At least one digital inventory entry is required");
  }
  if (entries.length > 100) {
    throw fail(400, "Cannot add more than 100 inventory entries at once");
  }

  const product = await MarketplaceProduct.findById(productId).select("+digitalInventory");
  if (!product) {
    throw fail(404, "Marketplace product not found");
  }

  const cleanEntries = entries.map((e) => sanitizeEntry(e, { defaultDemo: Boolean(product.isDemo) }));
  for (const item of cleanEntries) {
    product.digitalInventory.push({
      ...item,
      code: item.code ? encryptVaultSecret(item.code) : "",
      loginPassword: item.loginPassword ? encryptVaultSecret(item.loginPassword) : "",
      status: "available",
    });
  }

  if (deliveryInstructions !== undefined) {
    product.deliveryInstructions = String(deliveryInstructions || "").trim().slice(0, 1000);
  }

  await product.save();

  await AdminLog.create({
    adminId,
    action: "ADD_MARKETPLACE_INVENTORY",
    targetType: "system",
    targetId: product._id,
    details: `Added ${cleanEntries.length} digital inventory item(s) to ${product.name}`,
  });

  const inventorySummary = computeInventorySummary(product.digitalInventory);
  return {
    product: product.toObject(),
    inventorySummary,
    addedCount: cleanEntries.length,
    availableDigitalStock: inventorySummary.available,
  };
};

/**
 * Admin: enable or disable an unused inventory entry (e.g. status: 'available' <-> 'disabled').
 */
export const updateProductDigitalInventoryStatus = async (
  productId,
  itemId,
  adminId,
  nextStatus
) => {
  if (!mongoose.isValidObjectId(productId) || !mongoose.isValidObjectId(itemId)) {
    throw fail(400, "Invalid product or inventory item ID");
  }
  if (!["available", "disabled"].includes(nextStatus)) {
    throw fail(400, "Inventory status must be 'available' or 'disabled'");
  }

  const product = await MarketplaceProduct.findById(productId).select("+digitalInventory");
  if (!product) throw fail(404, "Marketplace product not found");

  const entry = product.digitalInventory.id(itemId);
  if (!entry) throw fail(404, "Inventory item not found");
  if (entry.status === "assigned") {
    throw fail(409, "Assigned inventory items cannot be disabled or re-enabled");
  }

  entry.status = nextStatus;
  await product.save();

  await AdminLog.create({
    adminId,
    action: "UPDATE_MARKETPLACE_INVENTORY_STATUS",
    targetType: "system",
    targetId: product._id,
    details: `Updated inventory item ${itemId} on ${product.name} to ${nextStatus}`,
  });

  const inventorySummary = computeInventorySummary(product.digitalInventory);
  return {
    item: serializeInventoryItem(entry, { includeSecrets: false }),
    inventorySummary,
    availableDigitalStock: inventorySummary.available,
  };
};

/**
 * Admin: remove an unassigned digital inventory item.
 */
export const removeProductDigitalInventoryItem = async (productId, itemId, adminId) => {
  if (!mongoose.isValidObjectId(productId) || !mongoose.isValidObjectId(itemId)) {
    throw fail(400, "Invalid product or inventory item ID");
  }

  const product = await MarketplaceProduct.findById(productId).select("+digitalInventory");
  if (!product) throw fail(404, "Marketplace product not found");

  const entry = product.digitalInventory.id(itemId);
  if (!entry) throw fail(404, "Inventory item not found");
  if (entry.status === "assigned") {
    throw fail(409, "Cannot remove an already assigned digital deliverable");
  }

  entry.deleteOne();
  await product.save();

  await AdminLog.create({
    adminId,
    action: "DELETE_MARKETPLACE_INVENTORY",
    targetType: "system",
    targetId: product._id,
    details: `Removed unassigned digital inventory item ${itemId} from ${product.name}`,
  });

  const inventorySummary = computeInventorySummary(product.digitalInventory);
  return {
    availableDigitalStock: inventorySummary.available,
    inventorySummary,
  };
};

/**
 * Admin: explicit credential reveal for one digital inventory entry (logged without secret content).
 */
export const revealAdminProductInventoryItem = async (productId, itemId, adminId) => {
  if (!mongoose.isValidObjectId(productId) || !mongoose.isValidObjectId(itemId)) {
    throw fail(400, "Invalid product or inventory item ID");
  }

  const product = await MarketplaceProduct.findById(productId).select("+digitalInventory");
  if (!product) throw fail(404, "Marketplace product not found");

  const entry = product.digitalInventory.id(itemId);
  if (!entry) throw fail(404, "Inventory item not found");

  await AdminLog.create({
    adminId,
    action: "REVEAL_ADMIN_INVENTORY_ITEM",
    targetType: "system",
    targetId: product._id,
    details: `Admin revealed digital vault item ${itemId} for ${product.name}`,
  });

  return serializeInventoryItem(entry, { includeSecrets: true });
};

/**
 * Customer/Admin: explicit reveal of one delivered item on an owned paid order.
 */
export const revealOrderDeliveredItem = async (orderIdOrNumber, itemId, requesterId, isAdmin = false) => {
  const query = mongoose.isValidObjectId(orderIdOrNumber)
    ? { _id: orderIdOrNumber }
    : { orderNumber: orderIdOrNumber };

  const order = await MarketplaceOrder.findOne(query);
  if (!order) throw fail(404, "Order not found");
  if (!isAdmin && String(order.userId) !== String(requesterId)) {
    throw fail(403, "Forbidden: you do not own this order");
  }
  if (order.paymentStatus !== "paid") {
    throw fail(403, "Digital deliverables cannot be revealed before payment verification");
  }
  if (!mongoose.isValidObjectId(itemId)) {
    throw fail(400, "Invalid delivered item ID");
  }

  const item = order.deliveredItems.id(itemId);
  if (!item) throw fail(404, "Delivered item not found on this order");

  return serializeDeliveredItem(item, { includeSecrets: true });
};

/**
 * Admin: manually attach vouchers/logins/license keys to a paid order and notify the customer.
 */
export const adminDeliverOrderItems = async ({
  orderId,
  adminId,
  deliverables = [],
  fulfilmentNote = "",
}) => {
  if (!Array.isArray(deliverables) || deliverables.length === 0) {
    throw fail(400, "At least one digital deliverable item is required");
  }
  if (deliverables.length > 50) {
    throw fail(400, "Cannot deliver more than 50 items in one request");
  }

  const cleanDeliverables = deliverables.map((d) => sanitizeEntry(d));
  const cleanNote = String(fulfilmentNote || "").trim().slice(0, 1000);

  const updatedOrder = await runTransaction(async (session) => {
    const query = mongoose.isValidObjectId(orderId)
      ? { _id: orderId }
      : { orderNumber: orderId };
    const order = await MarketplaceOrder.findOne(query).session(session);
    if (!order) throw fail(404, "Marketplace order not found");
    if (order.paymentStatus !== "paid") {
      throw fail(409, "Cannot deliver digital items before payment is verified as paid");
    }
    if (["cancelled", "refunded"].includes(order.orderStatus)) {
      throw fail(409, "Cannot deliver items for a cancelled or refunded order");
    }

    const now = new Date();
    const fallbackProductName = order.productName || "Marketplace Item";

    for (let i = 0; i < cleanDeliverables.length; i += 1) {
      const entry = cleanDeliverables[i];
      const rawRef = deliverables[i] || {};
      const matchedLineIdx = Number.isInteger(rawRef.lineItemIndex) ? rawRef.lineItemIndex : 0;
      const line = order.items?.[matchedLineIdx] || order.items?.[0] || null;

      order.deliveredItems.push({
        productId: line?.productId || order.productId || null,
        lineItemIndex: matchedLineIdx,
        productName: line?.name || fallbackProductName,
        deliveryType: entry.deliveryType,
        label: entry.label || line?.name || fallbackProductName,
        code: entry.code ? encryptVaultSecret(entry.code) : "",
        loginEmail: entry.loginEmail,
        loginPassword: entry.loginPassword ? encryptVaultSecret(entry.loginPassword) : "",
        accessUrl: entry.accessUrl,
        notes: entry.notes,
        expiryDate: entry.expiryDate || null,
        licenseTerms: entry.licenseTerms || "",
        isDemo: Boolean(order.isDemoOrder || entry.isDemo),
        source: "admin_fulfillment",
        deliveredBy: adminId,
        deliveredAt: now,
      });
    }

    const counts = computeOrderDeliveryCounts(order);
    order.deliveryStatus = counts.deliveryStatus === "not_applicable" ? "delivered" : counts.deliveryStatus;
    order.fulfilledBy = adminId;
    if (order.deliveryStatus === "delivered") {
      order.fulfilledAt = now;
      order.orderStatus = "completed";
      order.status = "fulfilled";
    } else {
      order.orderStatus = "partially_completed";
      order.status = "processing";
    }
    if (cleanNote) {
      order.fulfilmentNote = cleanNote;
    }

    await order.save({ session });

    await AdminLog.create(
      [
        {
          adminId,
          action: "DELIVER_MARKETPLACE_ORDER",
          targetType: "system",
          targetId: order._id,
          details: `Admin attached ${cleanDeliverables.length} digital deliverable(s) to ${order.orderNumber || order._id} (${order.deliveryStatus})`,
        },
      ],
      { session }
    );

    return order;
  });

  emitUserEvent(updatedOrder.userId, "order:updated", {
    orderId: String(updatedOrder._id),
    orderNumber: updatedOrder.orderNumber,
    deliveryStatus: updatedOrder.deliveryStatus,
    orderStatus: updatedOrder.orderStatus,
  });

  await notifyAndPush({
    userId: updatedOrder.userId,
    eventKey: `order:delivered:${updatedOrder._id}:${updatedOrder.deliveredItems.length}`,
    type: "order_status",
    relatedType: "order",
    relatedId: updatedOrder._id,
    skipEmail: true,
    title:
      updatedOrder.deliveryStatus === "delivered"
        ? "Digital Order Ready & Fulfilled"
        : "Partial Digital Delivery Added",
    message: `Your order ${updatedOrder.orderNumber || updatedOrder._id} (${updatedOrder.productName}) now has ${updatedOrder.deliveredItems.length} digital deliverable(s). Open Order Details to reveal and copy them securely.`,
    link: `/client/orders/${updatedOrder._id}`,
  }).catch(() => {});

  const userDoc = await User.findById(updatedOrder.userId).select("email").lean().catch(() => null);
  if (userDoc?.email) {
    await sendMarketplaceOrderEmail(userDoc.email, {
      eventKind: "manual_fulfilled",
      order: updatedOrder,
      extraMessage: cleanNote || "",
    }).catch(() => {});
  }

  return sanitizeOrderForResponse(updatedOrder, { includeSecrets: true });
};

/**
 * Safe idempotent retry fulfillment for a single paid order without charging extra money or credits.
 */
export const retryOrderFulfillment = async (orderId, actorId, { isAdmin = true } = {}) => {
  const query = mongoose.isValidObjectId(orderId)
    ? { _id: orderId }
    : { orderNumber: orderId };

  let outcomeSummary = null;
  const updatedOrder = await runTransaction(async (session) => {
    const order = await MarketplaceOrder.findOne(query).session(session);
    if (!order) throw fail(404, "Marketplace order not found");
    if (!isAdmin && String(order.userId) !== String(actorId)) {
      throw fail(403, "Forbidden: you do not own this order");
    }
    if (order.paymentStatus !== "paid") {
      throw fail(409, "Fulfillment retry is only available after payment is verified as paid");
    }
    if (["cancelled", "refunded"].includes(order.orderStatus)) {
      throw fail(409, "Cannot fulfill a cancelled or refunded order");
    }

    const summary = await assignInventoryDeliverablesForOrder({
      order,
      lineItems: order.items,
      session,
    });
    outcomeSummary = summary;
    applyOrderDeliveryOutcome(order, summary, { creditsMode: order.paymentProvider !== "safepay" });
    if (summary.assignedNowCount > 0 && isAdmin && !order.fulfilledBy) {
      order.fulfilledBy = actorId;
    }
    await order.save({ session });

    if (isAdmin) {
      await AdminLog.create(
        [
          {
            adminId: actorId,
            action: "RETRY_MARKETPLACE_FULFILLMENT",
            targetType: "system",
            targetId: order._id,
            details: `Retried digital fulfillment for ${order.orderNumber || order._id}: assigned=${summary.assignedNowCount}, status=${order.deliveryStatus}`,
          },
        ],
        { session }
      );
    }

    return order;
  });

  if (outcomeSummary?.shortageProducts?.length > 0) {
    await notifyAdminsPendingFulfillment(updatedOrder, outcomeSummary.shortageProducts);
  }

  if (outcomeSummary?.assignedNowCount > 0) {
    emitUserEvent(updatedOrder.userId, "order:updated", {
      orderId: String(updatedOrder._id),
      orderNumber: updatedOrder.orderNumber,
      deliveryStatus: updatedOrder.deliveryStatus,
      orderStatus: updatedOrder.orderStatus,
    });

    await notifyAndPush({
      userId: updatedOrder.userId,
      eventKey: `order:delivered:${updatedOrder._id}:${updatedOrder.deliveredItems.length}`,
      type: "order_status",
      relatedType: "order",
      relatedId: updatedOrder._id,
      skipEmail: true,
      title:
        updatedOrder.deliveryStatus === "delivered"
          ? "Digital Order Ready & Fulfilled"
          : "Partial Digital Delivery Added",
      message: `Your order ${updatedOrder.orderNumber || updatedOrder._id} (${updatedOrder.productName}) now has ${updatedOrder.deliveredItems.length} digital deliverable(s). Open Order Details to reveal and copy them securely.`,
      link: `/client/orders/${updatedOrder._id}`,
    }).catch(() => {});

    if (!updatedOrder.digitalDeliveredEmailSentAt) {
      const userDoc = await User.findById(updatedOrder.userId).select("email").lean().catch(() => null);
      if (userDoc?.email) {
        const mailRes = await sendMarketplaceOrderEmail(userDoc.email, {
          eventKind: "digital_delivered",
          order: updatedOrder,
        }).catch(() => null);
        if (mailRes?.acceptedBySmtp) {
          await MarketplaceOrder.updateOne(
            { _id: updatedOrder._id, digitalDeliveredEmailSentAt: null },
            { $set: { digitalDeliveredEmailSentAt: new Date(), fulfillmentEmailSentAt: updatedOrder.fulfillmentEmailSentAt || new Date() } }
          ).catch(() => {});
        }
      }
    }
  }

  return {
    order: sanitizeOrderForResponse(updatedOrder, { includeSecrets: false }),
    assignedNowCount: outcomeSummary?.assignedNowCount || 0,
    pendingDeliveryUnits: outcomeSummary?.pendingDeliveryUnits || 0,
    deliveryStatus: updatedOrder.deliveryStatus,
    shortageProducts: outcomeSummary?.shortageProducts || [],
  };
};

/**
 * Safely inspects and recovers all existing paid orders awaiting digital delivery
 * without charging users, modifying balances, or creating duplicate orders/transactions.
 */
export const recoverExistingPendingPaidOrders = async ({ actorId = null, allowEmail = false } = {}) => {
  const candidates = await MarketplaceOrder.find({
    paymentStatus: "paid",
    orderStatus: { $nin: ["cancelled", "refunded"] },
    deliveryStatus: { $in: ["pending_delivery", "partially_delivered"] },
  })
    .select("_id orderNumber isDemoOrder paymentProvider safepayEnvironment deliveryStatus")
    .lean();

  const recovered = [];
  const stillPending = [];

  for (const cand of candidates) {
    let summary = null;
    const updatedOrder = await runTransaction(async (session) => {
      const order = await MarketplaceOrder.findById(cand._id).session(session);
      if (!order || order.paymentStatus !== "paid") return null;
      summary = await assignInventoryDeliverablesForOrder({
        order,
        lineItems: order.items,
        session,
      });
      applyOrderDeliveryOutcome(order, summary, { creditsMode: order.paymentProvider !== "safepay" });
      await order.save({ session });
      return order;
    });

    if (!updatedOrder) continue;

    if (summary?.assignedNowCount > 0) {
      recovered.push({
        orderId: String(updatedOrder._id),
        orderNumber: updatedOrder.orderNumber || String(updatedOrder._id),
        assignedNowCount: summary.assignedNowCount,
        deliveryStatus: updatedOrder.deliveryStatus,
        orderStatus: updatedOrder.orderStatus,
      });

      emitUserEvent(updatedOrder.userId, "order:updated", {
        orderId: String(updatedOrder._id),
        orderNumber: updatedOrder.orderNumber,
        deliveryStatus: updatedOrder.deliveryStatus,
        orderStatus: updatedOrder.orderStatus,
      });

      if (allowEmail && !updatedOrder.digitalDeliveredEmailSentAt) {
        const userDoc = await User.findById(updatedOrder.userId).select("email").lean().catch(() => null);
        if (userDoc?.email) {
          const mailRes = await sendMarketplaceOrderEmail(userDoc.email, {
            eventKind: "digital_delivered",
            order: updatedOrder,
          }).catch(() => null);
          if (mailRes?.acceptedBySmtp) {
            await MarketplaceOrder.updateOne(
              { _id: updatedOrder._id },
              { $set: { digitalDeliveredEmailSentAt: new Date(), fulfillmentEmailSentAt: updatedOrder.fulfillmentEmailSentAt || new Date() } }
            ).catch(() => {});
          }
        }
      }
    } else {
      stillPending.push({
        orderId: String(updatedOrder._id),
        orderNumber: updatedOrder.orderNumber || String(updatedOrder._id),
        deliveryStatus: updatedOrder.deliveryStatus,
        shortageProducts: summary?.shortageProducts || [],
      });
      if (summary?.shortageProducts?.length > 0 && actorId) {
        await notifyAdminsPendingFulfillment(updatedOrder, summary.shortageProducts);
      }
    }
  }

  return {
    scannedCount: candidates.length,
    recoveredCount: recovered.length,
    stillPendingCount: stillPending.length,
    recovered,
    stillPending,
  };
};

export default {
  computeInventorySummary,
  serializeInventoryItem,
  serializeDeliveredItem,
  sanitizeOrderForResponse,
  getAvailableDigitalCountsByProductIds,
  applyOrderDeliveryOutcome,
  notifyAdminsPendingFulfillment,
  assignInventoryDeliverablesForOrder,
  retryOrderFulfillment,
  recoverExistingPendingPaidOrders,
  addProductDigitalInventory,
  updateProductDigitalInventoryStatus,
  removeProductDigitalInventoryItem,
  revealAdminProductInventoryItem,
  revealOrderDeliveredItem,
  adminDeliverOrderItems,
};
