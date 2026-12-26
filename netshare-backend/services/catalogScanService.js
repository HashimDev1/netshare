/**
 * Finds what there is to monitor behind one link: the products of a shop's category page, or the pages of a
 * website. NetShare Cloud opens the pages. Nothing is stored and nothing is charged until the client chooses
 * what to monitor.
 */
import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import config from '../config/env.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceProject from '../models/EcommerceProject.js';
import Wallet from '../models/Wallet.js';
import { safeCloudHttpRequest } from './cloudExecutionService.js';
import { createEcommerceMonitor, createEcommerceProject, extractEcommerceProductFromResponse, priceToMinorUnits } from './ecommerceMonitorService.js';
import { canonicalizeUrl, isUrlAllowedByRobots, parseRobotsTxt, validatePublicCollectionUrl } from './intelligenceUrlService.js';
import { estimateTaskPrice } from './pricingService.js';
import { extractMicrodataProduct } from './ecommercePageParsing.js';
import { readCatalogPage, readShopifyFeed, shopifyFeed, structuredProducts } from './productCatalogService.js';
import { isSameProductName } from './productNameService.js';
import { isCreditDeductionEnabled } from './walletService.js';

export const SCAN_LIMITS = Object.freeze({
  shops: 5, pagesPerShop: 10, productsPerShop: 200, monitorsPerRequest: 60, sitePages: 100, timeoutMs: 45_000, pauseMs: 300,
});

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const DAY = 86_400_000;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const hostName = (url) => new URL(url).hostname.replace(/^www\./, '');
const pageOf = (url) => String(url).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '').toLowerCase();

/** Opens pages of one website: the rules of its robots.txt count, and pages are read one after the other. */
export const openSite = async (address) => {
  const checked = await validatePublicCollectionUrl(address, { allowHttp: true });
  if (!checked.valid) throw fail(`NetShare can't open this address. ${checked.reason}`);
  const read = async (url, maxResponseBytes = 2 * 1024 * 1024) => {
    const response = await safeCloudHttpRequest(url, { timeoutMs: 15_000, maxResponseBytes, allowedPorts: [80, 443], allowHttp: true });
    return { status: response.statusCode, url: response.finalUrl, text: response.body.toString('utf8'), contentType: response.contentType, answerMs: response.timings?.totalTimeMs ?? null };
  };
  const robots = await read(new URL('/robots.txt', checked.url).toString(), 256 * 1024).catch(() => null);
  const policy = robots?.status === 200 && !/^\s*</.test(robots.text) ? parseRobotsTxt(robots.text) : { rules: [], crawlDelayMs: 0 };
  let opened = 0;
  return {
    url: checked.url,
    allows: (url) => isUrlAllowedByRobots({ fetched: true, rules: policy.rules }, url),
    open: async (url) => {
      if (!isUrlAllowedByRobots({ fetched: true, rules: policy.rules }, url)) throw fail('This website asks automatic readers not to open this page.');
      if (opened) await wait(Math.max(SCAN_LIMITS.pauseMs, Math.min(3000, policy.crawlDelayMs || 0)));
      opened += 1;
      let page;
      try { page = await read(url); } catch (error) {
        throw fail(error.code === 'SSRF_BLOCKED' ? 'NetShare can\'t open this address.' : 'The website did not answer.', 502);
      }
      if ([401, 403, 429, 503].includes(page.status)) throw fail(`The website refused the request (HTTP ${page.status}). It may block automatic readers.`, 502);
      if (page.status >= 400) throw fail(`The website answered with an error (HTTP ${page.status}). Check the link.`, 502);
      return page;
    },
  };
};

/** The product a page is about, or null when it is not the page of one product. */
export const readOwnProduct = (page) => {
  const $ = cheerio.load(page.text);
  const stated = /^product(?:\.item)?$/i.test($('meta[property="og:type"]').attr('content') || '') || structuredProducts($, page.url).length === 1 || Boolean(extractMicrodataProduct($));
  // Some shops state nothing. Their product pages still have one heading and one form that fills the basket.
  const looksLike = /\/(?:products?|item|dp|p)\/[^/]+/i.test(new URL(page.url).pathname) && $('h1').length === 1 && $('form[action*="/cart/add"], form.cart').length === 1;
  if (!stated && !looksLike) return null;
  const read = extractEcommerceProductFromResponse({ targetUrl: page.url, publicFetch: { httpStatus: page.status, contentType: page.contentType, content: page.text, finalUrl: page.url } });
  if (!read.ok || !read.extractedTitle || !(read.listedPrice > 0)) return null;
  return {
    name: read.extractedTitle, url: page.url, imageUrl: read.productImageUrl || null, currency: read.currency, inStock: read.stockAvailable ?? null,
    price: String(read.listedPrice), oldPrice: read.originalPrice > read.listedPrice ? String(read.originalPrice) : null,
    priceMinorUnits: read.priceMinorUnits, oldPriceMinorUnits: read.originalPriceMinorUnits ?? null,
  };
};

