import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { extractText, getMeta } from 'unpdf';
import {
  canonicalizeUrl,
  categorizeDiscoveredLink,
  isDomainAllowed,
  matchesExcludedPattern,
} from './intelligenceUrlService.js';
import { readCatalogPage } from './productCatalogService.js';

const MAX_EXTRACTED_LINKS = 250;
const MAX_PARAGRAPHS = 400;
const MAX_TABLES = 25;
const MAX_IMAGES = 60;
const MAX_CSV_PREVIEW_ROWS = 200;

const collapse = value => String(value || '').replace(/\s+/g, ' ').trim();
const slugify = text =>
  collapse(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'section';

export const detectDocumentType = (contentType = '', url = '') => {
  const ct = String(contentType || '').split(';', 1)[0].trim().toLowerCase();
  const pathLower = String(url || '').toLowerCase();
  if (ct === 'application/pdf' || pathLower.endsWith('.pdf')) return 'pdf';
  if (ct === 'text/csv' || ct === 'application/csv' || pathLower.endsWith('.csv')) return 'csv';
  if (ct === 'text/markdown' || ct === 'text/x-markdown' || /\.(?:md|markdown)$/i.test(pathLower)) return 'markdown';
  if (ct === 'application/json' || ct.endsWith('+json')) return 'json';
  if (ct === 'text/html' || ct === 'application/xhtml+xml') return 'html';
  return 'plain_text';
};

export const parseCsvText = (rawText) => {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const input = String(rawText || '').replace(/^\uFEFF/, '');

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"' && input[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some(Boolean) || rows.length > 0) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);

  if (rows.length === 0) return { headers: [], rows: [], totalRows: 0 };
  const headers = rows[0];
  const bodyRows = rows.slice(1).map(r => headers.map((_, idx) => r[idx] ?? ''));
  return {
    headers,
    rows: bodyRows.slice(0, MAX_CSV_PREVIEW_ROWS),
    totalRows: bodyRows.length,
  };
};

const CHROME_CONTAINER_SELECTOR = [
  'script', 'style', 'noscript', 'template', 'iframe', 'svg', 'canvas',
  'footer', 'aside', '[role="contentinfo"]', '[role="banner"]',
  '[hidden]', '[aria-hidden="true"]',
  '.cookie-banner', '.cookie-consent', '.newsletter', '.social-share',
].join(', ');

/** Links that do something for a visitor, such as filling a cart, instead of opening a page to read. */
const ACTION_LINK = /[?&](?:add-to-cart|add_to_wishlist|add-to-compare|remove_item|action|replytocom)=|\/(?:cart|checkout|wishlist|log-?in|log-?out|sign-?in|sign-?up|register|my-account|account)(?:\/|$|\?)/i;

const extractLinksFromHtmlCheerio = ($, baseUrl, options = {}) => {
  const seen = new Map();
  // Collect links inside main/article containers first, then general document body excluding header/footer chrome
  const primaryContainers = $('main, article, [role="main"]');
  const scanSelector = (root) => {
    $(root).find('a[href]').each((_, el) => {
      if (seen.size >= MAX_EXTRACTED_LINKS) return false;
      if ($(el).closest('footer, [role="contentinfo"], .cookie-banner, .social-share').length > 0) return;
      const rawHref = $(el).attr('href');
      const canon = canonicalizeUrl(rawHref, baseUrl);
      if (!canon || seen.has(canon)) return;
      if (ACTION_LINK.test(canon) || matchesExcludedPattern(canon, options.excludedPatterns)) return;
      const label = collapse($(el).text()) || collapse($(el).attr('title')) || collapse($(el).attr('aria-label')) || canon;
      const category = categorizeDiscoveredLink(canon, label, {
        seedDomain: options.seedDomain,
        allowedDomains: options.allowedDomains,
        contentTypeHint: $(el).attr('type') || '',
      });
      seen.set(canon, { url: canon, canonicalUrl: canon, label: label.slice(0, 240), category });
    });
  };
  if (primaryContainers.length > 0) scanSelector(primaryContainers);
  scanSelector($.root());
  return [...seen.values()];
};

const extractJsonLdData = ($) => {
  const items = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html();
    if (!raw || raw.length > 150000) return;
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed?.['@graph'] && Array.isArray(parsed['@graph']) ? parsed['@graph'] : [parsed]);
      for (const entry of list) {
        if (entry && typeof entry === 'object') items.push(entry);
      }
    } catch { /* ignore malformed third-party JSON-LD */ }
  });
  return items;
};

