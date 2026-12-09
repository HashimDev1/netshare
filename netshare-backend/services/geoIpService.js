import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { Reader } from 'maxmind';
import config from '../config/env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_MMDB_PATH = path.resolve(__dirname, '..', 'data', 'geoip-country.mmdb');

let _reader = null;
let _lookupOverride = null;
let _dbMetadata = {
  available: false,
  loaded: false,
  provider: null,
  databaseType: null,
  buildEpoch: null,
  versionId: null,
  ipVersion: null,
  nodeCount: 0,
  license: null,
  attributionText: null,
  attributionHtml: null,
  sha256: null,
  mmdbPath: DEFAULT_MMDB_PATH,
  metaPath: null,
  loadedAt: null,
  loadError: null,
};

const resolveMetaPathForMmdb = (mmdbPath) => {
  const sameStemMeta = mmdbPath.replace(/\.mmdb$/i, '.meta.json');
  if (sameStemMeta !== mmdbPath && fs.existsSync(sameStemMeta)) {
    return sameStemMeta;
  }
  const siblingDefaultMeta = path.join(path.dirname(mmdbPath), 'geoip-country.meta.json');
  if (fs.existsSync(siblingDefaultMeta)) {
    return siblingDefaultMeta;
  }
  return null;
};

const inferProviderName = (databaseType = '', metaJson = null) => {
  if (metaJson?.provider) return metaJson.provider;
  if (/dbip/i.test(databaseType)) return 'DB-IP Country Lite';
  if (/geolite2/i.test(databaseType)) return 'MaxMind GeoLite2 Country';
  if (/geoip2/i.test(databaseType)) return 'MaxMind GeoIP2 Country';
  return databaseType || 'Offline MMDB';
};

/**
 * Loads or reloads the offline MMDB GeoIP database into memory.
 * Fails closed cleanly if the file is missing or unreadable without crashing startup.
 */
