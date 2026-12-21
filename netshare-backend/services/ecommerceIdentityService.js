import * as cheerio from 'cheerio';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import CollectedDocument from '../models/CollectedDocument.js';
import ResearchProject from '../models/ResearchProject.js';
import { isSameProductName } from './productNameService.js';

export const CONDITION_VALUES = Object.freeze(['new', 'used', 'refurbished', 'open_box', 'unknown']);
export const MATCH_STATUS_VALUES = Object.freeze(['verified', 'probable', 'unconfirmed', 'different']);

const shortText = (value, max = 160) => {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, max) : null;
};

const normalizeIdCode = (value, { digitsOnly = false, maxLen = 64 } = {}) => {
  if (value == null) return null;
  const raw = String(value).replace(/\s+/g, ' ').trim();
  if (!raw || raw.length > 80) return null;
  // A "UPC" such as a897fe39b1053632 is a site code. Dropping its letters would invent a barcode.
  if (digitsOnly && !/^[\d\s-]+[Xx]?$/.test(raw.replace(/^(?:isbn|gtin|ean|upc)[\s:-]*/i, ''))) return null;
  const cleaned = digitsOnly ? raw.replace(/[^0-9Xx]/g, '').toUpperCase() : raw.toUpperCase();
  if (!cleaned || cleaned.length < 3 || cleaned.length > maxLen) return null;
  if (/^(?:N\/?A|NONE|UNKNOWN|NULL|TBD|-+)$/i.test(cleaned)) return null;
  return cleaned;
};

export const normalizeCondition = (raw) => {
  if (!raw) return 'unknown';
  const text = String(raw).toLowerCase();
  const tail = text.includes('/') ? text.split('/').pop() : text;
  if (/\b(?:new|brand\s+new|newcondition|mint\s+sealed)\b/i.test(tail) || /\bnew\b/i.test(tail)) return 'new';
  if (/\b(?:refurbished|renewed|reconditioned|refurbishedcondition|seller\s+refurbished|certified\s+refurbished)\b/i.test(tail)) return 'refurbished';
  if (/\b(?:open[\s_-]*box|damagedcondition)\b/i.test(tail)) return 'open_box';
  if (/\b(?:used|pre[\s_-]*owned|second[\s_-]*hand|usedcondition|like\s+new)\b/i.test(tail)) return 'used';
  return 'unknown';
};

