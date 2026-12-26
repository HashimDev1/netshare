/**
 * "Paste a link": opens one page and says what is on it, so the client sees something useful before choosing a
 * service. It costs no credits and stores nothing. What the page does not state is left out, never guessed.
 */
import * as cheerio from 'cheerio';
import { openSite, readCatalog, readOwnProduct } from './catalogScanService.js';
import { inspectCloudTlsCertificate } from './cloudExecutionService.js';
import { canonicalizeUrl } from './intelligenceUrlService.js';
import { pictureUrl } from './productCatalogService.js';

export const PREVIEW_LIMITS = Object.freeze({ products: 60, pictures: 60, videos: 12, timeoutMs: 25_000 });

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const clean = (value, size = 300) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, size) || null;
const siteOf = (url) => new URL(url).hostname.replace(/^www\./, '');

const certificateOf = async (url) => {
  if (!url.startsWith('https:')) return null;
  const found = await inspectCloudTlsCertificate(url, { timeoutMs: 8000 }).catch(() => null);
  if (!found?.success || found.daysRemaining == null) return null;
  return { trusted: found.trusted, daysRemaining: found.daysRemaining, validTo: found.validTo, problem: found.failureCategory };
};

const picturesOf = ($, baseUrl) => {
  const pictures = new Map();
  $('img').each((_, el) => {
    if (pictures.size >= PREVIEW_LIMITS.pictures) return false;
    const [width, height] = ['width', 'height'].map((name) => Number.parseInt($(el).attr(name), 10));
    if (width <= 40 && height <= 40) return undefined; // an icon
    const url = pictureUrl($(el), baseUrl);
    if (url && !pictures.has(url)) pictures.set(url, { url, text: clean($(el).attr('alt'), 160) });
    return undefined;
  });
  return [...pictures.values()];
};

const videosOf = ($, baseUrl) => {
  const videos = new Map();
  $('video').each((_, el) => {
    const url = canonicalizeUrl(String($(el).attr('src') || $(el).find('source[src]').first().attr('src') || ''), baseUrl);
    if (url && videos.size < PREVIEW_LIMITS.videos) videos.set(url, { url, posterUrl: canonicalizeUrl(String($(el).attr('poster') || ''), baseUrl) });
  });
  return [...videos.values()];
};

export const previewLink = async ({ url }) => {
  const address = String(url || '').trim();
  if (!address) throw fail('Paste a link first');
  const site = await openSite(address);
  const certificate = certificateOf(site.url);
  let page;
  try { page = await site.open(site.url); } catch (error) {
    if (!error.status) throw error;
    // The address is fine but the page can't be read. Uptime and certificate checks still make sense.
    return { kind: 'closed', url: site.url, site: siteOf(site.url), problem: error.message, certificate: await certificate };
  }
  const base = { url: page.url, site: siteOf(page.url), status: page.status, answerMs: page.answerMs };
  if (page.contentType && !/html/i.test(page.contentType)) return { ...base, kind: 'file', contentType: clean(page.contentType.split(';')[0], 80), certificate: await certificate };

  const $ = cheerio.load(page.text);
  const meta = (name) => $(`meta[property="${name}"], meta[name="${name}"]`).first().attr('content');
  const product = readOwnProduct(page);
  const catalog = product ? null : await readCatalog({ site, first: page, maxPages: 1, deadline: Date.now() + PREVIEW_LIMITS.timeoutMs });
  // One priced link can be an advert. A list starts at two.
  const products = catalog?.products.length > 1 ? catalog.products : [];
  const host = new URL(page.url).host;
  const links = new Set($('a[href]').toArray().map((el) => canonicalizeUrl(String($(el).attr('href') || ''), page.url)).filter((link) => link && new URL(link).host === host));
  return {
    ...base,
    kind: product ? 'product' : products.length ? 'shop' : 'page',
    title: clean(meta('og:title')) || clean($('title').first().text()) || clean($('h1').first().text()),
    description: clean(meta('og:description') || meta('description')),
    imageUrl: canonicalizeUrl(String(meta('og:image') || meta('twitter:image') || ''), page.url),
    product, products: products.slice(0, PREVIEW_LIMITS.products), productCount: products.length, moreProducts: products.length > 0 && catalog.more,
    pictures: picturesOf($, page.url), videos: videosOf($, page.url), linkCount: links.size, certificate: await certificate,
  };
};
