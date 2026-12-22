/**
 * Pure page-reading helpers for the e-commerce monitor: product name, visible price,
 * currency and stock. No network access and no database.
 */
import * as cheerio from 'cheerio';

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

// Areas that show other products, navigation or the basket, never the product itself.
const NON_PRODUCT_AREAS = [
  'nav', 'header', 'footer', 'aside', '[role="navigation"]', '[class*="breadcrumb" i]', '[class*="related" i]',
  '[class*="recommend" i]', '[class*="recently" i]', '[class*="upsell" i]', '[class*="cross-sell" i]',
  '[class*="cart" i]', '[class*="basket" i]', '[class*="sidebar" i]',
].join(', ');

const inNonProductArea = ($, el) => $(el).closest(NON_PRODUCT_AREAS).length > 0;

// ── Product name ──────────────────────────────────────────────────────────────

/** Reads the first schema.org Product written as microdata (itemscope / itemprop). */
export const extractMicrodataProduct = ($) => {
  const root = $('[itemscope][itemtype*="schema.org/Product" i]').filter((_, el) => {
    const type = String($(el).attr('itemtype') || '');
    return /schema\.org\/Product\/?$/i.test(type) && !inNonProductArea($, el);
  });
  // A category page lists several products. Only a page with one product describes "the" product.
  if (root.length !== 1) return null;
  const scope = root.first();
  const read = (name, { own = false } = {}) => {
    const el = scope.find(`[itemprop~="${name}"]`).filter((_, node) => {
      if (!own) return true;
      return $(node).parent().closest('[itemscope]').get(0) === scope.get(0);
    }).first();
    if (!el.length) return null;
    const value = el.attr('content') ?? el.attr('href') ?? el.attr('src') ?? el.text();
    return clean(value) || null;
  };
  return {
    name: read('name', { own: true }),
    price: read('price'),
    priceCurrency: read('priceCurrency'),
    availability: read('availability'),
    image: read('image', { own: true }),
    description: read('description', { own: true }),
    brand: read('brand', { own: true }),
    sku: read('sku', { own: true }),
  };
};

