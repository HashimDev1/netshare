/**
 * Separates "the website failed" from "NetShare could not run the check".
 *
 * Only the first is downtime. The second is stored as outcome "check_error" and never counts against
 * uptime or opens an incident. Both sides are decided from evidence in the recorded reason, so a real
 * failure such as a refused connection is never hidden as a check error.
 */

// Order matters: a specific NetShare reason may also contain words such as "timeout".
const CHECK_ERRORS = [
  [/pagespeed|lighthouse|globalping|ripe[\s_]?atlas|cloud performance testing is disabled|provider\b.*\b(?:disabled|not configured|unavailable)/i,
    'provider_unavailable', 'a measurement service it needs is switched off or not available'],
  [/cloud(?:[\s_]execution)?[\s_](?:is[\s_])?(?:disabled|unavailable)|CLOUD_DISABLED|CLOUD_EXECUTION_(?:ENABLED|UNAVAILABLE)/i,
    'cloud_disabled', 'cloud checks are switched off on this server'],
  [/pending_allocation_timeout|no\s+eligible|node_unavailable|node allocation|allocation deadline|timeout_before_dispatch/i,
    'no_device', 'no device was available in this region before the deadline'],
  [/cloud_execution_timeout|processing deadline/i, 'deadline_exceeded', 'it did not finish before NetShare\'s own deadline'],
  [/backend_recovery|recovery_orphan|could not resume|orphaned|stalled|\bstale\b|across restart/i, 'interrupted', 'it was interrupted before it finished'],
  [/\bunverified\b|region (?:mismatch|could not be verified)/i, 'region_unverified', 'the region of the device could not be confirmed'],
  [/private\/reserved|private or restricted|blocked (?:hostname|ip)|unauthorized port|ssrf|rebinding|security_rejected|not allowed for this cloud check/i,
    'address_not_allowed', 'this address is not allowed for monitoring'],
  [/\b(?:EAI_AGAIN|ENETUNREACH|ENETDOWN|EADDRNOTAVAIL|EMFILE)\b/, 'checker_network', 'the server running the check had a network problem'],
  [/_disconnected|webrtc|\bice\b|ice_|dc_open|negotiation_timeout|idle_timeout|session_timeout|route_expired|\boffline\b|\bvpn\b|\bnode\b/i,
    'device_lost', 'the device running it disconnected before it finished'],
];

const TARGET_FAILURES = [
  [/enotfound|nxdomain|unknown\s?host|unable to resolve host|no address associated|\bdns\b/i, 'dns_failure'],
  [/\b(?:tls|ssl|certificate|cert|handshake|pkix|eproto)\b|CERT_|UNABLE_TO_VERIFY|SELF_SIGNED/i, 'tls_failure'],
  [/\b(?:timeout|timed out|etimedout)\b/i, 'timeout'],
  [/econnrefused|econnreset|ehostunreach|epipe|socket hang up|connection (?:was )?(?:refused|reset|closed)|failed to connect|no route to host|parse error|hpe_|redirect/i, 'target_unreachable'],
];

const INTERNAL = ['internal_error', 'an internal error stopped it'];
const PREFIX = 'NetShare couldn\'t run this check: ';

/**
 * What a reason says when no HTTP response was received.
 * @returns {{ kind: 'check_error' | 'target', category: string } | null} null when it says nothing usable
 */
export const classifyUptimeFailureReason = (reason) => {
  const text = String(reason || '');
  if (text.startsWith(PREFIX)) {
    const known = [...CHECK_ERRORS.map(([, code, sentence]) => [code, sentence]), INTERNAL].find(([, sentence]) => text.includes(sentence));
    return { kind: 'check_error', category: known?.[0] || INTERNAL[0] };
  }
  const checkError = CHECK_ERRORS.find(([pattern]) => pattern.test(text));
  if (checkError) return { kind: 'check_error', category: checkError[1] };
  const target = TARGET_FAILURES.find(([pattern]) => pattern.test(text));
  return target ? { kind: 'target', category: target[1] } : null;
};

/** One sentence for the client, without setting names or codes. */
export const describeUptimeCheckError = (reason, category = null) => {
  const text = String(reason || '');
  if (text.startsWith(PREFIX)) return text;
  const code = classifyUptimeFailureReason(text)?.category || category;
  const sentence = CHECK_ERRORS.find(([, known]) => known === code)?.[2]
    || (code === 'node_unavailable' ? CHECK_ERRORS.find(([, known]) => known === 'no_device')[2] : null)
    || (code === 'unverified_region' ? CHECK_ERRORS.find(([, known]) => known === 'region_unverified')[2] : null)
    || INTERNAL[1];
  return `${PREFIX}${sentence}.`;
};

/** True for a finished run that says nothing about the website. Also understands runs stored before "check_error" existed. */
export const isUptimeCheckError = (run) => {
  if (!run || !['completed', 'failed'].includes(run.status)) return false;
  if (run.outcomeCategory === 'check_error') return true;
  const noResponse = run.httpStatus == null;
  const evidence = noResponse ? classifyUptimeFailureReason(run.errorReason) : null;
  if (evidence) return evidence.kind === 'check_error';
  return run.outcomeCategory === 'node_unavailable' || ['node_unavailable', 'unverified_region'].includes(run.failureCategory)
    || (noResponse && [run.outcomeCategory, run.failureCategory].includes('measurement_failed'));
};
