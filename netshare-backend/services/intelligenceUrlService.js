import { URL } from 'node:url';
import net from 'node:net';
import { isAllowedDevLocalhost } from '../config/localhostDevHelper.js';
import { isCloudFetchDevAllowedUrl } from './cloudFetchDevAllowlist.js';
import { validateTarget } from './targetValidationService.js';

const TRACKING_PARAM_RE = /^(?:utm_[a-z0-9_]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|yclid|_hsenc|_hsmi|ref_src|ref_url|igshid|si|spm)$/i;
const CREDENTIAL_PARAM_RE = /(?:token|api[_-]?key|password|secret|credential|signature|auth|session|cookie)/i;
const INTERNAL_HOST_RE = /(?:^|\.)(?:localhost|local|internal|lan|home|arpa|onion|intranet|corp)$/i;

export const LINK_CATEGORIES = Object.freeze([
  'internal',
  'external',
  'pdf',
  'document',
  'product',
  'article',
  'docs',
  'download',
]);

/**
 * Normalizes and canonicalizes an HTTP(S) URL for duplicate detection.
 * Strips fragments and tracking parameters, lowercases scheme and host,
 * removes default ports, and normalizes trailing slashes on non-root paths.
 */
export const canonicalizeUrl = (rawUrl, baseUrl = null) => {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  if (/^(?:javascript|vbscript|data|mailto|tel|ftp|file|blob):/i.test(trimmed)) return null;

  let url;
  try {
    url = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
  } catch {
    return null;
  }

  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (url.username || url.password) return null;
  const portNum = url.port ? Number.parseInt(url.port, 10) : (url.protocol === 'https:' ? 443 : 80);
  const devLocalhost = isAllowedDevLocalhost(url.hostname) || isCloudFetchDevAllowedUrl(url);
  if (devLocalhost) {
    if (isNaN(portNum) || portNum < 1 || portNum > 65535) return null;
  } else if (![80, 443].includes(portNum)) {
    return null;
  }

  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();
  if (!devLocalhost || portNum === (url.protocol === 'https:' ? 443 : 80)) {
    url.port = '';
  }
  url.hash = '';

  const kept = [];
  for (const [k, v] of url.searchParams.entries()) {
    if (TRACKING_PARAM_RE.test(k)) continue;
    kept.push([k, v]);
  }
  kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  url.search = '';
  for (const [k, v] of kept) url.searchParams.append(k, v);

  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  }
  if (!url.pathname) url.pathname = '/';

  const str = url.toString();
  return str.length <= 2048 ? str : null;
};

/**
 * Validates that a collection target is strictly public HTTP or HTTPS on ports 80/443
 * without credentials, IP literals, credential query keys, or internal host suffixes.
 */
export const validatePublicCollectionUrl = async (rawUrl, { allowHttp = true } = {}) => {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) {
    return { valid: false, reason: 'URL exceeds 2048 characters or is malformed.' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, reason: 'Malformed URL.' };
  }

  const devTestHost = isCloudFetchDevAllowedUrl(parsed);
  const devLocalhost = isAllowedDevLocalhost(parsed.hostname) || devTestHost;
  const allowedProtocols = (allowHttp || devLocalhost) ? ['http:', 'https:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    return { valid: false, reason: `Unsupported protocol '${parsed.protocol}'.` };
  }
  if (parsed.hash) {
    return { valid: false, reason: 'URL fragments are not accepted in collection requests.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'URL credentials are forbidden.' };
  }
  const effectivePort = parsed.port ? Number.parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
  if (devLocalhost) {
    if (isNaN(effectivePort) || effectivePort < 1 || effectivePort > 65535) {
      return { valid: false, reason: 'Invalid port number.' };
    }
  } else {
    if (![80, 443].includes(effectivePort)) {
      return { valid: false, reason: 'Only standard public HTTP (80) and HTTPS (443) ports are permitted.' };
    }
    if (net.isIP(parsed.hostname) || INTERNAL_HOST_RE.test(parsed.hostname)) {
      return { valid: false, reason: 'Direct IP literals and internal hostnames are forbidden.' };
    }
  }
  if ([...parsed.searchParams.keys()].some(k => CREDENTIAL_PARAM_RE.test(k))) {
    return { valid: false, reason: 'Credential-like query parameters are forbidden.' };
  }

  const check = devTestHost ? { valid: true, resolvedIp: null } : await validateTarget(parsed.toString(), { allowedPorts: allowHttp ? [80, 443] : [443] });
  if (!check.valid) return check;
  const canonicalUrl = canonicalizeUrl(parsed.toString());
  return {
    valid: true,
    url: parsed.toString(),
    canonicalUrl,
    domain: parsed.hostname.toLowerCase(),
    protocol: parsed.protocol,
    resolvedIp: check.resolvedIp,
  };
};

