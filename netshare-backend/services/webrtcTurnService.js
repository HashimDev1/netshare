import crypto from 'node:crypto';
import { PeerConnection } from 'node-datachannel';
import config, { buildIceConfig, parseTurnUri } from '../config/env.js';
import logger from '../lib/logger.js';

export const TURN_STATUSES = {
  NOT_CONFIGURED: 'not_configured',
  CONFIGURED_UNVERIFIED: 'configured_unverified',
  AUTHENTICATION_FAILED: 'authentication_failed',
  RELAY_ALLOCATION_FAILED: 'relay_allocation_failed',
  RELAY_CANDIDATE_AVAILABLE: 'relay_candidate_available',
  RELAY_VERIFIED: 'relay_verified',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
};

const turnState = {
  latestStatus: null,
  latestVerification: null,
  lastRelayVerifiedAt: null,
  lastCredentialIssuedAt: null,
  credentialExpiresAt: null,
  observedConnectionTypes: new Set(),
  lastCandidatePair: null,
  cloudflareCache: null,
  meteredCache: null,
};

const mapCandidateType = (rawType) => {
  const clean = String(rawType || '').trim().toLowerCase();
  if (clean === 'relay') return 'relay';
  if (clean === 'srflx' || clean === 'prflx') return 'server_reflexive';
  if (clean === 'host') return 'direct';
  return 'unknown';
};

export const extractCandidateTypeFromSdpLine = (candidateLine) => {
  const match = /\btyp\s+(host|srflx|prflx|relay)\b/i.exec(String(candidateLine || ''));
  return match ? match[1].toLowerCase() : null;
};

export const recordObservedCandidatePair = (pair = {}) => {
  const localType = pair.localType || extractCandidateTypeFromSdpLine(pair.localCandidate) || 'unknown';
  const remoteType = pair.remoteType || extractCandidateTypeFromSdpLine(pair.remoteCandidate) || 'unknown';
  const resolved = localType === 'relay' || remoteType === 'relay'
    ? 'relay'
    : (localType === 'srflx' || remoteType === 'srflx' || localType === 'prflx' || remoteType === 'prflx'
      ? 'server_reflexive'
      : (localType === 'host' && remoteType === 'host' ? 'direct' : 'unknown'));

  if (resolved !== 'unknown') {
    turnState.observedConnectionTypes.add(resolved);
  }
  if (resolved === 'relay') {
    turnState.lastRelayVerifiedAt = new Date().toISOString();
    turnState.latestStatus = TURN_STATUSES.RELAY_VERIFIED;
  }
  turnState.lastCandidatePair = {
    connectionType: resolved,
    localCandidateType: localType,
    remoteCandidateType: remoteType,
    observedAt: new Date().toISOString(),
  };
  return turnState.lastCandidatePair;
};

/**
 * Generates RFC 5766 / Coturn time-limited HMAC-SHA1 credentials without exposing staticAuthSecret.
 */
export const mintCoturnCredentials = ({ identity, secret, ttlSeconds = 3600, nowSeconds = Math.floor(Date.now() / 1000) }) => {
  const expiry = nowSeconds + Math.max(60, Math.min(86400, Number(ttlSeconds) || 3600));
  const safeId = String(identity || 'peer').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 48) || 'peer';
  const username = `${expiry}:${safeId}`;
  const credential = crypto.createHmac('sha1', String(secret)).update(username).digest('base64');
  return {
    username,
    credential,
    expiresAt: new Date(expiry * 1000).toISOString(),
    ttlSeconds: expiry - nowSeconds,
  };
};

