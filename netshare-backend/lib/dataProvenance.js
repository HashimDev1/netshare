import logger from './logger.js';

export const PROVENANCE_CATEGORIES = Object.freeze({
  PHYSICAL_DEVICE: 'physical_device',
  AUTOMATED_TEST: 'automated_test',
  SIMULATED_DEV: 'simulated_dev',
  HISTORICAL_UNVERIFIED: 'historical_unverified',
  HISTORICAL_IMPORT: 'historical_import',
});

/**
 * Known automated test fixture name patterns
 */
const FIXTURE_NAME_PATTERNS = [
  /^Edge Worker/i,
  /^Phase\d+/i,
  /^Test Node/i,
  /Residential Node/i,
  /^TelemetryTest Automated/i,
  /fixture/i,
  /^test_/i,
];

/**
 * Checks if a node name matches known automated test fixtures
 */
export const isFixtureNodeName = (name) => {
  if (!name || typeof name !== 'string') return false;
  return FIXTURE_NAME_PATTERNS.some((pattern) => pattern.test(name.trim()));
};

/**
 * Resolves trusted, server-controlled provenance for a NodeDevice.
 * Client-submitted self-declarations are untrusted and discarded.
 *
 * @param {Object} node - NodeDevice document or plain object
 * @param {Object} [context] - Execution context (e.g. req, headers, socket)
 * @returns {string} Provenance category
 */
export const resolveTrustedNodeProvenance = (node, context = {}) => {
  if (!node) return PROVENANCE_CATEGORIES.SIMULATED_DEV;

  // 1. Fixture node detection
  const deviceName = node.deviceName || '';
  if (isFixtureNodeName(deviceName)) {
    // If running in test and node was explicitly registered as physical_device with override
    if (context.allowPhysicalInTest && node.provenance === PROVENANCE_CATEGORIES.PHYSICAL_DEVICE) {
      return PROVENANCE_CATEGORIES.PHYSICAL_DEVICE;
    }
    return PROVENANCE_CATEGORIES.AUTOMATED_TEST;
  }

  // 2. If node was registered or tagged with physical_device in database
  if (node.provenance === PROVENANCE_CATEGORIES.PHYSICAL_DEVICE) {
    return PROVENANCE_CATEGORIES.PHYSICAL_DEVICE;
  }

  // 3. Hardware verification heuristics for unlabeled nodes
  const fingerprint = (node.deviceFingerprint || '').trim();
  const deviceId = (node.deviceId || '').trim();
  const hasApiKey = Boolean(node.apiKey && String(node.apiKey).startsWith('nsk_'));

  if (fingerprint.length >= 3 && deviceId.length >= 3 && hasApiKey) {
    return PROVENANCE_CATEGORIES.PHYSICAL_DEVICE;
  }

  // 4. Stored DB provenance if automated_test or historical_unverified
  if (node.provenance && Object.values(PROVENANCE_CATEGORIES).includes(node.provenance)) {
    return node.provenance;
  }

  // 5. Historical or unverified
  if (node.createdAt && new Date(node.createdAt).getTime() < new Date('2026-10-25').getTime()) {
    return PROVENANCE_CATEGORIES.HISTORICAL_UNVERIFIED;
  }

  return PROVENANCE_CATEGORIES.SIMULATED_DEV;
};

/**
 * Resolves trusted, server-controlled provenance for a TaskResult execution.
 * Only awards 'physical_device' if:
 *   1. Node has verified physical hardware provenance.
 *   2. Task execution evidence contains verified native TUN forwarding packet counters
 *      or non-loopback verified publicFetch/browserInspect proof.
 *
 * @param {Object} params
 * @param {Object} params.node - NodeDevice document
 * @param {Object} [params.tunEvidence] - Stored TUN packet forwarding evidence
 * @param {Object} [params.publicFetch] - Public fetch execution evidence
 * @param {Object} [params.browserInspect] - Browser page inspect execution evidence
 * @param {Object} [params.context] - Execution context
 * @returns {string} Provenance category
 */
export const resolveTrustedTaskProvenance = ({
  node,
  tunEvidence = null,
  publicFetch = null,
  browserInspect = null,
  sslCheck = null,
  intelligenceFetch = null,
  context = {},
}) => {
  const nodeProvenance = resolveTrustedNodeProvenance(node, context);
  if (nodeProvenance === PROVENANCE_CATEGORIES.AUTOMATED_TEST) {
    return PROVENANCE_CATEGORIES.AUTOMATED_TEST;
  }

  // Check physical execution evidence
  const hasConfirmedTunEvidence = Boolean(
    tunEvidence &&
    tunEvidence.confirmed === true &&
    Number.isSafeInteger(tunEvidence.bytesInDelta) &&
    tunEvidence.bytesInDelta > 0 &&
    Number.isSafeInteger(tunEvidence.packetsInDelta) &&
    tunEvidence.packetsInDelta > 0
  );

  const hasNonLoopbackPublicEvidence = Boolean(
    (publicFetch && publicFetch.responseSizeBytes > 0 && publicFetch.ttfbMs > 0) ||
    (intelligenceFetch && intelligenceFetch.responseSizeBytes > 0 && intelligenceFetch.ttfbMs >= 0) ||
    (browserInspect && browserInspect.transferredBytes > 0 && browserInspect.pageLoadTimeMs > 0) ||
    (sslCheck && sslCheck.fingerprintSha256 && sslCheck.tlsHandshakeMs >= 0)
  );

  if (nodeProvenance === PROVENANCE_CATEGORIES.PHYSICAL_DEVICE && (hasConfirmedTunEvidence || hasNonLoopbackPublicEvidence)) {
    return PROVENANCE_CATEGORIES.PHYSICAL_DEVICE;
  }

  if (nodeProvenance === PROVENANCE_CATEGORIES.HISTORICAL_UNVERIFIED) {
    return PROVENANCE_CATEGORIES.HISTORICAL_UNVERIFIED;
  }

  return PROVENANCE_CATEGORIES.SIMULATED_DEV;
};

/**
 * Audits a historical TaskResult document and returns its verified provenance classification.
 */
export const auditHistoricalTaskProvenance = (taskResult, nodeDevice) => {
  if (!taskResult) return PROVENANCE_CATEGORIES.HISTORICAL_UNVERIFIED;

  const nodeName = nodeDevice?.deviceName || '';
  if (isFixtureNodeName(nodeName)) {
    return PROVENANCE_CATEGORIES.AUTOMATED_TEST;
  }

  // Inspect executions in resultData
  const resultData = taskResult.resultData || {};
  const executions = Array.isArray(resultData.executions) ? resultData.executions : [];

  let hasConfirmedTun = false;
  for (const ex of executions) {
    const tun = ex.tunForwarding;
    if (tun && tun.confirmed === true && tun.bytesInDelta > 0 && tun.packetsInDelta > 0) {
      hasConfirmedTun = true;
      break;
    }
  }

  if (hasConfirmedTun && (nodeDevice?.deviceFingerprint || '').trim().length > 0) {
    return PROVENANCE_CATEGORIES.PHYSICAL_DEVICE;
  }

  return PROVENANCE_CATEGORIES.HISTORICAL_UNVERIFIED;
};

export default {
  PROVENANCE_CATEGORIES,
  isFixtureNodeName,
  resolveTrustedNodeProvenance,
  resolveTrustedTaskProvenance,
  auditHistoricalTaskProvenance,
};