export const normalizeIdentifiers = ({
  products = [],
  meta = {},
  specifications = null,
  jsonDocument = null,
  explicit = null,
} = {}) => {
  const out = {
    sku: null,
    mpn: null,
    gtin: null,
    upc: null,
    ean: null,
    asin: null,
    isbn: null,
  };

  const assignIfEmpty = (field, raw, opts = {}) => {
    if (out[field]) return;
    const norm = normalizeIdCode(raw, opts);
    if (norm) out[field] = norm;
  };

  if (explicit && typeof explicit === 'object') {
    assignIfEmpty('sku', explicit.sku);
    assignIfEmpty('mpn', explicit.mpn);
    assignIfEmpty('gtin', explicit.gtin, { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('upc', explicit.upc, { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('ean', explicit.ean, { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('asin', explicit.asin, { maxLen: 20 });
    assignIfEmpty('isbn', explicit.isbn, { digitsOnly: true, maxLen: 20 });
  }

  for (const prod of Array.isArray(products) ? products : []) {
    if (!prod || typeof prod !== 'object') continue;
    assignIfEmpty('sku', prod.sku);
    assignIfEmpty('mpn', prod.mpn || prod.model);
    assignIfEmpty('gtin', prod.gtin || prod.gtin14 || prod.gtin13 || prod.gtin12 || prod.gtin8, { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('upc', prod.upc, { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('ean', prod.ean, { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('isbn', prod.isbn, { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('asin', prod.asin || (typeof prod.productID === 'string' && /^asin:/i.test(prod.productID) ? prod.productID.slice(5) : null), { maxLen: 20 });
  }

  if (meta && typeof meta === 'object') {
    assignIfEmpty('sku', meta['product:retailer_item_id'] || meta['sku']);
    assignIfEmpty('mpn', meta['product:mfr_part_no'] || meta['mpn'] || meta['model']);
    assignIfEmpty('gtin', meta['product:gtin'] || meta['gtin'] || meta['gtin13'], { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('upc', meta['product:upc'] || meta['og:upc'] || meta['upc'], { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('ean', meta['product:ean'] || meta['ean'], { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('isbn', meta['book:isbn'] || meta['og:isbn'] || meta['isbn'], { digitsOnly: true, maxLen: 20 });
  }

  if (specifications && typeof specifications === 'object') {
    for (const [k, v] of Object.entries(specifications)) {
      const key = k.toLowerCase();
      if (/^gtin/.test(key)) assignIfEmpty('gtin', v, { digitsOnly: true, maxLen: 20 });
      else if (/\bupc\b/.test(key)) assignIfEmpty('upc', v, { digitsOnly: true, maxLen: 20 });
      else if (/\bean\b/.test(key)) assignIfEmpty('ean', v, { digitsOnly: true, maxLen: 20 });
      else if (/\bisbn\b/.test(key)) assignIfEmpty('isbn', v, { digitsOnly: true, maxLen: 20 });
      else if (/\basin\b/.test(key)) assignIfEmpty('asin', v, { maxLen: 20 });
      else if (/\bmpn\b|part\s*number|model\s*number/.test(key)) assignIfEmpty('mpn', v);
      else if (/\bsku\b/.test(key)) assignIfEmpty('sku', v);
    }
  }

  if (jsonDocument && typeof jsonDocument === 'object') {
    const pick = keys => {
      for (const k of keys) {
        if (Object.hasOwn(jsonDocument, k) && jsonDocument[k] != null) return jsonDocument[k];
        if (jsonDocument.product && Object.hasOwn(jsonDocument.product, k) && jsonDocument.product[k] != null) return jsonDocument.product[k];
      }
      return null;
    };
    assignIfEmpty('sku', pick(['sku', 'SKU']));
    assignIfEmpty('mpn', pick(['mpn', 'MPN', 'model', 'partNumber']));
    assignIfEmpty('gtin', pick(['gtin', 'gtin13', 'gtin12']), { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('upc', pick(['upc', 'UPC']), { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('ean', pick(['ean', 'EAN']), { digitsOnly: true, maxLen: 20 });
    assignIfEmpty('asin', pick(['asin', 'ASIN']), { maxLen: 20 });
    assignIfEmpty('isbn', pick(['isbn', 'ISBN']), { digitsOnly: true, maxLen: 20 });
  }

  // Canonicalize generic GTIN from EAN/UPC if absent
  if (!out.gtin) {
    out.gtin = out.ean || out.upc || null;
  }
  return out;
};

/**
 * Selects the best structured Product Offer when a page emits an array of offers or AggregateOffer.
 */
export const selectPrimaryOffer = (offersInput, { targetCurrency = null } = {}) => {
  const flatten = (item) => {
    if (!item) return [];
    if (Array.isArray(item)) return item.flatMap(flatten);
    if (typeof item === 'object') {
      if (Array.isArray(item.offers)) return [item, ...flatten(item.offers)];
      return [item];
    }
    return [];
  };
  const candidates = flatten(offersInput).filter(Boolean);
  if (candidates.length === 0) return null;
  const matchingCurrency = targetCurrency
    ? candidates.filter(o => !o.priceCurrency || String(o.priceCurrency).toUpperCase() === String(targetCurrency).toUpperCase())
    : candidates;
  const pool = matchingCurrency.length > 0 ? matchingCurrency : candidates;
  const inStock = pool.filter(o => /instock|available|preorder|onlineonly/i.test(String(o.availability || '')));
  return (inStock.length > 0 ? inStock : pool)[0];
};

const DELIVERY_CURRENCY = String.raw`(?:rs\.?|pkr|inr|usd|eur|gbp|aed|sar|us\$|\$|€|£|₨|₹)`;
const DELIVERY_NUMBER = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?![\d.,]*\d)`;
// "2 - 5 days", "24 hours" and "50% off" are not fees.
const NOT_A_FEE = String.raw`(?!\s*(?:%|(?:-|–|—|to)\s*\d+\s*(?:business\s+|working\s+)?(?:days?|hours?|hrs?|weeks?)|(?:business\s+|working\s+)?(?:days?|hours?|hrs?|weeks?|minutes?)))`;
const DELIVERY_WORD = String.raw`(?:shipping|delivery)`;
const FEE_PATTERNS = [
  // "Delivery: Rs. 250", "Shipping fee Rs 1,200"
  new RegExp(String.raw`${DELIVERY_WORD}(?:\s+(?:fee|charges?|cost|rate|price))?\s*(?::|-|is|=)?\s*${DELIVERY_CURRENCY}\s*${DELIVERY_NUMBER}${NOT_A_FEE}`, 'i'),
  // "Shipping 250 PKR"
  new RegExp(String.raw`${DELIVERY_WORD}(?:\s+(?:fee|charges?|cost|rate|price))?\s*(?::|-|is|=)?\s*${DELIVERY_NUMBER}\s*${DELIVERY_CURRENCY}(?![a-z])`, 'i'),
  // "Delivery fee: 250"
  new RegExp(String.raw`${DELIVERY_WORD}\s+(?:fee|charges?|cost|rate|price)\s*(?::|-|is|=)?\s*${DELIVERY_NUMBER}${NOT_A_FEE}`, 'i'),
];
const FREE_DELIVERY = /\b(?:free\s+(?:shipping|delivery)|(?:shipping|delivery)\s*:?\s*free)\b/i;
// "Free delivery over Rs 3,000" depends on the basket, so it isn't this product's price.
const CONDITIONAL_FREE = /\bfree\s+(?:shipping|delivery)\b[^.;\n]{0,40}?\b(?:over|above|orders?|minimum|spend|when|if|from)\b/i;

/**
 * Delivery fee stated in a sentence: a number, 0 for free, or null when the text states no fee.
 * A number only counts next to a currency or a word such as "fee". Delivery times are never a fee.
 */
export const readDeliveryFee = (text) => {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return null;
  if (FREE_DELIVERY.test(value) && !CONDITIONAL_FREE.test(value)) return '0';
  for (const pattern of FEE_PATTERNS) {
    const found = pattern.exec(value);
    if (found) return found[1];
  }
  return null;
};

/**
 * Extracts explicit shipping charges cleanly without assuming missing shipping equals 0.
 */
export const extractShippingDetails = ({
  products = [],
  deliveryInfo = null,
  html = '',
  currency = 'PKR',
  priceToMinorUnits,
  normalizeHtmlPriceToken,
}) => {
  for (const prod of products) {
    const offer = selectPrimaryOffer(prod?.offers, { targetCurrency: currency });
    const shippingRaw = offer?.shippingDetails;
    const sd = Array.isArray(shippingRaw) ? shippingRaw[0] : shippingRaw;
    if (sd?.shippingRate && sd.shippingRate.value != null) {
      const rateCur = String(sd.shippingRate.currency || currency).toUpperCase();
      if (rateCur === currency) {
        try {
          const tok = typeof sd.shippingRate.value === 'string'
            ? normalizeHtmlPriceToken(sd.shippingRate.value)
            : sd.shippingRate.value;
          const minor = priceToMinorUnits(tok, currency);
          return {
            shippingMinorUnits: minor,
            deliveryPricingStatus: minor === 0 ? 'free' : 'included',
            shippingSource: 'json_ld_shipping_rate',
          };
        } catch {
          // Ignore unparseable shipping rate cleanly
        }
      }
    }
  }

  const fromText = (raw, shippingSource) => {
    if (raw == null) return null;
    try {
      const minor = raw === '0' ? 0 : priceToMinorUnits(normalizeHtmlPriceToken(raw), currency);
      return { shippingMinorUnits: minor, deliveryPricingStatus: minor === 0 ? 'free' : 'included', shippingSource };
    } catch {
      return null; // The amount could not be read, so no fee is claimed.
    }
  };

  const stated = fromText(readDeliveryFee(deliveryInfo), 'delivery_text');
  if (stated) return stated;

  if (html && typeof html === 'string') {
    try {
      const $ = cheerio.load(html);
      const node = $('[itemprop="shippingRate"], .shipping-cost, .delivery-fee, [data-shipping]').first().text().replace(/\s+/g, ' ').trim();
      // The element itself is about the fee, so "Rs 250" or a bare "250" is enough here.
      const bare = /^\s*free\s*$/i.test(node) ? '0'
        : new RegExp(String.raw`^${DELIVERY_CURRENCY}?\s*${DELIVERY_NUMBER}\s*${DELIVERY_CURRENCY}?$`, 'i').exec(node)?.[1] ?? null;
      const found = fromText(bare ?? readDeliveryFee(node), 'html_shipping_element');
      if (found) return found;
    } catch {
      // ignore html parse edge cases
    }
  }

  return {
    shippingMinorUnits: null,
    deliveryPricingStatus: 'listed_only',
    shippingSource: null,
  };
};

/**
 * Match status in the words shown to clients. `confidence` is a number only when it was computed from
 * evidence that supports the match; a manual review, the reference listing itself and a match that
 * still needs review have none, so status and percentage can never contradict each other.
 */
export const describeListingMatch = ({ matchStatus = 'unconfirmed', confidence = null, reason = null, isReference = false, reviewedByClient = false } = {}) => {
  const labels = {
    verified: ['confirmed', 'Confirmed match'],
    probable: ['likely', 'Likely match'],
    unconfirmed: ['needs_review', 'Needs review'],
    different: ['different', 'Different product'],
  };
  const [status, label] = labels[matchStatus] || labels.unconfirmed;
  const computed = !isReference && !reviewedByClient && ['confirmed', 'likely'].includes(status) && Number.isFinite(confidence);
  return {
    status,
    label: isReference && status === 'confirmed' ? 'Reference listing' : label,
    confidence: computed ? Math.round(confidence) : null,
    reason: reason || null,
  };
};

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'new', 'original', 'official', 'edition', 'series', 'online', 'pakistan']);
const tokenizeTitle = (value) => {
  return new Set(
    String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .map(t => t.trim())
      .filter(t => t.length >= 2 && !STOP_WORDS.has(t))
  );
};

const jaccard = (a, b) => {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const item of a) if (b.has(item)) inter += 1;
  return inter / (a.size + b.size - inter);
};

const extractCapacityTokens = (value) => {
  const matches = String(value || '').toLowerCase().match(/\b\d+(?:\.\d+)?\s*(?:gb|tb|mb|mah|inch|in|"|mm|cm|hz|w|kg|g|ml|l|pack)\b/g);
  return new Set((matches || []).map(x => x.replace(/\s+/g, '')));
};

const COLOUR = /\b(?:black|white|blue|navy|green|pink|red|gr[ae]y|silver|gold|purple|beige|brown|orange|yellow|midnight|starlight|graphite|cream|dark|light|matte|colou?r)\b/g;

/** The colour of the listed variant doesn't make it another product: shops list the same one in several colours. */
export const normalizeVariantKey = (variant, title = '') => {
  const v = String(variant || '').toLowerCase().replace(COLOUR, ' ').replace(/^[\s,/&|-]+|[\s,/&|-]+$/g, '').replace(/\s+/g, ' ');
  if (v) return v.slice(0, 80);
  const caps = [...extractCapacityTokens(title)].sort();
  return caps.length > 0 ? caps.join('+') : 'default';
};

export const buildCanonicalProductKey = ({
  productGroupName = null,
  productName = '',
  brand = null,
  model = null,
  variant = null,
  condition = 'unknown',
  identifiers = null,
}) => {
  const strongId = identifiers?.gtin || identifiers?.ean || identifiers?.upc || identifiers?.isbn || identifiers?.asin;
  const baseName = String(productGroupName || productName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (strongId) {
    return `${baseName || 'item'}::id:${strongId.toLowerCase()}::${condition || 'unknown'}`;
  }
  const brandSlug = brand ? String(brand).toLowerCase().replace(/[^a-z0-9]+/g, '') : '';
  const modelSlug = (identifiers?.mpn || model || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const varSlug = normalizeVariantKey(variant, productName).replace(/[^a-z0-9+]+/g, '');
  if (brandSlug && modelSlug) {
    return `${baseName || brandSlug}::${brandSlug}-${modelSlug}::${varSlug}::${condition || 'unknown'}`;
  }
  return `${baseName || 'product'}::${varSlug}::${condition || 'unknown'}`;
};

/**
 * Deterministic evidence-based product matching across two seller listings.
 */
export const evaluateListingMatch = (reference, candidate) => {
  const refIds = reference?.identifiers || {};
  const candIds = candidate?.identifiers || {};
  const evidence = {
    sharedIdentifiers: [],
    conflictingIdentifiers: [],
    brandMatch: null,
    variantCompatible: true,
    conditionCompatible: true,
    titleSimilarity: 0,
  };

  for (const key of ['gtin', 'ean', 'upc', 'isbn', 'asin', 'mpn', 'sku']) {
    const a = refIds[key] ? String(refIds[key]).toUpperCase() : null;
    const b = candIds[key] ? String(candIds[key]).toUpperCase() : null;
    if (a && b) {
      if (a === b) evidence.sharedIdentifiers.push(`${key}:${a}`);
      else evidence.conflictingIdentifiers.push(`${key}:${a}!=${b}`);
    }
  }

  // Condition mismatch prevents comparing New vs Used blindly
  const refCond = normalizeCondition(reference?.condition);
  const candCond = normalizeCondition(candidate?.condition);
  if (refCond !== 'unknown' && candCond !== 'unknown' && refCond !== candCond) {
    evidence.conditionCompatible = false;
    return {
      matchStatus: 'different',
      confidence: 10,
      reason: `Condition mismatch (${refCond} vs ${candCond}). Different conditions are not compared as equivalent.`,
      evidence,
    };
  }

  // Hard conflicting global identifiers
  if (evidence.conflictingIdentifiers.some(item => /^(?:gtin|ean|upc|isbn):/i.test(item))) {
    return {
      matchStatus: 'different',
      confidence: 5,
      reason: `Conflicting global product identifier (${evidence.conflictingIdentifiers[0]}).`,
      evidence,
    };
  }

  // Explicit variant capacity/size mismatch
  const refVar = normalizeVariantKey(reference?.variant, reference?.extractedTitle || reference?.productName);
  const candVar = normalizeVariantKey(candidate?.variant, candidate?.extractedTitle || candidate?.productName);
  if (refVar !== 'default' && candVar !== 'default' && refVar !== candVar) {
    evidence.variantCompatible = false;
    return {
      matchStatus: 'different',
      confidence: 15,
      reason: `Product variant difference (${refVar} vs ${candVar}).`,
      evidence,
    };
  }

  const sameName = isSameProductName(reference?.extractedTitle || reference?.productName, candidate?.extractedTitle || candidate?.productName);
  const refBrand = reference?.brand ? String(reference.brand).trim().toLowerCase() : null;
  const candBrand = candidate?.brand ? String(candidate.brand).trim().toLowerCase() : null;
  if (refBrand && candBrand) {
    evidence.brandMatch = refBrand === candBrand || refBrand.includes(candBrand) || candBrand.includes(refBrand);
    // Many shops put their own name in the brand field, so two different brands only count when the titles differ too.
    if (!evidence.brandMatch && !sameName) {
      return {
        matchStatus: 'different',
        confidence: 12,
        reason: `Brand mismatch (${reference.brand} vs ${candidate.brand}).`,
        evidence,
      };
    }
  }

  const refTokens = tokenizeTitle(reference?.extractedTitle || reference?.productName || '');
  const candTokens = tokenizeTitle(candidate?.extractedTitle || candidate?.productName || '');
  evidence.titleSimilarity = Number(jaccard(refTokens, candTokens).toFixed(2));

  if (evidence.sharedIdentifiers.some(item => /^(?:gtin|ean|upc|isbn|mpn|asin):/i.test(item))) {
    return {
      matchStatus: 'verified',
      confidence: 96,
      reason: `Matched by verified product identifier (${evidence.sharedIdentifiers.join(', ')}).`,
      evidence,
    };
  }

  const refModel = (reference?.model || '').trim().toLowerCase();
  const candModel = (candidate?.model || '').trim().toLowerCase();
  if (refModel && candModel && refModel === candModel && evidence.brandMatch !== false) {
    return {
      matchStatus: 'verified',
      confidence: 90,
      reason: `Matched by identical model (${reference.model}) and compatible variant.`,
      evidence,
    };
  }

  if (sameName) {
    return { matchStatus: 'probable', confidence: 80, reason: 'Both titles name the same product and model.', evidence };
  }

  if (evidence.brandMatch === true && evidence.titleSimilarity >= 0.45) {
    return {
      matchStatus: 'probable',
      confidence: 76,
      reason: `Same brand and strong title overlap (${Math.round(evidence.titleSimilarity * 100)}%). Review identifiers to confirm.`,
      evidence,
    };
  }

  if (evidence.titleSimilarity >= 0.55) {
    return {
      matchStatus: 'probable',
      confidence: 70,
      reason: `High title similarity (${Math.round(evidence.titleSimilarity * 100)}%) without global GTIN/MPN confirmation.`,
      evidence,
    };
  }

  return {
    matchStatus: 'unconfirmed',
    confidence: Math.round(evidence.titleSimilarity * 50),
    reason: 'Insufficient identifier or title evidence for automatic seller equivalence.',
    evidence,
  };
};

export const isMonitorObservationStale = (monitor, now = new Date()) => {
  if (!monitor || monitor.currentPriceMinorUnits == null || !monitor.lastObservedAt) return true;
  const lastObsTs = new Date(monitor.lastObservedAt).getTime();
  const lastRunTs = monitor.lastRunAt ? new Date(monitor.lastRunAt).getTime() : lastObsTs;
  // Previous valid observation retained, newer collection attempt failed -> clearly marked stale
  if (monitor.lastFailureCategory && lastRunTs > lastObsTs) return true;
  const maxStalenessMs = Math.max((Number(monitor.intervalMinutes) || 60) * 3 * 60_000, 24 * 3600_000);
  if ((now.getTime() - lastObsTs) > maxStalenessMs) return true;
  return false;
};

/**
 * Condition and variant of a listing for grouping. Many shops state neither, and one shop's title can hold
 * a size that the others leave out ("10mm drivers"). A listing that states nothing contradicts nothing, so
 * it joins the group when all other listings of the product agree on one value. Two different stated values
 * stay apart, and then an unstated listing stays on its own.
 */
const bucketResolver = (monitors) => {
  const stated = new Map();
  const read = (m) => ({
    condition: normalizeCondition(m.condition),
    variantKey: normalizeVariantKey(m.variant, m.extractedTitle || m.productName),
  });
  for (const m of monitors) {
    if (!m || m.deletedAt) continue;
    const product = String(m.productGroupName || m.productName || 'Tracked Product').trim().toLowerCase();
    const key = `${product}::${String(m.currency || 'USD').toUpperCase()}`;
    if (!stated.has(key)) stated.set(key, { conditions: new Set(), variants: new Set() });
    const { condition, variantKey } = read(m);
    if (condition !== 'unknown') stated.get(key).conditions.add(condition);
    if (variantKey !== 'default') stated.get(key).variants.add(variantKey);
  }
  return (m, key) => {
    const { conditions, variants } = stated.get(key);
    const own = read(m);
    return {
      condition: own.condition === 'unknown' && conditions.size === 1 ? [...conditions][0] : own.condition,
      variantKey: own.variantKey === 'default' && variants.size === 1 ? [...variants][0] : own.variantKey,
    };
  };
};

/**
 * Deterministic Currency, Variant & Condition-Isolated Price Comparison Engine.
 * Compares delivered costs ONLY when all comparable listings have known shipping.
 */
export const buildPriceComparisonGroups = (monitors = [], { excludeStale = true, now = new Date() } = {}) => {
  const groupsMap = new Map();
  const resolveBucket = bucketResolver(monitors);

  for (const m of monitors) {
    if (!m || m.deletedAt) continue;
    const stale = isMonitorObservationStale(m, now);
    const currency = String(m.currency || 'USD').toUpperCase();
    const productGroup = String(m.productGroupName || m.productName || 'Tracked Product').trim();
    const { condition, variantKey } = resolveBucket(m, `${productGroup.toLowerCase()}::${currency}`);
    const bucketKey = `${productGroup.toLowerCase()}::${currency}::${condition}::${variantKey}`;

    if (!groupsMap.has(bucketKey)) {
      groupsMap.set(bucketKey, {
        bucketKey,
        productGroupName: productGroup,
        currency,
        currencyFractionDigits: m.currencyFractionDigits ?? 2,
        condition,
        variant: variantKey,
        referenceMonitorId: String(m._id),
        listings: [],
      });
    }
    groupsMap.get(bucketKey).listings.push({ ...m, isStale: stale });
  }

  const comparisons = [];
  for (const group of groupsMap.values()) {
    const reference = group.listings[0];
    const annotatedListings = group.listings.map((item, idx) => {
      const autoMatch = idx === 0
        ? (item.matchStatus === 'different'
          ? { matchStatus: 'different', confidence: item.matchConfidence ?? 0, reason: item.matchReason || 'Marked as different product' }
          : { matchStatus: 'verified', confidence: null, reason: 'Primary reference listing' })
        : evaluateListingMatch(reference, item);
      const effectiveMatchStatus = item.matchReviewedByClient && item.matchStatus
        ? item.matchStatus
        : (item.matchStatus && item.matchStatus !== 'unconfirmed' ? item.matchStatus : autoMatch.matchStatus);

      const match = describeListingMatch({
        matchStatus: effectiveMatchStatus,
        confidence: effectiveMatchStatus === autoMatch.matchStatus ? autoMatch.confidence : null,
        reason: item.matchReviewedByClient ? 'You reviewed this match.' : autoMatch.reason,
        isReference: idx === 0,
        reviewedByClient: Boolean(item.matchReviewedByClient),
      });

      const shippingMinor = Number.isInteger(item.shippingMinorUnits) ? item.shippingMinorUnits : null;
      const deliveredMinor = (item.currentPriceMinorUnits != null && shippingMinor != null)
        ? item.currentPriceMinorUnits + shippingMinor
        : null;

      return {
        monitorId: String(item._id),
        productName: item.productName,
        extractedTitle: item.extractedTitle || item.productName,
        productUrl: item.productUrl,
        websiteDomain: item.websiteDomain,
        seller: item.seller || item.websiteDomain?.replace(/^www\./, '') || 'Unknown Seller',
        brand: item.brand || null,
        model: item.model || null,
        variant: item.variant || null,
        condition: normalizeCondition(item.condition),
        identifiers: item.identifiers || null,
        matchStatus: effectiveMatchStatus,
        matchConfidence: match.confidence,
        matchReason: match.reason,
        match,
        matchReviewedByClient: Boolean(item.matchReviewedByClient),
        currency: group.currency,
        currencyFractionDigits: group.currencyFractionDigits,
        listedPriceMinorUnits: item.currentPriceMinorUnits ?? null,
        shippingMinorUnits: shippingMinor,
        deliveredPriceMinorUnits: deliveredMinor,
        deliveryPricingStatus: item.deliveryPricingStatus || (shippingMinor === 0 ? 'free' : shippingMinor != null ? 'included' : 'listed_only'),
        deliveryInfo: item.deliveryInfo || null,
        warrantyInfo: item.warrantyInfo || null,
        originalPriceMinorUnits: item.originalPriceMinorUnits ?? null,
        discountPercent: item.discountPercent ?? null,
        lowestHistoricalPriceMinorUnits: item.lowestObservedPriceMinorUnits ?? item.currentPriceMinorUnits ?? null,
        lowestHistoricalAt: item.lowestObservedAt || item.lastObservedAt || null,
        stockAvailable: typeof item.stockAvailable === 'boolean' ? item.stockAvailable : null,
        stockQuantity: Number.isInteger(item.stockQuantity) ? item.stockQuantity : null,
        productImageUrl: item.productImageUrl || null,
        availabilityLabel: item.stockAvailable === true ? 'In Stock' : item.stockAvailable === false ? 'Out of Stock' : 'Unverified',
        stockVerificationStatus: typeof item.stockAvailable === 'boolean' ? 'verified' : 'unverified',
        lastObservedAt: item.lastObservedAt || null,
        lastFailureCategory: item.lastFailureCategory || null,
        isStale: item.isStale,
        status: item.status,
      };
    });

    const comparable = annotatedListings.filter(l =>
      l.matchStatus !== 'different' &&
      l.listedPriceMinorUnits != null &&
      (!excludeStale || !l.isStale)
    );

    const allDeliveredKnown = comparable.length > 0 && comparable.every(l => l.deliveredPriceMinorUnits != null);
    const comparisonBasis = allDeliveredKnown ? 'delivered_total' : 'listed_price';

    const priceValue = (l) => (comparisonBasis === 'delivered_total' ? l.deliveredPriceMinorUnits : l.listedPriceMinorUnits);
    const sorted = [...comparable].sort((a, b) => priceValue(a) - priceValue(b));

    const lowest = sorted[0] || null;
    const highest = sorted[sorted.length - 1] || null;
    const lowestMinor = lowest ? priceValue(lowest) : null;
    const highestMinor = highest ? priceValue(highest) : null;
    const spreadMinor = (lowestMinor != null && highestMinor != null) ? highestMinor - lowestMinor : null;
    const spreadPercent = (lowestMinor != null && lowestMinor > 0 && spreadMinor != null)
      ? Number(((spreadMinor * 100) / lowestMinor).toFixed(2))
      : null;

    const historicalCandidates = annotatedListings
      .map(l => l.lowestHistoricalPriceMinorUnits)
      .filter(v => Number.isInteger(v) && v >= 0);

    const inStockComparable = sorted.filter(l => l.stockAvailable === true);
    const bestAvailableOffer = inStockComparable[0] || lowest || null;

    const excludedReasons = annotatedListings
      .filter(l => !comparable.includes(l))
      .map(l => ({
        monitorId: l.monitorId,
        seller: l.seller,
        reason: l.matchStatus === 'different'
          ? 'Excluded: incompatible product/variant/condition match'
          : (l.isStale ? 'Excluded from current recommendation: stale/failed latest observation' : 'Excluded: price not yet observed'),
      }));

    comparisons.push({
      bucketKey: group.bucketKey,
      productGroupName: group.productGroupName,
      currency: group.currency,
      currencyFractionDigits: group.currencyFractionDigits,
      condition: group.condition,
      variant: group.variant,
      comparisonBasis,
      comparisonBasisLabel: comparisonBasis === 'delivered_total'
        ? 'Total Delivered Price (includes verified shipping charges)'
        : 'Listed Product Price (shipping unavailable on one or more listings)',
      scopeDisclaimer: 'Metrics compare only successfully monitored listings matching currency, variant, and condition.',
      listingCount: annotatedListings.length,
      comparableCount: comparable.length,
      inStockCount: annotatedListings.filter(l => l.stockAvailable === true).length,
      outOfStockCount: annotatedListings.filter(l => l.stockAvailable === false).length,
      staleCount: annotatedListings.filter(l => l.isStale).length,
      lowestObservedPriceMinorUnits: lowestMinor,
      highestObservedPriceMinorUnits: highestMinor,
      absoluteSpreadMinorUnits: spreadMinor,
      spreadPercent,
      lowestHistoricalObservedMinorUnits: historicalCandidates.length > 0 ? Math.min(...historicalCandidates) : null,
      bestAvailableOffer: bestAvailableOffer ? {
        monitorId: bestAvailableOffer.monitorId,
        seller: bestAvailableOffer.seller,
        priceMinorUnits: priceValue(bestAvailableOffer),
        comparisonBasis,
        stockAvailable: bestAvailableOffer.stockAvailable,
        lastObservedAt: bestAvailableOffer.lastObservedAt,
      } : null,
      listings: annotatedListings,
      excludedListings: excludedReasons,
    });
  }

  return comparisons;
};

/**
 * Assisted candidate discovery strictly from authorized client collected evidence and existing monitors.
 * Never fabricates URLs, sellers, or prices.
 */
export const discoverCandidateListingsForClient = async ({
  clientId,
  productName,
  brand = null,
  model = null,
  researchProjectId = null,
  limit = 12,
}) => {
  const queryText = [productName, brand, model].filter(Boolean).join(' ').trim();
  const terms = [...tokenizeTitle(queryText)];
  if (terms.length === 0) {
    return {
      query: queryText,
      candidates: [],
      sourceScope: 'none',
      note: 'Provide a descriptive product name, brand, or model to search discovered listings.',
    };
  }

  const projectFilter = { clientId, deletedAt: null };
  if (researchProjectId) projectFilter._id = researchProjectId;

  const projects = await ResearchProject.find(projectFilter)
    .select('_id title')
    .sort({ updatedAt: -1 })
    .limit(researchProjectId ? 1 : 8)
    .lean();

  const projectIds = projects.map(p => p._id);
  const candidates = [];
  const seenUrls = new Set();

  if (projectIds.length > 0) {
    const docs = await CollectedDocument.find({ projectId: { $in: projectIds } })
      .select('projectId url finalUrl domain title extractedRecords links collectedAt')
      .sort({ collectedAt: -1 })
      .limit(60)
      .lean();

    for (const doc of docs) {
      // Check structured extracted product records on collected documents
      for (const rec of (doc.extractedRecords || [])) {
        const recName = shortText(rec?.name || rec?.title || '', 160);
        const recUrl = rec?.url || doc.finalUrl || doc.url;
        if (!recUrl || seenUrls.has(recUrl)) continue;
        const haystack = `${recName || ''} ${rec?.brand || ''} ${rec?.sku || ''} ${doc.title || ''}`.toLowerCase();
        const matches = terms.filter(t => haystack.includes(t)).length;
        if (matches === 0) continue;
        seenUrls.add(recUrl);
        candidates.push({
          candidateUrl: recUrl,
          domain: doc.domain,
          title: recName || shortText(doc.title, 140),
          seller: rec.seller || doc.domain,
          observedPrice: rec.price ?? null,
          currency: rec.currency || null,
          availability: rec.availability || null,
          sourceType: 'collected_product_record',
          researchProjectId: String(doc.projectId),
          collectedAt: doc.collectedAt || null,
          relevanceHits: matches,
        });
      }

      // Check product-like discovered links inside collected documents
      const docUrl = doc.finalUrl || doc.url;
      if (docUrl && !seenUrls.has(docUrl)) {
        const haystack = `${doc.title || ''} ${docUrl}`.toLowerCase();
        const matches = terms.filter(t => haystack.includes(t)).length;
        if (matches >= Math.min(2, terms.length)) {
          seenUrls.add(docUrl);
          candidates.push({
            candidateUrl: docUrl,
            domain: doc.domain,
            title: shortText(doc.title, 140) || docUrl,
            seller: doc.domain,
            observedPrice: null,
            currency: null,
            availability: null,
            sourceType: 'collected_document',
            researchProjectId: String(doc.projectId),
            collectedAt: doc.collectedAt || null,
            relevanceHits: matches,
          });
        }
      }
    }
  }

  // Also include existing monitors of the same client as known candidate listings
  const existing = await EcommerceMonitor.find({ clientId, deletedAt: null })
    .select('_id productName extractedTitle productUrl websiteDomain seller currentPriceMinorUnits currency stockAvailable lastObservedAt')
    .sort({ updatedAt: -1 })
    .limit(40)
    .lean();

  for (const m of existing) {
    if (!m.productUrl || seenUrls.has(m.productUrl)) continue;
    const haystack = `${m.productName || ''} ${m.extractedTitle || ''} ${m.websiteDomain || ''}`.toLowerCase();
    const matches = terms.filter(t => haystack.includes(t)).length;
    if (matches === 0) continue;
    seenUrls.add(m.productUrl);
    candidates.push({
      candidateUrl: m.productUrl,
      domain: m.websiteDomain,
      title: m.extractedTitle || m.productName,
      seller: m.seller || m.websiteDomain,
      observedPriceMinorUnits: m.currentPriceMinorUnits ?? null,
      currency: m.currency,
      availability: typeof m.stockAvailable === 'boolean' ? (m.stockAvailable ? 'InStock' : 'OutOfStock') : null,
      sourceType: 'existing_monitor',
      existingMonitorId: String(m._id),
      collectedAt: m.lastObservedAt || null,
      relevanceHits: matches,
    });
  }

  candidates.sort((a, b) => b.relevanceHits - a.relevanceHits);
  return {
    query: queryText,
    candidates: candidates.slice(0, Math.min(25, Math.max(1, limit))),
    sourceScope: projectIds.length > 0 ? 'authorized_research_and_monitors' : 'existing_monitors_only',
    note: candidates.length > 0
      ? 'Candidates originate strictly from previously collected authorized NetShare evidence. Review seller match and add only approved URLs.'
      : 'No matching product URLs found in your collected research projects yet. Paste verified HTTPS product URLs directly or run a Multi-Page Public Data Research collection first.',
  };
};
