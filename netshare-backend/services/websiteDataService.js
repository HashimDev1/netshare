/**
 * "Website data": reads a page and all pages it links to, and gives them back as tables.
 * It is a simple front for the research crawler. The client starts it with one click and sees the highest cost first.
 */
import CollectedDocument from '../models/CollectedDocument.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import ResearchProject from '../models/ResearchProject.js';
import Wallet from '../models/Wallet.js';
import { emitUserEvent } from './notificationService.js';
import { approveCollectionRequest, requestCollectionApproval } from './intelligenceApprovalService.js';
import { checkProjectCompletionStatus, COLLECTION_LIMITS, createResearchProject, recomputeProjectStats } from './intelligenceCollectionService.js';
import { validatePublicCollectionUrl } from './intelligenceUrlService.js';
import { estimateTaskPrice } from './pricingService.js';
import { isCreditDeductionEnabled } from './walletService.js';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const PAGE_FILTER = { isRobotsFile: { $ne: true }, isSitemapFile: { $ne: true } };
// The rules of the website (robots.txt) are read first and cost as much as one page.
const EXTRA_PAGES = 1;

// The price of a page goes up by at most half while the network is busy (see pricingService).
const BUSIEST = 1.5;
const pageCost = async () => {
  const { quote } = await estimateTaskPrice({ targetRegion: 'Cloud', executionLimit: 1, executionMode: 'cloud' });
  const demand = Number(quote.factors?.demandMultiplier) || 1;
  return { creditsPerPage: quote.totalCredits, highestPerPage: Math.ceil((quote.totalCredits / demand) * BUSIEST) };
};

export const websiteDataQuote = async ({ clientId }) => {
  const [price, wallet] = await Promise.all([pageCost(), Wallet.findOne({ userId: clientId }).lean()]);
  return { ...price, extraPages: EXTRA_PAGES, balance: wallet?.balance ?? 0, creditDeductionEnabled: isCreditDeductionEnabled(), maxPages: COLLECTION_LIMITS.maxPages, maxDepth: COLLECTION_LIMITS.maxDepth };
};

export const startWebsiteData = async ({ clientId, input = {} }) => {
  const address = String(input.url || '').trim();
  const checked = await validatePublicCollectionUrl(address, { allowHttp: true });
  if (!checked.valid) throw fail(`NetShare can't open this address. ${checked.reason}`);
  const maxPages = Number(input.maxPages);
  const depth = Number(input.depth);
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > COLLECTION_LIMITS.maxPages) throw fail(`Choose between 1 and ${COLLECTION_LIMITS.maxPages} pages`);
  if (!Number.isInteger(depth) || depth < 0 || depth > COLLECTION_LIMITS.maxDepth) throw fail(`Links can be followed up to ${COLLECTION_LIMITS.maxDepth} steps`);
  const { highestPerPage, balance, creditDeductionEnabled } = await websiteDataQuote({ clientId });
  const budget = highestPerPage * (maxPages + EXTRA_PAGES);
  if (creditDeductionEnabled && balance < budget) throw fail(`This can cost up to ${budget} credits and you have ${balance}. Choose fewer pages.`);
  const site = new URL(checked.url).hostname.replace(/^www\./, '');
  const { project } = await createResearchProject({
    clientId,
    body: {
      title: `${site} website data`.slice(0, 180), objective: `Collect the text and the products of every page linked from ${checked.url}`.slice(0, 2500), startUrl: checked.url,
      collectionMode: 'automatic', researchMode: 'objective_research', targetRegion: 'Cloud', executionMode: 'cloud',
      maxPages, crawlDepth: depth, maxCreditBudget: budget, reuseCachedDocuments: false,
    },
  });
  await ResearchProject.updateOne({ _id: project._id }, { $set: { purpose: 'website_data' } });
  const approval = await requestCollectionApproval({ projectId: String(project._id), clientId, requestedBy: 'client', actionType: 'collect_page', title: 'Read this website', summary: `Up to ${maxPages} pages`, frontierItemIds: [] });
  await approveCollectionRequest({ approvalId: String(approval._id), clientId, isAutoTimeout: false });
  return { id: String(project._id) };
};