const toNativeBackendServers = (iceServersW3C = [], baseStunUrls = []) => {
  const nativeList = [...baseStunUrls];
  const relayMeta = [];
  const transports = new Set();

  for (const entry of iceServersW3C) {
    const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    const username = typeof entry.username === 'string' ? entry.username : '';
    const credential = typeof entry.credential === 'string' ? entry.credential : '';

    for (const rawUrl of urls) {
      if (typeof rawUrl !== 'string') continue;
      if (/^stuns?:/i.test(rawUrl)) {
        if (!nativeList.includes(rawUrl)) nativeList.push(rawUrl);
        continue;
      }
      if (/^turns?:/i.test(rawUrl) && username && credential) {
        try {
          const parsed = parseTurnUri(rawUrl);
          relayMeta.push(parsed);
          transports.add(parsed.scheme === 'turns' ? 'tls' : parsed.transport);
          if (parsed.backendUdpSupported) {
            nativeList.push({
              hostname: parsed.hostname,
              port: parsed.port,
              username,
              password: credential,
              relayType: 'TurnUdp',
            });
          }
        } catch {
          // Skip malformed URL safely
        }
      }
    }
  }

  return {
    nativeList,
    relayUrlsCount: relayMeta.length,
    udpCount: relayMeta.filter((r) => r.backendUdpSupported).length,
    tcpTlsCount: relayMeta.filter((r) => !r.backendUdpSupported).length,
    transportsSupported: [...transports],
  };
};

/**
 * Issues temporary or configured ICE server credentials for an authorized WebRTC session.
 * Never returns long-lived static secrets or API tokens.
 */
