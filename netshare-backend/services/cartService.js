import crypto from "node:crypto";
import mongoose from "mongoose";
import Cart from "../models/Cart.js";
import MarketplaceProduct from "../models/MarketplaceProduct.js";
import { toMinorUnits, fromMinorUnits } from "./paymentProviders/safepayProvider.js";

const cartError = (status, message) => Object.assign(new Error(message), { status });

export const getProductPricePkr = (product) => {
  if (!product) return 0;
  const price = product.pricePkr ?? product.requiredCredits;
  const numeric = Number(price);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
};

export const sanitizeConfig = (rawConfig) => {
  if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
    return null;
  }
  const clean = {};
  if (typeof rawConfig.targetUrl === "string" && rawConfig.targetUrl.trim()) {
    const val = rawConfig.targetUrl.trim().slice(0, 500);
    let parsed;
    try {
      parsed = new URL(val);
    } catch {
      throw cartError(400, "Configuration targetUrl must be a valid HTTP or HTTPS URL");
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw cartError(400, "Configuration targetUrl must use HTTP or HTTPS");
    }
    clean.targetUrl = parsed.toString();
  }
  if (typeof rawConfig.targetRegion === "string" && rawConfig.targetRegion.trim()) {
    clean.targetRegion = rawConfig.targetRegion.trim().slice(0, 80);
  }
  if (rawConfig.executionLimit !== undefined && rawConfig.executionLimit !== null) {
    const limit = Number(rawConfig.executionLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw cartError(400, "Configuration executionLimit must be an integer between 1 and 100");
    }
    clean.executionLimit = limit;
  }
  if (typeof rawConfig.notes === "string" && rawConfig.notes.trim()) {
    clean.notes = rawConfig.notes.trim().slice(0, 300);
  }
  return Object.keys(clean).length > 0 ? clean : null;
};

export const buildConfigKey = (sanitizedConfig) => {
  if (!sanitizedConfig || Object.keys(sanitizedConfig).length === 0) {
    return "default";
  }
  const sorted = Object.keys(sanitizedConfig)
    .sort()
    .reduce((acc, k) => {
      acc[k] = sanitizedConfig[k];
      return acc;
    }, {});
  return crypto.createHash("sha256").update(JSON.stringify(sorted)).digest("hex").slice(0, 24);
};

export const formatHydratedCart = (cartDoc) => {
  const items = Array.isArray(cartDoc?.items) ? cartDoc.items : [];
  let subtotalMinor = 0;
  let totalQuantity = 0;
  let hasUnavailableItems = false;

  const hydratedItems = items.map((entry) => {
    const product = entry.productId && typeof entry.productId === "object" && entry.productId._id
      ? entry.productId
      : null;

    if (!product) {
      hasUnavailableItems = true;
      return {
        itemId: entry.itemId,
        productId: String(entry.productId || ""),
        name: "Unavailable service",
        description: "This listing is no longer present in the catalog.",
        category: "other",
        quantity: entry.quantity,
        allowsQuantity: false,
        maxQuantity: 1,
        unitPricePkr: 0,
        unitPriceMinor: 0,
        subtotalPkr: 0,
        subtotalMinor: 0,
        currency: "PKR",
        configSnapshot: entry.configSnapshot || null,
        configKey: entry.configKey || "default",
        available: false,
        unavailableReason: "Listing removed",
        stock: 0,
      };
    }

    const active = product.status === "active";
    const enoughStock = Number(product.stock || 0) >= entry.quantity;
    const allowsQty = product.allowsQuantity !== false;
    const maxAllowedQty = allowsQty ? Math.max(1, Number(product.maxQuantity || 20)) : 1;
    const validQty = entry.quantity <= maxAllowedQty;
    const available = active && enoughStock && validQty;

    let unavailableReason = null;
    if (!active) unavailableReason = "Service disabled";
    else if (!enoughStock) unavailableReason = Number(product.stock || 0) <= 0 ? "Out of stock" : `Only ${product.stock} remaining`;
    else if (!validQty) unavailableReason = `Maximum ${maxAllowedQty} allowed`;

    if (!available) hasUnavailableItems = true;

    const unitPricePkr = getProductPricePkr(product);
    const unitPriceMinor = toMinorUnits(unitPricePkr, "PKR");
    const lineSubtotalMinor = unitPriceMinor * entry.quantity;
    const lineSubtotalPkr = fromMinorUnits(lineSubtotalMinor, "PKR");

    if (available) {
      subtotalMinor += lineSubtotalMinor;
    }
    totalQuantity += entry.quantity;

    return {
      itemId: entry.itemId,
      productId: String(product._id),
      name: product.name,
      description: product.description,
      category: product.category,
      fulfillmentType: product.fulfillmentType || "digital_good",
      serviceType: product.serviceType || null,
      creditGrant: Number(product.creditGrant || 0),
      requiredCredits: Number(product.requiredCredits || 0),
      quantity: entry.quantity,
      allowsQuantity: allowsQty,
      maxQuantity: Math.min(maxAllowedQty, Math.max(1, Number(product.stock || 0))),
      stock: Number(product.stock || 0),
      unitPricePkr,
      unitPriceMinor,
      subtotalPkr: lineSubtotalPkr,
      subtotalMinor: lineSubtotalMinor,
      currency: "PKR",
      configSnapshot: entry.configSnapshot || null,
      configKey: entry.configKey || "default",
      available,
      unavailableReason,
    };
  });

  const discountMinor = 0;
  const totalMinor = Math.max(0, subtotalMinor - discountMinor);

  return {
    cartId: cartDoc?._id ? String(cartDoc._id) : null,
    currency: "PKR",
    items: hydratedItems,
    lineCount: hydratedItems.length,
    itemCount: totalQuantity,
    subtotalMinor,
    subtotalPkr: fromMinorUnits(subtotalMinor, "PKR"),
    discountMinor,
    discountPkr: 0,
    totalMinor,
    totalPkr: fromMinorUnits(totalMinor, "PKR"),
    hasUnavailableItems,
    updatedAt: cartDoc?.updatedAt || null,
  };
};

