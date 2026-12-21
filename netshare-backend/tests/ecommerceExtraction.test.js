import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractEcommerceProductFromResponse } from '../services/ecommerceMonitorService.js';
import { currencyFromPriceText, detectPageCurrency, loadPage, findMainHeading, parseStockText, siteCountry } from '../services/ecommercePageParsing.js';
import { describeListingMatch, normalizeIdentifiers } from '../services/ecommerceIdentityService.js';

const fixture = name => readFileSync(new URL(`./fixtures/ecommerce/${name}`, import.meta.url), 'utf8');
const read = (content, { url = 'https://shop.example.com/p/1', contentType = 'text/html', ...options } = {}) =>
  extractEcommerceProductFromResponse({
    publicFetch: { httpStatus: 200, contentType, content, finalUrl: url }, targetUrl: url, ...options,
  });

describe('product pages', () => {
  it('books.toscrape.com: heading title, GBP, price and stock quantity', () => {
    const url = 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html';
    const product = read(fixture('books-toscrape.html'), { url });
    expect(product).toMatchObject({
      ok: true, extractedTitle: 'A Light in the Attic', currency: 'GBP', detectedCurrency: 'GBP',
      priceMinorUnits: 5177, stockAvailable: true, stockQuantity: 22,
    });
    expect(product.productImageUrl).toMatch(/^https:\/\/books\.toscrape\.com\/media\//);
    // The site's own "UPC" contains letters, so it is not a barcode.
    expect(product.identifiers.upc).toBeNull();
  });

  it('microdata page: product name instead of the site title or section heading', () => {
    const product = read(fixture('webscraper-microdata.html'), { url: 'https://webscraper.io/test-sites/e-commerce/allinone/product/100' });
    expect(product).toMatchObject({
      ok: true, extractedTitle: 'Dell Latitude 5480', currency: 'USD', priceMinorUnits: 111014,
      stockAvailable: null, stockQuantity: null,
    });
    expect(product.productImageUrl).toContain('/items/');
  });

  it('JSON-LD page: structured name wins over og:title and the heading', () => {
    expect(read(fixture('json-ld-product.html'))).toMatchObject({
      ok: true, extractedTitle: 'Sony WH-1000XM5 Wireless Headphones', currency: 'PKR', priceMinorUnits: 8499900,
      stockAvailable: true, stockQuantity: 3, brand: 'Sony',
    });
  });

  it('Shopify-style page: og price and currency, sold out, site name removed', () => {
    expect(read(fixture('shopify-style.html'))).toMatchObject({
      ok: true, extractedTitle: 'Canvas Tote Bag', currency: 'EUR', priceMinorUnits: 129950,
      stockAvailable: false, stockQuantity: null,
    });
    const noMeta = fixture('shopify-style.html').replace(/<meta property="og:price[^>]*>/g, '');
    expect(read(noMeta)).toMatchObject({ currency: 'EUR', priceMinorUnits: 129950 });
  });

  it('never compares or converts another currency', () => {
    const product = read(fixture('books-toscrape.html'), { currency: 'USD' });
    expect(product).toMatchObject({ ok: false, failureCategory: 'currency_mismatch', currency: 'GBP' });
    expect(product.priceMinorUnits).toBeUndefined();
  });

  it('does not assume a currency when the page states none', () => {
    const product = read('<main><h1>Lamp</h1><span itemprop="price">25.00</span></main>');
    expect(product).toMatchObject({ ok: false, failureCategory: 'currency_not_detected', currency: null });
  });
});

describe('currency detection', () => {
  it.each([
    ['£51.77', null, 'GBP'], ['$10', null, 'USD'], ['C$10', null, 'CAD'], ['$10', 'au', 'AUD'], ['19,99 €', null, 'EUR'],
    ['Rs. 1,250', null, 'PKR'], ['Rs.1,250', 'in', 'INR'], ['₨500', null, 'PKR'], ['PKR 500', null, 'PKR'], ['₹ 999', null, 'INR'],
    ['AED 45', null, 'AED'], ['Dhs 45', null, 'AED'], ['SAR 45', null, 'SAR'], ['SR 45', null, 'SAR'], ['45.00', null, null],
  ])('%s (%s) -> %s', (text, country, expected) => {
    expect(currencyFromPriceText(text, country)).toBe(expected);
  });

  it('prefers structured data over the printed symbol, and only trusts a stated country', () => {
    expect(detectPageCurrency({ offerCurrency: 'cad', priceText: '$5' }).currency).toBe('CAD');
    expect(detectPageCurrency({ meta: { 'og:price:currency': 'EUR' }, priceText: '$5' }).source).toBe('meta:og:price:currency');
    expect(siteCountry({ url: 'https://shop.com.au/x' })).toBe('au');
    expect(siteCountry({ url: 'https://shop.io/x', lang: 'en-CA' })).toBe('ca');
    expect(siteCountry({ url: 'https://shop.com/x', lang: 'en' })).toBeNull();
  });
});

describe('stock texts', () => {
  it.each([
    ['In stock (22 available)', true, 22], ['Out of stock', false, null], ['Only 3 left', true, 3], ['0 available', false, 0],
    ['https://schema.org/InStock', true, null], ['http://schema.org/OutOfStock', false, null], ['SoldOut', false, null],
    ['LimitedAvailability', true, null], ['Currently unavailable', false, null], ['Ships from Lahore', null, null], ['', null, null],
  ])('%s', (text, available, quantity) => {
    expect(parseStockText(text)).toEqual({ available, quantity });
  });
});

describe('price formats', () => {
  const price = text => read(`<main><h1>Item</h1><p class="price">${text}</p></main>`);
  it.each([
    ['Rs.12,500', 1250000], ['₹1,25,000.50', 12500050], ['1 299,99 €', 129999], ['€1.299,99', 129999], ['$1,110.14', 111014],
  ])('%s', (text, minor) => { expect(price(text).priceMinorUnits).toBe(minor); });
});

describe('identity helpers', () => {
  it('ignores breadcrumb headings and invented barcodes', () => {
    expect(findMainHeading(loadPage('<header><h1>Shop</h1></header><main><h1>Real product</h1></main>'))).toBe('Real product');
    expect(normalizeIdentifiers({ explicit: { gtin: '4548736132566', isbn: '0-306-40615-2' } })).toMatchObject({ gtin: '4548736132566', isbn: '0306406152' });
  });

  it('never pairs a match that needs review with a percentage', () => {
    expect(describeListingMatch({ matchStatus: 'unconfirmed', confidence: 100 })).toMatchObject({ status: 'needs_review', confidence: null });
    expect(describeListingMatch({ matchStatus: 'probable', confidence: 76 })).toMatchObject({ status: 'likely', confidence: 76 });
    expect(describeListingMatch({ matchStatus: 'verified', confidence: 100, isReference: true })).toMatchObject({ status: 'confirmed', confidence: null });
    expect(describeListingMatch({ matchStatus: 'verified', confidence: 96, reviewedByClient: true }).confidence).toBeNull();
  });
});
