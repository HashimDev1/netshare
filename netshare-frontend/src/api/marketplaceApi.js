import axiosInstance from "./axiosInstance";

export const getMarketplaceProducts = async (params = {}) => {
  const res = await axiosInstance.get("/marketplace/products", { params });
  return res.data;
};

export const getMarketplaceProductById = async (id) => {
  const res = await axiosInstance.get(`/marketplace/products/${id}`);
  return res.data;
};

export const getMarketplaceCart = async () => {
  const res = await axiosInstance.get("/marketplace/cart");
  return res.data;
};

export const addMarketplaceCartItem = async ({ productId, quantity = 1, config = null }) => {
  const res = await axiosInstance.post("/marketplace/cart/items", {
    productId,
    quantity,
    ...(config ? { config } : {}),
  });
  return res.data;
};

export const updateMarketplaceCartItem = async (itemId, quantity) => {
  const res = await axiosInstance.patch(`/marketplace/cart/items/${encodeURIComponent(itemId)}`, {
    quantity,
  });
  return res.data;
};

export const removeMarketplaceCartItem = async (itemId) => {
  const res = await axiosInstance.delete(`/marketplace/cart/items/${encodeURIComponent(itemId)}`);
  return res.data;
};

export const clearMarketplaceCart = async () => {
  const res = await axiosInstance.delete("/marketplace/cart");
  return res.data;
};

export const checkoutMarketplaceWithSafepay = async ({
  termsAccepted = true,
  idempotencyKey = "",
  selectedItemIds = null,
  directItem = null,
} = {}) => {
  const res = await axiosInstance.post(
    "/marketplace/checkout",
    {
      termsAccepted,
      ...(Array.isArray(selectedItemIds) && selectedItemIds.length > 0 ? { selectedItemIds } : {}),
      ...(directItem ? { directItem } : {}),
    },
    idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : undefined
  );
  return res.data;
};

export const checkoutMarketplaceWithCredits = async ({
  termsAccepted = true,
  idempotencyKey = "",
  selectedItemIds = null,
  directItem = null,
} = {}) => {
  const res = await axiosInstance.post(
    "/marketplace/checkout-credits",
    {
      termsAccepted,
      ...(Array.isArray(selectedItemIds) && selectedItemIds.length > 0 ? { selectedItemIds } : {}),
      ...(directItem ? { directItem } : {}),
    },
    idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : undefined
  );
  return res.data;
};

export const createMarketplaceOrder = async (productId, { quantity = 1, config = null } = {}) => {
  const res = await axiosInstance.post("/marketplace/orders", {
    productId,
    quantity,
    ...(config ? { config } : {}),
  });
  return res.data;
};

export const getMyMarketplaceOrders = async () => {
  const res = await axiosInstance.get("/marketplace/my-orders");
  return res.data;
};

export const getMarketplaceOrderById = async (id, { masked = true } = {}) => {
  const res = await axiosInstance.get(`/marketplace/orders/${encodeURIComponent(id)}`, {
    params: masked ? { masked: "1" } : undefined,
  });
  return res.data;
};

export const revealMarketplaceOrderDeliveredItem = async (orderId, itemId) => {
  const res = await axiosInstance.post(
    `/marketplace/orders/${encodeURIComponent(orderId)}/delivered/${encodeURIComponent(itemId)}/reveal`
  );
  return res.data;
};

export const verifyMarketplaceOrderPayment = async (id) => {
  const res = await axiosInstance.post(`/marketplace/orders/${encodeURIComponent(id)}/verify`);
  return res.data;
};

export const retryMarketplaceOrderPayment = async (id) => {
  const res = await axiosInstance.post(`/marketplace/orders/${encodeURIComponent(id)}/retry`);
  return res.data;
};

export const cancelMarketplaceOrder = async (id) => {
  const res = await axiosInstance.post(`/marketplace/orders/${encodeURIComponent(id)}/cancel`);
  return res.data;
};

export const downloadMarketplaceOrderReceipt = async (id) => {
  const res = await axiosInstance.get(`/marketplace/orders/${encodeURIComponent(id)}/receipt`, {
    responseType: "blob",
  });
  return res.data;
};

export const adminGetMarketplaceProducts = async (params = {}) => {
  const res = await axiosInstance.get("/marketplace/admin/products", { params });
  return res.data;
};

export const adminCreateMarketplaceProduct = async (payload) => {
  const res = await axiosInstance.post("/marketplace/admin/products", payload);
  return res.data;
};

export const adminUpdateMarketplaceProduct = async (id, payload) => {
  const res = await axiosInstance.put(`/marketplace/admin/products/${id}`, payload);
  return res.data;
};

export const adminGetMarketplaceOrders = async (params = {}) => {
  const res = await axiosInstance.get("/marketplace/admin/orders", { params });
  return res.data;
};

export const adminGetMarketplaceAnalytics = async () => {
  const res = await axiosInstance.get("/marketplace/admin/analytics");
  return res.data;
};

export const adminReconcileMarketplaceOrder = async (id) => {
  const res = await axiosInstance.post(`/marketplace/admin/orders/${encodeURIComponent(id)}/reconcile`);
  return res.data;
};

export const adminUpdateMarketplaceOrderStatus = async (id, payload) => {
  const res = await axiosInstance.put(`/marketplace/admin/orders/${id}/status`, payload);
  return res.data;
};

export const adminAddProductInventory = async (productId, payload) => {
  const res = await axiosInstance.post(
    `/marketplace/admin/products/${encodeURIComponent(productId)}/inventory`,
    payload
  );
  return res.data;
};

export const adminDeleteProductInventoryItem = async (productId, itemId) => {
  const res = await axiosInstance.delete(
    `/marketplace/admin/products/${encodeURIComponent(productId)}/inventory/${encodeURIComponent(itemId)}`
  );
  return res.data;
};

export const adminToggleProductInventoryStatus = async (productId, itemId, status) => {
  const res = await axiosInstance.patch(
    `/marketplace/admin/products/${encodeURIComponent(productId)}/inventory/${encodeURIComponent(itemId)}`,
    { status }
  );
  return res.data;
};

export const adminRevealProductInventoryItem = async (productId, itemId) => {
  const res = await axiosInstance.post(
    `/marketplace/admin/products/${encodeURIComponent(productId)}/inventory/${encodeURIComponent(itemId)}/reveal`
  );
  return res.data;
};

export const adminDeliverMarketplaceOrder = async (orderId, payload) => {
  const res = await axiosInstance.post(
    `/marketplace/admin/orders/${encodeURIComponent(orderId)}/deliver`,
    payload
  );
  return res.data;
};

export const adminRetryMarketplaceOrderFulfillment = async (orderId) => {
  const res = await axiosInstance.post(
    `/marketplace/admin/orders/${encodeURIComponent(orderId)}/retry-fulfillment`
  );
  return res.data;
};

export const adminRecoverPendingMarketplaceOrders = async () => {
  const res = await axiosInstance.post("/marketplace/admin/orders/recover-pending", {});
  return res.data;
};
