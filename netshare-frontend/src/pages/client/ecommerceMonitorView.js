import { isAllowedDevLocalhostUrl } from '../../utils/devUrlValidation.js';

export const ECOMMERCE_SERVICE_TAGLINE =
  'Track public product prices, availability, discounts, and competitor changes automatically.';

export const ECOMMERCE_INTERVALS = [5, 15, 30, 60, 180, 360, 720, 1440];
export const isEcommerceCreationEnabled = capabilities => capabilities?.ecommerceMonitorEnabled === true && capabilities?.publicDataFetchEnabled === true;
const unsafePath = /(?:^|[.:])(?:__proto__|prototype|constructor|\$[^.]*)/i;

export function validateJsonFieldPath(value, { optional = false } = {}) {
  const input = String(value ?? '').trim();
  if (!input && optional) return true;
  if (!input || input.length > 256 || unsafePath.test(input)) return false;
  if (/^auto$/i.test(input)) return true;
  if (/^meta:[A-Za-z0-9_.:-]{1,120}$/i.test(input)) return true;
  if (/^css:[A-Za-z0-9_.*#[\]="' :,-]{1,120}$/.test(input) && !/[<>]/.test(input) && !/javascript:/i.test(input)) return true;
  const normalized = input.replace(/\[(0|[1-9]\d*)\]/g, '.$1');
  const parts = normalized.split('.');
  return parts.length <= 16 && parts.every(part => /^(?:[A-Za-z_][A-Za-z0-9_-]*|0|[1-9]\d*)$/.test(part) && (!/^\d+$/.test(part) || Number(part) <= 100000));
}

export function validateProductUrl(value) {
  try {
    const url = new URL(value);
    if (isAllowedDevLocalhostUrl(url)) return true;
    return url.protocol === 'https:' && (!url.port || url.port === '443') && !url.username && !url.password && !url.hash;
  } catch { return false; }
}

export function validateEcommerceInput(input) {
  const errors = {};
  if (!String(input.productName || '').trim() || input.productName.trim().length > 120) errors.productName = 'Enter a product name (up to 120 characters).';
  if (!validateProductUrl(input.productUrl)) errors.productUrl = 'Use a public HTTPS URL on port 443, without credentials or a fragment.';
  if (!String(input.targetRegion || '').trim()) errors.targetRegion = 'Choose an available region.';
  if (!validateJsonFieldPath(input.priceFieldPath)) errors.priceFieldPath = 'Enter a JSON path (product.price) or HTML extractor (auto, meta:..., css:...).';
  if (input.stockFieldPath && !validateJsonFieldPath(input.stockFieldPath, { optional: true })) errors.stockFieldPath = 'Enter a JSON path, HTML selector, or leave empty.';
  const currency = String(input.currency || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || currency === 'XXX' || currencyFractionDigits(currency) == null) errors.currency = 'Use a supported three-letter ISO currency code.';
  if (!Number.isInteger(Number(input.intervalMinutes)) || Number(input.intervalMinutes) < 5 || Number(input.intervalMinutes) > 1440) errors.intervalMinutes = 'Interval must be 5–1440 minutes.';
  if (!Number.isInteger(Number(input.maxRuns)) || Number(input.maxRuns) < 1 || Number(input.maxRuns) > 500) errors.maxRuns = 'Maximum runs must be 1–500.';
  if (!Number.isInteger(Number(input.creditBudget)) || Number(input.creditBudget) < 1 || Number(input.creditBudget) > 50000) errors.creditBudget = 'Budget must be 1–50,000 credits.';
  return errors;
}

const FRACTION_DIGIT_OVERRIDES = { PKR: 2 };

const currencyFractionDigits = currency => {
  const code = String(currency || '').trim().toUpperCase();
  if (Object.prototype.hasOwnProperty.call(FRACTION_DIGIT_OVERRIDES, code)) {
    return FRACTION_DIGIT_OVERRIDES[code];
  }
  try { return new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits; }
  catch { return null; }
};

export function formatMinorUnits(value, currency, exponent) {
  if (!Number.isSafeInteger(value) || value < 0 || !/^[A-Z]{3}$/.test(currency || '')) return 'Not recorded';
  const digits = Number.isInteger(exponent) ? exponent : currencyFractionDigits(currency);
  if (!Number.isInteger(digits) || digits < 0 || digits > 4) return 'Not recorded';
  const raw = String(value).padStart(digits + 1, '0');
  const whole = digits ? raw.slice(0, -digits) : raw;
  const fraction = digits ? raw.slice(-digits) : '';
  try {
    const groupedWhole = new Intl.NumberFormat('en', { maximumFractionDigits: 0 }).format(BigInt(whole));
    const symbol = new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: digits, maximumFractionDigits: digits }).formatToParts(0).find(part => part.type === 'currency')?.value || currency;
    return `${symbol}${groupedWhole}${digits ? `.${fraction}` : ''}`;
  } catch { return 'Not recorded'; }
}