export const loadGeoIpDatabase = (customMmdbPath = null) => {
  const targetPath = path.resolve(
    String(customMmdbPath || config.geoip?.mmdbPath || process.env.GEOIP_MMDB_PATH || DEFAULT_MMDB_PATH).trim()
  );
  const metaPath = resolveMetaPathForMmdb(targetPath);

  let metaJson = null;
  if (metaPath) {
    try {
      metaJson = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch {
      metaJson = null;
    }
  }

  try {
    const buffer = fs.readFileSync(targetPath);
    const reader = new Reader(buffer);
    const readerMeta = reader.metadata || {};
    const buildEpochMs = readerMeta.buildEpoch instanceof Date
      ? readerMeta.buildEpoch.getTime()
      : Number(readerMeta.buildEpoch || 0) * 1000;
    const buildEpochIso = Number.isFinite(buildEpochMs) && buildEpochMs > 0
      ? new Date(buildEpochMs).toISOString()
      : (metaJson?.buildEpoch || null);
    const databaseType = readerMeta.databaseType || metaJson?.databaseType || 'MMDB';
    const versionId = buildEpochIso ? `${databaseType}:${buildEpochIso}` : (metaJson?.versionId || databaseType);

    _reader = reader;
    _dbMetadata = {
      available: true,
      loaded: true,
      provider: inferProviderName(databaseType, metaJson),
      databaseType,
      buildEpoch: buildEpochIso,
      versionId,
      ipVersion: readerMeta.ipVersion ?? metaJson?.ipVersion ?? null,
      nodeCount: readerMeta.nodeCount ?? metaJson?.nodeCount ?? 0,
      license: metaJson?.license || null,
      attributionText: metaJson?.attributionText || null,
      attributionHtml: metaJson?.attributionHtml || null,
      sha256: metaJson?.sha256 || null,
      mmdbPath: targetPath,
      metaPath,
      loadedAt: new Date().toISOString(),
      loadError: null,
    };
  } catch (err) {
    _reader = null;
    _dbMetadata = {
      available: false,
      loaded: false,
      provider: metaJson?.provider || null,
      databaseType: metaJson?.databaseType || null,
      buildEpoch: metaJson?.buildEpoch || null,
      versionId: null,
      ipVersion: null,
      nodeCount: 0,
      license: metaJson?.license || null,
      attributionText: metaJson?.attributionText || null,
      attributionHtml: metaJson?.attributionHtml || null,
      sha256: metaJson?.sha256 || null,
      mmdbPath: targetPath,
      metaPath,
      loadedAt: new Date().toISOString(),
      loadError: err?.message || 'Unable to load MMDB database',
    };
  }

  return getGeoIpMetadata();
};

export const reloadGeoIpDatabase = (customMmdbPath = null) => loadGeoIpDatabase(customMmdbPath);

export const getGeoIpMetadata = () => Object.freeze({
  ..._dbMetadata,
  available: _lookupOverride ? true : Boolean(_reader),
});

/**
 * Test-only hook to simulate unavailable/corrupt GeoIP datasets or custom records
 * without mutating production MMDB files on disk.
 */
export const setGeoIpLookupForTesting = (fn = null) => {
  _lookupOverride = typeof fn === 'function' ? fn : null;
};

loadGeoIpDatabase();

/**
 * ISO 3166-1 alpha-2 code to common English country name mapping.
 */
export const COUNTRY_NAMES = Object.freeze({
  AF: 'Afghanistan',
  AL: 'Albania',
  DZ: 'Algeria',
  AR: 'Argentina',
  AM: 'Armenia',
  AU: 'Australia',
  AT: 'Austria',
  AZ: 'Azerbaijan',
  BH: 'Bahrain',
  BD: 'Bangladesh',
  BY: 'Belarus',
  BE: 'Belgium',
  BR: 'Brazil',
  BG: 'Bulgaria',
  CA: 'Canada',
  CL: 'Chile',
  CN: 'China',
  CO: 'Colombia',
  HR: 'Croatia',
  CY: 'Cyprus',
  CZ: 'Czechia',
  DK: 'Denmark',
  EG: 'Egypt',
  EE: 'Estonia',
  FI: 'Finland',
  FR: 'France',
  GE: 'Georgia',
  DE: 'Germany',
  GR: 'Greece',
  HK: 'Hong Kong',
  HU: 'Hungary',
  IS: 'Iceland',
  IN: 'India',
  ID: 'Indonesia',
  IE: 'Ireland',
  IL: 'Israel',
  IT: 'Italy',
  JP: 'Japan',
  JO: 'Jordan',
  KZ: 'Kazakhstan',
  KE: 'Kenya',
  KR: 'South Korea',
  KW: 'Kuwait',
  LV: 'Latvia',
  LB: 'Lebanon',
  LT: 'Lithuania',
  LU: 'Luxembourg',
  MY: 'Malaysia',
  MX: 'Mexico',
  MA: 'Morocco',
  NL: 'Netherlands',
  NZ: 'New Zealand',
  NG: 'Nigeria',
  NO: 'Norway',
  OM: 'Oman',
  PK: 'Pakistan',
  PE: 'Peru',
  PH: 'Philippines',
  PL: 'Poland',
  PT: 'Portugal',
  QA: 'Qatar',
  RO: 'Romania',
  RU: 'Russia',
  SA: 'Saudi Arabia',
  RS: 'Serbia',
  SG: 'Singapore',
  SK: 'Slovakia',
  SI: 'Slovenia',
  ZA: 'South Africa',
  ES: 'Spain',
  LK: 'Sri Lanka',
  SE: 'Sweden',
  CH: 'Switzerland',
  TW: 'Taiwan',
  TH: 'Thailand',
  TR: 'Turkey',
  UA: 'Ukraine',
  AE: 'United Arab Emirates',
  GB: 'United Kingdom',
  US: 'United States',
  VN: 'Vietnam',
});

// Inverse mapping for lookup by name or aliases
const NAME_TO_CODE = new Map();
for (const [code, name] of Object.entries(COUNTRY_NAMES)) {
  NAME_TO_CODE.set(name.toLowerCase(), code);
}
// Common aliases
NAME_TO_CODE.set('usa', 'US');
NAME_TO_CODE.set('united states of america', 'US');
NAME_TO_CODE.set('uk', 'GB');
NAME_TO_CODE.set('great britain', 'GB');
NAME_TO_CODE.set('uae', 'AE');
NAME_TO_CODE.set('south korea', 'KR');
NAME_TO_CODE.set('korea', 'KR');

/**
 * Checks if an IP is private, link-local, loopback, or unspecified.
 */
export const isPrivateOrLocalIp = (ip) => {
  if (!ip || typeof ip !== 'string') return true;
  const clean = ip.replace(/^::ffff:/i, '').trim();

  // Loopback / Unspecified (including expanded IPv6 loopback / unspecified forms)
  if (
    clean === '127.0.0.1' ||
    clean === 'localhost' ||
    clean === '::1' ||
    clean === '0.0.0.0' ||
    clean === '::' ||
    /^0{1,4}(?::0{1,4}){6}:0{0,3}[01]$/.test(clean)
  ) {
    return true;
  }

  const ipv4Parts = clean.split('.').map(Number);
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 255)) {
    const [p0, p1] = ipv4Parts;
    if (p0 === 0) return true;
    if (p0 === 10) return true;
    if (p0 === 172 && p1 >= 16 && p1 <= 31) return true;
    if (p0 === 192 && p1 === 168) return true;
    if (p0 === 169 && p1 === 254) return true;
    if (p0 === 100 && p1 >= 64 && p1 <= 127) return true;
    if (p0 === 127) return true;
    return false;
  }

  // IPv6 ULA (fc00::/7) or Link-local (fe80::/10: fe80..febf)
  const lower = clean.toLowerCase();
  if (/^(?:fc|fd)[0-9a-f]{0,2}:/.test(lower) || /^fe[89ab][0-9a-f]:/.test(lower)) {
    return true;
  }

  return false;
};

