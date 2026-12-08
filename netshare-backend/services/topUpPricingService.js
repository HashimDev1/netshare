import crypto from "node:crypto";
import TopUpQuote from "../models/TopUpQuote.js";
import { getActivePricingPolicy } from "./pricingService.js";
import { fromSubunits, normalizeCredits, toSubunits } from "./creditPrecision.js";
import { fromMinorUnits, safepayProvider, toMinorUnits } from "./paymentProviders/safepayProvider.js";

const QUOTE_TTL_MS = 15 * 60 * 1000;
const ALLOWED_METHODS = new Set(["safepay", "bank_transfer", "easypaisa", "jazzcash"]);

const quoteError = (status, message, code = "TOPUP_QUOTE_ERROR") =>
  Object.assign(new Error(message), { status, code });

export const isBankDestinationConfigured = (bank = {}) =>
  Boolean(
    String(bank?.bankName || "").trim() &&
      String(bank?.accountTitle || "").trim() &&
      (String(bank?.accountNumber || "").trim() || String(bank?.iban || "").trim())
  );

export const buildTopUpPublicConfig = async () => {
  const policy = await getActivePricingPolicy();
  const cfg = policy.topUpSettings || {};
  const safepayStatus = safepayProvider.getConfigStatus();
  const bankDestination = cfg.bankDestination || {};
  const bankConfigured = isBankDestinationConfigured(bankDestination);

  const safepayAvailable = Boolean(cfg.safepayEnabled !== false && safepayStatus.configured);
  const manualAvailable = Boolean(cfg.manualTransferEnabled !== false && bankConfigured);

  return {
    currency: "PKR",
    policyVersion: policy.version,
    conversionRatePkrPerCredit: Number(cfg.pkrPerPurchasedCredit || policy.pkrPerCredit || 1),
    minTopUpCredits: Number(cfg.minTopUpCredits || 50),
    maxTopUpCredits: Number(cfg.maxTopUpCredits || 100000),
    creditPackages: (cfg.creditPackages || []).map((pkg) => ({
      credits: Number(pkg.credits),
      bonusCredits: Number(pkg.bonusCredits || 0),
      totalCreditsToReceive: normalizeCredits(Number(pkg.credits) + Number(pkg.bonusCredits || 0)),
      label: pkg.label || `${pkg.credits} Credits`,
    })),
    fees: {
      safepayPercent: Number(cfg.fees?.safepayPercent || 0),
      safepayFixedPkr: Number(cfg.fees?.safepayFixedPkr || 0),
      manualPercent: Number(cfg.fees?.manualPercent || 0),
      manualFixedPkr: Number(cfg.fees?.manualFixedPkr || 0),
    },
    methods: {
      safepay: {
        enabled: cfg.safepayEnabled !== false,
        available: safepayAvailable,
        environment: safepayStatus.environment,
        isSandbox: safepayStatus.environment !== "production",
        unavailableReason: safepayAvailable
          ? null
          : cfg.safepayEnabled === false
            ? "Online Safepay top-ups are currently disabled by administrator."
            : `Safepay ${safepayStatus.environment} integration is not configured.`,
      },
      manualBank: {
        enabled: cfg.manualTransferEnabled !== false,
        available: manualAvailable,
        configured: bankConfigured,
        destination: bankConfigured
          ? {
              bankName: bankDestination.bankName,
              accountTitle: bankDestination.accountTitle,
              accountNumber: bankDestination.accountNumber,
              iban: bankDestination.iban || "",
              branchCode: bankDestination.branchCode || "",
              instructions: bankDestination.instructions || "",
            }
          : null,
        unavailableReason: manualAvailable
          ? null
          : !bankConfigured
            ? "Manual bank transfer is currently unavailable until an administrator configures a destination bank account."
            : "Manual bank transfers are currently disabled by administrator.",
      },
    },
    acceptedProofTypes: ["image/png", "image/jpeg", "application/pdf"],
    maxProofBytes: 2 * 1024 * 1024,
  };
};

export const computeTopUpQuoteBreakdown = async ({
  creditsRequested,
  paymentMethod = "safepay",
} = {}) => {
  if (!ALLOWED_METHODS.has(paymentMethod)) {
    throw quoteError(400, "Unsupported payment method", "INVALID_PAYMENT_METHOD");
  }

  const publicCfg = await buildTopUpPublicConfig();
  const cleanCredits = Number(creditsRequested);
  const subCredits = Number.isFinite(cleanCredits) ? toSubunits(cleanCredits) : 0;

  if (
    !Number.isFinite(cleanCredits) ||
    subCredits <= 0 ||
    Math.abs(cleanCredits * 100 - subCredits) > 1e-6 ||
    !Number.isInteger(cleanCredits)
  ) {
    throw quoteError(400, "Requested credits must be a whole number", "INVALID_CREDITS_AMOUNT");
  }

  if (
    cleanCredits < publicCfg.minTopUpCredits ||
    cleanCredits > publicCfg.maxTopUpCredits
  ) {
    throw quoteError(
      400,
      `Top-up amount must be between ${publicCfg.minTopUpCredits} and ${publicCfg.maxTopUpCredits} credits`,
      "CREDITS_OUT_OF_RANGE"
    );
  }

  const matchedPkg = (publicCfg.creditPackages || []).find(
    (p) => Number(p.credits) === cleanCredits
  );
  const bonusCredits = matchedPkg ? Math.max(0, Number(matchedPkg.bonusCredits || 0)) : 0;
  const totalCreditsToReceive = fromSubunits(toSubunits(cleanCredits + bonusCredits));
  const rate = Number(publicCfg.conversionRatePkrPerCredit || 1);

  const subtotalPkrRaw = Number((cleanCredits * rate).toFixed(2));
  const subtotalMinor = toMinorUnits(subtotalPkrRaw, "PKR");
  const subtotalPkr = fromMinorUnits(subtotalMinor, "PKR");

  const isSafepay = paymentMethod === "safepay";
  const pct = isSafepay ? publicCfg.fees.safepayPercent : publicCfg.fees.manualPercent;
  const fixed = isSafepay ? publicCfg.fees.safepayFixedPkr : publicCfg.fees.manualFixedPkr;
  const feeMinor = Math.max(0, Math.round((subtotalMinor * pct) / 100) + toMinorUnits(fixed, "PKR"));
  const feePkr = fromMinorUnits(feeMinor, "PKR");

  const totalPayableMinor = subtotalMinor + feeMinor;
  const totalPayablePkr = fromMinorUnits(totalPayableMinor, "PKR");

  return {
    requestedCredits: cleanCredits,
    bonusCredits,
    totalCreditsToReceive,
    conversionRatePkrPerCredit: rate,
    subtotalPkr,
    subtotalMinor,
    feePkr,
    feeMinor,
    totalPayablePkr,
    totalPayableMinor,
    currency: "PKR",
    policyVersion: publicCfg.policyVersion,
    publicConfig: publicCfg,
  };
};