export const extractHtmlDocument = (rawHtml, finalUrl, options = {}) => {
  const html = String(rawHtml || '');
  const $ = cheerio.load(html);
  const jsonLd = extractJsonLdData($);

  const metaVal = (selectors) => {
    for (const sel of selectors) {
      const val = collapse($(sel).attr('content'));
      if (val) return val;
    }
    return '';
  };

  let title = metaVal(['meta[property="og:title"]', 'meta[name="twitter:title"]']) || collapse($('title').first().text());
  const description = metaVal(['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']);
  let author = metaVal(['meta[name="author"]', 'meta[property="article:author"]']) || null;
  let publishedAt = metaVal(['meta[property="article:published_time"]', 'meta[name="pubdate"]', 'meta[name="date"]']) || collapse($('time[datetime]').first().attr('datetime')) || null;
  const siteName = metaVal(['meta[property="og:site_name"]']) || (finalUrl ? new URL(finalUrl).hostname : '');
  const language = collapse($('html').attr('lang')) || null;

  const ldProducts = [];
  for (const item of jsonLd) {
    if (!publishedAt && typeof item.datePublished === 'string') publishedAt = collapse(item.datePublished);
    if (!author && item.author?.name) author = collapse(item.author.name);
    const typeLower = String(item['@type'] || '').toLowerCase();
    if (typeLower.includes('product') && item.name) {
      const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
      ldProducts.push({
        source: 'json-ld',
        name: collapse(item.name),
        price: offer?.price != null ? String(offer.price) : null,
        currency: offer?.priceCurrency ? String(offer.priceCurrency) : null,
        availability: offer?.availability ? String(offer.availability).replace(/^https?:\/\/schema\.org\//i, '') : null,
        url: canonicalizeUrl(item.url || finalUrl, finalUrl) || finalUrl,
        imageUrl: canonicalizeUrl(String([item.image].flat()[0]?.url || [item.image].flat()[0] || ''), finalUrl),
      });
    } else if (/(?:article|blogposting|newsarticle|techarticle)/.test(typeLower) && (item.headline || item.name)) {
      ldProducts.push({
        source: `json-ld:${typeLower}`,
        recordKind: 'article',
        name: collapse(item.headline || item.name),
        author: item.author?.name ? collapse(item.author.name) : null,
        publishedAt: item.datePublished ? collapse(item.datePublished) : null,
        summary: item.description ? collapse(item.description).slice(0, 240) : null,
        url: canonicalizeUrl(item.url || finalUrl, finalUrl) || finalUrl,
      });
    } else if (typeLower.includes('faqpage') && Array.isArray(item.mainEntity)) {
      for (const qa of item.mainEntity.slice(0, 15)) {
        if (qa?.name && qa?.acceptedAnswer?.text) {
          ldProducts.push({
            source: 'json-ld:faq',
            recordKind: 'faq',
            name: collapse(qa.name).slice(0, 180),
            summary: collapse(qa.acceptedAnswer.text).slice(0, 320),
            url: finalUrl,
          });
        }
      }
    }
  }

  // Strip footer/banner/cookie chrome BEFORE link extraction and strip remaining nav/aside chrome before prose extraction
  $(CHROME_CONTAINER_SELECTOR).remove();
  const fullLinks = extractLinksFromHtmlCheerio($, finalUrl, options);
  $('nav, aside, header').remove();
  $('[style]').each((_, el) => {
    const st = $(el).attr('style') || '';
    if (/(?:^|;)\s*display\s*:\s*none\b/i.test(st)) $(el).remove();
  });

  // Extract structured product cards alongside JSON-LD (e.g. BooksToScrape, schema.org/Product)
  const seenRecordKeys = new Set(
    ldProducts.map(r => `${String(r.name || '').toLowerCase()}::${String(r.url || '')}`)
  );
  $('article.product_pod, [itemtype*="schema.org/Product"]').each((_, el) => {
    if (ldProducts.length >= 60) return false;
    const hLink = $(el).find('h1 a, h2 a, h3 a, h4 a, a[title]').first();
    const rawTitleAttr = collapse(hLink.attr('title'));
    const headingText = collapse($(el).find('h1, h2, h3, h4, [itemprop="name"]').first().text());
    const name = rawTitleAttr && rawTitleAttr.length > headingText.replace(/\.{3}$/, '').length
      ? rawTitleAttr
      : (headingText || rawTitleAttr);
    if (!name) return;
    const price = collapse($(el).find('.price_color, [itemprop="price"]').first().text()) || null;
    const availability = collapse($(el).find('.availability, [itemprop="availability"]').first().text()) || null;
    const cardUrl = canonicalizeUrl(hLink.attr('href') || finalUrl, finalUrl) || finalUrl;
    const key = `${name.toLowerCase()}::${cardUrl}`;
    if (seenRecordKeys.has(key)) return;
    seenRecordKeys.add(key);
    ldProducts.push({
      source: 'html-product-card',
      name,
      price,
      availability,
      url: cardUrl,
    });
  });

  // Shops print their category pages in many ways. A price next to a product link is what they share.
  for (const product of readCatalogPage({ html, url: finalUrl || 'https://unknown.invalid/' }).products) {
    if (ldProducts.length >= 60) break;
    const productUrl = canonicalizeUrl(product.url, finalUrl) || product.url;
    if (ldProducts.some((record) => record.url === productUrl || String(record.name).toLowerCase() === product.name.toLowerCase())) continue;
    ldProducts.push({ source: 'html-product-card', name: product.name, price: product.price, currency: product.currency, availability: product.inStock === false ? 'OutOfStock' : product.inStock ? 'InStock' : null, url: productUrl });
  }

  const mainCandidate = $('main').first();
  const singleArticle = $('article').length === 1 ? $('article').first() : null;
  const roleMain = $('[role="main"]').first();
  const mainRoot = mainCandidate.length && collapse(mainCandidate.text()).length >= 80
    ? mainCandidate
    : (singleArticle && collapse(singleArticle.text()).length >= 80
      ? singleArticle
      : (roleMain.length && collapse(roleMain.text()).length >= 80 ? roleMain : $('body')));

  const headings = [];
  const paragraphs = [];
  const blocks = [];
  const tables = [];
  const images = [];
  const seenImages = new Set();

  let seq = 0;
  let currentHeading = '';
  const pushBlock = (b) => {
    seq += 1;
    blocks.push({ id: `b-${seq}`, ...b });
  };

  if (!title) {
    title = collapse(mainRoot.find('h1').first().text()) || siteName || 'Untitled Page';
  }

  const isRichCardList = (listEl) =>
    $(listEl).find('h1, h2, h3, h4, article, section, table, figure').length > 0;

  mainRoot.find('h1, h2, h3, h4, p, ul, ol, blockquote, pre, table, figure, img').each((_, el) => {
    const tag = el.tagName?.toLowerCase();
    // Skip elements inside true prose lists/tables/code, but traverse structured card-grid lists
    if ($(el).parents('table, pre, blockquote').length > 0) return;
    const parentLists = $(el).parents('ul, ol');
    if (parentLists.length > 0 && !isRichCardList(parentLists.first())) return;

    if (/^h[1-4]$/.test(tag)) {
      const linkTitle = collapse($(el).find('a[title]').first().attr('title'));
      const rawText = collapse($(el).text());
      const text = linkTitle && (!rawText || rawText.endsWith('...') || linkTitle.length > rawText.length)
        ? linkTitle
        : rawText;
      if (!text) return;
      const anchorId = `sec-${headings.length + 1}-${slugify(text)}`;
      currentHeading = text;
      headings.push({ level: tag, text, anchorId });
      pushBlock({ type: tag, anchorId, text, runs: [{ kind: 'text', text }] });
    } else if (tag === 'p') {
      const text = collapse($(el).text());
      if (!text) return;
      if (paragraphs.length < MAX_PARAGRAPHS) paragraphs.push({ headingRef: currentHeading || title, text });
      pushBlock({ type: 'p', text, runs: [{ kind: 'text', text }] });
    } else if (tag === 'ul' || tag === 'ol') {
      if (isRichCardList(el)) return;
      const items = [];
      $(el).children('li').each((__, li) => {
        const t = collapse($(li).text());
        if (t) items.push({ text: t, runs: [{ kind: 'text', text: t }], children: [] });
      });
      if (!items.length) return;
      const text = items.map(i => i.text).join('\n');
      if (paragraphs.length < MAX_PARAGRAPHS) paragraphs.push({ headingRef: currentHeading || title, text });
      pushBlock({ type: tag, start: 1, items, text });
    } else if (tag === 'blockquote') {
      const text = collapse($(el).text());
      if (!text) return;
      if (paragraphs.length < MAX_PARAGRAPHS) paragraphs.push({ headingRef: currentHeading || title, text });
      pushBlock({ type: 'blockquote', text, runs: [{ kind: 'text', text }] });
    } else if (tag === 'pre') {
      const text = $(el).text().replace(/^\n+|\n+$/g, '');
      if (!text.trim()) return;
      pushBlock({ type: 'pre', language: '', text: text.slice(0, 20000) });
    } else if (tag === 'table') {
      if (tables.length >= MAX_TABLES) return;
      const caption = collapse($(el).find('caption').first().text());
      const headers = [];
      const rows = [];
      $(el).find('tr').each((rowIdx, tr) => {
        const ths = $(tr).children('th');
        const tds = $(tr).children('td');
        if (rowIdx === 0 && ths.length > 0 && tds.length === 0) {
          ths.each((__, th) => headers.push(collapse($(th).text())));
        } else {
          const r = [];
          $(tr).children('th, td').each((__, cell) => r.push(collapse($(cell).text())));
          if (r.some(Boolean)) rows.push(r);
        }
      });
      if (!headers.length && !rows.length) return;
      tables.push({ caption, headers, rows: rows.slice(0, 100) });
      pushBlock({
        type: 'table',
        caption,
        headers: headers.map(h => ({ text: h, runs: [{ kind: 'text', text: h }] })),
        rows: rows.slice(0, 100).map(r => r.map(c => ({ text: c, runs: [{ kind: 'text', text: c }] }))),
        text: [caption, headers.join(' | '), ...rows.slice(0, 20).map(r => r.join(' | '))].filter(Boolean).join('\n'),
      });
    } else if (tag === 'img') {
      if (images.length >= MAX_IMAGES) return;
      const rawSrc = $(el).attr('data-src') || $(el).attr('src');
      const resolvedSrc = canonicalizeUrl(rawSrc, finalUrl);
      if (!resolvedSrc || seenImages.has(resolvedSrc)) return;
      const w = Number.parseInt($(el).attr('width'), 10);
      const h = Number.parseInt($(el).attr('height'), 10);
      if (Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w <= 40 && h <= 40) return;
      seenImages.add(resolvedSrc);
      const alt = collapse($(el).attr('alt'));
      const figCap = collapse($(el).closest('figure').find('figcaption').first().text()) || alt;
      images.push({ src: resolvedSrc, alt, caption: figCap });
      pushBlock({ type: 'image', src: resolvedSrc, alt, caption: figCap, text: figCap || alt || resolvedSrc });
    }
  });

  const plainText = [title, description, ...blocks.map(b => b.text).filter(Boolean)].filter(Boolean).join('\n\n');
  const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;

  const lower = html.toLowerCase();
  const hasChallenge = /(?:checking your browser|cf-browser-verification|just a moment|enable javascript and cookies|attention required!\s*\|\s*cloudflare|g-recaptcha|hcaptcha)/i.test(lower);
  const hasEmptySpa = /<(?:div|main)\b[^>]*(?:id=["'](?:root|app|__next)["'])[^>]*>\s*<\/(?:div|main)>/i.test(html);
  const bodyBlockCount = blocks.filter(b => b.type !== 'image').length;

  let extractionStatus = 'extracted';
  let extractionNote = '';
  if (hasChallenge && bodyBlockCount <= 2) {
    extractionStatus = 'blocked';
    extractionNote = 'Remote website returned an anti-bot/CAPTCHA security verification page rather than public article content.';
  } else if (hasEmptySpa && bodyBlockCount === 0) {
    extractionStatus = 'limited';
    extractionNote = 'Remote page returned a client-side JavaScript SPA shell without server-rendered prose.';
  }

  return {
    documentType: 'html',
    title,
    description,
    author,
    publishedAt,
    siteName,
    language,
    headings,
    paragraphs,
    blocks,
    links: fullLinks,
    tables,
    images,
    extractedRecords: ldProducts,
    plainText: plainText.slice(0, 512 * 1024),
    wordCount,
    pageCount: null,
    csvHeaders: [],
    csvRowCount: null,
    extractionStatus,
    extractionNote,
  };
};

export const extractPdfDocument = async (pdfBuffer, finalUrl) => {
  const buf = Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer);
  if (buf.length < 8 || buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
    return {
      documentType: 'pdf',
      title: finalUrl.split('/').pop() || 'PDF Document',
      description: '',
      author: null,
      publishedAt: null,
      siteName: new URL(finalUrl).hostname,
      language: null,
      headings: [],
      paragraphs: [],
      blocks: [],
      links: [],
      tables: [],
      images: [],
      extractedRecords: [],
      plainText: '',
      wordCount: 0,
      pageCount: 0,
      csvHeaders: [],
      csvRowCount: null,
      extractionStatus: 'failed',
      extractionNote: 'Payload does not contain a valid PDF header.',
    };
  }

  const parsed = await extractText(new Uint8Array(buf), { mergePages: false });
  const meta = await getMeta(new Uint8Array(buf)).catch(() => ({ info: {} }));
  const pageTexts = Array.isArray(parsed?.text) ? parsed.text : [String(parsed?.text || '')];
  const totalPages = parsed?.totalPages || pageTexts.length || 0;

  const info = meta?.info || {};
  const title = collapse(info.Title) || decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || 'PDF Document');
  const author = collapse(info.Author) || null;
  const publishedAt = collapse(info.CreationDate || info.ModDate) || null;
  const siteName = new URL(finalUrl).hostname;

  const headings = [];
  const paragraphs = [];
  const blocks = [];
  const discoveredUrlMap = new Map();

  pageTexts.forEach((rawPage, idx) => {
    const pageNum = idx + 1;
    const headingText = `Page ${pageNum}`;
    const anchorId = `pdf-page-${pageNum}`;
    headings.push({ level: 'h2', text: headingText, anchorId });
    blocks.push({ id: `pdf-h-${pageNum}`, type: 'h2', anchorId, text: headingText, runs: [{ kind: 'text', text: headingText }] });

    const pageChunks = String(rawPage || '')
      .split(/\n{2,}/)
      .map(s => collapse(s))
      .filter(Boolean);

    for (const chunk of pageChunks) {
      if (paragraphs.length < MAX_PARAGRAPHS) {
        paragraphs.push({ headingRef: headingText, text: chunk });
      }
      blocks.push({ id: `pdf-p-${pageNum}-${blocks.length}`, type: 'p', text: chunk, runs: [{ kind: 'text', text: chunk }] });
      const urls = chunk.match(/https?:\/\/[^\s)>"']+/gi) || [];
      for (const rawU of urls) {
        const canon = canonicalizeUrl(rawU);
        if (canon && !discoveredUrlMap.has(canon) && discoveredUrlMap.size < MAX_EXTRACTED_LINKS) {
          discoveredUrlMap.set(canon, { url: canon, canonicalUrl: canon, label: canon, category: 'external' });
        }
      }
    }
  });

  const plainText = pageTexts.map((t, i) => `Page ${i + 1}\n${String(t || '').trim()}`).join('\n\n').trim();
  const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;

  return {
    documentType: 'pdf',
    title,
    description: collapse(info.Subject) || '',
    author,
    publishedAt,
    siteName,
    language: null,
    headings,
    paragraphs,
    blocks,
    links: [...discoveredUrlMap.values()],
    tables: [],
    images: [],
    extractedRecords: [],
    plainText: plainText.slice(0, 512 * 1024),
    wordCount,
    pageCount: totalPages,
    csvHeaders: [],
    csvRowCount: null,
    extractionStatus: wordCount > 0 ? 'extracted' : 'limited',
    extractionNote: wordCount > 0
      ? `Extracted ${totalPages} page(s) of selectable PDF text.`
      : `PDF has ${totalPages} page(s) with no extractable text layer (likely scanned images; OCR is not configured).`,
  };
};

export const extractCollectedDocument = async ({
  rawBuffer,
  rawText,
  contentType = 'text/plain',
  finalUrl,
  domain,
  allowedDomains = [],
  excludedPatterns = [],
  allowExternalLinks = false,
}) => {
  const docType = detectDocumentType(contentType, finalUrl);
  const bytes = rawBuffer != null
    ? (Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer))
    : Buffer.from(String(rawText || ''), 'utf8');
  const contentSha256 = crypto.createHash('sha256').update(bytes).digest('hex');

  if (docType === 'pdf') {
    const pdfRes = await extractPdfDocument(bytes, finalUrl);
    return { ...pdfRes, contentSha256, responseSizeBytes: bytes.length };
  }

  const text = rawText != null ? String(rawText) : bytes.toString('utf8');
  const siteName = new URL(finalUrl).hostname;

  if (docType === 'html') {
    const htmlRes = extractHtmlDocument(text, finalUrl, {
      seedDomain: domain || siteName,
      allowedDomains,
      excludedPatterns,
    });
    const filteredLinks = allowExternalLinks
      ? htmlRes.links
      : htmlRes.links.filter(l => isDomainAllowed(l.url, allowedDomains, domain || siteName));
    return { ...htmlRes, links: filteredLinks, contentSha256, responseSizeBytes: bytes.length };
  }

  if (docType === 'csv') {
    const parsed = parseCsvText(text);
    const title = decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || 'CSV Dataset');
    const summaryText = `CSV dataset with ${parsed.headers.length} columns (${parsed.headers.join(', ')}) and ${parsed.totalRows} data row(s).`;
    const records = parsed.rows.slice(0, 100).map(r => Object.fromEntries(parsed.headers.map((h, i) => [h || `col_${i + 1}`, r[i] ?? ''])));
    return {
      documentType: 'csv',
      title,
      description: summaryText,
      author: null,
      publishedAt: null,
      siteName,
      language: null,
      headings: [{ level: 'h2', text: 'CSV Table Preview', anchorId: 'csv-table' }],
      paragraphs: [{ headingRef: 'CSV Table Preview', text: summaryText }],
      blocks: [
        { id: 'b-1', type: 'p', text: summaryText, runs: [{ kind: 'text', text: summaryText }] },
        {
          id: 'b-2',
          type: 'table',
          caption: title,
          headers: parsed.headers.map(h => ({ text: h, runs: [{ kind: 'text', text: h }] })),
          rows: parsed.rows.slice(0, 100).map(r => r.map(c => ({ text: c, runs: [{ kind: 'text', text: c }] }))),
          text: [parsed.headers.join(' | '), ...parsed.rows.slice(0, 20).map(r => r.join(' | '))].join('\n'),
        },
      ],
      links: [],
      tables: [{ caption: title, headers: parsed.headers, rows: parsed.rows }],
      images: [],
      extractedRecords: records,
      plainText: text.slice(0, 256 * 1024),
      wordCount: summaryText.split(/\s+/).length + parsed.totalRows * parsed.headers.length,
      pageCount: null,
      csvHeaders: parsed.headers,
      csvRowCount: parsed.totalRows,
      extractionStatus: 'extracted',
      extractionNote: parsed.totalRows > MAX_CSV_PREVIEW_ROWS ? `Showing first ${MAX_CSV_PREVIEW_ROWS} of ${parsed.totalRows} CSV rows.` : '',
      contentSha256,
      responseSizeBytes: bytes.length,
    };
  }

  if (docType === 'json') {
    const parsedJson = JSON.parse(text);
    const items = Array.isArray(parsedJson)
      ? parsedJson
      : (Array.isArray(parsedJson?.products) ? parsedJson.products : (Array.isArray(parsedJson?.items) ? parsedJson.items : (parsedJson && typeof parsedJson === 'object' ? [parsedJson] : [])));
    const firstObj = items[0] && typeof items[0] === 'object' ? items[0] : null;
    const headers = firstObj ? Object.keys(firstObj).filter(k => !['__proto__', 'constructor', 'prototype'].includes(k)).slice(0, 12) : [];
    const rows = headers.length ? items.slice(0, 100).map(obj => headers.map(h => {
      const v = obj?.[h];
      return v == null ? '' : (typeof v === 'object' ? JSON.stringify(v).slice(0, 120) : String(v).slice(0, 160));
    })) : [];
    const pretty = JSON.stringify(parsedJson, null, 2).slice(0, 256 * 1024);
    const title = parsedJson?.title || parsedJson?.name || decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || 'JSON Resource');
    return {
      documentType: 'json',
      title: String(title).slice(0, 300),
      description: `Structured JSON response (${items.length} record${items.length === 1 ? '' : 's'}).`,
      author: null,
      publishedAt: null,
      siteName,
      language: null,
      headings: headers.length ? [{ level: 'h2', text: 'Structured Records', anchorId: 'json-records' }] : [],
      paragraphs: [{ headingRef: String(title), text: pretty.slice(0, 4000) }],
      blocks: [
        ...(headers.length ? [{
          id: 'b-1',
          type: 'table',
          caption: 'JSON Records',
          headers: headers.map(h => ({ text: h, runs: [{ kind: 'text', text: h }] })),
          rows: rows.map(r => r.map(c => ({ text: c, runs: [{ kind: 'text', text: c }] }))),
          text: headers.join(' | '),
        }] : []),
        { id: 'b-2', type: 'pre', language: 'json', text: pretty },
      ],
      links: [],
      tables: headers.length ? [{ caption: 'JSON Records', headers, rows }] : [],
      images: [],
      extractedRecords: items.slice(0, 100),
      plainText: pretty,
      wordCount: pretty.split(/\s+/).filter(Boolean).length,
      pageCount: null,
      csvHeaders: [],
      csvRowCount: null,
      extractionStatus: 'extracted',
      extractionNote: '',
      contentSha256,
      responseSizeBytes: bytes.length,
    };
  }

  // Markdown & Plain text
  const lines = text.split(/\r?\n/);
  const headings = [];
  const paragraphs = [];
  const blocks = [];
  const mdLinks = new Map();
  let curH = '';
  let paraBuf = [];

  const flushPara = () => {
    const pText = collapse(paraBuf.join(' '));
    paraBuf = [];
    if (!pText) return;
    if (paragraphs.length < MAX_PARAGRAPHS) paragraphs.push({ headingRef: curH || siteName, text: pText });
    blocks.push({ id: `b-${blocks.length + 1}`, type: 'p', text: pText, runs: [{ kind: 'text', text: pText }] });
  };

  for (const line of lines) {
    const hMatch = docType === 'markdown' ? /^(#{1,4})\s+(.+)$/.exec(line.trim()) : null;
    if (hMatch) {
      flushPara();
      const level = `h${hMatch[1].length}`;
      const hText = collapse(hMatch[2]);
      const anchorId = `sec-${headings.length + 1}-${slugify(hText)}`;
      curH = hText;
      headings.push({ level, text: hText, anchorId });
      blocks.push({ id: `b-${blocks.length + 1}`, type: level, anchorId, text: hText, runs: [{ kind: 'text', text: hText }] });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      continue;
    }
    if (docType === 'markdown') {
      const linkMatches = line.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi);
      for (const m of linkMatches) {
        const canon = canonicalizeUrl(m[2], finalUrl);
        if (canon && !mdLinks.has(canon) && mdLinks.size < MAX_EXTRACTED_LINKS) {
          mdLinks.set(canon, { url: canon, canonicalUrl: canon, label: collapse(m[1]) || canon, category: 'external' });
        }
      }
    }
    paraBuf.push(line);
  }
  flushPara();

  const title = headings[0]?.text || decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || siteName);
  const plainText = text.slice(0, 512 * 1024);
  return {
    documentType: docType,
    title: title.slice(0, 300),
    description: paragraphs[0]?.text?.slice(0, 400) || '',
    author: null,
    publishedAt: null,
    siteName,
    language: null,
    headings,
    paragraphs,
    blocks,
    links: [...mdLinks.values()],
    tables: [],
    images: [],
    extractedRecords: [],
    plainText,
    wordCount: plainText ? plainText.split(/\s+/).filter(Boolean).length : 0,
    pageCount: null,
    csvHeaders: [],
    csvRowCount: null,
    extractionStatus: 'extracted',
    extractionNote: '',
    contentSha256,
    responseSizeBytes: bytes.length,
  };
};

