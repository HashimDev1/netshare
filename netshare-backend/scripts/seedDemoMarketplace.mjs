import "dotenv/config";
import mongoose from "mongoose";
import MarketplaceProduct from "../models/MarketplaceProduct.js";
import { encryptVaultSecret } from "../lib/digitalVaultCrypto.js";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed demo marketplace products in production.");
  process.exit(1);
}

const MONGO_URI =
  process.env.MONGO_URI || "mongodb://127.0.0.1:27017/netshare?replicaSet=netshareLocalRs";

const DEMO_PRODUCTS = [
  {
    name: "[DEMO] Streaming Plus Monthly Pass",
    description:
      "Clearly labeled demo subscription product with isolated test account credentials for QA walkthroughs.",
    category: "subscription",
    fulfillmentType: "digital_good",
    requiredCredits: 25,
    pricePkr: 250,
    stock: 25,
    status: "active",
    isDemo: true,
    deliveryInstructions:
      "DEMO MODE ONLY: Sign in at demo-portal.netshare.test using the synthetic test credentials. Never works on external live sites.",
    digitalInventory: [
      {
        deliveryType: "account_login",
        label: "Demo Streaming Pass #1",
        loginEmail: "demo.stream.01@sandbox.netshare.test",
        loginPassword: encryptVaultSecret("DemoPass!2026#01"),
        accessUrl: "https://demo-portal.netshare.test/login",
        notes: "Synthetic demo account — isolated test vault.",
        licenseTerms: "Demo / Non-redeemable QA Credential",
        isDemo: true,
        status: "available",
      },
      {
        deliveryType: "account_login",
        label: "Demo Streaming Pass #2",
        loginEmail: "demo.stream.02@sandbox.netshare.test",
        loginPassword: encryptVaultSecret("DemoPass!2026#02"),
        accessUrl: "https://demo-portal.netshare.test/login",
        notes: "Synthetic demo account — isolated test vault.",
        licenseTerms: "Demo / Non-redeemable QA Credential",
        isDemo: true,
        status: "available",
      },
    ],
  },
  {
    name: "[DEMO] NetShare Gift Voucher Card",
    description:
      "Synthetic voucher code product in isolated demo stock for wallet-credit and Safepay sandbox verification.",
    category: "voucher",
    fulfillmentType: "digital_good",
    requiredCredits: 15,
    pricePkr: 150,
    stock: 25,
    status: "active",
    isDemo: true,
    deliveryInstructions: "DEMO ONLY: Synthetic voucher code reserved for QA testing.",
    digitalInventory: [
      {
        deliveryType: "voucher_code",
        label: "Demo Voucher #1",
        code: encryptVaultSecret("NS-DEMO-VOUCHER-1001"),
        notes: "Non-redeemable sandbox voucher.",
        licenseTerms: "Demo QA License",
        isDemo: true,
        status: "available",
      },
      {
        deliveryType: "voucher_code",
        label: "Demo Voucher #2",
        code: encryptVaultSecret("NS-DEMO-VOUCHER-1002"),
        notes: "Non-redeemable sandbox voucher.",
        licenseTerms: "Demo QA License",
        isDemo: true,
        status: "available",
      },
    ],
  },
  {
    name: "[DEMO] Developer Pro License Key",
    description:
      "Synthetic software license key product for testing masked reveal, copy, and receipt isolation.",
    category: "software",
    fulfillmentType: "digital_good",
    requiredCredits: 40,
    pricePkr: 400,
    stock: 20,
    status: "active",
    isDemo: true,
    deliveryInstructions: "DEMO ONLY: Enter synthetic license key into sandbox validator.",
    digitalInventory: [
      {
        deliveryType: "license_key",
        label: "Demo Pro Key #1",
        code: encryptVaultSecret("NS-DEMO-KEY-AAAA-BBBB-1111"),
        accessUrl: "https://demo-portal.netshare.test/activate",
        notes: "Valid in sandbox mode only.",
        licenseTerms: "Single Demo Seat",
        isDemo: true,
        status: "available",
      },
    ],
  },
];

async function run() {
  await mongoose.connect(MONGO_URI);
  let created = 0;
  let skipped = 0;
  for (const item of DEMO_PRODUCTS) {
    const existing = await MarketplaceProduct.findOne({ name: item.name, isDemo: true });
    if (existing) {
      skipped += 1;
      continue;
    }
    await MarketplaceProduct.create(item);
    created += 1;
  }
  console.log(`Demo marketplace seed complete: created=${created}, alreadyPresent=${skipped}`);
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Failed to seed demo marketplace products:", err);
  process.exit(1);
});
