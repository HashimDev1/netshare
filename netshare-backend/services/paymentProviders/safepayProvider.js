import crypto from "node:crypto";
import Safepay from "@sfpy/node-core";
import { getSafepayConfig } from "../../config/env.js";

const CURRENCY_EXPONENTS = Object.freeze({
  PKR: 2,
  USD: 2,
  GBP: 2,
  EUR: 2,
  CAD: 2,
  AED: 2,
  SAR: 2,
  JPY: 0,
  KWD: 3,
  BHD: 3,
});

export const getCurrencyExponent = (currency = "PKR") => {
  const code = String(currency || "").trim().toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(CURRENCY_EXPONENTS, code)) {
    throw Object.assign(new Error(`Unsupported currency: ${code || "unknown"}`), {
      status: 400,
    });
  }
  return CURRENCY_EXPONENTS[code];
};

/**
 * Converts a decimal/major currency amount to integer minor units (e.g., PKR -> paisas).
 */
export const toMinorUnits = (majorAmount, currency = "PKR") => {
  const numeric = Number(majorAmount);
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw Object.assign(new Error("Amount must be a non-negative finite number"), {
      status: 400,
    });
  }
  const exponent = getCurrencyExponent(currency);
  const scale = 10 ** exponent;
  const minor = Math.round(numeric * scale);
  if (!Number.isSafeInteger(minor)) {
    throw Object.assign(new Error("Amount exceeds safe integer precision"), {
      status: 400,
    });
  }
  return minor;
};

export const fromMinorUnits = (minorAmount, currency = "PKR") => {
  const numeric = Number(minorAmount);
  if (!Number.isSafeInteger(numeric)) {
    throw Object.assign(new Error("Minor amount must be a safe integer"), {
      status: 400,
    });
  }
  const exponent = getCurrencyExponent(currency);
  const scale = 10 ** exponent;
  return Number((numeric / scale).toFixed(exponent));
};

let testClientFactory = null;

export const setSafepayClientFactoryForTest = (factory) => {
  const isTest = process.env.NODE_ENV === "test" || process.env.VITEST === "true";
  if (!isTest) {
    throw new Error("Safepay test client override is only permitted in tests");
  }
  testClientFactory = typeof factory === "function" ? factory : null;
};

const createSdkClient = (cfg) => {
  if (!cfg.configured) {
    const err = new Error(
      `Safepay ${cfg.environment} integration is not configured (missing: ${cfg.missing.join(", ")})`
    );
    err.status = 503;
    throw err;
  }
  if (testClientFactory) {
    return testClientFactory(cfg);
  }
  return new Safepay(cfg.secretKey, {
    authType: "secret",
    host: cfg.host,
  });
};

const computeHmacHex = (algorithm, keyInput, payloadBuffer) =>
  crypto.createHmac(algorithm, keyInput).update(payloadBuffer).digest("hex");

