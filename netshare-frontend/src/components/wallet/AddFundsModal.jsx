import { useCallback, useEffect, useState } from "react";
import { Check, Copy, X } from "lucide-react";
import {
  createTopUpQuote,
  getTopUpConfig,
  initiateSafepayTopUp,
  submitManualBankTopUp,
} from "../../api/walletApi";
import {
  buildClientFallbackQuote,
  formatCreditsValue,
  formatPkrValue,
} from "../../pages/client/walletViewHelpers";

const genIdemKey = () =>
  `topup_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

function AddFundsModal({
  open,
  onClose,
  currentBalance = 0,
  resultBasePath = "/client/wallet/topup/result",
  onManualSubmitted,
}) {
  const [config, setConfig] = useState(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [creditsInput, setCreditsInput] = useState("500");
  const [paymentMethod, setPaymentMethod] = useState("safepay");
  const [quote, setQuote] = useState(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [referenceNumber, setReferenceNumber] = useState("");
  const [proofFile, setProofFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [copiedField, setCopiedField] = useState("");
  const [idemKey, setIdemKey] = useState(genIdemKey);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    getTopUpConfig()
      .then((cfg) => {
        if (cancelled) return;
        setError("");
        setIdemKey(genIdemKey());
        setConfig(cfg);
        const firstPkg = cfg?.creditPackages?.[1]?.credits ?? cfg?.creditPackages?.[0]?.credits ?? 500;
        setCreditsInput(String(firstPkg));
        if (cfg?.methods?.safepay?.available) {
          setPaymentMethod("safepay");
        } else if (cfg?.methods?.manualBank?.available) {
          setPaymentMethod("bank_transfer");
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err?.response?.data?.message || "Could not load pricing configuration.");
      })
      .finally(() => {
        if (!cancelled) setLoadingConfig(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, onClose]);

  const refreshQuote = useCallback(async (creditsVal, methodVal) => {
    const num = Number(creditsVal);
    if (!config || !Number.isInteger(num) || num < config.minTopUpCredits || num > config.maxTopUpCredits) {
      setQuote(null);
      return;
    }
    setQuoteLoading(true);
    try {
      const res = await createTopUpQuote({ creditsRequested: num, paymentMethod: methodVal });
      setQuote(res?.quote || null);
      setError("");
    } catch (err) {
      setQuote(buildClientFallbackQuote({ creditsRequested: num, method: methodVal, config }));
      setError(err?.response?.data?.message || "");
    } finally {
      setQuoteLoading(false);
    }
  }, [config]);

  useEffect(() => {
    if (!open || !config) return undefined;
    const timer = setTimeout(() => {
      void refreshQuote(creditsInput, paymentMethod);
    }, 180);
    return () => clearTimeout(timer);
  }, [open, config, creditsInput, paymentMethod, refreshQuote]);

  if (!open) return null;

  const parsedCredits = Number(creditsInput);
  const minCredits = config?.minTopUpCredits ?? 50;
  const maxCredits = config?.maxTopUpCredits ?? 100000;
  const creditsValid = Number.isInteger(parsedCredits) && parsedCredits >= minCredits && parsedCredits <= maxCredits;
  const safepayInfo = config?.methods?.safepay || {};
  const manualInfo = config?.methods?.manualBank || {};
  const activeMethodAvailable = paymentMethod === "safepay" ? safepayInfo.available : manualInfo.available;

  const copyValue = async (label, value) => {
    try {
      await navigator.clipboard.writeText(String(value || ""));
      setCopiedField(label);
      setTimeout(() => setCopiedField(""), 1800);
    } catch {
      // Clipboard fallback skipped silently
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (!creditsValid) {
      setError(`Enter a whole credit amount between ${minCredits} and ${maxCredits}.`);
      return;
    }
    if (!activeMethodAvailable) {
      setError(
        paymentMethod === "safepay"
          ? safepayInfo.unavailableReason || "Safepay online payment is unavailable."
          : manualInfo.unavailableReason || "Manual bank transfer destination is not configured."
      );
      return;
    }

    if (paymentMethod === "safepay") {
      setSubmitting(true);
      try {
        const origin = window.location.origin;
        const quoteRef = quote?.quoteReference || null;
        const res = await initiateSafepayTopUp({
          quoteReference: quoteRef,
          creditsRequested: parsedCredits,
          expectedAmountPkr: quote?.totalPayablePkr,
          idempotencyKey: idemKey,
          successUrl: `${origin}${resultBasePath}?mode=success`,
          cancelUrl: `${origin}${resultBasePath}?mode=cancel`,
        });
        if (res?.checkoutUrl) {
          // Ensure topUp reference is always carried in URL if custom successUrl doesn't include it
          window.location.assign(res.checkoutUrl);
          return;
        }
        setError("Checkout session created without redirect URL.");
      } catch (err) {
        setError(err?.response?.data?.message || "Failed to initialize Safepay payment.");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Manual bank transfer submission
    const cleanRef = String(referenceNumber || "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_/-]{5,63}$/.test(cleanRef)) {
      setError("Enter a valid transaction reference (6–64 alphanumeric, dash, or slash characters).");
      return;
    }
    if (
      !proofFile ||
      proofFile.size > (config?.maxProofBytes || 2 * 1024 * 1024) ||
      !["image/png", "image/jpeg", "application/pdf"].includes(proofFile.type)
    ) {
      setError("Attach a PNG, JPEG, or PDF payment receipt up to 2 MB.");
      return;
    }

    setSubmitting(true);
    try {
      const proofBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
        reader.onerror = () => reject(new Error("Could not read receipt file."));
        reader.readAsDataURL(proofFile);
      });
      const res = await submitManualBankTopUp({
        creditsRequested: parsedCredits,
        quoteReference: quote?.quoteReference || null,
        expectedAmountPkr: quote?.totalPayablePkr,
        paymentMethod: "bank_transfer",
        referenceNumber: cleanRef,
        proofMime: proofFile.type,
        proofBase64,
      });
      onManualSubmitted?.(res?.request || null);
      onClose();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || "Manual top-up submission failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="ps-topup-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <section
        className="ps-card ps-topup-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-funds-title"
      >
        <div className="ps-topup-modal-header">
          <div>
            <h2 id="add-funds-title" style={{ margin: 0, fontSize: 18, color: "var(--ps-text-primary)" }}>Add Funds</h2>
            <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--ps-text-muted)" }}>
              Current balance: <strong style={{ color: "var(--ps-text-primary)" }}>{formatCreditsValue(currentBalance)} credits</strong>
            </p>
          </div>
          <button
            type="button"
            className="ps-topup-modal-close"
            aria-label="Close Add Funds dialog"
            onClick={onClose}
            disabled={submitting}
          >
            <X size={16} />
          </button>
        </div>

        {loadingConfig ? (
          <p style={{ color: "var(--ps-text-muted)", fontSize: 13 }}>Loading credit packages and payment options...</p>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: "grid", gap: 16 }}>
            {error && (
              <div className="ps-alert error" role="alert">
                <span>{error}</span>
              </div>
            )}

            {/* 1. Credit Packages */}
            <div>
              <label style={{ display: "block", marginBottom: 8, fontSize: 12.5, color: "var(--ps-text-secondary)", fontWeight: 600 }}>
                Select Credit Package
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(112px, 1fr))", gap: 8 }}>
                {(config?.creditPackages || []).map((pkg) => {
                  const selected = Number(creditsInput) === Number(pkg.credits);
                  return (
                    <button
                      key={pkg.credits}
                      type="button"
                      onClick={() => setCreditsInput(String(pkg.credits))}
                      style={{
                        padding: "10px 8px",
                        borderRadius: 10,
                        border: selected ? "1px solid var(--ps-text-primary)" : "1px solid var(--ps-border-subtle)",
                        background: selected ? "var(--ps-surface-card-hover)" : "var(--ps-surface-card)",
                        color: "var(--ps-text-primary)",
                        textAlign: "left",
                        cursor: "pointer",
                        display: "grid",
                        gap: 2,
                      }}
                    >
                      <strong style={{ fontSize: 13.5 }}>{Number(pkg.credits).toLocaleString()} cr</strong>
                      <span style={{ fontSize: 11, color: "var(--ps-text-muted)" }}>
                        {formatPkrValue(pkg.credits * (config?.conversionRatePkrPerCredit || 1))}
                      </span>
                      {Number(pkg.bonusCredits || 0) > 0 && (
                        <span style={{ fontSize: 11, color: "var(--ps-emerald)" }}>+{pkg.bonusCredits} bonus</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Custom Amount */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label style={{ display: "grid", gap: 5, fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                Custom Credits ({minCredits.toLocaleString()} – {maxCredits.toLocaleString()})
                <input
                  className="ps-input"
                  type="number"
                  min={minCredits}
                  max={maxCredits}
                  step="1"
                  value={creditsInput}
                  onChange={(e) => setCreditsInput(e.target.value)}
                  required
                />
              </label>

              <div style={{ display: "grid", gap: 5, fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                <span>Payment Method</span>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod("safepay")}
                    className={paymentMethod === "safepay" ? "ps-btn-white" : "ps-btn-dark"}
                    style={{ height: 38, justifyContent: "center", fontSize: 12 }}
                  >
                    Safepay Online
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod("bank_transfer")}
                    className={paymentMethod === "bank_transfer" ? "ps-btn-white" : "ps-btn-dark"}
                    style={{ height: 38, justifyContent: "center", fontSize: 12 }}
                  >
                    Bank Transfer
                  </button>
                </div>
              </div>
            </div>

            {/* 3. Authoritative Pricing Breakdown */}
            <div
              style={{
                padding: 14,
                borderRadius: 10,
                background: "var(--ps-surface-card)",
                border: "1px solid var(--ps-border-subtle)",
                display: "grid",
                gap: 6,
                fontSize: 12.5,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--ps-text-secondary)" }}>
                <span>Selected credits</span>
                <strong style={{ color: "var(--ps-text-primary)" }}>
                  {creditsValid ? `${parsedCredits.toLocaleString()} credits` : "—"}
                </strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--ps-text-secondary)" }}>
                <span>Conversion rate</span>
                <span>{quote?.conversionRatePkrPerCredit ?? config?.conversionRatePkrPerCredit ?? 1} PKR / credit</span>
              </div>
              {Number(quote?.bonusCredits || 0) > 0 && (
                <div style={{ display: "flex", justifyContent: "space-between", color: "var(--ps-emerald)" }}>
                  <span>Promotional bonus</span>
                  <strong>+{quote.bonusCredits} credits</strong>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--ps-text-secondary)" }}>
                <span>Applicable fees</span>
                <span>{quote ? formatPkrValue(quote.feePkr) : "PKR 0"}</span>
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  paddingTop: 8,
                  marginTop: 2,
                  borderTop: "1px solid var(--ps-border-subtle)",
                  fontSize: 13.5,
                }}
              >
                <span style={{ color: "var(--ps-text-primary)", fontWeight: 600 }}>Total payable ({quote?.currency || "PKR"})</span>
                <strong style={{ color: "var(--ps-text-primary)" }}>
                  {quoteLoading ? "Calculating..." : quote ? formatPkrValue(quote.totalPayablePkr) : "—"}
                </strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--ps-text-secondary)" }}>
                <span>Credits to receive</span>
                <strong style={{ color: "var(--ps-emerald)" }}>
                  {quote ? `${quote.totalCreditsToReceive.toLocaleString()} credits` : "—"}
                </strong>
              </div>
            </div>

            {/* 4. Payment Method Panel */}
            {paymentMethod === "safepay" ? (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  border: "1px solid var(--ps-border-subtle)",
                  background: "var(--ps-surface-card)",
                  fontSize: 12.5,
                  color: "var(--ps-text-secondary)",
                }}
              >
                {safepayInfo.available ? (
                  <span>
                    You will be redirected to Safepay ({safepayInfo.isSandbox ? "Sandbox Mode" : "Live"}) to complete your PKR payment. Credits are added only after gateway verification.
                  </span>
                ) : (
                  <span style={{ color: "var(--ps-amber)" }}>
                    {safepayInfo.unavailableReason || "Safepay checkout is currently unavailable."}
                  </span>
                )}
              </div>
            ) : !manualInfo.available ? (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  border: "1px solid var(--ps-border-subtle)",
                  background: "var(--ps-surface-card)",
                  fontSize: 12.5,
                  color: "var(--ps-amber)",
                }}
              >
                {manualInfo.unavailableReason || "Manual bank transfer is currently unavailable until an administrator configures a destination account."}
              </div>
            ) : (
              <div style={{ display: "grid", gap: 12 }}>
                <div
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    border: "1px solid var(--ps-border-subtle)",
                    background: "var(--ps-surface-card)",
                    display: "grid",
                    gap: 8,
                    fontSize: 12.5,
                  }}
                >
                  <strong style={{ color: "var(--ps-text-primary)", fontSize: 13 }}>Bank Transfer Destination</strong>
                  {[
                    ["Bank Name", manualInfo.destination.bankName],
                    ["Account Title", manualInfo.destination.accountTitle],
                    ["Account Number", manualInfo.destination.accountNumber],
                    ...(manualInfo.destination.iban ? [["IBAN", manualInfo.destination.iban]] : []),
                    ["Exact Amount Payable", quote ? formatPkrValue(quote.totalPayablePkr) : "—"],
                  ].map(([label, val]) => (
                    <div key={label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <span style={{ color: "var(--ps-text-muted)" }}>{label}</span>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--ps-text-primary)" }}>
                        <strong>{val}</strong>
                        <button
                          type="button"
                          onClick={() => copyValue(label, val)}
                          aria-label={`Copy ${label}`}
                          style={{ background: "transparent", border: 0, color: "var(--ps-text-secondary)", cursor: "pointer", padding: 2 }}
                        >
                          {copiedField === label ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                      </span>
                    </div>
                  ))}
                  {manualInfo.destination.instructions && (
                    <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--ps-text-muted)" }}>
                      Instructions: {manualInfo.destination.instructions}
                    </p>
                  )}
                </div>

                <label style={{ display: "grid", gap: 4, fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                  Bank Transaction Reference ID
                  <input
                    className="ps-input"
                    type="text"
                    required
                    minLength={6}
                    maxLength={64}
                    placeholder="e.g. TXN-9843120"
                    value={referenceNumber}
                    onChange={(e) => setReferenceNumber(e.target.value)}
                  />
                </label>

                <label style={{ display: "grid", gap: 4, fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                  Payment Receipt (PNG, JPEG, or PDF · max 2 MB)
                  <input
                    className="ps-input"
                    type="file"
                    accept="image/png,image/jpeg,application/pdf"
                    required
                    onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                  />
                </label>
              </div>
            )}

            <div className="ps-topup-modal-actions">
              <button type="button" className="ps-btn-dark" onClick={onClose} disabled={submitting}>
                Cancel
              </button>
              <button
                type="submit"
                className="ps-btn-white"
                disabled={submitting || !creditsValid || !activeMethodAvailable}
              >
                {submitting
                  ? "Processing..."
                  : paymentMethod === "safepay"
                    ? `Continue to Safepay (${quote ? formatPkrValue(quote.totalPayablePkr) : "PKR"})`
                    : "Submit Request for Verification"}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

export default AddFundsModal;