export const issueSessionIceServers = async ({
  sessionId = '',
  nodeId = '',
  relayOnly = false,
  envVars = null,
  fetchImpl = fetch,
} = {}) => {
  const ice = envVars ? buildIceConfig(envVars) : {
    iceServersW3C: config.webrtc.iceServers,
    backendNativeIceServers: config.webrtc.backendNativeIceServers,
    turnCapabilities: config.webrtc.turnCapabilities,
    turnProviderConfig: config.webrtc.turnProviderConfig,
    turnConfig: config.webrtc.turnConfig,
  };

  const provider = ice.turnCapabilities?.provider || ice.turnProviderConfig?.provider || 'none';
  const stunUrls = ice.turnProviderConfig?.stunUrls || [];

  if (!ice.turnCapabilities?.configured || provider === 'none') {
    return {
      configured: false,
      provider: 'none',
      status: TURN_STATUSES.NOT_CONFIGURED,
      iceServers: ice.iceServersW3C,
      backendNativeIceServers: ice.backendNativeIceServers,
      iceTransportPolicy: 'all',
      expiresAt: null,
      transportsSupported: [],
    };
  }

  if (provider === 'coturn') {
    const secret = ice.turnProviderConfig?.staticAuthSecret;
    if (!secret || !ice.turnConfig?.urls?.length) {
      return {
        configured: false,
        provider: 'coturn',
        status: TURN_STATUSES.NOT_CONFIGURED,
        iceServers: ice.iceServersW3C,
        backendNativeIceServers: ice.backendNativeIceServers,
        iceTransportPolicy: 'all',
        expiresAt: null,
        transportsSupported: [],
      };
    }

    const identity = sessionId || nodeId || `ns_${crypto.randomUUID().slice(0, 8)}`;
    const minted = mintCoturnCredentials({
      identity,
      secret,
      ttlSeconds: ice.turnProviderConfig?.ttlSeconds || 3600,
    });
    const w3c = [
      ...(stunUrls.length ? [{ urls: stunUrls }] : []),
      {
        urls: ice.turnConfig.urls.length === 1 ? ice.turnConfig.urls[0] : ice.turnConfig.urls,
        username: minted.username,
        credential: minted.credential,
      },
    ];
    const nativeInfo = toNativeBackendServers(w3c, stunUrls);
    if (!envVars) {
      turnState.lastCredentialIssuedAt = new Date().toISOString();
      turnState.credentialExpiresAt = minted.expiresAt;
    }

    return {
      configured: true,
      provider: 'coturn',
      status: TURN_STATUSES.CONFIGURED_UNVERIFIED,
      iceServers: w3c,
      backendNativeIceServers: nativeInfo.nativeList,
      iceTransportPolicy: relayOnly ? 'relay' : 'all',
      expiresAt: minted.expiresAt,
      transportsSupported: nativeInfo.transportsSupported,
      relayUrlsCount: nativeInfo.relayUrlsCount,
    };
  }

  if (provider === 'cloudflare') {
    const tokenId = ice.turnProviderConfig?.cloudflareTokenId;
    const apiToken = ice.turnProviderConfig?.cloudflareApiToken;
    const ttl = ice.turnProviderConfig?.ttlSeconds || 3600;
    if (!tokenId || !apiToken) {
      return {
        configured: false,
        provider: 'cloudflare',
        status: TURN_STATUSES.NOT_CONFIGURED,
        iceServers: ice.iceServersW3C,
        backendNativeIceServers: ice.backendNativeIceServers,
        iceTransportPolicy: 'all',
        expiresAt: null,
        transportsSupported: [],
      };
    }

    const nowMs = Date.now();
    if (!envVars && turnState.cloudflareCache && turnState.cloudflareCache.expiresAtMs - 60_000 > nowMs) {
      const cached = turnState.cloudflareCache;
      return {
        configured: true,
        provider: 'cloudflare',
        status: turnState.latestStatus || TURN_STATUSES.CONFIGURED_UNVERIFIED,
        iceServers: cached.iceServers,
        backendNativeIceServers: cached.backendNativeIceServers,
        iceTransportPolicy: relayOnly ? 'relay' : 'all',
        expiresAt: new Date(cached.expiresAtMs).toISOString(),
        transportsSupported: cached.transportsSupported,
        relayUrlsCount: cached.relayUrlsCount,
      };
    }

    const endpoint = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(tokenId)}/credentials/generate-ice-servers`;
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      if (!envVars) turnState.latestStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
      const error = new Error(`Cloudflare TURN provider unreachable: ${err.message}`);
      error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
      throw error;
    }

    if (response.status === 401 || response.status === 403) {
      if (!envVars) turnState.latestStatus = TURN_STATUSES.AUTHENTICATION_FAILED;
      const error = new Error(`Cloudflare TURN authentication failed (HTTP ${response.status})`);
      error.turnStatus = TURN_STATUSES.AUTHENTICATION_FAILED;
      throw error;
    }
    if (!response.ok) {
      if (!envVars) turnState.latestStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
      const error = new Error(`Cloudflare TURN API error (HTTP ${response.status})`);
      error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
      throw error;
    }

    const body = await response.json();
    const rawServers = Array.isArray(body?.iceServers) ? body.iceServers : (body?.iceServers ? [body.iceServers] : []);
    if (rawServers.length === 0) {
      if (!envVars) turnState.latestStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
      const error = new Error('Cloudflare TURN returned empty iceServers');
      error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
      throw error;
    }

    const mergedW3C = [
      ...(stunUrls.length ? [{ urls: stunUrls }] : []),
      ...rawServers,
    ];
    const nativeInfo = toNativeBackendServers(mergedW3C, stunUrls);
    const expiresAtMs = nowMs + ttl * 1000;
    const expiresAtIso = new Date(expiresAtMs).toISOString();

    if (!envVars) {
      turnState.lastCredentialIssuedAt = new Date(nowMs).toISOString();
      turnState.credentialExpiresAt = expiresAtIso;
      turnState.cloudflareCache = {
        iceServers: mergedW3C,
        backendNativeIceServers: nativeInfo.nativeList,
        transportsSupported: nativeInfo.transportsSupported,
        relayUrlsCount: nativeInfo.relayUrlsCount,
        expiresAtMs,
      };
    }

    return {
      configured: true,
      provider: 'cloudflare',
      status: TURN_STATUSES.CONFIGURED_UNVERIFIED,
      iceServers: mergedW3C,
      backendNativeIceServers: nativeInfo.nativeList,
      iceTransportPolicy: relayOnly ? 'relay' : 'all',
      expiresAt: expiresAtIso,
      transportsSupported: nativeInfo.transportsSupported,
      relayUrlsCount: nativeInfo.relayUrlsCount,
    };
  }

  if (provider === 'metered' && (ice.turnProviderConfig?.meteredApiKey || ice.turnProviderConfig?.meteredSecretKey)) {
    const appHost = ice.turnProviderConfig.meteredAppHost;
    const apiKey = ice.turnProviderConfig.meteredApiKey;
    const secretKey = ice.turnProviderConfig.meteredSecretKey;
    const region = ice.turnProviderConfig.meteredRegion;
    const ttl = ice.turnProviderConfig?.ttlSeconds || 3600;
    const credentialMode = secretKey ? 'ephemeral_secret_api' : 'retrieved_api';

    if (!appHost || (!apiKey && !secretKey)) {
      return {
        configured: false,
        provider: 'metered',
        credentialMode: 'none',
        isTemporaryCredential: false,
        p2pPreferred: true,
        status: TURN_STATUSES.NOT_CONFIGURED,
        iceServers: ice.iceServersW3C,
        backendNativeIceServers: ice.backendNativeIceServers,
        iceTransportPolicy: 'all',
        expiresAt: null,
        transportsSupported: [],
      };
    }

    const nowMs = Date.now();
    if (!envVars && turnState.meteredCache && turnState.meteredCache.expiresAtMs - 60_000 > nowMs) {
      const cached = turnState.meteredCache;
      return {
        configured: true,
        provider: 'metered',
        credentialMode: cached.credentialMode,
        isTemporaryCredential: Boolean(cached.isTemporaryCredential),
        p2pPreferred: !relayOnly,
        status: turnState.latestStatus || TURN_STATUSES.CONFIGURED_UNVERIFIED,
        iceServers: cached.iceServers,
        backendNativeIceServers: cached.backendNativeIceServers,
        iceTransportPolicy: relayOnly ? 'relay' : 'all',
        expiresAt: cached.isTemporaryCredential ? new Date(cached.expiresAtMs).toISOString() : null,
        transportsSupported: cached.transportsSupported,
        relayUrlsCount: cached.relayUrlsCount,
      };
    }

    const scrubSecret = (msg) => {
      let clean = String(msg || 'Metered TURN request failed');
      if (apiKey) clean = clean.split(apiKey).join('[redacted]');
      if (secretKey) clean = clean.split(secretKey).join('[redacted]');
      return clean;
    };

    let rawServers = [];
    let resolvedCredentialMode = credentialMode;

    if (secretKey) {
      const safeLabel = String(sessionId || nodeId || `ns_${crypto.randomUUID().slice(0, 8)}`)
        .replace(/[^a-zA-Z0-9_.-]/g, '')
        .slice(0, 48) || 'netshare-session';
      const mintEndpoint = `https://${appHost}/api/v1/turn/credential?secretKey=${encodeURIComponent(secretKey)}`;
      let mintRes;
      try {
        mintRes = await fetchImpl(mintEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expiryInSeconds: ttl, label: safeLabel }),
          signal: AbortSignal.timeout(5000),
        });
      } catch (err) {
        if (!envVars) turnState.latestStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        const error = new Error(`Metered TURN provider unreachable: ${scrubSecret(err.message)}`);
        error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        throw error;
      }

      if (mintRes.status === 401 || mintRes.status === 403) {
        if (!envVars) turnState.latestStatus = TURN_STATUSES.AUTHENTICATION_FAILED;
        const error = new Error(`Metered TURN authentication failed (HTTP ${mintRes.status})`);
        error.turnStatus = TURN_STATUSES.AUTHENTICATION_FAILED;
        throw error;
      }
      if (!mintRes.ok) {
        if (!envVars) turnState.latestStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        const error = new Error(`Metered TURN API error (HTTP ${mintRes.status})`);
        error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        throw error;
      }

      const mintBody = await mintRes.json();
      const mintedUser = typeof mintBody?.username === 'string' ? mintBody.username.trim() : '';
      const mintedPass = typeof mintBody?.password === 'string' ? mintBody.password.trim() : '';
      const mintedApiKey = typeof mintBody?.apiKey === 'string' ? mintBody.apiKey.trim() : '';

      if (!mintedUser || !mintedPass) {
        if (!envVars) turnState.latestStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        const error = new Error('Metered TURN returned incomplete temporary credentials');
        error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        throw error;
      }

      if (ice.turnConfig?.urls?.length) {
        rawServers = [
          {
            urls: ice.turnConfig.urls.length === 1 ? ice.turnConfig.urls[0] : ice.turnConfig.urls,
            username: mintedUser,
            credential: mintedPass,
          },
        ];
      } else if (mintedApiKey) {
        const regionQs = region ? `&region=${encodeURIComponent(region)}` : '';
        const listRes = await fetchImpl(
          `https://${appHost}/api/v1/turn/credentials?apiKey=${encodeURIComponent(mintedApiKey)}${regionQs}`,
          { signal: AbortSignal.timeout(5000) }
        ).catch((err) => {
          const error = new Error(`Metered TURN relay lookup failed: ${scrubSecret(err.message)}`);
          error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
          throw error;
        });
        if (!listRes.ok) {
          const error = new Error(`Metered TURN relay lookup failed (HTTP ${listRes.status})`);
          error.turnStatus = listRes.status === 401 || listRes.status === 403
            ? TURN_STATUSES.AUTHENTICATION_FAILED
            : TURN_STATUSES.PROVIDER_UNAVAILABLE;
          throw error;
        }
        const listBody = await listRes.json();
        rawServers = Array.isArray(listBody)
          ? listBody
          : (Array.isArray(listBody?.iceServers) ? listBody.iceServers : []);
      } else {
        rawServers = [
          {
            urls: [
              'turn:standard.relay.metered.ca:80',
              'turn:standard.relay.metered.ca:80?transport=tcp',
              'turn:standard.relay.metered.ca:443',
              'turns:standard.relay.metered.ca:443?transport=tcp',
            ],
            username: mintedUser,
            credential: mintedPass,
          },
        ];
      }
      resolvedCredentialMode = 'ephemeral_secret_api';
    } else {
      const regionQs = region ? `&region=${encodeURIComponent(region)}` : '';
      const credsEndpoint = `https://${appHost}/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}${regionQs}`;
      let response;
      try {
        response = await fetchImpl(credsEndpoint, { signal: AbortSignal.timeout(5000) });
      } catch (err) {
        if (!envVars) turnState.latestStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        const error = new Error(`Metered TURN provider unreachable: ${scrubSecret(err.message)}`);
        error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        throw error;
      }

      if (response.status === 401 || response.status === 403) {
        if (!envVars) turnState.latestStatus = TURN_STATUSES.AUTHENTICATION_FAILED;
        const error = new Error(`Metered TURN authentication failed (HTTP ${response.status})`);
        error.turnStatus = TURN_STATUSES.AUTHENTICATION_FAILED;
        throw error;
      }
      if (!response.ok) {
        if (!envVars) turnState.latestStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        const error = new Error(`Metered TURN API error (HTTP ${response.status})`);
        error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
        throw error;
      }

      const body = await response.json();
      rawServers = Array.isArray(body) ? body : (Array.isArray(body?.iceServers) ? body.iceServers : []);
      // GET /api/v1/turn/credentials retrieves an existing credential's ICE servers (not temporary credential generation).
      resolvedCredentialMode = 'retrieved_api';
    }

    if (!Array.isArray(rawServers) || rawServers.length === 0) {
      if (!envVars) turnState.latestStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
      const error = new Error('Metered TURN returned empty iceServers');
      error.turnStatus = TURN_STATUSES.PROVIDER_UNAVAILABLE;
      throw error;
    }

    // Put STUN entries first so WebRTC prefers direct P2P (host / srflx) and minimizes TURN relay traffic.
    const mergedW3C = [
      ...(stunUrls.length ? [{ urls: stunUrls }] : []),
      ...rawServers,
    ];
    const nativeInfo = toNativeBackendServers(mergedW3C, stunUrls);
    const isTemporaryCredential = resolvedCredentialMode === 'ephemeral_secret_api';
    const expiresAtMs = nowMs + ttl * 1000;
    const expiresAtIso = isTemporaryCredential ? new Date(expiresAtMs).toISOString() : null;

    if (!envVars) {
      turnState.lastCredentialIssuedAt = new Date(nowMs).toISOString();
      turnState.credentialExpiresAt = expiresAtIso;
      turnState.meteredCache = {
        credentialMode: resolvedCredentialMode,
        isTemporaryCredential,
        iceServers: mergedW3C,
        backendNativeIceServers: nativeInfo.nativeList,
        transportsSupported: nativeInfo.transportsSupported,
        relayUrlsCount: nativeInfo.relayUrlsCount,
        expiresAtMs,
      };
    }

    return {
      configured: true,
      provider: 'metered',
      credentialMode: resolvedCredentialMode,
      isTemporaryCredential,
      p2pPreferred: !relayOnly,
      status: turnState.latestStatus || TURN_STATUSES.CONFIGURED_UNVERIFIED,
      iceServers: mergedW3C,
      backendNativeIceServers: nativeInfo.nativeList,
      iceTransportPolicy: relayOnly ? 'relay' : 'all',
      expiresAt: expiresAtIso,
      transportsSupported: nativeInfo.transportsSupported,
      relayUrlsCount: nativeInfo.relayUrlsCount,
    };
  }

  // Static configured TURN (supports WEBRTC_TURN_PROVIDER=metered or static)
  const nativeInfo = toNativeBackendServers(ice.iceServersW3C, stunUrls);
  if (!envVars) {
    turnState.lastCredentialIssuedAt = new Date().toISOString();
  }
  return {
    configured: true,
    provider,
    credentialMode: ice.turnCapabilities?.credentialMode || 'static_env',
    isTemporaryCredential: false,
    p2pPreferred: !relayOnly,
    status: turnState.latestStatus || TURN_STATUSES.CONFIGURED_UNVERIFIED,
    iceServers: ice.iceServersW3C,
    backendNativeIceServers: ice.backendNativeIceServers,
    iceTransportPolicy: relayOnly ? 'relay' : 'all',
    expiresAt: null,
    transportsSupported: nativeInfo.transportsSupported,
    relayUrlsCount: nativeInfo.relayUrlsCount,
  };
};

