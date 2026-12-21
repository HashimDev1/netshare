/**
 * Plain-English failure reasons shared by the e-commerce and content change monitors.
 *
 * Stored records keep their technical failureCategory / errorReason. This helper turns them
 * into one sentence plus one suggested action, so no screen has to show a code.
 */

const REASONS = Object.freeze({
  pending_allocation_timeout: {
    message: 'No NetShare device in the chosen region was free to run this check in time.',
    action: 'Try again later, choose another region, or switch this monitor to cloud checks.',
  },
  cloud_execution_timeout: {
    message: 'The cloud check did not finish before its deadline.',
    action: 'Run the check again. If it keeps happening, the website may be very slow.',
  },
  node_connection_lost: {
    message: 'The NetShare device running this check disconnected before it finished.',
    action: 'Run the check again. The credits for this check were returned.',
  },
  check_interrupted: {
    message: 'The check was interrupted before it finished.',
    action: 'Run the check again. The credits for this check were returned.',
  },
  http_401: {
    message: 'The website asked for a sign-in before showing this page.',
    action: 'Use a public page that opens without an account.',
  },
  http_403: {
    message: 'The website refused the request (HTTP 403).',
    action: 'The site may block automated visits. Try another region, or use a public product feed if the site has one.',
  },
  http_404: {
    message: 'The page was not found (HTTP 404).',
    action: 'Open the link yourself. If the page moved, create a monitor for its new address.',
  },
  http_410: {
    message: 'The website says this page was removed for good (HTTP 410).',
    action: 'Stop this monitor or point a new one at a page that still exists.',
  },
  http_429: {
    message: 'The website is limiting how often it can be visited (HTTP 429).',
    action: 'Use a longer interval between checks.',
  },
  http_5xx: {
    message: 'The website had a server error and could not show the page.',
    action: 'This is usually temporary. The next check may work.',
  },
  http_error: {
    message: 'The website answered with an error instead of the page.',
    action: 'Open the link yourself to confirm that the page still works.',
  },
  captcha_detected: {
    message: 'The website showed a "prove you are human" check instead of the page.',
    action: 'NetShare does not bypass these checks. Use another public page or an official product feed.',
  },
  login_required: {
    message: 'The page needs a sign-in, so its content could not be read.',
    action: 'Use a public page that opens without an account.',
  },
  js_rendered: {
    message: 'The page builds its content with JavaScript, so there was nothing to read in the page itself.',
    action: 'Use the store\'s public product feed address, or run a Browser Page Inspection.',
  },
  price_not_found: {
    message: 'The page loaded, but no price was found on it.',
    action: 'Check that the link opens one product, or set the price field for this page.',
  },
  currency_mismatch: {
    message: 'The page shows prices in a different currency from this monitor, so the price was not compared.',
    action: 'Create a monitor in the currency shown on the page.',
  },
  currency_not_detected: {
    message: 'A price was found, but the page does not say which currency it is in.',
    action: 'Create the monitor again and choose the currency yourself.',
  },
  timeout: {
    message: 'The website took too long to answer.',
    action: 'This is often temporary. Run the check again.',
  },
  dns_failure: {
    message: 'The website address could not be found.',
    action: 'Check the spelling of the address and that the site is still online.',
  },
  tls_error: {
    message: 'A secure connection to the website could not be made.',
    action: 'The site may have a certificate problem. Open it in a browser to check.',
  },
  redirect_error: {
    message: 'The website sent the check to another address that could not be followed.',
    action: 'Open the link yourself and use the final address it lands on.',
  },
  response_too_large: {
    message: 'The page is too large to check.',
    action: 'Use a smaller page, such as the product page itself.',
  },
  empty_response: {
    message: 'The website answered, but the page was empty.',
    action: 'Open the link yourself to confirm that it shows content.',
  },
  unsupported_content: {
    message: 'The address returned something that is not a readable web page or product feed.',
    action: 'Use the address of a normal web page or a JSON product feed.',
  },
  security_rejected: {
    message: 'The address points to a private or restricted network, so it was not opened.',
    action: 'Use a public website address.',
  },
  network_error: {
    message: 'The website could not be reached.',
    action: 'Check that the site is online, then run the check again.',
  },
  unknown: {
    message: 'The check could not be completed.',
    action: 'Run the check again. If it keeps failing, contact support.',
  },
});

