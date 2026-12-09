import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import express from 'express';
import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import config from '../config/env.js';
import User from '../models/User.js';
import Notification from '../models/Notification.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import adminRoutes from '../routes/adminRoutes.js';
import healthRoutes from '../routes/healthRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import {
  issueSessionIceServers,
  mintCoturnCredentials,
  recordObservedCandidatePair,
  verifyTurnConnectivity,
  resetTurnDiagnosticsForTest,
  TURN_STATUSES,
} from '../services/webrtcTurnService.js';
import {
  initTaskQueue,
  enqueueTask,
  cancelQueuedTask,
  getQueueDiagnostics,
  getIsRedisAvailable,
} from '../services/taskQueueService.js';
import { rankEligibleNodes, probeMlReadiness, testMlRankingService } from '../services/taskAllocationService.js';
import mlCircuitBreaker from '../lib/mlCircuitBreaker.js';
import { connectNode, disconnectNode } from '../services/socketService.js';
import { setGeoIpLookupForTesting } from '../services/geoIpService.js';
import {
  sendAdminTestEmail,
  sendOtpEmail,
  verifySmtpConnection,
  getEffectiveSmtpSettings,
} from '../services/emailService.js';
import { dispatchNotificationEmailOnce, notifyAndPush } from '../services/notificationService.js';

const signToken = (user) =>
  jwt.sign({ id: user._id.toString(), role: user.role, authV: user.authorizationVersion || 0 }, config.jwt.secret, {
    expiresIn: '1h',
  });

const isTcpUp = (host, port) =>
  new Promise((resolve) => {
    const net = http; // fallback replaced below if needed
    import('node:net').then(({ default: netMod }) => {
      const sock = new netMod.Socket();
      sock.setTimeout(600);
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('timeout', () => { sock.destroy(); resolve(false); });
      sock.once('error', () => { sock.destroy(); resolve(false); });
      sock.connect(port, host);
    });
  });