/**
 * Verifies real TURN relay candidate gathering + optional loopback WebRTC DataChannel
 * establishment (relay-only when requested) using node-datachannel.
 */
export const verifyTurnConnectivity = async ({
  relayOnly = true,
  timeoutMs = 7000,
  envVars = null,
  fetchImpl = fetch,
} = {}) => {
  const startedAt = new Date().toISOString();
  let issued;
  try {
    issued = await issueSessionIceServers({
      sessionId: `turn-verify-${Date.now()}`,
      relayOnly,
      envVars,
      fetchImpl,
    });
  } catch (err) {
    const status = err.turnStatus || TURN_STATUSES.PROVIDER_UNAVAILABLE;
    const verification = {
      status,
      provider: config.webrtc?.turnCapabilities?.provider || 'unknown',
      relayOnly,
      relayCandidateGathered: false,
      connectionEstablished: false,
      dataChannelVerified: false,
      selectedConnectionType: null,
      candidateTypesObserved: [],
      error: err.message,
      checkedAt: startedAt,
    };
    if (!envVars) {
      turnState.latestStatus = status;
      turnState.latestVerification = verification;
    }
    return verification;
  }

  if (!issued.configured) {
    const verification = {
      status: TURN_STATUSES.NOT_CONFIGURED,
      provider: 'none',
      relayOnly,
      relayCandidateGathered: false,
      connectionEstablished: false,
      dataChannelVerified: false,
      selectedConnectionType: null,
      candidateTypesObserved: [],
      error: 'No TURN provider configured; direct/STUN peer connectivity remains available.',
      checkedAt: startedAt,
    };
    if (!envVars) {
      turnState.latestStatus = TURN_STATUSES.NOT_CONFIGURED;
      turnState.latestVerification = verification;
    }
    return verification;
  }

  if (relayOnly && (!issued.backendNativeIceServers || !issued.backendNativeIceServers.some((s) => typeof s === 'object' && s.relayType === 'TurnUdp'))) {
    const verification = {
      status: TURN_STATUSES.RELAY_ALLOCATION_FAILED,
      provider: issued.provider,
      relayOnly,
      relayCandidateGathered: false,
      connectionEstablished: false,
      dataChannelVerified: false,
      selectedConnectionType: null,
      candidateTypesObserved: [],
      error: 'Configured TURN URLs contain no UDP relay usable by backend node-datachannel verification.',
      checkedAt: startedAt,
    };
    if (!envVars) {
      turnState.latestStatus = TURN_STATUSES.RELAY_ALLOCATION_FAILED;
      turnState.latestVerification = verification;
    }
    return verification;
  }

  let pcA = null;
  let pcB = null;
  const candidateTypes = new Set();
  const candidatesA = [];
  const candidatesB = [];

  try {
    const outcome = await new Promise((resolve) => {
      let finished = false;
      let timer = null;
      let dcOpen = false;
      let pongReceived = false;

      const finish = (res) => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        resolve(res);
      };

      timer = setTimeout(() => {
        const hasRelay = candidateTypes.has('relay');
        finish({
          status: hasRelay
            ? (dcOpen ? TURN_STATUSES.RELAY_VERIFIED : TURN_STATUSES.RELAY_CANDIDATE_AVAILABLE)
            : TURN_STATUSES.RELAY_ALLOCATION_FAILED,
          connectionEstablished: dcOpen,
          dataChannelVerified: pongReceived,
          error: hasRelay
            ? (pongReceived ? null : 'TURN relay candidate gathered, but relay DataChannel timed out')
            : 'Timed out before gathering any TURN relay candidate',
        });
      }, timeoutMs);

      pcA = new PeerConnection('netshare-turn-verify-a', {
        iceServers: issued.backendNativeIceServers,
      });
      pcB = new PeerConnection('netshare-turn-verify-b', {
        iceServers: issued.backendNativeIceServers,
      });

      pcA.onLocalCandidate((cand, mid) => {
        const typ = extractCandidateTypeFromSdpLine(cand);
        if (typ) candidateTypes.add(typ);
        if (relayOnly && typ !== 'relay') return;
        candidatesA.push({ cand, mid });
        if (pcB) {
          try { pcB.addRemoteCandidate(cand, mid); } catch {}
        }
      });

      pcB.onLocalCandidate((cand, mid) => {
        const typ = extractCandidateTypeFromSdpLine(cand);
        if (typ) candidateTypes.add(typ);
        if (relayOnly && typ !== 'relay') return;
        candidatesB.push({ cand, mid });
        if (pcA) {
          try { pcA.addRemoteCandidate(cand, mid); } catch {}
        }
      });

      pcA.onLocalDescription((sdp, type) => {
        if (type === 'offer') {
          try { pcB.setRemoteDescription(sdp, 'offer'); } catch {}
        }
      });
      pcB.onLocalDescription((sdp, type) => {
        if (type === 'answer') {
          try { pcA.setRemoteDescription(sdp, 'answer'); } catch {}
        }
      });

      pcB.onDataChannel((dc) => {
        dc.onMessage((msg) => {
          if (String(msg).includes('netshare-turn-ping')) {
            try { dc.sendMessage('netshare-turn-pong'); } catch {}
          }
        });
      });

      const dcA = pcA.createDataChannel('netshare-turn-verify');
      dcA.onOpen(() => {
        dcOpen = true;
        try { dcA.sendMessage('netshare-turn-ping'); } catch {}
      });
      dcA.onMessage((msg) => {
        if (String(msg).includes('netshare-turn-pong')) {
          pongReceived = true;
          const pair = typeof pcA.getSelectedCandidatePair === 'function'
            ? pcA.getSelectedCandidatePair()
            : null;
          const recorded = pair ? recordObservedCandidatePair({
            localType: mapCandidateType(pair.local?.type) === 'relay' ? 'relay' : pair.local?.type,
            remoteType: mapCandidateType(pair.remote?.type) === 'relay' ? 'relay' : pair.remote?.type,
          }) : null;
          finish({
            status: (candidateTypes.has('relay') || recorded?.connectionType === 'relay')
              ? TURN_STATUSES.RELAY_VERIFIED
              : TURN_STATUSES.RELAY_CANDIDATE_AVAILABLE,
            connectionEstablished: true,
            dataChannelVerified: true,
            selectedConnectionType: recorded?.connectionType || (candidateTypes.has('relay') ? 'relay' : 'direct'),
            error: null,
          });
        }
      });
    });

    const relayGathered = candidateTypes.has('relay');
    const verification = {
      status: outcome.status,
      provider: issued.provider,
      relayOnly,
      relayCandidateGathered: relayGathered,
      connectionEstablished: Boolean(outcome.connectionEstablished),
      dataChannelVerified: Boolean(outcome.dataChannelVerified),
      selectedConnectionType: outcome.selectedConnectionType || null,
      candidateTypesObserved: [...candidateTypes],
      error: outcome.error || null,
      checkedAt: startedAt,
    };

    if (!envVars) {
      turnState.latestStatus = verification.status;
      turnState.latestVerification = verification;
      if (verification.status === TURN_STATUSES.RELAY_VERIFIED) {
        turnState.lastRelayVerifiedAt = verification.checkedAt;
      }
    }
    return verification;
  } catch (err) {
    logger.warn({ err: err.message }, 'TURN connectivity verification failed');
    const verification = {
      status: TURN_STATUSES.RELAY_ALLOCATION_FAILED,
      provider: issued.provider,
      relayOnly,
      relayCandidateGathered: candidateTypes.has('relay'),
      connectionEstablished: false,
      dataChannelVerified: false,
      selectedConnectionType: null,
      candidateTypesObserved: [...candidateTypes],
      error: err.message,
      checkedAt: startedAt,
    };
    if (!envVars) {
      turnState.latestStatus = verification.status;
      turnState.latestVerification = verification;
    }
    return verification;
  } finally {
    try { pcA?.close(); } catch {}
    try { pcB?.close(); } catch {}
  }
};