const RUNNING = ['draft', 'discovering', 'awaiting_selection', 'awaiting_approval', 'collecting'];
const summaryOf = (project) => ({
  id: String(project._id), url: project.startUrl, site: project.seedDomain.replace(/^www\./, ''), createdAt: project.createdAt,
  state: RUNNING.includes(project.status) ? 'reading' : project.status === 'failed' ? 'failed' : 'done',
  pages: 0, maxPages: project.maxPages, depth: project.crawlDepth, spentCredits: project.spentCredits,
});

export const listWebsiteData = async ({ clientId }) => {
  const projects = await ResearchProject.find({ clientId, purpose: 'website_data', deletedAt: null }).sort({ createdAt: -1 }).limit(50).lean();
  const counts = await CrawlFrontierItem.aggregate([
    { $match: { projectId: { $in: projects.map((project) => project._id) }, status: 'collected', ...PAGE_FILTER } }, { $group: { _id: '$projectId', pages: { $sum: 1 } } },
  ]);
  const pages = new Map(counts.map((row) => [String(row._id), row.pages]));
  return projects.map((project) => ({ ...summaryOf(project), pages: pages.get(String(project._id)) || 0 }));
};

const ownProject = async ({ id, clientId }) => {
  const project = await ResearchProject.findOne({ _id: id, clientId, purpose: 'website_data', deletedAt: null }).lean();
  if (!project) throw fail('This website was not found', 404);
  return project;
};

const skipText = (reason) => (/robots/i.test(reason || '') ? 'The website asks automatic readers not to open it' : 'Not opened');
const failText = (item) => (item.httpStatus ? `The website answered with HTTP ${item.httpStatus}` : 'The page did not open');

const productsOf = (documents) => {
  const products = new Map();
  for (const document of documents) {
    for (const record of document.extractedRecords || []) {
      if (!record?.name || (record.recordKind && record.recordKind !== 'product') || !record.price) continue;
      const key = String(record.url || record.name).toLowerCase();
      const known = products.get(key);
      const inStock = /out\s*of\s*stock|sold\s*out|OutOfStock/i.test(record.availability || '') ? false : /in\s*stock|InStock|available/i.test(record.availability || '') ? true : null;
      if (known) { known.inStock ??= inStock; known.currency ||= record.currency || null; known.imageUrl ||= record.imageUrl || null; } else products.set(key, { name: record.name, price: String(record.price), currency: record.currency || null, inStock, url: record.url || document.finalUrl, imageUrl: record.imageUrl || null, foundOn: document.finalUrl });
    }
  }
  return [...products.values()];
};

const MAX_PICTURES = 300;
/** Every picture once. A picture that most pages repeat is a logo or an icon of the layout, so it is left out. */
const picturesOf = (documents) => {
  const pictures = new Map();
  for (const document of documents) {
    for (const src of new Set((document.images || []).map((image) => image.src).filter(Boolean))) {
      const image = document.images.find((entry) => entry.src === src);
      const known = pictures.get(src);
      if (known) known.pages += 1;
      else pictures.set(src, { url: src, text: image.caption || image.alt || '', foundOn: document.finalUrl, pages: 1 });
    }
  }
  const often = Math.max(3, documents.length / 2);
  return [...pictures.values()].filter((picture) => picture.pages < often).slice(0, MAX_PICTURES).map(({ url, text, foundOn }) => ({ url, text, foundOn }));
};