/**
 * Anonymizes an IP address for safe logs and public responses.
 * e.g. 111.119.187.1 -> 111.119.***.***
 */
export const anonymizeIp = (ip) => {
  if (!ip || typeof ip !== 'string') return '***.***.***.***';
  const clean = ip.replace(/^::ffff:/i, '').trim();
  const parts = clean.split('.');
  if (parts.length === 4) {
    return `${parts[0]}.${parts[1]}.***.***`;
  }
  const v6Parts = clean.split(':');
  if (v6Parts.length > 2) {
    return `${v6Parts[0]}:${v6Parts[1]}:****:****`;
  }
  return '***.***.***.***';
};

/**
 * Normalizes user input (either country code or country name) to canonical { countryCode, countryName }.
 */
export const normalizeCountry = (input) => {
  if (!input || typeof input !== 'string') {
    return { countryCode: 'UNKNOWN', countryName: 'Unknown' };
  }
  const clean = input.trim();
  const upper = clean.toUpperCase();

  if (COUNTRY_NAMES[upper]) {
    return { countryCode: upper, countryName: COUNTRY_NAMES[upper] };
  }

  const codeFromName = NAME_TO_CODE.get(clean.toLowerCase());
  if (codeFromName && COUNTRY_NAMES[codeFromName]) {
    return { countryCode: codeFromName, countryName: COUNTRY_NAMES[codeFromName] };
  }

  // Fallback if unrecognized but non-empty
  return {
    countryCode: upper.length === 2 ? upper : 'UNKNOWN',
    countryName: clean,
  };
};

/**
 * Validates and canonicalizes a client-specified target country/region against
 * recognized ISO 3166-1 countries without falling back to a fixed subset list.
 * Returns `{ countryCode, countryName }` or `null` when unrecognized.
 */
export const resolveSupportedCountry = (input) => {
  const clean = typeof input === 'string' ? input.trim() : '';
  if (!clean || clean.length > 80) return null;
  const norm = normalizeCountry(clean);
  if (!norm || norm.countryCode === 'UNKNOWN' || !COUNTRY_NAMES[norm.countryCode]) {
    return null;
  }
  return norm;
};

