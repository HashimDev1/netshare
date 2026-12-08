import { afterAll, beforeAll, describe, expect, test } from 'vitest';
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
import CollectedDocument from '../models/CollectedDocument.js';
import ExportArtifact from '../models/ExportArtifact.js';
import AgentSession from '../models/AgentSession.js';
import {
  extractObjectiveIntelligence,
  prioritizeLinksForObjective,
} from '../services/intelligenceExtractionService.js';
import { classifyContentChange } from '../services/contentChangeMonitorService.js';
import { generateClientServiceInsight } from '../services/serviceInsightService.js';
import {
  classifyWorkflowTemplate,
  createResearchPlanForObjective,
  invokeAgentTool,
} from '../services/intelligenceAgentService.js';
import { generateProjectExport, readExportArtifactBytes } from '../services/intelligenceExportService.js';

describe('Final Service Intelligence & Business Usefulness Upgrade', () => {
  let client;
  const cleanup = {
    tasks: [],
    uptime: [],
    content: [],
    ecommerce: [],
    ssl: [],
    projects: [],
  };

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(config.mongoUri);
    }
    client = await User.create({
      name: 'Intelligence Suite Client',
      email: `intel_upgrade_${Date.now()}@netshare.local`,
      password: 'hashed_password_123',
      role: 'platform_client',
      isVerified: true,
      status: 'active',
    });
  });

  afterAll(async () => {
    if (cleanup.tasks.length) {
      await TaskResult.deleteMany({ taskId: { $in: cleanup.tasks } });
      await TestingTask.deleteMany({ _id: { $in: cleanup.tasks } });
    }
    if (cleanup.uptime.length) {
      await RegionalUptimeRun.deleteMany({ monitorId: { $in: cleanup.uptime } });
      await RegionalUptimeMonitor.deleteMany({ _id: { $in: cleanup.uptime } });
    }
    if (cleanup.content.length) {
      await ContentChangeRun.deleteMany({ monitorId: { $in: cleanup.content } });
      await ContentChangeMonitor.deleteMany({ _id: { $in: cleanup.content } });
    }
    if (cleanup.ecommerce.length) {
      await EcommerceObservation.deleteMany({ monitorId: { $in: cleanup.ecommerce } });
      await EcommerceMonitor.deleteMany({ _id: { $in: cleanup.ecommerce } });
    }
    if (cleanup.ssl.length) {
      await SslCertificateRun.deleteMany({ monitorId: { $in: cleanup.ssl } });
      await SslCertificateMonitor.deleteMany({ _id: { $in: cleanup.ssl } });
    }
    if (cleanup.projects.length) {
      await CollectedDocument.deleteMany({ projectId: { $in: cleanup.projects } });
      await ExportArtifact.deleteMany({ projectId: { $in: cleanup.projects } });
      await AgentSession.deleteMany({ projectId: { $in: cleanup.projects } });
      await ResearchProject.deleteMany({ _id: { $in: cleanup.projects } });
    }
    await AgentSession.deleteMany({ clientId: client._id });
    if (client?._id) await User.deleteOne({ _id: client._id });
  });

  test('Phase 2: objective extraction & prioritized link discovery surface org, pricing, contact & rank relevant links first', () => {
    const html = `
      <html><head><title>Acme Cloud Hosting</title><meta name="description" content="Managed cloud hosting and edge APIs."></head>
      <body>
        <h1>Acme Cloud Plans</h1>
        <p>Starter Plan costs USD 19.99 per month. Contact sales@acmecloud.test or +1 415 555 0199.</p>
        <table><tr><th>Feature</th><th>Starter</th></tr><tr><td>Bandwidth</td><td>2 TB</td></tr></table>
      </body></html>`;
    const intel = extractObjectiveIntelligence({
      html,
      plainText: 'Acme Cloud Plans Starter Plan costs USD 19.99 per month. Contact sales@acmecloud.test or +1 415 555 0199.',
      title: 'Acme Cloud Hosting',
      description: 'Managed cloud hosting and edge APIs.',
      siteName: 'Acme Cloud',
      headings: [{ level: 'h1', text: 'Acme Cloud Plans' }],
      tables: [{ caption: 'Specs', headers: ['Feature', 'Starter'], rows: [['Bandwidth', '2 TB']] }],
      links: [
        { url: 'https://acme.test/login', label: 'Sign in', category: 'internal' },
        { url: 'https://acme.test/pricing', label: 'Pricing Plans', category: 'product' },
        { url: 'https://acme.test/about', label: 'About Acme', category: 'internal' },
      ],
      finalUrl: 'https://acme.test',
      objective: 'Research company pricing plans',
    });

    expect(intel.organizationNames).toContain('Acme Cloud');
    expect(intel.publishedPricing.some(p => /19\.99/.test(p.priceText))).toBe(true);
    expect(intel.contactInfo.emails).toContain('sales@acmecloud.test');
    expect(intel.specifications[0]).toEqual({ key: 'Bandwidth', value: '2 TB', section: 'Specs' });

    const ranked = prioritizeLinksForObjective(
      [
        { url: 'https://acme.test/login', label: 'Login', category: 'internal' },
        { url: 'https://acme.test/pricing', label: 'Pricing', category: 'product' },
      ],
      'Research competitor pricing',
      'competitor_intelligence'
    );
    expect(ranked[0].url).toBe('https://acme.test/pricing');
    expect(ranked[0].relevanceScore).toBeGreaterThan(ranked[1].relevanceScore);
  });

  test('Phase 1 & 3: regional uptime insight compares sequential Pakistan Direct vs USA VPN runs transparently', async () => {
    const monPk = await RegionalUptimeMonitor.create({
      clientId: client._id,
      targetUrl: 'https://service.example.org/health',
      targetRegion: 'Pakistan',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 10,
      perRunCredits: 5,
      creditBudget: 50,
      availableCredits: 40,
      completedRuns: 2,
      status: 'active',
    });
    const monUs = await RegionalUptimeMonitor.create({
      clientId: client._id,
      targetUrl: 'https://service.example.org/health',
      targetRegion: 'United States',
      expectedStatusCode: 200,
      intervalMinutes: 15,
      maxRuns: 10,
      perRunCredits: 5,
      creditBudget: 50,
      availableCredits: 45,
      completedRuns: 1,
      status: 'active',
    });
    cleanup.uptime.push(monPk._id, monUs._id);

    const t1 = await TestingTask.create({ clientId: client._id, targetUrl: 'https://service.example.org/health', serviceType: 'performance_testing', targetRegion: 'Pakistan', executionLimit: 1, estimatedCost: 5 });
    const t2 = await TestingTask.create({ clientId: client._id, targetUrl: 'https://service.example.org/health', serviceType: 'performance_testing', targetRegion: 'United States', executionLimit: 1, estimatedCost: 5 });
    cleanup.tasks.push(t1._id, t2._id);

    await RegionalUptimeRun.create({
      monitorId: monPk._id, sequence: 1, taskId: t1._id, region: 'Pakistan', expectedStatusCode: 200, costCredits: 5,
      scheduledAt: new Date(Date.now() - 60000), completedAt: new Date(Date.now() - 55000),
      status: 'completed', httpStatus: 200, responseLatencyMs: 320, availabilitySuccess: true,
      nodeRegion: 'Pakistan', observedExitCountryCode: 'PK', observedConnectionClass: 'direct', observedExternalVpn: false,
    });
    await RegionalUptimeRun.create({
      monitorId: monUs._id, sequence: 1, taskId: t2._id, region: 'United States', expectedStatusCode: 200, costCredits: 5,
      scheduledAt: new Date(Date.now() - 20000), completedAt: new Date(Date.now() - 15000),
      status: 'completed', httpStatus: 200, responseLatencyMs: 140, availabilitySuccess: true,
      nodeRegion: 'United States', observedExitCountryCode: 'US', observedConnectionClass: 'vpn', observedExternalVpn: true,
    });

    const insight = await generateClientServiceInsight({
      clientId: client._id,
      serviceType: 'REGIONAL_UPTIME_MONITOR',
      targetId: monPk._id,
    });

    expect(insight.executionContext.isSequentialMultiRegion).toBe(true);
    expect(insight.measuredMetrics.fastestRegion).toBe('United States');
    expect(insight.measuredMetrics.slowestRegion).toBe('Pakistan');
    expect(insight.measuredMetrics.regionalLatencyDiffMs).toBe(180);
    expect(insight.comparisons).toHaveLength(2);
    expect(insight.dataCompleteness.status).toBe('partial');
    expect(insight.contextualActions.some(a => a.id === 'compare_results' && a.path.includes('/client/uptime-monitors/new'))).toBe(true);
    expect(insight.knownLimitations.join(' ')).toMatch(/sequential/i);
  });

  test('Phase 4: content change classification separates Pricing & Availability changes and reports Baseline Created honestly', async () => {
    const cls = classifyContentChange(
      '<div>Pro Plan: $29/month</div><div>Status: In Stock</div>',
      '<div>Pro Plan: $49/month</div><div>Status: In Stock</div>',
      'Track Pro Plan cost changes'
    );
    expect(cls.category).toBe('Pricing');
    expect(cls.importance).toBe('critical');

    const mon = await ContentChangeMonitor.create({
      clientId: client._id,
      targetUrl: 'https://docs.example.org/pricing',
      targetRegion: 'Pakistan',
      intervalMinutes: 30,
      maxRuns: 10,
      perRunCredits: 5,
      creditBudget: 50,
      availableCredits: 45,
      completedRuns: 1,
      totalChanges: 0,
      baselineContentHash: 'a'.repeat(64),
      baselineContentPreview: 'Pro Plan $29/mo',
      baselineObservedAt: new Date(),
      lastContentHash: 'a'.repeat(64),
      lastContentPreview: 'Pro Plan $29/mo',
      changeStatus: 'no_change',
      status: 'active',
    });
    cleanup.content.push(mon._id);

    const insight = await generateClientServiceInsight({
      clientId: client._id,
      serviceType: 'CONTENT_CHANGE_MONITOR',
      targetId: mon._id,
    });
    expect(insight.summary).toMatch(/Baseline Created/i);
    expect(insight.measuredMetrics.state).toBe('baseline_created');
  });

  test('Phase 5: e-commerce computes exact lowest comparable price, savings, and currency isolation', async () => {
    const monA = await EcommerceMonitor.create({
      clientId: client._id, productName: 'Laptop X1 Carbon', extractedTitle: 'Laptop X1 Carbon 16GB',
      productUrl: 'https://storea.example/x1', targetRegion: 'Pakistan', priceFieldPath: 'auto',
      currency: 'USD', currencyFractionDigits: 2, intervalMinutes: 30, maxRuns: 5,
      perRunCredits: 5, creditBudget: 25, availableCredits: 20, completedRuns: 1,
      currentPriceMinorUnits: 120000, stockAvailable: true, brand: 'ThinkBrand', model: 'X1-2026',
    });
    const monB = await EcommerceMonitor.create({
      clientId: client._id, productName: 'Laptop X1 Carbon', extractedTitle: 'Laptop X1 Carbon 16GB',
      productUrl: 'https://storeb.example/x1', targetRegion: 'United States', priceFieldPath: 'auto',
      currency: 'USD', currencyFractionDigits: 2, intervalMinutes: 30, maxRuns: 5,
      perRunCredits: 5, creditBudget: 25, availableCredits: 20, completedRuns: 1,
      currentPriceMinorUnits: 105000, stockAvailable: true, brand: 'ThinkBrand', model: 'X1-2026',
    });
    const monEur = await EcommerceMonitor.create({
      clientId: client._id, productName: 'Laptop X1 Carbon EU', extractedTitle: 'Laptop X1 Carbon 16GB',
      productUrl: 'https://storeeu.example/x1', targetRegion: 'United Kingdom', priceFieldPath: 'auto',
      currency: 'EUR', currencyFractionDigits: 2, intervalMinutes: 30, maxRuns: 5,
      perRunCredits: 5, creditBudget: 25, availableCredits: 20, completedRuns: 1,
      currentPriceMinorUnits: 99000, stockAvailable: true, brand: 'ThinkBrand', model: 'X1-2026',
    });
    cleanup.ecommerce.push(monA._id, monB._id, monEur._id);

    const insight = await generateClientServiceInsight({
      clientId: client._id,
      serviceType: 'ECOMMERCE_MONITOR',
      targetId: monA._id,
    });
    expect(insight.measuredMetrics.lowestComparablePrice).toContain('1,050.00');
    expect(insight.measuredMetrics.potentialSavings).toContain('150.00');
    expect(insight.warnings.join(' ')).toMatch(/Cross-currency guard/i);

    const agentOut = await invokeAgentTool({
      projectId: null,
      clientId: client._id,
      toolName: 'GetEcommerceIntelligence',
      params: { limit: 10 },
    });
    const usdGroup = agentOut.priceComparisonByCurrency.find(g => g.currency === 'USD');
    expect(usdGroup.potentialSpreadOrSavings).toBe('USD 150.00');
  });

  test('Phase 7 & 10: cross-service workflow templates and export report preserve connection class & services used', async () => {
    const wfHealth = classifyWorkflowTemplate('Check website health uptime latency and SSL certificate');
    expect(wfHealth.id).toBe('website_health');

    const proj = await ResearchProject.create({
      clientId: client._id,
      title: 'Competitor & Health Audit',
      objective: 'Run competitor intelligence and check SSL/pricing from Pakistan and USA VPN',
      startUrl: 'https://comp.example.com',
      canonicalStartUrl: 'https://comp.example.com/',
      seedDomain: 'comp.example.com',
      targetRegion: 'United States',
      maxCreditBudget: 100,
      status: 'completed',
    });
    cleanup.projects.push(proj._id);

    await CollectedDocument.create({
      projectId: proj._id,
      clientId: client._id,
      sourceUrl: 'https://comp.example.com',
      finalUrl: 'https://comp.example.com',
      canonicalUrl: 'https://comp.example.com/',
      domain: 'comp.example.com',
      documentType: 'html',
      observedExitCountry: 'United States',
      observedExitCountryCode: 'US',
      observedConnectionClass: 'vpn',
      observedExternalVpn: true,
      title: 'Comp Home',
      plainText: 'Enterprise pricing starts at $99/mo',
      wordCount: 6,
      executedAt: new Date(),
    });

    const session = await createResearchPlanForObjective({
      projectId: proj._id,
      clientId: client._id,
    });
    expect(session.researchPlan.length).toBeGreaterThanOrEqual(3);

    const exported = await generateProjectExport({
      projectId: proj._id,
      clientId: client._id,
      format: 'json',
    });
    const { bytes } = await readExportArtifactBytes({ exportId: exported.exportId, userId: client._id });
    const payload = JSON.parse(bytes.toString('utf8'));
    expect(payload.tenSectionReport.scopeAndMethodology.connectionClassesObserved).toContain('vpn');
    expect(payload.tenSectionReport.scopeAndMethodology.servicesUsed).toContain('PUBLIC_DATA_FETCH');
  });
});
