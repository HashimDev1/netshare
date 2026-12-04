import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { formatVerifiedNodeRegion } from "../src/utils/nodeCountry.js";

let server;
let RegionAvailabilityPanel;

before(async () => {
  server = await createServer({
    configFile: false,
    plugins: [react()],
    server: { middlewareMode: true },
    appType: "custom",
  });
  RegionAvailabilityPanel = (
    await server.ssrLoadModule("/src/components/client/RegionAvailabilityPanel.jsx")
  ).default;
});

after(async () => {
  await server?.close();
});

test("RegionAvailabilityPanel distinguishes no online nodes vs loading vs API errors", () => {
  const loadingMarkup = renderToStaticMarkup(
    React.createElement(RegionAvailabilityPanel, {
      availability: [],
      summary: { totalOnlineNodes: 0, totalEligibleNodes: 0, totalBusyNodes: 0, countriesWithAvailableNodes: 0 },
      loading: true,
      error: "",
    })
  );
  assert.ok(loadingMarkup.includes("Loading regional availability"));

  const errorMarkup = renderToStaticMarkup(
    React.createElement(RegionAvailabilityPanel, {
      availability: [],
      summary: { totalOnlineNodes: 0, totalEligibleNodes: 0, totalBusyNodes: 0, countriesWithAvailableNodes: 0 },
      loading: false,
      error: "Could not refresh regional availability. Try again shortly.",
    })
  );
  assert.ok(errorMarkup.includes("Could not refresh regional availability"));
  assert.ok(!errorMarkup.includes("No nodes are currently online."));

  const offlineMarkup = renderToStaticMarkup(
    React.createElement(RegionAvailabilityPanel, {
      availability: [],
      summary: { totalOnlineNodes: 0, totalEligibleNodes: 0, totalBusyNodes: 0, countriesWithAvailableNodes: 0 },
      loading: false,
      error: "",
    })
  );
  assert.ok(offlineMarkup.includes("Online nodes: </span><strong>0</strong>"));
  assert.ok(offlineMarkup.includes('Eligible nodes: </span><strong style="color:#10b981">0</strong>'));
  assert.ok(offlineMarkup.includes("Available countries: </span><strong>0</strong>"));
  assert.ok(offlineMarkup.includes("No nodes are currently online."));
});

test("RegionAvailabilityPanel explains when online nodes exist without verified public-IP egress", () => {
  const markup = renderToStaticMarkup(
    React.createElement(RegionAvailabilityPanel, {
      availability: [],
      summary: {
        totalOnlineNodes: 1,
        totalEligibleNodes: 0,
        totalBusyNodes: 0,
        countriesWithAvailableNodes: 0,
      },
      loading: false,
      error: "",
    })
  );

  assert.ok(markup.includes("Online nodes: </span><strong>1</strong>"));
  assert.ok(markup.includes('Eligible nodes: </span><strong style="color:#10b981">0</strong>'));
  assert.ok(markup.includes("Available countries: </span><strong>0</strong>"));
  assert.ok(
    markup.includes(
      "1 node is online, but none are eligible yet because public-IP egress verification has not passed"
    )
  );
});

test("RegionAvailabilityPanel distinguishes eligible/busy online nodes with no available countries", () => {
  const markup = renderToStaticMarkup(
    React.createElement(RegionAvailabilityPanel, {
      availability: [],
      summary: {
        totalOnlineNodes: 2,
        totalEligibleNodes: 1,
        totalBusyNodes: 1,
        countriesWithAvailableNodes: 0,
      },
      loading: false,
      error: "",
    })
  );

  assert.ok(
    markup.includes(
      "2 nodes are online, but no available country capacity is currently open."
    )
  );
});

test("RegionAvailabilityPanel renders live country cards when verified availability exists", () => {
  const markup = renderToStaticMarkup(
    React.createElement(RegionAvailabilityPanel, {
      availability: [
        {
          countryCode: "DE",
          countryName: "Germany",
          region: "Germany",
          available: true,
          onlineNodes: 1,
          eligibleNodes: 1,
          availableSlots: 5,
          averageLatencyMs: 42,
          averageReliability: 100,
        },
      ],
      summary: {
        totalOnlineNodes: 1,
        totalEligibleNodes: 1,
        totalBusyNodes: 0,
        countriesWithAvailableNodes: 1,
      },
      loading: false,
      error: "",
    })
  );

  assert.ok(markup.includes("Germany"));
  assert.ok(markup.includes("Available"));
  assert.ok(!markup.includes("public-IP egress verification has not passed"));
});

test("NetworkAvailability passes availability.summary and AdminDataPage reads lastSeenAt with fallback", () => {
  const networkAvailabilitySrc = fs.readFileSync(
    path.resolve("src/pages/client/NetworkAvailability.jsx"),
    "utf8"
  );
  assert.match(networkAvailabilitySrc, /summary=\{availability\.summary\}/);

  const adminDataSrc = fs.readFileSync(
    path.resolve("src/pages/admin/AdminDataPage.jsx"),
    "utf8"
  );
  assert.match(adminDataSrc, /item\.lastSeenAt\s*\|\|\s*item\.lastSeen/);
  assert.match(adminDataSrc, /formatVerifiedNodeRegion/);

  const adminDashboardSrc = fs.readFileSync(
    path.resolve("src/pages/admin/AdminDashboard.jsx"),
    "utf8"
  );
  assert.match(adminDashboardSrc, /formatVerifiedNodeRegion/);
});

test("formatVerifiedNodeRegion refuses stale region strings and matches verified egress across admin views", () => {
  assert.equal(
    formatVerifiedNodeRegion({
      region: "South Africa",
      egressVerified: true,
      egressFresh: false,
      effectiveCountryName: "Unknown",
    }),
    "Unverified / Unknown"
  );

  assert.equal(
    formatVerifiedNodeRegion({
      region: "South Africa",
      egressVerified: false,
      effectiveCountryName: "Unknown",
    }),
    "Unverified / Unknown"
  );

  assert.equal(
    formatVerifiedNodeRegion({
      region: "Pakistan",
      egressVerified: true,
      egressFresh: true,
      effectiveCountryName: "Pakistan",
      egressCountryCode: "PK",
      egressCountryName: "Pakistan",
    }),
    "Pakistan"
  );
});

test("RegionAvailabilityPanel renders DB-IP CC BY 4.0 attribution link in full view", () => {
  const markup = renderToStaticMarkup(
    React.createElement(RegionAvailabilityPanel, {
      availability: [],
      summary: { totalOnlineNodes: 0, totalEligibleNodes: 0, totalBusyNodes: 0, countriesWithAvailableNodes: 0 },
      loading: false,
      error: "",
    })
  );

  assert.ok(markup.includes("IP Geolocation by DB-IP"));
  assert.ok(markup.includes("https://db-ip.com"));
});