const normalizeExtractedIp = (rawIp) => {
  if (!rawIp || typeof rawIp !== 'string') return null;
  const trimmed = rawIp.trim().replace(/^::ffff:/i, '');
  if (!trimmed) return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(trimmed)) {
    return trimmed.split(':')[0];
  }
  return net.isIP(trimmed) ? trimmed : null;
};

const normalizeTrustedProxyEntries = (trustedProxyIps = []) => {
  const exactSet = new Set();
  const blockList = new net.BlockList();
  let cidrCount = 0;

  for (const rawEntry of Array.isArray(trustedProxyIps) ? trustedProxyIps : []) {
    const cleanEntry = String(rawEntry || '').trim().replace(/^::ffff:/i, '');
    if (!cleanEntry) continue;

    if (cleanEntry.includes('/')) {
      const [networkRaw, prefixRaw] = cleanEntry.split('/');
      const network = normalizeExtractedIp(networkRaw);
      const prefix = Number.parseInt(prefixRaw, 10);
      if (network && Number.isInteger(prefix)) {
        const family = net.isIPv6(network) ? 'ipv6' : 'ipv4';
        const maxPrefix = family === 'ipv6' ? 128 : 32;
        if (prefix >= 0 && prefix <= maxPrefix) {
          try {
            blockList.addSubnet(network, prefix, family);
            cidrCount += 1;
          } catch (_) {
            // Ignore malformed CIDR entries cleanly
          }
        }
      }
      continue;
    }

    const ip = normalizeExtractedIp(cleanEntry);
    if (ip) exactSet.add(ip);
  }

  const isTrusted = (candidateIp) => {
    const clean = normalizeExtractedIp(candidateIp);
    if (!clean) return false;
    if (exactSet.has(clean)) return true;
    if (cidrCount > 0) {
      const family = net.isIPv6(clean) ? 'ipv6' : 'ipv4';
      try {
        return blockList.check(clean, family);
      } catch (_) {
        return false;
      }
    }
    return false;
  };

  return {
    hasEntries: exactSet.size > 0 || cidrCount > 0,
    isTrusted,
  };
};

const extractFromForwardedHeader = (xForwardedFor, trustedProxyIps = []) => {
  if (typeof xForwardedFor !== 'string' || !xForwardedFor.trim()) return null;
  const parts = xForwardedFor
    .split(',')
    .map((part) => normalizeExtractedIp(part))
    .filter(Boolean);
  if (parts.length === 0) return null;
  const matcher = normalizeTrustedProxyEntries(trustedProxyIps);
  // Walk right-to-left skipping only configured trusted proxies (exact IPs or CIDRs)
  // to defeat leftmost client X-Forwarded-For spoofing.
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (!matcher.isTrusted(parts[i])) {
      return parts[i];
    }
  }
  return null;
};

/**
 * Safely extracts client IP from an Express request or Socket.IO socket.
 * Forwarding headers are ONLY honored when BOTH proxy trust is explicitly
 * enabled AND the direct socket peer belongs to the configured proxy allowlist.
 */
