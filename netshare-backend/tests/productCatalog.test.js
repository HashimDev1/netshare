import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as cheerio from 'cheerio';
import mongoose from 'mongoose';
import { createTestShop } from '../dev-fixtures/test-shop/app.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceProject from '../models/EcommerceProject.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import { listSitePages, monitorCatalogProducts, scanCatalogs } from '../services/catalogScanService.js';
import { getEcommerceMonitor, listEcommerceMonitors } from '../services/ecommerceMonitorService.js';
import { previewLink } from '../services/linkPreviewService.js';
import { findVisibleStock, readShownVariant } from '../services/ecommercePageParsing.js';
import { readCatalogPage, readShopifyFeed } from '../services/productCatalogService.js';
import { isSameProductName } from '../services/productNameService.js';

vi.mock('../config/env.js', async (importOriginal) => {
  const config = (await importOriginal()).default;
  return { default: { ...config, ecommerceMonitorEnabled: true, publicDataFetchEnabled: true } };
});

describe('product names', () => {
  it.each([
    ['Anker Soundcore R50i NC Earbuds, Black', 'Soundcore R50i NC by Anker Wireless Earbuds'],
    ['Anker Soundcore P40i Noise Cancelling Earbuds', 'Anker Soundcore P40i ANC Earbuds'],
    ['Samsung Galaxy Buds 3 Pro', 'Samsung Galaxy Buds 3 Pro (White)'],
    ['Xiaomi Redmi Buds 6 Active', 'Redmi Buds 6 Active by Xiaomi'],
    ['Apple AirPods Pro 2 USB-C', 'Apple AirPods Pro 2 (USB-C)'],
  ])('%s = %s', (a, b) => { expect(isSameProductName(a, b)).toBe(true); expect(isSameProductName(b, a)).toBe(true); });
  it.each([
    ['Anker Soundcore R50i True Wireless Earbuds', 'Anker Soundcore R50i NC Earbuds'],
    ['Samsung Galaxy Buds 3', 'Samsung Galaxy Buds 3 Pro'],
    ['Apple AirPods 4', 'Apple AirPods 4 with Active Noise Cancellation'],
    ['Apple iPhone 16 128GB', 'Apple iPhone 16 256GB'],
    ['', ''],
  ])('%s is not %s', (a, b) => expect(isSameProductName(a, b)).toBe(false));
});

describe('category pages', () => {
  it('reads printed cards: the new price, not the old one, and the sold-out badge', () => {
    const { products, nextUrl } = readCatalogPage({ url: 'https://shop.example/earbuds', html: `<html><body><ul>
      ${[['a', 'Alpha One 100', '<del>Rs. 8,900</del> <ins>Rs. 7,990</ins>', ''], ['b', 'Beta Two 200', 'Rs. 5,200', '<span class="badge">Sold out</span>'], ['c', 'Gamma Three 300', 'Rs. 4,300', '']]
    .map(([slug, name, price, badge]) => `<li class="product"><a href="/product/${slug}"><h2>${name}</h2></a><span class="price">${price}</span>${badge}</li>`).join('')}
      </ul><a rel="next" href="/earbuds?page=2">Next</a></body></html>` });
    expect(products.map((p) => [p.name, Number(p.price), p.currency])).toEqual([['Alpha One 100', 7990, 'PKR'], ['Beta Two 200', 5200, 'PKR'], ['Gamma Three 300', 4300, 'PKR']]);
    expect(products[1].inStock).toBe(false);
    expect(nextUrl).toBe('https://shop.example/earbuds?page=2');
  });

  it('reads the product list that Shopify shops offer', () => {
    const json = JSON.stringify({ products: [{ title: 'Alpha One', handle: 'alpha-one', images: [], variants: [{ price: '7990.00', available: false }, { price: '8490.00', compare_at_price: '9990.00', available: true }] }] });
    const [product] = readShopifyFeed({ json, url: 'https://shop.example/collections/all', currency: 'PKR' });
    expect(product).toMatchObject({ name: 'Alpha One', currency: 'PKR', inStock: true, price: '8490', oldPrice: '9990' });
    expect(product.url).toContain('/products/alpha-one');
    expect(readShopifyFeed({ json: '<html>', url: 'https://shop.example' })).toEqual([]);
  });
});

describe('product pages', () => {
  it('uses the variant that the page shows, not the cheapest one', () => {
    const html = `<script>var meta = {"product":{"id":1,"variants":[{"id":11,"price":749000,"name":"Alpha - White"},{"id":12,"price":799000,"name":"Alpha - Black"}]},"page":{"pageType":"product"}};\nfor (var attr in meta) {}</script><form action="/cart/add"><input name="id" value="12"></form>`;
    expect(readShownVariant(html, 'https://shop.example/products/alpha?variant=12')?.price).toBe('7990.00');
    expect(readShownVariant('<p>No shop software</p>')).toBeNull();
  });
  it('reads the stock from the buy button when nothing else says it', () => {
    const stock = (button) => findVisibleStock(cheerio.load(`<main><h1>Alpha</h1><form action="/cart/add">${button}</form></main>`));
    expect(JSON.stringify(stock('<button type="submit" name="add" disabled>Sold out</button>'))).toMatch(/false|sold/i);
    expect(JSON.stringify(stock('<button type="submit" name="add">Add to cart</button>'))).toMatch(/true|add to cart|in stock/i);
  });
});

