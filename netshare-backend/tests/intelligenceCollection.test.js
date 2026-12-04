import { describe, expect, it } from 'vitest';
import PDFDocument from 'pdfkit';
import {
  isBlockedIPv6,
  isPrivateIPv4,
  validateTarget,
} from '../services/targetValidationService.js';
import {
  canonicalizeUrl,
  categorizeDiscoveredLink,
  isDomainAllowed,
  isUrlAllowedByRobots,
  matchesExcludedPattern,
  parseRobotsTxt,
  validatePublicCollectionUrl,
} from '../services/intelligenceUrlService.js';
import {
  extractCollectedDocument,
  parseCsvText,
} from '../services/intelligenceExtractionService.js';

const buildTestPdf = async (title, lines) => {
  const chunks = [];
  const doc = new PDFDocument();
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise(resolve => doc.on('end', resolve));
  doc.info.Title = title;
  doc.info.Author = 'NetShare QA';
  doc.fontSize(16).text(title);
  for (const line of lines) {
    doc.fontSize(11).text(line);
  }
  doc.end();
  await finished;
  return Buffer.concat(chunks);
};

describe('Phase B — SSRF Hardening, URL Canonicalization, Robots & Multi-Format Extraction', () => {
  it('blocks private/CGNAT/benchmark/multicast IPv4, IPv4-mapped IPv6 bypasses, and internal hosts while allowing public IPv6-mapped IPv4', async () => {
    expect(isPrivateIPv4('100.64.10.1')).toBe(true);
    expect(isPrivateIPv4('198.18.0.5')).toBe(true);
    expect(isPrivateIPv4('224.0.0.1')).toBe(true);
    expect(isPrivateIPv4('192.0.2.10')).toBe(true);
    expect(isPrivateIPv4('1.1.1.1')).toBe(false);

    expect(isBlockedIPv6('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIPv6('::ffff:7f00:0001')).toBe(true);
    expect(isBlockedIPv6('::ffff:172.16.0.1')).toBe(true);
    expect(isBlockedIPv6('::ffff:172.0.0.1')).toBe(false);
    expect(isBlockedIPv6('::ffff:100.64.0.1')).toBe(true);

    const localCheck = await validateTarget('https://secret.internal/admin');
    expect(localCheck.valid).toBe(false);

    const metaCheck = await validatePublicCollectionUrl('http://169.254.169.254/latest/meta-data/');
    expect(metaCheck.valid).toBe(false);

    const tokenCheck = await validatePublicCollectionUrl('https://example.com/search?api_key=secret123');
    expect(tokenCheck.valid).toBe(false);
  });

  it('canonicalizes URLs, strips tracking params, categorizes discovered links, and enforces exclusion patterns', () => {
    const a = canonicalizeUrl('HTTPS://Example.COM:443/products/phone-1/?utm_source=x&b=2&a=1#reviews');
    const b = canonicalizeUrl('/products/phone-1?a=1&b=2&fbclid=zzz', 'https://example.com/');
    expect(a).toBe('https://example.com/products/phone-1?a=1&b=2');
    expect(b).toBe(a);

    expect(categorizeDiscoveredLink('https://example.com/specs/datasheet.pdf', 'Download PDF', { seedDomain: 'example.com' })).toBe('pdf');
    expect(categorizeDiscoveredLink('https://example.com/products/galaxy-a55', 'Galaxy A55', { seedDomain: 'example.com' })).toBe('product');
    expect(categorizeDiscoveredLink('https://example.com/blog/2026/05/release', 'Release', { seedDomain: 'example.com' })).toBe('article');
    expect(categorizeDiscoveredLink('https://example.com/docs/api', 'Docs', { seedDomain: 'example.com' })).toBe('docs');
    expect(categorizeDiscoveredLink('https://other.org/news', 'External', { seedDomain: 'example.com' })).toBe('external');

    expect(isDomainAllowed('shop.example.com', ['example.com'], 'example.com')).toBe(true);
    expect(isDomainAllowed('evil.com', ['example.com'], 'example.com')).toBe(false);

    expect(matchesExcludedPattern('https://example.com/admin/settings', ['/admin/*', '*.zip'])).toBe('/admin/*');
    expect(matchesExcludedPattern('https://example.com/catalog', ['/admin/*'])).toBeNull();
  });

  it('evaluates robots.txt Allow/Disallow precedence and Crawl-delay directives', () => {
    const robots = [
      'User-agent: *',
      'Disallow: /private/',
      'Allow: /private/public-brief',
      'Crawl-delay: 2.5',
    ].join('\n');
    const policy = parseRobotsTxt(robots);
    expect(policy.crawlDelayMs).toBe(2500);
    expect(isUrlAllowedByRobots(policy, 'https://example.com/private/hidden')).toBe(false);
    expect(isUrlAllowedByRobots(policy, 'https://example.com/private/public-brief')).toBe(true);
    expect(isUrlAllowedByRobots(policy, 'https://example.com/articles/tech')).toBe(true);
  });

  it('extracts structured HTML, JSON, CSV, Markdown, and real binary PDF documents while preserving provenance separation', async () => {
    const html = `
      <!doctype html><html lang="en"><head>
        <title>Pakistan Smartphone Pricing</title>
        <meta name="author" content="Tech Desk" />
        <script type="application/ld+json">{"@type":"Product","name":"Phone X","offers":{"price":"89999","priceCurrency":"PKR"}}</script>
      </head><body>
        <nav><a href="/login">Login</a><a href="/products/phone-x">Phone X</a></nav>
        <main>
          <h1>Flagship Comparison</h1>
          <p>Official local retail listing verified today.</p>
          <table><tr><th>Model</th><th>Price</th></tr><tr><td>Phone X</td><td>PKR 89,999</td></tr></table>
        </main>
      </body></html>
    `;
    const htmlDoc = await extractCollectedDocument({
      rawText: html,
      contentType: 'text/html; charset=utf-8',
      finalUrl: 'https://store.example.com/compare',
      domain: 'store.example.com',
      allowedDomains: ['store.example.com'],
    });
    expect(htmlDoc.documentType).toBe('html');
    expect(htmlDoc.title).toBe('Pakistan Smartphone Pricing');
    expect(htmlDoc.author).toBe('Tech Desk');
    expect(htmlDoc.tables.length).toBe(1);
    expect(htmlDoc.tables[0].rows[0]).toEqual(['Phone X', 'PKR 89,999']);
    expect(htmlDoc.extractedRecords[0]?.price).toBe('89999');
    expect(htmlDoc.links.some(l => l.url === 'https://store.example.com/products/phone-x')).toBe(true);

    const csvParsed = parseCsvText('Model,Price,"Notes"\n"Galaxy A55",139999,"PTA approved, official"');
    expect(csvParsed.headers).toEqual(['Model', 'Price', 'Notes']);
    expect(csvParsed.rows[0]).toEqual(['Galaxy A55', '139999', 'PTA approved, official']);

    const csvDoc = await extractCollectedDocument({
      rawText: 'Model,Price\nPixel 8,145000',
      contentType: 'text/csv',
      finalUrl: 'https://store.example.com/prices.csv',
      domain: 'store.example.com',
    });
    expect(csvDoc.documentType).toBe('csv');
    expect(csvDoc.csvRowCount).toBe(1);
    expect(csvDoc.extractedRecords[0]).toEqual({ Model: 'Pixel 8', Price: '145000' });

    const pdfBytes = await buildTestPdf('Market Brief PDF', [
      'Redmi Note 13 priced at PKR 54,999.',
      'Reference catalog at https://store.example.com/catalog',
    ]);
    const pdfDoc = await extractCollectedDocument({
      rawBuffer: pdfBytes,
      contentType: 'application/pdf',
      finalUrl: 'https://store.example.com/brief.pdf',
      domain: 'store.example.com',
    });
    expect(pdfDoc.documentType).toBe('pdf');
    expect(pdfDoc.pageCount).toBe(1);
    expect(pdfDoc.title).toBe('Market Brief PDF');
    expect(pdfDoc.author).toBe('NetShare QA');
    expect(pdfDoc.plainText).toContain('PKR 54,999');
    expect(pdfDoc.links.some(l => l.url === 'https://store.example.com/catalog')).toBe(true);

    // Multi-article product grid inside <ol class="row"> must extract all cards cleanly (regression check)
    const catalogGridHtml = `
      <!doctype html><html><head><title>Book Store</title></head><body>
        <aside class="sidebar"><a href="/cat">Category</a></aside>
        <section>
          <h1>All products</h1>
          <ol class="row">
            <li><article class="product_pod">
              <h3><a href="catalogue/a-light_1/index.html" title="A Light in the Attic">A Light in the ...</a></h3>
              <p class="price_color">£51.77</p>
              <p class="instock availability">In stock</p>
            </article></li>
            <li><article class="product_pod">
              <h3><a href="catalogue/tipping_2/index.html" title="Tipping the Velvet">Tipping the Velvet</a></h3>
              <p class="price_color">£53.74</p>
            </article></li>
          </ol>
        </section>
      </body></html>
    `;
    const gridDoc = await extractCollectedDocument({
      rawText: catalogGridHtml,
      contentType: 'text/html',
      finalUrl: 'https://books.toscrape.com/',
      domain: 'books.toscrape.com',
    });
    expect(gridDoc.headings.some(h => h.text === 'A Light in the Attic')).toBe(true);
    expect(gridDoc.headings.some(h => h.text === 'Tipping the Velvet')).toBe(true);
    expect(gridDoc.plainText).toContain('£51.77');
    expect(gridDoc.extractedRecords.length).toBe(2);
    expect(gridDoc.extractedRecords[0].name).toBe('A Light in the Attic');
    expect(gridDoc.extractedRecords[0].price).toBe('£51.77');
  });
});