export const extractClientIp = (reqOrSocket, isTrustedProxy = false, trustedProxyIps = []) => {
  if (!reqOrSocket) return null;
  const matcher = normalizeTrustedProxyEntries(trustedProxyIps);
  const canHonorForwarded = (directIp) => {
    if (!isTrustedProxy || !matcher.hasEntries) return false;
    return matcher.isTrusted(directIp);
  };

  // 1. From Express Request — prefer raw socket remoteAddress over req.ip
  if (reqOrSocket.headers && (reqOrSocket.socket || reqOrSocket.ip)) {
    const directIp = normalizeExtractedIp(reqOrSocket.socket?.remoteAddress || reqOrSocket.connection?.remoteAddress || reqOrSocket.ip);
    if (canHonorForwarded(directIp)) {
      const cfIp = extractFromForwardedHeader(reqOrSocket.headers['cf-connecting-ip'], trustedProxyIps);
      if (cfIp) return cfIp;
      const forwardedIp = extractFromForwardedHeader(reqOrSocket.headers['x-forwarded-for'], trustedProxyIps);
      if (forwardedIp) return forwardedIp;
    }
    return directIp;
  }

  // 2. From Socket.IO Socket
  if (reqOrSocket.handshake) {
    const directIp = normalizeExtractedIp(reqOrSocket.handshake.address || reqOrSocket.conn?.remoteAddress);
    if (canHonorForwarded(directIp)) {
      const cfIp = extractFromForwardedHeader(reqOrSocket.handshake.headers?.['cf-connecting-ip'], trustedProxyIps);
      if (cfIp) return cfIp;
      const forwardedIp = extractFromForwardedHeader(reqOrSocket.handshake.headers?.['x-forwarded-for'], trustedProxyIps);
      if (forwardedIp) return forwardedIp;
    }
    return directIp;
  }

  return null;
};

export const isCountryVerificationFresh = (node, now = new Date(), maxAgeMs = 15 * 60 * 1000) => {
  if (!node) return false;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const code = String(node.egressCountryCode || 'UNKNOWN').trim().toUpperCase();
  if (!code || code === 'UNKNOWN') return false;
  if (node.egressVerified !== true) return false;
  if (node.egressDetectionMethod !== 'backend_http_egress') return false;

  // Invalidate any legacy geoip-lite results or non-high-confidence classifications.
  if (node.geoDetectionMethod === 'geoip_database' || node.geoProvider === 'geoip-lite') {
    return false;
  }
  if (node.geoConfidence && node.geoConfidence !== 'high') {
    return false;
  }

  // Invalidate previously persisted results if a newer GeoIP MMDB snapshot is active.
  const activeVersion = _dbMetadata.versionId;
  if (activeVersion && node.geoDatabaseVersion && node.geoDatabaseVersion !== activeVersion) {
    return false;
  }

  if (!node.egressExpiresAt) return false;
  const expiresMs = new Date(node.egressExpiresAt).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return false;
  }

  if (!node.egressDetectedAt) return false;
  const detectedMs = new Date(node.egressDetectedAt).getTime();
  return Number.isFinite(detectedMs) && detectedMs <= nowMs && (nowMs - detectedMs) <= maxAgeMs;
};

export const resolveDeviceObservedIp = (reportedProbeIp = null) => {
  const cleanProbeIp = normalizeExtractedIp(reportedProbeIp);
  if (cleanProbeIp && !isPrivateOrLocalIp(cleanProbeIp)) {
    const geo = resolveIpLocation(cleanProbeIp);
    return {
      maskedIp: anonymizeIp(cleanProbeIp),
      countryCode: geo.countryCode,
      countryName: geo.countryName,
    };
  }
  return {
    maskedIp: anonymizeIp(cleanProbeIp),
    countryCode: 'UNKNOWN',
    countryName: 'Unknown',
  };
};

export const resolveEgressFromRequest = ({ directIp } = {}) => {
  const cleanDirectIp = normalizeExtractedIp(directIp);
  if (cleanDirectIp && !isPrivateOrLocalIp(cleanDirectIp)) {
    const geo = resolveIpLocation(cleanDirectIp);
    const countryResolved = !geo.isPrivate && geo.countryCode !== 'UNKNOWN' && geo.confidence === 'high';
    return {
      ip: cleanDirectIp,
      maskedIp: anonymizeIp(cleanDirectIp),
      countryCode: countryResolved ? geo.countryCode : 'UNKNOWN',
      countryName: countryResolved ? geo.countryName : 'Unknown',
      confidence: countryResolved ? geo.confidence : 'none',
      method: 'backend_http_egress',
      verified: true,
      ipVerified: true,
      countryResolved,
      isPrivate: false,
      geoDetectionMethod: geo.detectionMethod,
      geoProvider: geo.provider || null,
      geoDatabaseVersion: geo.databaseVersion || null,
      source: countryResolved ? 'server_observed_http_peer' : (geo.detectionMethod || 'geoip_lookup_failed'),
    };
  }

  return {
    ip: cleanDirectIp,
    maskedIp: anonymizeIp(cleanDirectIp),
    countryCode: 'UNKNOWN',
    countryName: 'Unknown',
    confidence: 'none',
    method: 'local_loopback',
    verified: false,
    ipVerified: false,
    countryResolved: false,
    isPrivate: true,
    geoDetectionMethod: 'local_loopback',
    geoProvider: null,
    geoDatabaseVersion: null,
    source: 'unverifiable_local_or_private_peer',
  };
};