/** The products behind a page that is open already. A page without products gives an empty list. */
export const readCatalog = async ({ site, first, maxPages, deadline }) => {
  const catalog = readCatalogPage({ html: first.text, url: first.url });
  const products = new Map();
  const keep = (list) => {
    const before = products.size;
    for (const product of list) {
      const key = pageOf(product.url);
      if (!products.has(key) && products.size < SCAN_LIMITS.productsPerShop) products.set(key, product);
    }
    return products.size - before;
  };
  let pages = 1;
  let more = false;
  const feed = shopifyFeed({ html: first.text, url: first.url });
  let fromFeed = 0;
  if (feed) {
    for (let page = 1; page <= maxPages && Date.now() < deadline; page += 1) {
      const answer = site.allows(feed.pageUrl(page)) ? await site.open(feed.pageUrl(page)).catch(() => null) : null;
      const list = answer ? readShopifyFeed({ json: answer.text, url: first.url, currency: feed.currency || catalog.products[0]?.currency || null }) : [];
      if (!list.length) { more = false; break; }
      fromFeed += keep(list);
      pages = page;
      more = list.length >= 50;
      if (!more) break;
    }
  }
  if (!fromFeed) {
    keep(catalog.products);
    let next = catalog.nextUrl;
    while (next && catalog.products.length && pages < maxPages && Date.now() < deadline) {
      const page = await site.open(next).then((answer) => readCatalogPage({ html: answer.text, url: answer.url }), () => null);
      if (!page || !keep(page.products)) { next = null; break; }
      pages += 1;
      next = page.nextUrl;
    }
    more = Boolean(next);
  }
  return { name: catalog.siteName || hostName(first.url), title: catalog.title, url: site.url, pages, more, products: [...products.values()] };
};

const readShop = async ({ address, maxPages, deadline }) => {
  const site = await openSite(address);
  const first = await site.open(site.url);
  const own = readOwnProduct(first);
  if (own) return { name: readCatalogPage({ html: first.text, url: first.url }).siteName || hostName(first.url), title: own.name, url: site.url, pages: 1, more: false, products: [own] };
  const shop = await readCatalog({ site, first, maxPages, deadline });
  if (!shop.products.length) throw fail('NetShare found no products with a price on this page. Use a category page that lists products, or add the product page itself.', 422);
  return shop;
};

const minorOf = (price, currency) => {
  if (!currency || price == null) return null;
  try { return priceToMinorUnits(price, currency); } catch { return null; }
};

/** What the shop's list said about a product, kept to show until the first check has read the page itself. */
const listingOf = (listing, seenAt) => {
  if (!listing || typeof listing !== 'object') return null;
  const currency = /^[A-Z]{3}$/.test(listing.currency || '') ? listing.currency : null;
  const seen = new Date(seenAt ?? NaN).getTime();
  const now = Date.now();
  if (!Number.isFinite(seen) || seen > now + 60_000 || seen < now - DAY) return null;
  const priceMinorUnits = minorOf(typeof listing.price === 'string' ? listing.price : null, currency);
  const imageUrl = canonicalizeUrl(String(listing.imageUrl || '').slice(0, 1024));
  if (priceMinorUnits == null && !imageUrl) return null;
  return { priceMinorUnits, currency, inStock: typeof listing.inStock === 'boolean' ? listing.inStock : null, imageUrl, seenAt: new Date(Math.min(seen, now)) };
};

