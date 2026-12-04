import { beforeEach, describe, expect, it, vi } from "vitest";

const { findNodes, isConnected, refreshBudgets } = vi.hoisted(() => ({
  findNodes: vi.fn(),
  isConnected: vi.fn(),
  refreshBudgets: vi.fn(),
}));
let selectedFields = "";

vi.mock("../models/NodeDevice.js", () => ({ default: { find: findNodes } }));
vi.mock("../services/socketService.js", () => ({ isNodeConnected: isConnected }));
vi.mock("../services/trafficPolicyService.js", () => ({ refreshDailyBudgets: refreshBudgets }));

import { getRegionAvailability, getGlobalAvailabilitySummary } from "../services/regionAvailabilityService.js";

const eligibleOwner = { status: "active", isVerified: true, role: "node_participant" };
const makeNode = (id, overrides = {}) => ({
  _id: { toString: () => id },
  userId: eligibleOwner,
  region: "Pakistan",
  countryCode: "PK",
  countryName: "Pakistan",
  egressVerified: true,
  egressCountryCode: "PK",
  egressCountryName: "Pakistan",
  egressDetectionMethod: "backend_http_egress",
  egressDetectedAt: new Date(),
  egressExpiresAt: new Date(Date.now() + 600_000),
  geoConfidence: "high",
  status: "active",
  bandwidthLimitMB: 100,
  usedBandwidthMB: 25,
  maxConcurrentTasks: 3,
  currentActiveTasks: 1,
  latencyMs: 80,
  reliabilityScore: 94,
  ratingCount: 2,
  healthScore: 0.9,
  lastSeenAt: new Date(),
  ...overrides,
});

const mockCandidateQuery = (nodes) => {
  const query = {
    select: vi.fn((fields) => {
      selectedFields = fields;
      return query;
    }),
    populate: vi.fn(() => query),
    lean: vi.fn().mockResolvedValue(nodes),
  };
  findNodes.mockReturnValue(query);
};

