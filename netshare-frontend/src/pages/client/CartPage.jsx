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
import "./CartPage.css";

function getItemDetails(item) {
  const details = [];
  const cfg = item?.configSnapshot;

  if (cfg?.targetUrl) {
    details.push({ label: "Target", value: cfg.targetUrl });
  }
  if (cfg?.targetRegion) {
    details.push({ label: "Region", value: cfg.targetRegion });
  }
  if (cfg?.executionLimit !== undefined && cfg?.executionLimit !== null) {
    details.push({ label: "Executions", value: String(cfg.executionLimit) });
  }
  if (cfg?.notes) {
    details.push({ label: "Notes", value: cfg.notes });
  }
  if (item?.serviceType) {
    details.push({
      label: "Service",
      value: String(item.serviceType).replaceAll("_", " "),
    });
  }
  if (item?.variant) {
    details.push({ label: "Variant", value: String(item.variant) });
  }

  return details;
}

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
  const [deselectedIds, setDeselectedIds] = useState(() => new Set());

  const items = cart?.items || [];
  const selectedItems = items.filter((item) => !deselectedIds.has(String(item.itemId)));
  const selectedItemIds = selectedItems.map((item) => item.itemId);
  const selectedCount = selectedItems.reduce((sum, item) => sum + Number(item.quantity || 1), 0);
  const selectedSubtotalPkr = selectedItems.reduce((sum, item) => sum + Number(item.subtotalPkr || 0), 0);
  const hasSelectedUnavailable = selectedItems.some((item) => !item.available);

  const toggleItemSelection = (itemId) => {
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(String(itemId))) {
        next.delete(String(itemId));
      } else {
        next.add(String(itemId));
      }
      return next;
    });
  };
  const itemCount = Number(cart?.itemCount || 0);
  const discountPkr = Number(cart?.discountPkr || 0);
  const totalPkr = Number(cart?.totalPkr || 0);
  const currency = cart?.currency || "PKR";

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
      <div className="ps-cartx-page">
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Shopping Cart</h1>
            <p className="ps-page-subtitle">
              Review selected NetShare services and quantities in {currency} before Safepay checkout.
            </p>
          </div>
          <div className="ps-cartx-header-actions">
            <Link to={marketplacePath} className="ps-btn-dark">
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Continue Shopping</span>
            </Link>
            {items.length > 0 && (
              <button
                type="button"
                className="ps-btn-dark ps-cartx-clear-btn"
                disabled={busyId === "clear"}
                onClick={handleClear}
              >
                <Trash2 size={14} aria-hidden="true" />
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
              className="ps-btn-dark ps-cartx-retry-btn"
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
          <div className="ps-card ps-empty-state ps-cartx-empty">
            <ShoppingCart size={38} className="ps-cartx-empty-icon" aria-hidden="true" />
            <h2 className="ps-card-title">Your Cart Is Empty</h2>
            <p className="ps-desc-text ps-cartx-empty-copy">
              Browse testing services, monitoring plans, or credit packages in the marketplace to begin checkout.
            </p>
            <Link to={marketplacePath} className="ps-btn-white">
              Browse Marketplace
            </Link>
          </div>
        ) : (
          <div className="ps-cartx-grid">
            <section className="ps-card ps-cartx-items-panel" aria-label="Cart items">
              <div className="ps-cartx-items-header">
                <h2 className="ps-card-title">Cart Items</h2>
                <span className="ps-cartx-items-count">
                  {items.length} {items.length === 1 ? "item" : "items"} ({itemCount}{" "}
                  {itemCount === 1 ? "unit" : "units"})
                </span>
              </div>

              <div className="ps-cartx-items-list">
                {items.map((item) => {
                  const details = getItemDetails(item);
                  const isBusy = busyId === item.itemId || busyId === "clear";
                  const categoryLabel = item.category?.replaceAll("_", " ") || "SERVICE";

                  return (
                    <article
                      className={`ps-cartx-item-row${!item.available ? " is-unavailable" : ""}`}
                      key={item.itemId}
                    >
                      <div className="ps-cartx-item-main">
                        <div className="ps-cartx-item-meta">
                          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 12, color: "var(--ps-text-secondary)" }}>
                            <input
                              type="checkbox"
                              checked={!deselectedIds.has(String(item.itemId))}
                              onChange={() => toggleItemSelection(item.itemId)}
                            />
                            <span>Select</span>
                          </label>
                          <span className="ps-meta-label ps-cartx-category">
                            {categoryLabel}
                          </span>
                          {item.fulfillmentType === "credit_topup" && Number(item.creditGrant || 0) > 0 && (
                            <span className="ps-badge running">
                              +{item.creditGrant} credits
                            </span>
                          )}
                          {!item.available && (
                            <span className="ps-badge failed">
                              {item.unavailableReason || "Unavailable"}
                            </span>
                          )}
                        </div>

                        <h3 className="ps-cartx-item-title">{item.name}</h3>

                        {item.description && (
                          <p className="ps-cartx-item-desc" title={item.description}>
                            {item.description}
                          </p>
                        )}

                        {details.length > 0 && (
                          <div className="ps-cartx-config-list">
                            {details.map((detail) => (
                              <span className="ps-cartx-config-chip" key={`${item.itemId}-${detail.label}`}>
                                <span>{detail.label}:</span>
                                <strong>{detail.value}</strong>
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="ps-cartx-unit-price">
                          Unit price: <strong>{formatPkr(item.unitPricePkr)}</strong>
                        </div>
                      </div>

                      <div className="ps-cartx-item-actions">
                        {canAdjustQuantity(item) ? (
                          <div
                            className="ps-cartx-qty-stepper"
                            role="group"
                            aria-label={`Quantity for ${item.name}`}
                          >
                            <button
                              type="button"
                              disabled={isBusy || item.quantity <= 1}
                              onClick={() => handleQty(item, item.quantity - 1)}
                              aria-label="Decrease quantity"
                            >
                              <Minus size={13} aria-hidden="true" />
                            </button>
                            <span>{item.quantity}</span>
                            <button
                              type="button"
                              disabled={isBusy || item.quantity >= item.maxQuantity}
                              onClick={() => handleQty(item, item.quantity + 1)}
                              aria-label="Increase quantity"
                            >
                              <Plus size={13} aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <span className="ps-cartx-fixed-qty">Qty: {item.quantity || 1}</span>
                        )}

                        <div className="ps-cartx-item-subtotal">
                          <div className="ps-cartx-subtotal-value">
                            {formatPkr(item.subtotalPkr)}
                          </div>
                          <div className="ps-cartx-subtotal-label">Subtotal</div>
                        </div>

                        <button
                          type="button"
                          className="ps-btn-danger ps-cartx-remove-btn"
                          disabled={isBusy}
                          onClick={() => handleRemove(item.itemId)}
                          aria-label={`Remove ${item.name}`}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          <span>{busyId === item.itemId ? "Removing..." : "Remove"}</span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>

            <aside className="ps-card ps-cartx-summary-card" aria-label="Order summary">
              <h2 className="ps-card-title">Order Summary</h2>

              <div className="ps-cartx-summary-rows">
                <div className="ps-cartx-summary-row">
                  <span>Selected Items ({selectedCount} / {itemCount})</span>
                  <strong>{formatPkr(selectedSubtotalPkr)}</strong>
                </div>

                {discountPkr > 0 && selectedItems.length === items.length && (
                  <div className="ps-cartx-summary-row ps-cartx-summary-discount">
                    <span>Discounts</span>
                    <strong>-{formatPkr(discountPkr)}</strong>
                  </div>
                )}

                <div className="ps-cartx-summary-row">
                  <span>Currency</span>
                  <strong>{currency}</strong>
                </div>
              </div>

              <div className="ps-cartx-summary-total">
                <span>Selected Total</span>
                <span>{formatPkr(selectedItems.length === items.length ? totalPkr : selectedSubtotalPkr)}</span>
              </div>

              {hasSelectedUnavailable && (
                <div className="ps-alert error ps-cartx-summary-alert" role="status">
                  <AlertTriangle size={15} className="ps-cartx-alert-icon" aria-hidden="true" />
                  <span>Remove or uncheck unavailable items before checkout.</span>
                </div>
              )}

              <button
                type="button"
                className="ps-btn-white ps-cartx-checkout-btn"
                disabled={hasSelectedUnavailable || selectedItems.length === 0}
                onClick={() =>
                  navigate(checkoutPath, {
                    state:
                      selectedItems.length > 0 && selectedItems.length < items.length
                        ? { selectedItemIds }
                        : undefined,
                  })
                }
              >
                <span>Proceed to Checkout</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </aside>
          </div>
        )}
      </div>
    </Layout>
  );
}

export default CartPage;