const OBJECTIVE_PRIORITY_TERMS = [
  { re: /\b(?:price|pricing|plan|plans|tier|quote|cost|fee|tariff|rate|shop|store|product|catalog|catalogue|buy)\b/i, weight: 28, tag: 'pricing_or_product', purpose: 'pricing' },
  { re: /\b(?:about|company|team|leadership|profile|overview|who-we-are|mission|investor)\b/i, weight: 22, tag: 'company_info', purpose: 'company' },
  { re: /\b(?:spec|specs|specification|feature|features|datasheet|compare|comparison|benchmark)\b/i, weight: 24, tag: 'specs_or_features', purpose: 'product' },
  { re: /\b(?:docs|documentation|api|guide|guides|reference|manual|sdk|faq|help|support|tutorial)\b/i, weight: 24, tag: 'documentation', purpose: 'documentation' },
  { re: /\b(?:blog|article|articles|news|post|posts|release|releases|changelog|announcement|update|updates|upgrade)\b/i, weight: 22, tag: 'article_or_release', purpose: 'article' },
  { re: /\b(?:contact|address|location|office|support|sales|email|phone)\b/i, weight: 18, tag: 'contact', purpose: 'contact' },
  { re: /\b(?:policy|privacy|terms|warranty|return|shipping|delivery|refund|sla)\b/i, weight: 12, tag: 'policies', purpose: 'company' },
];