describe("region availability allocator eligibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectedFields = "";
    isConnected.mockReturnValue(true);
    refreshBudgets.mockResolvedValue(undefined);
  });

  it("counts only allocator-eligible, authorized, connected capacity", async () => {
    const fresh = makeNode("fresh");
    mockCandidateQuery([
      fresh,
      makeNode("unhealthy", { healthScore: 0.2 }),
      makeNode("stale", { lastSeenAt: new Date(Date.now() - 120_000) }),
      makeNode("future-heartbeat", { lastSeenAt: new Date(Date.now() + 10_000) }),
      makeNode("no-bandwidth", { usedBandwidthMB: 100 }),
      makeNode("at-capacity", { currentActiveTasks: 3 }),
      makeNode("inactive", { status: "inactive" }),
      makeNode("invalid-owner", { userId: { ...eligibleOwner, isVerified: false } }),
      makeNode("not-participating-owner", { userId: { ...eligibleOwner, role: "platform_client" } }),
      makeNode("unmatched-region", {
        region: "Canada",
        countryCode: "CA",
        countryName: "Canada",
        egressCountryCode: "CA",
        egressCountryName: "Canada",
      }),
    ]);
    isConnected.mockImplementation((id) => id.toString() !== "fresh-disconnected");

    const [pakistan, usa] = await getRegionAvailability(["Pakistan", "USA"]);

    expect(selectedFields.split(" ")).toContain("status");

    expect(pakistan).toMatchObject({
      region: "Pakistan",
      available: true,
      eligibleNodes: 1,
      availableSlots: 2,
      averageLatencyMs: 80,
      averageReliability: 94,
    });
    expect(usa).toMatchObject({
      region: expect.stringMatching(/USA|United States/),
      countryCode: "US",
      available: false,
      eligibleNodes: 0,
      availableSlots: 0,
      averageLatencyMs: null,
      averageReliability: null,
    });
  });

  it("excludes disconnected nodes and does not present default telemetry as measured", async () => {
    mockCandidateQuery([
      makeNode("offline", { latencyMs: null, ratingCount: 0 }),
      makeNode("disconnected", { latencyMs: null }),
    ]);
    isConnected.mockImplementation((id) => id.toString() !== "disconnected");

    const [region] = await getRegionAvailability(["Pakistan"]);
    expect(region.eligibleNodes).toBe(1);
    expect(region.averageLatencyMs).toBeNull();
    expect(region.averageReliability).toBeNull();
  });

  it("returns only live, connected, verified exit countries when no regions filter is requested", async () => {
    const pkLive = makeNode("pk-live");
    const usOffline = makeNode("us-offline", {
      countryCode: "US",
      countryName: "United States",
      egressCountryCode: "US",
      egressCountryName: "United States",
      region: "United States",
      status: "inactive",
    });
    const deUnverified = makeNode("de-unverified", {
      countryCode: "UNKNOWN",
      countryName: "Unknown",
      egressCountryCode: "UNKNOWN",
      egressCountryName: "Unknown",
      region: "Germany",
      egressVerified: false,
      geoConfidence: "none",
      egressDetectionMethod: "failed",
    });
    const gbExpired = makeNode("gb-expired", {
      countryCode: "GB",
      countryName: "United Kingdom",
      egressCountryCode: "GB",
      egressCountryName: "United Kingdom",
      region: "United Kingdom",
      egressExpiresAt: new Date(Date.now() - 5000),
    });

    mockCandidateQuery([pkLive, usOffline, deUnverified, gbExpired]);
    isConnected.mockImplementation((id) => id.toString() !== "us-offline");

    const liveCountries = await getRegionAvailability([]);
    expect(liveCountries).toHaveLength(1);
    expect(liveCountries[0]).toMatchObject({
      countryCode: "PK",
      countryName: "Pakistan",
      available: true,
      eligibleNodes: 1,
    });
  });

  it("returns an empty availability list when no verified eligible nodes are online", async () => {
    mockCandidateQuery([
      makeNode("offline-historical", { status: "inactive" }),
      makeNode("loopback-unverified", {
        countryCode: "UNKNOWN",
        countryName: "Unknown",
        region: "UNKNOWN",
        egressVerified: false,
        geoConfidence: "none",
        egressDetectionMethod: "local_loopback",
      }),
    ]);
    isConnected.mockImplementation((id) => id.toString() !== "offline-historical");

    const liveCountries = await getRegionAvailability([]);
    expect(liveCountries).toEqual([]);
  });

  it("updates dynamic country availability immediately across network changes and re-verification", async () => {
    const pkVerified = makeNode("net-switch");
    const unverifiedForeign = makeNode("unverified-de", {
      region: "Germany",
      countryCode: "DE",
      countryName: "Germany",
      egressVerified: false,
      egressCountryCode: "UNKNOWN",
      egressCountryName: "Unknown",
      egressDetectionMethod: "failed",
    });
    const expiredJp = makeNode("expired-jp", {
      region: "Japan",
      countryCode: "JP",
      countryName: "Japan",
      egressCountryCode: "JP",
      egressCountryName: "Japan",
      egressExpiresAt: new Date(Date.now() - 1000),
    });

    mockCandidateQuery([pkVerified, unverifiedForeign, expiredJp]);
    const initial = await getRegionAvailability([]);
    expect(initial.map((c) => c.countryCode)).toEqual(["PK"]);

    // Network change invalidates prior egress country immediately
    mockCandidateQuery([
      makeNode("net-switch", {
        egressVerified: false,
        egressCountryCode: "UNKNOWN",
        egressCountryName: "Unknown",
        countryCode: "UNKNOWN",
        countryName: "Unknown",
        egressDetectionMethod: "failed",
      }),
    ]);
    expect(await getRegionAvailability([])).toEqual([]);

    // Re-verification on a different public IP dynamically exposes Canada
    mockCandidateQuery([
      makeNode("net-switch", {
        region: "Canada",
        countryCode: "CA",
        countryName: "Canada",
        egressVerified: true,
        egressCountryCode: "CA",
        egressCountryName: "Canada",
        egressDetectionMethod: "backend_http_egress",
        egressDetectedAt: new Date(),
        egressExpiresAt: new Date(Date.now() + 600_000),
      }),
    ]);
    const switched = await getRegionAvailability([]);
    expect(switched).toHaveLength(1);
    expect(switched[0]).toMatchObject({ countryCode: "CA", countryName: "Canada", available: true, eligibleNodes: 1 });
  });

  it("surfaces backend query failures for the API error handler", async () => {
    const query = {
      select: vi.fn(() => query),
      populate: vi.fn(() => query),
      lean: vi.fn().mockRejectedValue(new Error("availability query failed")),
    };
    findNodes.mockReturnValue(query);

    await expect(getRegionAvailability(["Pakistan"])).rejects.toThrow("availability query failed");
  });

  it("refuses legacy geoip-lite, outdated MMDB version, and unmapped UNKNOWN nodes in summary and countries", async () => {
    const legacyGeoipLiteNode = makeNode("legacy-za", {
      region: "South Africa",
      countryCode: "ZA",
      countryName: "South Africa",
      egressCountryCode: "ZA",
      egressCountryName: "South Africa",
      geoDetectionMethod: "geoip_database",
      geoProvider: "geoip-lite",
    });

    const staleDbVersionNode = makeNode("stale-mmdb", {
      region: "South Africa",
      countryCode: "ZA",
      countryName: "South Africa",
      egressCountryCode: "ZA",
      egressCountryName: "South Africa",
      geoDetectionMethod: "geoip_mmdb",
      geoDatabaseVersion: "DBIP-Country-Lite:2001-01-01T00:00:00.000Z",
    });

    const unmappedPublicIpNode = makeNode("unmapped-unknown", {
      region: "UNKNOWN",
      countryCode: "UNKNOWN",
      countryName: "Unknown",
      egressVerified: true,
      egressCountryCode: "UNKNOWN",
      egressCountryName: "Unknown",
      egressExpiresAt: null,
      geoConfidence: "none",
      geoDetectionMethod: "geoip_unmapped",
    });

    mockCandidateQuery([legacyGeoipLiteNode, staleDbVersionNode, unmappedPublicIpNode]);
    const summary = await getGlobalAvailabilitySummary();
    expect(summary.totalOnlineNodes).toBe(3);
    expect(summary.totalEligibleNodes).toBe(0);
    expect(summary.countriesWithAvailableNodes).toBe(0);
    expect(summary.countries).toEqual([]);
  });
});
