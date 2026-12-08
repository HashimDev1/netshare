import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  Coins,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  ShoppingBag,
  Ticket,
} from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import { useAuth } from "../../context/authState";
import { useSocket } from "../../context/socketState";
import {
  downloadMarketplaceOrderReceipt,
  getMarketplaceOrderById,
  retryMarketplaceOrderPayment,
  revealMarketplaceOrderDeliveredItem,
  verifyMarketplaceOrderPayment,
} from "../../api/marketplaceApi";
import {
  canRetryOrderPayment,
  formatDeliveryStatusLabel,
  formatDeliveryTypeLabel,
  formatOrderStatusLabel,
  formatPaymentStatusLabel,
  formatPkr,
  getOrderCreditGrantTotal,
  getSafeExternalHref,
} from "./marketplaceCartView";
import "./OrderDetails.css";

const formatShortOrderReference = (rawRef) => {
  const value = String(rawRef || "").trim();
  if (!value) return "—";
  if (value.length <= 18) return value;
  return `${value.slice(0, 8)}...${value.slice(-8)}`;
};

const formatDateTime = (rawDate) => {
  if (!rawDate) return null;
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleString();
};

const getOrderStatusBadgeClass = (status) => {
  if (!status || status === "pending_payment") return "pending";
  if (status === "rejected") return "failed";
  return status;
};

const getFulfillmentSummary = (order) => {
  if (!order) return { label: "Pending", tone: "pending" };
  const paymentStatus = order.paymentStatus;
  const orderStatus = order.orderStatus || order.status;
  const deliveryStatus = order.deliveryStatus;

  if (paymentStatus === "refunded" || orderStatus === "refunded") {
    return { label: "Refunded", tone: "refunded" };
  }
  if (paymentStatus === "cancelled" || orderStatus === "cancelled") {
    return { label: "Cancelled", tone: "cancelled" };
  }
  if (paymentStatus === "failed" || orderStatus === "rejected") {
    return { label: "Failed", tone: "failed" };
  }
  if (deliveryStatus && deliveryStatus !== "not_applicable") {
    const tone =
      deliveryStatus === "delivered"
        ? "completed"
        : deliveryStatus === "partially_delivered"
          ? "processing"
          : "pending";
    return { label: formatDeliveryStatusLabel(deliveryStatus), tone };
  }
  if (
    orderStatus === "completed" ||
    orderStatus === "fulfilled" ||
    order.fulfilledAt ||
    order.activatedAt
  ) {
    return { label: "Fulfilled", tone: "completed" };
  }
  if (orderStatus === "processing" || orderStatus === "partially_completed") {
    return { label: formatOrderStatusLabel(orderStatus), tone: "processing" };
  }
  return { label: "Pending", tone: "pending" };
};

const getDigitalDeliveryDisplay = (order, deliveredItems, creditGrantTotal, activatedTasks) => {
  const paymentStatus = order.paymentStatus;
  const orderStatus = order.orderStatus || order.status;
  const deliveryStatus = order.deliveryStatus || "not_applicable";

  if (paymentStatus === "refunded" || orderStatus === "refunded") {
    return {
      label: "Refunded",
      tone: "refunded",
      note: "This order has been refunded; digital delivery is inactive.",
    };
  }
  if (paymentStatus === "cancelled" || orderStatus === "cancelled") {
    return {
      label: "Cancelled",
      tone: "cancelled",
      note: "This order was cancelled before fulfillment.",
    };
  }
  if (paymentStatus === "failed" || orderStatus === "rejected") {
    return {
      label: "Failed",
      tone: "failed",
      note: "Payment was not completed. Complete or retry payment to unlock delivery.",
    };
  }
  if (deliveryStatus === "delivered") {
    return {
      label: "Delivered",
      tone: "completed",
      note: "",
    };
  }
  if (deliveryStatus === "fulfillment_failed") {
    return {
      label: "Fulfillment failed",
      tone: "failed",
      note: "Digital fulfillment could not complete automatically. Support or an administrator can retry delivery.",
    };
  }
  if (deliveryStatus === "partially_delivered") {
    return {
      label: "Partially delivered",
      tone: "processing",
      note: "Partial deliverables are ready below; remaining items are queued for fulfillment.",
    };
  }
  if (deliveryStatus === "pending_delivery") {
    return {
      label: "Awaiting delivery",
      tone: "pending",
      note:
        paymentStatus === "paid"
          ? "Payment is confirmed. Your voucher codes or access credentials will appear here once fulfilled."
          : "Digital delivery starts once payment is confirmed.",
    };
  }
  if (
    deliveredItems.length > 0 ||
    creditGrantTotal > 0 ||
    activatedTasks.length > 0 ||
    order.fulfilledAt ||
    orderStatus === "completed" ||
    orderStatus === "fulfilled"
  ) {
    return {
      label: "Delivered",
      tone: "completed",
      note: "",
    };
  }
  if (paymentStatus === "pending" || paymentStatus === "processing") {
    return {
      label: "Pending",
      tone: "pending",
      note: "Fulfillment begins after payment verification completes.",
    };
  }
  return {
    label: "Delivered",
    tone: "completed",
    note: order.fulfilmentNote ? "" : "Order confirmed with no additional digital credentials attached.",
  };
};

