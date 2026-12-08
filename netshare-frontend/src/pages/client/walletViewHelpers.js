export const formatCreditsValue = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return "0";
  const rounded = Math.round(num * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
};

export const formatPkrValue = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return "PKR 0";
  const rounded = Math.round(num * 100) / 100;
  return `PKR ${rounded.toLocaleString(undefined, { minimumFractionDigits: Number.isInteger(rounded) ? 0 : 2, maximumFractionDigits: 2 })}`;
};

export const formatTopUpStatusLabel = (status) => {
  switch (status) {
    case "pending_payment":
      return "Pending payment";
    case "pending":
    case "pending_verification":
      return "Pending verification";
    case "processing":
      return "Processing";
    case "approved":
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "rejected":
      return "Rejected";
    case "refunded":
      return "Refunded";
    default:
      return String(status || "Pending").replace(/_/g, " ");
  }
};

export const formatTransactionCategoryLabel = (tx = {}) => {
  const cat = String(tx.category || "").toLowerCase();
  const provider = String(tx.metadata?.paymentProvider || tx.provider || "").toLowerCase();
  const desc = String(tx.description || "");

  if (cat === "topup") {
    if (provider === "safepay" || /safepay/i.test(desc)) return "Credit purchase — Safepay";
    return "Credit purchase — Bank transfer";
  }
  if (cat === "promotional_bonus") return "Promotional credit bonus";
  if (cat === "task_charge") return "Task execution debit";
  if (cat === "node_reward" || cat === "reconciliation_adjustment") return "Node execution reward";
  if (cat === "marketplace_order") return "Marketplace redemption";
  if (cat === "refund" || (tx.type === "credit" && /refund/i.test(desc))) return "Refund";
  if (cat === "withdrawal") return "Withdrawal";
  return tx.type === "credit" ? "Credit entry" : "Debit entry";
};

export const buildClientFallbackQuote = ({ creditsRequested, method, config }) => {
  const num = Number(creditsRequested);
  if (!config || !Number.isInteger(num) || num < 1) return null;
  const matchedPkg = (config.creditPackages || []).find((p) => Number(p.credits) === num);
  const bonusCredits = matchedPkg ? Number(matchedPkg.bonusCredits || 0) : 0;
  const rate = Number(config.conversionRatePkrPerCredit || 1);
  const subtotalPkr = Number((num * rate).toFixed(2));
  const isSafepay = method === "safepay";
  const pct = isSafepay ? Number(config.fees?.safepayPercent || 0) : Number(config.fees?.manualPercent || 0);
  const fixed = isSafepay ? Number(config.fees?.safepayFixedPkr || 0) : Number(config.fees?.manualFixedPkr || 0);
  const feePkr = Number(((subtotalPkr * pct) / 100 + fixed).toFixed(2));
  const totalPayablePkr = Number((subtotalPkr + feePkr).toFixed(2));
  return {
    requestedCredits: num,
    bonusCredits,
    totalCreditsToReceive: num + bonusCredits,
    conversionRatePkrPerCredit: rate,
    subtotalPkr,
    feePkr,
    totalPayablePkr,
    currency: config.currency || "PKR",
    policyVersion: config.policyVersion,
  };
};
