import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn } from "child_process";
import path from "path";
import mongoose from "mongoose";
import User from "../models/User.js";
import NodeDevice from "../models/NodeDevice.js";
import NodeTelemetry from "../models/NodeTelemetry.js";
import MlShadowEvaluation from "../models/MlShadowEvaluation.js";
import {
  rankEligibleNodes,
  requestMlRanking,
  findAvailableNode,
} from "../services/taskAllocationService.js";
import { connectNode } from "../services/socketService.js";
import mlCircuitBreaker from "../lib/mlCircuitBreaker.js";

const TEST_PORT = 5098;
const TEST_FLASK_URL = `http://127.0.0.1:${TEST_PORT}`;

let flaskProcess = null;
let testUser, testNode1, testNode2;
let userIds = [];
let nodeIds = [];

const waitForFlaskReady = async (url, maxWaitMs = 30000) => {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return true;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Flask service failed to start on ${url} within ${maxWaitMs}ms`);
};

beforeAll(async () => {
  // 1. Connect MongoDB
  await mongoose.connect(process.env.MONGO_URI || "mongodb://localhost:27017/netshare_audit_test_db");
  for (const model of [User, NodeDevice, NodeTelemetry, MlShadowEvaluation]) {
    await model.init();
  }

  // 2. Spawn real Python Flask microservice on TEST_PORT
  const projectRoot = path.resolve(__dirname, "../..");
  const mlServiceDir = path.join(projectRoot, "ml-service");

  flaskProcess = spawn("python", ["app.py"], {
    cwd: mlServiceDir,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      PYTHONPATH: mlServiceDir,
    },
    shell: true,
    stdio: "pipe",
  });

  await waitForFlaskReady(TEST_FLASK_URL);

  // 3. Seed test users and nodes
  testUser = await User.create({
    name: "Flask HTTP Test User",
    email: `flask_test_${Date.now()}@test.io`,
    password: "Password123!",
    role: "node_participant",
    isVerified: true,
  });
  userIds.push(testUser._id);

  [testNode1, testNode2] = await NodeDevice.create([
    {
      userId: testUser._id,
      deviceName: "HTTP Fast Node",
      region: "PK",
      status: "active",
      bandwidthLimitMB: 5000,
      usedBandwidthMB: 500,
      maxConcurrentTasks: 4,
      currentActiveTasks: 0,
      healthScore: 0.95,
      reliabilityScore: 99,
      latencyMs: 15,
      lastSeenAt: new Date(),
    },
    {
      userId: testUser._id,
      deviceName: "HTTP DSL Node",
      region: "PK",
      status: "active",
      bandwidthLimitMB: 2000,
      usedBandwidthMB: 800,
      maxConcurrentTasks: 2,
      currentActiveTasks: 0,
      healthScore: 0.85,
      reliabilityScore: 88,
      latencyMs: 80,
      lastSeenAt: new Date(),
    },
  ]);
  nodeIds = [testNode1._id, testNode2._id];

  const mockSocket = (id) => ({
    id,
    user: testUser,
    join: () => {},
    emit: () => {},
    disconnect: () => {},
  });

  await connectNode(mockSocket("sock_http_1"), testNode1);
  await connectNode(mockSocket("sock_http_2"), testNode2);
}, 45000);

afterAll(async () => {
  if (flaskProcess) {
    try {
      if (process.platform === "win32" && flaskProcess.pid) {
        spawn("taskkill", ["/pid", String(flaskProcess.pid), "/f", "/t"]);
      } else {
        flaskProcess.kill("SIGTERM");
      }
    } catch (_) {}
  }
  await MlShadowEvaluation.deleteMany({ "analyticalSelection.nodeId": { $in: nodeIds } });
  await NodeTelemetry.deleteMany({ nodeId: { $in: nodeIds } });
  await NodeDevice.deleteMany({ _id: { $in: nodeIds } });
  await User.deleteMany({ _id: { $in: userIds } });
  await mongoose.disconnect();
});

describe("End-to-End ML Service — Real Flask HTTP Verification", () => {
  describe("1. Health & Readiness Probes over HTTP", () => {
    it("GET /health returns healthy service status and feature constraints", async () => {
      const res = await fetch(`${TEST_FLASK_URL}/health`);
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.service).toBe("NetShare ML Ranking Microservice");
      expect(body.features).toContain("latency");
      expect(body.features).toContain("bandwidth");
      expect(body.features).toContain("reliability");
      expect(body.features).toContain("successRate");
      expect(body.featureConstraints).toHaveProperty("latency");
    });

    it("GET /ready returns loaded RandomForest model and version", async () => {
      const res = await fetch(`${TEST_FLASK_URL}/ready`);
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.ready).toBe(true);
      expect(body.modelLoaded).toBe(true);
      expect(body.modelType).toBe("RandomForestRegressor");
      expect(body.modelVersion).toBe("1.0.0-synthetic-validated");
    });
  });

  describe("2. Prediction & Input Validation over HTTP (POST /predict-score)", () => {
    it("predicts continuous score in [0.0, 1.0] for valid features", async () => {
      const res = await fetch(`${TEST_FLASK_URL}/predict-score`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          latency: 25.0,
          bandwidth: 3000.0,
          reliability: 98.0,
          successRate: 99.0,
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("success");
      expect(body.nodeScore).toBeGreaterThanOrEqual(0.0);
      expect(body.nodeScore).toBeLessThanOrEqual(1.0);
      expect(body.modelVersion).toBe("1.0.0-synthetic-validated");
    });

    it("clamps extreme feature values to documented schema boundaries", async () => {
      const res = await fetch(`${TEST_FLASK_URL}/predict-score`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          latency: 9999.0, // should clamp to 2000
          bandwidth: -500.0, // should clamp to 0
          reliability: 150.0, // should clamp to 100
          successRate: -10.0, // should clamp to 0
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.inputs.latency).toBe(2000.0);
      expect(body.inputs.bandwidth).toBe(0.0);
      expect(body.inputs.reliability).toBe(100.0);
      expect(body.inputs.successRate).toBe(0.0);
    });

    it("rejects non-finite features (NaN, inf) with HTTP 400 Bad Request", async () => {
      const res = await fetch(`${TEST_FLASK_URL}/predict-score`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          latency: "NaN",
          bandwidth: 1000.0,
          reliability: 95.0,
          successRate: 95.0,
        }),
      });

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.status).toBe("error");
      expect(body.message).toMatch(/finite/i);
    });

    it("rejects non-numeric features with HTTP 400 Bad Request", async () => {
      const res = await fetch(`${TEST_FLASK_URL}/predict-score`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          latency: "invalid_string",
          bandwidth: 1000.0,
          reliability: 95.0,
          successRate: 95.0,
        }),
      });

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.status).toBe("error");
      expect(body.message).toMatch(/numeric/i);
    });
  });

  describe("3. Candidate Ranking over HTTP (POST /rank-nodes)", () => {
    it("ranks candidates in descending order with deterministic tie-breaking", async () => {
      const res = await fetch(`${TEST_FLASK_URL}/rank-nodes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodes: [
            { id: "node_dsl", latency: 120.0, bandwidth: 500.0, reliability: 80.0, successRate: 85.0 },
            { id: "node_fiber", latency: 15.0, bandwidth: 4000.0, reliability: 99.0, successRate: 99.0 },
          ],
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("success");
      expect(body.count).toBe(2);
      expect(body.rankedNodes[0].id).toBe("node_fiber"); // Fiber ranked first
      expect(body.rankedNodes[1].id).toBe("node_dsl");
      expect(body.rankedNodes[0].nodeScore).toBeGreaterThan(body.rankedNodes[1].nodeScore);
    });

    it("rejects missing nodes parameter or non-array with HTTP 400", async () => {
      const res = await fetch(`${TEST_FLASK_URL}/rank-nodes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ not_nodes: [] }),
      });

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.status).toBe("error");
    });
  });

  describe("4. Backend-to-Flask Integration & Real Fallback", () => {
    it("requestMlRanking successfully communicates with real Flask HTTP service", async () => {
      mlCircuitBreaker.reset();
      const features = [
        { id: testNode1._id.toString(), latency: 20, bandwidth: 4000, reliability: 99, successRate: 99 },
        { id: testNode2._id.toString(), latency: 70, bandwidth: 1200, reliability: 88, successRate: 90 },
      ];

      const ranked = await requestMlRanking(features, {
        mlServiceUrl: TEST_FLASK_URL,
        fetchImpl: fetch,
      });

      expect(ranked.length).toBe(2);
      expect(ranked[0].id).toBe(testNode1._id.toString());
      expect(ranked.modelVersion).toBe("1.0.0-synthetic-validated");
      expect(mlCircuitBreaker.getStatus().state).toBe("CLOSED");
    });

    it("executes shadow evaluation over real HTTP without altering analytical allocation", async () => {
      mlCircuitBreaker.reset();

      // Shadow mode: analytical allocator returns testNode1, ML independently ranks
      const result = await rankEligibleNodes("PK", {
        enableMl: false,
        enableShadowMl: true,
        mlServiceUrl: TEST_FLASK_URL,
        persistShadow: true,
      });

      expect(result.source).toBe("JS fallback");
      expect(result.nodes[0]._id.toString()).toBe(testNode1._id.toString());

      // Allow background shadow recording to persist
      await new Promise((resolve) => setTimeout(resolve, 400));

      const shadowRecord = await MlShadowEvaluation.findOne({ targetRegion: "PK" }).sort({ createdAt: -1 });
      expect(shadowRecord).not.toBeNull();
      expect(shadowRecord.analyticalSelection.nodeId.toString()).toBe(testNode1._id.toString());
      expect(shadowRecord.mlSelection.status).toBe("success");
      expect(shadowRecord.mlSelection.modelVersion).toBe("1.0.0-synthetic-validated");
      expect(shadowRecord.mlSelection.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it("guarantees zero impact on actual node selection in shadow mode", async () => {
      const node = await findAvailableNode("PK", {
        enableMl: false,
        enableShadowMl: true,
        mlServiceUrl: TEST_FLASK_URL,
      });

      expect(node).not.toBeNull();
      expect(node._id.toString()).toBe(testNode1._id.toString()); // Always analytical winner
    });
  });
});
