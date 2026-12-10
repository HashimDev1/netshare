import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readRel = (rel) => fs.readFileSync(path.join(FRONTEND_ROOT, rel), "utf8");

describe("Responsive & mobile layout regression invariants", () => {
  it("enables viewport-fit=cover and mobile 44px touch target rules", () => {
    const html = readRel("index.html");
    const indexCss = readRel("src/index.css");
    assert.match(html, /viewport-fit=cover/);
    assert.match(indexCss, /@media\s*\(max-width:\s*768px\)/);
    assert.match(indexCss, /min-height:\s*44px/);
  });

  it("prevents node, admin, and client topbar hamburger buttons from collapsing on narrow screens", () => {
    const nodeCss = readRel("src/layouts/NodeLayout.css");
    const adminCss = readRel("src/layouts/AdminLayout.css");
    const clientCss = readRel("src/layouts/ClientLayout.css");

    assert.match(nodeCss, /\.node-hamburger-btn[\s\S]*?flex:\s*0\s+0\s+auto[\s\S]*?min-width:\s*44px/);
    assert.match(nodeCss, /\.node-topbar-left\s+h2[\s\S]*?text-overflow:\s*ellipsis/);
    assert.match(adminCss, /\.admin-hamburger-btn[\s\S]*?flex:\s*0\s+0\s+auto[\s\S]*?min-width:\s*44px/);
    assert.match(adminCss, /\.admin-topbar\s+h2[\s\S]*?text-overflow:\s*ellipsis/);
    assert.match(clientCss, /\.client-hamburger-btn[\s\S]*?flex-shrink:\s*0[\s\S]*?min-width:\s*44px/);
  });

  it("keeps the AI Agent mobile sidebar collapsible as an overlay drawer with safe-area composer", () => {
    const agentJsx = readRel("src/pages/client/UniversalAgentWorkspace.jsx");
    const intelCss = readRel("src/pages/client/IntelligenceWorkspace.css");

    assert.match(agentJsx, /window\.innerWidth\s*>\s*900/);
    assert.match(agentJsx, /ns-universal-backdrop/);
    assert.match(intelCss, /@media\s*\(max-width:\s*900px\)[\s\S]*?\.ns-universal-sidebar[\s\S]*?position:\s*fixed/);
    assert.match(intelCss, /env\(safe-area-inset-bottom/);
  });

  it("ensures node evidence tables scroll horizontally and admin pages define mobile media rules", () => {
    const evCss = readRel("src/pages/client/ResultEvidence.css");
    const paymentsCss = readRel("src/pages/admin/Payments.css");
    const ordersCss = readRel("src/pages/admin/MarketplaceOrders.css");
    const opsCss = readRel("src/pages/common/Operations.css");
    const adminDataCss = readRel("src/pages/admin/AdminDataPage.css");

    assert.match(evCss, /\.ev-table\s*\{\s*min-width:\s*620px/);
    assert.match(paymentsCss, /@media\s*\(max-width:\s*768px\)/);
    assert.match(ordersCss, /@media\s*\(max-width:\s*768px\)/);
    assert.match(opsCss, /@media\s*\(max-width:\s*650px\)/);
    assert.match(adminDataCss, /flex-direction:\s*column/);
  });
});