/**
 * Resolves an observed IPv4 or IPv6 address (including IPv4-mapped IPv6 ::ffff:)
 * to an ISO 3166-1 alpha-2 country code and English name via the offline MMDB reader.
 * Strictly prefers `record.country.iso_code` (active geolocation) over
 * `record.registered_country` (RIR legal holding entity). Returns UNKNOWN for
 * private/local addresses, unmapped ranges, or unavailable databases.
 */
export const resolveIpLocation = (ip) => {
  const detectedAt = new Date();
  if (!ip || typeof ip !== 'string') {
    return {
      countryCode: 'UNKNOWN',
      countryName: 'Unknown',
      isPrivate: true,
      confidence: 'none',
      detectionMethod: 'none',
      provider: null,
      databaseVersion: null,
      detectedAt,
    };
  }

  const clean = ip.replace(/^::ffff:/i, '').trim();
  if (!clean || !net.isIP(clean) || isPrivateOrLocalIp(clean)) {
    return {
      countryCode: 'UNKNOWN',
      countryName: 'Unknown',
      isPrivate: true,
      confidence: 'none',
      detectionMethod: clean && net.isIP(clean) ? 'local_loopback' : 'none',
      provider: null,
      databaseVersion: null,
      detectedAt,
    };
  }

  try {
    let record = null;
    let provider = _dbMetadata.provider;
    let databaseVersion = _dbMetadata.versionId;

    if (_lookupOverride) {
      const overrideResult = _lookupOverride(clean);
      if (overrideResult?.unavailable) {
        return {
          countryCode: 'UNKNOWN',
          countryName: 'Unknown',
          isPrivate: false,
          confidence: 'none',
          detectionMethod: 'geoip_unavailable',
          provider: null,
          databaseVersion: null,
          detectedAt,
        };
      }
      record = overrideResult && 'record' in overrideResult ? overrideResult.record : overrideResult;
      if (overrideResult?.provider !== undefined) provider = overrideResult.provider;
      if (overrideResult?.databaseVersion !== undefined) databaseVersion = overrideResult.databaseVersion;
    } else if (!_reader) {
      return {
        countryCode: 'UNKNOWN',
        countryName: 'Unknown',
        isPrivate: false,
        confidence: 'none',
        detectionMethod: 'geoip_unavailable',
        provider: _dbMetadata.provider,
        databaseVersion: _dbMetadata.versionId,
        detectedAt,
      };
    } else {
      record = _reader.get(clean);
    }

    // Use active country localization ONLY — do NOT fall back to registered_country,
    // which reflects legacy RIR custodian transfers (e.g. AFRINIC blocks routed in PK).
    const rawIso = record?.country?.iso_code;
    if (typeof rawIso === 'string' && rawIso.trim().length === 2) {
      const code = rawIso.trim().toUpperCase();
      if (code !== 'ZZ' && code !== 'XX') {
        const name = COUNTRY_NAMES[code] || code;
        return {
          countryCode: code,
          countryName: name,
          city: '',
          timezone: '',
          isPrivate: false,
          confidence: 'high',
          detectionMethod: 'geoip_mmdb',
          provider: provider || 'Offline MMDB',
          databaseVersion: databaseVersion || null,
          detectedAt,
        };
      }
    }
  } catch (err) {
    return {
      countryCode: 'UNKNOWN',
      countryName: 'Unknown',
      isPrivate: false,
      confidence: 'none',
      detectionMethod: 'geoip_unavailable',
      provider: _dbMetadata.provider,
      databaseVersion: _dbMetadata.versionId,
      detectedAt,
    };
  }

  return {
    countryCode: 'UNKNOWN',
    countryName: 'Unknown',
    isPrivate: false,
    confidence: 'none',
    detectionMethod: 'geoip_unmapped',
    provider: _dbMetadata.provider,
    databaseVersion: _dbMetadata.versionId,
    detectedAt,
  };
};