export const getCartForUser = async (userId) => {
  const cart = await Cart.findOne({ userId }).populate("items.productId");
  return formatHydratedCart(cart);
};

export const addItemToCart = async (userId, { productId, quantity = 1, config = null }) => {
  if (!mongoose.isValidObjectId(productId)) {
    throw cartError(400, "Invalid service or product ID");
  }

  const parsedQty = Number(quantity);
  if (!Number.isInteger(parsedQty) || parsedQty < 1 || parsedQty > 100) {
    throw cartError(400, "Quantity must be an integer between 1 and 100");
  }

  const product = await MarketplaceProduct.findById(productId);
  if (!product) {
    throw cartError(404, "Marketplace product not found");
  }
  if (product.status !== "active") {
    throw cartError(409, "Service is currently unavailable or disabled");
  }
  if (Number(product.stock || 0) <= 0) {
    throw cartError(409, "Service is currently out of stock");
  }

  const allowsQty = product.allowsQuantity !== false;
  if (!allowsQty && parsedQty > 1) {
    throw cartError(400, "Quantity cannot exceed 1 for this service");
  }

  const sanitizedConfig = sanitizeConfig(config);
  if (product.requiresTargetConfig && (!sanitizedConfig?.targetUrl || !sanitizedConfig?.targetRegion)) {
    throw cartError(400, "Target URL and Target Region are required for this service configuration");
  }
  const configKey = buildConfigKey(sanitizedConfig);

  let cart = await Cart.findOne({ userId });
  if (!cart) {
    cart = new Cart({ userId, items: [] });
  }

  const existingIndex = cart.items.findIndex(
    (item) => String(item.productId) === String(product._id) && item.configKey === configKey
  );

  const maxAllowed = allowsQty ? Math.min(Number(product.maxQuantity || 20), Number(product.stock || 0)) : 1;

  if (existingIndex >= 0) {
    if (!allowsQty) {
      throw cartError(409, "This configured service is already in your cart");
    }
    const nextQty = cart.items[existingIndex].quantity + parsedQty;
    if (nextQty > maxAllowed) {
      throw cartError(409, `Cannot add more than ${maxAllowed} units for this item`);
    }
    cart.items[existingIndex].quantity = nextQty;
  } else {
    if (parsedQty > maxAllowed) {
      throw cartError(409, `Only ${maxAllowed} unit(s) available for this service`);
    }
    cart.items.push({
      itemId: crypto.randomUUID(),
      productId: product._id,
      quantity: parsedQty,
      configSnapshot: sanitizedConfig,
      configKey,
    });
  }

  await cart.save();
  const populated = await Cart.findById(cart._id).populate("items.productId");
  return formatHydratedCart(populated);
};

export const updateCartItemQuantity = async (userId, itemId, quantity) => {
  const parsedQty = Number(quantity);
  if (!Number.isInteger(parsedQty) || parsedQty < 1 || parsedQty > 100) {
    throw cartError(400, "Quantity must be an integer between 1 and 100");
  }

  const cart = await Cart.findOne({ userId });
  if (!cart) {
    throw cartError(404, "Cart item not found");
  }

  const item = cart.items.find((entry) => entry.itemId === itemId);
  if (!item) {
    throw cartError(404, "Cart item not found");
  }

  const product = await MarketplaceProduct.findById(item.productId);
  if (!product || product.status !== "active") {
    throw cartError(409, "Service is no longer available");
  }
  if (product.allowsQuantity === false && parsedQty > 1) {
    throw cartError(400, "Quantity cannot be modified for this service");
  }
  const maxAllowed = Math.min(Number(product.maxQuantity || 20), Number(product.stock || 0));
  if (parsedQty > maxAllowed) {
    throw cartError(409, `Requested quantity exceeds available stock/limit (${maxAllowed})`);
  }

  item.quantity = parsedQty;
  await cart.save();
  const populated = await Cart.findById(cart._id).populate("items.productId");
  return formatHydratedCart(populated);
};

export const removeCartItem = async (userId, itemId) => {
  const cart = await Cart.findOne({ userId });
  if (!cart) {
    throw cartError(404, "Cart item not found");
  }
  const before = cart.items.length;
  cart.items = cart.items.filter((entry) => entry.itemId !== itemId);
  if (cart.items.length === before) {
    throw cartError(404, "Cart item not found");
  }
  await cart.save();
  const populated = await Cart.findById(cart._id).populate("items.productId");
  return formatHydratedCart(populated);
};

export const clearCart = async (userId) => {
  await Cart.findOneAndUpdate({ userId }, { $set: { items: [] } }, { upsert: false });
  return getCartForUser(userId);
};

export default {
  getProductPricePkr,
  sanitizeConfig,
  buildConfigKey,
  getCartForUser,
  addItemToCart,
  updateCartItemQuantity,
  removeCartItem,
  clearCart,
};