const isVerifiedGatewayEvent = (evt) => {
  if (!evt) return false;
  if (evt.signatureValid === false) return false;
  return evt.processingStatus === "processed" || evt.signatureValid === true;
};

const buildClientReceiptText = (order) => {
  const isSafepay = order.paymentProvider === "safepay";
  const lines = [
    "NetShare Marketplace Order Receipt",
    `Order Reference: ${order.orderNumber || order._id}`,
    ...(order.createdAt ? [`Order Date: ${new Date(order.createdAt).toISOString()}`] : []),
    `Payment Method: ${isSafepay ? "Safepay" : "Wallet Credits"}`,
    `Payment Status: ${formatPaymentStatusLabel(order.paymentStatus)}`,
    `Order Status: ${formatOrderStatusLabel(order.orderStatus || order.status)}`,
    ...(order.deliveryStatus && order.deliveryStatus !== "not_applicable"
      ? [`Delivery Status: ${formatDeliveryStatusLabel(order.deliveryStatus)}`]
      : []),
    ...(order.safepayTrackerToken ? [`Safepay Tracker: ${order.safepayTrackerToken}`] : []),
    "",
    "Purchased Items:",
  ];

  if (Array.isArray(order.items) && order.items.length > 0) {
    order.items.forEach((item, index) => {
      const unitLabel = item.unitPricePkr != null ? formatPkr(item.unitPricePkr) : "—";
      const subLabel = item.subtotalPkr != null ? formatPkr(item.subtotalPkr) : "—";
      lines.push(`${index + 1}. ${item.name} x${item.quantity ?? 1} @ ${unitLabel} = ${subLabel}`);
    });
  } else if (order.productName) {
    lines.push(`1. ${order.productName}${order.creditsSpent != null ? ` = ${order.creditsSpent} credits` : ""}`);
  }

  lines.push("");
  if (isSafepay) {
    lines.push(`Total: ${formatPkr(order.totalPkr)}`);
  } else if (order.creditsSpent != null) {
    lines.push(`Total: ${order.creditsSpent} credits`);
  }

  return lines.join("\n");
};

