import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  target: vi.fn().mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' }),
  price: vi.fn().mockResolvedValue({ quote: { totalCredits: 10, executionLimit: 1, version: 'test' } }),
  llmJson: vi.fn(),
  aiHealth: vi.fn().mockReturnValue({ externalConfigured: false, provider: null, capabilities: {} }),
}));
vi.mock('../services/targetValidationService.js', () => ({
  validateTarget: mocks.target,
  validateRedirect: vi.fn().mockResolvedValue({ valid: true }),
  validateTaskExecutionTarget: vi.fn(),
}));
vi.mock('../services/pricingService.js', () => ({
  estimateTaskPrice: mocks.price,
  PRICING_VERSION: 'test',
}));
vi.mock('../services/aiProviderService.js', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    getAiProviderHealth: mocks.aiHealth,
    runStructuredJsonTurn: mocks.llmJson,
  };
});

import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import {
  createResearchProject,
  finalizeSettledIntelligenceDocument,
} from '../services/intelligenceCollectionService.js';
import {
  extractCollectedDocument,
  extractObjectiveIntelligence,
  prioritizeLinksForObjective,
} from '../services/intelligenceExtractionService.js';
import {
  canonicalizeUrl,
  parseSitemapUrls,
} from '../services/intelligenceUrlService.js';
import { buildClientResearchDataset } from '../services/clientResearchDataService.js';
import { findRelatedClientPages } from '../services/serviceInsightService.js';
import { generateProjectAiAnalysis } from '../services/intelligenceAgentService.js';
import { generateProjectExport } from '../services/intelligenceExportService.js';

let ctxs = [];
const createClient = async () => {
  const suffix = new mongoose.Types.ObjectId();
  const [user] = await User.create([{
    name: 'Research Upgrade Client',
    email: `ru_${suffix}@test.io`,
    password: 'fixture',
    role: 'platform_client',
    status: 'active',
    isVerified: true,
  }]);
  await Wallet.create([{ userId: user._id, balance: 500 }]);
  const ctx = { user, projectIds: [], monitorIds: [], taskIds: [] };
  ctxs.push(ctx);
  return ctx;
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  for (const M of [ResearchProject, CrawlFrontierItem, CollectedDocument, EcommerceMonitor]) await M.init();
});

afterEach(async () => {
  for (const c of ctxs.splice(0)) {
    const tIds = [...c.taskIds, ...await TestingTask.find({ clientId: c.user._id }).distinct('_id')];
    await Promise.all([
      CollectedDocument.deleteMany({ projectId: { $in: c.projectIds } }),
      CrawlFrontierItem.deleteMany({ projectId: { $in: c.projectIds } }),
      ResearchProject.deleteMany({ _id: { $in: c.projectIds } }),
      EcommerceMonitor.deleteMany({ _id: { $in: c.monitorIds } }),
      TaskResult.deleteMany({ taskId: { $in: tIds } }),
      TestingTask.deleteMany({ _id: { $in: tIds } }),
      Wallet.deleteMany({ userId: c.user._id }),
      User.deleteMany({ _id: c.user._id }),
    ]);
  }
  mocks.target.mockReset().mockResolvedValue({ valid: true, resolvedIp: '93.184.216.34' });
  mocks.price.mockReset().mockResolvedValue({ quote: { totalCredits: 10, executionLimit: 1, version: 'test' } });
  mocks.aiHealth.mockReset().mockReturnValue({ externalConfigured: false, provider: null, capabilities: {} });
  mocks.llmJson.mockReset();
});

afterAll(async () => { await mongoose.disconnect(); });