export const getWebsiteData = async ({ id, clientId }) => {
  const project = await ownProject({ id, clientId });
  const [items, documents] = await Promise.all([
    CrawlFrontierItem.find({ projectId: project._id, ...PAGE_FILTER }).select('url title depth status skipReason failureReason httpStatus robotsAllowed collectedAt').sort({ depth: 1, createdAt: 1 }).limit(3000).lean(),
    CollectedDocument.find({ projectId: project._id }).select('frontierItemId sourceUrl finalUrl title description wordCount links documentType images extractedRecords').lean(),
  ]);
  const byItem = new Map(documents.map((document) => [String(document.frontierItemId), document]));
  const opened = items.filter((item) => item.status === 'collected');
  const pages = opened.map((item) => {
    const document = byItem.get(String(item._id));
    return { id: document ? String(document._id) : null, url: document?.finalUrl || item.url, title: document?.title || item.title, description: document?.description || '', depth: item.depth, words: document?.wordCount ?? null, links: document?.links?.length ?? 0, type: document?.documentType || 'html' };
  });
  const problems = items.filter((item) => ['failed', 'blocked'].includes(item.status))
    .map((item) => ({ url: item.url, reason: item.status === 'failed' ? failText(item) : skipText(item.skipReason) }));
  return {
    ...summaryOf(project), pages: pages.length, pageList: pages, products: productsOf(documents), pictures: picturesOf(documents), problems,
    now: items.filter((item) => ['queued', 'collecting'].includes(item.status)).map((item) => item.url),
    linksFound: items.length, notOpened: items.length - pages.length - problems.length,
  };
};

export const getWebsitePage = async ({ id, pageId, clientId }) => {
  const project = await ownProject({ id, clientId });
  const page = await CollectedDocument.findOne({ _id: pageId, projectId: project._id }).select('finalUrl title description plainText headings paragraphs tables').lean();
  if (!page) throw fail('This page was not found', 404);
  return { url: page.finalUrl, title: page.title, description: page.description, text: String(page.plainText || '').slice(0, 60_000) };
};

/** Pages that are being read finish; the ones that wait are left out. What was read stays. */
export const stopWebsiteData = async ({ id, clientId }) => {
  const project = await ownProject({ id, clientId });
  await CrawlFrontierItem.updateMany({ projectId: project._id, status: { $in: ['selected', 'discovered'] } }, { $set: { status: 'skipped', skipReason: 'Stopped by the client' } });
  // Links found on the pages that are still open must not start again.
  await ResearchProject.updateOne({ _id: project._id }, { $set: { crawlDepth: 0 } });
  await recomputeProjectStats(project._id);
  await checkProjectCompletionStatus(project._id);
  emitUserEvent(String(clientId), 'intelligence:updated', { projectId: String(project._id) });
  return getWebsiteData({ id, clientId });
};

export const removeWebsiteData = async ({ id, clientId }) => {
  const project = await ownProject({ id, clientId });
  if (summaryOf(project).state === 'reading') throw fail('Stop reading first', 409);
  await ResearchProject.updateOne({ _id: project._id }, { $set: { deletedAt: new Date() } });
};

// A cell that starts like a formula would run when the file is opened in a spreadsheet.
const cell = (value) => {
  const text = value == null ? '' : String(value);
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
};
const toCsv = (rows) => `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;

export const websiteDataCsv = async ({ id, clientId, table }) => {
  const data = await getWebsiteData({ id, clientId });
  const kind = ['products', 'pictures'].includes(table) ? table : 'pages';
  const rows = kind === 'products'
    ? [['Product', 'Price', 'Currency', 'In stock', 'Link', 'Picture'], ...data.products.map((product) => [product.name, product.price, product.currency, product.inStock == null ? '' : product.inStock ? 'yes' : 'no', product.url, product.imageUrl])]
    : kind === 'pictures' ? [['Picture', 'Text', 'Found on'], ...data.pictures.map((picture) => [picture.url, picture.text, picture.foundOn])]
    : [['Title', 'Link', 'Clicks from start', 'Words', 'Description'], ...data.pageList.map((page) => [page.title, page.url, page.depth, page.words, page.description])];
  return { name: `${data.site}-${kind}.csv`, body: toCsv(rows) };
};