const timingSafeHexEqual = (expectedHex, receivedHex) => {
  if (typeof expectedHex !== "string" || typeof receivedHex !== "string") return false;
  const a = Buffer.from(expectedHex.toLowerCase(), "utf8");
  const b = Buffer.from(receivedHex.toLowerCase(), "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

export const safepayProvider = {
  name: "safepay",

  getConfigStatus() {
    const cfg = getSafepayConfig();
    return {
      provider: "safepay",
      environment: cfg.environment,
      host: cfg.host,
      configured: cfg.configured,
      webhookConfigured: cfg.webhookConfigured,
      missingKeys: cfg.missing,
    };
  },

  async createPassportToken() {
    const cfg = getSafepayConfig();
    const client = createSdkClient(cfg);
    const passportRes = client.client?.passport?.create
      ? await client.client.passport.create()
      : await client.auth?.passport?.create?.();

    const tbt =
      typeof passportRes?.data === "string"
        ? passportRes.data
        : passportRes?.data?.token || passportRes?.token || null;

    if (!tbt || typeof tbt !== "string") {
      const err = new Error("Safepay did not return a client authentication token");
      err.status = 502;
      throw err;
    }

    return tbt;
  },

  async createPaymentSession({
    amountMinor,
    currency = "PKR",
    customerToken = null,
  }) {
    const cfg = getSafepayConfig();
    const client = createSdkClient(cfg);

    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      throw Object.assign(new Error("Checkout amount must be a positive integer"), { status: 400 });
    }

    const setupPayload = {
      merchant_api_key: cfg.apiKey,
      intent: "CYBERSOURCE",
      mode: "payment",
      currency: String(currency).toUpperCase(),
      amount: amountMinor,
      include_fees: false,
      ...(customerToken ? { user: customerToken } : {}),
    };

    const sessionRes = await client.payments.session.setup(setupPayload);
    const trackerToken =
      sessionRes?.data?.tracker?.token ||
      sessionRes?.tracker?.token ||
      sessionRes?.data?.token ||
      null;

    if (!trackerToken || typeof trackerToken !== "string") {
      const err = new Error("Safepay did not return a payment tracker token");
      err.status = 502;
      throw err;
    }

    const tbt = await this.createPassportToken();

    return {
      environment: cfg.environment,
      trackerToken,
      tbt,
      trackerState: sessionRes?.data?.tracker?.state || "TRACKER_STARTED",
    };
  },

  createCheckoutUrl({ trackerToken, tbt, orderNumber, successUrl, cancelUrl }) {
    const cfg = getSafepayConfig();
    const client = createSdkClient(cfg);

    const redirectUrl = successUrl || `${cfg.successUrl}?order=${encodeURIComponent(orderNumber)}`;
    const cancelTarget = cancelUrl || `${cfg.cancelUrl}?order=${encodeURIComponent(orderNumber)}`;

    const params = {
      env: cfg.environment,
      environment: cfg.environment,
      tbt,
      tracker: trackerToken,
      source: "hosted",
      order_id: orderNumber,
      redirect_url: redirectUrl,
      cancel_url: cancelTarget,
    };

    if (client.checkout?.createCheckoutUrl) {
      return client.checkout.createCheckoutUrl({
        env: cfg.environment,
        tbt,
        tracker: trackerToken,
        source: "hosted",
        order_id: orderNumber,
        redirect_url: redirectUrl,
        cancel_url: cancelTarget,
      });
    }
    if (client.checkouts?.payment?.create) {
      return client.checkouts.payment.create(params);
    }
    throw Object.assign(new Error("Safepay checkout URL builder unavailable"), { status: 500 });
  },

  async fetchPaymentStatus(trackerToken) {
    if (!trackerToken || typeof trackerToken !== "string") {
      throw Object.assign(new Error("Tracker token is required"), { status: 400 });
    }
    const cfg = getSafepayConfig();
    const client = createSdkClient(cfg);
    const report = await client.reporter.payments.fetch(trackerToken);
    const tracker = report?.data?.tracker || report?.tracker || report?.data || {};
    const quoteAmount = tracker?.purchase_totals?.quote_amount || {};
    const baseAmount = tracker?.purchase_totals?.base_amount || {};

    return {
      trackerToken: tracker?.token || trackerToken,
      state: tracker?.state || null,
      currency: quoteAmount?.currency || baseAmount?.currency || null,
      amountMinor:
        quoteAmount?.amount !== undefined && quoteAmount?.amount !== null
          ? Number(quoteAmount.amount)
          : baseAmount?.amount !== undefined && baseAmount?.amount !== null
            ? Number(baseAmount.amount)
            : null,
      raw: report,
    };
  },

  verifyWebhookEvent({ rawBody, headers = {}, webhookSecretOverride = null }) {
    const cfg = getSafepayConfig();
    const webhookSecret = webhookSecretOverride || cfg.webhookSecret;
    if (!webhookSecret) {
      throw Object.assign(new Error("Safepay webhook secret is not configured"), { status: 503 });
    }

    const rawBuffer = Buffer.isBuffer(rawBody)
      ? rawBody
      : typeof rawBody === "string"
        ? Buffer.from(rawBody, "utf8")
        : null;

    if (!rawBuffer || rawBuffer.length === 0) {
      throw Object.assign(new Error("Missing raw webhook payload"), { status: 400 });
    }

    const signatureHeader = String(
      headers["x-sfpy-signature"] || headers["X-SFPY-SIGNATURE"] || ""
    ).trim();

    if (!signatureHeader) {
      throw Object.assign(new Error("Missing X-SFPY-SIGNATURE header"), { status: 401 });
    }

    // If a test/runtime SDK exposes webhooks.constructEvent, prefer verifying with it first.
    if (testClientFactory) {
      const maybeClient = testClientFactory(cfg);
      if (typeof maybeClient?.webhooks?.constructEvent === "function") {
        const event = maybeClient.webhooks.constructEvent(rawBuffer, signatureHeader, webhookSecret);
        return { valid: true, event };
      }
    }

    const timestampHeader = String(
      headers["x-sfpy-timestamp"] || headers["X-SFPY-TIMESTAMP"] || ""
    ).trim();

    let signatureMatched = false;

    if (signatureHeader.includes("=")) {
      const [algoRaw, sigHex] = signatureHeader.split("=", 2);
      const algo = algoRaw === "sha256" || algoRaw === "sha512" ? algoRaw : null;
      if (algo && sigHex) {
        const signedPayload = timestampHeader
          ? Buffer.concat([Buffer.from(`${timestampHeader}.`, "utf8"), rawBuffer])
          : rawBuffer;
        const utf8Hash = computeHmacHex(algo, Buffer.from(webhookSecret, "utf8"), signedPayload);
        const b64Hash = computeHmacHex(algo, Buffer.from(webhookSecret, "base64"), signedPayload);
        signatureMatched =
          timingSafeHexEqual(utf8Hash, sigHex) || timingSafeHexEqual(b64Hash, sigHex);
      }
    } else {
      // Official Safepay Express Checkout docs: SHA-512 HMAC over raw payload bytes
      const sha512Raw = computeHmacHex("sha512", webhookSecret, rawBuffer);
      const sha256Raw = computeHmacHex("sha256", webhookSecret, rawBuffer);
      signatureMatched =
        timingSafeHexEqual(sha512Raw, signatureHeader) ||
        timingSafeHexEqual(sha256Raw, signatureHeader);
      if (!signatureMatched && timestampHeader) {
        const tsPayload = Buffer.concat([Buffer.from(`${timestampHeader}.`, "utf8"), rawBuffer]);
        const tsSha512 = computeHmacHex("sha512", webhookSecret, tsPayload);
        const tsSha256 = computeHmacHex("sha256", webhookSecret, tsPayload);
        signatureMatched =
          timingSafeHexEqual(tsSha512, signatureHeader) ||
          timingSafeHexEqual(tsSha256, signatureHeader);
      }
    }

    if (!signatureMatched) {
      throw Object.assign(new Error("Invalid X-SFPY-SIGNATURE"), { status: 401 });
    }

    let event;
    try {
      event = JSON.parse(rawBuffer.toString("utf8"));
    } catch {
      throw Object.assign(new Error("Invalid webhook JSON payload"), { status: 400 });
    }

    if (!event || typeof event !== "object" || !event.type) {
      throw Object.assign(new Error("Malformed Safepay webhook payload"), { status: 400 });
    }

    return { valid: true, event };
  },
};

export default safepayProvider;