describe('importing a category', () => {
  const clientId = new mongoose.Types.ObjectId();
  let server; let base; let before;
  const wipe = () => Promise.all([EcommerceMonitor.deleteMany({ clientId }), EcommerceProject.deleteMany({ clientId }), Wallet.deleteMany({ userId: clientId }), User.deleteMany({ _id: clientId })]);
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    server = await new Promise((resolve) => { const started = createTestShop().listen(0, '127.0.0.1', () => resolve(started)); });
    const host = `127.0.0.1:${server.address().port}`;
    base = `http://${host}`;
    before = process.env.CLOUD_FETCH_DEV_ALLOW_HOSTS;
    process.env.CLOUD_FETCH_DEV_ALLOW_HOSTS = host;
  });
  beforeEach(async () => { 
    await wipe();
    await User.create({ _id: clientId, name: 'Catalog', email: `catalog_${clientId}@test.io`, password: 'fixture', role: 'platform_client', status: 'active', isVerified: true });
    await Wallet.create({ userId: clientId, balance: 5000 });
  });
  afterAll(async () => {
    if (before === undefined) delete process.env.CLOUD_FETCH_DEV_ALLOW_HOSTS; else process.env.CLOUD_FETCH_DEV_ALLOW_HOSTS = before;
    server.close(); await wipe(); await mongoose.disconnect();
  });
  const scan = (urls) => scanCatalogs({ clientId, urls, maxPages: 5 });

  it('follows the pages of two shops and puts the same product together', async () => {
    const { shops, products } = await scan([`${base}/store/north/earbuds`, `${base}/store/south/earbuds`]);
    expect(shops.map((shop) => [shop.name, shop.count, shop.pages])).toEqual([['North Audio', 13, 3], ['South Sound', 10, 2]]);
    expect(products).toHaveLength(16);
    const shared = products.find((product) => product.name.includes('R50i NC'));
    expect(shared.offers.map((offer) => [offer.shop, offer.priceMinorUnits, offer.inStock])).toEqual([[0, 799000, true], [1, 745000, true]]);
    expect(products.find((product) => product.name.includes('Liberty')).offers[0].inStock).toBe(false);
  });

  it('answers for the shops it can read when another one fails', async () => {
    const { shops, products } = await scan([`${base}/missing`, `${base}/store/south/earbuds`]);
    expect(shops[0].error).toContain('404');
    expect(products).toHaveLength(10);
    const none = await scan([`${base}/news`]);
    expect(none.shops[0].error).toContain('no products');
    await expect(scan([])).rejects.toMatchObject({ status: 400 });
  });

  it('keeps the picture of each product and the price before a reduction', async () => {
    const { products } = await scan([`${base}/store/north/earbuds`]);
    const reduced = products.find((product) => product.name.includes('R50i NC'));
    expect(reduced.imageUrl).toBe(`${base}/picture/soundcore-r50i-nc.svg`); // the late-loaded picture, not the placeholder
    expect(reduced.offers[0]).toMatchObject({ priceMinorUnits: 799000, oldPriceMinorUnits: 890000 });
    expect(products.filter((product) => product.offers[0].oldPriceMinorUnits != null)).toHaveLength(1);
  });

  it('keeps what the list said until the first check, apart from the checked price', async () => {
    const { products, scannedAt } = await scan([`${base}/store/north/earbuds`]);
    const { imageUrl, offers: [{ url, price, currency, inStock }] } = products[0];
    const start = async (requestKey, listing, seenAt) => {
      await EcommerceMonitor.deleteMany({ clientId });
      await monitorCatalogProducts({ clientId, requestKey, input: { items: [{ name: 'Alpha', url, listing }], seenAt, intervalMinutes: 1440, checks: 1 } });
      return (await listEcommerceMonitors({ clientId }))[0];
    };
    const monitor = await start('listing-one', { price, currency, inStock, imageUrl }, scannedAt);
    expect(monitor.listing).toMatchObject({ priceMinorUnits: 520000, currency: 'PKR', inStock: true, imageUrl });
    expect(monitor.currentPriceMinorUnits).toBeNull();
    expect((await start('listing-old', { price, currency }, '2020-01-01')).listing).toBeNull();
    expect((await start('listing-bad', { price: 'free', currency: 'PKR', imageUrl: 'javascript:alert(1)' }, scannedAt)).listing).toBeNull();
  });

  it('takes the page of one product too, next to a category of another shop', async () => {
    const { shops, products } = await scan([`${base}/store/north/product/soundcore-r50i-nc`, `${base}/store/south/earbuds`]);
    expect(shops[0]).toMatchObject({ name: 'North Audio', count: 1, more: false });
    expect(products[0].offers.map((offer) => offer.priceMinorUnits)).toEqual([799000, 745000]);
  });

  it('says what is behind a pasted link', async () => {
    const shop = await previewLink({ url: `${base}/store/north/earbuds` });
    expect(shop).toMatchObject({ kind: 'shop', site: '127.0.0.1', status: 200, title: 'Earbuds | North Audio', productCount: 6, moreProducts: true, certificate: null });
    expect(shop.answerMs).toBeGreaterThanOrEqual(0);
    const product = await previewLink({ url: `${base}/store/north/product/soundcore-r50i-nc` });
    expect(product).toMatchObject({ kind: 'product', products: [], product: { name: 'Anker Soundcore R50i NC Earbuds, Black', priceMinorUnits: 799000, currency: 'PKR', inStock: true, imageUrl: `${base}/picture/soundcore-r50i-nc.svg` } });
    expect(await previewLink({ url: `${base}/news` })).toMatchObject({ kind: 'page', title: 'Company news', product: null, productCount: 0 });
    const closed = await previewLink({ url: `${base}/missing` });
    expect(closed).toMatchObject({ kind: 'closed' });
    expect(closed.problem).toContain('404');
    await expect(previewLink({ url: '' })).rejects.toMatchObject({ status: 400 });
    await expect(previewLink({ url: 'http://10.0.0.1/' })).rejects.toMatchObject({ status: 400 });
  });

  it('starts one monitor per page once, and nothing when the credits do not cover all', async () => {
    const { products, creditsPerCheck } = await scan([`${base}/store/north/earbuds`]);
    const items = products.slice(0, 3).map((product) => ({ name: product.name, url: product.offers[0].url }));
    const input = { items, projectName: 'Earbuds', intervalMinutes: 1440, checks: 7 };
    await Wallet.updateOne({ userId: clientId }, { balance: creditsPerCheck * 7 * 3 - 1 });
    await expect(monitorCatalogProducts({ clientId, input, requestKey: 'import-one' })).rejects.toMatchObject({ status: 400 });
    expect(await EcommerceMonitor.countDocuments({ clientId })).toBe(0);
    await Wallet.updateOne({ userId: clientId }, { balance: 5000 });
    const result = await monitorCatalogProducts({ clientId, input, requestKey: 'import-one' });
    expect(result).toMatchObject({ alreadyWatched: 0, failed: [], reservedCredits: creditsPerCheck * 21 });
    expect(result.created).toHaveLength(3);
    expect(await monitorCatalogProducts({ clientId, input, requestKey: 'import-two' })).toMatchObject({ created: [], alreadyWatched: 3 });
    const again = await scan([`${base}/store/north/earbuds`]);
    expect(again.products.filter((product) => product.offers[0].watched)).toHaveLength(3);
  });

  it('compares the same product across projects and never ranks a sold-out shop first', async () => {
    const make = async (key, shop, slug, name) => (await monitorCatalogProducts({ clientId, requestKey: key, input: { items: [{ name, url: `${base}/store/${shop}/product/${slug}` }], projectName: shop, intervalMinutes: 1440, checks: 1 } })).created[0];
    const mine = await make('north-one', 'north', 'soundcore-r50i-nc', 'Anker Soundcore R50i NC Earbuds, Black');
    const other = await make('south-one', 'south', 'r50i-nc', 'Soundcore R50i NC by Anker Wireless Earbuds');
    const observed = (seller, price, stock) => ({ seller, currency: 'PKR', currencyPending: false, currencyFractionDigits: 2, currentPriceMinorUnits: price, stockAvailable: stock, lastObservedAt: new Date() });
    await EcommerceMonitor.updateOne({ _id: mine }, observed('North Audio', 799000, true));
    await EcommerceMonitor.updateOne({ _id: other }, { ...observed('South Sound', 745000, true), websiteDomain: 'south.example' });
    const listed = await listEcommerceMonitors({ clientId });
    expect(new Set(listed.map((monitor) => monitor.sharedProductName)).size).toBe(1);
    const place = async () => (await listEcommerceMonitors({ clientId })).find((monitor) => String(monitor._id) === mine).position;
    expect(await place()).toMatchObject({ rank: 2, total: 2, cheapestSeller: 'South Sound', gapMinorUnits: 54000 });
    expect((await getEcommerceMonitor({ monitorId: mine, clientId })).comparisons[0].listings).toHaveLength(2);
    await EcommerceMonitor.updateOne({ _id: other }, { stockAvailable: false });
    expect(await place()).toBeNull();
  });

  it('lists the pages of a website', async () => {
    const { pages } = await listSitePages({ url: base });
    expect(pages.map((page) => new URL(page.url).pathname)).toEqual(expect.arrayContaining(['/', '/pricing', '/news']));
  });
});
