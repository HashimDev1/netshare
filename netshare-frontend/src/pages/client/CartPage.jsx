import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  ShoppingCart,
  Trash2,
  Plus,
  Minus,
  ArrowRight,
  ArrowLeft,
  AlertTriangle,
} from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import { useAuth } from "../../context/authState";
import { useCart } from "../../context/cartState";
import { canAdjustQuantity, formatPkr } from "./marketplaceCartView";
import "./Marketplace.css";

function CartPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { cart, loading, error, updateQuantity, removeItem, clearAll, refreshCart } = useCart();

  const isNodeExperience =
    location.pathname.startsWith("/node/") || user?.role === "node_participant";
  const Layout = isNodeExperience ? NodeLayout : ClientLayout;
  const marketplacePath = isNodeExperience ? "/node/marketplace" : "/client/marketplace";
  const checkoutPath = isNodeExperience ? "/node/checkout" : "/client/checkout";

  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");

  const items = cart?.items || [];

  const handleQty = async (item, nextQty) => {
    try {
      setBusyId(item.itemId);
      setActionError("");
      await updateQuantity(item.itemId, nextQty);
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not update item quantity");
    } finally {
      setBusyId("");
    }
  };

  const handleRemove = async (itemId) => {
    try {
      setBusyId(itemId);
      setActionError("");
      await removeItem(itemId);
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not remove cart item");
    } finally {
      setBusyId("");
    }
  };

  const handleClear = async () => {
    try {
      setBusyId("clear");
      setActionError("");
      await clearAll();
    } catch (err) {
      setActionError(err.response?.data?.message || "Could not clear cart");
    } finally {
      setBusyId("");
    }
  };

  return (
    <Layout pageTitle="Shopping Cart" pageSubtitle="">
      <div className="ps-cart-page">
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Shopping Cart</h1>
            <p className="ps-page-subtitle">
              Review selected NetShare services and quantities in PKR before Safepay checkout.
            </p>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Link to={marketplacePath} className="ps-btn-dark">
              <ArrowLeft size={14} />
              <span>Continue Shopping</span>
            </Link>
            {items.length > 0 && (
              <button
                type="button"
                className="ps-btn-dark"
                disabled={busyId === "clear"}
                onClick={handleClear}
              >
                <Trash2 size={14} />
                <span>{busyId === "clear" ? "Clearing..." : "Clear Cart"}</span>
              </button>
            )}
          </div>
        </div>

        {(error || actionError) && (
          <div className="ps-alert error" role="alert">
            <span>{actionError || error}</span>
            <button
              type="button"
              className="ps-btn-dark"
              style={{ height: 30, padding: "0 12px" }}
              onClick={() => {
                setActionError("");
                void refreshCart();
              }}
            >
              Retry
            </button>
          </div>
        )}

        {loading && !cart ? (
          <div className="ps-loading-state">Restoring your shopping cart...</div>
        ) : items.length === 0 ? (
          <div className="ps-card ps-empty-market-card">
            <ShoppingCart size={40} style={{ color: "#06b6d4", marginBottom: 12 }} />
            <h3 className="ps-card-title">Your Cart Is Empty</h3>
            <p className="ps-desc-text" style={{ maxWidth: 420, margin: "8px auto 18px" }}>
              Browse testing services, monitoring plans, or credit packages in the marketplace to begin checkout.
            </p>
            <Link to={marketplacePath} className="ps-btn-white">
              Browse Marketplace
            </Link>
          </div>
        ) : (
          <div className="ps-cart-grid">
            <div className="ps-cart-items-list">
              {items.map((item) => (
                <div className="ps-card ps-cart-item-card" key={item.itemId}>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span className="ps-meta-label">
                        {item.category?.replaceAll("_", " ") || "SERVICE"}
                      </span>
                      {!item.available && (
                        <span className="ps-badge failed">
                          {item.unavailableReason || "Unavailable"}
                        </span>
                      )}
                    </div>

                    <h3 className="ps-card-title" style={{ marginTop: 6 }}>
                      {item.name}
                    </h3>
                    <p className="ps-desc-text" style={{ margin: "6px 0 8px" }}>
                      {item.description}
                    </p>

                    {item.configSnapshot && (
                      <div
                        style={{
                          fontSize: 12,
                          color: "#94a3b8",
                          background: "rgba(255,255,255,0.03)",
                          border: "1px solid var(--ps-card-border)",
                          borderRadius: 8,
                          padding: "8px 10px",
                          marginTop: 6,
                        }}
                      >
                        {item.configSnapshot.targetUrl && (
                          <div>Target: {item.configSnapshot.targetUrl}</div>
                        )}
                        {item.configSnapshot.targetRegion && (
                          <div>Region: {item.configSnapshot.targetRegion}</div>
                        )}
                        {item.configSnapshot.executionLimit && (
                          <div>Executions: {item.configSnapshot.executionLimit}</div>
                        )}
                      </div>
                    )}

                    <div style={{ marginTop: 10, fontSize: 13, color: "#cbd5e1" }}>
                      Unit price: <strong>{formatPkr(item.unitPricePkr)}</strong>
                    </div>
                  </div>

                  <div className="ps-cart-item-controls">
                    {canAdjustQuantity(item) ? (
                      <div className="ps-qty-stepper" aria-label={`Quantity for ${item.name}`}>
                        <button
                          type="button"
                          disabled={busyId === item.itemId || item.quantity <= 1}
                          onClick={() => handleQty(item, item.quantity - 1)}
                          aria-label="Decrease quantity"
                        >
                          <Minus size={13} />
                        </button>
                        <span>{item.quantity}</span>
                        <button
                          type="button"
                          disabled={busyId === item.itemId || item.quantity >= item.maxQuantity}
                          onClick={() => handleQty(item, item.quantity + 1)}
                          aria-label="Increase quantity"
                        >
                          <Plus size={13} />
                        </button>
                      </div>
                    ) : (
                      <span className="ps-stock-tag">Qty: 1</span>
                    )}

                    <div style={{ minWidth: 110, textAlign: "right" }}>
                      <div style={{ fontSize: 15, fontWeight: 700, color: "#ffffff" }}>
                        {formatPkr(item.subtotalPkr)}
                      </div>
                      <div style={{ fontSize: 11, color: "#92979d" }}>Subtotal</div>
                    </div>

                    <button
                      type="button"
                      className="ps-btn-dark"
                      style={{ height: 34, padding: "0 10px", color: "#fb7185" }}
                      disabled={busyId === item.itemId}
                      onClick={() => handleRemove(item.itemId)}
                      aria-label={`Remove ${item.name}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="ps-card ps-summary-card">
              <h2 className="ps-card-title">Order Summary</h2>
              <div className="ps-summary-row">
                <span>Items ({cart?.itemCount || 0})</span>
                <strong>{formatPkr(cart?.subtotalPkr || 0)}</strong>
              </div>
              <div className="ps-summary-row">
                <span>Discounts</span>
                <strong>{formatPkr(cart?.discountPkr || 0)}</strong>
              </div>
              <div className="ps-summary-row">
                <span>Currency</span>
                <strong>PKR</strong>
              </div>
              <div className="ps-summary-total">
                <span>Total</span>
                <span>{formatPkr(cart?.totalPkr || 0)}</span>
              </div>

              {cart?.hasUnavailableItems && (
                <div className="ps-alert error" style={{ fontSize: 12 }}>
                  <AlertTriangle size={15} />
                  <span>Remove or adjust unavailable items before checkout.</span>
                </div>
              )}

              <button
                type="button"
                className="ps-btn-white"
                style={{ width: "100%", height: 44 }}
                disabled={cart?.hasUnavailableItems || items.length === 0}
                onClick={() => navigate(checkoutPath)}
              >
                <span>Proceed to Checkout</span>
                <ArrowRight size={15} />
              </button>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}

export default CartPage;
