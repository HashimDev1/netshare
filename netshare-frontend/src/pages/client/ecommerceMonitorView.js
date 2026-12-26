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
  // Empty means: use the currency shown on the page.
  if (currency && (!/^[A-Z]{3}$/.test(currency) || currency === 'XXX' || currencyFractionDigits(currency) == null)) errors.currency = 'Use a three-letter currency code such as USD, or leave it empty.';
  if (!Number.isInteger(Number(input.intervalMinutes)) || Number(input.intervalMinutes) < 5 || Number(input.intervalMinutes) > 1440) errors.intervalMinutes = 'Interval must be 5–1440 minutes.';
  if (!Number.isInteger(Number(input.maxRuns)) || Number(input.maxRuns) < 1 || Number(input.maxRuns) > 500) errors.maxRuns = 'Maximum runs must be 1–500.';
  if (!Number.isInteger(Number(input.creditBudget)) || Number(input.creditBudget) < 1 || Number(input.creditBudget) > 50000) errors.creditBudget = 'Budget must be 1–50,000 credits.';
  return errors;
}

const FRACTION_DIGIT_OVERRIDES = { PKR: 2 };

export const currencyFractionDigits = currency => {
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

/** "-10.00" -> "10", "4.50" -> "4.5" */
const trimPercent = (value) => String(value ?? '').replace(/^-/, '').replace(/\.0+$|(\.\d*?)0+$/, '$1');

const productKeyOf = (m) => `${m.projectId || m._id}::${String(m.productGroupName || m.productName || '').trim().toLowerCase()}`;

/** Totals for a list of monitors. All numbers come from stored checks. */
export function summarizeEcommerceDashboard(monitors = []) {
  const rows = Array.isArray(monitors) ? monitors : [];
  return {
    products: new Set(rows.map(productKeyOf)).size,
    sellers: rows.length,
    priceChanges24h: rows.reduce((sum, m) => sum + Number(m.activity?.priceChanges24h || 0), 0),
    outOfStock: rows.filter((m) => m.stockAvailable === false).length,
  };
}

/** One group per project (in the order given), then the monitors without a project. Empty groups are left out. */
export function groupMonitorsByProject(monitors = [], projects = []) {
  const rows = Array.isArray(monitors) ? monitors : [];
  const known = new Set((projects || []).map((p) => String(p._id)));
  const groups = (projects || []).map((project) => ({
    id: String(project._id), name: project.name, project, monitors: rows.filter((m) => String(m.projectId || '') === String(project._id)),
  }));
  groups.push({ id: 'none', name: 'No project', project: null, monitors: rows.filter((m) => !m.projectId || !known.has(String(m.projectId))) });
  return groups.filter((group) => group.monitors.length).map((group) => ({ ...group, totals: summarizeEcommerceDashboard(group.monitors) }));
}

export const POSITION_META = {
  cheapest: { label: 'Cheapest', className: 'completed' },
  mid: { label: 'Mid', className: 'pending' },
  most_expensive: { label: 'Most expensive', className: 'failed' },
};

/** Last stored change in words, or null when nothing has changed. */
export function describeLastChange(monitor) {
  const change = monitor?.activity?.lastChange;
  if (!change) return null;
  const percent = trimPercent(change.percent);
  const text = {
    price_down: `Price down ${percent}%`, price_up: `Price up ${percent}%`, restocked: 'Back in stock',
    out_of_stock: 'Went out of stock', promotion_started: 'Promotion started', promotion_ended: 'Promotion ended',
  }[change.kind];
  return text ? { text, at: change.at, tone: { price_down: 'good', price_up: 'bad', restocked: 'good', out_of_stock: 'bad' }[change.kind] || 'neutral' } : null;
}

export const formatStock = (item) => {
  if (item?.stockAvailable === true) return Number.isInteger(item.stockQuantity) ? `In stock (${item.stockQuantity})` : 'In stock';
  return item?.stockAvailable === false ? 'Out of stock' : 'Not stated';
};

export const displayTimestamp = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Not recorded';

export function observedPrice(observation, fallbackCurrency, fallbackExponent) {
  if (observation?.status !== 'observed') return 'Not recorded';
  return formatMinorUnits(observation.priceMinorUnits, observation.currency || fallbackCurrency, observation.currencyFractionDigits ?? fallbackExponent);
}

export function observedStock(observation) {
  if (observation?.status !== 'observed' || typeof observation.stockAvailable !== 'boolean') return 'Unverified';
  return observation.stockAvailable ? 'In Stock' : 'Out of Stock';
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
  // The API explains every failure in one sentence and one action. The map below only serves older responses.
  if (monitor.lastFailure) {
    return {
      category: monitor.lastFailure.code,
      severity: 'warning',
      headline: 'The last check failed',
      detail: `${monitor.lastFailure.message} ${monitor.lastFailure.suggestedAction}`,
      action: monitor.lastFailure.suggestedAction,
    };
  }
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

export function getAvailabilityBadgeMeta(stockAvailable) {
  if (stockAvailable === true) {
    return { label: 'In Stock', tone: 'completed' };
  }
  if (stockAvailable === false) {
    return { label: 'Out of Stock', tone: 'failed' };
  }
  return { label: 'Unverified', tone: 'pending' };
}

export function buildEcommerceBusinessInsights(group, allGroups = []) {
  const listings = Array.isArray(group?.listings) ? group.listings : [];
  if (!listings.length) return null;

  const currency = String(group.currency || '').toUpperCase();
  const exponent = Number.isInteger(group.currencyFractionDigits) ? group.currencyFractionDigits : 2;
  const groups = Array.isArray(allGroups) ? allGroups : [];

  const isSameCurrency = item => !item?.currency || String(item.currency).toUpperCase() === currency;
  const isCompatibleVariant = item => item?.matchStatus !== 'different';
  const hasValidPrice = item => Number.isSafeInteger(item?.listedPriceMinorUnits) && item.listedPriceMinorUnits >= 0;

  const comparableAll = listings
    .filter(item => isSameCurrency(item) && isCompatibleVariant(item) && hasValidPrice(item))
    .sort((a, b) => a.listedPriceMinorUnits - b.listedPriceMinorUnits);

  const freshComparable = comparableAll.filter(item => item.isStale !== true);
  const pricedForRanking = freshComparable.length > 0 ? freshComparable : comparableAll;

  const insights = [];
  const labelFor = item => item.seller || item.websiteDomain || item.productName || 'Listing';

  if (pricedForRanking.length > 0) {
    const lowest = pricedForRanking[0];
    const lowestPriceText = formatMinorUnits(lowest.listedPriceMinorUnits, currency, exponent);
    const lowestAvail = getAvailabilityBadgeMeta(lowest.stockAvailable).label;
    const staleTag = lowest.isStale ? ' (stale observation)' : '';
    insights.push(
      `${labelFor(lowest)} has the lowest comparable observed listing at ${lowestPriceText}${staleTag} — availability: ${lowestAvail}.`
    );

    // If lowest priced isn't verified In Stock, call out the lowest verified In Stock listing separately
    if (lowest.stockAvailable !== true) {
      const lowestInStock = pricedForRanking.find(item => item.stockAvailable === true);
      if (lowestInStock) {
        const diff = lowestInStock.listedPriceMinorUnits - lowest.listedPriceMinorUnits;
        insights.push(
          `${labelFor(lowestInStock)} is the lowest verified In Stock listing at ${formatMinorUnits(lowestInStock.listedPriceMinorUnits, currency, exponent)}` +
          (diff > 0 ? ` (${formatMinorUnits(diff, currency, exponent)} above ${labelFor(lowest)}).` : '.')
        );
      }
    }
  } else {
    insights.push('No comparable listings have a verified price observation yet.');
  }

  // Exact price difference between comparable stores in the same currency & compatible variant
  const inStockComparable = pricedForRanking.filter(item => item.stockAvailable === true);
  if (inStockComparable.length >= 2) {
    const cheaper = inStockComparable[0];
    const higher = inStockComparable[1];
    const diff = higher.listedPriceMinorUnits - cheaper.listedPriceMinorUnits;
    if (diff > 0) {
      insights.push(`${labelFor(cheaper)} is ${formatMinorUnits(diff, currency, exponent)} cheaper than ${labelFor(higher)} (both verified In Stock, ${currency}).`);
    } else {
      insights.push(`${labelFor(cheaper)} and ${labelFor(higher)} are tied at the same verified In Stock price.`);
    }
  } else if (pricedForRanking.length >= 2) {
    const cheaper = pricedForRanking[0];
    const higher = pricedForRanking[1];
    const diff = higher.listedPriceMinorUnits - cheaper.listedPriceMinorUnits;
    if (diff > 0) {
      insights.push(`${labelFor(cheaper)} is listed ${formatMinorUnits(diff, currency, exponent)} below ${labelFor(higher)} (${currency}; confirm availability before ordering).`);
    }
  }

  const unverifiedStores = listings
    .filter(item => item.stockAvailable == null)
    .map(labelFor);
  if (unverifiedStores.length > 0) {
    insights.push(`${unverifiedStores.slice(0, 3).join(', ')}${unverifiedStores.length > 3 ? ` and ${unverifiedStores.length - 3} more` : ''} ${unverifiedStores.length === 1 ? 'has' : 'have'} unverified availability.`);
  }

  const outOfStockStores = listings
    .filter(item => item.stockAvailable === false)
    .map(labelFor);
  if (outOfStockStores.length > 0) {
    insights.push(`${outOfStockStores.slice(0, 3).join(', ')} ${outOfStockStores.length === 1 ? 'is' : 'are'} currently Out of Stock.`);
  }

  const differentVariantListings = listings.filter(item => item.matchStatus === 'different');
  if (differentVariantListings.length > 0) {
    insights.push(`${differentVariantListings.length} listing${differentVariantListings.length === 1 ? ' was' : 's were'} excluded from price comparisons due to incompatible product variant or condition.`);
  }

  const uncertainMatchListings = listings.filter(item => item.matchStatus && item.matchStatus !== 'verified' && item.matchStatus !== 'different');
  if (uncertainMatchListings.length > 0) {
    insights.push('One or more listings have probable or unconfirmed product matching — confirm identical model, variant, and warranty before comparing.');
  }

  const missingPriceStores = listings.filter(item => !hasValidPrice(item)).map(labelFor);
  if (missingPriceStores.length > 0) {
    insights.push(`${missingPriceStores.slice(0, 3).join(', ')} ${missingPriceStores.length === 1 ? 'does' : 'do'} not have a recorded price yet.`);
  }

  const staleStores = listings.filter(item => item.isStale === true && hasValidPrice(item)).map(labelFor);
  if (staleStores.length > 0) {
    insights.push(`${staleStores.slice(0, 3).join(', ')} ${staleStores.length === 1 ? 'has a stale observation' : 'have stale observations'} and should be re-checked.`);
  }

  // Explicitly surface separate currency or variant buckets without performing FX conversion or cross-variant comparisons
  const sameGroupName = String(group.productGroupName || '').toLowerCase();
  const otherCurrencies = [...new Set(
    groups
      .filter(g => g !== group && String(g.productGroupName || '').toLowerCase() === sameGroupName && String(g.currency || '').toUpperCase() !== currency)
      .map(g => String(g.currency || '').toUpperCase())
      .filter(Boolean)
  )];
  if (otherCurrencies.length > 0) {
    insights.push(`Other listings were recorded in ${otherCurrencies.join(', ')} and are kept separate — NetShare does not compare different currencies without a verified exchange rate.`);
  }

  const otherVariants = groups.filter(g =>
    g !== group &&
    String(g.productGroupName || '').toLowerCase() === sameGroupName &&
    String(g.currency || '').toUpperCase() === currency &&
    (g.variant !== group.variant || g.condition !== group.condition)
  );
  if (otherVariants.length > 0) {
    insights.push(`${otherVariants.length} separate bucket${otherVariants.length === 1 ? ' exists' : 's exist'} for different variant or condition specifications and ${otherVariants.length === 1 ? 'is' : 'are'} not mixed into this comparison.`);
  }

  // ONE concise, grounded Recommended Next Action
  let recommendedAction;
  if (differentVariantListings.length > 0 || uncertainMatchListings.length > 0) {
    recommendedAction = 'Investigate the unconfirmed or incompatible product variants and confirm identical model, storage/colour, and warranty before comparing prices.';
  } else if (missingPriceStores.length > 0) {
    recommendedAction = `Wait for or re-run checks for ${missingPriceStores[0]} to collect a valid price observation before comparing stores.`;
  } else if (staleStores.length > 0) {
    recommendedAction = `Recheck ${staleStores[0]} to refresh stale product information before making a pricing decision.`;
  } else if (unverifiedStores.length > 0) {
    recommendedAction = `Verify stock availability directly with ${unverifiedStores.slice(0, 2).join(' and ')} before relying on the listed price.`;
  } else if (inStockComparable.length >= 2 && inStockComparable[1].listedPriceMinorUnits > inStockComparable[0].listedPriceMinorUnits) {
    recommendedAction = `Review ${labelFor(inStockComparable[1])}, which is priced higher than comparable verified In Stock listing ${labelFor(inStockComparable[0])}.`;
  } else {
    recommendedAction = 'Comparable listings are verified and current; continue scheduled checks to track future price or stock changes.';
  }

  return {
    rows: listings.map(row => {
      const excluded = !isSameCurrency(row) || !isCompatibleVariant(row);
      const matchMeta = MATCH_STATUS_META[row.matchStatus] || MATCH_STATUS_META.unconfirmed;
      return {
        monitorId: row.monitorId,
        store: labelFor(row),
        domain: row.websiteDomain || '',
        productTitle: row.extractedTitle || row.productName || '—',
        priceFormatted: hasValidPrice(row)
          ? formatMinorUnits(row.listedPriceMinorUnits, row.currency || currency, row.currencyFractionDigits ?? exponent)
          : 'Pending',
        currency: String(row.currency || currency || '—').toUpperCase(),
        availability: getAvailabilityBadgeMeta(row.stockAvailable),
        matchStatus: row.matchStatus || 'unconfirmed',
        matchLabel: row.match?.label || matchMeta.label,
        matchTone: matchMeta.tone,
        matchReason: row.match?.reason || row.matchReason || null,
        stockText: formatStock(row),
        lastChecked: row.lastObservedAt ? displayTimestamp(row.lastObservedAt) : 'Not checked yet',
        isStale: Boolean(row.isStale),
        excludedFromComparison: excluded,
      };
    }),
    insights,
    recommendedAction,
    hasDifferentCurrencies: otherCurrencies.length > 0,
    hasExcludedVariants: differentVariantListings.length > 0 || otherVariants.length > 0,
  };
}

/**
 * Pure price positioning helper (B3 E-commerce).
 * - Never compares prices across different currencies or incompatible variants.
 * - Uses total delivered price ONLY when every comparable listing provides it;
 *   otherwise falls back to listed item price and reports which basis was used.
 * - priceIndex = average competitor price ÷ tracked price × 100.
 */
export function computePricePosition({ group, currentMonitorId = null, ownSeller = null, trackedName = null } = {}) {
  const listings = Array.isArray(group?.listings) ? group.listings : [];
  const currency = String(group?.currency || '').toUpperCase();
  const exponent = Number.isInteger(group?.currencyFractionDigits) ? group.currencyFractionDigits : 2;

  const compatible = listings.filter((item) => {
    if (!item) return false;
    if (item.currency && currency && String(item.currency).toUpperCase() !== currency) return false;
    if (item.matchStatus === 'different') return false;
    // A price that is no longer current is not compared. The tracked listing itself always stays visible.
    if (item.isStale === true && String(item.monitorId) !== String(currentMonitorId)) return false;
    return Number.isSafeInteger(item.listedPriceMinorUnits) && item.listedPriceMinorUnits >= 0;
  });

  if (!compatible.length) {
    return {
      currency,
      exponent,
      basis: 'none',
      basisLabel: 'No comparable prices recorded yet',
      rank: null,
      total: 0,
      tracked: null,
      cheapest: null,
      competitorAvgMinor: null,
      competitorCount: 0,
      diffFromCheapestMinor: null,
      priceIndex: null,
      headline: 'Awaiting comparable seller price observations',
      explanation: 'No valid same-currency seller prices are recorded yet.',
      hbars: [],
    };
  }

  const allHaveDelivered = compatible.every(
    (item) => Number.isSafeInteger(item.deliveredPriceMinorUnits) && item.deliveredPriceMinorUnits >= 0
  );
  const basis = allHaveDelivered ? 'delivered' : 'item';
  const priceOf = (item) => (basis === 'delivered' ? item.deliveredPriceMinorUnits : item.listedPriceMinorUnits);
  const basisLabel = basis === 'delivered'
    ? 'Total delivered price (item + shipping), cheapest first.'
    : 'Item price (shipping unavailable on one or more listings), cheapest first.';

  const sorted = [...compatible].sort((a, b) => priceOf(a) - priceOf(b));
  const trackedIdx = (() => {
    if (currentMonitorId != null) {
      const idx = sorted.findIndex((i) => String(i.monitorId) === String(currentMonitorId));
      if (idx >= 0) return idx;
    }
    if (ownSeller) {
      const want = String(ownSeller).trim().toLowerCase();
      const idx = sorted.findIndex((i) => String(i.seller || i.websiteDomain || '').trim().toLowerCase() === want);
      if (idx >= 0) return idx;
    }
    return 0;
  })();

  const tracked = sorted[trackedIdx];
  const trackedPriceMinor = priceOf(tracked);
  const cheapest = sorted[0];
  const cheapestPriceMinor = priceOf(cheapest);
  const diffFromCheapestMinor = trackedPriceMinor - cheapestPriceMinor;
  const competitors = sorted.filter((_, idx) => idx !== trackedIdx);
  const competitorAvgMinor = competitors.length > 0
    ? Math.round(competitors.reduce((sum, item) => sum + priceOf(item), 0) / competitors.length)
    : null;
  const priceIndex = competitorAvgMinor != null && trackedPriceMinor > 0
    ? Math.round((competitorAvgMinor / trackedPriceMinor) * 100)
    : null;

  const isOwn = Boolean(ownSeller && String(tracked.seller || '').toLowerCase() === String(ownSeller).toLowerCase());
  const subject = isOwn ? "You're" : `${trackedName || 'Tracked listing'} is`;
  const subjPoss = isOwn ? 'Your price' : trackedName ? `The price at ${trackedName}` : 'Tracked price';
  let headline;
  if (sorted.length === 1) {
    headline = `${subjPoss} is ${formatMinorUnits(trackedPriceMinor, currency, exponent)}`;
  } else if (diffFromCheapestMinor === 0) {
    headline = `${subject} the cheapest comparable seller (${formatMinorUnits(trackedPriceMinor, currency, exponent)})`;
  } else {
    headline = `${subject} ${formatMinorUnits(diffFromCheapestMinor, currency, exponent)} more expensive than the cheapest seller`;
  }

  const indexSentence = priceIndex != null
    ? ` Price index ${priceIndex}: it is ${priceIndex === 100 ? 'at' : priceIndex < 100 ? `${Math.round(((trackedPriceMinor - competitorAvgMinor) / competitorAvgMinor) * 100)}% above` : `${Math.round(((competitorAvgMinor - trackedPriceMinor) / competitorAvgMinor) * 100)}% below`} the average competitor price.`
    : '';
  const explanation = sorted.length === 1
    ? `Add more seller listings in ${currency} to compare competitiveness.`
    : `${subjPoss} is ${formatMinorUnits(trackedPriceMinor, currency, exponent)}. Cheapest is ${cheapest.seller || cheapest.websiteDomain || 'lowest seller'} at ${formatMinorUnits(cheapestPriceMinor, currency, exponent)} (${getAvailabilityBadgeMeta(cheapest.stockAvailable).label}).${indexSentence}`;

  const hbars = sorted.map((item, idx) => {
    const val = priceOf(item);
    const isTracked = idx === trackedIdx;
    const label = isTracked && isOwn ? 'You' : (item.seller || item.websiteDomain || `Seller ${idx + 1}`);
    const tone = isTracked ? (diffFromCheapestMinor === 0 ? 'good' : 'warn') : (idx === 0 ? 'good' : 'neutral');
    return {
      key: item.monitorId || idx,
      label,
      value: val,
      display: formatMinorUnits(val, currency, exponent),
      tone,
    };
  });

  return {
    currency,
    exponent,
    basis,
    basisLabel,
    rank: trackedIdx + 1,
    total: sorted.length,
    tracked,
    trackedPriceMinor,
    cheapest,
    cheapestPriceMinor,
    competitorAvgMinor,
    competitorCount: competitors.length,
    diffFromCheapestMinor,
    priceIndex,
    headline,
    explanation,
    hbars,
  };
}

export function compute30DayLow(observations = [], now = Date.now()) {
  const nowMs = typeof now === 'number' ? now : new Date(now).getTime();
  const cutoff = nowMs - 30 * 24 * 60 * 60 * 1000;
  let best = null;
  for (const obs of Array.isArray(observations) ? observations : []) {
    if (obs?.status !== 'observed' || !Number.isSafeInteger(obs.priceMinorUnits) || obs.priceMinorUnits < 0) continue;
    const ts = new Date(obs.completedAt || obs.scheduledAt).getTime();
    if (!Number.isFinite(ts) || ts < cutoff) continue;
    if (!best || obs.priceMinorUnits < best.priceMinorUnits) {
      best = obs;
    }
  }
  return best ? { priceMinorUnits: best.priceMinorUnits, at: best.completedAt || best.scheduledAt } : null;
}

export function buildEcommerceChangeTimeline(observations = [], currency = '', exponent = 2, { seller = null } = {}) {
  const named = (text) => (seller ? `${seller}: ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text);
  const desc = [...(Array.isArray(observations) ? observations : [])]
    .filter((o) => o?.status === 'observed')
    .sort((a, b) => (b.sequence || 0) - (a.sequence || 0));
  const items = [];
  const push = (item, curr) => items.push({ ...item, title: named(item.title), id: seller ? `${seller}-${item.id}` : item.id, at: curr.completedAt, sequence: curr.sequence });
  for (let i = 0; i < desc.length; i += 1) {
    const curr = desc[i];
    const prev = desc[i + 1] || null;
    const when = curr.completedAt ? new Date(curr.completedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
    if (curr.priceDirection === 'decrease' || curr.priceDirection === 'increase') {
      const arrow = curr.priceDirection === 'decrease' ? 'down' : 'up';
      const pct = curr.priceChangePercent != null ? ` ${trimPercent(curr.priceChangePercent)}%` : '';
      push({
        id: `price-${curr.sequence}`,
        tone: curr.priceDirection === 'decrease' ? 'good' : 'bad',
        title: `Price ${arrow}${pct}`,
        sub: `${formatMinorUnits(curr.previousPriceMinorUnits, curr.currency || currency, curr.currencyFractionDigits ?? exponent)} → ${formatMinorUnits(curr.priceMinorUnits, curr.currency || currency, curr.currencyFractionDigits ?? exponent)}`,
        time: when,
      }, curr);
    }
    if (curr.stockChanged && typeof curr.stockAvailable === 'boolean') {
      push({
        id: `stock-${curr.sequence}`,
        tone: curr.stockAvailable ? 'good' : 'bad',
        title: curr.stockAvailable ? 'Back in stock' : 'Out of stock',
        sub: `Check #${curr.sequence}`,
        time: when,
      }, curr);
    }
    if (curr.promotionChanged) {
      push({
        id: `promo-${curr.sequence}`,
        tone: 'warn',
        title: curr.promotionText ? 'Promotion started' : 'Promotion ended',
        sub: curr.promotionText || (prev?.promotionText ? `"${prev.promotionText}" removed` : null),
        time: when,
      }, curr);
    }
    if (curr.descriptionChanged) {
      push({
        id: `desc-${curr.sequence}`,
        tone: 'neutral',
        title: 'Description changed',
        sub: `Product description text differed on check #${curr.sequence}`,
        time: when,
      }, curr);
    }
    // One entry per change. The alert it caused is a note on that entry, not a second event.
    if (Array.isArray(curr.triggeredAlerts) && curr.triggeredAlerts.length > 0) {
      const last = items[items.length - 1];
      if (last?.sequence === curr.sequence) last.sub = [last.sub, 'alert sent'].filter(Boolean).join(' · ');
    }
  }
  return items;
}