export function summarizeMonitors(monitors) {
  const rows = Array.isArray(monitors) ? monitors : [];
  return {
    total: rows.length,
    active: rows.filter(item => item.status === 'active').length,
    inStock: rows.filter(item => item.stockAvailable === true).length,
    outOfStock: rows.filter(item => item.stockAvailable === false).length,
    changes: rows.reduce((sum, item) => sum + Number(item.priceDirection === 'increase' || item.priceDirection === 'decrease'), 0),
    checks: rows.reduce((sum, item) => sum + Number(item.completedRuns || 0), 0),
    credits: rows.reduce((sum, item) => sum + Number(item.spentCredits || 0), 0),
  };
}

export const displayTimestamp = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Not recorded';

export function observedPrice(observation, fallbackCurrency, fallbackExponent) {
  if (observation?.status !== 'observed') return 'Not recorded';
  return formatMinorUnits(observation.priceMinorUnits, observation.currency || fallbackCurrency, observation.currencyFractionDigits ?? fallbackExponent);
}

export function observedStock(observation) {
  if (observation?.status !== 'observed' || typeof observation.stockAvailable !== 'boolean') return 'Unknown';
  return observation.stockAvailable ? 'In stock' : 'Out of stock';
}

export function actualRefundCredits(response) {
  const amount = response?.monitor?.refundedCredits;
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}

export function formatPriceDelta(currentMinor, previousMinor, currency, exponent) {
  if (!Number.isSafeInteger(currentMinor) || !Number.isSafeInteger(previousMinor)) return null;
  const diff = currentMinor - previousMinor;
  if (diff === 0) return 'No change';
  const sign = diff > 0 ? '+' : '-';
  const formatted = formatMinorUnits(Math.abs(diff), currency, exponent);
  return formatted === 'Not recorded' ? null : `${sign}${formatted}`;
}

export const CONDITION_OPTIONS = [
  { value: 'unknown', label: 'Unspecified' },
  { value: 'new', label: 'New' },
  { value: 'refurbished', label: 'Refurbished' },
  { value: 'used', label: 'Used / Pre-owned' },
  { value: 'open_box', label: 'Open Box' },
];

export const MATCH_STATUS_META = {
  verified: { label: 'Verified Match', tone: 'good' },
  probable: { label: 'Probable Match', tone: 'warn' },
  unconfirmed: { label: 'Unconfirmed', tone: 'neutral' },
  different: { label: 'Different Product', tone: 'bad' },
};

export function classifyEcommerceHealth(monitor) {
  if (!monitor?.lastFailureCategory && !monitor?.lastErrorReason) return null;
  const cat = monitor.lastFailureCategory || 'network_error';
  const map = {
    captcha_blocked: {
      severity: 'critical',
      headline: 'Blocked by anti-bot or CAPTCHA protection',
      action: 'This retailer returned a human-verification challenge. NetShare never bypasses CAPTCHAs—switch to a public product feed/API or use another public URL.',
    },
    js_rendered: {
      severity: 'warning',
      headline: 'Webpage renders prices dynamically with JavaScript',
      action: 'Static HTML did not include JSON-LD or meta pricing. Point this monitor to the store’s public JSON endpoint (e.g. Shopify .json API) or run a Browser Page Inspection task.',
    },
    login_required: {
      severity: 'critical',
      headline: 'Authentication or sign-in required',
      action: 'Only publicly accessible product pages without login walls are supported for automated tracking.',
    },
    currency_mismatch: {
      severity: 'warning',
      headline: 'Page currency does not match monitor settings',
      action: `Update or recreate the monitor using the currency actually advertised on the page instead of ${monitor.currency || 'the selected currency'}.`,
    },
    selector_missing: {
      severity: 'warning',
      headline: 'Configured price or stock field could not be located',
      action: 'Try "auto" for standard product pages (JSON-LD/OpenGraph), or inspect the page markup/JSON keys to verify the field selector.',
    },
    http_error: {
      severity: 'critical',
      headline: 'Product URL returned an HTTP error status',
      action: 'Confirm the product URL is still live and not discontinued (404/410) or temporarily unavailable (5xx).',
    },
    unsupported_content: {
      severity: 'warning',
      headline: 'Unsupported or malformed product response',
      action: 'Ensure the URL returns UTF-8 HTML or valid JSON within the 1 MiB response limit.',
    },
    network_error: {
      severity: 'critical',
      headline: 'Could not complete regional product check',
      action: 'Verify public HTTPS reachability on port 443 and availability of nodes in your selected region.',
    },
  };
  const entry = map[cat] || map.network_error;
  return {
    category: cat,
    severity: entry.severity,
    headline: entry.headline,
    detail: monitor.lastErrorReason || 'Latest check failed before price extraction could complete.',
    action: entry.action,
  };
}
