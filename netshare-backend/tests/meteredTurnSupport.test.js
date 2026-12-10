import { afterEach, describe, expect, it } from 'vitest';
import { buildIceConfig } from '../config/env.js';
import {
  issueSessionIceServers,
  resetTurnDiagnosticsForTest,
  verifyTurnConnectivity,
  TURN_STATUSES,
} from '../services/webrtcTurnService.js';
import { createPeer, getPeerDiagnostics, closePeer } from '../services/webrtcPeerService.js';

describe('Metered TURN Support, Direct P2P Preference & Credential Safety', () => {
  afterEach(() => {
    resetTurnDiagnosticsForTest();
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
});
