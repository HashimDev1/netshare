/**
 * Reads the products of a category page: name, address, price, stock and picture of each one, and the
 * address of the next page. No network access and no database.
 *
 * A shop states its products as structured data, or only prints them as cards. Both are read, and what one
 * leaves out is taken from the other. Nothing is guessed: a price or stock that is not stated stays null.
 */
import * as cheerio from 'cheerio';
import { canonicalizeUrl } from './intelligenceUrlService.js';
import { currencyFromPriceText, parseStockText, siteCountry } from './ecommercePageParsing.js';

export const MAX_CATALOG_PRODUCTS = 200;
const MAX_LINKS = 600;

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const asList = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);
const plain = (value) => clean(cheerio.load(`<i>${String(value ?? '')}</i>`)('i').first().text());

const OUTSIDE_LIST = 'nav, header, footer, aside, [role="navigation"], [class*="breadcrumb" i], [class*="sidebar" i], [class*="filter" i], [class*="mini-cart" i], [class*="cart-drawer" i], [class*="menu" i]';
const OLD_PRICE = 'del, s, strike, [class*="old" i], [class*="was" i], [class*="compare" i], [class*="regular" i], [class*="rrp" i], [class*="saving" i], .visually-hidden, .screen-reader-text, .sr-only';
/** Only marks that always mean "the price before". Themes also use words like "regular" for the normal price. */
const CROSSED_OUT = 'del, s, strike, [class*="compare-at" i], [class*="old-price" i], [class*="price-old" i], [class*="was-price" i]';
const PRICE = /(?:[$£€¥₹₨₩₺৳]|\b(?:PKR|USD|EUR|GBP|INR|AED|SAR|CAD|AUD|Rs|Dhs?|SR)\b\.?)\s*(\d[\d.,\s]*\d|\d)|(\d[\d.,]*\d|\d)\s*(?:[€£₹₨₺৳]|\b(?:PKR|USD|EUR|GBP|INR|AED|SAR|Rs)\b)/i;
/** Buttons and lists that carry a product's address but are not the product. */
const NOT_A_PRODUCT = /(?:add[-_]to[-_](?:cart|wishlist|compare)|\/(?:cart|checkout|wishlist|compare|account|login|register|search|category|product-category|categories|tag|brand|brands|vendors?|pages?|blogs?|about|contact)(?:\/|$|\?)|\/collections\/[^/]+\/?(?:$|\?))/i;

/** "Rs. 12,500" and "1.299,99 €" become "12500" and "1299.99". Null when it holds no price. */
export const readPrice = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? String(value) : null;
  const text = clean(value);
  const found = PRICE.exec(text);
  let digits = (found ? found[1] || found[2] : /^\d[\d.,]*$/.test(text) ? text : '').replace(/\s/g, '');
  if (!digits) return null;
  if (/,\d{1,2}$/.test(digits)) digits = digits.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(?:\.\d{3})+$/.test(digits)) digits = digits.replace(/\./g, '');
  digits = digits.replace(/,/g, '');
  return Number(digits) > 0 ? String(Number(digits)) : null;
};

/** Shops load pictures late: the real address is then in a data attribute or in the list of sizes, not in src. */
export const pictureUrl = (img, baseUrl) => {
  const sizes = String(img.attr('data-srcset') || img.attr('srcset') || '').split(/,\s+/).map((entry) => entry.trim().split(/\s+/)[0]).filter(Boolean);
  for (const value of [img.attr('data-src'), img.attr('data-lazy-src'), img.attr('data-original'), img.attr('src'), sizes[sizes.length - 1]]) {
    const url = value ? canonicalizeUrl(String(value).replace('{width}', '600'), baseUrl) : null;
    if (url) return url;
  }
  return null;
};

/** The price before a reduction counts only when it is higher than the price now. */
const higherPrice = (before, price) => (before != null && price != null && Number(before) > Number(price) ? before : null);

const stockOf = (value) => (value == null ? null : parseStockText(String(value)).available);

// ── Structured data ───────────────────────────────────────────────────────────

const isType = (node, name) => asList(node?.['@type']).some((type) => String(type).toLowerCase() === name);