export const createAuthorizedTopUpQuote = async (userId, { creditsRequested, paymentMethod = "safepay" }) => {
  const breakdown = await computeTopUpQuoteBreakdown({ creditsRequested, paymentMethod });
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
  const quoteReference = `QT-${datePart}-${rand}`;
  const expiresAt = new Date(Date.now() + QUOTE_TTL_MS);

  const doc = await TopUpQuote.create({
    quoteReference,
    userId,
    paymentMethod,
    requestedCredits: breakdown.requestedCredits,
    bonusCredits: breakdown.bonusCredits,
    totalCreditsToReceive: breakdown.totalCreditsToReceive,
    conversionRatePkrPerCredit: breakdown.conversionRatePkrPerCredit,
    subtotalPkr: breakdown.subtotalPkr,
    subtotalMinor: breakdown.subtotalMinor,
    feePkr: breakdown.feePkr,
    feeMinor: breakdown.feeMinor,
    totalPayablePkr: breakdown.totalPayablePkr,
    totalPayableMinor: breakdown.totalPayableMinor,
    currency: "PKR",
    policyVersion: breakdown.policyVersion,
    expiresAt,
  });

  return {
    quote: {
      quoteReference: doc.quoteReference,
      paymentMethod: doc.paymentMethod,
      requestedCredits: doc.requestedCredits,
      bonusCredits: doc.bonusCredits,
      totalCreditsToReceive: doc.totalCreditsToReceive,
      conversionRatePkrPerCredit: doc.conversionRatePkrPerCredit,
      subtotalPkr: doc.subtotalPkr,
      subtotalMinor: doc.subtotalMinor,
      feePkr: doc.feePkr,
      feeMinor: doc.feeMinor,
      totalPayablePkr: doc.totalPayablePkr,
      totalPayableMinor: doc.totalPayableMinor,
      currency: doc.currency,
      policyVersion: doc.policyVersion,
      expiresAt: doc.expiresAt,
    },
    config: breakdown.publicConfig,
  };
};

export const resolveAuthorizedTopUpQuote = async (
  userId,
  { quoteReference = null, creditsRequested = null, paymentMethod = "safepay", clientExpectedPayablePkr = null } = {}
) => {
  let activeQuote = null;
  let publicConfig = null;

  if (quoteReference) {
    const quoteDoc = await TopUpQuote.findOne({ quoteReference: String(quoteReference).trim() });
    if (!quoteDoc || String(quoteDoc.userId) !== String(userId)) {
      throw quoteError(400, "Pricing quote reference not found for your account", "QUOTE_NOT_FOUND");
    }
    if (quoteDoc.expiresAt.getTime() < Date.now()) {
      throw quoteError(400, "Pricing quote has expired. Please refresh your quote.", "QUOTE_EXPIRED");
    }
    if (quoteDoc.paymentMethod !== paymentMethod) {
      throw quoteError(400, "Pricing quote payment method mismatch. Please request a fresh quote.", "QUOTE_METHOD_MISMATCH");
    }
    if (
      creditsRequested !== null &&
      creditsRequested !== undefined &&
      Number(creditsRequested) !== Number(quoteDoc.requestedCredits)
    ) {
      throw quoteError(400, "Credits requested do not match the accepted pricing quote", "QUOTE_CREDITS_MISMATCH");
    }
    publicConfig = await buildTopUpPublicConfig();
    activeQuote = quoteDoc;
  } else {
    const fresh = await createAuthorizedTopUpQuote(userId, { creditsRequested, paymentMethod });
    activeQuote = await TopUpQuote.findOne({ quoteReference: fresh.quote.quoteReference });
    publicConfig = fresh.config;
  }

  if (
    clientExpectedPayablePkr !== null &&
    clientExpectedPayablePkr !== undefined &&
    Number.isFinite(Number(clientExpectedPayablePkr)) &&
    toMinorUnits(Number(clientExpectedPayablePkr), "PKR") !== activeQuote.totalPayableMinor
  ) {
    throw quoteError(
      400,
      "Quoted payable price mismatch detected. Authoritative pricing was enforced.",
      "QUOTE_PRICE_MISMATCH"
    );
  }

  return { quoteDoc: activeQuote, publicConfig };
};
