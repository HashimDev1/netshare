import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import mongoose from "mongoose";
import User from "../models/User.js";
import NodeDevice from "../models/NodeDevice.js";
import NodeTelemetry from "../models/NodeTelemetry.js";
import MlShadowEvaluation from "../models/MlShadowEvaluation.js";
import mlCircuitBreaker, { MlCircuitBreaker } from "../lib/mlCircuitBreaker.js";
import {
  isAllocationEligible,
  toMlNode,
  calculateNodeScore,
  rankEligibleNodes,
  findAvailableNode,
  requestMlRanking,
  executeShadowEvaluation,
} from "../services/taskAllocationService.js";
import { connectNode } from "../services/socketService.js";
import config from "../config/env.js";

let testUser, testNode1, testNode2, testNode3;
let userIds = [];
let nodeIds = [];

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const model of [User, NodeDevice, NodeTelemetry]) {
    await model.init();
  }

  testUser = await User.create({
    name: "Alloc Engine User",
    email: `alloc_engine_${Date.now()}@test.io`,
    password: "Password123!",
    role: "node_participant",
    isVerified: true,
  });
  userIds.push(testUser._id);

  [testNode1, testNode2, testNode3] = await NodeDevice.create([
    {
      userId: testUser._id,
      deviceName: "Fast Fiber Node",
      region: "PK",
      status: "active",
      bandwidthLimitMB: 5000,
      usedBandwidthMB: 500,
      maxConcurrentTasks: 4,
      currentActiveTasks: 0,
      healthScore: 98,
      reliabilityScore: 99,
      latencyMs: 18,
      lastSeenAt: new Date(),
    },
    {
      userId: testUser._id,
      deviceName: "Medium DSL Node",
      region: "PK",
      status: "active",
      bandwidthLimitMB: 2000,
      usedBandwidthMB: 800,
      maxConcurrentTasks: 2,
      currentActiveTasks: 0,
      healthScore: 85,
      reliabilityScore: 90,
      latencyMs: 65,
      lastSeenAt: new Date(),
    },
    {
      userId: testUser._id,
      deviceName: "US Foreign Node",
      region: "US",
      status: "active",
      bandwidthLimitMB: 4000,
      usedBandwidthMB: 100,
      maxConcurrentTasks: 2,
      currentActiveTasks: 0,
      healthScore: 95,
      reliabilityScore: 95,
      latencyMs: 120,
      lastSeenAt: new Date(),
    },
  ]);
  nodeIds = [testNode1._id, testNode2._id, testNode3._id];

  const createMockSocket = (id) => ({
    id,
    user: testUser,
    join: () => {},
    emit: () => {},
    disconnect: () => {},
  });

  // Register mock active socket connections for the two PK nodes
  await connectNode(createMockSocket("sock_node1"), testNode1);
  await connectNode(createMockSocket("sock_node2"), testNode2);
  await connectNode(createMockSocket("sock_node3"), testNode3);
});

afterAll(async () => {
  await MlShadowEvaluation.deleteMany({ "analyticalSelection.nodeId": { $in: nodeIds } });
  await NodeTelemetry.deleteMany({ nodeId: { $in: nodeIds } });
  await NodeDevice.deleteMany({ _id: { $in: nodeIds } });
  await User.deleteMany({ _id: { $in: userIds } });
  await mongoose.disconnect();
});

beforeEach(() => {
  mlCircuitBreaker.reset();
});

