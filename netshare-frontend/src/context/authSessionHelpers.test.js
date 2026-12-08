import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  clearPendingVerification,
  getAuthorizedHomeRoute,
  getRemainingCooldownSeconds,
  loadPendingVerification,
  savePendingVerification,
} from "./authSessionHelpers.js";

const createStorage = () => {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
};

describe("authSessionHelpers & role verification routing", () => {
  beforeEach(() => {
    globalThis.sessionStorage = createStorage();
  });

  it("maps each role to its authorized home route and defaults unknown roles to /login", () => {
    assert.equal(getAuthorizedHomeRoute("platform_client"), "/client/dashboard");
    assert.equal(getAuthorizedHomeRoute("both"), "/client/dashboard");
    assert.equal(getAuthorizedHomeRoute("node_participant"), "/node/dashboard");
    assert.equal(getAuthorizedHomeRoute("admin"), "/admin/dashboard");
    assert.equal(getAuthorizedHomeRoute("unknown"), "/login");
  });

  it("persists pending verification state across simulated browser refreshes and clears cleanly", () => {
    savePendingVerification("signup", {
      email: "user@netshare.io",
      verificationToken: "tok_123",
      cooldownSeconds: 45,
    });

    const restored = loadPendingVerification("signup");
    assert.equal(restored.email, "user@netshare.io");
    assert.equal(restored.verificationToken, "tok_123");
    assert.ok(getRemainingCooldownSeconds(restored) > 0);

    clearPendingVerification("signup");
    assert.equal(loadPendingVerification("signup"), null);
  });
});