export const normalizeDomainRule = raw => String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];

export const isDomainAllowed = (urlOrHost, allowedDomains = [], seedDomain = '') => {
  let host = String(urlOrHost || '').toLowerCase();
  try {
    if (host.includes('://')) host = new URL(host).hostname.toLowerCase();
  } catch { return false; }
  const normalizedList = (allowedDomains || []).map(normalizeDomainRule).filter(Boolean);
  if (normalizedList.length === 0) {
    const base = normalizeDomainRule(seedDomain);
    if (!base) return false;
    return host === base || host.endsWith(`.${base}`);
  }
  return normalizedList.some(d => host === d || host.endsWith(`.${d}`));
};

/**
 * ReDoS-safe glob/substring exclusion matcher.
 */
export const matchesExcludedPattern = (urlString, patterns = []) => {
  const target = String(urlString || '').toLowerCase();
  for (const raw of patterns || []) {
    const pat = String(raw || '').trim().toLowerCase();
    if (!pat) continue;
    if (!pat.includes('*')) {
      if (target.includes(pat)) return pat;
      continue;
    }
    const parts = pat.split('*').filter(Boolean);
    let idx = 0;
    let matched = true;
    for (const part of parts) {
      const next = target.indexOf(part, idx);
      if (next === -1) { matched = false; break; }
      idx = next + part.length;
    }
    if (matched) return pat;
  }
  return null;
};

export const categorizeDiscoveredLink = (urlString, label = '', { seedDomain = '', allowedDomains = [], contentTypeHint = '' } = {}) => {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return 'external';
  }
  const pathLower = parsed.pathname.toLowerCase();
  const fullLower = `${parsed.hostname}${parsed.pathname}${parsed.search}`.toLowerCase();
  const hintLower = String(contentTypeHint || '').toLowerCase();

  if (pathLower.endsWith('.pdf') || hintLower.includes('application/pdf')) return 'pdf';
  if (/\.(?:csv|tsv|xlsx?|json|xml|md|txt|yaml|yml|zip|tar\.gz|docx?)$/i.test(pathLower)) {
    return /\.(?:md|txt|docx?)$/i.test(pathLower) ? 'document' : 'download';
  }
  if (!isDomainAllowed(parsed.hostname, allowedDomains, seedDomain)) {
    return 'external';
  }
  if (/\/(?:docs|documentation|guide|guides|reference|api|manual|tutorial|tutorials|wiki)(?:\/|$)/i.test(pathLower)) {
    return 'docs';
  }
  if (/\/(?:product|products|item|items|shop|store|catalogue|catalog|course|courses|pricing|dp|p)\b/i.test(pathLower)) {
    return 'product';
  }
  if (/\/(?:blog|posts?|articles?|news|stories|insights|changelog|research|updates)\b/i.test(pathLower) ||
      /\/\d{4}\/\d{2}\//.test(pathLower) ||
      /\b(?:read more|article|blog|post)\b/i.test(label || '')) {
    return 'article';
  }
  if (/download|export|attachment/i.test(fullLower)) return 'download';
  return 'internal';
};

/**
 * Parses a site's robots.txt rules for NetShareBot and User-agent: * directives.
 */