export const structuredProducts = ($, baseUrl) => {
  const found = [];
  const add = (node, fallbackUrl = null) => {
    const offer = asList(node.offers).flatMap((entry) => (entry?.offers ? [entry, ...asList(entry.offers)] : [entry])).find((entry) => entry && (entry.price ?? entry.lowPrice) != null) || {};
    const url = canonicalizeUrl(String(node.url || node['@id'] || offer.url || fallbackUrl || ''), baseUrl);
    if (!url || !clean(node.name)) return;
    const image = asList(node.image)[0];
    found.push({
      name: plain(node.name), url, price: readPrice(offer.price ?? offer.lowPrice), currency: /^[A-Z]{3}$/.test(offer.priceCurrency || '') ? offer.priceCurrency : null,
      inStock: stockOf(offer.availability), imageUrl: canonicalizeUrl(String(image?.url || image || ''), baseUrl),
    });
  };
  const visit = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (Array.isArray(node)) { node.forEach((entry) => visit(entry, depth + 1)); return; }
    if (isType(node, 'product') || isType(node, 'productgroup')) { add(isType(node, 'productgroup') && !node.offers ? { ...asList(node.hasVariant)[0], name: node.name, url: node.url } : node); return; }
    if (isType(node, 'listitem') && node.item && typeof node.item === 'object') {
      if (isType(node.item, 'product')) add(node.item, node.url); else visit(node.item, depth + 1);
      return;
    }
    for (const key of ['@graph', 'itemListElement', 'mainEntity', 'hasPart']) if (node[key]) visit(node[key], depth + 1);
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    try { visit(JSON.parse($(el).text())); } catch { /* a broken block says nothing */ }
  });
  return found;
};

// ── Printed cards ─────────────────────────────────────────────────────────────

const cardPrice = ($, card) => {
  const copy = card.clone();
  copy.find(OLD_PRICE).remove();
  const marked = copy.find('[class*="price" i], [data-price], ins, bdi').toArray().map((el) => clean($(el).text())).find((text) => PRICE.test(text));
  return marked || [clean(copy.text()), clean(card.text())].map((text) => PRICE.exec(text)?.[0]).find(Boolean) || null;
};

const cardOldPrice = ($, card, price) => higherPrice(card.find(CROSSED_OUT).toArray().map((el) => readPrice($(el).text())).find(Boolean) ?? null, price);

const cardName = ($, card, link) => {
  const heading = card.find('h1, h2, h3, h4, h5, h6, [class*="title" i], [class*="product-name" i], [class*="product-item-link" i], [itemprop="name"]').toArray().map((el) => clean($(el).text())).find((text) => text.length > 2 && !PRICE.test(text));
  const texts = [heading, clean(link.attr('title')), clean(link.text()), clean(card.find('img[alt]').first().attr('alt'))];
  return texts.find((text) => text && text.length > 2 && text.length <= 240 && !/^(?:add to cart|buy now|quick view|view|details|sold out|sale)$/i.test(text)) || null;
};

const printedProducts = ($, baseUrl) => {
  const country = siteCountry({ url: baseUrl, lang: $('html').attr('lang') });
  const host = new URL(baseUrl).host;
  const addressOf = (el) => {
    const url = canonicalizeUrl(String($(el).attr('href') || ''), baseUrl);
    return url && new URL(url).host === host && !NOT_A_PRODUCT.test(url) && url !== canonicalizeUrl(baseUrl) ? url : null;
  };
  const links = $('a[href]').toArray().filter((el) => !$(el).closest(OUTSIDE_LIST).length).slice(0, MAX_LINKS);
  const seen = new Set();
  const found = [];
  for (const el of links) {
    const url = addressOf(el);
    if (!url || seen.has(url)) continue;
    // The card is the largest block around the link in which no other product is linked.
    let card = $(el);
    for (let up = card.parent(); up.length && !up.is('body, html, main'); up = up.parent()) {
      if (up.find('a[href]').toArray().some((other) => { const next = addressOf(other); return next && next !== url; })) break;
      card = up;
    }
    const priceText = cardPrice($, card);
    if (!priceText) continue;
    const name = cardName($, card, $(el));
    if (!name) continue;
    seen.add(url);
    // Elements side by side have no space between their texts: "5,200" and "Sold out" must stay two words.
    const text = clean(card.find('*').addBack().contents().map((_, node) => (node.type === 'text' ? node.data : ' ')).get().join(' '));
    const classes = `${card.attr('class') || ''} ${card.children().map((_, child) => $(child).attr('class') || '').get().join(' ')}`;
    const price = readPrice(priceText);
    found.push({
      name, url, price, oldPrice: cardOldPrice($, card, price), currency: currencyFromPriceText(priceText, country),
      inStock: /\b(?:sold\s*out|out\s*of\s*stock)\b/i.test(text) || /\bout-?of-?stock\b/i.test(classes) ? false : /\bin-?stock\b/i.test(classes) || /\b(?:add to (?:cart|basket)|buy now|in stock)\b/i.test(text) ? true : null,
      imageUrl: card.find('img').toArray().map((el) => pictureUrl($(el), baseUrl)).find(Boolean) || null,
    });
  }
  return found;
};

