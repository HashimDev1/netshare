import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { CheckCircle2, Clock, XCircle, AlertCircle, RefreshCw, Download, ShoppingBag } from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import { useAuth } from "../../context/authState";
import { useCart } from "../../context/cartState";
import {
  cancelMarketplaceOrder,
  downloadMarketplaceOrderReceipt,
  getMarketplaceOrderById,
  retryMarketplaceOrderPayment,
  verifyMarketplaceOrderPayment,
} from "../../api/marketplaceApi";
import { canRetryOrderPayment, formatDeliveryStatusLabel, formatPkr } from "./marketplaceCartView";
import OrderDeliverablesCard from "../../components/marketplace/OrderDeliverablesCard";

function PaymentResultPage({ mode = "success" }) {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const { refreshCart } = useCart();

  const isNodeExperience =
    location.pathname.startsWith("/node/") || user?.role === "node_participant";
  const Layout = isNodeExperience ? NodeLayout : ClientLayout;
  const ordersPath = isNodeExperience ? "/node/orders" : "/client/orders";
  const marketplacePath = isNodeExperience ? "/node/marketplace" : "/client/marketplace";

  const orderParam = searchParams.get("order") || searchParams.get("order_id") || "";
  const [order, setOrder] = useState(null);
  const [checking, setChecking] = useState(Boolean(orderParam));
  const [error, setError] = useState("");
  const [retrying, setRetrying] = useState(false);

  const verifyStatus = useCallback(async () => {
    if (!orderParam) {
      setChecking(false);
      return;
    }
    try {
      setChecking(true);
      setError("");
      if (mode === "cancel" || mode === "cancelled") {
        await cancelMarketplaceOrder(orderParam).catch(() => null);
      }
      const res = await verifyMarketplaceOrderPayment(orderParam);
      let finalOrder = res.order || null;
      if (finalOrder?._id) {
        const detailRes = await getMarketplaceOrderById(finalOrder._id, { masked: true }).catch(() => null);
        if (detailRes?.order) finalOrder = detailRes.order;
      }
      setOrder(finalOrder);
      if (res.verified) {
        await refreshCart();
      }
    } catch (err) {
      setError(err.response?.data?.message || "Could not verify payment with backend");
    } finally {
      setChecking(false);
    }
  }, [orderParam, mode, refreshCart]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void verifyStatus();
    }, 0);
    return () => clearTimeout(timer);
  }, [verifyStatus]);

  const handleRetry = async () => {
    if (!order?._id) return;
    try {
      setRetrying(true);
      setError("");
      const data = await retryMarketplaceOrderPayment(order._id);
      if (data?.checkoutUrl) {
        window.location.assign(data.checkoutUrl);
      }
    } catch (err) {
      setError(err.response?.data?.message || "Could not retry Safepay checkout");
      setRetrying(false);
    }
  };

  const paymentStatus = order?.paymentStatus || mode;

  const handleDownloadReceipt = async () => {
    if (!order?._id) return;
    try {
      const blob = await downloadMarketplaceOrderReceipt(order._id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `receipt-${order.orderNumber || order._id}.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err.response?.data?.message || "Could not download receipt");
    }
  };

  const visual = checking
    ? { icon: <Clock size={44} style={{ color: "var(--ps-cyan)" }} />, title: "Verifying Payment with Backend...", desc: "Waiting for authoritative confirmation from Safepay Reporter & webhook events." }
    : paymentStatus === "paid"
      ? { icon: <CheckCircle2 size={44} style={{ color: "var(--ps-emerald)" }} />, title: "Purchase Successful & Order Confirmed", desc: "Your payment has been verified and recorded cleanly. Access your digital products below." }
      : paymentStatus === "refunded"
        ? { icon: <AlertCircle size={44} style={{ color: "var(--ps-amber)" }} />, title: "Payment Refunded", desc: "This order has been refunded or reversed." }
        : paymentStatus === "failed"
          ? { icon: <XCircle size={44} style={{ color: "var(--ps-accent-rose)" }} />, title: "Payment Failed", desc: "Safepay did not authorize the payment. Your cart was preserved and you can retry safely." }
          : paymentStatus === "cancelled"
            ? { icon: <AlertCircle size={44} style={{ color: "var(--ps-amber)" }} />, title: "Checkout Cancelled", desc: "You cancelled or left checkout before completion. No funds were charged." }
            : { icon: <Clock size={44} style={{ color: "var(--ps-cyan)" }} />, title: "Payment Pending Verification", desc: "Your order awaits final webhook or Safepay Reporter verification." };

  return (
    <Layout pageTitle="Payment Status" pageSubtitle="">
      <div className="ps-card" style={{ padding: 36, maxWidth: 680, margin: "24px auto", textAlign: "center" }}>
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
          {visual.icon}
        </div>
        <h1 className="ps-page-title" style={{ marginBottom: 8 }}>{visual.title}</h1>
        <p className="ps-desc-text" style={{ marginBottom: 20 }}>{visual.desc}</p>

        {error && (
          <div className="ps-alert error" style={{ textAlign: "left", marginBottom: 16 }}>
            <span>{error}</span>
          </div>
        )}

        {order && (
          <div
            style={{
              textAlign: "left",
              background: "rgba(255,255,255,0.03)",
              border: "1px solid var(--ps-card-border)",
              borderRadius: 10,
              padding: 16,
              marginBottom: 22,
              display: "grid",
              gap: 8,
              fontSize: 13.5,
            }}
          >
            <div>Order Number: <strong style={{ color: "#ffffff" }}>{order.orderNumber || order._id}</strong></div>
            <div>Total: <strong style={{ color: "#ffffff" }}>{formatPkr(order.totalPkr)}</strong></div>
            <div>Payment Status: <span className={`ps-badge ${order.paymentStatus}`}>{order.paymentStatus}</span></div>
            <div>Order Status: <span className={`ps-badge ${order.orderStatus}`}>{order.orderStatus}</span></div>
            {order.deliveryStatus && order.deliveryStatus !== "not_applicable" && (
              <div>
                Fulfillment Status:{" "}
                <span className={`ps-badge ${order.deliveryStatus === "delivered" ? "completed" : "pending"}`}>
                  {formatDeliveryStatusLabel(order.deliveryStatus)}
                </span>
              </div>
            )}
            {Array.isArray(order.items) && order.items.length > 0 && (
              <div style={{ marginTop: 6, paddingTop: 8, borderTop: "1px solid var(--ps-card-border)" }}>
                <div className="ps-meta-label" style={{ marginBottom: 4 }}>ITEMS IN ORDER</div>
                {order.items.map((item, idx) => (
                  <div key={idx} style={{ color: "#cbd5e1", fontSize: 13 }}>
                    {item.quantity}x {item.name} — {formatPkr(item.subtotalPkr)}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {order && (
          <div style={{ marginBottom: 22 }}>
            <OrderDeliverablesCard
              order={order}
              isNodeExperience={isNodeExperience}
              compact
            />
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "center", gap: 12, flexWrap: "wrap" }}>
          <button type="button" className="ps-btn-dark" onClick={verifyStatus} disabled={checking}>
            <RefreshCw size={14} />
            <span>{checking ? "Checking..." : "Refresh Verification"}</span>
          </button>

          {order?._id && order.paymentStatus === "paid" && (
            <button type="button" className="ps-btn-dark" onClick={handleDownloadReceipt}>
              <Download size={14} />
              <span>Download Receipt</span>
            </button>
          )}

          {canRetryOrderPayment(order) && (
            <button type="button" className="ps-btn-white" onClick={handleRetry} disabled={retrying}>
              <span>{retrying ? "Starting Safepay..." : "Retry Payment"}</span>
            </button>
          )}

          <Link to={order ? `${ordersPath}/${order._id}` : ordersPath} className="ps-btn-white">
            <span>{order ? "View Order Details" : "View My Orders"}</span>
          </Link>

          <Link to={marketplacePath} className="ps-btn-dark">
            <ShoppingBag size={14} />
            <span>Continue Shopping</span>
          </Link>
        </div>
      </div>
    </Layout>
  );
}

export default PaymentResultPage;