const ALIASES = Object.freeze({
  captcha_blocked: 'captcha_detected',
  selector_missing: 'price_not_found',
  dns_error: 'dns_failure',
  etimedout: 'timeout',
  enotfound: 'dns_failure',
  ssrf_blocked: 'security_rejected',
  target_rejected: 'security_rejected',
  redirect_limit: 'redirect_error',
  backend_recovery_timeout: 'check_interrupted',
  session_timeout: 'check_interrupted',
  task_failed: 'check_interrupted',
  node_disconnected: 'node_connection_lost',
  client_disconnected: 'node_connection_lost',
  negotiation_timeout: 'node_connection_lost',
  dc_open_timeout: 'node_connection_lost',
  idle_timeout: 'node_connection_lost',
  ice_failed: 'node_connection_lost',
  ice_timeout: 'node_connection_lost',
});

export const MONITOR_FAILURE_CODES = Object.freeze(Object.keys(REASONS));

/** Categories that say little on their own; the stored message may be more specific. */
const VAGUE = new Set(['network_error', 'http_error', 'unknown', 'captcha_detected', 'login_required']);

const codeFromHttpStatus = (status) => {
  if (!Number.isInteger(status) || status < 400) return null;
  if (REASONS[`http_${status}`]) return `http_${status}`;
  return status >= 500 ? 'http_5xx' : 'http_error';
};

const codeFromMessage = (text) => {
  const raw = String(text || '');
  const lower = raw.toLowerCase();
  if (!lower.trim()) return null;
  const leading = /^([a-z][a-z0-9_]+)(?=[.:\s]|$)/i.exec(raw.trim())?.[1]?.toLowerCase();
  if (leading && leading !== 'timeout') {
    if (ALIASES[leading]) return ALIASES[leading];
    if (REASONS[leading]) return leading;
  }
  if (/captcha|anti-bot|verify you are human/.test(lower)) return 'captcha_detected';
  if (/node allocation|allocation deadline|before node/.test(lower)) return 'pending_allocation_timeout';
  if (/stalled|orphaned|restart/.test(lower)) return 'check_interrupted';
  const status = /\bhttp\s+(\d{3})\b/.exec(lower);
  const fromStatus = status ? codeFromHttpStatus(Number(status[1])) : null;
  if (fromStatus) return fromStatus;
  if (/empty response/.test(lower)) return 'empty_response';
  if (/ssrf|private\/reserved|private or restricted|restricted address|blocked hostname|blocked ip|rebinding|not allowed for this cloud check/.test(lower)) return 'security_rejected';
  if (/redirect/.test(lower)) return 'redirect_error';
  if (/timed?\s?out|timeout/.test(lower)) return 'timeout';
  if (/enotfound|eai_again|\bdns\b/.test(lower)) return 'dns_failure';
  if (/certificate|\btls\b|\bssl\b/.test(lower)) return 'tls_error';
  if (/content-type|malformed json|did not return json or html/.test(lower)) return 'unsupported_content';
  if (/size limit|exceeds 1 mib/.test(lower)) return 'response_too_large';
  if (/econnrefused|econnreset|socket hang up|network/.test(lower)) return 'network_error';
  return null;
};

/** Reduces any stored category, status or message to one of MONITOR_FAILURE_CODES. */
export const resolveMonitorFailureCode = ({ failureCategory = null, errorReason = null, httpStatus = null } = {}) => {
  const key = String(failureCategory || '').trim().toLowerCase();
  const stored = REASONS[key] ? key : (ALIASES[key] || null);
  if (stored && !VAGUE.has(stored)) return stored;
  // Older records used captcha_blocked / login_required for every 403 or 401. The message tells which it was.
  const fromMessage = codeFromMessage(errorReason);
  if (fromMessage && fromMessage !== 'network_error') return fromMessage;
  return (stored === 'captcha_detected' ? stored : codeFromHttpStatus(httpStatus)) || stored || fromMessage || 'unknown';
};

/**
 * @returns {{ code: string, message: string, suggestedAction: string }}
 */
export const describeMonitorFailure = ({ failureCategory = null, errorReason = null, httpStatus = null, detectedCurrency = null, monitorCurrency = null } = {}) => {
  const code = resolveMonitorFailureCode({ failureCategory, errorReason, httpStatus });
  const entry = REASONS[code];
  if (code === 'currency_mismatch' && detectedCurrency && monitorCurrency) {
    return {
      code,
      message: `The page shows prices in ${detectedCurrency}, but this monitor tracks ${monitorCurrency}, so the price was not compared.`,
      suggestedAction: `Create a monitor for this page in ${detectedCurrency}.`,
    };
  }
  return { code, message: entry.message, suggestedAction: entry.action };
};

export default { MONITOR_FAILURE_CODES, resolveMonitorFailureCode, describeMonitorFailure };
