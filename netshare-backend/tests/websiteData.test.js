import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import CollectedDocument from '../models/CollectedDocument.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import ResearchProject from '../models/ResearchProject.js';
import Wallet from '../models/Wallet.js';
import { getWebsiteData, getWebsitePage, listWebsiteData, removeWebsiteData, startWebsiteData, stopWebsiteData, websiteDataCsv, websiteDataQuote } from '../services/websiteDataService.js';

const oid = () => new mongoose.Types.ObjectId();
const clientId = oid();
let project;
const item = (path, extra = {}) => CrawlFrontierItem.create({ projectId: project._id, clientId, url: `https://shop.example${path}`, canonicalUrl: `https://shop.example${path}`, domain: 'shop.example', depth: 1, status: 'collected', ...extra });
const document = (from, extra = {}) => CollectedDocument.create({ projectId: project._id, clientId, frontierItemId: from._id, sourceUrl: from.url, finalUrl: from.url, canonicalUrl: from.url, title: 'Page', documentType: 'html', domain: 'shop.example', wordCount: 12, executedAt: new Date(), ...extra });
const make = (extra = {}) => ResearchProject.create({ clientId, title: 'shop.example', objective: 'Read it', startUrl: 'https://www.shop.example/', seedDomain: 'www.shop.example', purpose: 'website_data', status: 'completed', maxPages: 25, crawlDepth: 3, maxCreditBudget: 500, targetRegion: 'Cloud', canonicalStartUrl: 'https://www.shop.example/', ...extra });
const wipe = () => Promise.all([ResearchProject, CrawlFrontierItem, CollectedDocument].map((model) => model.deleteMany({ clientId })).concat(Wallet.deleteMany({ userId: clientId })));
const mine = () => ({ id: String(project._id), clientId });

beforeAll(() => mongoose.connect(process.env.MONGO_URI));
beforeEach(async () => { await wipe(); project = await make(); });
afterAll(async () => { await wipe(); await mongoose.disconnect(); });

describe('website data', () => {
  it('shows pages, products and what was not opened, and hides technical files', async () => {
    await item('/robots.txt', { isRobotsFile: true });
    const start = await item('/', { depth: 0 });
    const list = await item('/earbuds');
    await item('/broken', { status: 'failed', httpStatus: 503 });
    await item('/private', { status: 'blocked', skipReason: 'Disallowed by robots.txt' });
    await item('/later', { status: 'skipped' });
    await document(start, { title: 'Home', plainText: 'Welcome' });
    await document(list, { extractedRecords: [
      { recordKind: 'product', name: 'Alpha', price: '7990', currency: 'PKR', availability: 'InStock', url: 'https://shop.example/p/alpha' },
      { recordKind: 'product', name: 'Alpha again', price: '7990', currency: 'PKR', url: 'https://shop.example/p/alpha' },
      { recordKind: 'product', name: '=Beta', price: '5200', currency: 'PKR', availability: 'OutOfStock', url: 'https://shop.example/p/beta' },
      { recordKind: 'product', name: 'No price', url: 'https://shop.example/p/none' }] });
    const data = await getWebsiteData(mine());
    expect(data).toMatchObject({ state: 'done', site: 'shop.example', pages: 2, linksFound: 5, notOpened: 1 });
    expect(data.pageList.map((page) => page.title)).toEqual(['Home', 'Page']);
    expect(data.products.map((product) => [product.name, product.inStock])).toEqual([['Alpha', true], ['=Beta', false]]);
    expect(data.problems.map((problem) => problem.reason)).toEqual(['The website answered with HTTP 503', 'The website asks automatic readers not to open it']);
    expect((await getWebsitePage({ ...mine(), pageId: data.pageList[0].id })).text).toBe('Welcome');
    const csv = await websiteDataCsv({ ...mine(), table: 'products' });
    expect(csv.name).toBe('shop.example-products.csv');
    expect(csv.body).toContain("\"'=Beta\""); // no formula in the spreadsheet
    expect((await listWebsiteData({ clientId }))[0].pages).toBe(2);
  });

  it('gives the pictures of the pages once, without the logo that every page repeats', async () => {
    const logo = { src: 'https://shop.example/logo.png', alt: 'Shop' };
    for (const name of ['a', 'b', 'c']) await document(await item(`/${name}`), { images: [logo, { src: `https://shop.example/${name}.jpg`, alt: `Picture ${name}` }] });
    expect((await getWebsiteData(mine())).pictures.map((picture) => picture.text).sort()).toEqual(['Picture a', 'Picture b', 'Picture c']);
    expect((await websiteDataCsv({ ...mine(), table: 'pictures' })).body).toContain('https://shop.example/a.jpg');
  });

  it('keeps one client from the data of another', async () => {
    await expect(getWebsiteData({ id: String(project._id), clientId: oid() })).rejects.toMatchObject({ status: 404 });
    const research = await make({ purpose: 'research' });
    await expect(getWebsiteData({ id: String(research._id), clientId })).rejects.toMatchObject({ status: 404 });
    expect(await listWebsiteData({ clientId })).toHaveLength(1);
  });

  it('stops waiting pages, keeps what was read, and removes only a finished reading', async () => {
    await ResearchProject.updateOne({ _id: project._id }, { status: 'collecting' });
    await item('/');
    await item('/next', { status: 'selected' });
    await expect(removeWebsiteData(mine())).rejects.toMatchObject({ status: 409 });
    const data = await stopWebsiteData(mine());
    expect(data).toMatchObject({ pages: 1, notOpened: 1, now: [] });
    await ResearchProject.updateOne({ _id: project._id }, { status: 'completed' });
    await removeWebsiteData(mine());
    await expect(getWebsiteData(mine())).rejects.toMatchObject({ status: 404 });
  });

  it('refuses a wrong address, too many pages and a balance that does not cover the highest cost', async () => {
    const quote = await websiteDataQuote({ clientId });
    expect(quote.highestPerPage).toBeGreaterThanOrEqual(quote.creditsPerPage);
    const start = (input) => startWebsiteData({ clientId, input: { url: 'https://example.com/', maxPages: 10, depth: 1, ...input } });
    await expect(start({ url: 'http://127.0.0.1:1/' })).rejects.toMatchObject({ status: 400 });
    await expect(start({ maxPages: 101 })).rejects.toThrow(/pages|open this address/);
    await expect(start({})).rejects.toThrow(/credits|open this address/);
    expect(await ResearchProject.countDocuments({ clientId })).toBe(1);
  });
});