describe("ML Node Allocation Engine — Domain Integration", () => {
  describe("1. Feature Extraction & Schema Bounds (toMlNode)", () => {
    it("correctly extracts and clamps ML feature vectors from node and telemetry", () => {
      const node = {
        _id: new mongoose.Types.ObjectId(),
        bandwidthLimitMB: 2048,
        usedBandwidthMB: 500,
        reliabilityScore: 98,
        successRate: 99,
        latencyMs: 42,
      };

      const mapped = toMlNode(node, { latency: 35 });
      expect(mapped).toEqual({
        id: node._id.toString(),
        latency: 35,
        bandwidth: 1548,
        reliability: 98,
        successRate: 99,
      });
    });

    it("clamps extreme latency and missing values to safe schema bounds", () => {
      const node = {
        _id: new mongoose.Types.ObjectId(),
        bandwidthLimitMB: 1000,
        usedBandwidthMB: 1200, // overused
        reliabilityScore: 120, // out of range
        successRate: -10, // out of range
      };

      const mapped = toMlNode(node, { latency: 5000 }); // extreme latency
      expect(mapped.latency).toBe(2000); // clamped to max
      expect(mapped.bandwidth).toBe(0); // non-negative
      expect(mapped.reliability).toBe(100); // clamped to max
      expect(mapped.successRate).toBe(0); // clamped to min
    });
  });

  describe("2. Node Candidate Eligibility Constraints (isAllocationEligible)", () => {
    const getNow = () => Date.now() + 1000;

    it("accepts a fully healthy, connected node in the requested region", () => {
      const now = getNow();
      expect(isAllocationEligible(testNode1, "PK", now)).toBe(true);
      expect(isAllocationEligible(testNode1, "pk", now)).toBe(true); // case-insensitive
    });

    it("rejects nodes in mismatched regions", () => {
      const now = getNow();
      expect(isAllocationEligible(testNode3, "PK", now)).toBe(false);
    });

    it("rejects nodes with exhausted bandwidth", () => {
      const now = getNow();
      const exhausted = { ...testNode1.toObject(), usedBandwidthMB: 5000, bandwidthLimitMB: 5000 };
      expect(isAllocationEligible(exhausted, "PK", now)).toBe(false);
    });

    it("rejects nodes with full task capacity", () => {
      const now = getNow();
      const full = { ...testNode1.toObject(), currentActiveTasks: 4, maxConcurrentTasks: 4 };
      expect(isAllocationEligible(full, "PK", now)).toBe(false);
    });

    it("rejects nodes with low health score (< 0.6)", () => {
      const now = getNow();
      const unhealthy = { ...testNode1.toObject(), healthScore: 0.3 };
      expect(isAllocationEligible(unhealthy, "PK", now)).toBe(false);
    });

    it("rejects nodes with stale heartbeat (> 60s)", () => {
      const now = getNow();
      const stale = { ...testNode1.toObject(), lastSeenAt: new Date(now - 65000) };
      expect(isAllocationEligible(stale, "PK", now)).toBe(false);
    });

    it("rejects nodes with inactive or paused status", () => {
      const now = getNow();
      const paused = { ...testNode1.toObject(), status: "paused" };
      expect(isAllocationEligible(paused, "PK", now)).toBe(false);
    });

    it("rejects nodes not connected via Socket.IO", () => {
      const now = getNow();
      const disconnected = { ...testNode1.toObject(), _id: new mongoose.Types.ObjectId() };
      expect(isAllocationEligible(disconnected, "PK", now)).toBe(false);
    });
  });

  describe("3. ML Candidate Ranking & Tie-Breaking", () => {
    it("ranks candidates by ML score and tie-breaks deterministically by node ID", async () => {
      const mockFetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        expect(body.nodes.length).toBe(2);

        // Assign equal score to test tie-breaking
        return jsonResponse({
          status: "success",
          count: 2,
          rankedNodes: [
            { id: testNode2._id.toString(), nodeScore: 0.95 },
            { id: testNode1._id.toString(), nodeScore: 0.95 },
          ],
        });
      };

      const result = await rankEligibleNodes("PK", { fetchImpl: mockFetch });
      expect(result.source).toBe("ML");
      expect(result.nodes.length).toBe(2);

      // Alphabetical tie-breaking on id: node1 ID vs node2 ID
      const expectedFirst = [testNode1._id.toString(), testNode2._id.toString()].sort()[0];
      expect(result.nodes[0]._id.toString()).toBe(expectedFirst);
    });
  });

  describe("4. Resilient Fallback to Analytical Engine", () => {
    it("falls back to JS analytical scoring when ML service connection is refused", async () => {
      const mockFetch = async () => {
        throw new Error("ECONNREFUSED 127.0.0.1:5001");
      };

      const result = await rankEligibleNodes("PK", { fetchImpl: mockFetch });
      expect(result.source).toBe("JS fallback");
      expect(result.nodes.length).toBe(2);
      // In JS fallback, Fast Fiber Node should rank higher than Medium DSL Node
      expect(result.nodes[0]._id.toString()).toBe(testNode1._id.toString());
    });

    it("falls back to JS analytical scoring when ML service exceeds timeout (750ms)", async () => {
      const mockFetch = (_url, options) =>
        new Promise((_, reject) => {
          options.signal.addEventListener("abort", () => reject(new Error("TimeoutError")), {
            once: true,
          });
        });

      const result = await rankEligibleNodes("PK", { fetchImpl: mockFetch });
      expect(result.source).toBe("JS fallback");
      expect(result.nodes.length).toBe(2);
      expect(result.nodes[0]._id.toString()).toBe(testNode1._id.toString());
    });

    it("falls back to JS analytical scoring when ML returns non-finite or invalid scores", async () => {
      const invalidResponses = [
        { status: "success", count: 2, rankedNodes: [{ id: testNode1._id.toString(), nodeScore: "NaN" }] },
        { status: "success", count: 2, rankedNodes: [{ id: testNode1._id.toString(), nodeScore: 1.5 }] }, // > 1.0
        { status: "error", message: "Internal server error" },
      ];

      for (const invalidBody of invalidResponses) {
        const mockFetch = async () => jsonResponse(invalidBody, invalidBody.status === "error" ? 500 : 200);
        const result = await rankEligibleNodes("PK", { fetchImpl: mockFetch });
        expect(result.source).toBe("JS fallback");
      }
    });

    it("uses analytical fallback directly when enableMl is false", async () => {
      let fetchCalled = false;
      const mockFetch = async () => {
        fetchCalled = true;
        return jsonResponse({ status: "success", count: 0, rankedNodes: [] });
      };

      const result = await rankEligibleNodes("PK", { enableMl: false, fetchImpl: mockFetch });
      expect(fetchCalled).toBe(false);
      expect(result.source).toBe("JS fallback");
      expect(result.nodes[0]._id.toString()).toBe(testNode1._id.toString());
    });
  });

  describe("5. Analytical Scoring Formulation & Invariants", () => {
    it("computes bounded, deterministic composite scores for nodes", async () => {
      const score1 = await calculateNodeScore(testNode1, "PK");
      const score2 = await calculateNodeScore(testNode1, "PK");

      expect(score1.score).toBe(score2.score); // Determinism
      expect(score1.score).toBeGreaterThan(0.0);
      expect(score1.score).toBeLessThanOrEqual(1.0);
      expect(score1.metrics.regionMatch).toBe(1.0);
    });

    it("penalizes stale heartbeats progressively (heartbeatRecencySec)", async () => {
      const freshNode = { ...testNode1.toObject(), lastSeenAt: new Date() };
      const stale25s = { ...testNode1.toObject(), lastSeenAt: new Date(Date.now() - 25000) };
      const stale45s = { ...testNode1.toObject(), lastSeenAt: new Date(Date.now() - 45000) };

      const scoreFresh = await calculateNodeScore(freshNode, "PK");
      const scoreStale25 = await calculateNodeScore(stale25s, "PK");
      const scoreStale45 = await calculateNodeScore(stale45s, "PK");

      expect(scoreFresh.score).toBeGreaterThan(scoreStale25.score);
      expect(scoreStale25.score).toBeGreaterThan(scoreStale45.score);
    });
  });

  describe("6. findAvailableNode End-to-End Selection", () => {
    it("selects top-ranked available node in requested region", async () => {
      const node = await findAvailableNode("PK");
      expect(node).not.toBeNull();
      expect(node.region).toBe("PK");
      expect(node._id.toString()).toBe(testNode1._id.toString());
    });

    it("returns null when no eligible candidates exist in the region", async () => {
      const node = await findAvailableNode("NonExistentRegion");
      expect(node).toBeNull();
    });
  });

  describe("7. ML Circuit Breaker Failure-State Tracking", () => {
    it("records success and stays in CLOSED state when requests succeed", async () => {
      expect(mlCircuitBreaker.getStatus().state).toBe("CLOSED");

      const mockFetch = async () =>
        jsonResponse({
          status: "success",
          count: 2,
          rankedNodes: [
            { id: testNode1._id.toString(), nodeScore: 0.95 },
            { id: testNode2._id.toString(), nodeScore: 0.85 },
          ],
        });

      await requestMlRanking([toMlNode(testNode1), toMlNode(testNode2)], { fetchImpl: mockFetch });
      const status = mlCircuitBreaker.getStatus();
      expect(status.state).toBe("CLOSED");
      expect(status.consecutiveFailures).toBe(0);
      expect(status.lastSuccessTime).not.toBeNull();
    });

    it("trips to OPEN state after reaching the failure threshold (3)", async () => {
      const failingFetch = async () => {
        throw new Error("Connection refused (mocked)");
      };

      const nodes = [toMlNode(testNode1), toMlNode(testNode2)];

      // 1st failure
      await expect(requestMlRanking(nodes, { fetchImpl: failingFetch })).rejects.toThrow();
      expect(mlCircuitBreaker.getStatus().state).toBe("CLOSED");
      expect(mlCircuitBreaker.getStatus().consecutiveFailures).toBe(1);

      // 2nd failure
      await expect(requestMlRanking(nodes, { fetchImpl: failingFetch })).rejects.toThrow();
      expect(mlCircuitBreaker.getStatus().state).toBe("CLOSED");
      expect(mlCircuitBreaker.getStatus().consecutiveFailures).toBe(2);

      // 3rd failure -> trips circuit to OPEN
      await expect(requestMlRanking(nodes, { fetchImpl: failingFetch })).rejects.toThrow();
      expect(mlCircuitBreaker.getStatus().state).toBe("OPEN");
      expect(mlCircuitBreaker.getStatus().consecutiveFailures).toBe(3);
      expect(mlCircuitBreaker.getStatus().totalTrips).toBe(1);
    });

    it("fails fast in 0ms when circuit is OPEN without invoking network fetch", async () => {
      // Force breaker to OPEN
      mlCircuitBreaker.recordFailure(new Error("fail 1"));
      mlCircuitBreaker.recordFailure(new Error("fail 2"));
      mlCircuitBreaker.recordFailure(new Error("fail 3"));
      expect(mlCircuitBreaker.getStatus().state).toBe("OPEN");

      let fetchInvoked = false;
      const mockFetch = async () => {
        fetchInvoked = true;
        return jsonResponse({ status: "success", count: 0, rankedNodes: [] });
      };

      const t0 = performance.now();
      await expect(
        requestMlRanking([toMlNode(testNode1)], { fetchImpl: mockFetch })
      ).rejects.toThrow(/ML Circuit Breaker is OPEN/);
      const elapsed = performance.now() - t0;

      expect(fetchInvoked).toBe(false); // Bypassed without network call
      expect(elapsed).toBeLessThan(50); // Instant fail-fast
    });

    it("transitions to HALF_OPEN after cooldown and recovers to CLOSED upon successful probe", async () => {
      const breaker = new MlCircuitBreaker({ failureThreshold: 2, cooldownPeriodMs: 50 });
      breaker.recordFailure(new Error("f1"));
      breaker.recordFailure(new Error("f2"));
      expect(breaker.getStatus().state).toBe("OPEN");

      // Before cooldown: canAttempt is false
      expect(breaker.canAttempt()).toBe(false);

      // Wait for cooldown
      await new Promise((resolve) => setTimeout(resolve, 60));

      // After cooldown: canAttempt returns true and transitions to HALF_OPEN
      expect(breaker.canAttempt()).toBe(true);
      expect(breaker.getStatus().state).toBe("HALF_OPEN");

      // Successful probe recovers breaker to CLOSED
      breaker.recordSuccess();
      expect(breaker.getStatus().state).toBe("CLOSED");
      expect(breaker.getStatus().consecutiveFailures).toBe(0);
    });
  });

  describe("8. ML Shadow Mode Isolation & Telemetry Recording", () => {
    it("executes analytical allocation as primary and records shadow comparison telemetry", async () => {
      let shadowCalled = false;
      const mockFetch = async () => {
        shadowCalled = true;
        return jsonResponse({
          status: "success",
          count: 2,
          modelVersion: "1.0.0-synthetic-validated",
          schemaVersion: "1.0.0",
          rankedNodes: [
            { id: testNode2._id.toString(), nodeScore: 0.99 }, // ML prefers testNode2
            { id: testNode1._id.toString(), nodeScore: 0.88 },
          ],
        });
      };

      // In shadow mode (enableMl: false, enableShadowMl: true):
      // The analytical allocator MUST return testNode1 (the certified analytical winner)
      const result = await rankEligibleNodes("PK", {
        enableMl: false,
        enableShadowMl: true,
        fetchImpl: mockFetch,
        persistShadow: true,
      });

      expect(result.source).toBe("JS fallback");
      expect(result.nodes[0]._id.toString()).toBe(testNode1._id.toString()); // Analytical choice preserved

      // Allow background shadow promise to settle
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(shadowCalled).toBe(true);

      const savedShadow = await MlShadowEvaluation.findOne({
        targetRegion: "PK",
        "analyticalSelection.nodeId": testNode1._id,
      }).sort({ createdAt: -1 });
      expect(savedShadow).not.toBeNull();
      expect(savedShadow.eligibleCandidateCount).toBe(2);
      expect(savedShadow.analyticalSelection.nodeId.toString()).toBe(testNode1._id.toString());
      expect(savedShadow.mlSelection.nodeId.toString()).toBe(testNode2._id.toString());
      expect(savedShadow.agreement).toBe(false); // They diverged
      expect(savedShadow.mlSelection.status).toBe("success");
      expect(savedShadow.mlSelection.modelVersion).toBe("1.0.0-synthetic-validated");
    });

    it("shadow evaluation handles ML timeout or failure with zero impact on task assignment", async () => {
      const failingFetch = async () => {
        throw new Error("Shadow ML timeout simulation");
      };

      const result = await rankEligibleNodes("PK", {
        enableMl: false,
        enableShadowMl: true,
        fetchImpl: failingFetch,
        persistShadow: true,
      });

      // Analytical selection still succeeds completely
      expect(result.source).toBe("JS fallback");
      expect(result.nodes.length).toBe(2);
      expect(result.nodes[0]._id.toString()).toBe(testNode1._id.toString());

      // Allow background shadow promise to settle
      await new Promise((resolve) => setTimeout(resolve, 80));

      const shadowRecord = await MlShadowEvaluation.findOne({ "mlSelection.status": "timeout" }).sort({ createdAt: -1 });
      expect(shadowRecord).not.toBeNull();
      expect(shadowRecord.analyticalSelection.nodeId.toString()).toBe(testNode1._id.toString());
      expect(shadowRecord.mlSelection.status).toBe("timeout");
      expect(shadowRecord.mlSelection.errorReason).toContain("Shadow ML timeout simulation");
      expect(shadowRecord.agreement).toBe(false);
    });
  });
});