export const parseRobotsTxt = (rawText) => {
  const lines = String(rawText || '').split(/\r?\n/);
  const groups = { specific: [], wildcard: [] };
  let activeAgents = [];

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      const ua = val.toLowerCase();
      if (!activeAgents._lastWasUa) activeAgents = [];
      activeAgents.push(ua);
      activeAgents._lastWasUa = true;
      continue;
    }
    activeAgents._lastWasUa = false;
    const targetBuckets = [];
    if (activeAgents.some(a => a === 'netsharebot' || a === 'netshare')) targetBuckets.push(groups.specific);
    if (activeAgents.includes('*')) targetBuckets.push(groups.wildcard);

    for (const bucket of targetBuckets) {
      if (key === 'allow' || key === 'disallow') {
        bucket.push({ type: key, path: val });
      } else if (key === 'crawl-delay') {
        const secs = Number.parseFloat(val);
        if (Number.isFinite(secs) && secs >= 0) {
          bucket.crawlDelaySec = Math.min(30, secs);
        }
      }
    }
  }

  const chosen = groups.specific.length > 0 ? groups.specific : groups.wildcard;
  return {
    rules: chosen,
    crawlDelayMs: chosen.crawlDelaySec ? Math.round(chosen.crawlDelaySec * 1000) : 1000,
  };
};

export const isUrlAllowedByRobots = (policy, urlString) => {
  if (!policy || !Array.isArray(policy.rules) || policy.rules.length === 0) return true;
  let pathAndQuery = '/';
  try {
    const u = new URL(urlString);
    pathAndQuery = `${u.pathname}${u.search}`;
  } catch {
    return false;
  }

  let bestRule = null;
  let bestLen = -1;
  for (const rule of policy.rules) {
    if (!rule.path) continue;
    const pat = rule.path.endsWith('$') ? rule.path.slice(0, -1) : rule.path;
    const anchoredEnd = rule.path.endsWith('$');
    const segments = pat.split('*');
    let idx = 0;
    let matches = true;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (i === 0 && !seg) continue;
      if (i === 0 && pat[0] !== '*') {
        if (!pathAndQuery.startsWith(seg)) { matches = false; break; }
        idx = seg.length;
      } else if (seg) {
        const found = pathAndQuery.indexOf(seg, idx);
        if (found === -1) { matches = false; break; }
        idx = found + seg.length;
      }
    }
    if (matches && anchoredEnd && idx !== pathAndQuery.length) matches = false;
    if (matches && rule.path.length > bestLen) {
      bestLen = rule.path.length;
      bestRule = rule;
    }
  }
  return !bestRule || bestRule.type !== 'disallow';
};

/**
 * Extracts bounded public URLs from standard XML sitemaps without executing XML external entities.
 */
export const parseSitemapUrls = (xmlText = '', { baseUrl = null, seedDomain = '', allowedDomains = [], maxUrls = 60 } = {}) => {
  const raw = String(xmlText || '');
  if (!raw || raw.length > 2 * 1024 * 1024) return [];
  const results = [];
  const seen = new Set();
  const locRe = /<loc\b[^>]*>([\s\S]*?)<\/loc>/gi;
  let match;
  while ((match = locRe.exec(raw)) !== null && results.length < maxUrls) {
    const candidateRaw = String(match[1] || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&amp;/gi, '&')
      .trim();
    const canon = canonicalizeUrl(candidateRaw, baseUrl);
    if (!canon || seen.has(canon)) continue;
    let host = '';
    try { host = new URL(canon).hostname.toLowerCase(); } catch { continue; }
    if (!isDomainAllowed(host, allowedDomains, seedDomain)) continue;
    seen.add(canon);
    results.push({
      url: canon,
      canonicalUrl: canon,
      label: new URL(canon).pathname || canon,
      category: categorizeDiscoveredLink(canon, '', { seedDomain, allowedDomains }),
      fromSitemap: true,
    });
  }
  return results;
};