/** Changes of all compared sellers in one list, newest first. */
export function buildSellerTimeline(sellerHistory = [], currency = '', exponent = 2) {
  const sellers = Array.isArray(sellerHistory) ? sellerHistory : [];
  return sellers
    .flatMap((entry) => buildEcommerceChangeTimeline(entry.observations, currency, exponent, { seller: sellers.length > 1 ? entry.seller : null }))
    .sort((a, b) => new Date(b.at) - new Date(a.at));
}

const ROUND_WINDOW_MS = 5 * 60 * 1000;

/**
 * One chart line per seller on a shared time axis. Checks of different sellers that ran within five
 * minutes form one round. A round without a price of a seller (failed, out of stock or not checked)
 * is null, so its line shows a gap.
 */
export function buildSellerSeries(sellerHistory = [], trackedId = null) {
  const sellers = (Array.isArray(sellerHistory) ? sellerHistory : []).filter((entry) => entry?.observations?.length);
  const checks = sellers
    .flatMap((entry) => entry.observations.map((o) => ({ id: entry.monitorId, at: new Date(o.completedAt).getTime(), price: o.status === 'observed' && o.stockAvailable !== false && Number.isSafeInteger(o.priceMinorUnits) ? o.priceMinorUnits : null })))
    .filter((check) => Number.isFinite(check.at))
    .sort((a, b) => a.at - b.at);
  const rounds = [];
  for (const check of checks) {
    const round = rounds[rounds.length - 1];
    if (round && !round.prices.has(check.id) && check.at - round.at <= ROUND_WINDOW_MS) round.prices.set(check.id, check.price);
    else rounds.push({ at: check.at, prices: new Map([[check.id, check.price]]) });
  }
  return {
    series: sellers.map((entry) => ({
      id: entry.monitorId,
      label: String(entry.monitorId) === String(trackedId) && sellers.length > 1 ? `${entry.seller} (this listing)` : entry.seller,
      values: rounds.map((round) => round.prices.get(entry.monitorId) ?? null),
    })),
    times: rounds.map((round) => new Date(round.at).toISOString()),
  };
}

