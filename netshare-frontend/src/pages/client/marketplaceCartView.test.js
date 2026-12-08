import test from "node:test";
import assert from "node:assert/strict";
import {
  formatDeliveryStatusLabel,
  formatDeliveryTypeLabel,
  getOrderCreditGrantTotal,
  getSafeExternalHref,
} from "./marketplaceCartView.js";

test("formats delivery types and statuses clearly for clients", () => {
  assert.equal(formatDeliveryTypeLabel("voucher_code"), "Voucher / Gift Code");
  assert.equal(formatDeliveryTypeLabel("account_login"), "Account Login");
  assert.equal(formatDeliveryTypeLabel("license_key"), "License Key");
  assert.equal(formatDeliveryTypeLabel("access_link"), "Access / Activation Link");

  assert.equal(formatDeliveryStatusLabel("delivered"), "Delivered");
  assert.equal(formatDeliveryStatusLabel("partially_delivered"), "Partially delivered");
  assert.equal(formatDeliveryStatusLabel("pending_delivery"), "Awaiting delivery");
  assert.equal(formatDeliveryStatusLabel("fulfillment_failed"), "Fulfillment failed");
  assert.equal(formatDeliveryStatusLabel("not_applicable"), "N/A");
});

test("computes total granted wallet credits only on verified paid orders", () => {
  const unpaid = {
    paymentStatus: "pending",
    items: [{ fulfillmentType: "credit_topup", creditGrant: 250, quantity: 2 }],
  };
  assert.equal(getOrderCreditGrantTotal(unpaid), 0);

  const paid = {
    paymentStatus: "paid",
    items: [
      { fulfillmentType: "credit_topup", creditGrant: 250, quantity: 2 },
      { fulfillmentType: "digital_good", creditGrant: 0, quantity: 1 },
    ],
  };
  assert.equal(getOrderCreditGrantTotal(paid), 500);
});

test("blocks unsafe javascript: or invalid external access URLs", () => {
  assert.equal(getSafeExternalHref("https://chat.openai.com/"), "https://chat.openai.com/");
  assert.equal(getSafeExternalHref("http://redeem.example.com/key"), "http://redeem.example.com/key");
  assert.equal(getSafeExternalHref("javascript:alert(1)"), "");
  assert.equal(getSafeExternalHref("not a url"), "");
});