// ── Next page ─────────────────────────────────────────────────────────────────

const pageNumber = (url) => Number(/[?&](?:page|p|paged)=(\d+)/i.exec(url)?.[1] || /\/page\/(\d+)/i.exec(url)?.[1] || 1);

const nextPage = ($, baseUrl) => {
  const own = canonicalizeUrl(baseUrl);
  const usable = (href) => {
    const url = canonicalizeUrl(String(href || ''), baseUrl);
    return url && url !== own && new URL(url).host === new URL(baseUrl).host ? url : null;
  };
  const stated = usable($('link[rel~="next"], a[rel~="next"]').first().attr('href'));
  if (stated) return stated;
  const links = $('a[href]').toArray();
  const named = links.find((el) => /^(?:next(?: page)?|older|›|»|→)\s*[›»→]?$/i.test(clean($(el).text()) || clean($(el).attr('aria-label')) || clean($(el).attr('title'))));
  if (named) return usable($(named).attr('href'));
  const wanted = pageNumber(baseUrl) + 1;
  return links.map((el) => usable($(el).attr('href'))).find((url) => url && pageNumber(url) === wanted && new URL(url).pathname.replace(/\/page\/\d+\/?$/, '').replace(/\/$/, '') === new URL(baseUrl).pathname.replace(/\/page\/\d+\/?$/, '').replace(/\/$/, '')) || null;
};

/** @returns {{ title: string|null, siteName: string|null, products: object[], nextUrl: string|null }} */
export const readCatalogPage = ({ html, url }) => {
  const $ = cheerio.load(String(html || ''));
  const byUrl = new Map();
  for (const product of [...structuredProducts($, url), ...printedProducts($, url)]) {
    const known = byUrl.get(product.url);
    if (!known) byUrl.set(product.url, product);
    else for (const [key, value] of Object.entries(product)) if (known[key] == null) known[key] = value;
  }
  return {
    title: clean($('h1').first().text()) || clean($('title').first().text()) || null,
    siteName: clean($('meta[property="og:site_name"]').attr('content')) || null,
    products: [...byUrl.values()].filter((product) => product.price != null).slice(0, MAX_CATALOG_PRODUCTS),
    nextUrl: nextPage($, url),
  };
};

// ── Shopify ───────────────────────────────────────────────────────────────────

/** Every Shopify shop publishes its collections as JSON. That list is complete, while cards often load later. */
export const shopifyFeed = ({ html, url }) => {
  if (!/cdn\.shopify\.com|Shopify\.(?:shop|theme|currency)/.test(String(html || ''))) return null;
  const { origin, pathname } = new URL(url);
  if (/\/products\//.test(pathname)) return null;
  const collection = /\/collections\/([^/?#]+)/.exec(pathname)?.[1] || 'all';
  const currency = /Shopify\.currency\s*=\s*\{[^}]*"active"\s*:\s*"([A-Z]{3})"/.exec(html)?.[1] || null;
  return { currency, pageUrl: (page) => `${origin}/collections/${collection}/products.json?limit=50&page=${page}` };
};

export const readShopifyFeed = ({ json, url, currency = null }) => {
  let list;
  try { list = JSON.parse(json).products; } catch { return []; }
  const { origin } = new URL(url);
  return asList(list).flatMap((item) => {
    const variants = asList(item?.variants);
    // A shop opens the product with its first variant that can be bought.
    const shown = variants.find((variant) => variant.available === true) || variants[0];
    const price = readPrice(shown?.price);
    if (!item?.handle || !clean(item.title) || !price) return [];
    const stated = variants.map((variant) => variant.available).filter((value) => typeof value === 'boolean');
    return [{
      name: plain(item.title), url: `${origin}/products/${item.handle}`, price, oldPrice: higherPrice(readPrice(shown.compare_at_price), price), currency,
      inStock: stated.length ? stated.includes(true) : null, imageUrl: canonicalizeUrl(String(asList(item.images)[0]?.src || ''), origin),
    }];
  });
};
