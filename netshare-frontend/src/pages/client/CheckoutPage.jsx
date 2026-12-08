import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ShieldCheck, CreditCard, ArrowLeft, Lock, Coins } from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import axiosInstance from "../../api/axiosInstance";
import { useAuth } from "../../context/authState";
import { useCart } from "../../context/cartState";
import { useSocket } from "../../context/socketState";
import {
  checkoutMarketplaceWithCredits,
  checkoutMarketplaceWithSafepay,
} from "../../api/marketplaceApi";
import { buildCheckoutIdempotencyKey, formatPkr } from "./marketplaceCartView";
import "./Marketplace.css";

function CheckoutPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, authLoading } = useAuth();
  const { socket } = useSocket();
  const { cart, loading, error: cartError, providerStatus, refreshCart } = useCart();

  const isNodeExperience =
    location.pathname.startsWith("/node/") || user?.role === "node_participant";
  const Layout = isNodeExperience ? NodeLayout : ClientLayout;
  const cartPath = isNodeExperience ? "/node/cart" : "/client/cart";
  const ordersPath = isNodeExperience ? "/node/orders" : "/client/orders";

  const directItemState = location.state?.directItem || null;
  const selectedItemIdsState = Array.isArray(location.state?.selectedItemIds)
    ? location.state.selectedItemIds
    : null;

  const [paymentMethod, setPaymentMethod] = useState("credits");
  const [walletBalance, setWalletBalance] = useState(null);
  const [loadingWallet, setLoadingWallet] = useState(true);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const fetchWalletBalance = useCallback(async () => {
    try {
      setLoadingWallet(true);
      const res = await axiosInstance.get("/wallet");
      setWalletBalance(Number(res.data?.wallet?.balance ?? 0));
    } catch {
      setWalletBalance(null);
    } finally {
      setLoadingWallet(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (!directItemState) {
        void refreshCart();
      }
      void fetchWalletBalance();
    }, 0);
    return () => clearTimeout(timer);
  }, [directItemState, refreshCart, fetchWalletBalance]);

  useEffect(() => {
    if (!socket) return undefined;
    const sync = () => void fetchWalletBalance();
    socket.on("wallet:updated", sync);
    return () => socket.off("wallet:updated", sync);
  }, [socket, fetchWalletBalance]);

  const checkoutItems = useMemo(() => {
    if (directItemState && directItemState.productId) {
      const qty = Math.max(1, Number(directItemState.quantity || 1));
      const unitPkr = Number(directItemState.unitPricePkr || directItemState.pricePkr || 0);
      const unitCredits = Number(directItemState.requiredCredits || unitPkr || 0);
      return [
        {
          itemId: `direct_${directItemState.productId}`,
          productId: directItemState.productId,
          name: directItemState.name || "Marketplace Product",
          quantity: qty,
          unitPricePkr: unitPkr,
          subtotalPkr: unitPkr * qty,
          requiredCredits: unitCredits,
          isDemo: Boolean(directItemState.isDemo),
          configSnapshot: directItemState.config || null,
          available: true,
        },
      ];
    }
    const cartItems = cart?.items || [];
    if (selectedItemIdsState && selectedItemIdsState.length > 0) {
      const selectedSet = new Set(selectedItemIdsState.map(String));
      const filtered = cartItems.filter((item) => selectedSet.has(String(item.itemId)));
      if (filtered.length > 0) return filtered;
    }
    return cartItems;
  }, [directItemState, cart?.items, selectedItemIdsState]);

  const totals = useMemo(() => {
    return checkoutItems.reduce(
      (acc, item) => {
        const qty = Math.max(1, Number(item.quantity || 1));
        const unitCredits = Number(item.requiredCredits || item.unitPricePkr || 0);
        acc.totalPkr += Number(item.subtotalPkr || 0);
        acc.totalCredits += unitCredits * qty;
        return acc;
      },
      { totalPkr: 0, totalCredits: 0 }
    );
  }, [checkoutItems]);

  const hasUnavailable = checkoutItems.some((item) => item.available === false);
  const hasEnoughCredits =
    walletBalance !== null && totals.totalCredits > 0 && walletBalance >= totals.totalCredits;
  const remainingCredits =
    walletBalance !== null ? Math.max(0, walletBalance - totals.totalCredits) : 0;

  const canPay =
    checkoutItems.length > 0 &&
    !hasUnavailable &&
    termsAccepted &&
    !submitting &&
    (paymentMethod === "safepay" || hasEnoughCredits);

  const handlePlaceOrder = async (e) => {
    e.preventDefault();
    if (!canPay) return;

    const payloadScope = directItemState
      ? {
          directItem: {
            productId: directItemState.productId,
            quantity: Math.max(1, Number(directItemState.quantity || 1)),
            config: directItemState.config || null,
          },
        }
      : selectedItemIdsState && selectedItemIdsState.length > 0
        ? { selectedItemIds: selectedItemIdsState }
        : {};

    try {
      setSubmitting(true);
      setError("");

      if (paymentMethod === "credits") {
        const creditIdemKey = directItemState
          ? `crd_direct_${directItemState.productId}_${Date.now()}`
          : `crd_${buildCheckoutIdempotencyKey({ ...cart, items: checkoutItems })}_${Date.now()}`;
        const data = await checkoutMarketplaceWithCredits({
          termsAccepted: true,
          idempotencyKey: creditIdemKey,
          ...payloadScope,
        });
        await Promise.all([refreshCart(), fetchWalletBalance()]);
        const orderId = data?.order?._id;
        if (orderId) {
          navigate(`${ordersPath}/${orderId}?confirmed=1`, { replace: true });
          return;
        }
        navigate(ordersPath, { replace: true });
        return;
      }

      const idempotencyKey = directItemState
        ? `sfp_direct_${directItemState.productId}_${Date.now()}`
        : buildCheckoutIdempotencyKey({ ...cart, items: checkoutItems });

      const data = await checkoutMarketplaceWithSafepay({
        termsAccepted: true,
        idempotencyKey,
        ...payloadScope,
      });

      if (!data?.checkoutUrl || typeof data.checkoutUrl !== "string") {
        throw new Error("Safepay checkout URL was not returned by backend");
      }

      window.location.assign(data.checkoutUrl);
    } catch (err) {
      setError(
        err.response?.data?.message ||
          err.message ||
          "Could not complete marketplace checkout"
      );
      setSubmitting(false);
    }
  };

  return (
    <Layout pageTitle="Checkout" pageSubtitle="">
      <div className="ps-checkout-page">
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">
              {directItemState ? "Direct Buy Now Checkout" : "Marketplace Checkout"}
            </h1>
            <p className="ps-page-subtitle">
              Redeem using spendable wallet credits or pay securely in PKR through Safepay Hosted Checkout.
            </p>
          </div>
          <Link to={directItemState ? (isNodeExperience ? "/node/marketplace" : "/client/marketplace") : cartPath} className="ps-btn-dark">
            <ArrowLeft size={14} />
            <span>{directItemState ? "Back to Marketplace" : "Back to Cart"}</span>
          </Link>
        </div>

        {(error || cartError) && (
          <div className="ps-alert error" role="alert">
            <span>{error || cartError}</span>
          </div>
        )}

        {paymentMethod === "safepay" && providerStatus && !providerStatus.configured && (
          <div className="ps-alert error">
            <span>
              Safepay {providerStatus.environment} credentials are not configured on the backend
              {providerStatus.missingKeys?.length
                ? ` (missing: ${providerStatus.missingKeys.join(", ")})`
                : ""}. Checkout cannot process Safepay payments until configured.
            </span>
          </div>
        )}

        {((loading || authLoading) && !directItemState && !cart) ? (
          <div className="ps-loading-state">Validating order summary...</div>
        ) : checkoutItems.length === 0 ? (
          <div className="ps-card ps-empty-market-card">
            <h3 className="ps-card-title">No Items to Check Out</h3>
            <p className="ps-desc-text" style={{ margin: "8px 0 16px" }}>
              Add marketplace services or digital products before starting checkout.
            </p>
            <Link to={isNodeExperience ? "/node/marketplace" : "/client/marketplace"} className="ps-btn-white">
              Return to Marketplace
            </Link>
          </div>
        ) : (
          <form className="ps-checkout-grid" onSubmit={handlePlaceOrder}>
            <div className="ps-card ps-summary-card">
              <h2 className="ps-card-title">Order Summary</h2>
              {directItemState && (cart?.items?.length || 0) > 0 && (
                <div style={{ fontSize: 12, color: "var(--ps-text-muted)" }}>
                  Direct Buy Now purchases only this item; your existing shopping cart items will remain saved.
                </div>
              )}
              <div style={{ display: "grid", gap: 12 }}>
                {checkoutItems.map((item) => (
                  <div
                    key={item.itemId}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 12,
                      paddingBottom: 10,
                      borderBottom: "1px solid var(--ps-card-border)",
                    }}
                  >
                    <div>
                      <strong style={{ color: "var(--ps-text-primary)" }}>
                        {item.quantity}x {item.name}
                      </strong>
                      {item.isDemo && (
                        <span className="ps-badge pending" style={{ marginLeft: 8 }}>DEMO</span>
                      )}
                      <div style={{ fontSize: 12, color: "var(--ps-text-muted)" }}>
                        {paymentMethod === "credits"
                          ? `${Number(item.requiredCredits || item.unitPricePkr || 0)} credits each`
                          : `${formatPkr(item.unitPricePkr)} each`}
                        {item.configSnapshot?.targetUrl
                          ? ` · ${item.configSnapshot.targetUrl} (${item.configSnapshot.targetRegion || "Any"})`
                          : ""}
                      </div>
                    </div>
                    <strong style={{ color: "var(--ps-text-primary)", whiteSpace: "nowrap" }}>
                      {paymentMethod === "credits"
                        ? `${Number(item.requiredCredits || item.unitPricePkr || 0) * Math.max(1, Number(item.quantity || 1))} credits`
                        : formatPkr(item.subtotalPkr)}
                    </strong>
                  </div>
                ))}
              </div>

              <div className="ps-summary-row">
                <span>Total (Wallet Credits)</span>
                <strong>{totals.totalCredits.toLocaleString()} Credits</strong>
              </div>
              <div className="ps-summary-row">
                <span>Total (Safepay PKR)</span>
                <strong>{formatPkr(totals.totalPkr)}</strong>
              </div>
              <div className="ps-summary-total">
                <span>Amount Due</span>
                <span>
                  {paymentMethod === "credits"
                    ? `${totals.totalCredits.toLocaleString()} Credits`
                    : formatPkr(totals.totalPkr)}
                </span>
              </div>
            </div>

            <div className="ps-card ps-summary-card">
              <h2 className="ps-card-title">Customer &amp; Payment Method</h2>
              <div style={{ fontSize: 13, color: "var(--ps-text-secondary)", display: "grid", gap: 4 }}>
                <div>
                  Account: <strong style={{ color: "var(--ps-text-primary)" }}>{user?.name || "Customer"}</strong>
                </div>
                <div>
                  Email: <strong style={{ color: "var(--ps-text-primary)" }}>{user?.email || ""}</strong>
                </div>
              </div>

              <div style={{ display: "grid", gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setPaymentMethod("credits")}
                  style={{
                    textAlign: "left",
                    border: `1px solid ${paymentMethod === "credits" ? "var(--ps-emerald)" : "var(--ps-border-subtle)"}`,
                    background: paymentMethod === "credits" ? "rgba(16, 185, 129, 0.08)" : "var(--ps-surface-card)",
                    borderRadius: 10,
                    padding: 14,
                    display: "flex",
                    gap: 10,
                    alignItems: "flex-start",
                    cursor: "pointer",
                  }}
                >
                  <Coins size={20} style={{ color: "var(--ps-emerald)", flexShrink: 0, marginTop: 2 }} />
                  <div style={{ flex: 1 }}>
                    <strong style={{ color: "var(--ps-text-primary)", fontSize: 14 }}>
                      Redeem with NetShare Wallet Credits
                    </strong>
                    <div style={{ fontSize: 12, color: "var(--ps-text-secondary)", marginTop: 2 }}>
                      {loadingWallet
                        ? "Checking spendable wallet balance..."
                        : walletBalance === null
                          ? "Wallet balance unavailable"
                          : `Available: ${walletBalance.toLocaleString()} credits · Required: ${totals.totalCredits.toLocaleString()} credits · After purchase: ${remainingCredits.toLocaleString()} credits`}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentMethod("safepay")}
                  style={{
                    textAlign: "left",
                    border: `1px solid ${paymentMethod === "safepay" ? "var(--ps-cyan)" : "var(--ps-border-subtle)"}`,
                    background: paymentMethod === "safepay" ? "rgba(6, 182, 212, 0.08)" : "var(--ps-surface-card)",
                    borderRadius: 10,
                    padding: 14,
                    display: "flex",
                    gap: 10,
                    alignItems: "flex-start",
                    cursor: "pointer",
                  }}
                >
                  <CreditCard size={20} style={{ color: "var(--ps-cyan)", flexShrink: 0, marginTop: 2 }} />
                  <div style={{ flex: 1 }}>
                    <strong style={{ color: "var(--ps-text-primary)", fontSize: 14 }}>
                      Safepay Hosted Checkout ({providerStatus?.environment || "sandbox"})
                    </strong>
                    <div style={{ fontSize: 12, color: "var(--ps-text-secondary)", marginTop: 2 }}>
                      Pay securely in PKR via card or local payment rails. Verified via webhook and Safepay Reporter.
                    </div>
                  </div>
                </button>
              </div>

              {paymentMethod === "credits" && !loadingWallet && !hasEnoughCredits && (
                <div className="ps-alert error" role="status">
                  <span>
                    Insufficient wallet credits ({walletBalance ?? 0} available, {totals.totalCredits} required). Top up credits or switch to Safepay PKR checkout.
                  </span>
                </div>
              )}

              <label
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  fontSize: 12.5,
                  color: "var(--ps-text-secondary)",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={termsAccepted}
                  onChange={(e) => setTermsAccepted(e.target.checked)}
                />
                <span>
                  {paymentMethod === "credits"
                    ? `I confirm deducting ${totals.totalCredits.toLocaleString()} credits from my NetShare wallet for this purchase.`
                    : "I confirm the order items, target configurations, and PKR total, and agree to Safepay Hosted Checkout terms."}
                </span>
              </label>

              <button
                type="submit"
                className="ps-btn-white"
                style={{ width: "100%", height: 46 }}
                disabled={!canPay}
              >
                <Lock size={15} />
                <span>
                  {submitting
                    ? paymentMethod === "credits"
                      ? "Processing Redemption..."
                      : "Connecting to Safepay..."
                    : paymentMethod === "credits"
                      ? `Confirm & Redeem · ${totals.totalCredits.toLocaleString()} Credits`
                      : `Pay Now · ${formatPkr(totals.totalPkr)}`}
                </span>
              </button>

              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--ps-text-muted)" }}>
                <ShieldCheck size={14} style={{ color: "var(--ps-emerald)" }} />
                <span>Authoritative server-side pricing, atomic ledger &amp; encrypted digital vault delivery</span>
              </div>
            </div>
          </form>
        )}
      </div>
    </Layout>
  );
}

export default CheckoutPage;