/**
 * Converts a 2-letter ISO country code into a Unicode regional flag emoji.
 */
export const getCountryFlag = (countryCode) => {
  const code = String(countryCode || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === 'ZZ' || code === 'XX') return '';
  return String.fromCodePoint(
    0x1f1e6 + (code.charCodeAt(0) - 65),
    0x1f1e6 + (code.charCodeAt(1) - 65)
  );
};

/**
 * Classifies verified egress without ever misrepresenting VPN/proxy traffic as direct/residential.
 */
export const classifyEgressConnection = ({
  externalVpnDetected = false,
  vpnRouted = false,
  splitTunnelDetected = false,
  verified = false,
} = {}) => {
  if (externalVpnDetected || vpnRouted) return 'vpn';
  if (splitTunnelDetected) return 'unknown';
  if (verified) return 'direct';
  return 'unknown';
};

const _consumedChallengeNonces = new Map();
const CHALLENGE_TTL_MS = 90_000;

const getChallengeSigningSecret = () =>
  config.jwt?.secret || process.env.JWT_SECRET || 'netshare-egress-challenge-dev';

const pruneConsumedNonces = (now = Date.now()) => {
  for (const [nonce, exp] of _consumedChallengeNonces.entries()) {
    if (exp <= now || _consumedChallengeNonces.size > 5000) {
      _consumedChallengeNonces.delete(nonce);
    } else {
      break;
    }
  }
};

/**
 * Issues a short-lived single-use HMAC-signed challenge bound to user, peer IP, and expiry
 * so egress verification payloads cannot be replayed or forged.
 */
export const issueEgressChallenge = ({ userId, nodeId = null, observedIp = '', ttlMs = CHALLENGE_TTL_MS } = {}) => {
  const now = Date.now();
  const payload = {
    u: String(userId || ''),
    n: nodeId ? String(nodeId) : '',
    ip: String(observedIp || ''),
    nonce: crypto.randomBytes(12).toString('hex'),
    iat: now,
    exp: now + Math.max(10_000, Math.min(300_000, Number(ttlMs) || CHALLENGE_TTL_MS)),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getChallengeSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
};

export const verifyEgressChallenge = (token, { userId, nodeId = null, currentIp = '', consume = true } = {}) => {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return { valid: false, reason: 'Malformed challenge token' };
  }
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'Invalid challenge token format' };
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getChallengeSigningSecret())
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: 'Invalid challenge signature' };
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'Unreadable challenge payload' };
  }
  const now = Date.now();
  if (!payload?.nonce || !Number.isFinite(payload.exp) || payload.exp <= now) {
    return { valid: false, reason: 'Expired egress challenge token' };
  }
  if (String(payload.u || '') !== String(userId || '')) {
    return { valid: false, reason: 'Challenge token user mismatch' };
  }
  if (payload.n && nodeId && String(payload.n) !== String(nodeId)) {
    return { valid: false, reason: 'Challenge token node mismatch' };
  }
  if (payload.ip && currentIp && payload.ip !== currentIp) {
    return { valid: false, reason: 'Egress peer IP changed since challenge issued' };
  }
  pruneConsumedNonces(now);
  if (_consumedChallengeNonces.has(payload.nonce)) {
    return { valid: false, reason: 'Replayed egress challenge token' };
  }
  if (consume) {
    _consumedChallengeNonces.set(payload.nonce, payload.exp);
  }
  return { valid: true, payload };
};
