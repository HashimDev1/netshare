import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import mongoose from 'mongoose';

vi.hoisted(() => {
  process.env.CLOUD_EXECUTION_ENABLED = 'true';
  process.env.SERVER_BROWSER_ENABLED = 'false';
  process.env.GLOBALPING_ENABLED = 'true';
  process.env.PAGESPEED_ENABLED = 'true';
});

import config from '../config/env.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import { executeCloudTask } from '../services/cloudExecutionService.js';
import { executeNonNodeTask } from '../services/unifiedExecutionService.js';
import { executeGlobalpingMeasurement, executeExternalProviderTask, resetExternalProviderCooldownsForTesting } from '../services/externalExecutionProviders.js';

// Cloud performance_testing runs Lighthouse via PageSpeed Insights (cloudPerformanceService).
// PSI cannot reach this local mock server, so tests inject the real Lighthouse fixture.
const psiFixture = JSON.parse(readFileSync(new URL('./fixtures/psi-sample.json', import.meta.url), 'utf8'));
const mockPsiOptions = {
  apiKey: 'test-key',
  enabled: true,
  fetchFn: async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => psiFixture }),
};

describe('NetShare 3.0 Phase 5 — Service Execution Capabilities', () => {
  let localServer;
  let baseUrl;
  let htmlVariant = 'v1';
  let clientUser;

  beforeAll(async () => {
    expect(config.hybrid.cloudExecutionEnabled).toBe(true);
    expect(config.hybrid.serverBrowserEnabled).toBe(false);
    expect(config.hybrid.globalping.enabled).toBe(true);
    expect(config.hybrid.pagespeed.enabled).toBe(true);

    const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27019/netshare_phase5_test?replicaSet=netshareTestRs';
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(uri);
    }

    localServer = http.createServer((req, res) => {
      if (req.url === '/product') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html lang="en"><head>
          <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
          <title>Sony WH-1000XM5 Headphones</title>
          <meta property="og:site_name" content="AudioStore PK">
          <meta property="product:price:currency" content="PKR">
          <script type="application/ld+json">${JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: 'Sony WH-1000XM5 Wireless Headphones',
            brand: { '@type': 'Brand', name: 'Sony' },
            sku: 'WH1000XM5-BLK',
            offers: {
              '@type': 'Offer',
              price: '84999',
              priceCurrency: 'PKR',
              availability: 'https://schema.org/InStock',
              seller: { '@type': 'Organization', name: 'AudioStore PK' },
            },
          })}</script>
        </head><body><h1>Sony WH-1000XM5</h1><p>In Stock — PKR 84,999</p></body></html>`);
        return;
      }

      if (req.url === '/change') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (htmlVariant === 'v1') {
          res.end('<!doctype html><html lang="en"><head><title>Pricing Policy</title></head><body><main><h1>Standard Plan</h1><p>Monthly fee is $19 per workspace. Free trial is 14 days.</p></main></body></html>');
        } else {
          res.end('<!doctype html><html lang="en"><head><title>Pricing Policy</title></head><body><main><h1>Standard Plan</h1><p>Monthly fee increased to $29 per workspace. Enterprise SLA included.</p></main></body></html>');
        }
        return;
      }

      if (req.url === '/l10n') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Language': 'en-PK',
        });
        res.end('<!doctype html><html lang="en-PK" dir="ltr"><head><title>Locale Page</title><link rel="alternate" hreflang="en-PK" href="https://example.com/pk"><link rel="alternate" hreflang="ur-PK" href="https://example.com/ur"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>Welcome</h1><img src="/hero.png" alt="Hero banner"></main></body></html>');
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Health</title></head><body>OK</body></html>');
    });

    await new Promise((resolve) => {
      localServer.listen(0, '127.0.0.1', () => {
        const addr = localServer.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (localServer) {
      await new Promise((resolve) => localServer.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    htmlVariant = 'v1';
    resetExternalProviderCooldownsForTesting();
    await Promise.all([
      User.deleteMany({}),
      Wallet.deleteMany({}),
      TestingTask.deleteMany({}),
      TaskResult.deleteMany({}),
      ContentChangeMonitor.deleteMany({}),
      ContentChangeRun.deleteMany({}),
    ]);

    clientUser = await User.create({
      name: 'Phase 5 Client',
      email: 'phase5-client@example.com',
      password: 'Password123!',
      role: 'platform_client',
      status: 'active',
      isVerified: true,
    });
    await Wallet.create({
      userId: clientUser._id,
      balance: 200,
      purchasedCredits: 200,
    });
  });

  it('executes performance_testing, REGIONAL_UPTIME_MONITOR, ECOMMERCE_MONITOR, accessibility_testing, and localization_testing in cloud mode', async () => {
    // Cloud performance_testing is a single Lighthouse run via PageSpeed Insights.
    const perfOut = await executeCloudTask({
      task: { serviceType: 'performance_testing', targetUrl: `${baseUrl}/l10n`, executionLimit: 1 },
      allowLocalTestTarget: true,
      cloudPerformanceOptions: mockPsiOptions,
    });
    expect(perfOut.success).toBe(true);
    expect(perfOut.executionSource).toBe('cloud');
    expect(perfOut.resultData.attemptedExecutions).toBe(1);
    expect(perfOut.cloudPerformance.metrics.lcpMs).toBeGreaterThan(0);
    expect(perfOut.resultData.dataSource).toMatch(/^Cloud \(PageSpeed Insights \/ Lighthouse /);

    const uptimeOut = await executeCloudTask({
      task: { serviceType: 'REGIONAL_UPTIME_MONITOR', targetUrl: `${baseUrl}/change`, executionLimit: 1 },
      allowLocalTestTarget: true,
    });
    expect(uptimeOut.success).toBe(true);
    expect(uptimeOut.publicFetch.httpStatus).toBe(200);

    const ecomOut = await executeCloudTask({
      task: { serviceType: 'ECOMMERCE_MONITOR', targetUrl: `${baseUrl}/product`, executionLimit: 1 },
      allowLocalTestTarget: true,
    });
    expect(ecomOut.success).toBe(true);
    expect(ecomOut.resultData.ecommerceProduct.ok).toBe(true);
    expect(ecomOut.resultData.ecommerceProduct.listedPrice).toBe(84999);
    expect(ecomOut.resultData.ecommerceProduct.currency).toBe('PKR');
    expect(ecomOut.resultData.ecommerceProduct.stockAvailable).toBe(true);
    expect(ecomOut.resultData.ecommerceProduct.brand).toBe('Sony');

    const a11yOut = await executeCloudTask({
      task: { serviceType: 'accessibility_testing', targetUrl: `${baseUrl}/l10n`, executionLimit: 1 },
      allowLocalTestTarget: true,
    });
    expect(a11yOut.success).toBe(true);
    expect(a11yOut.accessibilityAudit.overview.testingMethod).toBe('static_html');

    const l10nOut = await executeCloudTask({
      task: { serviceType: 'localization_testing', targetUrl: `${baseUrl}/l10n`, executionLimit: 1 },
      allowLocalTestTarget: true,
    });
    expect(l10nOut.success).toBe(true);
    expect(l10nOut.resultData.executions[0].serviceEvidence.htmlLanguage).toBe('en-PK');
    expect(l10nOut.resultData.executions[0].serviceEvidence.hreflangCount).toBe(2);
  });

  it('settles linked ContentChangeMonitor baseline and change detection cleanly via cloud executor with zero node attribution', async () => {
    const monitor = await ContentChangeMonitor.create({
      clientId: clientUser._id,
      name: 'Pricing Change Monitor',
      targetUrl: `${baseUrl}/change`,
      targetRegion: 'Pakistan',
      intervalMinutes: 15,
      maxRuns: 5,
      perRunCredits: 10,
      creditBudget: 50,
      availableCredits: 40,
      inFlightCredits: 10,
      inFlightRuns: 1,
      nextRunAt: new Date(),
    });

    const task1 = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: `${baseUrl}/change`,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 10,
      executionSource: 'cloud',
      contentChangeMonitorId: monitor._id,
    });
    const run1 = await ContentChangeRun.create({
      monitorId: monitor._id,
      sequence: 1,
      taskId: task1._id,
      region: 'Pakistan',
      costCredits: 10,
      scheduledAt: new Date(),
      status: 'running',
      startedAt: new Date(),
    });
    task1.contentChangeRunId = run1._id;
    await task1.save();

    const settled1 = await executeNonNodeTask(task1, { allowLocalTestTarget: true });
    expect(settled1.result.nodeId).toBeNull();
    expect(settled1.task.status).toBe('settled');
    const updatedRun1 = await ContentChangeRun.findById(run1._id).lean();
    expect(updatedRun1.status).toBe('first_observation');

    htmlVariant = 'v2';
    await ContentChangeMonitor.updateOne(
      { _id: monitor._id },
      { $set: { inFlightRuns: 1, inFlightCredits: 10, availableCredits: 30 } }
    );
    const task2 = await TestingTask.create({
      clientId: clientUser._id,
      targetUrl: `${baseUrl}/change`,
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      estimatedCost: 10,
      executionSource: 'cloud',
      contentChangeMonitorId: monitor._id,
    });
    const run2 = await ContentChangeRun.create({
      monitorId: monitor._id,
      sequence: 2,
      taskId: task2._id,
      region: 'Pakistan',
      costCredits: 10,
      scheduledAt: new Date(),
      status: 'running',
      startedAt: new Date(),
    });
    task2.contentChangeRunId = run2._id;
    await task2.save();

    const settled2 = await executeNonNodeTask(task2, { allowLocalTestTarget: true });
    expect(settled2.task.status).toBe('settled');
    const updatedRun2 = await ContentChangeRun.findById(run2._id).lean();
    expect(updatedRun2.status).toBe('changed');
    expect(updatedRun2.observedConnectionClass).toBe('cloud');
    expect(updatedRun2.comparedAgainstHash).toBe(updatedRun1.contentHash);
    expect(Boolean(updatedRun2.headline)).toBe(true);
  });

  it('honestly gates BROWSER_PAGE_INSPECT in cloud without server browser and maps Globalping TLS and PageSpeed Lighthouse cleanly', async () => {
    const blockedBrowser = await executeCloudTask({
      task: { serviceType: 'BROWSER_PAGE_INSPECT', targetUrl: `${baseUrl}/l10n`, executionLimit: 1 },
      allowLocalTestTarget: true,
    });
    expect(blockedBrowser.success).toBe(false);
    expect(blockedBrowser.error).toMatch(/Android WebView|disabled/i);

    const mockGpFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'gp-ssl-1', probesCount: 1 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'gp-ssl-1',
          status: 'finished',
          results: [{
            probe: { country: 'DE', city: 'Frankfurt', continent: 'EU', asn: 24940, network: 'Hetzner' },
            result: {
              status: 'finished',
              statusCode: 200,
              timings: { dns: 10, tcp: 20, tls: 30, firstByte: 55, download: 12, total: 127 },
              tls: { authorized: true, expiresAt: '2027-01-01T00:00:00Z', issuer: { O: "Let's Encrypt" }, protocol: 'TLSv1.3' },
            },
          }],
        }),
      });

    const gpSsl = await executeGlobalpingMeasurement({
      targetUrl: 'https://example.com',
      serviceType: 'SSL_CERTIFICATE_MONITOR',
      targetRegion: 'Germany',
      probeLimit: 1,
      fetchFn: mockGpFetch,
    });
    expect(gpSsl.success).toBe(true);
    expect(gpSsl.sslCheck.trusted).toBe(true);
    expect(gpSsl.sslCheck.issuer).toBe("Let's Encrypt");

    const mockPsiFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        lighthouseResult: {
          lighthouseVersion: '12.0.0',
          fetchTime: '2026-12-14T00:00:00.000Z',
          finalDisplayedUrl: 'https://example.com/',
          categories: { performance: { score: 0.94 }, accessibility: { score: 0.91 } },
          audits: {
            'first-contentful-paint': { numericValue: 920, displayValue: '0.9 s', score: 0.95 },
            'largest-contentful-paint': { numericValue: 1450, displayValue: '1.5 s', score: 0.92 },
          },
        },
      }),
    });
    const psiOut = await executeExternalProviderTask({
      provider: 'pagespeed',
      task: { targetUrl: 'https://example.com', serviceType: 'BROWSER_PAGE_INSPECT' },
      fetchFn: mockPsiFetch,
    });
    expect(psiOut.success).toBe(true);
    expect(psiOut.observedConnectionClass).toBe('external_lighthouse');
    expect(psiOut.resultData.categoryScores.performance).toBe(94);
    expect(psiOut.resultData.categoryScores.accessibility).toBe(91);
  });
});