/** Same product at several shops: one entry with an offer per shop. */
const mergeOffers = (shops) => {
  const merged = [];
  shops.forEach((shop, index) => {
    if (shop.error) return;
    for (const product of shop.products) {
      const offer = { shop: index, url: product.url, name: product.name, price: product.price, priceMinorUnits: minorOf(product.price, product.currency), oldPriceMinorUnits: minorOf(product.oldPrice, product.currency), currency: product.currency, inStock: product.inStock, imageUrl: product.imageUrl };
      const known = merged.find((entry) => !entry.offers.some((other) => other.shop === index) && isSameProductName(entry.name, product.name));
      if (known) { known.offers.push(offer); known.imageUrl ||= product.imageUrl; }
      else merged.push({ name: product.name, imageUrl: product.imageUrl, offers: [offer] });
    }
  });
  return merged.sort((a, b) => b.offers.length - a.offers.length);
};

/** Reads the category pages of up to five shops at the same time. A shop that can't be read doesn't stop the others. */
export const scanCatalogs = async ({ clientId, urls, maxPages = 3 }) => {
  const addresses = [...new Set((Array.isArray(urls) ? urls : [urls]).map((url) => String(url || '').trim()).filter(Boolean))];
  if (!addresses.length) throw fail('Paste the link of a category page');
  if (addresses.length > SCAN_LIMITS.shops) throw fail(`Use up to ${SCAN_LIMITS.shops} links at a time`);
  const pageLimit = Math.min(SCAN_LIMITS.pagesPerShop, Math.max(1, Number.parseInt(maxPages, 10) || 1));
  const deadline = Date.now() + SCAN_LIMITS.timeoutMs;
  const shops = await Promise.all(addresses.map((address) => readShop({ address, maxPages: pageLimit, deadline }).catch((error) => {
    if (!error.status) throw error;
    return { url: address, name: address, error: error.message, products: [] };
  })));
  const watched = await EcommerceMonitor.find({ clientId, deletedAt: null }).select('productUrl status productName extractedTitle productGroupName seller websiteDomain currentPriceMinorUnits currency currencyFractionDigits').lean();
  const activePages = new Set(watched.filter((monitor) => ['active', 'paused'].includes(monitor.status)).map((monitor) => pageOf(monitor.productUrl)));
  const products = mergeOffers(shops).map((product) => {
    const own = new Set(product.offers.map((offer) => pageOf(offer.url)));
    const elsewhere = new Map(watched.filter((monitor) => !own.has(pageOf(monitor.productUrl)) && isSameProductName(product.name, monitor.extractedTitle || monitor.productName)).map((monitor) => [pageOf(monitor.productUrl), monitor.seller || hostName(monitor.productUrl)]));
    return {
      ...product,
      offers: product.offers.map((offer) => ({ ...offer, watched: activePages.has(pageOf(offer.url)) })),
      alsoWatchedAt: [...new Set(elsewhere.values())],
    };
  });
  const quote = await estimateTaskPrice({ targetRegion: 'Cloud', executionLimit: 1, executionMode: 'cloud' });
  return {
    scannedAt: new Date().toISOString(),
    shops: shops.map(({ products: list, ...shop }) => ({ ...shop, count: list.length })), products,
    creditsPerCheck: quote.quote.totalCredits, maxMonitors: SCAN_LIMITS.monitorsPerRequest,
  };
};