describe('Multi-Page Public Data Research, Isolation, Synthesis & Deduplication', () => {
  it('supports Single Page, Multiple URLs, and Objective Research modes with safe defaults (10 pages, depth 2)', async () => {
    const c = await createClient();

    const single = await createResearchProject({
      clientId: c.user._id,
      body: {
        title: 'Single Page Docs Check',
        objective: 'Read React Native 0.85 release notes summary.',
        researchMode: 'single_page',
        startUrl: 'https://reactnative.dev/blog/2026/01/01/release',
        targetRegion: 'Pakistan',
        maxCreditBudget: 50,
      },
    });
    c.projectIds.push(single.project._id);
    expect(single.project.researchMode).toBe('single_page');
    expect(single.project.crawlDepth).toBe(0);
    expect(single.project.maxPages).toBe(1);

    const multi = await createResearchProject({
      clientId: c.user._id,
      body: {
        title: 'Multi-URL Seed Check',
        objective: 'Compare React Native blog posts across URLs.',
        researchMode: 'multi_url',
        seedUrls: [
          'https://reactnative.dev/blog/post-1?utm_source=chatgpt.com',
          'https://reactnative.dev/blog/post-2',
          'https://reactnative.dev/blog/post-1',
        ],
        targetRegion: 'Pakistan',
        maxCreditBudget: 100,
      },
    });
    c.projectIds.push(multi.project._id);
    expect(multi.project.researchMode).toBe('multi_url');
    // Deduped UTM variant cleanly at seed creation
    expect(multi.project.seedUrls).toHaveLength(2);

    const obj = await createResearchProject({
      clientId: c.user._id,
      body: {
        title: 'Objective Research Crawl',
        objective: 'Investigate API architecture documentation and release updates.',
        researchMode: 'objective_research',
        startUrl: 'https://reactnative.dev/docs/architecture-overview',
        requestedInfo: ['architecture', 'breaking changes'],
        targetRegion: 'Pakistan',
        maxCreditBudget: 150,
        discoverSitemap: true,
      },
    });
    c.projectIds.push(obj.project._id);
    expect(obj.project.maxPages).toBe(10);
    expect(obj.project.crawlDepth).toBe(2);
    expect(obj.project.requestedInfo).toEqual(['architecture', 'breaking changes']);
    expect(await CrawlFrontierItem.countDocuments({ projectId: obj.project._id, isSitemapFile: true })).toBe(1);
  });

  it('strips tracking params, parses sitemaps, strips footer chrome, and scores blog/docs links fairly', () => {
    expect(canonicalizeUrl('https://reactnative.dev/blog/?utm_source=chatgpt.com&ref_src=tw')).toBe('https://reactnative.dev/blog');
    const sitemapLinks = parseSitemapUrls(
      `<urlset><url><loc>https://reactnative.dev/docs/getting-started</loc></url><url><loc>https://evil.example/phish</loc></url></urlset>`,
      { baseUrl: 'https://reactnative.dev', seedDomain: 'reactnative.dev', allowedDomains: ['reactnative.dev'] }
    );
    expect(sitemapLinks).toHaveLength(1);
    expect(sitemapLinks[0].canonicalUrl).toBe('https://reactnative.dev/docs/getting-started');

    const prioritized = prioritizeLinksForObjective([
      { url: 'https://reactnative.dev/blog/2026/release', label: 'Release 0.85 Notes', category: 'article' },
      { url: 'https://reactnative.dev/login?redirect=/', label: 'Sign in', category: 'internal' },
    ], 'Research latest React Native release notes and documentation', 'technical_diagnostics', 'news_article');
    expect(prioritized[0].url).toContain('release');
    expect(prioritized[0].relevanceScore).toBeGreaterThan(prioritized[1].relevanceScore);
    expect(prioritized[0].linkPurpose).toBe('article');
    expect(prioritized[0].relevanceReason).toBeTruthy();
  });

  it('extracts Article/FAQPage schema cleanly and omits bogus price/phone warnings on blogs & docs', async () => {
    const blogHtml = `<!doctype html><html><head>
      <title>React Native 0.85 Release Notes</title>
      <meta name="description" content="New Hermes improvements and TypeScript bridge updates." />
      <script type="application/ld+json">{"@type":"BlogPosting","headline":"React Native 0.85 Release","author":{"name":"Core Team"},"datePublished":"2026-02-01"}</script>
    </head><body>
      <header><nav><a href="https://twitter.com/intent/tweet">Tweet</a><a href="/login">Login</a></nav></header>
      <main><article>
        <h1>React Native 0.85 Release Notes</h1>
        <p>Performance improvements across Hermes bytecode loading and synchronous native modules.</p>
        <a href="/docs/upgrading">Upgrade Guide</a>
      </article></main>
      <footer><a href="/privacy-policy">Privacy Policy</a><a href="/cookie-settings">Cookie Settings</a></footer>
    </body></html>`;

    const doc = await extractCollectedDocument({
      rawText: blogHtml,
      contentType: 'text/html',
      finalUrl: 'https://reactnative.dev/blog/0.85',
      domain: 'reactnative.dev',
      allowedDomains: ['reactnative.dev'],
    });
    expect(doc.links.some(l => l.url.includes('/docs/upgrading'))).toBe(true);
    expect(doc.links.some(l => l.url.includes('/privacy-policy'))).toBe(false);
    expect(doc.extractedRecords.some(r => r.recordKind === 'article')).toBe(true);

    const intel = extractObjectiveIntelligence({
      html: blogHtml,
      plainText: doc.plainText,
      title: doc.title,
      description: doc.description,
      headings: doc.headings,
      links: doc.links,
      extractedRecords: doc.extractedRecords,
      finalUrl: 'https://reactnative.dev/blog/0.85',
      objective: 'Summarize release notes and architecture changes',
    });
    expect(intel.objectiveType).toBe('news_article');
    // Must NOT warn about missing prices or business telephone on a technical blog post!
    expect(intel.missingInformation.join(' ')).not.toMatch(/published prices|telephone number/i);
  });

  it('deduplicates identical redirect/content URLs upon settlement and blocks cross-project monitor leakage', async () => {
    const c = await createClient();
    // Create an UNRELATED books.toscrape.com monitor on the same client
    const [unrelatedMon] = await EcommerceMonitor.create([{
      clientId: c.user._id, productName: 'A Light in the Attic', productUrl: 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
      websiteDomain: 'books.toscrape.com', targetRegion: 'Pakistan', priceFieldPath: 'auto', currency: 'GBP', currencyFractionDigits: 2,
      intervalMinutes: 60, maxRuns: 5, perRunCredits: 10, creditBudget: 50, availableCredits: 50, status: 'active',
    }]);
    c.monitorIds.push(unrelatedMon._id);

    const projRes = await createResearchProject({
      clientId: c.user._id,
      body: {
        title: 'React Native Blog Analysis',
        objective: 'Analyze React Native release notes cleanly.',
        researchMode: 'multi_url',
        seedUrls: [
          'https://reactnative.dev/blog',
          'https://www.reactnative.dev/blog',
        ],
        targetRegion: 'Pakistan',
        maxCreditBudget: 100,
      },
    });
    const project = projRes.project;
    c.projectIds.push(project._id);

    const items = await CrawlFrontierItem.find({ projectId: project._id, isRobotsFile: { $ne: true } }).lean();
    expect(items).toHaveLength(2);

    const htmlBody = '<!doctype html><html><head><title>React Native Blog</title></head><body><main><h1>React Native Blog</h1><p>Latest updates from React Native engineering team.</p></main></body></html>';
    for (const item of items) {
      const [task] = await TestingTask.create([{
        clientId: c.user._id, targetUrl: item.url, serviceType: 'PUBLIC_DATA_FETCH',
        targetRegion: 'Pakistan', executionLimit: 1, estimatedCost: 10, intelligenceProjectId: project._id,
        intelligenceFrontierItemId: item._id, status: 'settled',
      }]);
      c.taskIds.push(task._id);
      await TaskResult.create([{
        taskId: task._id, clientId: c.user._id, nodeId: new mongoose.Types.ObjectId(),
        nodeUserId: c.user._id, targetUrl: item.url, serviceType: 'PUBLIC_DATA_FETCH',
        success: true, statusCode: 200, targetRegion: 'Pakistan', observedExitCountry: 'Pakistan',
        publicFetch: {
          httpStatus: 200,
          finalUrl: 'https://reactnative.dev/blog',
          contentType: 'text/html',
          content: htmlBody,
          responseSizeBytes: Buffer.byteLength(htmlBody),
        },
      }]);
      await finalizeSettledIntelligenceDocument({
        taskId: task._id, projectId: project._id, frontierItemId: item._id, taskWorkCompleted: true,
      });
    }

    // Both URLs resolved to https://reactnative.dev/blog with identical SHA256 -> only ONE CollectedDocument!
    expect(await CollectedDocument.countDocuments({ projectId: project._id })).toBe(1);

    // Build Research Dataset -> unrelated books.toscrape.com MUST NEVER leak into reactnative.dev project!
    const dataset = await buildClientResearchDataset({ projectId: project._id, clientId: c.user._id });
    expect(dataset.monitorsSummary?.ecommerce || []).toHaveLength(0);
    expect(JSON.stringify(dataset)).not.toContain('books.toscrape.com');

    // Related client pages check -> zero unrelated domain padding!
    const related = await findRelatedClientPages({ clientId: c.user._id, sourceUrl: 'https://reactnative.dev/blog' });
    expect(related.every(r => !String(r.url).includes('books.toscrape.com'))).toBe(true);

    // Project-wide AI synthesis caching by evidenceRevision + PDF/JSON export!
    const synth1 = await generateProjectAiAnalysis({ projectId: project._id, clientId: c.user._id });
    expect(synth1.cached).toBe(false);
    expect(synth1.analysis.citations).toHaveLength(1);
    const synth2 = await generateProjectAiAnalysis({ projectId: project._id, clientId: c.user._id });
    expect(synth2.cached).toBe(true);
    expect(synth2.evidenceRevision).toBe(synth1.evidenceRevision);

    const exportJson = await generateProjectExport({ projectId: project._id, clientId: c.user._id, format: 'json' });
    expect(exportJson.format).toBe('json');
    expect(exportJson.sizeBytes).toBeGreaterThan(100);
  });
});
