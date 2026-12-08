import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Check,
  Clock,
  Coins,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Ticket,
} from "lucide-react";
import { revealMarketplaceOrderDeliveredItem } from "../../api/marketplaceApi";
import {
  formatDeliveryStatusLabel,
  formatDeliveryTypeLabel,
  getOrderCreditGrantTotal,
  getSafeExternalHref,
} from "../../pages/client/marketplaceCartView";

function OrderDeliverablesCard({ order, isNodeExperience = false, compact = false }) {
  const [revealedItems, setRevealedItems] = useState({});
  const [revealingId, setRevealingId] = useState("");
  const [revealError, setRevealError] = useState("");
  const [copiedKey, setCopiedKey] = useState("");

  if (!order) return null;

  const deliveredItems = Array.isArray(order.deliveredItems) ? order.deliveredItems : [];
  const creditGrantTotal = getOrderCreditGrantTotal(order);
  const activatedTasks = Array.isArray(order.activatedTasks) ? order.activatedTasks : [];
  const walletPath = isNodeExperience ? "/node/wallet" : "/client/wallet";
  const deliveryStatus = order.deliveryStatus || "not_applicable";
  const isPaid = order.paymentStatus === "paid";

  const copyValue = async (key, value) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? "" : prev));
      }, 1800);
    } catch {
      // Clipboard API unavailable; silent no-op
    }
  };

  const toggleRevealItem = async (item, entryKey) => {
    if (revealedItems[entryKey]) {
      setRevealedItems((prev) => {
        const next = { ...prev };
        delete next[entryKey];
        return next;
      });
      return;
    }

    if (item.code || item.loginPassword) {
      setRevealedItems((prev) => ({ ...prev, [entryKey]: item }));
      return;
    }

    if (!order._id || !item._id) return;
    try {
      setRevealingId(entryKey);
      setRevealError("");
      const data = await revealMarketplaceOrderDeliveredItem(order._id, item._id);
      if (data?.deliveredItem) {
        setRevealedItems((prev) => ({ ...prev, [entryKey]: data.deliveredItem }));
      }
    } catch (err) {
      setRevealError(err.response?.data?.message || "Failed to reveal digital credential");
    } finally {
      setRevealingId("");
    }
  };

  const showPendingDelivery =
    isPaid && (deliveryStatus === "pending_delivery" || deliveryStatus === "partially_delivered");

  const hasAnythingToShow =
    deliveredItems.length > 0 ||
    creditGrantTotal > 0 ||
    activatedTasks.length > 0 ||
    showPendingDelivery ||
    Boolean(order.fulfilmentNote);

  if (!hasAnythingToShow) return null;

  return (
    <div
      className="ps-card"
      style={{
        padding: compact ? 18 : 22,
        textAlign: "left",
        display: "grid",
        gap: 14,
      }}
    >
      <div className="ps-card-header-clean" style={{ marginBottom: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <KeyRound size={17} style={{ color: "#10b981" }} />
          <h2 className="ps-card-title" style={{ margin: 0 }}>
            Your Digital Products
          </h2>
        </div>
        {deliveryStatus !== "not_applicable" && (
          <span
            className={`ps-badge ${
              deliveryStatus === "delivered"
                ? "completed"
                : deliveryStatus === "partially_delivered"
                  ? "processing"
                  : "pending"
            }`}
          >
            {formatDeliveryStatusLabel(deliveryStatus)}
          </span>
        )}
      </div>

      {creditGrantTotal > 0 && (
        <div
          style={{
            border: "1px solid rgba(16, 185, 129, 0.35)",
            background: "rgba(16, 185, 129, 0.08)",
            borderRadius: 10,
            padding: 12,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Coins size={18} style={{ color: "#10b981" }} />
            <div>
              <strong style={{ color: "#ffffff", fontSize: 13.5 }}>
                +{creditGrantTotal.toLocaleString()} Wallet Credits Added
              </strong>
              <div style={{ fontSize: 12, color: "#94a3b8" }}>
                Credited automatically upon verified Safepay payment.
              </div>
            </div>
          </div>
          <Link to={walletPath} className="ps-btn-dark" style={{ height: 32, padding: "0 12px", fontSize: 12 }}>
            Open Wallet
          </Link>
        </div>
      )}

      {showPendingDelivery && (
        <div
          style={{
            border: "1px solid rgba(245, 158, 11, 0.4)",
            background: "rgba(245, 158, 11, 0.08)",
            borderRadius: 10,
            padding: 12,
            display: "flex",
            alignItems: "flex-start",
            gap: 10,
          }}
        >
          <Clock size={17} style={{ color: "#f59e0b", flexShrink: 0, marginTop: 2 }} />
          <div style={{ fontSize: 13, color: "#e2e8f0" }}>
            <strong style={{ color: "#ffffff", display: "block", marginBottom: 2 }}>
              {deliveryStatus === "partially_delivered"
                ? "Remaining Vouchers / Logins Queued for Delivery"
                : "Awaiting Digital Delivery"}
            </strong>
            Your payment is confirmed, and no pre-stocked code was waiting in the vault for one or more digital items. Your voucher code(s) or subscription login credentials will appear right here as soon as admin delivers them.
          </div>
        </div>
      )}

      {revealError && (
        <div className="ps-alert error" role="alert">
          <span>{revealError}</span>
        </div>
      )}

      {deliveredItems.length > 0 && (
        <div style={{ display: "grid", gap: 12 }}>
          {deliveredItems.map((item, idx) => {
            const entryKey = item._id || `del_${idx}`;
            const revealedEntry = revealedItems[entryKey] || null;
            const isRevealed = Boolean(revealedEntry);
            const activeCode = isRevealed ? (revealedEntry.code || item.code || "") : "";
            const activePassword = isRevealed ? (revealedEntry.loginPassword || item.loginPassword || "") : "";
            const hasCode = Boolean(item.hasCode || item.code || item.codeMasked);
            const hasPassword = Boolean(item.hasPassword || item.loginPassword || item.loginPasswordMasked);
            const safeUrl = getSafeExternalHref(item.accessUrl);
            const isBusyReveal = revealingId === entryKey;

            return (
              <div
                key={entryKey}
                style={{
                  border: "1px solid var(--ps-border-subtle)",
                  background: "var(--ps-surface-card)",
                  borderRadius: 10,
                  padding: 14,
                  display: "grid",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <Ticket size={15} style={{ color: "var(--ps-emerald)" }} />
                    <strong style={{ color: "var(--ps-text-primary)", fontSize: 14 }}>
                      {item.label || item.productName}
                    </strong>
                    {(item.isDemo || order.isDemoOrder) && (
                      <span className="ps-badge pending">DEMO</span>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="ps-badge completed">
                      {formatDeliveryTypeLabel(item.deliveryType)}
                    </span>
                    {item.subscriptionReference && (
                      <span style={{ fontFamily: "monospace", fontSize: 11.5, color: "var(--ps-text-muted)" }}>
                        {item.subscriptionReference}
                      </span>
                    )}
                    {item.deliveredAt && (
                      <span style={{ fontSize: 11.5, color: "var(--ps-text-muted)" }}>
                        {new Date(item.deliveredAt).toLocaleString()}
                      </span>
                    )}
                  </div>
                </div>

                {hasCode && (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, background: "rgba(255,255,255,0.03)", padding: "8px 10px", borderRadius: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="ps-meta-label">VOUCHER / LICENSE CODE</div>
                      <code style={{ color: "var(--ps-emerald)", fontSize: 13.5, wordBreak: "break-all" }}>
                        {isRevealed ? activeCode : (item.codeMasked || "••••••••••••")}
                      </code>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="ps-btn-dark"
                        style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                        disabled={isBusyReveal}
                        onClick={() => toggleRevealItem(item, entryKey)}
                      >
                        {isRevealed ? <EyeOff size={13} /> : <Eye size={13} />}
                        <span>{isBusyReveal ? "..." : isRevealed ? "Hide" : "Reveal"}</span>
                      </button>
                      {isRevealed && activeCode && (
                        <button
                          type="button"
                          className="ps-btn-dark"
                          style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                          onClick={() => copyValue(`${entryKey}:code`, activeCode)}
                        >
                          {copiedKey === `${entryKey}:code` ? <Check size={13} /> : <Copy size={13} />}
                          <span>{copiedKey === `${entryKey}:code` ? "Copied" : "Copy"}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {item.loginEmail && (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, background: "rgba(255,255,255,0.03)", padding: "8px 10px", borderRadius: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="ps-meta-label">USERNAME / EMAIL</div>
                      <code style={{ color: "var(--ps-text-primary)", fontSize: 13, wordBreak: "break-all" }}>
                        {item.loginEmail}
                      </code>
                    </div>
                    <button
                      type="button"
                      className="ps-btn-dark"
                      style={{ height: 30, padding: "0 10px", fontSize: 12, flexShrink: 0 }}
                      onClick={() => copyValue(`${entryKey}:email`, item.loginEmail)}
                    >
                      {copiedKey === `${entryKey}:email` ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedKey === `${entryKey}:email` ? "Copied" : "Copy Username"}</span>
                    </button>
                  </div>
                )}

                {hasPassword && (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, background: "rgba(255,255,255,0.03)", padding: "8px 10px", borderRadius: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="ps-meta-label">PASSWORD</div>
                      <code style={{ color: "var(--ps-text-primary)", fontSize: 13, wordBreak: "break-all" }}>
                        {isRevealed ? activePassword : (item.loginPasswordMasked || "••••••••••••")}
                      </code>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="ps-btn-dark"
                        style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                        disabled={isBusyReveal}
                        onClick={() => toggleRevealItem(item, entryKey)}
                        aria-label={isRevealed ? "Hide password" : "Reveal password"}
                      >
                        {isRevealed ? <EyeOff size={13} /> : <Eye size={13} />}
                        <span>{isBusyReveal ? "..." : isRevealed ? "Hide" : "Reveal"}</span>
                      </button>
                      {isRevealed && activePassword && (
                        <button
                          type="button"
                          className="ps-btn-dark"
                          style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                          onClick={() => copyValue(`${entryKey}:pw`, activePassword)}
                        >
                          {copiedKey === `${entryKey}:pw` ? <Check size={13} /> : <Copy size={13} />}
                          <span>{copiedKey === `${entryKey}:pw` ? "Copied" : "Copy Password"}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {safeUrl && (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                    <span style={{ fontSize: 12.5, color: "var(--ps-text-secondary)", wordBreak: "break-all" }}>
                      {safeUrl}
                    </span>
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ps-btn-white"
                      style={{ height: 30, padding: "0 12px", fontSize: 12, flexShrink: 0 }}
                    >
                      <span>Open Access Link</span>
                      <ExternalLink size={12} />
                    </a>
                  </div>
                )}

                {item.expiryDate && (
                  <div style={{ fontSize: 12, color: "var(--ps-text-muted)" }}>
                    <strong style={{ color: "var(--ps-text-secondary)" }}>Valid Until: </strong>
                    {new Date(item.expiryDate).toLocaleDateString()}
                  </div>
                )}

                {item.licenseTerms && (
                  <div style={{ fontSize: 12, color: "var(--ps-text-muted)" }}>
                    <strong style={{ color: "var(--ps-text-secondary)" }}>License Terms: </strong>
                    {item.licenseTerms}
                  </div>
                )}

                {item.notes && (
                  <div style={{ fontSize: 12.5, color: "var(--ps-text-secondary)", lineHeight: 1.5 }}>
                    <strong style={{ color: "var(--ps-text-primary)" }}>Instructions: </strong>
                    {item.notes}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {activatedTasks.length > 0 && (
        <div style={{ display: "grid", gap: 8 }}>
          <div className="ps-meta-label">ACTIVATED TESTING TASKS</div>
          {activatedTasks.map((t, idx) => {
            const taskId = typeof t === "string" ? t : t?._id;
            const label =
              typeof t === "string"
                ? `Testing Task ${taskId}`
                : `${t.serviceType} · ${t.targetUrl} (${t.targetRegion})`;
            return (
              <div
                key={taskId || idx}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  background: "rgba(255,255,255,0.03)",
                  padding: "8px 12px",
                  borderRadius: 8,
                }}
              >
                <Link to={`/client/tasks/${taskId}`} style={{ color: "#5eead4", fontSize: 13 }}>
                  {label}
                </Link>
                {typeof t !== "string" && t?.status && (
                  <span className={`ps-badge ${t.status}`}>{t.status}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {order.fulfilmentNote && (
        <div style={{ fontSize: 12.5, color: "#94a3b8", borderTop: "1px solid var(--ps-card-border)", paddingTop: 10 }}>
          <strong style={{ color: "#cbd5e1" }}>Fulfilment Note: </strong>
          {order.fulfilmentNote}
        </div>
      )}
    </div>
  );
}

export default OrderDeliverablesCard;