const NOISE_LINK_RE = /(?:login|signin|sign-in|signup|register|cart|checkout|wishlist|share=|utm_|javascript:|mailto:|tel:|cookie|privacy-policy|terms-of-service|#|facebook\.com\/sharer|twitter\.com\/intent)/i;

export const inferObjectiveType = ({
  objective = '',
  projectCategory = 'general',
  objectiveType = null,
  finalUrl = '',
  title = '',
  extractedRecords = [],
} = {}) => {
  if (objectiveType && objectiveType !== 'general' && objectiveType !== 'custom') return objectiveType;
  if (projectCategory === 'market_pricing') return 'ecommerce';
  const hay = `${objective} ${finalUrl} ${title}`.toLowerCase();
  if (/\b(?:price|pricing|product|buy|shop|store|sku|catalog|ecommerce|seller|compare prices)\b/i.test(hay) ||
      (extractedRecords || []).some(r => r?.price != null)) {
    return 'ecommerce';
  }
  if (/\/(?:blog|news|articles?|releases?)\b/i.test(finalUrl || '') || /\b(?:blog|article|news|release|changelog|announcement|post)\b/i.test(hay)) {
    return 'news_article';
  }
  if (/\/(?:docs|api|guide|reference)\b/i.test(finalUrl || '') || /\b(?:docs|documentation|api|sdk|reference|tutorial|manual|guide)\b/i.test(hay)) {
    return 'documentation';
  }
  if (/\b(?:company|about|leadership|team|contact|vendor|overview|mission)\b/i.test(hay)) {
    return 'company';
  }
  return objectiveType || 'custom';
};

/**
 * Scores and sorts discovered links so bounded crawling inspects pages matching the
 * customer objective before low-value chrome/pagination links.
 */
export const prioritizeLinksForObjective = (links = [], objective = '', projectCategory = 'general', objectiveType = null) => {
  if (!Array.isArray(links) || links.length === 0) return [];
  const objWords = collapse(objective)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(w => w.length >= 3);

  const resolvedType = inferObjectiveType({ objective, projectCategory, objectiveType });

  return [...links]
    .map((link, index) => {
      const hay = `${link?.url || ''} ${link?.label || ''}`.toLowerCase();
      let score = 0;
      const matchedReasons = [];
      let linkPurpose = link?.category && link.category !== 'internal' ? link.category : 'page';

      for (const word of objWords) {
        if (hay.includes(word)) {
          score += 18;
          if (matchedReasons.length < 3) matchedReasons.push(`Matches "${word}"`);
        }
      }
      for (const rule of OBJECTIVE_PRIORITY_TERMS) {
        if (rule.re.test(hay)) {
          score += rule.weight;
          matchedReasons.push(rule.tag);
          if (linkPurpose === 'page') linkPurpose = rule.purpose;
        }
      }
      if (projectCategory === 'market_pricing' || resolvedType === 'ecommerce') {
        if (/price|pricing|product|shop|buy|discount|sale/i.test(hay)) score += 20;
      }
      if (resolvedType === 'documentation' || link?.category === 'docs') {
        if (/docs|guide|api|reference|manual|tutorial/i.test(hay)) score += 20;
      }
      if (resolvedType === 'news_article' || link?.category === 'article') {
        if (/blog|article|news|release|changelog|post|\b20\d{2}\b/i.test(hay)) score += 20;
      }
      if (projectCategory === 'competitor_intelligence' || resolvedType === 'company') {
        if (/about|pricing|product|compare|feature|contact/i.test(hay)) score += 16;
      }
      if (projectCategory === 'security_audit' && /security|trust|privacy|compliance|status|terms/i.test(hay)) score += 18;
      if (['product', 'docs', 'article', 'pdf'].includes(link?.category)) score += 10;
      if (link?.fromSitemap) {
        score += 6;
        matchedReasons.push('sitemap_entry');
      }
      if (NOISE_LINK_RE.test(hay)) score -= 45;
      if (link?.category === 'external') score -= 12;

      return {
        link,
        score,
        index,
        linkPurpose,
        relevanceReason: matchedReasons.length > 0
          ? matchedReasons.slice(0, 3).join(' · ')
          : (score < 0 ? 'Low-priority navigation/chrome link' : 'Internal discovered page'),
        matchedReasons,
      };
    })
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .map(entry => ({
      ...entry.link,
      relevanceScore: entry.score,
      linkPurpose: entry.linkPurpose,
      relevanceReason: entry.relevanceReason,
      relevanceReasons: [...new Set(entry.matchedReasons)].slice(0, 4),
    }));
};

/**
 * Deterministically extracts business entities, products/services, pricing mentions,
 * contact details, specifications, and prioritized research links from an extracted page.
 */
export const extractObjectiveIntelligence = ({
  html = '',
  plainText = '',
  title = '',
  description = '',
  siteName = '',
  headings = [],
  paragraphs = [],
  tables = [],
  links = [],
  extractedRecords = [],
  finalUrl = '',
  objective = '',
} = {}) => {
  const host = (() => {
    try { return new URL(String(finalUrl || '')).hostname.replace(/^www\./i, ''); } catch { return siteName || ''; }
  })();

  const organizationNames = [];
  const pushOrg = (val) => {
    const clean = collapse(val).slice(0, 120);
    if (clean && clean.length >= 2 && !organizationNames.some(o => o.toLowerCase() === clean.toLowerCase())) {
      organizationNames.push(clean);
    }
  };
  if (siteName && siteName.toLowerCase() !== host.toLowerCase()) pushOrg(siteName);

  const $ = html ? cheerio.load(String(html)) : null;
  if ($) {
    for (const item of extractJsonLdData($)) {
      const t = String(item['@type'] || '').toLowerCase();
      if ((t.includes('organization') || t.includes('localbusiness') || t.includes('brand') || t.includes('corporation')) && item.name) {
        pushOrg(item.name);
      }
      if (item.publisher?.name) pushOrg(item.publisher.name);
      if (item.brand?.name || (typeof item.brand === 'string' && item.brand)) pushOrg(item.brand?.name || item.brand);
    }
  }
  const copyrightMatch = String(plainText || '').match(/(?:©|\(c\)|copyright)\s*(?:\d{4}(?:\s*[-–]\s*\d{4})?\s+)?([A-Z][A-Za-z0-9&.,' -]{2,60})/i);
  if (copyrightMatch?.[1]) pushOrg(copyrightMatch[1].replace(/\bAll Rights Reserved.*$/i, ''));
  if (!organizationNames.length && host) pushOrg(host.split('.')[0].replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()));

  const bodyText = String(plainText || ($ ? collapse($('body').text()) : ''));
  const emailMatches = [...new Set((bodyText.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g) || []).slice(0, 8))];
  if ($) {
    $('a[href^="mailto:"]').each((_, el) => {
      const addr = collapse($(el).attr('href')).replace(/^mailto:/i, '').split('?')[0].trim();
      if (addr && addr.includes('@') && !emailMatches.includes(addr) && emailMatches.length < 8) emailMatches.push(addr);
    });
  }
  const phoneMatches = [...new Set((bodyText.match(/(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{3,4}\b/g) || [])
    .map(p => collapse(p))
    .filter(p => p.replace(/\D/g, '').length >= 7 && p.replace(/\D/g, '').length <= 15)
    .slice(0, 6))];

  const publishedPricing = [];
  const priceLineRx = /(?:^|\s)((?:PKR|Rs\.?|USD|\$|EUR|€|GBP|£)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?|[0-9][0-9,]*(?:\.[0-9]{1,2})?\s*(?:PKR|Rs\.?|USD|EUR|GBP))(?=\s|$|\/|,|\.)/gi;
  for (const rec of (extractedRecords || [])) {
    if (rec?.price != null) {
      publishedPricing.push({
        item: collapse(rec.name || rec.title || rec.Model || 'Listed item'),
        priceText: `${rec.currency ? `${rec.currency} ` : ''}${rec.price}`,
        availability: rec.availability || null,
        sourceUrl: rec.url || finalUrl || null,
      });
    }
  }
  for (const line of bodyText.split(/(?:\r?\n|(?<=[.!?])\s+)/)) {
    if (publishedPricing.length >= 25) break;
    const trimmed = collapse(line);
    if (!trimmed || trimmed.length > 220) continue;
    const m = trimmed.match(priceLineRx);
    if (m && m[0]) {
      publishedPricing.push({
        item: trimmed.slice(0, 120),
        priceText: collapse(m[0]),
        availability: null,
        sourceUrl: finalUrl || null,
      });
    }
  }

  const specifications = [];
  for (const tbl of (tables || []).slice(0, 6)) {
    const headers = Array.isArray(tbl.headers) ? tbl.headers : [];
    for (const row of (tbl.rows || []).slice(0, 20)) {
      if (Array.isArray(row) && row.length >= 2 && row[0] && row[1]) {
        specifications.push({
          key: collapse(row[0]).slice(0, 80),
          value: collapse(row.slice(1).join(' | ')).slice(0, 180),
          section: collapse(tbl.caption || headers.join(' / ') || 'Table').slice(0, 80),
        });
      }
    }
  }

  const productsAndServices = [
    ...(extractedRecords || []).slice(0, 20).map(r => ({
      name: collapse(r.name || r.title || r.Model || 'Item'),
      price: r.price != null ? `${r.currency ? `${r.currency} ` : ''}${r.price}` : null,
      availability: r.availability || null,
      source: r.source || 'structured_record',
      url: r.url || finalUrl || null,
    })),
    ...(headings || [])
      .filter(h => /\b(?:product|service|solution|plan|pricing|feature|module|platform)\b/i.test(h.text || ''))
      .slice(0, 10)
      .map(h => ({ name: collapse(h.text), price: null, availability: null, source: 'heading', url: finalUrl || null })),
  ];

  const objectiveType = inferObjectiveType({
    objective,
    finalUrl,
    title,
    extractedRecords,
  });

  const prioritizedLinks = prioritizeLinksForObjective(links, objective, 'general', objectiveType).slice(0, 25);

  const missingInformation = [];
  if (!description) missingInformation.push('No explicit meta or executive page description found.');
  if (objectiveType === 'ecommerce' && !publishedPricing.length) {
    missingInformation.push('No published prices or currency figures detected on this product/pricing page.');
  }
  if (objectiveType === 'company' && !emailMatches.length && !phoneMatches.length) {
    missingInformation.push('No public business email or telephone number detected on this company page.');
  }
  if (objectiveType === 'documentation' && !(headings || []).length) {
    missingInformation.push('No structured technical section headings were detected on this documentation page.');
  }
  if (objectiveType === 'news_article' && !(paragraphs || []).length && !bodyText.trim() && !(headings || []).length) {
    missingInformation.push('Minimal article prose content extracted from this page.');
  }

  return {
    objectiveType,
    organizationNames,
    businessDescriptions: [description, ...(headings || []).slice(0, 3).map(h => h.text)].filter(Boolean).slice(0, 4),
    productsAndServices: productsAndServices.slice(0, 25),
    publishedPricing: publishedPricing.slice(0, 25),
    contactInfo: {
      emails: emailMatches,
      phones: phoneMatches,
      socialLinks: prioritizedLinks.filter(l => /(?:linkedin|twitter|x\.com|facebook|instagram|github|youtube)\.com/i.test(l.url || '')).slice(0, 8),
    },
    specifications: specifications.slice(0, 30),
    prioritizedLinks,
    missingInformation,
  };
};
