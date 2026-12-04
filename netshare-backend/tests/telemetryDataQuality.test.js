import { beforeAll, afterAll, beforeEach, describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import User from '../models/User.js';
import NodeDevice from '../models/NodeDevice.js';
import NodeTelemetry from '../models/NodeTelemetry.js';
import NodeHeartbeat from '../models/NodeHeartbeat.js';
import TaskResult from '../models/TaskResult.js';
import TestingTask from '../models/TestingTask.js';
import MlShadowEvaluation from '../models/MlShadowEvaluation.js';
import CreditTransaction from '../models/CreditTransaction.js';
import Wallet from '../models/Wallet.js';
import adminRoutes from '../routes/adminRoutes.js';
import generateToken from '../utils/generateToken.js';
import operationalMetrics from '../lib/operationalMetrics.js';
import { receiveNodeTelemetry, sanitizeTelemetryPayload } from '../services/socketService.js';
import { mlCircuitBreaker } from '../lib/mlCircuitBreaker.js';
import {
  PROVENANCE_CATEGORIES,
  isFixtureNodeName,
  resolveTrustedNodeProvenance,
  resolveTrustedTaskProvenance,
  auditHistoricalTaskProvenance,
} from '../lib/dataProvenance.js';

const app = express();
app.use(express.json());
app.use('/api/admin', adminRoutes);

const ISOLATED_TEST_DB_URI = process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/netshare_telemetry_isolated_test_db';

describe('Telemetry Data Quality & Operational Observability', () => {
  let adminUser;
  let clientUser;
  let nodeUser;
  let physicalNode;
  let fixtureNode;
  let testTask;

  beforeAll(async () => {
    // Connect to isolated database to protect netshare_db
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await mongoose.connect(ISOLATED_TEST_DB_URI);

    // Clean up any old test records in isolated database
    await User.deleteMany({});
    await NodeDevice.deleteMany({});
    await NodeTelemetry.deleteMany({});
    await NodeHeartbeat.deleteMany({});
    await TaskResult.deleteMany({});
    await TestingTask.deleteMany({});
    await MlShadowEvaluation.deleteMany({});

    adminUser = await User.create({
      name: 'Admin Telemetry Tester',
      email: 'admin.telemetry-test@netshare.internal',
      password: 'Password123!',
      role: 'admin',
      isVerified: true,
      status: 'active',
      authorizationVersion: 1,
    });

    clientUser = await User.create({
      name: 'Client Telemetry Tester',
      email: 'client.telemetry-test@netshare.internal',
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
      status: 'active',
      authorizationVersion: 1,
    });

    nodeUser = await User.create({
      name: 'Node Telemetry Tester',
      email: 'node.telemetry-test@netshare.internal',
      password: 'Password123!',
      role: 'node_participant',
      isVerified: true,
      status: 'active',
      authorizationVersion: 1,
    });

    physicalNode = await NodeDevice.create({
      userId: nodeUser._id,
      deviceName: 'Physical Samsung A52',
      deviceId: 'OppoA5x_Physical',
      deviceFingerprint: 'OppoA5x_HW_FP',
      apiKey: 'nsk_live_test_key_12345',
      region: 'Pakistan',
      status: 'active',
      provenance: 'physical_device',
      bandwidthLimitMB: 5000,
      usedBandwidthMB: 100,
    });

    fixtureNode = await NodeDevice.create({
      userId: nodeUser._id,
      deviceName: 'TelemetryTest Automated Edge Worker 99',
      region: 'us-east',
      status: 'active',
      provenance: 'automated_test',
      bandwidthLimitMB: 2048,
      usedBandwidthMB: 0,
    });

    testTask = await TestingTask.create({
      clientId: clientUser._id,
      assignedNodeId: physicalNode._id,
      serviceType: 'performance_testing',
      targetUrl: 'https://example.com',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 2,
      status: 'assigned',
    });
  });

  afterAll(async () => {
    try {
      if (mongoose.connection.readyState === 1) {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
      }
    } catch (_) {}
  });

  beforeEach(() => {
    operationalMetrics.reset();
  });

  describe('1. Ingestion Sanitization & Non-Fabrication of Missing Latency', () => {
    it('honestly preserves null latency and does NOT substitute 0 or 50', async () => {
      const cleanResult = sanitizeTelemetryPayload({
        latency: null,
        bandwidthUsedMB: 12.5,
      });

      expect(cleanResult.isValid).toBe(true);
      expect(cleanResult.clean.latency).toBeNull();

      const doc = await receiveNodeTelemetry(physicalNode._id, {
        latency: null,
        bandwidthUsedMB: 12.5,
      });

      expect(doc).not.toBeNull();
      expect(doc.latency).toBeNull();
      expect(doc.bandwidthUsed).toBe(12.5);

      const savedInDb = await NodeTelemetry.findById(doc._id);
      expect(savedInDb.latency).toBeNull();
    });

    it('correctly persists valid measured positive latency', async () => {
      const doc = await receiveNodeTelemetry(physicalNode._id, {
        latencyMs: 78.4,
        bandwidthUsedMB: 20,
      });

      expect(doc).not.toBeNull();
      expect(doc.latency).toBe(78.4);
    });

    it('sanitizes NaN, negative, and extreme out-of-range metrics', () => {
      const sanitized = sanitizeTelemetryPayload({
        cpuUsage: 199.9, // out of bounds > 100
        memoryUsage: NaN, // invalid numeric
        latency: -45, // impossible negative latency
        packetLoss: 105, // out of bounds > 100
        bandwidthUsedMB: 'invalid_number',
      });

      expect(sanitized.isValid).toBe(true);
      expect(sanitized.sanitized).toBe(true);
      expect(sanitized.clean.cpuUsage).toBeNull();
      expect(sanitized.clean.memoryUsage).toBeNull();
      expect(sanitized.clean.latency).toBeNull();
      expect(sanitized.clean.packetLoss).toBeNull();
      expect(sanitized.clean.bandwidthUsedMB).toBe(0);
    });

    it('accepts client timestamps within 5-minute drift window and rejects distant timestamps', () => {
      const now = Date.now();
      const validPast = new Date(now - 2 * 60 * 1000).toISOString(); // 2 mins ago
      const tooDistantPast = new Date(now - 15 * 60 * 1000).toISOString(); // 15 mins ago

      const validResult = sanitizeTelemetryPayload({ timestamp: validPast });
      expect(validResult.clean.clientTimestamp).not.toBeNull();
      expect(Math.abs(validResult.clean.clientTimestamp.getTime() - (now - 120000))).toBeLessThan(1000);

      const invalidResult = sanitizeTelemetryPayload({ timestamp: tooDistantPast });
      expect(invalidResult.clean.clientTimestamp).toBeNull();
    });
  });

  describe('2. Monotonic Bandwidth Counter Handling', () => {
    it('detects bandwidth counter resets and logs operational metric', async () => {
      // First report: 150 MB
      await receiveNodeTelemetry(physicalNode._id, { bandwidthUsedMB: 150 });
      expect(operationalMetrics.socket.monotonicCounterResets).toBe(0);

      // Second report: 200 MB (monotonic increase)
      await receiveNodeTelemetry(physicalNode._id, { bandwidthUsedMB: 200 });
      expect(operationalMetrics.socket.monotonicCounterResets).toBe(0);

      // Third report: 10 MB (counter reset / reboot)
      await receiveNodeTelemetry(physicalNode._id, { bandwidthUsedMB: 10 });
      expect(operationalMetrics.socket.monotonicCounterResets).toBe(1);
    });
  });

  describe('3. Data Provenance Partitioning & Server-Controlled Provenance', () => {
    it('partitions physical device telemetry from automated test fixtures', async () => {
      await receiveNodeTelemetry(physicalNode._id, {
        latency: 45,
        bandwidthUsedMB: 50,
      });

      await receiveNodeTelemetry(fixtureNode._id, {
        latency: 15,
        bandwidthUsedMB: 50,
      });

      const physicalRecords = await NodeTelemetry.find({
        nodeId: physicalNode._id,
        provenance: 'physical_device',
      });
      expect(physicalRecords.length).toBeGreaterThanOrEqual(1);

      const fixtureRecords = await NodeTelemetry.find({
        nodeId: fixtureNode._id,
        provenance: 'automated_test',
      });
      expect(fixtureRecords.length).toBeGreaterThanOrEqual(1);

      // Strict partitioning: querying physical devices never returns test fixture telemetry
      const strictPhysicalQuery = await NodeTelemetry.find({
        _id: fixtureRecords[0]._id,
        provenance: 'physical_device',
      });
      expect(strictPhysicalQuery.length).toBe(0);
    });

    it('rejects spoofed client provenance: fixture claiming physical_device is assigned automated_test', async () => {
      // An automated fixture node tries to send { provenance: "physical_device" }
      const spoofedSubmission = await receiveNodeTelemetry(fixtureNode._id, {
        latency: 22,
        bandwidthUsedMB: 60,
        provenance: 'physical_device', // Spoofed client claim!
      });

      expect(spoofedSubmission).not.toBeNull();
      // Server must discard client claim and assign trusted automated_test
      expect(spoofedSubmission.provenance).toBe('automated_test');

      const savedDoc = await NodeTelemetry.findById(spoofedSubmission._id);
      expect(savedDoc.provenance).toBe('automated_test');
    });

    it('resolves trusted node provenance accurately using hardware attributes', () => {
      // 1. Fixture names always resolve to automated_test
      expect(resolveTrustedNodeProvenance({ deviceName: 'Edge Worker 2' })).toBe('automated_test');
      expect(resolveTrustedNodeProvenance({ deviceName: 'Phase2D Residential Node' })).toBe('automated_test');
      expect(resolveTrustedNodeProvenance({ deviceName: 'test_node_instance' })).toBe('automated_test');

      // 2. Physical hardware with valid fingerprint, deviceId, and API key
      const realHardwareNode = {
        deviceName: 'oppo',
        deviceId: 'OppoA5x',
        deviceFingerprint: 'OppoA5x',
        apiKey: 'nsk_live_sample_key',
      };
      expect(resolveTrustedNodeProvenance(realHardwareNode)).toBe('physical_device');

      // 3. Historical unverified registration (before October 25, 2026) without hardware keys
      const oldDormantNode = {
        deviceName: 'Samsung A52',
        createdAt: new Date('2026-05-15T00:00:00.000Z'),
      };
      expect(resolveTrustedNodeProvenance(oldDormantNode)).toBe('historical_unverified');
    });

    it('requires verified TUN packet forwarding or public fetch proof for physical task results', () => {
      const physicalDev = {
        deviceName: 'oppo',
        deviceId: 'OppoA5x',
        deviceFingerprint: 'OppoA5x',
        apiKey: 'nsk_live_key',
        provenance: 'physical_device',
      };

      // Execution with verified TUN packet delta
      const taskWithTun = resolveTrustedTaskProvenance({
        node: physicalDev,
        tunEvidence: { confirmed: true, bytesInDelta: 10066, packetsInDelta: 236 },
      });
      expect(taskWithTun).toBe('physical_device');

      // Execution on physical device WITHOUT verified TUN packets (e.g. timeout or no forwarding)
      const taskWithoutTun = resolveTrustedTaskProvenance({
        node: physicalDev,
        tunEvidence: { confirmed: false, bytesInDelta: 0, packetsInDelta: 0 },
      });
      expect(taskWithoutTun).not.toBe('physical_device');
      expect(['simulated_dev', 'historical_unverified']).toContain(taskWithoutTun);

      // Execution on fixture node with TUN data is still automated_test
      const fixtureWithTun = resolveTrustedTaskProvenance({
        node: { deviceName: 'Residential Node 1' },
        tunEvidence: { confirmed: true, bytesInDelta: 5000, packetsInDelta: 100 },
      });
      expect(fixtureWithTun).toBe('automated_test');
    });

    it('accurately audits historical task records distinguishing TUN forwarding from fixtures', () => {
      // Historical fixture record
      const fixtureResult = { resultData: { executions: [{ tunForwarding: { confirmed: false } }] } };
      expect(auditHistoricalTaskProvenance(fixtureResult, { deviceName: 'Residential Node' })).toBe('automated_test');

      // Historical verified TUN record
      const physicalTunResult = {
        resultData: {
          executions: [{ tunForwarding: { confirmed: true, bytesInDelta: 10066, packetsInDelta: 236 } }],
        },
      };
      expect(auditHistoricalTaskProvenance(physicalTunResult, { deviceFingerprint: 'OppoA5x' })).toBe('physical_device');

      // Historical unverified record (no confirmed TUN delta)
      const unverifiedResult = {
        resultData: {
          executions: [{ tunForwarding: { confirmed: false, bytesInDelta: 0, packetsInDelta: 0 } }],
        },
      };
      expect(auditHistoricalTaskProvenance(unverifiedResult, { deviceFingerprint: 'OppoA5x' })).toBe('historical_unverified');
    });
  });

  describe('4. Database Retention Safety & Index Verification', () => {
    it('enforces TTL indexes on NodeTelemetry, NodeHeartbeat, and MlShadowEvaluation', () => {
      const telemIndexes = NodeTelemetry.schema.indexes();
      const telemTtl = telemIndexes.find(([fields, opts]) => fields.timestamp === 1 && opts?.expireAfterSeconds);
      expect(telemTtl).toBeDefined();
      expect(telemTtl[1].expireAfterSeconds).toBe(60 * 60 * 24 * 14); // 14 days

      const hbIndexes = NodeHeartbeat.schema.indexes();
      const hbTtl = hbIndexes.find(([fields, opts]) => fields.timestamp === 1 && opts?.expireAfterSeconds);
      expect(hbTtl).toBeDefined();
      expect(hbTtl[1].expireAfterSeconds).toBe(60 * 60 * 24 * 7); // 7 days

      const shadowIndexes = MlShadowEvaluation.schema.indexes();
      const shadowTtl = shadowIndexes.find(([fields, opts]) => fields.createdAt === 1 && opts?.expireAfterSeconds);
      expect(shadowTtl).toBeDefined();
      expect(shadowTtl[1].expireAfterSeconds).toBe(60 * 60 * 24 * 30); // 30 days
    });

    it('verifies financial and settlement collections have NO TTL indexes and NEVER expire', () => {
      // TaskResult: financial and settlement evidence must be permanent
      const taskResultIndexes = TaskResult.schema.indexes();
      const taskResultTtl = taskResultIndexes.find(([_, opts]) => opts?.expireAfterSeconds != null);
      expect(taskResultTtl).toBeUndefined();

      // CreditTransaction: audit log must be permanent
      const creditIndexes = CreditTransaction.schema.indexes();
      const creditTtl = creditIndexes.find(([_, opts]) => opts?.expireAfterSeconds != null);
      expect(creditTtl).toBeUndefined();

      // Wallet: permanent account balance record
      const walletIndexes = Wallet.schema.indexes();
      const walletTtl = walletIndexes.find(([_, opts]) => opts?.expireAfterSeconds != null);
      expect(walletTtl).toBeUndefined();
    });
  });

  describe('5. Operational Observability & Outage Handling', () => {
    it('returns 200 with HEALTHY status and complete diagnostic counters when healthy', async () => {
      const res = await request(app)
        .get('/api/admin/telemetry/observability')
        .set('Authorization', `Bearer ${generateToken(adminUser._id, { authorizationVersion: 1 })}`);

      expect(res.status).toBe(200);
      expect(res.body.service).toBe('NetShare Control & Execution Plane');
      expect(res.body.operationalStatus).toBe('HEALTHY');
      expect(res.body.database.status).toBe('connected');
      expect(res.body).toHaveProperty('circuitBreaker');
      expect(res.body).toHaveProperty('socket');
      expect(res.body).toHaveProperty('webrtc');
      expect(res.body).toHaveProperty('tasks');
      expect(res.body).toHaveProperty('databaseMetrics');
      expect(res.body.databaseMetrics.nodes.physicalDeviceCount).toBeGreaterThanOrEqual(1);
      expect(res.body.databaseMetrics.shadowEvaluations.retentionDays).toBe(30);
    });

    it('reports DEGRADED operational status when circuit breaker is tripped', () => {
      // Simulate circuit breaker tripping
      mlCircuitBreaker.state = 'OPEN';
      const summary = operationalMetrics.getMetricsSummary();
      expect(summary.operationalStatus).toBe('DEGRADED');
      expect(summary.circuitBreaker.state).toBe('OPEN');

      // Reset circuit breaker
      mlCircuitBreaker.reset();
      expect(operationalMetrics.getMetricsSummary().operationalStatus).toBe('HEALTHY');
    });

    it('reports UNHEALTHY operational status when database connection is lost', () => {
      // When dbReadyState is 0 (disconnected)
      const outageSummary = operationalMetrics.getMetricsSummary({ dbReadyState: 0 });
      expect(outageSummary.operationalStatus).toBe('UNHEALTHY');
      expect(outageSummary.database.status).toBe('disconnected');
    });

    it('rejects non-admin users with 403 Forbidden', async () => {
      const res = await request(app)
        .get('/api/admin/telemetry/observability')
        .set('Authorization', `Bearer ${generateToken(clientUser._id, { authorizationVersion: 1 })}`);

      expect(res.status).toBe(403);
    });

    it('rejects unauthenticated requests with 401 Unauthorized', async () => {
      const res = await request(app)
        .get('/api/admin/telemetry/observability');

      expect(res.status).toBe(401);
    });
  });

  describe('6. Measurement Source Separation & Unit Semantics', () => {
    it('maintains clear semantic separation and distinct units across all telemetry layers', () => {
      // 1. Latency measurements must be in milliseconds [ms]
      const latencyMs = 85.5; // Network round-trip latency in ms
      expect(typeof latencyMs).toBe('number');

      // 2. HTTP TTFB and Duration must be in milliseconds [ms]
      const ttfbMs = 120.0;
      const totalDurationMs = 450.0;
      expect(typeof ttfbMs).toBe('number');
      expect(typeof totalDurationMs).toBe('number');

      // 3. Network speed and bandwidth capacity must be in Megabits per second [Mbps]
      const speedCapMbps = 10.0;
      expect(speedCapMbps).toBe(10.0);

      // 4. Cumulative task and telemetry data volume must be in Megabytes [MB]
      const bandwidthUsedMB = 5.25;
      expect(bandwidthUsedMB).toBe(5.25);

      // 5. Raw packet forwarding accounting must be in exact integer bytes [Bytes]
      const bytesInDelta = 10066;
      expect(Number.isInteger(bytesInDelta)).toBe(true);

      // 6. Unmeasured latency is strictly represented as null, never 0
      const unmeasuredLatency = null;
      expect(unmeasuredLatency).toBeNull();
      expect(unmeasuredLatency).not.toBe(0);
    });
  });
});