function OrderDetails() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const { user } = useAuth();
  const { socket } = useSocket();
  const isNodeExperience =
    location.pathname.startsWith("/node/") || user?.role === "node_participant";
  const Layout = isNodeExperience ? NodeLayout : ClientLayout;
  const ordersPath = isNodeExperience ? "/node/orders" : "/client/orders";
  const walletPath = isNodeExperience ? "/node/wallet" : "/client/wallet";
  const marketplacePath = isNodeExperience ? "/node/marketplace" : "/client/marketplace";
  const isConfirmedView = searchParams.get("confirmed") === "1";

  const [order, setOrder] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [downloadingReceipt, setDownloadingReceipt] = useState(false);
  const [copiedKey, setCopiedKey] = useState("");
  const [revealedCredentials, setRevealedCredentials] = useState({});
  const [revealingKey, setRevealingKey] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadOrder = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const data = await getMarketplaceOrderById(id, { masked: true });
      setOrder(data.order || null);
      setTransactions(Array.isArray(data.transactions) ? data.transactions : []);
      setEvents(Array.isArray(data.events) ? data.events : []);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load order details");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadOrder();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadOrder]);

  useEffect(() => {
    if (!socket) return undefined;
    const onUpdated = (payload) => {
      if (!payload?.orderId || payload.orderId === id || payload.orderNumber === id) {
        void loadOrder();
      }
    };
    socket.on("order:updated", onUpdated);
    return () => socket.off("order:updated", onUpdated);
  }, [socket, id, loadOrder]);

  const copyText = async (key, value) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(String(value));
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? "" : prev));
      }, 1800);
    } catch {
      // Clipboard API unavailable; silent no-op
    }
  };

  const toggleRevealCredential = async (item, entryKey) => {
    if (revealedCredentials[entryKey]) {
      setRevealedCredentials((prev) => {
        const next = { ...prev };
        delete next[entryKey];
        return next;
      });
      return;
    }

    if (item.code || item.loginPassword) {
      setRevealedCredentials((prev) => ({ ...prev, [entryKey]: item }));
      return;
    }

    if (!order?._id || !item?._id) return;
    try {
      setRevealingKey(entryKey);
      setError("");
      const data = await revealMarketplaceOrderDeliveredItem(order._id, item._id);
      if (data?.deliveredItem) {
        setRevealedCredentials((prev) => ({ ...prev, [entryKey]: data.deliveredItem }));
      }
    } catch (err) {
      setError(err.response?.data?.message || "Failed to reveal digital credential");
    } finally {
      setRevealingKey("");
    }
  };

  const handleVerifyWithSafepay = async () => {
    try {
      setVerifying(true);
      setError("");
      setNotice("");
      const res = await verifyMarketplaceOrderPayment(id);
      setNotice(
        res.verified
          ? "Safepay Reporter confirmed payment for this order."
          : `Safepay tracker status: ${res.state || res.order?.paymentStatus || "pending"}`
      );
      await loadOrder();
    } catch (err) {
      setError(err.response?.data?.message || "Safepay verification check failed");
    } finally {
      setVerifying(false);
    }
  };

  const handleRetryPayment = async () => {
    try {
      setRetrying(true);
      setError("");
      const data = await retryMarketplaceOrderPayment(id);
      if (data?.checkoutUrl) {
        window.location.assign(data.checkoutUrl);
      }
    } catch (err) {
      setError(err.response?.data?.message || "Could not restart Safepay checkout");
      setRetrying(false);
    }
  };

  const triggerBlobDownload = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleReceipt = async () => {
    if (!order) return;
    const filename = `receipt-${order.orderNumber || order._id || id}.txt`;
    try {
      setDownloadingReceipt(true);
      setError("");
      const blob = await downloadMarketplaceOrderReceipt(id);
      triggerBlobDownload(blob, filename);
    } catch (err) {
      const status = err.response?.status;
      if (status === 404 || status === 405 || status === 501) {
        const text = buildClientReceiptText(order);
        triggerBlobDownload(new Blob([text], { type: "text/plain;charset=utf-8" }), filename);
      } else {
        setError(err.response?.data?.message || "Could not download receipt");
      }
    } finally {
      setDownloadingReceipt(false);
    }
  };

  const fullOrderRef = order?.orderNumber || order?._id || id || "";
  const shortOrderRef = formatShortOrderReference(fullOrderRef);
  const isSafepay = order?.paymentProvider === "safepay";
  const currencyUnit = order ? order.currency || (isSafepay ? "PKR" : "CREDITS") : "";
  const formattedCreatedAt = formatDateTime(order?.createdAt);
  const fulfillmentMeta = getFulfillmentSummary(order);

  const deliveredItems = Array.isArray(order?.deliveredItems) ? order.deliveredItems : [];
  const creditGrantTotal = getOrderCreditGrantTotal(order);
  const activatedTasks = Array.isArray(order?.activatedTasks) ? order.activatedTasks : [];
  const deliveryDisplay = order
    ? getDigitalDeliveryDisplay(order, deliveredItems, creditGrantTotal, activatedTasks)
    : null;

  const verifiedEvents = events.filter(isVerifiedGatewayEvent);
  const latestVerifiedEvent = verifiedEvents[0] || null;

  return (
    <Layout pageTitle="Order Details" pageSubtitle="">
      <div className="ps-orderx-page">
        <div className="ps-page-header ps-orderx-header">
          <div className="ps-orderx-header-main">
            <h1 className="ps-page-title">Order Details</h1>
            <p className="ps-page-subtitle">
              Order summary, purchased items, digital delivery, and financial records.
            </p>
            {fullOrderRef && (
              <div className="ps-orderx-ref-row">
                <span className="ps-orderx-ref-label">Order Ref</span>
                <code
                  className="ps-orderx-ref-code"
                  title={fullOrderRef}
                  aria-label={`Order reference ${fullOrderRef}`}
                >
                  {shortOrderRef}
                </code>
                <button
                  type="button"
                  className="ps-orderx-copy-btn"
                  onClick={() => copyText("order-ref", fullOrderRef)}
                  title={`Copy full order reference (${fullOrderRef})`}
                  aria-label={`Copy order reference ${fullOrderRef}`}
                >
                  {copiedKey === "order-ref" ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedKey === "order-ref" ? "Copied" : "Copy"}</span>
                </button>
              </div>
            )}
          </div>

          <div className="ps-orderx-header-actions">
            <Link to={ordersPath} className="ps-btn-dark">
              <ArrowLeft size={14} />
              <span>Back to All Orders</span>
            </Link>
            <Link to={marketplacePath} className="ps-btn-dark">
              <ShoppingBag size={14} />
              <span>Continue Shopping</span>
            </Link>
            <button
              type="button"
              className="ps-btn-dark"
              onClick={handleReceipt}
              disabled={!order || downloadingReceipt}
            >
              <Download size={14} />
              <span>{downloadingReceipt ? "Downloading..." : "Download Receipt"}</span>
            </button>
            {isSafepay && order.paymentStatus !== "paid" && (
              <button
                type="button"
                className="ps-btn-dark"
                onClick={handleVerifyWithSafepay}
                disabled={verifying}
              >
                <RefreshCw size={14} />
                <span>{verifying ? "Verifying..." : "Verify Safepay Status"}</span>
              </button>
            )}
            {canRetryOrderPayment(order) && (
              <button
                type="button"
                className="ps-btn-white"
                onClick={handleRetryPayment}
                disabled={retrying}
              >
                <RotateCw size={14} />
                <span>{retrying ? "Redirecting..." : "Retry Safepay Payment"}</span>
              </button>
            )}
          </div>
        </div>

        {isConfirmedView && order && (
          <div className="ps-alert success" role="status" style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
            <span>
              Purchase successful! Order <strong>{order.orderNumber || order._id}</strong> has been confirmed and recorded.{" "}
              {deliveredItems.length > 0
                ? "Scroll down to Your Digital Products to reveal and copy your credentials."
                : "View fulfillment status below."}
            </span>
          </div>
        )}

        {error && (
          <div className="ps-alert error" role="alert">
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="ps-alert success">
            <span>{notice}</span>
          </div>
        )}

        {loading ? (
          <div className="ps-loading-state">Loading order details...</div>
        ) : !order ? (
          <div className="ps-card ps-orderx-not-found">
            <div className="ps-empty-state" style={{ padding: "24px 12px" }}>
              <p style={{ margin: "0 0 14px" }}>Order not found.</p>
              <Link to={ordersPath} className="ps-btn-dark">
                <ArrowLeft size={14} />
                <span>Back to All Orders</span>
              </Link>
            </div>
          </div>
        ) : (
          <>
            {/* Order Summary */}
            <section className="ps-card ps-orderx-summary-card" aria-label="Order Summary">
              <div className="ps-orderx-section-header">
                <h2 className="ps-card-title">Order Summary</h2>
                <span className="ps-meta-label" style={{ marginTop: 0 }}>
                  {isSafepay ? "SAFEPAY CHECKOUT" : "WALLET CREDITS"}
                </span>
              </div>

              <div className="ps-orderx-summary-grid">
                <div className="ps-orderx-summary-item">
                  <span className="ps-meta-label">TOTAL AMOUNT</span>
                  <span className="ps-orderx-summary-value">
                    {isSafepay
                      ? formatPkr(order.totalPkr)
                      : order.creditsSpent != null
                        ? `${Number(order.creditsSpent).toLocaleString()} credits`
                        : "—"}
                  </span>
                </div>

                <div className="ps-orderx-summary-item">
                  <span className="ps-meta-label">CURRENCY / UNIT</span>
                  <span className="ps-orderx-summary-value">
                    {currencyUnit}
                  </span>
                </div>

                <div className="ps-orderx-summary-item">
                  <span className="ps-meta-label">PAYMENT STATUS</span>
                  <span className={`ps-badge ${order.paymentStatus || "pending"}`}>
                    {formatPaymentStatusLabel(order.paymentStatus)}
                  </span>
                </div>

                <div className="ps-orderx-summary-item">
                  <span className="ps-meta-label">ORDER STATUS</span>
                  <span className={`ps-badge ${getOrderStatusBadgeClass(order.orderStatus || order.status)}`}>
                    {formatOrderStatusLabel(order.orderStatus || order.status)}
                  </span>
                </div>

                <div className="ps-orderx-summary-item">
                  <span className="ps-meta-label">FULFILLMENT STATUS</span>
                  <span className={`ps-badge ${fulfillmentMeta.tone}`}>
                    {fulfillmentMeta.label}
                  </span>
                </div>

                {formattedCreatedAt && (
                  <div className="ps-orderx-summary-item">
                    <span className="ps-meta-label">ORDER DATE</span>
                    <span className="ps-orderx-summary-value">{formattedCreatedAt}</span>
                  </div>
                )}
              </div>
            </section>

            {order.reconciliationMismatch && (
              <div className="ps-alert error" role="alert">
                <span>Reconciliation Notice: {order.reconciliationNote}</span>
              </div>
            )}

            {/* Purchased Items */}
            <section className="ps-card ps-orderx-items-card" aria-label="Purchased Items">
              <div className="ps-orderx-section-header">
                <h2 className="ps-card-title">Purchased Items</h2>
              </div>

              {Array.isArray(order.items) && order.items.length > 0 ? (
                <div className="ps-table-wrapper">
                  <table className="ps-data-table ps-orderx-items-table">
                    <thead>
                      <tr>
                        <th>Product / Service</th>
                        <th className="ps-orderx-num-col">Qty</th>
                        <th className="ps-orderx-num-col">Unit Price</th>
                        <th className="ps-orderx-num-col">Subtotal</th>
                      </tr>
                    </thead>
                    <tbody>
                      {order.items.map((item, idx) => (
                        <tr key={`${item.productId || "item"}-${idx}`}>
                          <td data-label="Product / Service">
                            <div className="ps-orderx-item-name">
                              {item.name || order.productName || "Marketplace Item"}
                            </div>
                            {item.configSnapshot?.targetUrl && (
                              <div className="ps-orderx-item-target">
                                {item.configSnapshot.targetUrl} ({item.configSnapshot.targetRegion || "Any"})
                              </div>
                            )}
                          </td>
                          <td data-label="Qty" className="ps-orderx-num-col">
                            {item.quantity ?? 1}
                          </td>
                          <td data-label="Unit Price" className="ps-orderx-num-col">
                            {item.unitPricePkr != null ? formatPkr(item.unitPricePkr) : "—"}
                          </td>
                          <td data-label="Subtotal" className="ps-orderx-num-col">
                            <strong>
                              {item.subtotalPkr != null ? formatPkr(item.subtotalPkr) : "—"}
                            </strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : order.productName ? (
                <div className="ps-table-wrapper">
                  <table className="ps-data-table ps-orderx-items-table">
                    <thead>
                      <tr>
                        <th>Product / Service</th>
                        <th className="ps-orderx-num-col">Qty</th>
                        <th className="ps-orderx-num-col">Unit Price</th>
                        <th className="ps-orderx-num-col">Subtotal</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td data-label="Product / Service">
                          <div className="ps-orderx-item-name">{order.productName}</div>
                        </td>
                        <td data-label="Qty" className="ps-orderx-num-col">
                          1
                        </td>
                        <td data-label="Unit Price" className="ps-orderx-num-col">
                          {order.creditsSpent != null ? `${order.creditsSpent} credits` : "—"}
                        </td>
                        <td data-label="Subtotal" className="ps-orderx-num-col">
                          <strong>
                            {order.creditsSpent != null ? `${order.creditsSpent} credits` : "—"}
                          </strong>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="ps-orderx-empty-note">No line items recorded for this order.</p>
              )}
            </section>

            {/* Digital Delivery */}
            <section className="ps-card ps-orderx-delivery-card" aria-label="Digital Delivery">
              <div className="ps-orderx-section-header">
                <div className="ps-orderx-section-header-title">
                  <KeyRound size={17} style={{ color: "var(--ps-emerald)", flexShrink: 0 }} />
                  <h2 className="ps-card-title">Your Digital Products</h2>
                </div>
                {deliveryDisplay && (
                  <span className={`ps-badge ${deliveryDisplay.tone}`}>
                    {deliveryDisplay.label}
                  </span>
                )}
              </div>

              <div className="ps-orderx-delivery-body">
                {deliveryDisplay?.note && (
                  <p className="ps-orderx-delivery-note">{deliveryDisplay.note}</p>
                )}

                {creditGrantTotal > 0 && (
                  <div className="ps-orderx-credit-banner">
                    <div className="ps-orderx-credit-info">
                      <Coins size={18} style={{ color: "var(--ps-emerald)", flexShrink: 0 }} />
                      <div>
                        <strong className="ps-orderx-credit-title">
                          +{creditGrantTotal.toLocaleString()} Wallet Credits Added
                        </strong>
                        <div className="ps-orderx-credit-sub">
                          Credited automatically upon verified payment.
                        </div>
                      </div>
                    </div>
                    <Link to={walletPath} className="ps-btn-dark ps-orderx-action-sm">
                      Open Wallet
                    </Link>
                  </div>
                )}

                {deliveredItems.length > 0 && (
                  <div className="ps-orderx-deliverable-list">
                    {deliveredItems.map((item, idx) => {
                      const entryKey = item._id || `del_${idx}`;
                      const revealedEntry = revealedCredentials[entryKey] || null;
                      const isRevealed = Boolean(revealedEntry);
                      const activeCode = isRevealed ? (revealedEntry.code || item.code || "") : "";
                      const activePassword = isRevealed ? (revealedEntry.loginPassword || item.loginPassword || "") : "";
                      const hasCode = Boolean(item.hasCode || item.code || item.codeMasked);
                      const hasPassword = Boolean(item.hasPassword || item.loginPassword || item.loginPasswordMasked);
                      const isBusyReveal = revealingKey === entryKey;
                      const safeUrl = getSafeExternalHref(item.accessUrl);
                      const deliveredAtText = formatDateTime(item.deliveredAt);

                      return (
                        <div key={entryKey} className="ps-orderx-deliverable-item">
                          <div className="ps-orderx-deliverable-head">
                            <div className="ps-orderx-deliverable-title">
                              <Ticket size={15} style={{ color: "var(--ps-cyan)", flexShrink: 0 }} />
                              <span>{item.label || item.productName || "Digital Deliverable"}</span>
                              {(item.isDemo || order.isDemoOrder) && (
                                <span className="ps-badge pending">DEMO</span>
                              )}
                            </div>
                            <div className="ps-orderx-deliverable-meta">
                              <span className="ps-orderx-deliverable-type">
                                {formatDeliveryTypeLabel(item.deliveryType)}
                              </span>
                              {item.subscriptionReference && (
                                <span style={{ fontFamily: "monospace", fontSize: 11.5, color: "var(--ps-text-secondary)" }}>
                                  Ref: {item.subscriptionReference}
                                </span>
                              )}
                              {deliveredAtText && <span>{deliveredAtText}</span>}
                            </div>
                          </div>

                          {hasCode && (
                            <div className="ps-orderx-cred-row">
                              <div className="ps-orderx-cred-content">
                                <span className="ps-meta-label">VOUCHER / LICENSE CODE</span>
                                <code className="ps-orderx-cred-code ps-orderx-cred-code--accent">
                                  {isRevealed ? activeCode : (item.codeMasked || "••••••••••••")}
                                </code>
                              </div>
                              <div className="ps-orderx-cred-actions">
                                <button
                                  type="button"
                                  className="ps-btn-dark ps-orderx-action-sm"
                                  disabled={isBusyReveal}
                                  onClick={() => toggleRevealCredential(item, entryKey)}
                                >
                                  {isRevealed ? <EyeOff size={13} /> : <Eye size={13} />}
                                  <span>{isBusyReveal ? "..." : isRevealed ? "Hide" : "Reveal"}</span>
                                </button>
                                {isRevealed && activeCode && (
                                  <button
                                    type="button"
                                    className="ps-btn-dark ps-orderx-action-sm"
                                    onClick={() => copyText(`${entryKey}:code`, activeCode)}
                                  >
                                    {copiedKey === `${entryKey}:code` ? (
                                      <Check size={13} />
                                    ) : (
                                      <Copy size={13} />
                                    )}
                                    <span>{copiedKey === `${entryKey}:code` ? "Copied" : "Copy Code"}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )}

                          {item.loginEmail && (
                            <div className="ps-orderx-cred-row">
                              <div className="ps-orderx-cred-content">
                                <span className="ps-meta-label">USERNAME / EMAIL</span>
                                <code className="ps-orderx-cred-code">{item.loginEmail}</code>
                              </div>
                              <div className="ps-orderx-cred-actions">
                                <button
                                  type="button"
                                  className="ps-btn-dark ps-orderx-action-sm"
                                  onClick={() => copyText(`${entryKey}:email`, item.loginEmail)}
                                >
                                  {copiedKey === `${entryKey}:email` ? (
                                    <Check size={13} />
                                  ) : (
                                    <Copy size={13} />
                                  )}
                                  <span>{copiedKey === `${entryKey}:email` ? "Copied" : "Copy Username"}</span>
                                </button>
                              </div>
                            </div>
                          )}

                          {hasPassword && (
                            <div className="ps-orderx-cred-row">
                              <div className="ps-orderx-cred-content">
                                <span className="ps-meta-label">PASSWORD</span>
                                <code className="ps-orderx-cred-code">
                                  {isRevealed ? activePassword : (item.loginPasswordMasked || "••••••••••••")}
                                </code>
                              </div>
                              <div className="ps-orderx-cred-actions">
                                <button
                                  type="button"
                                  className="ps-btn-dark ps-orderx-action-sm"
                                  disabled={isBusyReveal}
                                  onClick={() => toggleRevealCredential(item, entryKey)}
                                  aria-label={isRevealed ? "Hide password" : "Reveal password"}
                                >
                                  {isRevealed ? <EyeOff size={13} /> : <Eye size={13} />}
                                  <span>{isBusyReveal ? "..." : isRevealed ? "Hide" : "Reveal"}</span>
                                </button>
                                {isRevealed && activePassword && (
                                  <button
                                    type="button"
                                    className="ps-btn-dark ps-orderx-action-sm"
                                    onClick={() => copyText(`${entryKey}:pw`, activePassword)}
                                  >
                                    {copiedKey === `${entryKey}:pw` ? (
                                      <Check size={13} />
                                    ) : (
                                      <Copy size={13} />
                                    )}
                                    <span>{copiedKey === `${entryKey}:pw` ? "Copied" : "Copy Password"}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )}

                          {safeUrl && (
                            <div className="ps-orderx-access-row">
                              <span className="ps-orderx-access-url">{safeUrl}</span>
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="ps-btn-white ps-orderx-action-sm"
                              >
                                <span>Open Access Link</span>
                                <ExternalLink size={12} />
                              </a>
                            </div>
                          )}

                          {item.expiryDate && (
                            <div className="ps-orderx-deliverable-notes">
                              <strong style={{ color: "var(--ps-text-white)" }}>Valid Until: </strong>
                              {new Date(item.expiryDate).toLocaleDateString()}
                            </div>
                          )}

                          {item.licenseTerms && (
                            <div className="ps-orderx-deliverable-notes">
                              <strong style={{ color: "var(--ps-text-white)" }}>License Terms: </strong>
                              {item.licenseTerms}
                            </div>
                          )}

                          {item.notes && (
                            <div className="ps-orderx-deliverable-notes">
                              <strong style={{ color: "var(--ps-text-white)" }}>Instructions: </strong>
                              {item.notes}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {activatedTasks.length > 0 && (
                  <div className="ps-orderx-tasks-list">
                    <span className="ps-meta-label">ACTIVATED TESTING TASKS</span>
                    {activatedTasks.map((task, idx) => {
                      const taskId = typeof task === "string" ? task : task?._id;
                      const label =
                        typeof task === "string"
                          ? `Testing Task ${taskId}`
                          : `${task.serviceType} · ${task.targetUrl} (${task.targetRegion})`;
                      return (
                        <div key={taskId || idx} className="ps-orderx-task-row">
                          <Link to={`/client/tasks/${taskId}`} className="ps-orderx-task-link">
                            {label}
                          </Link>
                          {typeof task !== "string" && task?.status && (
                            <span className={`ps-badge ${task.status}`}>{task.status}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {order.fulfilmentNote && (
                  <div className="ps-orderx-fulfilment-note">
                    <strong style={{ color: "var(--ps-text-light)" }}>Fulfilment Note: </strong>
                    {order.fulfilmentNote}
                  </div>
                )}
              </div>
            </section>

            {/* Payment and Technical Records */}
            <section className="ps-orderx-records-section" aria-label="Payment and Technical Records">
              <h2 className="ps-orderx-records-heading">Payment and Technical Records</h2>

              <details className="ps-card ps-orderx-details-panel">
                <summary className="ps-orderx-details-summary">
                  <div className="ps-orderx-details-title-wrap">
                    <span className="ps-card-title">Payment Details</span>
                    <span className="ps-badge running">
                      {isSafepay ? "Safepay (PKR)" : "Wallet Credits"}
                    </span>
                  </div>
                  <div className="ps-orderx-details-meta">
                    <span>{formatPaymentStatusLabel(order.paymentStatus)}</span>
                    <ChevronDown size={16} className="ps-orderx-details-chevron" />
                  </div>
                </summary>
                <div className="ps-orderx-details-body">
                  <div className="ps-orderx-kv-grid">
                    <div className="ps-orderx-kv-item">
                      <span className="ps-meta-label">PAYMENT METHOD</span>
                      <span className="ps-orderx-kv-val">
                        {isSafepay ? "Safepay Payment Gateway" : "NetShare Wallet Credits"}
                      </span>
                    </div>

                    <div className="ps-orderx-kv-item">
                      <span className="ps-meta-label">CURRENCY / UNIT</span>
                      <span className="ps-orderx-kv-val">{currencyUnit}</span>
                    </div>

                    {isSafepay ? (
                      <>
                        {order.subtotalPkr != null && (
                          <div className="ps-orderx-kv-item">
                            <span className="ps-meta-label">SUBTOTAL</span>
                            <span className="ps-orderx-kv-val">{formatPkr(order.subtotalPkr)}</span>
                          </div>
                        )}
                        {Number(order.discountPkr || 0) > 0 && (
                          <div className="ps-orderx-kv-item">
                            <span className="ps-meta-label">DISCOUNT</span>
                            <span className="ps-orderx-kv-val">{formatPkr(order.discountPkr)}</span>
                          </div>
                        )}
                        <div className="ps-orderx-kv-item">
                          <span className="ps-meta-label">TOTAL</span>
                          <span className="ps-orderx-kv-val">{formatPkr(order.totalPkr)}</span>
                        </div>
                        {order.safepayTrackerToken && (
                          <div className="ps-orderx-kv-item">
                            <span className="ps-meta-label">SAFEPAY TRACKER</span>
                            <code className="ps-orderx-kv-val ps-orderx-kv-val--mono">
                              {order.safepayTrackerToken}
                            </code>
                          </div>
                        )}
                        {order.safepayEnvironment && (
                          <div className="ps-orderx-kv-item">
                            <span className="ps-meta-label">GATEWAY ENVIRONMENT</span>
                            <span className="ps-orderx-kv-val">{order.safepayEnvironment}</span>
                          </div>
                        )}
                        {order.safepayLastState && (
                          <div className="ps-orderx-kv-item">
                            <span className="ps-meta-label">LAST GATEWAY STATE</span>
                            <span className="ps-orderx-kv-val">{order.safepayLastState}</span>
                          </div>
                        )}
                        {formatDateTime(order.safepayLastCheckedAt) && (
                          <div className="ps-orderx-kv-item">
                            <span className="ps-meta-label">LAST CHECKED AT</span>
                            <span className="ps-orderx-kv-val">
                              {formatDateTime(order.safepayLastCheckedAt)}
                            </span>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        {order.creditsSpent != null && (
                          <div className="ps-orderx-kv-item">
                            <span className="ps-meta-label">CREDITS SPENT</span>
                            <span className="ps-orderx-kv-val">
                              {Number(order.creditsSpent).toLocaleString()} credits
                            </span>
                          </div>
                        )}
                        {formatDateTime(order.ledgerRecordedAt) && (
                          <div className="ps-orderx-kv-item">
                            <span className="ps-meta-label">LEDGER RECORDED AT</span>
                            <span className="ps-orderx-kv-val">
                              {formatDateTime(order.ledgerRecordedAt)}
                            </span>
                          </div>
                        )}
                      </>
                    )}

                    {formatDateTime(order.paidAt) && (
                      <div className="ps-orderx-kv-item">
                        <span className="ps-meta-label">PAID AT</span>
                        <span className="ps-orderx-kv-val">{formatDateTime(order.paidAt)}</span>
                      </div>
                    )}

                    {formatDateTime(order.refundedAt) && (
                      <div className="ps-orderx-kv-item">
                        <span className="ps-meta-label">REFUNDED AT</span>
                        <span className="ps-orderx-kv-val">{formatDateTime(order.refundedAt)}</span>
                      </div>
                    )}

                    {Number(order.refundedCredits || 0) > 0 && (
                      <div className="ps-orderx-kv-item">
                        <span className="ps-meta-label">REFUNDED CREDITS</span>
                        <span className="ps-orderx-kv-val">
                          {Number(order.refundedCredits).toLocaleString()} credits
                        </span>
                      </div>
                    )}

                    {order.orderNumber && (
                      <div className="ps-orderx-kv-item">
                        <span className="ps-meta-label">ORDER NUMBER</span>
                        <code className="ps-orderx-kv-val ps-orderx-kv-val--mono">
                          {order.orderNumber}
                        </code>
                      </div>
                    )}

                    {order._id && (
                      <div className="ps-orderx-kv-item">
                        <span className="ps-meta-label">INTERNAL ORDER ID</span>
                        <code className="ps-orderx-kv-val ps-orderx-kv-val--mono">{order._id}</code>
                      </div>
                    )}

                    {latestVerifiedEvent && (
                      <div className="ps-orderx-kv-item">
                        <span className="ps-meta-label">GATEWAY VERIFICATION</span>
                        <span className="ps-orderx-verified-inline">
                          <ShieldCheck size={14} />
                          <span>
                            Verified ({latestVerifiedEvent.eventType})
                            {formatDateTime(
                              latestVerifiedEvent.processedAt || latestVerifiedEvent.createdAt
                            )
                              ? ` · ${formatDateTime(
                                  latestVerifiedEvent.processedAt || latestVerifiedEvent.createdAt
                                )}`
                              : ""}
                          </span>
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </details>

              <details className="ps-card ps-orderx-details-panel">
                <summary className="ps-orderx-details-summary">
                  <div className="ps-orderx-details-title-wrap">
                    <span className="ps-card-title">Ledger Transactions</span>
                  </div>
                  <div className="ps-orderx-details-meta">
                    <span>
                      {transactions.length} {transactions.length === 1 ? "entry" : "entries"}
                    </span>
                    <ChevronDown size={16} className="ps-orderx-details-chevron" />
                  </div>
                </summary>
                <div className="ps-orderx-details-body">
                  {transactions.length === 0 ? (
                    <p className="ps-orderx-empty-note">No ledger entries posted yet.</p>
                  ) : (
                    <div className="ps-orderx-record-list">
                      {transactions.map((tx, idx) => (
                        <div key={tx._id || idx} className="ps-orderx-record-row">
                          <div className="ps-orderx-record-desc">
                            <div>
                              {tx.category ? `[${tx.category}] ` : ""}
                              {tx.description || "Ledger transaction"}
                            </div>
                            {formatDateTime(tx.createdAt) && (
                              <div className="ps-orderx-record-sub">
                                {formatDateTime(tx.createdAt)}
                              </div>
                            )}
                          </div>
                          <strong
                            className={`ps-orderx-record-amount ${
                              tx.type === "credit"
                                ? "ps-orderx-record-amount--credit"
                                : "ps-orderx-record-amount--debit"
                            }`}
                          >
                            {tx.amount} {tx.currency || "CREDITS"}
                          </strong>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </details>

              {verifiedEvents.length > 0 && (
                <details className="ps-card ps-orderx-details-panel">
                  <summary className="ps-orderx-details-summary">
                    <div className="ps-orderx-details-title-wrap">
                      <span className="ps-card-title">Verified Gateway Events</span>
                      <span className="ps-badge completed">
                        <ShieldCheck size={12} />
                        <span>Verified</span>
                      </span>
                    </div>
                    <div className="ps-orderx-details-meta">
                      <span>
                        {verifiedEvents.length}{" "}
                        {verifiedEvents.length === 1 ? "event" : "events"}
                      </span>
                      <ChevronDown size={16} className="ps-orderx-details-chevron" />
                    </div>
                  </summary>
                  <div className="ps-orderx-details-body">
                    <div className="ps-orderx-record-list">
                      {verifiedEvents.map((evt, idx) => (
                        <div key={evt._id || idx} className="ps-orderx-record-row">
                          <div className="ps-orderx-record-desc">
                            <div>{evt.eventType}</div>
                            {formatDateTime(evt.processedAt || evt.createdAt) && (
                              <div className="ps-orderx-record-sub">
                                {formatDateTime(evt.processedAt || evt.createdAt)}
                              </div>
                            )}
                          </div>
                          <span className="ps-badge completed">
                            {evt.processingStatus || "processed"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </details>
              )}
            </section>
          </>
        )}
      </div>
    </Layout>
  );
}

export default OrderDetails;
