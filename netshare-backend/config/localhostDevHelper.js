const LOCALHOST_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const DEV_LOCALHOST_FALLBACK_REGION = Object.freeze({
  countryCode: 'PK',
  countryName: 'Pakistan',
});

/**
 * Returns true ONLY in non-production runtime when ALLOW_LOCALHOST_TESTING=true
 * and the hostname is strictly an exact loopback host (`localhost`, `127.0.0.1`, `::1`).
 */
export const isAllowedDevLocalhost = (hostname, envVars = process.env) => {
  if (envVars.NODE_ENV === 'production' || envVars.ALLOW_LOCALHOST_TESTING !== 'true') {
    return false;
  }
  return LOCALHOST_DEV_HOSTS.has(String(hostname || '').trim().toLowerCase());
};

/**
 * Returns true ONLY in non-production runtime when ALLOW_LOCALHOST_TESTING=true
 * (and not explicitly disabled via ALLOW_LOCALHOST_DEVICE_ELIGIBLE=false),
 * allowing ADB-reverse / localhost-connected test nodes to be eligible for dev service testing.
 */
export const isDevLocalhostDeviceEligibleEnabled = (envVars = process.env) =>
  envVars.NODE_ENV !== 'production' &&
  envVars.ALLOW_LOCALHOST_TESTING === 'true' &&
  envVars.ALLOW_LOCALHOST_DEVICE_ELIGIBLE !== 'false';

/**
 * Resolves the synthetic dev fallback region for localhost-connected test devices.
 */
export const getDevLocalhostDeviceRegion = (resolveSupportedCountryFn, envVars = process.env) => {
  const configured = typeof envVars.DEV_LOCALHOST_NODE_REGION === 'string'
    ? envVars.DEV_LOCALHOST_NODE_REGION.trim()
    : '';
  if (configured && typeof resolveSupportedCountryFn === 'function') {
    const resolved = resolveSupportedCountryFn(configured);
    if (resolved) return resolved;
  }
  return DEV_LOCALHOST_FALLBACK_REGION;
};

/**
 * Identifies a connected node whose HTTP/Socket peer is loopback/ADB-reverse (`local_loopback`)
 * and is not masked behind an external VPN.
 */
export const isEligibleDevLocalhostNode = (node, envVars = process.env) => {
  if (!node || !isDevLocalhostDeviceEligibleEnabled(envVars)) return false;
  if (node.externalVpnDetected === true) return false;
  return (
    node.geoDetectionMethod === 'local_loopback' ||
    node.egressDetectionMethod === 'local_loopback'
  );
};
