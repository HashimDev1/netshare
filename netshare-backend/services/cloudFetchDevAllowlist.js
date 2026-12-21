/**
 * Development-only allowlist for cloud fetches of a local test server.
 *
 * CLOUD_FETCH_DEV_ALLOW_HOSTS="127.0.0.1:8099" lets the cloud executor open exactly that host and
 * port. It is ignored when NODE_ENV is "production". Every other address keeps the full SSRF checks.
 */
import logger from '../lib/logger.js';

const LOOPBACK_ENTRY = /^(?:127\.0\.0\.1|localhost):(\d{1,5})$/;

/** Accepts loopback host:port pairs only, so a typo can never open a private network address. */
export const parseCloudFetchDevAllowHosts = (envVars = process.env) => {
  if (envVars.NODE_ENV === 'production') return new Set();
  return new Set(String(envVars.CLOUD_FETCH_DEV_ALLOW_HOSTS || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => {
      const port = Number(LOOPBACK_ENTRY.exec(entry)?.[1]);
      return port > 0 && port <= 65535;
    }));
};

/** True only for an http(s) address whose host and port are listed exactly, outside production. */
export const isCloudFetchDevAllowedUrl = (url, envVars = process.env) => {
  const allowed = parseCloudFetchDevAllowHosts(envVars);
  if (!allowed.size) return false;
  let parsed;
  try { parsed = url instanceof URL ? url : new URL(String(url)); } catch { return false; }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  return allowed.has(`${parsed.hostname.toLowerCase()}:${port}`);
};

/** Logged when the cloud executor loads, so an active exception is always visible at startup. */
export const logCloudFetchDevAllowlist = (envVars = process.env) => {
  const raw = String(envVars.CLOUD_FETCH_DEV_ALLOW_HOSTS || '').trim();
  if (!raw) return;
  const hosts = [...parseCloudFetchDevAllowHosts(envVars)];
  if (hosts.length) logger.warn({ hosts }, 'DEV ONLY: cloud fetch may open these local test hosts');
  else logger.warn('CLOUD_FETCH_DEV_ALLOW_HOSTS is set but ignored (production, or no valid loopback host:port)');
};