describe('Phase 1-7 Live & Regression Infrastructure Integrations', () => {
  let app;
  let adminUser;
  let adminToken;
  let clientUser;
  let clientToken;
  let mailpitLive = false;
  let redisLive = false;
  let mlLive = false;

  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/netshare_audit_test_db');
    await Promise.all([User.init(), Notification.init(), NodeDevice.init(), TestingTask.init()]);

    app = express();
    app.use(express.json());
    app.use('/health', healthRoutes);
    app.use('/api/admin', adminRoutes);
    app.use(errorHandler);

    const suffix = Date.now();
    adminUser = await User.create({
      name: 'Infra Admin',
      email: `infra_admin_${suffix}@netshare.local`,
      password: 'Password123!',
      role: 'admin',
      isVerified: true,
    });
    clientUser = await User.create({
      name: 'Infra Client',
      email: `infra_client_${suffix}@netshare.local`,
      password: 'Password123!',
      role: 'both',
      isVerified: true,
    });
    adminToken = signToken(adminUser);
    clientToken = signToken(clientUser);

    redisLive = await isTcpUp('127.0.0.1', 6379);
    mailpitLive = await isTcpUp('127.0.0.1', 1025) && await isTcpUp('127.0.0.1', 8025);
    mlLive = await isTcpUp('127.0.0.1', 5001);
  });

  let mlNode;
  let mlSock;
  const createdTaskIds = [];

  const mockSocket = (id, user, node, ip = '111.119.187.1') => ({
    id,
    user,
    node,
    handshake: { address: ip, headers: {} },
    conn: { remoteAddress: ip },
    join: () => {},
    emit: () => {},
    disconnect: () => {},
  });

  afterAll(async () => {
    resetTurnDiagnosticsForTest();
    setGeoIpLookupForTesting(null);
    if (mlSock) {
      await disconnectNode(mlSock).catch(() => {});
    }
    if (adminUser?._id || clientUser?._id) {
      await User.deleteMany({ _id: { $in: [adminUser?._id, clientUser?._id].filter(Boolean) } });
      await Notification.deleteMany({ userId: { $in: [adminUser?._id, clientUser?._id].filter(Boolean) } });
      await NodeDevice.deleteMany({ userId: { $in: [adminUser?._id, clientUser?._id].filter(Boolean) } });
    }
  });

  beforeEach(() => {
    resetTurnDiagnosticsForTest();
    mlCircuitBreaker.reset();
  });

  describe('TURN Relay Credentials, Verification & Candidate Recording', () => {
    it('mints time-limited Coturn HMAC-SHA1 credentials without exposing static secret', async () => {
      const minted = mintCoturnCredentials({ identity: 'node-pk-1', secret: 'super-secret-key', ttlSeconds: 1200, nowSeconds: 1700000000 });
      expect(minted.username).toBe('1700001200:node-pk-1');
      expect(minted.credential.length).toBeGreaterThan(10);
      expect(minted.credential).not.toContain('super-secret-key');

      const issued = await issueSessionIceServers({
        sessionId: 'sess-coturn-1',
        envVars: {
          NODE_ENV: 'production',
          WEBRTC_TURN_PROVIDER: 'coturn',
          WEBRTC_TURN_URL: 'turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp',
          WEBRTC_TURN_STATIC_AUTH_SECRET: 'super-secret-key',
          WEBRTC_TURN_TTL_SECONDS: '1800',
        },
      });
      expect(issued.configured).toBe(true);
      expect(issued.provider).toBe('coturn');
      expect(issued.transportsSupported).toEqual(expect.arrayContaining(['udp', 'tls']));
      expect(JSON.stringify(issued.iceServers)).not.toContain('super-secret-key');
      expect(issued.backendNativeIceServers.some((s) => s.relayType === 'TurnUdp')).toBe(true);
    });

    it('issues Cloudflare TURN short-lived credentials and distinguishes auth failure cleanly', async () => {
      const cfEnv = {
        NODE_ENV: 'production',
        WEBRTC_TURN_PROVIDER: 'cloudflare',
        CLOUDFLARE_TURN_TOKEN_ID: 'cf-turn-token-1',
        CLOUDFLARE_TURN_API_TOKEN: 'cf-secret-api-token',
        WEBRTC_TURN_TTL_SECONDS: '600',
      };

      const issued = await issueSessionIceServers({
        sessionId: 'sess-cf-1',
        envVars: cfEnv,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            iceServers: [
              {
                urls: ['stun:stun.cloudflare.com:3478', 'turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:5349?transport=tcp'],
                username: 'temp-cf-user',
                credential: 'temp-cf-cred',
              },
            ],
          }),
        }),
      });
      expect(issued.configured).toBe(true);
      expect(issued.provider).toBe('cloudflare');
      expect(issued.iceServers[0].username).toBe('temp-cf-user');
      expect(JSON.stringify(issued)).not.toContain('cf-secret-api-token');

      await expect(
        issueSessionIceServers({
          sessionId: 'sess-cf-fail',
          envVars: cfEnv,
          fetchImpl: async () => ({ ok: false, status: 401 }),
        })
      ).rejects.toThrow(/authentication failed/i);
    });

    it('verifies TURN state honestly when not configured and records direct/srflx/relay candidate types', async () => {
      const unconf = await verifyTurnConnectivity({
        relayOnly: true,
        envVars: { NODE_ENV: 'development' },
      });
      expect(unconf.status).toBe(TURN_STATUSES.NOT_CONFIGURED);
      expect(unconf.relayCandidateGathered).toBe(false);

      const directPair = recordObservedCandidatePair({ localType: 'host', remoteType: 'host' });
      expect(directPair.connectionType).toBe('direct');
      const srflxPair = recordObservedCandidatePair({ localType: 'srflx', remoteType: 'host' });
      expect(srflxPair.connectionType).toBe('server_reflexive');
      const relayPair = recordObservedCandidatePair({ localType: 'relay', remoteType: 'relay' });
      expect(relayPair.connectionType).toBe('relay');
    });
  });

  describe('Redis Task Queue, Deduplication, Cancellation & Production Guard', () => {
    it('enforces multi-worker Redis strictness and verifies live Redis when running', async () => {
      const prevEnv = process.env.NODE_ENV;
      const prevStrict = process.env.MULTI_WORKER_PRODUCTION;
      const prevAllow = process.env.ALLOW_REDIS_IN_TESTS;

      process.env.NODE_ENV = 'production';
      process.env.MULTI_WORKER_PRODUCTION = 'true';
      process.env.ALLOW_REDIS_IN_TESTS = 'true';
      await expect(
        enqueueTask({ _id: `strict_${Date.now()}`, targetUrl: 'https://example.com', targetRegion: 'PK' })
      ).rejects.toThrow(/Redis task queue unavailable|multi-worker/i);

      process.env.NODE_ENV = prevEnv;
      process.env.MULTI_WORKER_PRODUCTION = prevStrict;

      expect(redisLive).toBe(true);
      {
        const prevHost = process.env.REDIS_HOST;
        const prevPort = process.env.REDIS_PORT;
        process.env.REDIS_HOST = '127.0.0.1';
        process.env.REDIS_PORT = '6379';
        const initRes = await initTaskQueue();
        expect(initRes.isRedis).toBe(true);
        expect(getIsRedisAvailable()).toBe(true);

        const taskId = `redis_probe_${Date.now()}`;
        const first = await enqueueTask({
          _id: taskId,
          targetUrl: 'https://example.com',
          serviceType: 'performance_testing',
          targetRegion: 'PK',
          executionLimit: 1,
          priority: 10,
          delayMs: 5000,
        }, { priority: 10, delayMs: 5000 });
        expect(first.queueType).toBe('redis-bullmq');

        const dup = await enqueueTask({ _id: taskId, targetUrl: 'https://example.com', targetRegion: 'PK' });
        expect(dup.deduplicated).toBe(true);

        const cancel = await cancelQueuedTask(taskId);
        expect(cancel.removed).toBe(true);

        const diag = await getQueueDiagnostics({ refreshPing: true });
        expect(diag.connected).toBe(true);
        expect(diag.provider).toBe('redis-bullmq');

        process.env.REDIS_HOST = prevHost;
        process.env.REDIS_PORT = prevPort;
      }
      process.env.ALLOW_REDIS_IN_TESTS = prevAllow;
    });
  });

  describe('ML Ranking Readiness, Allocation Evidence & Fallback', () => {
    it('records allocationMetadata cleanly in analytical fallback and verifies live ML service when running', async () => {
      setGeoIpLookupForTesting(() => ({ country: { iso_code: 'PK', names: { en: 'Pakistan' } } }));
      mlNode = await NodeDevice.create({
        userId: clientUser._id,
        deviceName: 'Infra Test Node',
        deviceId: `infra_dev_${Date.now()}`,
        region: 'PK',
        countryCode: 'PK',
        countryName: 'Pakistan',
        egressCountryCode: 'PK',
        egressCountryName: 'Pakistan',
        egressVerified: true,
        egressDetectionMethod: 'backend_http_egress',
        egressConnectionClass: 'direct',
        egressDetectedAt: new Date(),
        egressExpiresAt: new Date(Date.now() + 600000),
        status: 'active',
        bandwidthLimitMB: 2048,
        usedBandwidthMB: 10,
        maxConcurrentTasks: 2,
        currentActiveTasks: 0,
        healthScore: 0.99,
        reliabilityScore: 99,
        successRate: 100,
        latencyMs: 25,
        lastSeenAt: new Date(),
      });
      mlSock = {
        id: `fake-socket-infra-${Date.now()}`,
        user: clientUser,
        node: mlNode,
        join: () => {},
        emit: () => {},
        disconnect: () => {},
      };
      await connectNode(mlSock, mlNode);
      await NodeDevice.findByIdAndUpdate(mlNode._id, {
        $set: {
          status: 'active',
          region: 'PK',
          countryCode: 'PK',
          countryName: 'Pakistan',
          egressCountryCode: 'PK',
          egressCountryName: 'Pakistan',
          egressVerified: true,
          egressDetectionMethod: 'backend_http_egress',
          geoDetectionMethod: 'backend_http_egress',
          geoConfidence: 'high',
          egressConnectionClass: 'direct',
          egressDetectedAt: new Date(),
          egressExpiresAt: new Date(Date.now() + 600000),
          lastSeenAt: new Date(),
        },
      });

      const fallbackRes = await rankEligibleNodes('PK', { enableMl: false, enableShadowMl: false });
      expect(fallbackRes.source).toBe('JS fallback');
      expect(fallbackRes.allocationMetadata).toMatchObject({
        rankingEngine: 'analytical_js_fallback',
        eligibleCandidateCount: 1,
        selectedNodeId: mlNode._id.toString(),
      });
      expect(typeof fallbackRes.allocationMetadata.selectionExplanation).toBe('string');

      expect(mlLive).toBe(true);
      const probe = await probeMlReadiness('http://127.0.0.1:5001');
      expect(probe.reachable).toBe(true);
      expect(probe.ready).toBe(true);
      expect(probe.modelLoaded).toBe(true);
      expect(probe.readyForProduction).toBe(false);

      const mlRes = await rankEligibleNodes('PK', {
        enableMl: true,
        mlServiceUrl: 'http://127.0.0.1:5001',
        timeoutMs: 8000,
      });
      expect(mlRes.source).toBe('ML');
      expect(mlRes.allocationMetadata.rankingEngine).toBe('ml_service');
      expect(mlRes.allocationMetadata.modelVersion).toBe('1.0.0-synthetic-validated');

      const diag = await testMlRankingService();
      expect(diag.ok).toBe(true);
    });
  });

  describe('SMTP Email Capture (Mailpit), Gmail STARTTLS, Deduplication & Templates', () => {
    it('parses Gmail SMTP settings cleanly, strips App Password spaces in memory, enforces STARTTLS, and never leaks secrets', async () => {
      const prev = {
        SMTP_ENABLED: process.env.SMTP_ENABLED,
        SMTP_HOST: process.env.SMTP_HOST,
        SMTP_PORT: process.env.SMTP_PORT,
        SMTP_USER: process.env.SMTP_USER,
        SMTP_PASS: process.env.SMTP_PASS,
        SMTP_FROM: process.env.SMTP_FROM,
        SMTP_FROM_NAME: process.env.SMTP_FROM_NAME,
        SMTP_SECURE: process.env.SMTP_SECURE,
        SMTP_REQUIRE_TLS: process.env.SMTP_REQUIRE_TLS,
      };
      try {
        process.env.SMTP_ENABLED = 'true';
        process.env.SMTP_HOST = 'smtp.gmail.com';
        process.env.SMTP_PORT = '587';
        process.env.SMTP_USER = 'sender@example.com';
        process.env.SMTP_PASS = 'abcd efgh ijkl mnop';
        process.env.SMTP_FROM = '"NetShare <sender@example.com>"';
        process.env.SMTP_FROM_NAME = 'NetShare';
        process.env.SMTP_SECURE = 'false';
        process.env.SMTP_REQUIRE_TLS = 'true';

        const settings = getEffectiveSmtpSettings();
        expect(settings.mode).toBe('smtp_provider');
        expect(settings.provider).toBe('gmail');
        expect(settings.secure).toBe(false);
        expect(settings.requireTls).toBe(true);
        expect(settings.pass).toBe('abcdefghijklmnop');
        expect(settings.from).toBe('"NetShare" <sender@example.com>');
        expect(settings.fromEmail).toBe('sender@example.com');

        const { getEmailDiagnostics } = await import('../services/emailService.js');
        const diag = getEmailDiagnostics();
        expect(diag.provider).toBe('gmail');
        expect(diag.requireTls).toBe(true);
        expect(JSON.stringify(diag)).not.toContain('abcdefghijklmnop');
        expect(JSON.stringify(diag)).not.toContain('abcd efgh');

        const adminRes = await request(app)
          .get('/api/admin/infrastructure')
          .set('Authorization', `Bearer ${adminToken}`);
        expect(adminRes.status).toBe(200);
        const smtpCard = adminRes.body.infrastructure.find((item) => item.id === 'email_smtp');
        expect(smtpCard.statusLabel).toContain('Gmail SMTP');
        expect(JSON.stringify(smtpCard)).not.toContain('abcdefghijklmnop');
      } finally {
        for (const [k, v] of Object.entries(prev)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    });

    it('rejects false email dispatch success when SMTP is disabled or misconfigured on strict test', async () => {
      const prevEnabled = process.env.SMTP_ENABLED;
      const prevHost = process.env.SMTP_HOST;
      try {
        process.env.SMTP_ENABLED = 'false';
        process.env.SMTP_HOST = '';
        const verifyRes = await verifySmtpConnection();
        expect(verifyRes.ok).toBe(false);
        await expect(sendAdminTestEmail('admin@netshare.local')).rejects.toThrow(/disabled|incomplete/i);

        const adminTestRes = await request(app)
          .post('/api/admin/infrastructure/test-email')
          .set('Authorization', `Bearer ${adminToken}`);
        expect(adminTestRes.status).toBe(503);
        expect(adminTestRes.body.verification.ok).toBe(false);
      } finally {
        if (prevEnabled === undefined) delete process.env.SMTP_ENABLED;
        else process.env.SMTP_ENABLED = prevEnabled;
        if (prevHost === undefined) delete process.env.SMTP_HOST;
        else process.env.SMTP_HOST = prevHost;
      }
    });

    it('captures test, OTP, security, research completion, order and payout emails in Mailpit when running locally', async () => {
      if (!mailpitLive) return;

      const prevEnabled = process.env.SMTP_ENABLED;
      const prevHost = process.env.SMTP_HOST;
      const prevPort = process.env.SMTP_PORT;
      process.env.SMTP_ENABLED = 'true';
      process.env.SMTP_HOST = '127.0.0.1';
      process.env.SMTP_PORT = '1025';

      const settings = getEffectiveSmtpSettings();
      expect(settings.mode).toBe('development_capture');

      const verifyRes = await verifySmtpConnection();
      expect(verifyRes.ok).toBe(true);

      const uniqueTag = `otp_${Date.now()}@netshare.local`;
      const otpRes = await sendOtpEmail(uniqueTag, '654321', 'signup');
      expect(otpRes.acceptedBySmtp).toBe(true);
      await sendAdminTestEmail(adminUser.email);

      const { sendSecurityNotificationEmail } = await import('../services/emailService.js');
      const secRes = await sendSecurityNotificationEmail(clientUser.email, {
        title: 'Password Changed',
        message: 'Your NetShare account password was updated.',
        eventType: 'password_changed',
      });
      expect(secRes.acceptedBySmtp).toBe(true);

      const waitForAcceptedEmail = async (notificationId) => {
        for (let attempt = 0; attempt < 25; attempt += 1) {
          const fresh = await Notification.findById(notificationId).lean();
          if (fresh?.emailStatus === 'accepted') return fresh;
          if (fresh?.emailStatus === 'failed') return fresh;
          await new Promise((r) => setTimeout(r, 80));
        }
        return Notification.findById(notificationId).lean();
      };

      const researchNote = await notifyAndPush({
        userId: clientUser._id,
        eventKey: `intelligence:proj_${Date.now()}:completed:5`,
        type: 'intelligence_completed',
        title: 'Research Collection Complete',
        relatedType: 'intelligence_project',
        message: 'Collected 5 documents for Market Intelligence.',
      });
      const persistedResearch = await waitForAcceptedEmail(researchNote._id);
      expect(persistedResearch?.emailStatus).toBe('accepted');

      const orderNote = await notifyAndPush({
        userId: clientUser._id,
        eventKey: `order:paid:test_${Date.now()}`,
        type: 'order_status',
        title: 'Marketplace Order Confirmed',
        relatedType: 'order',
        message: 'Order NS-ORD-TEST paid with 100 credits.',
      });
      const persistedOrder = await waitForAcceptedEmail(orderNote._id);
      expect(persistedOrder?.emailStatus).toBe('accepted');

      const noteDoc = await notifyAndPush({
        userId: clientUser._id,
        eventKey: `withdrawal:test_${Date.now()}:processed`,
        type: 'withdrawal_status',
        title: 'Withdrawal Settled',
        relatedType: 'withdrawal',
        message: 'Your withdrawal payout has been processed.',
      });
      const persistedWithdrawal = await waitForAcceptedEmail(noteDoc._id);
      expect(persistedWithdrawal?.emailStatus).toBe('accepted');
      // Duplicate retry must be ignored atomically
      const dupRetry = await dispatchNotificationEmailOnce(noteDoc);
      expect(dupRetry).toBeNull();

      // Verify Mailpit actually received the emails
      const mpRes = await fetch(`http://127.0.0.1:8025/api/v1/search?query=${encodeURIComponent(uniqueTag)}`);
      expect(mpRes.ok).toBe(true);
      const mpJson = await mpRes.json();
      expect(mpJson.total).toBeGreaterThanOrEqual(1);

      process.env.SMTP_ENABLED = prevEnabled;
      process.env.SMTP_HOST = prevHost;
      process.env.SMTP_PORT = prevPort;
    });
  });

  describe('Health Endpoints & Admin Infrastructure API', () => {
    it('enforces admin RBAC and exposes sanitized infrastructure diagnostics on /health/ready and /api/admin/infrastructure', async () => {
      const liveRes = await request(app).get('/health/live');
      expect(liveRes.status).toBe(200);
      expect(liveRes.body.status).toBe('alive');

      const readyRes = await request(app).get('/health/ready');
      expect([200, 503]).toContain(readyRes.status);
      expect(readyRes.body.integrations).toHaveProperty('turn');
      expect(readyRes.body.integrations).toHaveProperty('redis');
      expect(readyRes.body.integrations).toHaveProperty('ml');
      expect(readyRes.body.integrations).toHaveProperty('smtp');

      const nonAdmin = await request(app)
        .get('/api/admin/infrastructure')
        .set('Authorization', `Bearer ${clientToken}`);
      expect(nonAdmin.status).toBe(403);

      const adminRes = await request(app)
        .get('/api/admin/infrastructure')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(adminRes.status).toBe(200);
      expect(adminRes.body.infrastructure).toHaveLength(5);
      expect(JSON.stringify(adminRes.body)).not.toContain('cf-secret');
    });

    it('supports HTTPS Email API (Resend/Brevo) for PaaS environments without SMTP ports', async () => {
      const prevProvider = process.env.EMAIL_PROVIDER;
      const prevKey = process.env.EMAIL_API_KEY;
      const prevFrom = process.env.EMAIL_FROM;
      const origFetch = globalThis.fetch;
      try {
        process.env.EMAIL_PROVIDER = 'resend';
        process.env.EMAIL_API_KEY = 're_test_key_placeholder';
        process.env.EMAIL_FROM = 'NetShare <noreply@example.com>';

        const settings = getEffectiveSmtpSettings();
        expect(settings.transportType).toBe('https_api');
        expect(settings.provider).toBe('resend');
        expect(settings.configured).toBe(true);
        expect(settings.port).toBe(443);

        const calls = [];
        globalThis.fetch = async (url, init) => {
          calls.push({ url, init });
          return new Response(JSON.stringify({ id: 'msg_resend_123' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        };

        const { sendOtpEmail } = await import('../services/emailService.js');
        const sent = await sendOtpEmail('user@example.com', '654321', 'signup', { strictDelivery: true });
        expect(sent.acceptedBySmtp).toBe(true);
        expect(sent.provider).toBe('resend');
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('https://api.resend.com/emails');
      } finally {
        globalThis.fetch = origFetch;
        if (prevProvider === undefined) delete process.env.EMAIL_PROVIDER;
        else process.env.EMAIL_PROVIDER = prevProvider;
        if (prevKey === undefined) delete process.env.EMAIL_API_KEY;
        else process.env.EMAIL_API_KEY = prevKey;
        if (prevFrom === undefined) delete process.env.EMAIL_FROM;
        else process.env.EMAIL_FROM = prevFrom;
      }
    });
  });
});
