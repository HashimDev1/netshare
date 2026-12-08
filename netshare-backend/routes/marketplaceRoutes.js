import express from "express";
import {
  getProducts,
  getProductById,
  getCart,
  addCartItem,
  updateCartItem,
  removeCartItemHandler,
  clearCartHandler,
  checkoutCartWithSafepay,
  checkoutCartWithCredits,
  createMarketplaceOrder,
  getMyOrders,
  getMyOrderById,
  verifyMyOrderPayment,
  retryMyOrderPayment,
  cancelMyUnpaidOrder,
  downloadOrderReceipt,
  getAdminProducts,
  createProduct,
  updateProduct,
  getAllMarketplaceOrders,
  getAdminMarketplaceAnalytics,
  adminReconcileOrderPayment,
  updateOrderStatus,
  adminAddProductInventory,
  adminToggleProductInventoryStatus,
  adminRevealProductInventoryItem,
  adminDeleteProductInventoryItem,
  adminDeliverMarketplaceOrder,
  adminRetryMarketplaceOrderFulfillment,
  adminRecoverPendingFulfillments,
  revealMyOrderDeliveredItem,
} from "../controllers/marketplaceController.js";

import { protect } from "../middleware/authMiddleware.js";
import { allowRoles } from "../middleware/roleMiddleware.js";

const router = express.Router();

// USER / NODE PARTICIPANT / CLIENT ROUTES
router.get("/products", protect, getProducts);
router.get("/products/:id", protect, getProductById);

// SHOPPING CART
router.get("/cart", protect, allowRoles("node_participant", "platform_client", "both"), getCart);
router.post("/cart/items", protect, allowRoles("node_participant", "platform_client", "both"), addCartItem);
router.patch("/cart/items/:itemId", protect, allowRoles("node_participant", "platform_client", "both"), updateCartItem);
router.delete("/cart/items/:itemId", protect, allowRoles("node_participant", "platform_client", "both"), removeCartItemHandler);
router.delete("/cart", protect, allowRoles("node_participant", "platform_client", "both"), clearCartHandler);

// SAFEPAY & WALLET CREDIT CHECKOUT & ORDER MANAGEMENT
router.post("/checkout", protect, allowRoles("node_participant", "platform_client", "both"), checkoutCartWithSafepay);
router.post("/checkout-credits", protect, allowRoles("node_participant", "platform_client", "both"), checkoutCartWithCredits);
router.post("/orders", protect, allowRoles("node_participant", "platform_client", "both"), createMarketplaceOrder);
router.get("/my-orders", protect, allowRoles("node_participant", "platform_client", "both"), getMyOrders);
router.get("/orders/:id", protect, allowRoles("node_participant", "platform_client", "both", "admin"), getMyOrderById);
router.post("/orders/:id/delivered/:itemId/reveal", protect, allowRoles("node_participant", "platform_client", "both", "admin"), revealMyOrderDeliveredItem);
router.post("/orders/:id/verify", protect, allowRoles("node_participant", "platform_client", "both", "admin"), verifyMyOrderPayment);
router.post("/orders/:id/retry", protect, allowRoles("node_participant", "platform_client", "both"), retryMyOrderPayment);
router.post("/orders/:id/cancel", protect, allowRoles("node_participant", "platform_client", "both"), cancelMyUnpaidOrder);
router.get("/orders/:id/receipt", protect, allowRoles("node_participant", "platform_client", "both", "admin"), downloadOrderReceipt);

// ADMIN ROUTES
router.get("/admin/products", protect, allowRoles("admin"), getAdminProducts);
router.post("/admin/products", protect, allowRoles("admin"), createProduct);
router.put("/admin/products/:id", protect, allowRoles("admin"), updateProduct);
router.post("/admin/products/:id/inventory", protect, allowRoles("admin"), adminAddProductInventory);
router.patch("/admin/products/:id/inventory/:itemId", protect, allowRoles("admin"), adminToggleProductInventoryStatus);
router.post("/admin/products/:id/inventory/:itemId/reveal", protect, allowRoles("admin"), adminRevealProductInventoryItem);
router.delete("/admin/products/:id/inventory/:itemId", protect, allowRoles("admin"), adminDeleteProductInventoryItem);
router.get("/admin/orders", protect, allowRoles("admin"), getAllMarketplaceOrders);
router.get("/admin/analytics", protect, allowRoles("admin"), getAdminMarketplaceAnalytics);
router.post("/admin/orders/:id/reconcile", protect, allowRoles("admin"), adminReconcileOrderPayment);
router.post("/admin/orders/:id/deliver", protect, allowRoles("admin"), adminDeliverMarketplaceOrder);
router.post("/admin/orders/:id/retry-fulfillment", protect, allowRoles("admin"), adminRetryMarketplaceOrderFulfillment);
router.post("/admin/orders/recover-pending", protect, allowRoles("admin"), adminRecoverPendingFulfillments);
router.put("/admin/orders/:id/status", protect, allowRoles("admin"), updateOrderStatus);

export default router;
