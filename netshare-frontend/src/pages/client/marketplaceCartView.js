export const formatPkr = (amountPkr) => {
  const numeric = Number(amountPkr);
  if (!Number.isFinite(numeric)) return "Rs. 0 PKR";
  return `Rs. ${numeric.toLocaleString("en-PK", {
    minimumFractionDigits: numeric % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })} PKR`;
};

export const canAdjustQuantity = (item) => Boolean(item && item.allowsQuantity !== false);

export const canRetryOrderPayment = (order) =>
  Boolean(
    order &&
      order.paymentProvider === "safepay" &&
      ["pending", "failed", "cancelled"].includes(order.paymentStatus) &&
      order.orderStatus !== "completed" &&
      order.orderStatus !== "refunded"
  );

export const formatPaymentStatusLabel = (status) => {
  switch (status) {
    case "paid":
      return "Paid";
    case "processing":
      return "Processing";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "refunded":
      return "Refunded";
    case "pending":
    default:
      return "Pending";
  }
};

export const formatOrderStatusLabel = (status) => {
  if (!status) return "Pending";
  return String(status)
    .replaceAll("_", " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
};

export const formatDeliveryTypeLabel = (deliveryType) => {
  switch (deliveryType) {
    case "account_login":
      return "Account Login";
    case "license_key":
      return "License Key";
    case "access_link":
      return "Access / Activation Link";
    case "voucher_code":
    default:
      return "Voucher / Gift Code";
  }
};

export const formatDeliveryStatusLabel = (deliveryStatus) => {
  switch (deliveryStatus) {
    case "delivered":
      return "Delivered";
    case "partially_delivered":
      return "Partially delivered";
    case "fulfillment_failed":
      return "Fulfillment failed";
    case "pending_delivery":
      return "Awaiting delivery";
    case "not_applicable":
    default:
      return "N/A";
  }
};

export const getOrderCreditGrantTotal = (order) => {
  if (!order || order.paymentStatus !== "paid") return 0;
  const items = Array.isArray(order.items) ? order.items : [];
  return items.reduce((sum, item) => {
    if (item.fulfillmentType !== "credit_topup") return sum;
    return sum + Math.max(0, Number(item.creditGrant || 0)) * Math.max(1, Number(item.quantity || 1));
  }, 0);
};

export const getSafeExternalHref = (rawUrl) => {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
};

export const buildCheckoutIdempotencyKey = (cart) => {
  const items = Array.isArray(cart?.items) ? cart.items : [];
  const signature = items
    .map((item) => `${item.productId}:${item.configKey || "default"}:${item.quantity}`)
    .sort()
    .join("|");
  return `chk_${cart?.cartId || "new"}_${signature.length}_${Math.abs(
    [...signature].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 7)
  )}`;
};
