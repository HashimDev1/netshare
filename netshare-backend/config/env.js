import dotenv from 'dotenv';

const isTestRuntime = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
if (!isTestRuntime) {
  dotenv.config();
}

const KNOWN_INSECURE_JWT_SECRETS = new Set([
  'netshare_dev_secret_change_me',
  'changeme',
  'secret',
  'default_secret',
]);

export const isUnverifiedDevRegistrationEnabled = (envVars = process.env) =>
  envVars.ALLOW_UNVERIFIED_DEV_REGISTRATION === 'true' ||
  envVars.DEV_SKIP_OTP_VERIFICATION === 'true';

export const validateProductionSecurityConfig = (envVars = process.env) => {
  if (envVars.NODE_ENV !== 'production') {
    return { ok: true, errors: [] };
  }
  const errors = [];
  if (isUnverifiedDevRegistrationEnabled(envVars)) {
    errors.push('FATAL: ALLOW_UNVERIFIED_DEV_REGISTRATION / DEV_SKIP_OTP_VERIFICATION cannot be enabled in production.');
  }
  if (!envVars.MONGO_URI) {
    errors.push('FATAL: Missing required environment variable: MONGO_URI');
  }
  if (!envVars.JWT_SECRET || envVars.JWT_SECRET.length < 32 || KNOWN_INSECURE_JWT_SECRETS.has(envVars.JWT_SECRET)) {
    errors.push('FATAL: JWT_SECRET must be a strong unique secret of at least 32 characters in production');
  }
  const emailProviderRaw = String(envVars.EMAIL_PROVIDER || 'auto').trim().toLowerCase();
  const hasHttpsEmailApi =
    ['resend', 'brevo'].includes(emailProviderRaw) ||
    Boolean(envVars.RESEND_API_KEY || envVars.BREVO_API_KEY || (emailProviderRaw !== 'smtp' && emailProviderRaw !== 'disabled' && envVars.EMAIL_API_KEY));
  const isUnfilledPlaceholder = (val) => /^(__REQUIRED_|__OPTIONAL_)/i.test(String(val || '').trim());
  if (hasHttpsEmailApi) {
    const apiKey = String(envVars.EMAIL_API_KEY || envVars.RESEND_API_KEY || envVars.BREVO_API_KEY || '').trim();
    const sender = String(envVars.EMAIL_FROM || envVars.SMTP_FROM || '').trim();
    if (!apiKey || isUnfilledPlaceholder(apiKey)) {
      errors.push('FATAL: Missing EMAIL_API_KEY / RESEND_API_KEY / BREVO_API_KEY for HTTPS email delivery');
    }
    if (!sender || isUnfilledPlaceholder(sender) || !sender.includes('@')) {
      errors.push('FATAL: EMAIL_FROM or SMTP_FROM is required for HTTPS email delivery');
    }
  } else if (envVars.SMTP_ENABLED === 'true') {
    for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM']) {
      if (!envVars[key]) {
        errors.push(`FATAL: Missing required production SMTP environment variable: ${key}`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
};

const smtpEnabledInEnv = process.env.SMTP_ENABLED === 'true';

/**
 * Normalize SMTP sender strings such as `"NetShare <sender@example.com>"` or
 * plain `sender@example.com` without double-wrapping display names.
 */
export const parseSmtpFrom = (rawFrom = 'noreply@netshare.io', rawFromName = 'NetShare') => {
  const cleanedFrom = String(rawFrom || 'noreply@netshare.io').trim().replace(/^["']|["']$/g, '');
  const fallbackName = String(rawFromName || 'NetShare').trim().replace(/^["']|["']$/g, '');
  const bracketMatch = cleanedFrom.match(/^(.*?)<([^<>]+@[^<>]+)>$/);
  const fromEmail = (bracketMatch ? bracketMatch[2] : cleanedFrom).trim();
  const embeddedName = bracketMatch ? bracketMatch[1].trim().replace(/^["']|["']$/g, '') : '';
  const fromName = embeddedName || fallbackName;
  const formattedFrom = fromName ? `"${fromName}" <${fromEmail}>` : fromEmail;
  return { fromEmail, fromName, formattedFrom };
};

/**
 * Strip grouping spaces from Gmail App Passwords in memory without mutating secrets on disk.
 */
export const normalizeSmtpPassword = (host, rawPass) => {
  const pass = String(rawPass ?? '').trim();
  if (!pass) return '';
  const normalizedHost = String(host || '').trim().toLowerCase();
  return normalizedHost === 'smtp.gmail.com' || normalizedHost.endsWith('.gmail.com')
    ? pass.replace(/\s+/g, '')
    : pass;
};
const isProduction = process.env.NODE_ENV === 'production';

if (isProduction && !isTestRuntime) {
  const validation = validateProductionSecurityConfig(process.env);
  if (!validation.ok) {
    for (const err of validation.errors) {
      console.error(err);
    }
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// WebRTC ICE configuration (STUN + TURN)
// STUN: WEBRTC_STUN_URLS=stun:stun1.example.com:3478,stun:stun2.example.com:3478
//        Falls back to Google public STUN only in non-production.
// TURN: WEBRTC_TURN_URL (comma-separated turn:/turns: URIs),
//        WEBRTC_TURN_USERNAME, WEBRTC_TURN_CREDENTIAL
//        All three must be set together. Never hardcoded or logged.
// ---------------------------------------------------------------------------
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const WHITESPACE_PATTERN = /\s/;

const parseAuthorityHostPort = (rawAuthority, defaultPort) => {
  if (!rawAuthority || rawAuthority.includes('@') || rawAuthority.includes('/')) {
    return null;
  }

  let hostname = '';
  let port = defaultPort;

  if (rawAuthority.startsWith('[')) {
    const closeBracket = rawAuthority.indexOf(']');
    if (closeBracket <= 1) return null;
    hostname = rawAuthority.slice(1, closeBracket);
    const rest = rawAuthority.slice(closeBracket + 1);
    if (rest) {
      if (!rest.startsWith(':')) return null;
      const portStr = rest.slice(1);
      if (!/^\d+$/.test(portStr)) return null;
      port = Number.parseInt(portStr, 10);
    }
  } else {
    const firstColon = rawAuthority.indexOf(':');
    const lastColon = rawAuthority.lastIndexOf(':');
    if (firstColon !== lastColon) return null;
    if (firstColon !== -1) {
      hostname = rawAuthority.slice(0, firstColon);
      const portStr = rawAuthority.slice(firstColon + 1);
      if (!/^\d+$/.test(portStr)) return null;
      port = Number.parseInt(portStr, 10);
    } else {
      hostname = rawAuthority;
    }
  }

  if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return { hostname, port };
};

const parseStunUri = (rawUrl) => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || CONTROL_CHAR_PATTERN.test(trimmed) || WHITESPACE_PATTERN.test(trimmed)) {
    throw new Error(`Invalid STUN URL "${trimmed}": must be a valid stun: or stuns: URI without spaces.`);
  }
  const match = /^(stuns?):(?:\/\/)?(.+)$/i.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid STUN URL "${trimmed}": expected stun: or stuns: scheme.`);
  }
  const scheme = match[1].toLowerCase();
  const authorityPart = match[2];
  if (authorityPart.includes('?') || authorityPart.includes('#')) {
    throw new Error(`Invalid STUN URL "${trimmed}": unexpected query or fragment.`);
  }
  const parsed = parseAuthorityHostPort(authorityPart, scheme === 'stuns' ? 5349 : 3478);
  if (!parsed) {
    throw new Error(`Invalid STUN URL "${trimmed}": malformed host or port.`);
  }
  return `${scheme}:${authorityPart}`;
};

const parseTurnUri = (rawUrl) => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || CONTROL_CHAR_PATTERN.test(trimmed) || WHITESPACE_PATTERN.test(trimmed)) {
    throw new Error('Invalid TURN URL: must be a valid turn: or turns: URI without spaces or control characters.');
  }
  const match = /^(turns?):(?:\/\/)?([^?#]+?)(?:\?([^#]*))?$/i.exec(trimmed);
  if (!match || trimmed.includes('#')) {
    throw new Error('Invalid TURN URL: expected turn:<host>[:port][?transport=udp|tcp] or turns:<host>[:port][?transport=tcp].');
  }

  const scheme = match[1].toLowerCase();
  const authorityPart = match[2];
  const queryPart = match[3] || '';
  const defaultPort = scheme === 'turns' ? 5349 : 3478;
  const parsed = parseAuthorityHostPort(authorityPart, defaultPort);
  if (!parsed) {
    throw new Error('Invalid TURN URL: malformed host, port, or unexpected userinfo.');
  }

  let transport = scheme === 'turns' ? 'tcp' : 'udp';
  if (queryPart) {
    const params = new URLSearchParams(queryPart);
    const keys = [...params.keys()];
    if (keys.length !== 1 || keys[0] !== 'transport') {
      throw new Error('Invalid TURN URL: only the transport=udp or transport=tcp query parameter is supported.');
    }
    const requested = (params.get('transport') || '').toLowerCase();
    if (!['udp', 'tcp'].includes(requested)) {
      throw new Error('Invalid TURN URL: transport must be udp or tcp.');
    }
    if (scheme === 'turns' && requested === 'udp') {
      throw new Error('Invalid TURN URL: turns: URIs cannot specify transport=udp.');
    }
    transport = requested;
  }

  const relayType = scheme === 'turns'
    ? 'TurnTls'
    : (transport === 'tcp' ? 'TurnTcp' : 'TurnUdp');

  return {
    uri: `${scheme}:${authorityPart}${queryPart ? `?transport=${transport}` : ''}`,
    scheme,
    hostname: parsed.hostname,
    port: parsed.port,
    transport,
    relayType,
    backendUdpSupported: relayType === 'TurnUdp',
  };
};

export { parseTurnUri };

function boundedInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

export const buildIceConfig = (envVars = process.env) => {
  const envIsProduction = (envVars.NODE_ENV ?? process.env.NODE_ENV) === 'production';

  // Flat STUN URL strings (node-datachannel native & W3C compatible)
  const rawStun = envVars.WEBRTC_STUN_URLS;
  const stunUrls = typeof rawStun === 'string' && rawStun.trim().length > 0
    ? rawStun.split(',').map((s) => s.trim()).filter(Boolean).map(parseStunUri)
    : (!envIsProduction ? ['stun:stun.l.google.com:19302'] : []);

  // W3C RTCIceServer format (for clients / Flutter app)
  const iceServersW3C = stunUrls.length > 0
    ? [{ urls: stunUrls }]
    : [];

  // node-datachannel native structured ICE server entries (avoids unsafe URI credential concatenation)
  const backendNativeIceServers = [...stunUrls];
  const iceServersFlat = [...stunUrls];

  const stripEnv = (val) => (typeof val === 'string' ? val.trim().replace(/^['"]|['"]$/g, '').trim() : '');
  const rawTurnUrl = typeof envVars.WEBRTC_TURN_URL === 'string' ? envVars.WEBRTC_TURN_URL : '';
  const rawTurnUsername = typeof envVars.WEBRTC_TURN_USERNAME === 'string' ? envVars.WEBRTC_TURN_USERNAME : '';
  const rawTurnCredential = typeof envVars.WEBRTC_TURN_CREDENTIAL === 'string' ? envVars.WEBRTC_TURN_CREDENTIAL : '';
  const rawTurnSecret = typeof envVars.WEBRTC_TURN_STATIC_AUTH_SECRET === 'string' ? envVars.WEBRTC_TURN_STATIC_AUTH_SECRET : '';
  const cfTokenId = stripEnv(envVars.CLOUDFLARE_TURN_TOKEN_ID);
  const cfApiToken = stripEnv(envVars.CLOUDFLARE_TURN_API_TOKEN);
  const rawMeteredApp = stripEnv(envVars.METERED_APP_NAME).replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const meteredAppHost = rawMeteredApp
    ? (rawMeteredApp.includes('.') ? rawMeteredApp : `${rawMeteredApp}.metered.live`)
    : '';
  const meteredApiKey = stripEnv(envVars.METERED_TURN_API_KEY);
  const meteredSecretKey = stripEnv(envVars.METERED_TURN_SECRET_KEY);
  const meteredRegion = stripEnv(envVars.METERED_TURN_REGION);
  const rawProvider = stripEnv(envVars.WEBRTC_TURN_PROVIDER).toLowerCase();
  const turnTtlSeconds = boundedInt(envVars.WEBRTC_TURN_TTL_SECONDS, 3600, 60, 86400);

  let turnProvider = 'none';
  if (rawProvider) {
    turnProvider = rawProvider;
  } else if (cfTokenId && cfApiToken) {
    turnProvider = 'cloudflare';
  } else if (meteredAppHost && (meteredApiKey || meteredSecretKey)) {
    turnProvider = 'metered';
  } else if (rawTurnSecret.trim() && rawTurnUrl.trim()) {
    turnProvider = 'coturn';
  } else if (rawTurnUrl.trim() || rawTurnUsername.trim() || rawTurnCredential.trim()) {
    turnProvider = 'static';
  }

  const hasAnyStaticTurnInput = Boolean(rawTurnUrl.trim() || rawTurnUsername.trim() || rawTurnCredential.trim());
  const hasMeteredApiInput = Boolean(meteredAppHost || meteredApiKey || meteredSecretKey);
  let turnConfig = null;
  let turnCapabilities = {
    configured: false,
    provider: turnProvider,
    credentialMode: 'none',
    isTemporaryCredential: false,
    p2pPreferred: true,
    iceTransportPolicyDefault: 'all',
    ttlSeconds: turnTtlSeconds,
    totalTurnUrls: 0,
    udpTurnUrls: 0,
    tcpTlsTurnUrls: 0,
    backendUdpTurnSupported: false,
    backendTcpTlsSupported: false,
    transportsSupported: [],
  };

  if (turnProvider === 'cloudflare') {
    if (!cfTokenId || !cfApiToken) {
      throw new Error('Incomplete Cloudflare TURN configuration: CLOUDFLARE_TURN_TOKEN_ID and CLOUDFLARE_TURN_API_TOKEN must both be set.');
    }
    turnCapabilities = {
      configured: true,
      provider: 'cloudflare',
      credentialMode: 'ephemeral_api',
      isTemporaryCredential: true,
      p2pPreferred: true,
      iceTransportPolicyDefault: 'all',
      ttlSeconds: turnTtlSeconds,
      totalTurnUrls: 0,
      udpTurnUrls: 0,
      tcpTlsTurnUrls: 0,
      backendUdpTurnSupported: true,
      backendTcpTlsSupported: false,
      transportsSupported: ['udp', 'tcp', 'tls'],
    };
  } else if (turnProvider === 'metered' && hasMeteredApiInput && (!hasAnyStaticTurnInput || meteredApiKey || meteredSecretKey)) {
    if (!meteredAppHost || (!meteredApiKey && !meteredSecretKey)) {
      throw new Error(
        'Incomplete Metered TURN API configuration: METERED_APP_NAME and either METERED_TURN_API_KEY or METERED_TURN_SECRET_KEY are required.'
      );
    }
    if (
      CONTROL_CHAR_PATTERN.test(meteredAppHost) ||
      WHITESPACE_PATTERN.test(meteredAppHost) ||
      !/^[a-z0-9.-]+$/i.test(meteredAppHost) ||
      CONTROL_CHAR_PATTERN.test(meteredApiKey) ||
      CONTROL_CHAR_PATTERN.test(meteredSecretKey) ||
      CONTROL_CHAR_PATTERN.test(meteredRegion)
    ) {
      throw new Error('Invalid Metered TURN configuration: malformed app name or control characters.');
    }

    const parsedTurnEntries = rawTurnUrl.trim()
      ? rawTurnUrl.split(',').map((s) => s.trim()).filter(Boolean).map(parseTurnUri)
      : [];
    const w3cTurnUrls = parsedTurnEntries.map((entry) => entry.uri);
    const udpEntries = parsedTurnEntries.filter((entry) => entry.backendUdpSupported);
    const tcpTlsEntries = parsedTurnEntries.filter((entry) => !entry.backendUdpSupported);
    const credentialMode = meteredSecretKey ? 'ephemeral_secret_api' : 'retrieved_api';

    turnCapabilities = {
      configured: true,
      provider: 'metered',
      credentialMode,
      isTemporaryCredential: Boolean(meteredSecretKey),
      p2pPreferred: true,
      iceTransportPolicyDefault: 'all',
      ttlSeconds: turnTtlSeconds,
      totalTurnUrls: parsedTurnEntries.length,
      udpTurnUrls: udpEntries.length,
      tcpTlsTurnUrls: tcpTlsEntries.length,
      backendUdpTurnSupported: parsedTurnEntries.length > 0 ? udpEntries.length > 0 : true,
      backendTcpTlsSupported: false,
      transportsSupported: parsedTurnEntries.length > 0
        ? [...new Set(parsedTurnEntries.map((e) => (e.scheme === 'turns' ? 'tls' : e.transport)))]
        : ['udp', 'tcp', 'tls'],
    };

    if (w3cTurnUrls.length > 0) {
      turnConfig = {
        url: w3cTurnUrls.length === 1 ? w3cTurnUrls[0] : w3cTurnUrls,
        urls: w3cTurnUrls,
        provider: 'metered',
        ttlSeconds: turnTtlSeconds,
      };
    }
  } else if (turnProvider === 'coturn' && rawTurnSecret.trim()) {
    if (!rawTurnUrl.trim()) {
      throw new Error('Incomplete Coturn configuration: WEBRTC_TURN_URL is required with WEBRTC_TURN_STATIC_AUTH_SECRET.');
    }
    const parsedTurnEntries = rawTurnUrl.split(',').map((s) => s.trim()).filter(Boolean).map(parseTurnUri);
    const w3cTurnUrls = parsedTurnEntries.map((entry) => entry.uri);
    const udpEntries = parsedTurnEntries.filter((entry) => entry.backendUdpSupported);
    const tcpTlsEntries = parsedTurnEntries.filter((entry) => !entry.backendUdpSupported);
    turnCapabilities = {
      configured: true,
      provider: 'coturn',
      credentialMode: 'ephemeral_hmac',
      isTemporaryCredential: true,
      p2pPreferred: true,
      iceTransportPolicyDefault: 'all',
      ttlSeconds: turnTtlSeconds,
      totalTurnUrls: parsedTurnEntries.length,
      udpTurnUrls: udpEntries.length,
      tcpTlsTurnUrls: tcpTlsEntries.length,
      backendUdpTurnSupported: udpEntries.length > 0,
      backendTcpTlsSupported: false,
      transportsSupported: [...new Set(parsedTurnEntries.map((e) => (e.scheme === 'turns' ? 'tls' : e.transport)))],
    };
    turnConfig = {
      url: w3cTurnUrls.length === 1 ? w3cTurnUrls[0] : w3cTurnUrls,
      urls: w3cTurnUrls,
      provider: 'coturn',
      ttlSeconds: turnTtlSeconds,
    };
  } else if (hasAnyStaticTurnInput) {
    const turnUsername = rawTurnUsername.trim();
    const turnCredential = rawTurnCredential.trim();

    if (!rawTurnUrl.trim() || !turnUsername || !turnCredential) {
      throw new Error(
        'Incomplete TURN configuration: WEBRTC_TURN_URL, WEBRTC_TURN_USERNAME, and WEBRTC_TURN_CREDENTIAL must all be set together.'
      );
    }
    if (CONTROL_CHAR_PATTERN.test(rawTurnUsername) || CONTROL_CHAR_PATTERN.test(rawTurnCredential)) {
      throw new Error('Invalid TURN credentials: control characters are not permitted.');
    }

    const parsedTurnEntries = rawTurnUrl
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(parseTurnUri);

    if (parsedTurnEntries.length === 0) {
      throw new Error('Invalid TURN configuration: WEBRTC_TURN_URL contains no valid TURN URIs.');
    }

    const w3cTurnUrls = parsedTurnEntries.map((entry) => entry.uri);
    iceServersW3C.push({
      urls: w3cTurnUrls.length === 1 ? w3cTurnUrls[0] : w3cTurnUrls,
      username: turnUsername,
      credential: turnCredential,
    });

    const udpEntries = parsedTurnEntries.filter((entry) => entry.backendUdpSupported);
    const tcpTlsEntries = parsedTurnEntries.filter((entry) => !entry.backendUdpSupported);

    for (const entry of udpEntries) {
      backendNativeIceServers.push({
        hostname: entry.hostname,
        port: entry.port,
        username: turnUsername,
        password: turnCredential,
        relayType: 'TurnUdp',
      });
    }
    iceServersFlat.push(...w3cTurnUrls);

    const resolvedStaticProvider = turnProvider === 'metered' ? 'metered' : 'static';
    turnCapabilities = {
      configured: true,
      provider: resolvedStaticProvider,
      credentialMode: 'static_env',
      isTemporaryCredential: false,
      p2pPreferred: true,
      iceTransportPolicyDefault: 'all',
      ttlSeconds: turnTtlSeconds,
      totalTurnUrls: parsedTurnEntries.length,
      udpTurnUrls: udpEntries.length,
      tcpTlsTurnUrls: tcpTlsEntries.length,
      backendUdpTurnSupported: udpEntries.length > 0,
      backendTcpTlsSupported: false, // node-datachannel (libjuice) does not support TCP/TLS TURN relays
      transportsSupported: [...new Set(parsedTurnEntries.map((e) => (e.scheme === 'turns' ? 'tls' : e.transport)))],
    };

    if (tcpTlsEntries.length > 0 && envVars === process.env) {
      console.warn(
        '[Config] WARNING: node-datachannel (libjuice) does not support TCP/TLS TURN relays; ' +
        'TCP/TLS TURN URIs are forwarded to Android clients only.'
      );
    }

    turnConfig = {
      url: w3cTurnUrls.length === 1 ? w3cTurnUrls[0] : w3cTurnUrls,
      urls: w3cTurnUrls,
      username: turnUsername,
      credential: turnCredential,
      provider: resolvedStaticProvider,
    };
  } else if (turnProvider === 'metered') {
    throw new Error(
      'Incomplete Metered TURN configuration: provide METERED_APP_NAME with METERED_TURN_API_KEY/METERED_TURN_SECRET_KEY, or WEBRTC_TURN_URL, WEBRTC_TURN_USERNAME, and WEBRTC_TURN_CREDENTIAL.'
    );
  } else if (envIsProduction && envVars === process.env) {
    console.warn('[Config] WARNING: TURN server not configured. ICE may fail behind symmetric NAT.');
  }

  return {
    iceServersW3C,
    iceServersFlat,
    backendNativeIceServers,
    turnConfig,
    turnCapabilities,
    turnProviderConfig: {
      provider: turnCapabilities.provider || turnProvider,
      credentialMode: turnCapabilities.credentialMode || 'none',
      ttlSeconds: turnTtlSeconds,
      staticAuthSecret: rawTurnSecret.trim(),
      cloudflareTokenId: cfTokenId,
      cloudflareApiToken: cfApiToken,
      meteredAppHost,
      meteredApiKey,
      meteredSecretKey,
      meteredRegion,
      stunUrls,
    },
  };
};

const _iceConfig = buildIceConfig();

const normalizedTrustedProxyIps = (process.env.TRUSTED_PROXY_IPS || '')
  .split(',')
  .map(s => s.trim().replace(/^::ffff:/, ''))
  .filter(Boolean);
const trustProxyEnabled = process.env.TRUST_PROXY === 'true' && normalizedTrustedProxyIps.length > 0;

export const getSafepayConfig = (envVars = process.env) => {
  const rawEnv = String(envVars.SAFEPAY_ENV || 'sandbox').trim().toLowerCase();
  const environment = rawEnv === 'production' ? 'production' : 'sandbox';
  const defaultHost = environment === 'production'
    ? 'https://api.getsafepay.com'
    : 'https://sandbox.api.getsafepay.com';
  const frontendBase = String(envVars.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
  const apiKey = String(envVars.SAFEPAY_API_KEY || '').trim();
  const secretKey = String(envVars.SAFEPAY_SECRET_KEY || '').trim();
  const webhookSecret = String(envVars.SAFEPAY_WEBHOOK_SECRET || '').trim();
  const host = String(envVars.SAFEPAY_HOST || defaultHost).trim().replace(/\/+$/, '');
  const successUrl = String(envVars.SAFEPAY_SUCCESS_URL || `${frontendBase}/client/checkout/success`).trim();
  const cancelUrl = String(envVars.SAFEPAY_CANCEL_URL || `${frontendBase}/client/checkout/cancel`).trim();
  const missing = [];
  if (!apiKey) missing.push('SAFEPAY_API_KEY');
  if (!secretKey) missing.push('SAFEPAY_SECRET_KEY');
  if (!webhookSecret) missing.push('SAFEPAY_WEBHOOK_SECRET');
  if (!host.startsWith('https://')) missing.push('SAFEPAY_HOST');

  return {
    environment,
    host,
    apiKey,
    secretKey,
    webhookSecret,
    successUrl,
    cancelUrl,
    configured: missing.length === 0,
    webhookConfigured: Boolean(webhookSecret),
    missing,
  };
};

const _safepayConfig = getSafepayConfig();

export const resolveRedisQueueConfig = (envVars = process.env) => {
  const nodeEnv = String(envVars.NODE_ENV || 'development').trim().toLowerCase();
  const isProdEnv = nodeEnv === 'production';
  const isTestEnv = nodeEnv === 'test' || envVars.VITEST === 'true';
  const url = String(envVars.REDIS_URL || '').trim() || undefined;
  const tls = envVars.REDIS_TLS === 'true' || String(url || '').toLowerCase().startsWith('rediss://');
  const host = String(envVars.REDIS_HOST || '127.0.0.1').trim();
  const port = parseInt(envVars.REDIS_PORT || '6379', 10) || 6379;
  const password = envVars.REDIS_PASSWORD || undefined;

  const multiWorkerStrict = isProdEnv &&
    (envVars.MULTI_WORKER_PRODUCTION === 'true' || envVars.REQUIRE_REDIS === 'true');
  const explicitSingleInstance =
    envVars.SINGLE_INSTANCE_MODE === 'true' ||
    envVars.REDIS_ENABLED === 'false' ||
    String(envVars.QUEUE_MODE || '').trim().toLowerCase() === 'in_memory';

  let queueMode = String(envVars.QUEUE_MODE || 'auto').trim().toLowerCase();
  if (!['auto', 'redis', 'in_memory'].includes(queueMode)) queueMode = 'auto';
  if (explicitSingleInstance && !multiWorkerStrict) {
    queueMode = 'in_memory';
  }
  const singleInstanceMode = queueMode === 'in_memory' && !multiWorkerStrict;

  const looksUpstashOrHostedFree = Boolean(url && /upstash\.io/i.test(url));
  const freeTierMode = envVars.REDIS_FREE_TIER_MODE === 'true'
    ? true
    : (envVars.REDIS_FREE_TIER_MODE === 'false'
      ? false
      : (!isTestEnv && (isProdEnv || looksUpstashOrHostedFree) && !multiWorkerStrict));

  const onDemandWorker = envVars.TASK_WORKER_ON_DEMAND !== undefined
    ? envVars.TASK_WORKER_ON_DEMAND === 'true'
    : freeTierMode;

  return {
    url,
    tls,
    host,
    port,
    password,
    queueMode,
    requestedSingleInstance: explicitSingleInstance,
    singleInstanceMode,
    redisEnabled: !singleInstanceMode,
    multiWorkerStrict,
    freeTierMode,
    onDemandWorker,
    workerIdleTimeoutMs: boundedInt(envVars.TASK_WORKER_IDLE_TIMEOUT_MS, freeTierMode ? 30000 : 0, 200, 600000),
    drainDelaySec: boundedInt(envVars.REDIS_WORKER_DRAIN_DELAY_SEC, freeTierMode ? 60 : 5, 1, 300),
    stalledIntervalMs: boundedInt(envVars.REDIS_WORKER_STALLED_INTERVAL_MS, freeTierMode ? 300000 : 30000, 15000, 900000),
    lockDurationMs: boundedInt(envVars.REDIS_WORKER_LOCK_DURATION_MS, 60000, 15000, 300000),
    workerConcurrency: boundedInt(envVars.REDIS_WORKER_CONCURRENCY, freeTierMode ? 2 : 5, 1, 20),
    diagnosticsCacheTtlMs: boundedInt(envVars.REDIS_DIAGNOSTICS_CACHE_TTL_MS, freeTierMode ? 60000 : 5000, 0, 300000),
    maxJobAttempts: boundedInt(envVars.TASK_QUEUE_MAX_ATTEMPTS, freeTierMode ? 2 : 3, 1, 5),
    backoffDelayMs: boundedInt(envVars.TASK_QUEUE_BACKOFF_DELAY_MS, freeTierMode ? 15000 : 2000, 500, 300000),
    recoveryIntervalMs: boundedInt(envVars.TASK_RECOVERY_INTERVAL_MS, freeTierMode ? 60000 : 15000, 5000, 600000),
    enqueueCooldownMs: boundedInt(envVars.TASK_ENQUEUE_COOLDOWN_MS, freeTierMode ? 60000 : 5000, 250, 600000),
    maxRecoveryAttempts: boundedInt(envVars.TASK_MAX_RECOVERY_ATTEMPTS, 3, 1, 10),
    maxPendingAgeMs: boundedInt(envVars.TASK_MAX_PENDING_AGE_MS, 600000, 10000, 3600000),
    reconnectCircuitCooldownMs: boundedInt(envVars.REDIS_RECONNECT_COOLDOWN_MS, 300000, 10000, 1800000),
  };
};

const _redisConfig = resolveRedisQueueConfig();

const config = Object.freeze({
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction,
  isDevelopment: !isProduction,
  // Only honor proxy forwarding headers when BOTH TRUST_PROXY=true and an explicit proxy IP allowlist exist.
  trustProxy: trustProxyEnabled,
  expressTrustProxy: trustProxyEnabled ? normalizedTrustedProxyIps : false,
  trustedProxyIps: normalizedTrustedProxyIps,
  egressCountryMaxAgeMs: boundedInt(process.env.EGRESS_COUNTRY_MAX_AGE_MS, 15 * 60 * 1000, 30 * 1000, 60 * 60 * 1000),
  geoip: Object.freeze({
    mmdbPath: (process.env.GEOIP_MMDB_PATH || '').trim(),
  }),
  publicDataFetchEnabled: process.env.PUBLIC_DATA_FETCH_ENABLED === 'true',
  browserPageInspectEnabled: process.env.BROWSER_PAGE_INSPECT_ENABLED === 'true',
  regionalUptimeMonitorEnabled: process.env.REGIONAL_UPTIME_MONITOR_ENABLED === 'true',
  regionalUptimeMonitorSchedulerIntervalMs: boundedInt(process.env.REGIONAL_UPTIME_MONITOR_SCHEDULER_INTERVAL_MS, 15000, 5000, 60000),
  // Phase 14A — Content Change Monitor (disabled by default)
  contentChangeMonitorEnabled: process.env.CONTENT_CHANGE_MONITOR_ENABLED === 'true',
  contentChangeMonitorSchedulerIntervalMs: boundedInt(process.env.CONTENT_CHANGE_MONITOR_SCHEDULER_INTERVAL_MS, 15000, 5000, 60000),
  // Phase 16A — E-commerce price and availability monitor (disabled by default).
  ecommerceMonitorEnabled: process.env.ECOMMERCE_MONITOR_ENABLED === 'true',
  ecommerceMonitorSchedulerIntervalMs: boundedInt(process.env.ECOMMERCE_MONITOR_SCHEDULER_INTERVAL_MS, 15000, 5000, 60000),
  // SSL Certificate & TLS Health Monitor (disabled by default).
  sslCertificateMonitorEnabled: process.env.SSL_CERTIFICATE_MONITOR_ENABLED === 'true',
  sslCertificateMonitorSchedulerIntervalMs: boundedInt(process.env.SSL_CERTIFICATE_MONITOR_SCHEDULER_INTERVAL_MS, 15000, 5000, 60000),
  intelligenceEnabled: process.env.INTELLIGENCE_ENABLED !== 'false',
  intelligenceSchedulerIntervalMs: boundedInt(process.env.INTELLIGENCE_SCHEDULER_INTERVAL_MS, 5000, 2000, 30000),
  aiProvider: Object.freeze({
    provider: ((process.env.AI_PROVIDER || '').trim().toLowerCase()) || (
      (process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || process.env.CLOUDFLARE_AI_API_TOKEN || process.env.COHERE_API_KEY)
        ? 'auto'
        : 'none'
    ),
    model: (process.env.AI_MODEL || '').trim(),
    baseUrl: (process.env.AI_BASE_URL || '').trim(),
    apiKey: (process.env.AI_API_KEY || process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || '').trim(),
    freeOnly: process.env.AI_FREE_ONLY !== 'false',
    fallbackProvider: (process.env.AI_FALLBACK_PROVIDER || '').trim().toLowerCase(),
    fallbackModel: (process.env.AI_FALLBACK_MODEL || '').trim(),
    fallbackBaseUrl: (process.env.AI_FALLBACK_BASE_URL || '').trim(),
    fallbackApiKey: (process.env.AI_FALLBACK_API_KEY || '').trim(),
    gemini: Object.freeze({
      enabled: process.env.GEMINI_ENABLED !== 'false' && Boolean((process.env.GEMINI_API_KEY || '').trim()),
      apiKey: (process.env.GEMINI_API_KEY || (String(process.env.AI_PROVIDER || '').trim().toLowerCase() === 'gemini' ? process.env.AI_API_KEY : '') || '').trim(),
      baseUrl: (process.env.GEMINI_BASE_URL || '').trim(),
      primaryModel: (process.env.GEMINI_PRIMARY_MODEL || (String(process.env.AI_PROVIDER || '').trim().toLowerCase() === 'gemini' ? process.env.AI_MODEL : '') || 'gemini-3.5-flash-lite').trim(),
      fastModel: (process.env.GEMINI_FAST_MODEL || 'gemini-3.1-flash-lite').trim(),
    }),
    groq: Object.freeze({
      enabled: process.env.GROQ_ENABLED !== 'false' && Boolean((process.env.GROQ_API_KEY || '').trim()),
      apiKey: (process.env.GROQ_API_KEY || '').trim(),
      baseUrl: (process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').trim(),
      primaryModel: (process.env.GROQ_PRIMARY_MODEL || 'openai/gpt-oss-120b').trim(),
      fastModel: (process.env.GROQ_FAST_MODEL || 'openai/gpt-oss-20b').trim(),
      extractionModel: (process.env.GROQ_EXTRACTION_MODEL || 'qwen/qwen3.8-27b').trim(),
    }),
    cloudflare: Object.freeze({
      enabled: process.env.CLOUDFLARE_AI_ENABLED === 'true',
      accountId: (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim(),
      apiToken: (process.env.CLOUDFLARE_AI_API_TOKEN || '').trim(),
      baseUrl: (
        (process.env.CLOUDFLARE_AI_BASE_URL || '').trim() ||
        ((process.env.CLOUDFLARE_ACCOUNT_ID || '').trim()
          ? `https://api.cloudflare.com/client/v4/accounts/${(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim()}/ai/v1`
          : '')
      ),
      model: (process.env.CLOUDFLARE_AI_MODEL || '@cf/google/gemma-4-26b-a4b-it').trim(),
      fastModel: (process.env.CLOUDFLARE_AI_FAST_MODEL || '@cf/meta/llama-3.1-8b-instruct-fp8-fast').trim(),
      dailyNeuronLimit: boundedInt(process.env.CLOUDFLARE_AI_DAILY_NEURON_LIMIT, 10000, 100, 100000),
    }),
    cohere: Object.freeze({
      enabled: process.env.COHERE_ENABLED === 'true',
      apiKey: (process.env.COHERE_API_KEY || '').trim(),
      baseUrl: (process.env.COHERE_BASE_URL || 'https://api.cohere.ai/compatibility/v1').trim(),
      v2BaseUrl: (process.env.COHERE_V2_BASE_URL || 'https://api.cohere.com/v2').trim(),
      primaryModel: (process.env.COHERE_PRIMARY_MODEL || 'command-a-plus-05-2026').trim(),
      reasoningModel: (process.env.COHERE_REASONING_MODEL || 'command-a-reasoning-08-2025').trim(),
      fastModel: (process.env.COHERE_FAST_MODEL || 'command-r-08-2024').trim(),
      monthlyRequestLimit: boundedInt(process.env.COHERE_MONTHLY_REQUEST_LIMIT, 1000, 10, 50000),
    }),
    quotaCooldownMs: boundedInt(process.env.AI_QUOTA_COOLDOWN_MS, 60000, 5000, 600000),
    timeoutMs: boundedInt(process.env.AI_TIMEOUT_MS, 25000, 3000, 120000),
    requestTimeoutMs: boundedInt(process.env.AI_REQUEST_TIMEOUT_MS, 60000, 5000, 120000),
    maxRetries: boundedInt(process.env.AI_MAX_RETRIES, 1, 0, 3),
    maxConcurrentRequests: boundedInt(process.env.AI_MAX_CONCURRENT_REQUESTS, 2, 1, 10),
    maxActiveRequestsPerConversation: boundedInt(process.env.AI_MAX_ACTIVE_REQUESTS_PER_CONVERSATION, 1, 1, 3),
    maxFallbackAttempts: boundedInt(process.env.AI_MAX_FALLBACK_ATTEMPTS, 2, 0, 4),
    defaultContextTokens: boundedInt(process.env.AI_DEFAULT_CONTEXT_TOKENS, 6000, 1000, 32000),
    maxOutputTokens: boundedInt(process.env.AI_MAX_OUTPUT_TOKENS, 2048, 256, 8192),
    maxToolSteps: boundedInt(process.env.AI_MAX_TOOL_STEPS, 5, 1, 16),
    maxToolRounds: boundedInt(process.env.AI_MAX_TOOL_ROUNDS || process.env.AI_MAX_TOOL_STEPS, 5, 1, 16),
    maxRunDurationMs: boundedInt(process.env.AI_MAX_RUN_MS, 90000, 10000, 180000),
    maxLlmRequestsPerRun: boundedInt(process.env.AI_MAX_LLM_REQUESTS_PER_RUN, 10, 1, 20),
    maxContextChars: boundedInt(
      process.env.AI_MAX_CONTEXT_CHARS,
      boundedInt(process.env.AI_DEFAULT_CONTEXT_TOKENS, 6000, 1000, 32000) * 4,
      4000,
      120000
    ),
    backgroundProviderTesting: process.env.AI_BACKGROUND_PROVIDER_TESTING === 'true',
    browserMaxConcurrency: boundedInt(process.env.AI_BROWSER_MAX_CONCURRENCY, 1, 1, 4),
    ollamaEnabled: process.env.OLLAMA_ENABLED === 'true',
  }),
  intelligenceLimits: Object.freeze({
    maxPlanSteps: boundedInt(process.env.INTELLIGENCE_MAX_PLAN_STEPS, 10, 3, 20),
    maxPagesPerAgentBatch: boundedInt(process.env.INTELLIGENCE_MAX_PAGES_PER_BATCH, 25, 1, 100),
  }),
  screenshotStorage: Object.freeze({
    provider: process.env.SCREENSHOT_STORAGE_PROVIDER || (isProduction ? 'external' : 'local'),
    localDirectory: process.env.SCREENSHOT_STORAGE_LOCAL_DIR || './private/screenshot-artifacts',
    maxBytes: boundedInt(process.env.SCREENSHOT_ARTIFACT_MAX_BYTES, 2 * 1024 * 1024, 1024, 2 * 1024 * 1024),
    uploadGrantTtlMs: boundedInt(process.env.SCREENSHOT_UPLOAD_GRANT_TTL_MS, 5 * 60 * 1000, 30 * 1000, 15 * 60 * 1000),
    retentionMs: boundedInt(process.env.SCREENSHOT_ARTIFACT_RETENTION_MS, 24 * 60 * 60 * 1000, 5 * 60 * 1000, 7 * 24 * 60 * 60 * 1000),
    cleanupIntervalMs: boundedInt(process.env.SCREENSHOT_CLEANUP_INTERVAL_MS, 15 * 60 * 1000, 60 * 1000, 60 * 60 * 1000),
    orphanGraceMs: boundedInt(process.env.SCREENSHOT_ORPHAN_GRACE_MS, 15 * 60 * 1000, 60 * 1000, 60 * 60 * 1000),
    abandonedUploadMs: boundedInt(process.env.SCREENSHOT_ABANDONED_UPLOAD_MS, 10 * 60 * 1000, 60 * 1000, 60 * 60 * 1000),
  }),
  port: parseInt(process.env.PORT || '8000', 10),
  mongoUri: process.env.MONGO_URI || 'mongodb://localhost:27017/netshare_db',
  jwt: {
    secret: process.env.JWT_SECRET || 'netshare_dev_secret_change_me',
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },
  isProduction,
  allowLocalhostTesting: !isProduction && process.env.ALLOW_LOCALHOST_TESTING === 'true',
  allowLocalhostDeviceEligible: !isProduction && process.env.ALLOW_LOCALHOST_TESTING === 'true' && process.env.ALLOW_LOCALHOST_DEVICE_ELIGIBLE !== 'false',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  corsOrigins: (() => {
    const base = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const feOrigin = (() => {
      try {
        return process.env.FRONTEND_URL ? new URL(process.env.FRONTEND_URL).origin : '';
      } catch {
        return '';
      }
    })();
    if (feOrigin && !base.includes(feOrigin)) base.push(feOrigin);
    return [...new Set(base)];
  })(),
  smtp: (() => {
    const host = (process.env.SMTP_HOST || '').trim();
    const port = parseInt(process.env.SMTP_PORT || '587', 10) || 587;
    const user = (process.env.SMTP_USER || '').trim();
    const pass = normalizeSmtpPassword(host, process.env.SMTP_PASS || '');
    const isLocalMailHost = ['127.0.0.1', 'localhost', '::1', 'mailpit'].includes(host.toLowerCase());
    const developmentCapture = !isProduction && smtpEnabledInEnv && isLocalMailHost;
    const configured = Boolean(smtpEnabledInEnv && host && (developmentCapture || (user && pass)));
    const secure = process.env.SMTP_SECURE === 'true' || port === 465;
    const requireTls = !developmentCapture && (process.env.SMTP_REQUIRE_TLS !== 'false' || !secure);
    const parsedFrom = parseSmtpFrom(process.env.SMTP_FROM || user || 'noreply@netshare.io', process.env.SMTP_FROM_NAME || 'NetShare');
    const provider = !smtpEnabledInEnv || !configured
      ? 'disabled'
      : (developmentCapture ? 'mailpit' : (host.toLowerCase().includes('gmail.com') ? 'gmail' : 'smtp'));
    return {
      enabled: smtpEnabledInEnv,
      configured,
      developmentCapture,
      provider,
      mode: !smtpEnabledInEnv || !configured ? 'disabled' : (developmentCapture ? 'development_capture' : 'smtp_provider'),
      host,
      port,
      secure,
      requireTls,
      user,
      pass,
      from: parsedFrom.fromEmail,
      fromName: parsedFrom.fromName,
      formattedFrom: parsedFrom.formattedFrom,
    };
  })(),
  redis: Object.freeze({
    ..._redisConfig,
  }),
  mlServiceUrl: process.env.ML_SERVICE_URL || 'http://127.0.0.1:5001',
  mlTimeoutMs: Math.min(5000, Math.max(100, parseInt(process.env.ML_TIMEOUT_MS || '1500', 10) || 1500)),
  enableMlAllocation: process.env.ENABLE_ML_ALLOCATION === 'true',
  enableMlShadowEvaluation: process.env.ENABLE_ML_SHADOW_EVALUATION === 'true',
  mlCircuitBreakerCooldownMs: Math.max(1000, parseInt(process.env.ML_CIRCUIT_BREAKER_COOLDOWN_MS || '15000', 10) || 15000),
  mlCircuitBreakerFailureThreshold: Math.max(1, parseInt(process.env.ML_CIRCUIT_BREAKER_THRESHOLD || '3', 10) || 3),
  logLevel: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),
  webrtc: {
    // W3C RTCIceServer format (for Flutter clients / browser)
    iceServers: _iceConfig.iceServersW3C,
    // Flat string URL array
    iceServersFlat: _iceConfig.iceServersFlat,
    // Native structured ICE servers for node-datachannel PeerConnection (no unsafe URI credential concat)
    backendNativeIceServers: _iceConfig.backendNativeIceServers,
    // TURN config object (null if not configured)
    turnConfig: _iceConfig.turnConfig,
    // Internal provider settings (for server-side temporary TURN credential minting; never serialize publicly)
    turnProviderConfig: _iceConfig.turnProviderConfig,
    // Sanitized TURN transport capability metadata (never includes credentials)
    turnCapabilities: _iceConfig.turnCapabilities,
    // Maximum time (ms) to wait for ICE to connect before terminal failure (no in-place ICE restart in node-datachannel)
    iceConnectionTimeoutMs: parseInt(process.env.WEBRTC_ICE_TIMEOUT_MS || '10000', 10),
    // Maximum time (ms) to wait for DataChannel to open after ICE connected
    dcOpenTimeoutMs: parseInt(process.env.WEBRTC_DC_OPEN_TIMEOUT_MS || '10000', 10),
    // Maximum time (ms) before an idle DataChannel is auto-closed
    idleTimeoutMs: parseInt(process.env.WEBRTC_IDLE_TIMEOUT_MS || '300000', 10),
    // Legacy restart counter budget for signaling state machine
    maxIceRestarts: parseInt(process.env.WEBRTC_MAX_ICE_RESTARTS || '3', 10),
    // DataChannel message protocol version
    messageVersion: 1,
  },
  safepay: Object.freeze({
    environment: _safepayConfig.environment,
    host: _safepayConfig.host,
    successUrl: _safepayConfig.successUrl,
    cancelUrl: _safepayConfig.cancelUrl,
    configured: _safepayConfig.configured,
    webhookConfigured: _safepayConfig.webhookConfigured,
  }),
  marketplace: Object.freeze({
    demoFulfillmentEnabled: Boolean(
      !isProduction &&
      _safepayConfig.environment !== 'production' &&
      process.env.DEMO_DIGITAL_FULFILLMENT_ENABLED !== 'false'
    ),
    demoValidityDays: boundedInt(process.env.DEMO_SUBSCRIPTION_VALIDITY_DAYS, 30, 1, 365),
  }),
  billing: (() => {
    const rawNodeShare = Number(process.env.NODE_REVENUE_SHARE_PERCENT ?? 70);
    const nodeRevenueSharePercent =
      Number.isFinite(rawNodeShare) && rawNodeShare >= 0 && rawNodeShare <= 100
        ? rawNodeShare
        : 70;
    const rawPlatformShare = Number(
      process.env.PLATFORM_REVENUE_SHARE_PERCENT ?? (100 - nodeRevenueSharePercent)
    );
    const platformRevenueSharePercent =
      Number.isFinite(rawPlatformShare) &&
        Math.abs(rawPlatformShare + nodeRevenueSharePercent - 100) < 0.001
        ? rawPlatformShare
        : Number((100 - nodeRevenueSharePercent).toFixed(2));
    const rawPkrRate = Number(process.env.PKR_PER_CREDIT ?? 1);
    return Object.freeze({
      creditSubunitScale: 100,
      nodeRevenueSharePercent,
      platformRevenueSharePercent,
      pkrPerCredit: Number.isFinite(rawPkrRate) && rawPkrRate > 0 ? rawPkrRate : 1,
      preventSelfRewardFarming: process.env.PREVENT_SELF_REWARD_FARMING !== 'false',
    });
  })(),
  hybrid: Object.freeze({
    cloudExecutionEnabled: process.env.CLOUD_EXECUTION_ENABLED !== 'false',
    serverBrowserEnabled: (process.env.SERVER_BROWSER_ENABLED ?? process.env.SERVER_BROWSER_EXECUTION_ENABLED) === 'true',
    cloudTimeoutMs: boundedInt(process.env.CLOUD_EXECUTION_TIMEOUT_MS, 15000, 1000, 30000),
    cloudMaxResponseBytes: boundedInt(process.env.CLOUD_EXECUTION_MAX_BYTES, 2 * 1024 * 1024, 65536, 4 * 1024 * 1024),
    globalping: Object.freeze({
      enabled: process.env.GLOBALPING_ENABLED !== 'false',
      apiToken: String(process.env.GLOBALPING_API_TOKEN || '').trim(),
      baseUrl: String(process.env.GLOBALPING_BASE_URL || 'https://api.globalping.io/v1').replace(/\/+$/, ''),
      timeoutMs: boundedInt(process.env.GLOBALPING_TIMEOUT_MS, 15000, 2000, 30000),
      maxProbes: boundedInt(process.env.GLOBALPING_MAX_PROBES, 5, 1, 20),
    }),
    pagespeed: Object.freeze({
      enabled: (process.env.PAGESPEED_ENABLED ?? process.env.PAGESPEED_INSIGHTS_ENABLED) !== 'false',
      apiKey: String(process.env.PAGESPEED_API_KEY || '').trim(),
      baseUrl: String(process.env.PAGESPEED_BASE_URL || 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed').trim(),
      // Lighthouse runs can take over a minute; cloud performance waits up to 90 s by default.
      timeoutMs: boundedInt(process.env.PAGESPEED_TIMEOUT_MS, 90000, 3000, 120000),
    }),
    ripeAtlas: Object.freeze({
      enabled: process.env.RIPE_ATLAS_ENABLED === 'true',
      apiKey: String(process.env.RIPE_ATLAS_API_KEY || '').trim(),
      baseUrl: String(process.env.RIPE_ATLAS_BASE_URL || 'https://atlas.ripe.net/api/v2').replace(/\/+$/, ''),
      timeoutMs: boundedInt(process.env.RIPE_ATLAS_TIMEOUT_MS, 15000, 2000, 30000),
    }),
  }),
});

if (!isProduction && config.jwt.secret === 'netshare_dev_secret_change_me') {
  console.warn('[Config] WARNING: Using default JWT secret. Set JWT_SECRET for production.');
}
if (!isTestRuntime && !_safepayConfig.configured) {
  console.warn(`[Config] WARNING: Safepay ${_safepayConfig.environment} payment processing disabled — missing: ${_safepayConfig.missing.join(', ')}`);
}

export default config;