/** Starts one monitor per chosen product page, all in one project. Pages that are watched already are left as they are. */
export const monitorCatalogProducts = async ({ clientId, input = {}, requestKey }) => {
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length) throw fail('Choose at least one product');
  if (items.length > SCAN_LIMITS.monitorsPerRequest) throw fail(`Choose up to ${SCAN_LIMITS.monitorsPerRequest} products at a time`);
  if (typeof requestKey !== 'string' || !/^[A-Za-z0-9._:-]{8,60}$/.test(requestKey)) throw fail('An Idempotency-Key header with 8 to 60 safe characters is required');
  const intervalMinutes = Number(input.intervalMinutes);
  const maxRuns = Number(input.checks);
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > 500) throw fail('Choose between 1 and 500 checks');
  const chosen = [...new Map(items.map((item) => [pageOf(item?.url), { url: String(item?.url || '').trim(), name: String(item?.name || '').replace(/\s+/g, ' ').trim().slice(0, 120), listing: listingOf(item?.listing, input.seenAt) }])).values()];
  if (chosen.some((item) => !item.url || !item.name)) throw fail('Every product needs a name and a link');

  const active = new Set((await EcommerceMonitor.find({ clientId, deletedAt: null, status: { $in: ['active', 'paused'] } }).select('productUrl').lean()).map((monitor) => pageOf(monitor.productUrl)));
  const fresh = chosen.filter((item) => !active.has(pageOf(item.url)));
  const quote = await estimateTaskPrice({ targetRegion: 'Cloud', executionLimit: 1, executionMode: 'cloud' });
  const budget = quote.quote.totalCredits * maxRuns;
  const wallet = await Wallet.findOne({ userId: clientId }).lean();
  // Checked for all of them first, so a small balance never leaves half of the list running.
  if (isCreditDeductionEnabled() && (wallet?.balance || 0) < budget * fresh.length) throw fail(`This needs ${budget * fresh.length} credits and you have ${wallet?.balance || 0}. Choose fewer products or fewer checks.`);

  let project = null;
  if (input.projectId) project = await EcommerceProject.findOne({ _id: input.projectId, clientId, deletedAt: null }).lean();
  if (input.projectId && !project) throw fail('This project was not found', 404);
  if (!project && fresh.length) {
    project = await createEcommerceProject({ clientId, input: { name: String(input.projectName || '').trim().slice(0, 120) || 'Products', targetRegion: 'Cloud', intervalMinutes, maxRunsPerMonitor: maxRuns } });
  }
  const created = [];
  const failed = [];
  for (const item of fresh) {
    try {
      const { monitor } = await createEcommerceMonitor({
        clientId, listing: item.listing, idempotencyKey: `${requestKey}:${crypto.createHash('sha256').update(pageOf(item.url)).digest('hex').slice(0, 24)}`,
        input: {
          projectId: String(project._id), productName: item.name, productUrl: item.url, priceFieldPath: 'auto', stockFieldPath: 'auto', targetRegion: 'Cloud', executionMode: 'cloud',
          intervalMinutes, maxRuns, creditBudget: budget, condition: 'unknown', alertRules: { restockAlert: true, outOfStockAlert: true },
        },
      });
      created.push(String(monitor._id));
    } catch (error) {
      if (!error.status) throw error;
      failed.push({ name: item.name, reason: error.message });
    }
  }
  return { projectId: project ? String(project._id) : null, created, alreadyWatched: chosen.length - fresh.length, failed, reservedCredits: created.length * budget };
};

const SKIP_PAGE = /\.(?:jpe?g|png|gif|svg|webp|ico|css|js|zip|mp4|mp3|woff2?|pdf|xml)(?:$|\?)|\/(?:cart|checkout|login|logout|register|signin|signup|account)(?:\/|$|\?)|add[-_]to[-_]cart/i;

/** The pages a website links to, nearest first, so a client can choose which of them to watch. */
export const listSitePages = async ({ url, maxPages = 40 }) => {
  if (config.hybrid?.cloudExecutionEnabled === false) throw fail('NetShare Cloud is not available now', 503);
  const limit = Math.min(SCAN_LIMITS.sitePages, Math.max(1, Number.parseInt(maxPages, 10) || 40));
  const site = await openSite(String(url || '').trim());
  const deadline = Date.now() + 25_000;
  const start = await site.open(site.url);
  const host = new URL(start.url).host;
  const found = new Map([[canonicalizeUrl(start.url), { url: canonicalizeUrl(start.url), title: null }]]);
  const collect = (page) => {
    const $ = cheerio.load(page.text);
    const own = found.get(canonicalizeUrl(page.url));
    if (own) own.title = $('title').first().text().replace(/\s+/g, ' ').trim().slice(0, 140) || own.title;
    $('a[href]').each((_, el) => {
      const next = canonicalizeUrl(String($(el).attr('href') || ''), page.url);
      if (!next || found.has(next) || found.size >= limit || new URL(next).host !== host || SKIP_PAGE.test(next) || !site.allows(next)) return;
      found.set(next, { url: next, title: $(el).text().replace(/\s+/g, ' ').trim().slice(0, 140) || null });
    });
  };
  collect(start);
  // A few more pages are opened only when the first one links to little.
  for (const { url: next } of [...found.values()].slice(1, 5)) {
    if (found.size >= limit || Date.now() > deadline) break;
    const page = await site.open(next).catch(() => null);
    if (page) collect(page);
  }
  return { site: hostName(start.url), pages: [...found.values()] };
};