/** First and last label of a time axis; adds the time of day when everything happened on one day. */
export function buildAxisLabels(times = []) {
  if (times.length < 2) return [];
  const [first, last] = [new Date(times[0]), new Date(times[times.length - 1])];
  const sameDay = first.toDateString() === last.toDateString();
  const format = (date) => date.toLocaleString([], sameDay ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' });
  return [format(first), format(last)];
}

export function buildFailureExplanation(failureCategory, errorReason, failure = null) {
  if (failure?.message) return `${failure.message} ${failure.suggestedAction || ''}`.trim();
  const map = {
    captcha_blocked: 'Retailer returned a CAPTCHA or anti-bot challenge. NetShare never bypasses security checks.',
    js_rendered: 'Price is rendered dynamically by JavaScript rather than static HTML or JSON-LD.',
    login_required: 'Product page requires authentication or sign-in.',
    currency_mismatch: 'Page currency differed from the configured monitor currency.',
    selector_missing: 'Configured price selector or JSON field could not be found.',
    http_error: 'Target URL returned a non-2xx HTTP error status.',
    unsupported_content: 'Endpoint did not return valid JSON or UTF-8 HTML within the size limit.',
    network_error: 'Could not reach the target host or complete the regional probe.',
  };
  return map[failureCategory] || errorReason || 'Observation failed before a valid price could be recorded.';
}
