import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ShieldCheck, CreditCard, ArrowLeft, Lock } from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import { useAuth } from "../../context/authState";
import { useCart } from "../../context/cartState";
import { checkoutMarketplaceWithSafepay } from "../../api/marketplaceApi";
import { buildCheckoutIdempotencyKey, formatPkr } from "./marketplaceCartView";
import "./Marketplace.css";

function CheckoutPage() {
  const location = useLocation();
  const { user, authLoading } = useAuth();
  const { cart, loading, error: cartError, providerStatus, refreshCart } = useCart();

  const isNodeExperience =
    location.pathname.startsWith("/node/") || user?.role === "node_participant";
  const Layout = isNodeExperience ? NodeLayout : ClientLayout;
  const cartPath = isNodeExperience ? "/node/cart" : "/client/cart";

  const [termsAccepted, setTermsAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      void refreshCart();
    }, 0);
    return () => clearTimeout(timer);
  }, [refreshCart]);

  const items = cart?.items || [];
  const canPay =
    items.length > 0 && !cart?.hasUnavailableItems && termsAccepted && !submitting;

  const handlePayNow = async (e) => {
    e.preventDefault();
    if (!canPay) return;
    try {
      setSubmitting(true);
      setError("");
      const idempotencyKey = buildCheckoutIdempotencyKey(cart);
      const data = await checkoutMarketplaceWithSafepay({
        termsAccepted: true,
        idempotencyKey,
      });

      if (!data?.checkoutUrl || typeof data.checkoutUrl !== "string") {
        throw new Error("Safepay checkout URL was not returned by backend");
      }

      window.location.assign(data.checkoutUrl);
    } catch (err) {
      setError(
        err.response?.data?.message ||
          err.message ||
          "Could not start Safepay checkout"
      );
      setSubmitting(false);
    }
  };

  return (
    <Layout pageTitle="Checkout" pageSubtitle="">
      <div className="ps-checkout-page">
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Secure Safepay Checkout</h1>
            <p className="ps-page-subtitle">
              All totals and service availability are validated server-side in PKR before redirecting to Safepay Hosted Checkout.
            </p>
          </div>
          <Link to={cartPath} className="ps-btn-dark">
            <ArrowLeft size={14} />
            <span>Back to Cart</span>
          </Link>
        </div>

        {(error || cartError) && (
          <div className="ps-alert error" role="alert">
            <span>{error || cartError}</span>
          </div>
        )}

        {providerStatus && !providerStatus.configured && (
          <div className="ps-alert error">
            <span>
              Safepay {providerStatus.environment} credentials are not configured on the backend
              {providerStatus.missingKeys?.length
                ? ` (missing: ${providerStatus.missingKeys.join(", ")})`
                : ""}. Checkout cannot process live payments until configured.
            </span>
          </div>
        )}

        {(loading || authLoading) && !cart ? (
          <div className="ps-loading-state">Validating order summary...</div>
        ) : items.length === 0 ? (
          <div className="ps-card ps-empty-market-card">
            <h3 className="ps-card-title">No Items to Check Out</h3>
            <p className="ps-desc-text" style={{ margin: "8px 0 16px" }}>
              Add marketplace services to your cart before starting checkout.
            </p>
            <Link to={isNodeExperience ? "/node/marketplace" : "/client/marketplace"} className="ps-btn-white">
              Return to Marketplace
            </Link>
          </div>
        ) : (
          <form className="ps-checkout-grid" onSubmit={handlePayNow}>
            <div className="ps-card ps-summary-card">
              <h2 className="ps-card-title">Order Summary</h2>
              <div style={{ display: "grid", gap: 12 }}>
                {items.map((item) => (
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
                      <strong style={{ color: "#ffffff" }}>
                        {item.quantity}x {item.name}
                      </strong>
                      <div style={{ fontSize: 12, color: "#92979d" }}>
                        {formatPkr(item.unitPricePkr)} each
                        {item.configSnapshot?.targetUrl
                          ? ` · ${item.configSnapshot.targetUrl} (${item.configSnapshot.targetRegion || "Any"})`
                          : ""}
                      </div>
                    </div>
                    <strong style={{ color: "#ffffff", whiteSpace: "nowrap" }}>
                      {formatPkr(item.subtotalPkr)}
                    </strong>
                  </div>
                ))}
              </div>

              <div className="ps-summary-row">
                <span>Subtotal</span>
                <strong>{formatPkr(cart?.subtotalPkr || 0)}</strong>
              </div>
              <div className="ps-summary-row">
                <span>Gateway Fee</span>
                <strong>Included</strong>
              </div>
              <div className="ps-summary-total">
                <span>Total Due (PKR)</span>
                <span>{formatPkr(cart?.totalPkr || 0)}</span>
              </div>
            </div>

            <div className="ps-card ps-summary-card">
              <h2 className="ps-card-title">Customer &amp; Payment Method</h2>
              <div style={{ fontSize: 13, color: "#cbd5e1", display: "grid", gap: 4 }}>
                <div>
                  Account: <strong style={{ color: "#ffffff" }}>{user?.name || "Client"}</strong>
                </div>
                <div>
                  Email: <strong style={{ color: "#ffffff" }}>{user?.email || ""}</strong>
                </div>
              </div>

              <div
                style={{
                  border: "1px solid rgba(6, 182, 212, 0.35)",
                  background: "rgba(6, 182, 212, 0.08)",
                  borderRadius: 10,
                  padding: 14,
                  display: "flex",
                  gap: 10,
                  alignItems: "center",
                }}
              >
                <CreditCard size={20} style={{ color: "#06b6d4", flexShrink: 0 }} />
                <div>
                  <strong style={{ color: "#ffffff", fontSize: 14 }}>
                    Safepay Express Checkout ({providerStatus?.environment || "sandbox"})
                  </strong>
                  <div style={{ fontSize: 12, color: "#cbd5e1", marginTop: 2 }}>
                    You will be redirected to Safepay to authorize payment in PKR. Final order confirmation is verified server-side via webhook and Safepay Reporter.
                  </div>
                </div>
              </div>

              <label
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  fontSize: 12.5,
                  color: "#cbd5e1",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={termsAccepted}
                  onChange={(e) => setTermsAccepted(e.target.checked)}
                />
                <span>
                  I confirm the order items, target configurations, and PKR total, and agree that node execution rewards release only after verified task completion.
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
                    ? "Connecting to Safepay..."
                    : `Pay Now · ${formatPkr(cart?.totalPkr || 0)}`}
                </span>
              </button>

              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#92979d" }}>
                <ShieldCheck size={14} style={{ color: "#10b981" }} />
                <span>Server-computed PKR pricing &amp; HMAC-verified payment status</span>
              </div>
            </div>
          </form>
        )}
      </div>
    </Layout>
  );
}

export default CheckoutPage;
