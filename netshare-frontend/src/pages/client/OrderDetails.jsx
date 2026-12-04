import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { ArrowLeft, Download, RefreshCw, RotateCw, ShieldCheck } from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import { useAuth } from "../../context/authState";
import { useSocket } from "../../context/socketState";
import OrderDeliverablesCard from "../../components/marketplace/OrderDeliverablesCard";
import {
  downloadMarketplaceOrderReceipt,
  getMarketplaceOrderById,
  retryMarketplaceOrderPayment,
  verifyMarketplaceOrderPayment,
} from "../../api/marketplaceApi";
import {
  canRetryOrderPayment,
  formatOrderStatusLabel,
  formatPaymentStatusLabel,
  formatPkr,
} from "./marketplaceCartView";

function OrderDetails() {
  const { id } = useParams();
  const location = useLocation();
  const { user } = useAuth();
  const { socket } = useSocket();
  const isNodeExperience =
    location.pathname.startsWith("/node/") || user?.role === "node_participant";
  const Layout = isNodeExperience ? NodeLayout : ClientLayout;
  const ordersPath = isNodeExperience ? "/node/orders" : "/client/orders";

  const [order, setOrder] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadOrder = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const data = await getMarketplaceOrderById(id);
      setOrder(data.order || null);
      setTransactions(data.transactions || []);
      setEvents(data.events || []);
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

  const handleReceipt = async () => {
    try {
      const blob = await downloadMarketplaceOrderReceipt(id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `receipt-${order?.orderNumber || id}.txt`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err.response?.data?.message || "Could not download receipt");
    }
  };

  return (
    <Layout pageTitle="Order Details" pageSubtitle="">
      <div className="ps-orders-page" style={{ display: "grid", gap: 20 }}>
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">
              Order {order?.orderNumber || id}
            </h1>
            <p className="ps-page-subtitle">
              Detailed line items, Safepay verification status, and linked financial ledger records.
            </p>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Link to={ordersPath} className="ps-btn-dark">
              <ArrowLeft size={14} />
              <span>All Orders</span>
            </Link>
            <button type="button" className="ps-btn-dark" onClick={handleReceipt} disabled={!order}>
              <Download size={14} />
              <span>Download Receipt</span>
            </button>
            {order?.paymentProvider === "safepay" && order.paymentStatus !== "paid" && (
              <button type="button" className="ps-btn-dark" onClick={handleVerifyWithSafepay} disabled={verifying}>
                <RefreshCw size={14} />
                <span>{verifying ? "Verifying..." : "Verify Safepay Status"}</span>
              </button>
            )}
            {canRetryOrderPayment(order) && (
              <button type="button" className="ps-btn-white" onClick={handleRetryPayment} disabled={retrying}>
                <RotateCw size={14} />
                <span>{retrying ? "Redirecting..." : "Retry Safepay Payment"}</span>
              </button>
            )}
          </div>
        </div>

        {error && <div className="ps-alert error" role="alert"><span>{error}</span></div>}
        {notice && <div className="ps-alert success"><span>{notice}</span></div>}

        {loading ? (
          <div className="ps-loading-state">Loading order details...</div>
        ) : !order ? (
          <div className="ps-card" style={{ padding: 24 }}>Order not found.</div>
        ) : (
          <>
            <div className="ps-card" style={{ padding: 22, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 }}>
              <div>
                <div className="ps-meta-label">ORDER NUMBER</div>
                <strong style={{ color: "#ffffff" }}>{order.orderNumber || order._id}</strong>
              </div>
              <div>
                <div className="ps-meta-label">TOTAL</div>
                <strong style={{ color: "#ffffff" }}>
                  {order.paymentProvider === "safepay"
                    ? formatPkr(order.totalPkr)
                    : `${order.creditsSpent} credits`}
                </strong>
              </div>
              <div>
                <div className="ps-meta-label">PAYMENT STATUS</div>
                <div style={{ marginTop: 4 }}>
                  <span className={`ps-badge ${order.paymentStatus || "pending"}`}>
                    {formatPaymentStatusLabel(order.paymentStatus)}
                  </span>
                </div>
              </div>
              <div>
                <div className="ps-meta-label">ORDER STATUS</div>
                <div style={{ marginTop: 4 }}>
                  <span className={`ps-badge ${order.orderStatus || order.status}`}>
                    {formatOrderStatusLabel(order.orderStatus || order.status)}
                  </span>
                </div>
              </div>
              {order.safepayTrackerToken && (
                <div>
                  <div className="ps-meta-label">SAFEPAY TRACKER</div>
                  <code style={{ fontSize: 11.5, color: "#94a3b8", wordBreak: "break-all" }}>
                    {order.safepayTrackerToken}
                  </code>
                </div>
              )}
            </div>

            {order.reconciliationMismatch && (
              <div className="ps-alert error">
                <span>Reconciliation Notice: {order.reconciliationNote}</span>
              </div>
            )}

            <OrderDeliverablesCard
              order={order}
              isNodeExperience={isNodeExperience}
            />

            <div className="ps-card" style={{ padding: 22 }}>
              <h2 className="ps-card-title" style={{ marginBottom: 14 }}>Purchased Items</h2>
              {order.items?.length > 0 ? (
                <div className="ps-table-wrapper">
                  <table className="ps-data-table">
                    <thead>
                      <tr>
                        <th>Service / Item</th>
                        <th>Qty</th>
                        <th>Unit Price</th>
                        <th>Subtotal</th>
                      </tr>
                    </thead>
                    <tbody>
                      {order.items.map((item, idx) => (
                        <tr key={`${item.productId}-${idx}`}>
                          <td>
                            <strong style={{ color: "#ffffff" }}>{item.name}</strong>
                            {item.configSnapshot?.targetUrl && (
                              <div style={{ fontSize: 12, color: "#94a3b8" }}>
                                {item.configSnapshot.targetUrl} ({item.configSnapshot.targetRegion || "Any"})
                              </div>
                            )}
                          </td>
                          <td>{item.quantity}</td>
                          <td>{formatPkr(item.unitPricePkr)}</td>
                          <td><strong>{formatPkr(item.subtotalPkr)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p style={{ color: "#cbd5e1", margin: 0 }}>
                  {order.productName} · {order.creditsSpent} credits
                </p>
              )}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16 }}>
              <div className="ps-card" style={{ padding: 22 }}>
                <div className="ps-card-header-clean" style={{ marginBottom: 12 }}>
                  <h2 className="ps-card-title">Ledger Transactions</h2>
                  <ShieldCheck size={16} style={{ color: "#10b981" }} />
                </div>
                {transactions.length === 0 ? (
                  <p style={{ color: "#92979d", fontSize: 13, margin: 0 }}>No ledger entries posted yet.</p>
                ) : (
                  <div style={{ display: "grid", gap: 8, fontSize: 12.5 }}>
                    {transactions.map((tx) => (
                      <div key={tx._id} style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <span style={{ color: "#cbd5e1" }}>
                          [{tx.category}] {tx.description}
                        </span>
                        <strong style={{ color: tx.type === "credit" ? "#10b981" : "#f43f5e", whiteSpace: "nowrap" }}>
                          {tx.amount} {tx.currency || "CREDITS"}
                        </strong>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="ps-card" style={{ padding: 22 }}>
                <h2 className="ps-card-title" style={{ marginBottom: 12 }}>Verified Gateway Events</h2>
                {events.length === 0 ? (
                  <p style={{ color: "#92979d", fontSize: 13, margin: 0 }}>No gateway events recorded yet.</p>
                ) : (
                  <div style={{ display: "grid", gap: 8, fontSize: 12.5 }}>
                    {events.map((evt, idx) => (
                      <div key={evt._id || idx} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <span style={{ color: "#cbd5e1" }}>{evt.eventType}</span>
                        <span className={`ps-badge ${evt.processingStatus === "processed" ? "completed" : "failed"}`}>
                          {evt.processingStatus}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </Layout>
  );
}

export default OrderDetails;