/** The page's own heading: the first <h1> outside navigation, preferring the main product area. */
export const findMainHeading = ($) => {
  for (const selector of ['[class*="product" i] h1', 'main h1', 'article h1', 'h1']) {
    const heading = $(selector).filter((_, el) => !inNonProductArea($, el) && clean($(el).text())).first();
    if (heading.length) return clean(heading.text());
  }
  return null;
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const withoutSiteName = (title, siteName) => {
  const site = clean(siteName);
  if (!site) return title;
  const trimmed = title.replace(new RegExp(`\\s*[|\\-–—:·]\\s*${escapeRegExp(site)}\\s*$`, 'i'), '').trim();
  return trimmed || title;
};

/**
 * Product name, best source first: structured data (JSON-LD, then microdata), og:title, main <h1>.
 * A share title that only repeats the site name is skipped. <title> is the last resort.
 */
export const resolveProductTitle = ({ $, products = [], microdata = null, meta = {} }) => {
  for (const product of products) {
    if (typeof product?.name === 'string' && clean(product.name)) return { title: clean(product.name), source: 'json_ld' };
  }
  if (microdata?.name) return { title: microdata.name, source: 'microdata' };
  const siteName = clean(meta['og:site_name']);
  const shareTitle = clean(meta['og:title'] || meta['twitter:title']);
  if (shareTitle && shareTitle.toLowerCase() !== siteName.toLowerCase()) {
    return { title: withoutSiteName(shareTitle, siteName), source: 'og_title' };
  }
  const heading = findMainHeading($);
  if (heading) return { title: heading, source: 'main_heading' };
  const pageTitle = clean($('head > title').first().text());
  return pageTitle ? { title: withoutSiteName(pageTitle, siteName), source: 'page_title' } : { title: null, source: null };
};

/** Main product picture when the page has no structured image: named after the product, or in its gallery. */
export const findProductImage = ($, title) => {
  const name = clean(title).toLowerCase();
  const pictures = $('img[src], img[data-src]').filter((_, el) => !inNonProductArea($, el));
  const named = pictures.filter((_, el) => name && clean($(el).attr('alt')).toLowerCase() === name).first();
  const chosen = named.length ? named : pictures.filter((_, el) => $(el).closest('[class*="gallery" i], [id*="gallery" i]').length > 0).first();
  return chosen.length ? (chosen.attr('src') || chosen.attr('data-src')) : null;
};

// ── Visible price ─────────────────────────────────────────────────────────────

const PRICE_TEXT = /(?:[$£€¥₹₨₩₺৳]|\b(?:[A-Z]{3}|Rs|Dhs?|SR)\b\.?)\s*\d|\d[\d.,]*\s*(?:[$£€¥₹₨₩₺৳]|\b(?:[A-Z]{3}|Rs)\b)/;
const OLD_PRICE = 'del, s, strike, [class*="old" i], [class*="was" i], [class*="compare" i], [class*="regular" i], [class*="list-price" i], [class*="rrp" i], [class*="tax" i], [class*="shipping" i], [class*="saving" i], [class*="unit" i]';

/** Finds the price printed next to the product heading when the page has no structured price. */
export const findVisiblePrice = ($) => {
  const candidates = $('[class*="price" i], [id*="price" i], [data-price]').filter((_, el) => {
    if (inNonProductArea($, el) || $(el).is(OLD_PRICE) || $(el).parents(OLD_PRICE).length) return false;
    const text = clean($(el).text());
    return text.length > 0 && text.length <= 60 && PRICE_TEXT.test(text);
  });
  if (!candidates.length) return null;
  const heading = $('h1').filter((_, el) => !inNonProductArea($, el)).first();
  let chosen = candidates.first();
  if (heading.length) {
    // Walk up from the heading: the first ancestor that holds a price is the product block.
    for (let node = heading.parent(); node.length && !node.is('body, html'); node = node.parent()) {
      const inside = candidates.filter((_, el) => node.get(0) === el || $.contains(node.get(0), el));
      if (inside.length) { chosen = inside.first(); break; }
    }
  }
  // Prefer the innermost element, so a wrapper holding old and new prices is not read as one number.
  const inner = candidates.filter((_, el) => $.contains(chosen.get(0), el)).last();
  const el = inner.length ? inner : chosen;
  const copy = el.clone();
  copy.find(OLD_PRICE).remove();
  const text = clean(copy.text()) || clean(el.text());
  const className = clean(el.attr('class')).split(' ')[0];
  return { text, source: className ? `visible_price:.${className}` : 'visible_price' };
};

/**
 * The price of the variant a shop shows first. Shopify's share tags hold the lowest price of all variants,
 * so one cheaper colour would be reported as the price of the product.
 */
export const readShownVariant = (html, url = '') => {
  const start = /var meta\s*=\s*(?=\{"product")/.exec(html);
  if (!start) return null;
  const from = start.index + start[0].length;
  const line = html.slice(from, from + 200_000).split(/;\s*(?:\n|for\s*\()/, 1)[0];
  let variants;
  try { variants = JSON.parse(line).product?.variants; } catch { return null; }
  if (!Array.isArray(variants) || !variants.length) return null;
  const wanted = /[?&]variant=(\d+)/.exec(url)?.[1];
  const shown = (wanted && variants.find((variant) => String(variant.id) === wanted)) || variants[0];
  if (!Number.isSafeInteger(shown?.price) || shown.price <= 0) return null;
  return {
    // Shopify writes hundredths of the currency, whatever the currency is.
    price: (shown.price / 100).toFixed(2),
    currency: /Shopify\.currency\s*=\s*\{[^}]*"active"\s*:\s*"([A-Z]{3})"/.exec(html)?.[1] || null,
  };
};

// ── Stock ─────────────────────────────────────────────────────────────────────

const OUT_OF_STOCK = /\b(?:out[\s_-]*of[\s_-]*stock|sold[\s_-]*out|currently\s+unavailable|unavailable|not\s+available|not\s+in\s+stock|no\s+longer\s+available|discontinued)\b/i;
const IN_STOCK = /\b(?:in[\s_-]*stock|available|only\s+\d+\s+left|\d+\s+left|limited\s*availability|pre[\s_-]*order|online\s*only|in\s*store\s*only)\b/i;
const QUANTITY = [
  /\(\s*(\d{1,7})\s*(?:available|in\s+stock|left|units?|items?)?\s*\)/i,
  /\bonly\s+(\d{1,7})\s+(?:left|remaining|available|in\s+stock)/i,
  /\b(\d{1,7})\s+(?:available|left|remaining|in\s+stock|units?\b|items?\s+left)/i,
  /\b(?:in\s+stock|stock|quantity|qty)\s*[:-]\s*(\d{1,7})\b/i,
];

/**
 * Reads a stock text or a schema.org availability value.
 * Returns { available: true | false | null, quantity: number | null }. null means "not stated".
 */
export const parseStockText = (value) => {
  const raw = clean(value);
  if (!raw || raw.length > 200) return { available: null, quantity: null };
  // schema.org values are single words such as https://schema.org/OutOfStock
  const text = /schema\.org\//i.test(raw)
    ? raw.split('/').pop().replace(/([a-z])([A-Z])/g, '$1 $2')
    : raw.replace(/\b(InStock|OutOfStock|SoldOut|PreOrder|OnlineOnly|InStoreOnly|LimitedAvailability)\b/g, (word) => word.replace(/([a-z])([A-Z])/g, '$1 $2'));
  const match = QUANTITY.map((pattern) => pattern.exec(text)).find(Boolean);
  const quantity = match ? Number(match[1]) : null;
  if (OUT_OF_STOCK.test(text)) return { available: false, quantity: quantity === 0 ? 0 : null };
  if (quantity === 0) return { available: false, quantity: 0 };
  if (IN_STOCK.test(text) || quantity > 0) return { available: true, quantity };
  return { available: null, quantity: null };
};

/** Finds a visible stock line close to the product when no structured availability exists. */
export const findVisibleStock = ($) => {
  const el = $('[class*="availab" i], [class*="stock" i], [id*="stock" i], [id*="availab" i]').filter((_, node) => {
    if (inNonProductArea($, node)) return false;
    return parseStockText($(node).text()).available !== null;
  }).first();
  if (!el.length) return readBuyButton($);
  const className = clean(el.attr('class')).split(' ')[0];
  return { text: clean(el.text()), source: className ? `visible_stock:.${className}` : 'visible_stock' };
};

/** A shop that prints no stock line still says it on its buy button: "Sold out", or "Add to cart". */
const readBuyButton = ($) => {
  const button = $('form[action*="/cart/add"] [name="add"], form[action*="/cart/add"] [type="submit"], form.cart [name="add-to-cart"], button.single_add_to_cart_button')
    .filter((_, node) => !$(node).closest('nav, header, footer, aside, [class*="related" i], [class*="recommend" i]').length).first();
  const text = clean(button.text() || button.attr('value'));
  if (/\b(?:sold\s*out|out\s*of\s*stock|unavailable|notify me)\b/i.test(text)) return { text: 'Sold out', source: 'buy_button' };
  if (/\b(?:add to (?:cart|basket|bag)|buy (?:it )?now)\b/i.test(text) && button.attr('disabled') === undefined) return { text: 'In stock', source: 'buy_button' };
  return null;
};

// ── Currency ──────────────────────────────────────────────────────────────────

const PREFIXED_DOLLARS = [
  [/\bUS\s*\$/i, 'USD'], [/\b(?:CA|C)\s*\$/i, 'CAD'], [/\b(?:AU|A)\s*\$/i, 'AUD'], [/\bNZ\s*\$/i, 'NZD'],
  [/\bHK\s*\$/i, 'HKD'], [/\bS\s*\$/i, 'SGD'], [/\bMX\s*\$/i, 'MXN'], [/\bR\$/i, 'BRL'],
];
const DOLLAR_COUNTRIES = { ca: 'CAD', au: 'AUD', nz: 'NZD', hk: 'HKD', sg: 'SGD', mx: 'MXN' };
const KNOWN_CODES = 'USD|EUR|GBP|PKR|INR|AED|SAR|QAR|KWD|BHD|OMR|CAD|AUD|NZD|JPY|CNY|HKD|SGD|CHF|SEK|NOK|DKK|PLN|CZK|HUF|TRY|ZAR|BRL|MXN|BDT|LKR|NPR|MYR|THB|IDR|PHP|VND|KRW|EGP|NGN|KES|ILS|RON|BGN|UAH';
const CODE_PATTERN = new RegExp(`(?:^|[^A-Za-z])(${KNOWN_CODES})(?![A-Za-z])`, 'i');

/** Country the site clearly states: its country domain, or the region part of <html lang>. */
export const siteCountry = ({ url = '', lang = '' } = {}) => {
  try {
    const tail = new URL(url).hostname.toLowerCase().split('.').pop();
    if (/^[a-z]{2}$/.test(tail) && !['co', 'io', 'ai', 'me', 'tv', 'eu'].includes(tail)) return tail;
  } catch { /* no usable address */ }
  const region = /^[a-z]{2,3}[-_]([a-z]{2})$/i.exec(clean(lang));
  return region ? region[1].toLowerCase() : null;
};

/** Currency from the symbol or code printed with a price, or null when it is not stated. */
export const currencyFromPriceText = (value, country = null) => {
  const text = clean(value);
  if (!text) return null;
  for (const [pattern, code] of PREFIXED_DOLLARS) if (pattern.test(text)) return code;
  const code = CODE_PATTERN.exec(text);
  if (code) return code[1].toUpperCase();
  if (text.includes('£')) return 'GBP';
  if (text.includes('€')) return 'EUR';
  if (text.includes('₹')) return 'INR';
  if (/₨|(?:^|[^A-Za-z])Rs\.?(?=\s*\d|\s|$)/i.test(text)) return country === 'in' ? 'INR' : country === 'lk' ? 'LKR' : country === 'np' ? 'NPR' : 'PKR';
  if (/د\.إ|(?:^|[^A-Za-z])Dhs?\.?(?=\s*\d)/i.test(text)) return 'AED';
  if (/ر\.س|﷼|(?:^|[^A-Za-z])SR(?=\s*\d)/i.test(text)) return 'SAR';
  if (text.includes('₺')) return 'TRY';
  if (text.includes('৳')) return 'BDT';
  if (text.includes('₩')) return 'KRW';
  if (text.includes('¥')) return country === 'cn' ? 'CNY' : 'JPY';
  if (text.includes('$')) return DOLLAR_COUNTRIES[country] || 'USD';
  return null;
};

const asCode = (value) => {
  const code = clean(value).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
};

/**
 * Page currency, best source first: JSON-LD priceCurrency, price meta tags, microdata, then the
 * symbol or code printed with the extracted price.
 */
export const detectPageCurrency = ({ offerCurrency = null, meta = {}, microdata = null, priceText = null, url = '', lang = '' } = {}) => {
  const structured = [
    [offerCurrency, 'json_ld'],
    [meta['product:price:currency'], 'meta:product:price:currency'],
    [meta['og:price:currency'], 'meta:og:price:currency'],
    [microdata?.priceCurrency, 'microdata'],
    [meta.pricecurrency, 'microdata'],
  ];
  for (const [value, source] of structured) {
    const code = asCode(value);
    if (code) return { currency: code, source };
  }
  const printed = currencyFromPriceText(priceText, siteCountry({ url, lang }));
  return printed ? { currency: printed, source: 'price_text' } : { currency: null, source: null };
};

export const loadPage = (html) => cheerio.load(String(html || ''));
