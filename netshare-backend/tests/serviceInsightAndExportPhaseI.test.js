import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import http from 'node:http';
import mongoose from 'mongoose';
import config from '../config/env.js';
import User from '../models/User.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import RegionalUptimeMonitor from '../models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from '../models/RegionalUptimeRun.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';
import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import AgentSession from '../models/AgentSession.js';
import ExportArtifact from '../models/ExportArtifact.js';
import {
  buildLineChangeSummary,
  generateClientServiceInsight,
  getClientPublicFetchLibrary,
} from '../services/serviceInsightService.js';
import { buildClientResearchDataset } from '../services/clientResearchDataService.js';
import { resumeAgentSessionAfterCollection } from '../services/intelligenceAgentService.js';
import { generateProjectExport, readExportArtifactBytes } from '../services/intelligenceExportService.js';

describe('Phase I — Client Service AI Insights, 10-Section Exports & Strict Tenant Isolation', () => {
  let clientA;
  let clientB;
  const createdIds = {
    projects: [],
    tasks: [],
    uptime: [],
    content: [],
    ecommerce: [],
    ssl: [],
  };

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(config.mongoUri);
    }
    const ts = Date.now();
    clientA = await User.create({
      name: 'Phase I Client A',
      email: `phasei_a_${ts}@netshare.local`,
      password: 'hashed_password_123',
      role: 'platform_client',
      isVerified: true,
    });
    clientB = await User.create({
      name: 'Phase I Client B',
      email: `phasei_b_${ts}@netshare.local`,
      password: 'hashed_password_123',
      role: 'platform_client',
      isVerified: true,
    });
  });

  afterAll(async () => {
    await TestingTask.deleteMany({ _id: { $in: createdIds.tasks } });
    await TaskResult.deleteMany({ taskId: { $in: createdIds.tasks } });
    await RegionalUptimeRun.deleteMany({ monitorId: { $in: createdIds.uptime } });
    await RegionalUptimeMonitor.deleteMany({ _id: { $in: createdIds.uptime } });
    await ContentChangeRun.deleteMany({ monitorId: { $in: createdIds.content } });
    await ContentChangeMonitor.deleteMany({ _id: { $in: createdIds.content } });
    await EcommerceObservation.deleteMany({ monitorId: { $in: createdIds.ecommerce } });
    await EcommerceMonitor.deleteMany({ _id: { $in: createdIds.ecommerce } });
    await SslCertificateRun.deleteMany({ monitorId: { $in: createdIds.ssl } });
    await SslCertificateMonitor.deleteMany({ _id: { $in: createdIds.ssl } });
    await CrawlFrontierItem.deleteMany({ projectId: { $in: createdIds.projects } });
    await CollectedDocument.deleteMany({ projectId: { $in: createdIds.projects } });
    await AgentSession.deleteMany({ projectId: { $in: createdIds.projects } });
    await ExportArtifact.deleteMany({ projectId: { $in: createdIds.projects } });
    await ResearchProject.deleteMany({ _id: { $in: createdIds.projects } });
    await User.deleteMany({ _id: { $in: [clientA?._id, clientB?._id].filter(Boolean) } });
  });

  beforeEach(() => {
    // Tests reuse dedicated fixtures created per test below
  });

  test('buildLineChangeSummary highlights real added and removed commercial lines', () => {
    const prev = 'Welcome to TechShop\nLaptop Pro 14\nPrice: PKR 220,000\nStandard shipping';
    const curr = 'Welcome to TechShop\nLaptop Pro 14\nPrice: PKR 189,000\nDiscount: 14% OFF\nStandard shipping';
    const diff = buildLineChangeSummary(prev, curr);
    expect(diff.addedCount).toBe(2);
    expect(diff.removedCount).toBe(1);
    expect(diff.removedLines[0]).toContain('220,000');
    expect(diff.addedLines.some(l => l.includes('189,000'))).toBe(true);
    expect(diff.importantChanges.length).toBeGreaterThan(0);
  });

  test('Offline Category B service insights work for all 6 services with 0 node credits and strict tenant isolation', async () => {
    const nodeUserId = new mongoose.Types.ObjectId();
    const fakeNodeId = new mongoose.Types.ObjectId();
    const projectA = await ResearchProject.create({
      clientId: clientA._id,
      title: 'Laptop Comparison Research',
      objective: 'Compare stored Pakistani electronics offers across verified sources.',
      startUrl: 'https://example.com/',
      canonicalStartUrl: 'https://example.com/',
      seedDomain: 'example.com',
      targetRegion: 'Pakistan',
      maxCreditBudget: 100,
    });
    createdIds.projects.push(projectA._id);

    const projectB = await ResearchProject.create({
      clientId: clientB._id,
      title: 'Secret Tenant B Project',
      objective: 'Private project belonging strictly to tenant B.',
      startUrl: 'https://example.com/private-b',
      canonicalStartUrl: 'https://example.com/private-b',
      seedDomain: 'example.com',
      targetRegion: 'Pakistan',
      maxCreditBudget: 100,
    });
    createdIds.projects.push(projectB._id);

    // 1. Page Inspection + accurate headingsCount / tablesCount / linksCount
    const inspectTask = await TestingTask.create({
      clientId: clientA._id,
      serviceType: 'BROWSER_PAGE_INSPECT',
      targetUrl: 'https://example.com/laptop-deals',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 2,
      status: 'settled',
      intelligenceProjectId: projectA._id,
    });
    createdIds.tasks.push(inspectTask._id);

    await TaskResult.create({
      taskId: inspectTask._id,
      nodeId: fakeNodeId,
      nodeUserId,
      clientId: clientA._id,
      serviceType: 'BROWSER_PAGE_INSPECT',
      targetUrl: 'https://example.com/laptop-deals',
      success: true,
      httpStatus: 200,
      browserPageInspect: {
        contractVersion: 2,
        finalUrl: 'https://example.com/laptop-deals',
        httpStatus: 200,
        pageTitle: 'Example Laptop Deals',
        pageLoadTimeMs: 420,
        textSizeBytes: 512,
        resourceCount: 5,
        blockedResourceCount: 1,
        pageInspection: {
          content: {
            headings: [{ level: 'h1', text: 'Laptop Deals' }, { level: 'h2', text: 'Samsung Series' }],
            paragraphs: [{ headingRef: 'Laptop Deals', text: 'Samsung Galaxy Book PKR 185000' }],
            tables: [{ caption: 'Specs', headers: ['Model', 'Price'], rows: [['Galaxy Book', '185000']] }],
            images: [{ src: 'https://example.com/img.png', alt: 'Galaxy Book' }],
          },
          structure: { totalLinks: 12, internalLinks: [], externalLinks: [] },
          seo: { title: 'Example Laptop Deals', metaDescription: '', issues: ['Missing meta description'], recommendations: ['Add meta description'] },
          technical: { warnings: ['1 third-party script blocked'] },
        },
      },
    });

    const ds = await buildClientResearchDataset({ projectId: projectA._id, clientId: clientA._id, includeClientMonitors: false });
    const inspEv = ds.evidence.find(e => e.collectionTaskId === String(inspectTask._id));
    expect(inspEv?.structuredData?.headingsCount).toBe(2);
    expect(inspEv?.structuredData?.tablesCount).toBe(1);
    expect(inspEv?.structuredData?.linksCount).toBe(12);

    const inspInsight = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'BROWSER_PAGE_INSPECT',
      targetId: inspectTask._id,
    });
    expect(inspInsight.nodeCreditsCharged).toBe(0);
    expect(inspInsight.aiHealth.mode).toBe('local_deterministic');
    expect(inspInsight.observedFacts.join(' ')).toContain('Example Laptop Deals');
    expect(inspInsight.missingElements.some(m => /meta description/i.test(m))).toBe(true);
    expect(inspInsight.warnings.some(w => /viewport/i.test(w))).toBe(true);

    // Cross-tenant rejection on Page Inspect insight
    await expect(
      generateClientServiceInsight({ clientId: clientB._id, serviceType: 'BROWSER_PAGE_INSPECT', targetId: inspectTask._id })
    ).rejects.toThrow(/not found/i);

    // 2. Uptime Monitor Insight
    const uptimeMon = await RegionalUptimeMonitor.create({
      clientId: clientA._id,
      clientRequestKey: `upt_${Date.now()}`,
      requestHash: 'a'.repeat(64),
      targetUrl: 'https://example.com/health',
      targetRegion: 'Pakistan',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 10,
      perRunCredits: 1,
      creditBudget: 10,
      availableCredits: 8,
      spentCredits: 2,
      status: 'active',
    });
    createdIds.uptime.push(uptimeMon._id);
    await RegionalUptimeRun.create([
      { monitorId: uptimeMon._id, taskId: new mongoose.Types.ObjectId(), sequence: 1, region: 'Pakistan', expectedStatusCode: 200, costCredits: 1, scheduledAt: new Date(), completedAt: new Date(), status: 'completed', httpStatus: 200, responseLatencyMs: 140, availabilitySuccess: true },
      { monitorId: uptimeMon._id, taskId: new mongoose.Types.ObjectId(), sequence: 2, region: 'Pakistan', expectedStatusCode: 200, costCredits: 1, scheduledAt: new Date(), completedAt: new Date(), status: 'completed', httpStatus: 503, responseLatencyMs: 650, availabilitySuccess: false, errorReason: 'Upstream 503 Maintenance' },
    ]);
    const uptimeInsight = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'REGIONAL_UPTIME_MONITOR',
      targetId: uptimeMon._id,
    });
    expect(uptimeInsight.summary).toContain('50%');
    expect(uptimeInsight.observedFacts.join(' ')).toContain('Upstream 503 Maintenance');

    // 3. Content Change Monitor Insight
    const ccmMon = await ContentChangeMonitor.create({
      clientId: clientA._id,
      clientRequestKey: `ccm_${Date.now()}`,
      requestHash: 'b'.repeat(64),
      targetUrl: 'https://example.com/pricing',
      targetRegion: 'Pakistan',
      intervalMinutes: 30,
      maxRuns: 5,
      perRunCredits: 1,
      creditBudget: 5,
      availableCredits: 3,
      spentCredits: 2,
      changeStatus: 'changed',
      totalChanges: 1,
      baselineContentPreview: 'Plan Pro: $49/mo\nSupport: Email',
      lastContentPreview: 'Plan Pro: $39/mo\nSale: 20% off\nSupport: Email',
    });
    createdIds.content.push(ccmMon._id);
    const ccmInsight = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'CONTENT_CHANGE_MONITOR',
      targetId: ccmMon._id,
    });
    expect(ccmInsight.diffSummary.addedCount).toBe(2);
    expect(ccmInsight.diffSummary.removedCount).toBe(1);
    expect(ccmInsight.interpretations.join(' ')).toMatch(/prices|discounts/i);

    // 4. E-commerce Monitor Insight + strict tenant-scoped competitorComparison
    const ecomA1 = await EcommerceMonitor.create({
      clientId: clientA._id,
      clientRequestKey: `ec_a1_${Date.now()}`,
      requestHash: 'c'.repeat(64),
      productName: 'Store A Samsung Galaxy',
      productUrl: 'https://example.com/store-a-galaxy',
      websiteDomain: 'example.com',
      targetRegion: 'Pakistan',
      priceFieldPath: 'json:price',
      intervalMinutes: 60,
      maxRuns: 5,
      perRunCredits: 1,
      creditBudget: 5,
      availableCredits: 4,
      currency: 'PKR',
      currencyFractionDigits: 0,
      currentPriceMinorUnits: 185000,
      originalPriceMinorUnits: 210000,
      discountPercent: 11.9,
      stockAvailable: true,
      priceDirection: 'decrease',
      status: 'active',
    });
    const ecomA2 = await EcommerceMonitor.create({
      clientId: clientA._id,
      clientRequestKey: `ec_a2_${Date.now()}`,
      requestHash: 'd'.repeat(64),
      productName: 'Store B Competitor Samsung',
      productUrl: 'https://example.com/store-b-galaxy',
      websiteDomain: 'example.com',
      targetRegion: 'Pakistan',
      priceFieldPath: 'json:price',
      intervalMinutes: 60,
      maxRuns: 5,
      perRunCredits: 1,
      creditBudget: 5,
      availableCredits: 4,
      currency: 'PKR',
      currencyFractionDigits: 0,
      currentPriceMinorUnits: 179000,
      stockAvailable: true,
      priceDirection: 'initial',
      status: 'active',
    });
    const ecomBOnly = await EcommerceMonitor.create({
      clientId: clientB._id,
      clientRequestKey: `ec_b1_${Date.now()}`,
      requestHash: 'e'.repeat(64),
      productName: 'Tenant B Confidential Monitor',
      productUrl: 'https://example.com/tenant-b-secret',
      websiteDomain: 'example.com',
      targetRegion: 'Pakistan',
      priceFieldPath: 'json:price',
      intervalMinutes: 60,
      maxRuns: 5,
      perRunCredits: 1,
      creditBudget: 5,
      availableCredits: 4,
      currency: 'PKR',
      currencyFractionDigits: 0,
      currentPriceMinorUnits: 1000,
      status: 'active',
    });
    createdIds.ecommerce.push(ecomA1._id, ecomA2._id, ecomBOnly._id);

    const ecomInsight = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'ECOMMERCE_MONITOR',
      targetId: ecomA1._id,
    });
    expect(ecomInsight.competitorComparison.length).toBe(2);
    expect(ecomInsight.competitorComparison.some(c => c.productName.includes('Tenant B'))).toBe(false);
    expect(ecomInsight.observedFacts.join(' ')).toContain('Store B Competitor Samsung');

    // 5. SSL Monitor Insight
    const sslMon = await SslCertificateMonitor.create({
      clientId: clientA._id,
      clientRequestKey: `ssl_${Date.now()}`,
      requestHash: 'f'.repeat(64),
      targetUrl: 'https://example.com/',
      hostname: 'example.com',
      targetRegion: 'Pakistan',
      warningDays: 30,
      intervalMinutes: 60,
      maxRuns: 5,
      perRunCredits: 1,
      creditBudget: 5,
      availableCredits: 4,
      lastCertificateStatus: 'expiring_soon',
      lastTrusted: true,
      lastIssuer: 'DigiCert Inc',
      lastDaysRemaining: 9,
      lastTlsProtocol: 'TLSv1.3',
      lastTlsHandshakeMs: 75,
      certificateChanged: true,
      status: 'active',
    });
    createdIds.ssl.push(sslMon._id);
    const sslInsight = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'SSL_CERTIFICATE_MONITOR',
      targetId: sslMon._id,
    });
    expect(sslInsight.summary).toContain('9 day(s) remaining');
    expect(sslInsight.interpretations.join(' ')).toMatch(/renewal|rotated|fingerprint/i);

    // 6. Public Data Fetch Insight + Organized Library
    const pfTask = await TestingTask.create({
      clientId: clientA._id,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetUrl: 'https://example.com/catalog',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 1,
      status: 'settled',
    });
    createdIds.tasks.push(pfTask._id);
    await TaskResult.create({
      taskId: pfTask._id,
      nodeId: fakeNodeId,
      nodeUserId,
      clientId: clientA._id,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetUrl: 'https://example.com/catalog',
      success: true,
      httpStatus: 200,
      publicFetch: {
        contractVersion: 1,
        finalUrl: 'https://example.com/catalog',
        contentType: 'text/html',
        httpStatus: 200,
        responseSizeBytes: 220,
        content: '<html><body><h1>Example Laptop Catalog</h1><p>Updated competitive electronics offers.</p></body></html>',
        executedAt: new Date(),
      },
    });

    const pfInsight = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetId: pfTask._id,
    });
    expect(pfInsight.relatedPages.some(r => r.id === String(inspectTask._id))).toBe(true);

    const libraryA = await getClientPublicFetchLibrary({ clientId: clientA._id, q: 'catalog' });
    const libraryB = await getClientPublicFetchLibrary({ clientId: clientB._id, q: 'catalog' });
    expect(libraryA.items.some(i => i.id === String(pfTask._id))).toBe(true);
    expect(libraryB.items.some(i => i.id === String(pfTask._id))).toBe(false);

    // 7. Tenant isolation in resumeAgentSessionAfterCollection
    await CrawlFrontierItem.create({
      projectId: projectB._id,
      clientId: clientB._id,
      url: 'https://example.com/private-b',
      normalizedUrl: 'https://example.com/private-b',
      canonicalUrl: 'https://example.com/private-b',
      domain: 'example.com',
      depth: 0,
      status: 'queued',
    });
    const hijackResume = await resumeAgentSessionAfterCollection({ projectId: projectB._id, clientId: clientA._id });
    expect(hijackResume.resumed).toBe(false);
    expect(hijackResume.reason).toBe('Research project not found.');

    // 8. 10-Section Exports across PDF, HTML, Markdown, JSON, CSV, TXT
    await CollectedDocument.create({
      projectId: projectA._id,
      clientId: clientA._id,
      sourceUrl: 'https://example.com/laptop-deals',
      finalUrl: 'https://example.com/laptop-deals',
      canonicalUrl: 'https://example.com/laptop-deals',
      domain: 'example.com',
      documentType: 'html',
      httpStatus: 200,
      title: 'Example Laptop Deals',
      plainText: 'Samsung Galaxy Book PKR 185000 in stock.',
      extractedRecords: [{ name: 'Samsung Galaxy Book', price: 185000, currency: 'PKR', discountPercent: 12, availability: 'in_stock' }],
      executedAt: new Date(),
    });
    await AgentSession.create({
      projectId: projectA._id,
      clientId: clientA._id,
      objective: projectA.objective,
      runStatus: 'completed',
      messages: [
        { role: 'user', content: 'Compare laptops' },
        {
          role: 'assistant',
          content: 'Comparison ready',
          structuredEvidence: {
            facts: [{ statement: 'Samsung Galaxy Book costs PKR 185,000', citationUrl: 'https://example.com/laptop-deals', pageTitle: 'Example Laptop Deals' }],
            interpretations: ['12% discount verified in stored records.'],
            recommendations: ['Monitor competitor stock levels weekly.'],
          },
          structuredAnalysis: {
            executiveSummary: 'Samsung Galaxy Book leads value at PKR 185,000.',
            comparisonTable: { headers: ['Product', 'Price', 'Stock'], rows: [['Samsung Galaxy Book', 'PKR 185,000', 'in_stock']] },
            charts: [{ title: 'Laptop Prices', unit: 'PKR', items: [{ label: 'Samsung Galaxy Book', value: 185000 }] }],
          },
        },
      ],
    });

    for (const fmt of ['pdf', 'html', 'markdown', 'json', 'csv', 'txt']) {
      const art = await generateProjectExport({ projectId: projectA._id, clientId: clientA._id, format: fmt });
      const { bytes } = await readExportArtifactBytes({ exportId: art.exportId, userId: clientA._id });
      const txt = bytes.toString('utf8');
      if (fmt === 'pdf') {
        expect(bytes.slice(0, 5).toString('ascii')).toBe('%PDF-');
        expect(bytes.length).toBeGreaterThan(1500);
      } else if (fmt === 'html') {
        expect(txt).toContain('1. Executive Summary');
        expect(txt).toContain('5. Comparison Tables');
        expect(txt).toContain('10. Collection Timestamps');
        expect(txt).toContain('Samsung Galaxy Book');
      } else if (fmt === 'markdown') {
        expect(txt).toContain('## 1. Executive Summary');
        expect(txt).toContain('## 5. Comparison Tables');
        expect(txt).toContain('## 10. Collection Timestamps');
      } else if (fmt === 'json') {
        const parsed = JSON.parse(txt);
        expect(parsed.tenSectionReport?.executiveSummary).toContain('Samsung Galaxy Book');
        expect(parsed.tenSectionReport?.comparisonTable?.rows?.length).toBe(1);
      }
    }
  });

  test('generateClientServiceInsight uses external LLM JSON cleanly when configured and falls back honestly when unavailable', async () => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        if (req.url.startsWith('/fail')) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: { message: 'Service overloaded' } }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-test',
          model: 'gpt-4o-mini',
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: JSON.stringify({
                summary: 'LLM verified Uptime is 100% with healthy latency.',
                observedFacts: ['Stored check passed HTTP 200 in 95 ms.'],
                interpretations: ['Healthy origin response.'],
                recommendations: ['Maintain 15m check cadence.'],
              }),
            },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 40, completion_tokens: 25, total_tokens: 65 },
        }));
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const uptimeMon = await RegionalUptimeMonitor.create({
      clientId: clientA._id,
      clientRequestKey: `upt_llm_${Date.now()}`,
      requestHash: '9'.repeat(64),
      targetUrl: 'https://example.com/',
      targetRegion: 'Pakistan',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 3,
      perRunCredits: 1,
      creditBudget: 3,
      availableCredits: 3,
      status: 'active',
    });
    createdIds.uptime.push(uptimeMon._id);
    await RegionalUptimeRun.create({
      monitorId: uptimeMon._id,
      taskId: new mongoose.Types.ObjectId(),
      sequence: 1,
      region: 'Pakistan',
      expectedStatusCode: 200,
      costCredits: 1,
      scheduledAt: new Date(),
      completedAt: new Date(),
      status: 'completed',
      httpStatus: 200,
      responseLatencyMs: 95,
      availabilitySuccess: true,
    });

    try {
      const okRes = await generateClientServiceInsight({
        clientId: clientA._id,
        serviceType: 'REGIONAL_UPTIME_MONITOR',
        targetId: uptimeMon._id,
        overrideAiConfig: {
          provider: 'openai',
          model: 'gpt-4o-mini',
          apiKey: 'sk-test-1234567890',
          baseUrl: `http://127.0.0.1:${port}/v1`,
          maxRetries: 0,
        },
      });
      expect(okRes.aiHealth.mode).toBe('openai');
      expect(okRes.summary).toBe('LLM verified Uptime is 100% with healthy latency.');
      expect(okRes.aiHealth.fallbackUsed).toBe(false);

      const failRes = await generateClientServiceInsight({
        clientId: clientA._id,
        serviceType: 'REGIONAL_UPTIME_MONITOR',
        targetId: uptimeMon._id,
        overrideAiConfig: {
          provider: 'openai',
          model: 'gpt-4o-mini',
          apiKey: 'sk-test-1234567890',
          baseUrl: `http://127.0.0.1:${port}/fail`,
          maxRetries: 0,
        },
      });
      expect(failRes.aiHealth.mode).toBe('local_deterministic');
      expect(failRes.aiHealth.fallbackUsed).toBe(true);
      expect(failRes.observedFacts.length).toBeGreaterThan(0);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  test('Returns non-404 pending/unavailable metadata when task exists without result payload', async () => {
    const assignedTask = await TestingTask.create({
      clientId: clientA._id,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetUrl: 'https://example.com/assigned-pending',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 12,
      status: 'assigned',
    });
    createdIds.tasks.push(assignedTask._id);

    const pendingOut = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetId: assignedTask._id,
    });
    expect(pendingOut).toEqual({
      ready: false,
      pending: true,
      status: 'assigned',
      message: 'AI insights will be available after execution completes.',
    });

    const failedTask = await TestingTask.create({
      clientId: clientA._id,
      serviceType: 'SSL_CERTIFICATE_CHECK',
      targetUrl: 'https://example.com',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 2,
      status: 'failed',
    });
    createdIds.tasks.push(failedTask._id);

    const failedOut = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'SSL_CERTIFICATE_CHECK',
      targetId: failedTask._id,
    });
    expect(failedOut).toEqual({
      ready: false,
      pending: false,
      status: 'failed',
      message: 'AI analysis requires completed execution results.',
    });
  });
});
