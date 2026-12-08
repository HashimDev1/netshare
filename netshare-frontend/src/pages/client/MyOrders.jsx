import { useCallback, useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { RefreshCw, Store, Coins, Download, RotateCw, Eye } from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import { useAuth } from "../../context/authState";
import { useSocket } from "../../context/socketState";
import {
  downloadMarketplaceOrderReceipt,
  getMyMarketplaceOrders,
  retryMarketplaceOrderPayment,
} from "../../api/marketplaceApi";
import {
  canRetryOrderPayment,
  formatDeliveryStatusLabel,
  formatOrderStatusLabel,
  formatPaymentStatusLabel,
  formatPkr,
} from "./marketplaceCartView";
import "./MyOrders.css";

function MyOrders() {
  const location = useLocation();
  const { user } = useAuth();
  const { socket } = useSocket();
  const isNodeExperience =
    location.pathname.startsWith("/node/") || user?.role === "node_participant";
  const Layout = isNodeExperience ? NodeLayout : ClientLayout;
  const marketplacePath = isNodeExperience ? "/node/marketplace" : "/client/marketplace";
  const ordersBasePath = isNodeExperience ? "/node/orders" : "/client/orders";

  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");

  const loadOrders = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const data = await getMyMarketplaceOrders();
      setOrders(data.orders || []);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load orders");
      setOrders([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(loadOrders);
  }, [loadOrders]);

  useEffect(() => {
    if (!socket) return undefined;
    const onUpdated = () => {
      void loadOrders();
    };
    socket.on("order:updated", onUpdated);
    return () => socket.off("order:updated", onUpdated);
  }, [socket, loadOrders]);

  const handleRetry = async (orderId) => {
    try {
      setBusyId(orderId);
      setError("");
      const data = await retryMarketplaceOrderPayment(orderId);
      if (data?.checkoutUrl) {
        window.location.assign(data.checkoutUrl);
      }
    } catch (err) {
      setError(err.response?.data?.message || "Could not restart Safepay checkout");
      setBusyId("");
    }
  };

  const handleDownloadReceipt = async (order) => {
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

  return (
    <Layout pageTitle="My Orders" pageSubtitle="">
      <div className="ps-orders-page">
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Marketplace Orders</h1>
            <p className="ps-page-subtitle">
              Track Safepay PKR orders, service activations, credit redemptions, and receipts.
            </p>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <button type="button" onClick={loadOrders} className="ps-btn-dark">
              <RefreshCw size={14} />
              <span>Refresh</span>
            </button>
            <Link to={marketplacePath} className="ps-btn-white">
              <Store size={15} />
              <span>Browse Marketplace</span>
            </Link>
          </div>
        </div>

        {error && (
          <div className="ps-alert error" role="alert">
            <span>{error}</span>
          </div>
        )}

        <div className="ps-card ps-table-panel-card">
          <div className="ps-card-decor" aria-hidden="true">
            <div className="ps-card-decor-outer" />
          </div>

          <div className="ps-card-header-clean" style={{ marginBottom: 20 }}>
            <h2 className="ps-card-title">Order History</h2>
            <span className="ps-meta-label">VERIFIED PURCHASE AUDIT</span>
          </div>

          {loading ? (
            <div className="ps-loading-state">Loading order history...</div>
          ) : orders.length === 0 ? (
            <div className="ps-empty-state">
              <p style={{ margin: "0 0 14px 0" }}>
                You have not placed any marketplace orders yet.
              </p>
              <Link to={marketplacePath} className="ps-btn-white">
                Explore Marketplace
              </Link>
            </div>
          ) : (
            <div className="ps-table-wrapper">
              <table className="ps-data-table">
                <thead>
                  <tr>
                    <th>Order Number</th>
                    <th>Services Purchased</th>
                    <th>Total</th>
                    <th>Payment Status</th>
                    <th>Order Status</th>
                    <th>Date</th>
                    <th style={{ textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>

                <tbody>
                  {orders.map((order) => {
                    const isSafepay = order.paymentProvider === "safepay";
                    const summary =
                      order.items?.length > 0
                        ? order.items.map((i) => `${i.quantity}x ${i.name}`).join(", ")
                        : order.productName;

                    return (
                      <tr key={order._id}>
                        <td>
                          <Link
                            to={`${ordersBasePath}/${order._id}`}
                            style={{ color: "#5eead4", fontFamily: "monospace", fontSize: 12.5 }}
                          >
                            {order.orderNumber || String(order._id).slice(-10)}
                          </Link>
                        </td>

                        <td>
                          <strong style={{ color: "#ffffff" }}>{summary}</strong>
                          {order.paymentStatus === "refunded" || order.orderStatus === "refunded" ? (
                            <div style={{ fontSize: 11.5, color: "#94a3b8", marginTop: 3 }}>
                              Refunded
                            </div>
                          ) : order.deliveryStatus === "delivered" ? (
                            <div style={{ fontSize: 11.5, color: "#10b981", marginTop: 3 }}>
                              Delivered · {order.deliveredItems?.length || 1} digital item(s) — open Details
                            </div>
                          ) : order.deliveryStatus === "partially_delivered" ? (
                            <div style={{ fontSize: 11.5, color: "#38bdf8", marginTop: 3 }}>
                              Partially delivered ({order.deliveredItems?.length || 0} ready)
                            </div>
                          ) : order.deliveryStatus === "fulfillment_failed" ? (
                            <div style={{ fontSize: 11.5, color: "#f87171", marginTop: 3 }}>
                              Fulfillment failed
                            </div>
                          ) : order.deliveryStatus === "pending_delivery" && order.paymentStatus === "paid" ? (
                            <div style={{ fontSize: 11.5, color: "#f59e0b", marginTop: 3 }}>
                              {formatDeliveryStatusLabel("pending_delivery")}
                            </div>
                          ) : null}
                        </td>

                        <td>
                          {isSafepay ? (
                            <strong style={{ color: "#ffffff" }}>
                              {formatPkr(order.totalPkr)}
                            </strong>
                          ) : (
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                fontWeight: 650,
                                color: "#06b6d4",
                              }}
                            >
                              <Coins size={14} />
                              {order.creditsSpent} credits
                            </span>
                          )}
                        </td>

                        <td>
                          <span className={`ps-badge ${order.paymentStatus || "pending"}`}>
                            {formatPaymentStatusLabel(order.paymentStatus || "paid")}
                          </span>
                        </td>

                        <td>
                          <span className={`ps-badge ${order.orderStatus || order.status}`}>
                            {formatOrderStatusLabel(order.orderStatus || order.status)}
                          </span>
                        </td>

                        <td style={{ color: "#92979d", fontSize: 12 }}>
                          {new Date(order.createdAt).toLocaleString()}
                        </td>

                        <td style={{ textAlign: "right" }}>
                          <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                            <Link
                              to={`${ordersBasePath}/${order._id}`}
                              className="ps-btn-dark"
                              style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                            >
                              <Eye size={13} />
                              <span>Details</span>
                            </Link>
                            {canRetryOrderPayment(order) && (
                              <button
                                type="button"
                                className="ps-btn-white"
                                style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                                disabled={busyId === order._id}
                                onClick={() => handleRetry(order._id)}
                              >
                                <RotateCw size={12} />
                                <span>{busyId === order._id ? "Wait..." : "Retry Pay"}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="ps-btn-dark"
                              style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                              onClick={() => handleDownloadReceipt(order)}
                              title="Download Receipt"
                            >
                              <Download size={12} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </Layout>
  );
}

export default MyOrders;
