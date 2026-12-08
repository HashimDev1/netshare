import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Search, ShieldCheck, AlertTriangle, KeyRound, Plus, Trash2, X, RotateCw } from "lucide-react";
import AdminLayout from "../../layouts/AdminLayout";
import AdminPagination from "./AdminPagination";
import {
  adminDeliverMarketplaceOrder,
  adminGetMarketplaceAnalytics,
  adminGetMarketplaceOrders,
  adminReconcileMarketplaceOrder,
  adminRecoverPendingMarketplaceOrders,
  adminRetryMarketplaceOrderFulfillment,
  adminUpdateMarketplaceOrderStatus,
} from "../../api/marketplaceApi";
import "./MarketplaceOrders.css";

function MarketplaceOrders() {
  const [orders, setOrders] = useState([]);
  const [analytics, setAnalytics] = useState(null);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState("");
  const [message, setMessage] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [deliverOrder, setDeliverOrder] = useState(null);
  const [deliverables, setDeliverables] = useState([]);
  const [deliverNote, setDeliverNote] = useState("");

  const [filters, setFilters] = useState({
    orderStatus: "",
    paymentStatus: "",
    mismatchOnly: "",
    search: "",
  });

  const loadOrdersAndAnalytics = useCallback(async () => {
    try {
      setLoading(true);
      const queryParams = {};
      if (filters.orderStatus) queryParams.orderStatus = filters.orderStatus;
      if (filters.paymentStatus) queryParams.paymentStatus = filters.paymentStatus;
      if (filters.mismatchOnly === "1") queryParams.mismatchOnly = "1";
      if (filters.search.trim()) queryParams.search = filters.search.trim();

      const [ordersData, analyticsData] = await Promise.all([
        adminGetMarketplaceOrders(queryParams),
        adminGetMarketplaceAnalytics().catch(() => ({ analytics: null, events: [] })),
      ]);
      setOrders(ordersData.orders || []);
      setAnalytics(analyticsData.analytics || null);
      setEvents(analyticsData.events || []);
    } catch (error) {
      setMessage(error.response?.data?.message || "Failed to load orders");
    } finally {
      setLoading(false);
    }
  }, [filters]);

  const handleFilterChange = (e) => {
    setPage(1);
    setFilters({ ...filters, [e.target.name]: e.target.value });
  };

  const pageOrders = orders.slice((page - 1) * pageSize, page * pageSize);

  const updateStatus = async (orderId, status) => {
    const fulfilmentNote =
      status === "fulfilled"
        ? window.prompt("Enter fulfilment note:", "Order fulfilled manually by admin.")
        : window.prompt("Enter note:", `Order marked as ${status}.`);

    if (fulfilmentNote === null) return;

    try {
      setUpdatingId(orderId);
      const data = await adminUpdateMarketplaceOrderStatus(orderId, {
        status,
        fulfilmentNote,
      });
      setMessage(data.message || "Order status updated");
      await loadOrdersAndAnalytics();
    } catch (error) {
      setMessage(error.response?.data?.message || "Failed to update order");
    } finally {
      setUpdatingId("");
    }
  };

  const handleReconcile = async (orderId) => {
    try {
      setUpdatingId(orderId);
      const data = await adminReconcileMarketplaceOrder(orderId);
      setMessage(
        data.verified
          ? `Safepay Reporter confirmed tracker for ${data.order?.orderNumber || orderId}.`
          : `Safepay Reporter status: ${data.state || data.order?.paymentStatus || "pending"}`
      );
      await loadOrdersAndAnalytics();
    } catch (error) {
      setMessage(error.response?.data?.message || "Safepay Reporter check failed");
    } finally {
      setUpdatingId("");
    }
  };

  const handleRetryFulfillment = async (orderId) => {
    try {
      setUpdatingId(orderId);
      const data = await adminRetryMarketplaceOrderFulfillment(orderId);
      setMessage(data.message || "Fulfillment retry completed.");
      await loadOrdersAndAnalytics();
    } catch (error) {
      setMessage(error.response?.data?.message || "Retry fulfillment failed");
    } finally {
      setUpdatingId("");
    }
  };

  const handleRecoverPendingDemoOrders = async () => {
    try {
      setUpdatingId("recover-all");
      const data = await adminRecoverPendingMarketplaceOrders();
      setMessage(data.message || "Pending order recovery finished.");
      await loadOrdersAndAnalytics();
    } catch (error) {
      setMessage(error.response?.data?.message || "Pending order recovery failed");
    } finally {
      setUpdatingId("");
    }
  };

  const openDeliverModal = (order) => {
    const items = Array.isArray(order.items) && order.items.length > 0
      ? order.items
      : [{ name: order.productName || "Digital Item", category: order.productId?.category || "voucher", quantity: 1 }];
    const rows = items.map((item, idx) => ({
      lineItemIndex: idx,
      deliveryType:
        item.category === "subscription" || item.category === "digital_tool"
          ? "account_login"
          : item.category === "software"
            ? "license_key"
            : "voucher_code",
      label: item.name || order.productName || "Digital Item",
      code: "",
      loginEmail: "",
      loginPassword: "",
      accessUrl: "",
      notes: "",
      expiryDate: "",
      licenseTerms: "",
    }));
    setDeliverOrder(order);
    setDeliverables(rows);
    setDeliverNote(order.fulfilmentNote || "Digital vouchers / logins delivered by admin.");
  };

  const handleSubmitDelivery = async (e) => {
    e.preventDefault();
    if (!deliverOrder) return;
    try {
      setUpdatingId(deliverOrder._id);
      const data = await adminDeliverMarketplaceOrder(deliverOrder._id, {
        deliverables,
        fulfilmentNote: deliverNote,
      });
      setMessage(data.message || "Digital deliverables sent to customer.");
      setDeliverOrder(null);
      await loadOrdersAndAnalytics();
    } catch (error) {
      setMessage(error.response?.data?.message || "Failed to deliver order items");
    } finally {
      setUpdatingId("");
    }
  };

  useEffect(() => {
    void Promise.resolve().then(loadOrdersAndAnalytics);
  }, [loadOrdersAndAnalytics]);

  return (
    <AdminLayout>
      <div className="admin-orders-page">
        <div className="amo-header">
          <div>
            <h2>Marketplace Orders &amp; Safepay Reconciliation</h2>
            <p>Review Safepay transactions, payment events, commissions, node reward pools, and order fulfillment.</p>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              disabled={updatingId === "recover-all"}
              onClick={handleRecoverPendingDemoOrders}
            >
              <RotateCw size={16} />
              {updatingId === "recover-all" ? "Recovering..." : "Retry Pending Fulfillment"}
            </button>
            <button
              type="button"
              onClick={() => {
                if (page === 1) void loadOrdersAndAnalytics();
                else setPage(1);
              }}
            >
              <RefreshCw size={18} />
              Refresh
            </button>
          </div>
        </div>

        {analytics && (
          <div className="amo-kpi-grid">
            <div className="amo-kpi-card">
              <span>Total Safepay Sales</span>
              <strong>Rs. {Number(analytics.totalSalesPkr || 0).toLocaleString()} PKR</strong>
              <small>{analytics.paidOrdersCount || 0} paid orders</small>
            </div>
            <div className="amo-kpi-card">
              <span>Platform Commission</span>
              <strong>Rs. {Number(analytics.totalCommissionPkr || 0).toLocaleString()} PKR</strong>
              <small>Accrued on confirmed orders</small>
            </div>
            <div className="amo-kpi-card">
              <span>Node Reward Pool / Released</span>
              <strong>Rs. {Number(analytics.totalNodePoolPkr || 0).toLocaleString()} PKR</strong>
              <small>{analytics.releasedNodeRewardCredits || 0} credits released after verified tasks</small>
            </div>
            <div className="amo-kpi-card">
              <span>Failures / Refunds / Mismatches</span>
              <strong>
                {analytics.failedPaymentsCount || 0} / {analytics.refundsAndReversalsCount || 0} / {analytics.reconciliationMismatchesCount || 0}
              </strong>
              <small>Provider: Safepay ({analytics.provider?.environment || "sandbox"})</small>
            </div>
          </div>
        )}

        <div className="amo-filters">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadOrdersAndAnalytics();
            }}
            className="amo-search-form"
          >
            <Search size={18} color="white" />
            <input
              type="text"
              name="search"
              placeholder="Search order number, tracker, client..."
              value={filters.search}
              onChange={handleFilterChange}
            />
            <button type="submit">Search</button>
          </form>

          <select name="paymentStatus" value={filters.paymentStatus} onChange={handleFilterChange}>
            <option value="">All Payment Statuses</option>
            <option value="paid">Paid</option>
            <option value="pending">Pending</option>
            <option value="processing">Processing</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
            <option value="refunded">Refunded</option>
          </select>

          <select name="orderStatus" value={filters.orderStatus} onChange={handleFilterChange}>
            <option value="">All Order Statuses</option>
            <option value="pending_payment">Pending Payment</option>
            <option value="confirmed">Confirmed</option>
            <option value="processing">Processing</option>
            <option value="completed">Completed</option>
            <option value="partially_completed">Partially Completed</option>
            <option value="cancelled">Cancelled</option>
            <option value="refunded">Refunded</option>
          </select>

          <select name="mismatchOnly" value={filters.mismatchOnly} onChange={handleFilterChange}>
            <option value="">All Reconciliation States</option>
            <option value="1">Mismatches Only</option>
          </select>
        </div>

        {message && <div className="amo-message">{message}</div>}

        {!loading && (
          <AdminPagination
            page={page}
            pageSize={pageSize}
            total={orders.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        )}

        {loading ? (
          <div className="amo-empty">Loading orders...</div>
        ) : orders.length === 0 ? (
          <div className="amo-empty">No marketplace orders found.</div>
        ) : (
          <div className="amo-table-wrap">
            <table className="amo-table">
              <thead>
                <tr>
                  <th>Order / Items</th>
                  <th>Customer</th>
                  <th>Amount</th>
                  <th>Payment / Tracker</th>
                  <th>Order Status</th>
                  <th>Actions</th>
                </tr>
              </thead>

              <tbody>
                {pageOrders.map((order) => (
                  <tr key={order._id}>
                    <td>
                      <div className="amo-product">
                        <div>
                          <strong>
                            {order.orderNumber || order._id}
                            {order.isDemoOrder && (
                              <span className="amo-status pending" style={{ marginLeft: 6 }}>DEMO</span>
                            )}
                          </strong>
                          <span className="amo-secondary">{order.productName}</span>
                          {order.reconciliationMismatch && (
                            <span className="amo-mismatch-badge">
                              <AlertTriangle size={12} /> {order.reconciliationNote || "Mismatch"}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    <td>
                      <div className="amo-user">
                        <strong>{order.userId?.name || order.customerSnapshot?.name || "Unknown"}</strong>
                        <span className="amo-secondary">{order.userId?.email || order.customerSnapshot?.email}</span>
                      </div>
                    </td>

                    <td>
                      {order.paymentProvider === "safepay" ? (
                        <div>
                          <strong>Rs. {Number(order.totalPkr || 0).toLocaleString()} PKR</strong>
                          <span className="amo-secondary">
                            Comm: {((order.platformCommissionMinor || 0) / 100).toFixed(0)} · Pool: {((order.nodeRewardPoolMinor || 0) / 100).toFixed(0)} PKR
                          </span>
                        </div>
                      ) : (
                        <span>{order.creditsSpent} credits</span>
                      )}
                    </td>

                    <td>
                      <span className={`amo-status ${order.paymentStatus || "pending"}`}>
                        {order.paymentProvider === "safepay"
                          ? `safepay · ${order.paymentStatus}`
                          : `credits · ${order.paymentStatus || "paid"}`}
                      </span>
                      {order.safepayTrackerToken && (
                        <span className="amo-secondary">{order.safepayTrackerToken}</span>
                      )}
                    </td>

                    <td>
                      <span className={`amo-status ${order.orderStatus || order.status}`}>
                        {order.orderStatus || order.status}
                      </span>
                      {order.deliveryStatus && order.deliveryStatus !== "not_applicable" && (
                        <span className="amo-secondary">
                          Delivery: {order.deliveryStatus} ({order.deliveredItems?.length || 0} item(s))
                        </span>
                      )}
                      {order.fulfilmentNote && (
                        <span className="amo-secondary">{order.fulfilmentNote}</span>
                      )}
                    </td>

                    <td>
                      <div className="amo-actions">
                        {(order.paymentStatus === "paid" || order.paymentProvider === "credits") &&
                          ["pending_delivery", "partially_delivered", "fulfillment_failed"].includes(order.deliveryStatus) &&
                          !["cancelled", "rejected", "refunded"].includes(order.orderStatus || order.status) && (
                            <button
                              type="button"
                              disabled={updatingId === order._id}
                              onClick={() => handleRetryFulfillment(order._id)}
                              title="Retry automatic inventory / demo digital fulfillment without recharging"
                            >
                              <RotateCw size={14} /> Retry Fulfillment
                            </button>
                          )}
                        {(order.paymentStatus === "paid" || order.paymentProvider === "credits") &&
                          !["cancelled", "rejected", "refunded"].includes(order.orderStatus || order.status) && (
                            <button
                              type="button"
                              disabled={updatingId === order._id}
                              onClick={() => openDeliverModal(order)}
                              title="Deliver voucher codes, account logins, or activation links"
                            >
                              <KeyRound size={14} /> Deliver Codes/Logins
                            </button>
                          )}
                        {order.paymentProvider === "safepay" && (
                          <button
                            type="button"
                            disabled={updatingId === order._id}
                            onClick={() => handleReconcile(order._id)}
                            title="Verify live payment state via Safepay Reporter API"
                          >
                            <ShieldCheck size={14} /> Verify Safepay
                          </button>
                        )}
                        {order.paymentProvider === "credits" && (
                          <>
                            <button
                              type="button"
                              disabled={updatingId === order._id || order.status !== "pending"}
                              onClick={() => updateStatus(order._id, "fulfilled")}
                            >
                              Fulfil
                            </button>
                            <button
                              type="button"
                              className="reject"
                              disabled={updatingId === order._id || order.status !== "pending"}
                              onClick={() => updateStatus(order._id, "rejected")}
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="amo-events-panel">
          <h3>Recent Safepay Payment Events</h3>
          {events.length === 0 ? (
            <p className="amo-secondary">No webhook or reporter verification events recorded yet.</p>
          ) : (
            <div className="amo-table-wrap">
              <table className="amo-table">
                <thead>
                  <tr>
                    <th>Event ID</th>
                    <th>Type</th>
                    <th>Order</th>
                    <th>Tracker</th>
                    <th>Amount</th>
                    <th>Status</th>
                    <th>Attempts</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((evt) => (
                    <tr key={evt._id}>
                      <td><code>{evt.eventId}</code></td>
                      <td>{evt.eventType}</td>
                      <td>{evt.orderId?.orderNumber || evt.orderId?._id || "Unmatched"}</td>
                      <td><code>{evt.trackerToken || "-"}</code></td>
                      <td>
                        {evt.amountMinor != null
                          ? `${(evt.amountMinor / 100).toLocaleString()} ${evt.currency || "PKR"}`
                          : "-"}
                      </td>
                      <td>
                        <span className={`amo-status ${evt.processingStatus === "processed" ? "fulfilled" : "rejected"}`}>
                          {evt.processingStatus}
                        </span>
                      </td>
                      <td>{evt.deliveryAttempts || 1}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {deliverOrder && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              background: "rgba(0,0,0,0.72)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              zIndex: 1000,
              padding: 16,
            }}
          >
            <form
              onSubmit={handleSubmitDelivery}
              style={{
                background: "#14171c",
                border: "1px solid #2a313c",
                borderRadius: 14,
                maxWidth: 760,
                width: "100%",
                maxHeight: "90vh",
                overflowY: "auto",
                padding: 22,
                display: "grid",
                gap: 14,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                  <h3 style={{ margin: 0, color: "#ffffff" }}>
                    Deliver Vouchers / Logins — {deliverOrder.orderNumber || deliverOrder._id}
                  </h3>
                  <small style={{ color: "#94a3b8" }}>
                    Customer: {deliverOrder.userId?.email || deliverOrder.customerSnapshot?.email || "Client"}
                  </small>
                </div>
                <button type="button" onClick={() => setDeliverOrder(null)} aria-label="Close delivery modal">
                  <X size={18} />
                </button>
              </div>

              {deliverables.map((row, idx) => (
                <div
                  key={idx}
                  style={{
                    border: "1px solid #262b33",
                    background: "#0e1116",
                    borderRadius: 10,
                    padding: 12,
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ color: "#ffffff", fontSize: 13 }}>Deliverable #{idx + 1}</strong>
                    {deliverables.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setDeliverables((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 size={13} /> Remove
                      </button>
                    )}
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 8 }}>
                    <select
                      value={row.deliveryType}
                      onChange={(e) =>
                        setDeliverables((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, deliveryType: e.target.value } : item))
                        )
                      }
                    >
                      <option value="voucher_code">Voucher / Gift Code</option>
                      <option value="account_login">Account Login (Email + Password)</option>
                      <option value="license_key">License Key</option>
                      <option value="access_link">Access / Activation Link</option>
                    </select>
                    <input
                      value={row.label}
                      placeholder="Item Label"
                      onChange={(e) =>
                        setDeliverables((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item))
                        )
                      }
                    />
                    <input
                      value={row.code}
                      placeholder="Voucher / License Code"
                      onChange={(e) =>
                        setDeliverables((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, code: e.target.value } : item))
                        )
                      }
                    />
                    <input
                      value={row.loginEmail}
                      placeholder="Login Email / Username"
                      onChange={(e) =>
                        setDeliverables((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, loginEmail: e.target.value } : item))
                        )
                      }
                    />
                    <input
                      value={row.loginPassword}
                      placeholder="Password / PIN"
                      onChange={(e) =>
                        setDeliverables((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, loginPassword: e.target.value } : item))
                        )
                      }
                    />
                    <input
                      type="url"
                      value={row.accessUrl}
                      placeholder="Redemption / Login URL (https://...)"
                      onChange={(e) =>
                        setDeliverables((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, accessUrl: e.target.value } : item))
                        )
                      }
                    />
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <input
                      type="date"
                      value={row.expiryDate || ""}
                      title="Optional Expiry Date"
                      onChange={(e) =>
                        setDeliverables((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, expiryDate: e.target.value } : item))
                        )
                      }
                    />
                    <input
                      value={row.licenseTerms || ""}
                      placeholder="License / plan terms (optional)"
                      onChange={(e) =>
                        setDeliverables((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, licenseTerms: e.target.value } : item))
                        )
                      }
                    />
                  </div>
                  <input
                    value={row.notes}
                    placeholder="Redemption instructions or validity note"
                    onChange={(e) =>
                      setDeliverables((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, notes: e.target.value } : item))
                      )
                    }
                  />
                </div>
              ))}

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                <button
                  type="button"
                  onClick={() =>
                    setDeliverables((prev) => [
                      ...prev,
                      {
                        lineItemIndex: prev.length,
                        deliveryType: "voucher_code",
                        label: deliverOrder.productName || "Digital Item",
                        code: "",
                        loginEmail: "",
                        loginPassword: "",
                        accessUrl: "",
                        notes: "",
                        expiryDate: "",
                        licenseTerms: "",
                      },
                    ])
                  }
                >
                  <Plus size={14} /> Add Another Row
                </button>
              </div>

              <input
                value={deliverNote}
                onChange={(e) => setDeliverNote(e.target.value)}
                placeholder="Fulfilment note for customer order history"
              />

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <button type="button" onClick={() => setDeliverOrder(null)}>Cancel</button>
                <button type="submit" disabled={updatingId === deliverOrder._id}>
                  {updatingId === deliverOrder._id ? "Sending..." : "Save & Deliver to Customer"}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}

export default MarketplaceOrders;