export const getTurnDiagnostics = () => {
  const cap = config.webrtc?.turnCapabilities || {};
  const configured = cap.configured === true;
  const provider = cap.provider || 'none';
  const credentialMode = cap.credentialMode || 'none';
  let status = TURN_STATUSES.NOT_CONFIGURED;
  if (configured) {
    status = turnState.latestStatus || TURN_STATUSES.CONFIGURED_UNVERIFIED;
  }

  return {
    configured,
    provider,
    credentialMode,
    isTemporaryCredential: Boolean(cap.isTemporaryCredential),
    p2pPreferred: cap.p2pPreferred !== false,
    iceTransportPolicyDefault: cap.iceTransportPolicyDefault || 'all',
    status,
    transportsSupported: cap.transportsSupported || [],
    udpTurnUrls: cap.udpTurnUrls || 0,
    tcpTlsTurnUrls: cap.tcpTlsTurnUrls || 0,
    backendUdpTurnSupported: Boolean(cap.backendUdpTurnSupported),
    observedConnectionTypes: [...turnState.observedConnectionTypes],
    lastCandidatePair: turnState.lastCandidatePair,
    latestVerification: turnState.latestVerification,
    lastRelayVerifiedAt: turnState.lastRelayVerifiedAt,
    lastCredentialIssuedAt: turnState.lastCredentialIssuedAt,
    credentialExpiresAt: turnState.credentialExpiresAt,
  };
};

export const resetTurnDiagnosticsForTest = () => {
  turnState.latestStatus = null;
  turnState.latestVerification = null;
  turnState.lastRelayVerifiedAt = null;
  turnState.lastCredentialIssuedAt = null;
  turnState.credentialExpiresAt = null;
  turnState.observedConnectionTypes.clear();
  turnState.lastCandidatePair = null;
  turnState.cloudflareCache = null;
  turnState.meteredCache = null;
};
