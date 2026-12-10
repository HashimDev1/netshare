import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import generateToken from '../utils/generateToken.js';
import { buildIceConfig } from '../config/env.js';
import User from '../models/User.js';
import adminRoutes from '../routes/adminRoutes.js';
import healthRoutes from '../routes/healthRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import {
  issueSessionIceServers,
  resetTurnDiagnosticsForTest,
  verifyTurnConnectivity,
  TURN_STATUSES,
} from '../services/webrtcTurnService.js';
import { createPeer, getPeerDiagnostics, closePeer } from '../services/webrtcPeerService.js';

describe('Metered TURN Support, Direct P2P Preference & Credential Safety', () => {
  const origFetch = globalThis.fetch;
  let adminApp;
  let adminUser;
  let adminToken;

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/netshare_audit_test_db');
    }
    await User.init();
    adminUser = await User.create({
      name: 'Metered Infra Admin',
      email: `metered_admin_${Date.now()}@netshare.local`,
      password: 'Password123!',
      role: 'admin',
      isVerified: true,
    });
    adminToken = generateToken(adminUser);
    adminApp = express();
    adminApp.use(express.json());
    adminApp.use('/health', healthRoutes);
    adminApp.use('/api/admin', adminRoutes);
    adminApp.use(errorHandler);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    globalThis.fetch = origFetch;
    resetTurnDiagnosticsForTest();
  });

  afterAll(async () => {
    if (adminUser?._id) {
      await User.deleteOne({ _id: adminUser._id }).catch(() => {});
    }
  });

  it('supports static Metered free-plan URLs (UDP + TCP + TLS) while preserving STUN-first P2P preference', async () => {
    const meteredSecretUser = 'metered_static_user_123';
    const meteredSecretPass = 'metered_static_pass+=/99';

    const envVars = {
      NODE_ENV: 'production',
      WEBRTC_STUN_URLS: 'stun:stun.l.google.com:19302,stun:stun.relay.metered.ca:80',
      WEBRTC_TURN_PROVIDER: 'metered',
      WEBRTC_TURN_URL: [
        'turn:standard.relay.metered.ca:80',
        'turn:standard.relay.metered.ca:80?transport=tcp',
        'turn:standard.relay.metered.ca:443',
        'turns:standard.relay.metered.ca:443?transport=tcp',
      ].join(','),
      WEBRTC_TURN_USERNAME: meteredSecretUser,
      WEBRTC_TURN_CREDENTIAL: meteredSecretPass,
    };

    const ice = buildIceConfig(envVars);
    expect(ice.turnCapabilities).toMatchObject({
      configured: true,
      provider: 'metered',
      credentialMode: 'static_env',
      p2pPreferred: true,
      iceTransportPolicyDefault: 'all',
      totalTurnUrls: 4,
      udpTurnUrls: 2,
      tcpTlsTurnUrls: 2,
      backendUdpTurnSupported: true,
      backendTcpTlsSupported: false,
    });

    // STUN stays first so ICE prioritizes direct/STUN P2P before falling back to the 500MB TURN quota
    expect(ice.iceServersW3C[0]).toEqual({
      urls: ['stun:stun.l.google.com:19302', 'stun:stun.relay.metered.ca:80'],
    });
    expect(ice.iceServersW3C[1]).toMatchObject({
      urls: [
        'turn:standard.relay.metered.ca:80',
        'turn:standard.relay.metered.ca:80?transport=tcp',
        'turn:standard.relay.metered.ca:443',
        'turns:standard.relay.metered.ca:443?transport=tcp',
      ],
      username: meteredSecretUser,
      credential: meteredSecretPass,
    });

    // node-datachannel native peer accepts Metered TurnUdp entries safely
    const udpObjects = ice.backendNativeIceServers.filter((s) => typeof s === 'object');
    expect(udpObjects).toHaveLength(2);
    expect(udpObjects.map((u) => u.port)).toEqual([80, 443]);

    const peerId = `metered_static_peer_${Date.now()}`;
    createPeer(peerId, {}, { backendNativeIceServers: ice.backendNativeIceServers });
    expect(getPeerDiagnostics(peerId).state).toBe('created');
    closePeer(peerId, 'test_done');

    const issued = await issueSessionIceServers({
      sessionId: 'sess-metered-static-1',
      nodeId: 'node-pk-1',
      envVars,
    });
    expect(issued.configured).toBe(true);
    expect(issued.provider).toBe('metered');
    expect(issued.credentialMode).toBe('static_env');
    expect(issued.isTemporaryCredential).toBe(false);
    expect(issued.iceTransportPolicy).toBe('all');
    expect(issued.p2pPreferred).toBe(true);
    expect(issued.relayUrlsCount).toBe(4);
    expect(JSON.stringify(ice.turnCapabilities)).not.toContain(meteredSecretPass);
  });

  it('supports Metered dynamic Credential API without exposing METERED_TURN_API_KEY and classifies auth/network errors', async () => {
    const apiKeySecret = 'metered_secret_api_key_xyz';
    const envVars = {
      NODE_ENV: 'production',
      WEBRTC_STUN_URLS: 'stun:stun.l.google.com:19302',
      WEBRTC_TURN_PROVIDER: 'metered',
      METERED_APP_NAME: 'netshare-demo',
      METERED_TURN_API_KEY: apiKeySecret,
      METERED_TURN_REGION: 'global',
      WEBRTC_TURN_TTL_SECONDS: '1800',
    };

    const calls = [];
    const issued = await issueSessionIceServers({
      sessionId: 'sess-metered-api-1',
      nodeId: 'node-pk-2',
      envVars,
      fetchImpl: async (url) => {
        calls.push(String(url));
        return {
          ok: true,
          status: 200,
          json: async () => ([
            { urls: 'stun:stun.relay.metered.ca:80' },
            { urls: 'turn:standard.relay.metered.ca:80', username: 'dyn-u', credential: 'dyn-p' },
            { urls: 'turn:standard.relay.metered.ca:80?transport=tcp', username: 'dyn-u', credential: 'dyn-p' },
            { urls: 'turns:standard.relay.metered.ca:443?transport=tcp', username: 'dyn-u', credential: 'dyn-p' },
          ]),
        };
      },
    });

    expect(calls[0]).toContain('https://netshare-demo.metered.live/api/v1/turn/credentials');
    expect(calls[0]).toContain('region=global');
    expect(issued.configured).toBe(true);
    expect(issued.provider).toBe('metered');
    expect(issued.credentialMode).toBe('retrieved_api');
    expect(issued.isTemporaryCredential).toBe(false);
    expect(issued.expiresAt).toBeNull();
    expect(issued.iceTransportPolicy).toBe('all');
    expect(issued.p2pPreferred).toBe(true);
    expect(issued.iceServers[0]).toEqual({ urls: ['stun:stun.l.google.com:19302'] });
    expect(issued.backendNativeIceServers.some((s) => typeof s === 'object' && s.hostname === 'standard.relay.metered.ca' && s.port === 80 && s.relayType === 'TurnUdp')).toBe(true);
    expect(JSON.stringify(issued)).not.toContain(apiKeySecret);

    // 401/403 from Metered -> AUTHENTICATION_FAILED without leaking apiKey
    const authFailVerify = await verifyTurnConnectivity({
      relayOnly: true,
      envVars,
      fetchImpl: async () => ({ ok: false, status: 401 }),
    });
    expect(authFailVerify.status).toBe(TURN_STATUSES.AUTHENTICATION_FAILED);
    expect(authFailVerify.error).not.toContain(apiKeySecret);

    // Network failure -> PROVIDER_UNAVAILABLE without leaking apiKey
    let thrown = null;
    try {
      await issueSessionIceServers({
        sessionId: 'sess-metered-down',
        envVars,
        fetchImpl: async () => {
          throw new Error(`connect ETIMEDOUT apiKey=${apiKeySecret}`);
        },
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.turnStatus).toBe(TURN_STATUSES.PROVIDER_UNAVAILABLE);
    expect(thrown.message).not.toContain(apiKeySecret);
  });

  it('mints scoped temporary Metered credentials via secretKey without exposing METERED_TURN_SECRET_KEY', async () => {
    const secretKey = 'metered_master_secret_987';
    const envVars = {
      NODE_ENV: 'production',
      WEBRTC_STUN_URLS: 'stun:stun.relay.metered.ca:80',
      WEBRTC_TURN_PROVIDER: 'metered',
      METERED_APP_NAME: 'netshare-demo.metered.live',
      METERED_TURN_SECRET_KEY: secretKey,
      WEBRTC_TURN_URL: 'turn:standard.relay.metered.ca:80,turns:standard.relay.metered.ca:443?transport=tcp',
      WEBRTC_TURN_TTL_SECONDS: '7200',
    };

    const requests = [];
    const issued = await issueSessionIceServers({
      sessionId: 'sess-metered-eph-1',
      nodeId: 'node-pk-3',
      envVars,
      fetchImpl: async (url, init) => {
        requests.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
        return {
          ok: true,
          status: 201,
          json: async () => ({
            username: 'eph-user-temp',
            password: 'eph-pass-temp',
            expiryInSeconds: 7200,
          }),
        };
      },
    });

    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe('POST');
    expect(requests[0].url).toContain('https://netshare-demo.metered.live/api/v1/turn/credential');
    expect(requests[0].body).toMatchObject({ expiryInSeconds: 7200, label: 'sess-metered-eph-1' });
    expect(issued.provider).toBe('metered');
    expect(issued.credentialMode).toBe('ephemeral_secret_api');
    expect(issued.isTemporaryCredential).toBe(true);
    expect(issued.expiresAt).toEqual(expect.any(String));
    expect(issued.iceTransportPolicy).toBe('all');
    expect(issued.iceServers[1]).toMatchObject({
      urls: ['turn:standard.relay.metered.ca:80', 'turns:standard.relay.metered.ca:443?transport=tcp'],
      username: 'eph-user-temp',
      credential: 'eph-pass-temp',
    });
    expect(JSON.stringify(issued)).not.toContain(secretKey);
  });

  it('rejects incomplete or control-character Metered configurations without leaking secrets', () => {
    const secret = 'hidden_metered_key_444';
    expect(() =>
      buildIceConfig({
        NODE_ENV: 'production',
        WEBRTC_TURN_PROVIDER: 'metered',
      })
    ).toThrow(/Incomplete Metered TURN configuration/i);

    let caught = null;
    try {
      buildIceConfig({
        NODE_ENV: 'production',
        WEBRTC_TURN_PROVIDER: 'metered',
        METERED_APP_NAME: 'bad app with space',
        METERED_TURN_API_KEY: secret,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).not.toContain(secret);
  });

  it('detects exact production Metered dynamic API config without static TURN vars, supports global.relay.metered.ca URLs, and distinguishes 4 verification stages', async () => {
    const prodApiKey = 'priv_metered_prod_api_key_secret';
    const meteredUsername = 'metered_prod_u1';
    const meteredPassword = 'metered_prod_p1+=/';

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('WEBRTC_TURN_PROVIDER', 'metered');
    vi.stubEnv('METERED_APP_NAME', 'netshare-production');
    vi.stubEnv('METERED_TURN_API_KEY', prodApiKey);
    vi.stubEnv('WEBRTC_TURN_TTL_SECONDS', '3600');
    vi.stubEnv('WEBRTC_STUN_URLS', 'stun:stun.l.google.com:19302,stun:stun.relay.metered.ca:80');
    // Explicitly verify empty static TURN vars do NOT reject dynamic Metered mode
    vi.stubEnv('WEBRTC_TURN_URL', '');
    vi.stubEnv('WEBRTC_TURN_USERNAME', '');
    vi.stubEnv('WEBRTC_TURN_CREDENTIAL', '');

    const ice = buildIceConfig(process.env);
    expect(ice.turnCapabilities).toMatchObject({
      configured: true,
      provider: 'metered',
      credentialMode: 'retrieved_api',
      isTemporaryCredential: false,
      p2pPreferred: true,
      iceTransportPolicyDefault: 'all',
    });

    const meteredApiCalls = [];
    globalThis.fetch = async (url) => {
      meteredApiCalls.push(String(url));
      return new Response(
        JSON.stringify([
          { urls: 'stun:stun.relay.metered.ca:80' },
          { urls: 'turn:global.relay.metered.ca:80', username: meteredUsername, credential: meteredPassword },
          { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: meteredUsername, credential: meteredPassword },
          { urls: 'turn:global.relay.metered.ca:443', username: meteredUsername, credential: meteredPassword },
          { urls: 'turns:global.relay.metered.ca:443?transport=tcp', username: meteredUsername, credential: meteredPassword },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    // Admin infrastructure GET probes Metered API retrieval and separates configured vs API retrieved vs relay allocated vs WebRTC verified
    const infraRes = await request(adminApp)
      .get('/api/admin/infrastructure')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(infraRes.status).toBe(200);
    expect(meteredApiCalls[0]).toBe(
      `https://netshare-production.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(prodApiKey)}`
    );

    const turnCard = infraRes.body.infrastructure.find((item) => item.id === 'webrtc_turn');
    expect(turnCard).toMatchObject({
      health: 'api_retrieved',
      providerConfigured: true,
      apiRetrievalVerified: true,
      relayAllocationVerified: false,
      relayConnectivityVerified: false,
    });
    expect(turnCard.statusLabel).toContain('API Ready (metered');
    expect(turnCard.diagnostics).toMatchObject({
      configured: true,
      provider: 'metered',
      credentialMode: 'retrieved_api',
      retrievedRelayUrlsCount: 4,
      udpTurnUrls: 2,
      tcpTlsTurnUrls: 2,
      backendUdpTurnSupported: true,
      p2pPreferred: true,
    });
    expect(JSON.stringify(infraRes.body)).not.toContain(prodApiKey);
    expect(JSON.stringify(infraRes.body)).not.toContain(meteredPassword);

    // /health/ready reflects non-not_configured Metered TURN and turnStages cleanly without secrets
    const readyRes = await request(adminApp).get('/health/ready');
    expect(readyRes.body.integrations.turn).toBe('api_retrieved');
    expect(readyRes.body.integrations.turnStages).toMatchObject({
      provider: 'metered',
      credentialMode: 'retrieved_api',
      providerConfigured: true,
      apiRetrievalVerified: true,
      relayAllocationVerified: false,
      relayConnectivityVerified: false,
    });
    expect(JSON.stringify(readyRes.body)).not.toContain(prodApiKey);

    // Issue session ICE config for global.relay.metered.ca and confirm node-datachannel & Android formats
    const issued = await issueSessionIceServers({
      sessionId: 'sess-global-metered',
      nodeId: 'node-pk-global',
    });
    expect(issued.iceTransportPolicy).toBe('all');
    expect(issued.backendNativeIceServers.filter((x) => typeof x === 'object')).toEqual([
      { hostname: 'global.relay.metered.ca', port: 80, username: meteredUsername, password: meteredPassword, relayType: 'TurnUdp' },
      { hostname: 'global.relay.metered.ca', port: 443, username: meteredUsername, password: meteredPassword, relayType: 'TurnUdp' },
    ]);
    const peerId = `metered_global_peer_${Date.now()}`;
    createPeer(peerId, {}, { backendNativeIceServers: issued.backendNativeIceServers });
    expect(getPeerDiagnostics(peerId).state).toBe('created');
    closePeer(peerId, 'test_done');

    // Admin Test TURN endpoint supports Metered (never rejects as not_configured) and isolates API retrieval vs relay failure cleanly
    const testTurnRes = await request(adminApp)
      .post('/api/admin/infrastructure/test-turn')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ relayOnly: true });
    expect(testTurnRes.status).toBe(200);
    expect(testTurnRes.body.verification.status).not.toBe(TURN_STATUSES.NOT_CONFIGURED);
    expect(testTurnRes.body.verification.provider).toBe('metered');
    expect(testTurnRes.body.verification.providerConfigured).toBe(true);
    expect(testTurnRes.body.verification.apiRetrievalVerified).toBe(true);
    expect(JSON.stringify(testTurnRes.body)).not.toContain(prodApiKey);
    expect(JSON.stringify(testTurnRes.body)).not.toContain(meteredPassword);
  }, 15000);
});
