import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import axe from 'axe-core';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import NodeDevice from '../models/NodeDevice.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import TaskSession from '../models/TaskSession.js';
import RoutingSession from '../models/RoutingSession.js';
import ExecutionSettlement from '../models/ExecutionSettlement.js';
import BandwidthUsage from '../models/BandwidthUsage.js';
import CreditTransaction from '../models/CreditTransaction.js';
import { createRoutingSession } from '../services/routingSessionService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import { deductCredits } from '../services/walletService.js';
import { settleTaskResult } from '../services/taskSettlementService.js';
import {
  analyzeAccessibilityHtml,
  buildAccessibilityReportExport,
  compareAccessibilityReports,
} from '../services/accessibilityAnalysisService.js';
import { generateClientServiceInsight } from '../services/serviceInsightService.js';
import { validateBrowserPageInspectResult } from '../services/browserPageInspectService.js';
import { downloadTaskReport, getTaskById } from '../controllers/taskController.js';

let clientA;
let clientB;
let contributor;
let node;
const createdTaskIds = [];

const buildMockRes = () => {
  const headers = {};
  let statusCode = 200;
  let body = null;
  let bufferBody = null;
  return {
    get statusCode() {
      return statusCode;
    },
    get headers() {
      return headers;
    },
    get body() {
      return body;
    },
    get bufferBody() {
      return bufferBody;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    json(payload) {
      body = payload;
      return this;
    },
    send(payload) {
      if (Buffer.isBuffer(payload)) bufferBody = payload;
      else body = payload;
      return this;
    },
  };
};

describe('Accessibility Testing 2.0 — Static Parser, Browser axe-core Comparison & Persistence', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    for (const model of [User, Wallet, NodeDevice, TestingTask, TaskResult, CreditTransaction]) {
      await model.init();
    }
    const suffix = new mongoose.Types.ObjectId();
    [clientA, clientB, contributor] = await User.create([
      { name: 'A11y Client A', email: `a11y_client_a_${suffix}@test.io`, password: 'fixture', role: 'platform_client', isVerified: true },
      { name: 'A11y Client B', email: `a11y_client_b_${suffix}@test.io`, password: 'fixture', role: 'platform_client', isVerified: true },
      { name: 'A11y Node User', email: `a11y_node_${suffix}@test.io`, password: 'fixture', role: 'node_participant', isVerified: true },
    ]);
    await Wallet.create([
      { userId: clientA._id, balance: 200 },
      { userId: clientB._id, balance: 50 },
      { userId: contributor._id, balance: 0 },
    ]);
    node = await NodeDevice.create({
      userId: contributor._id,
      deviceName: 'A11y Fixture Node',
      region: 'Pakistan',
      countryCode: 'PK',
      egressVerified: true,
      egressCountryName: 'Pakistan',
      status: 'active',
      bandwidthLimitMB: 500,
      usedBandwidthMB: 0,
      maxConcurrentTasks: 2,
      currentActiveTasks: 0,
    });
  });

  afterAll(async () => {
    if (createdTaskIds.length > 0) {
      await TaskResult.deleteMany({ taskId: { $in: createdTaskIds } });
      await TaskSession.deleteMany({ taskId: { $in: createdTaskIds } });
      await RoutingSession.deleteMany({ taskId: { $in: createdTaskIds } });
      await ExecutionSettlement.deleteMany({ taskId: { $in: createdTaskIds } });
      await BandwidthUsage.deleteMany({ taskId: { $in: createdTaskIds } });
      await CreditTransaction.deleteMany({ taskId: { $in: createdTaskIds } });
      await TestingTask.deleteMany({ _id: { $in: createdTaskIds } });
    }
    if (node?._id) await NodeDevice.deleteOne({ _id: node._id });
    const userIds = [clientA?._id, clientB?._id, contributor?._id].filter(Boolean);
    if (userIds.length > 0) {
      await Wallet.deleteMany({ userId: { $in: userIds } });
      await User.deleteMany({ _id: { $in: userIds } });
    }
    await mongoose.disconnect();
  });

  it('passes cleanly structured HTML page and keeps color-contrast + keyboard as not_tested', () => {
    const html = `
      <!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <title>Accessible Reference Page</title>
        </head>
        <body>
          <a href="#main-content">Skip to main content</a>
          <header><nav aria-label="Primary"><a href="/docs">Docs</a></nav></header>
          <main id="main-content">
            <h1>Welcome</h1>
            <section>
              <h2>Details</h2>
              <img src="/hero.png" alt="Dashboard overview chart">
              <form>
                <label for="email">Email</label>
                <input id="email" type="email">
                <button type="submit">Continue</button>
              </form>
            </section>
          </main>
          <footer>Copyright</footer>
        </body>
      </html>`;

    const report = analyzeAccessibilityHtml({
      html,
      statusCode: 200,
      targetUrl: 'https://example.org/clean',
      contentType: 'text/html; charset=utf-8',
    });

    expect(report.overview.counts.failedChecks).toBe(0);
    expect(report.overview.counts.needsReviewChecks).toBe(0);
    const byId = new Map(report.checks.map((c) => [c.ruleId, c]));
    expect(byId.get('html-has-lang')?.outcome).toBe('passed');
    expect(byId.get('document-title')?.outcome).toBe('passed');
    expect(byId.get('meta-viewport')?.outcome).toBe('passed');
    expect(byId.get('page-has-heading-one')?.outcome).toBe('passed');
    expect(byId.get('heading-order')?.outcome).toBe('passed');
    expect(byId.get('landmark-one-main')?.outcome).toBe('passed');
    expect(byId.get('image-alt')?.outcome).toBe('passed');
    expect(byId.get('label')?.outcome).toBe('passed');
    expect(byId.get('color-contrast')?.outcome).toBe('not_tested');
    expect(byId.get('keyboard-navigation')?.outcome).toBe('not_tested');
  });

  it('parses reactnative.dev/blog style unquoted attributes accurately without false missing-lang or missing-viewport bugs', () => {
    const docusaurusHtml = `
      <!doctype html><html lang=en dir=ltr class="blog-wrapper"><head>
      <meta data-rh=true name=viewport content="width=device-width, initial-scale=1.0">
      <title data-rh=true>Blog · React Native</title></head><body>
      <nav aria-label="Main"><a href="/blog">Blog</a></nav>
      <main>
        ${Array.from({ length: 41 }, (_, i) => `<img src="/img/${i}.png" alt="Screenshot ${i}">`).join('')}
        <img src="/decor1.svg" alt="">
        <img src="/decor2.svg" alt="">
        <article><h2>Latest Post</h2><p>Release notes</p></article>
      </main></body></html>`;

    const report = analyzeAccessibilityHtml({
      html: docusaurusHtml,
      statusCode: 200,
      targetUrl: 'https://reactnative.dev/blog',
      contentType: 'text/html',
    });
    const byId = new Map(report.checks.map((c) => [c.ruleId, c]));
    expect(byId.get('html-has-lang')?.outcome).toBe('passed');
    expect(byId.get('html-has-lang')?.explanation).toContain('en');
    expect(byId.get('meta-viewport')?.outcome).toBe('passed');
    expect(byId.get('document-title')?.outcome).toBe('passed');
    expect(byId.get('landmark-one-main')?.outcome).toBe('passed');
    expect(byId.get('image-alt')?.outcome).toBe('passed');
    expect(byId.get('image-alt-empty-review')?.outcome).toBe('needs_review');
    expect(byId.get('image-alt-empty-review')?.affectedCount).toBe(2);
    expect(byId.get('page-has-heading-one')?.outcome).toBe('needs_review');
    expect(report.overview.counts.inspectedImages).toBe(43);
    expect(report.overview.counts.missingAltImages).toBe(0);
    expect(report.overview.counts.emptyAltImages).toBe(2);
  });

  it('detects missing lang, zoom-blocking viewport, missing title, missing/empty alt distinctions, unlabeled inputs, duplicate IDs, skipped headings, empty links/buttons, bad ARIA & positive tabindex', () => {
    const brokenHtml = `
      <html>
        <head>
          <meta name="viewport" content="width=device-width, user-scalable=no, maximum-scale=1.0">
        </head>
        <body>
          <h1>Top Heading</h1>
          <h4>Skipped H2 and H3</h4>
          <img src="/missing-alt.jpg">
          <img src="/decorative.svg" alt="">
          <input type="text" id="username">
          <button></button>
          <a href="/next"></a>
          <div id="card">A</div>
          <div id="card">B</div>
          <div role="madeup_role" aria-hidden="true"><a href="/trap">Focus inside aria-hidden</a></div>
          <span tabindex="4">Custom focus order</span>
        </body>
      </html>`;

    const report = analyzeAccessibilityHtml({
      html: brokenHtml,
      statusCode: 200,
      targetUrl: 'https://broken.example.com/',
    });
    const byId = new Map(report.checks.map((c) => [c.ruleId, c]));

    expect(byId.get('html-has-lang')?.outcome).toBe('failed');
    expect(byId.get('document-title')?.outcome).toBe('failed');
    expect(byId.get('meta-viewport')?.outcome).toBe('failed');
    expect(byId.get('meta-viewport')?.impact).toBe('critical');
    expect(byId.get('heading-order')?.outcome).toBe('failed');
    expect(byId.get('landmark-one-main')?.outcome).toBe('failed');
    expect(byId.get('image-alt')?.outcome).toBe('failed');
    expect(byId.get('image-alt')?.affectedCount).toBe(1);
    expect(byId.get('image-alt-empty-review')?.outcome).toBe('needs_review');
    expect(byId.get('image-alt-empty-review')?.affectedCount).toBe(1);
    expect(byId.get('label')?.outcome).toBe('failed');
    expect(byId.get('label')?.elements?.[0]?.selector).toContain('input');
    expect(byId.get('button-name')?.outcome).toBe('failed');
    expect(byId.get('link-name')?.outcome).toBe('failed');
    expect(byId.get('duplicate-id')?.outcome).toBe('failed');
    expect(byId.get('aria-attributes')?.outcome).toBe('failed');
    expect(byId.get('tabindex')?.outcome).toBe('failed');
  });

  it('discloses truncated HTML and treats failed HTTP target responses honestly as not_tested', () => {
    const truncated = analyzeAccessibilityHtml({
      html: '<html lang="en"><head><title>Partial</title><meta name="viewport" content="width=device-width"></head><body><h1>Part</h1>',
      statusCode: 200,
      targetUrl: 'https://large.example.com/',
      capturedBytes: 262144,
      totalBodyBytes: 610000,
      htmlTruncated: true,
    });
    expect(truncated.overview.htmlTruncated).toBe(true);
    expect(truncated.overview.summaryDescription).toContain('256 KiB of 596 KiB analyzed');

    const httpErrorReport = analyzeAccessibilityHtml({
      html: '',
      statusCode: 503,
      targetUrl: 'https://down.example.com/',
    });
    expect(httpErrorReport.overview.counts.failedChecks).toBe(0);
    expect(httpErrorReport.coverage.staticHtml.status).toBe('not_tested');
    expect(httpErrorReport.checks.every((c) => c.outcome === 'not_tested')).toBe(true);
  });

  it('merges browser axe-core contrast/DOM findings + layout overflow and verifies axe-core vs static Cheerio comparison', async () => {
    const domHtml = `
      <!doctype html>
      <html lang="en">
        <head><title>Contrast Test</title><meta name="viewport" content="width=device-width, initial-scale=1"></head>
        <body>
          <main>
            <h1>Contrast</h1>
            <p style="color: #999999; background-color: #aaaaaa;">Very low contrast paragraph</p>
          </main>
        </body>
      </html>`;

    expect(typeof axe.source).toBe('string');
    expect(axe.source.length).toBeGreaterThan(100000);

    const browserAuditPayload = {
      engine: 'axe-core',
      engineVersion: axe.version || '4.14.1',
      violations: [
        {
          id: 'color-contrast',
          impact: 'serious',
          help: 'Elements must meet minimum color contrast ratio thresholds',
          description: 'Ensures contrast between foreground and background colors meets WCAG 2 AA threshold',
          helpUrl: 'https://dequeuniversity.com/rules/axe/4.11/color-contrast',
          tags: ['wcag2aa', 'wcag143'],
          nodeCount: 1,
          nodes: [
            {
              target: ['p'],
              html: '<p style="color: #999999; background-color: #aaaaaa;">Very low contrast paragraph</p>',
              failureSummary: 'Element has insufficient color contrast of 1.24 (foreground color: #999999, background color: #aaaaaa)',
            },
          ],
        },
      ],
      incomplete: [],
      passes: [
        {
          id: 'html-has-lang',
          help: '<html> element must have a lang attribute',
          description: 'Ensures every HTML document has a lang attribute',
          tags: ['wcag2a'],
          nodeCount: 1,
          nodes: [],
        },
      ],
    };

    const merged = analyzeAccessibilityHtml({
      html: domHtml,
      statusCode: 200,
      targetUrl: 'https://example.org/contrast',
      testingMethod: 'browser_rendered',
      browserAudit: browserAuditPayload,
      layoutMetrics: {
        viewportWidth: 360,
        contentWidthPx: 420,
        horizontalOverflowDetected: true,
        horizontalOverflowPx: 60,
      },
    });
    expect(merged.overview.testingMethod).toBe('browser_axe_core');
    const contrastCheck = merged.checks.find((c) => c.ruleId === 'color-contrast');
    const overflowCheck = merged.checks.find((c) => c.ruleId === 'horizontal-overflow-reflow');
    expect(contrastCheck?.outcome).toBe('failed');
    expect(contrastCheck?.elements?.[0]?.selector).toBe('p');
    expect(overflowCheck?.outcome).toBe('failed');

    // Verify validateBrowserPageInspectResult accepts runAccessibilityAudit contract & sanitizes accessibilityAudit
    const bpiTask = await TestingTask.create({
      clientId: clientA._id,
      serviceType: 'BROWSER_PAGE_INSPECT',
      targetUrl: 'https://example.org/contrast',
      targetRegion: 'Pakistan',
      executionLimit: 1,
      method: 'GET',
      estimatedCost: 12,
      status: 'assigned',
      assignedNodeId: node._id,
      browserPageInspect: {
        contractVersion: 1,
        viewport: { width: 360, height: 800, deviceScaleFactor: 2 },
        pageLoadTimeoutMs: 15000,
        maxTextBytes: 32768,
        captureScreenshot: false,
        runAccessibilityAudit: true,
      },
    });
    createdTaskIds.push(bpiTask._id);
    const bpiRoute = (await createRoutingSession({ taskId: bpiTask._id, nodeId: node._id, clientId: clientA._id })).session;
    await RoutingSession.updateOne({ _id: bpiRoute._id }, { startedAt: new Date(Date.now() - 2000), status: 'active' });
    bpiRoute.startedAt = new Date(Date.now() - 2000);
    const validated = await validateBrowserPageInspectResult(bpiTask, bpiRoute, {
      contractVersion: 1,
      serviceType: 'BROWSER_PAGE_INSPECT',
      taskId: String(bpiTask._id),
      routingSessionId: String(bpiRoute._id),
      nodeId: String(node._id),
      targetRegion: 'Pakistan',
      executedAt: new Date().toISOString(),
      success: true,
      successRate: 100,
      statusCode: 200,
      latencyMs: 180,
      bandwidthUsedMB: 0.05,
      uploadBandwidthMB: 0,
      packetLoss: null,
      resultData: {
        schemaVersion: 1,
        finalUrl: 'https://example.org/contrast',
        httpStatus: 200,
        pageTitle: 'Contrast Test',
        viewport: { width: 360, height: 800, deviceScaleFactor: 2 },
        textContent: 'Contrast',
        textSizeBytes: 8,
        screenshotArtifact: null,
        resourceCount: 1,
        blockedResourceCount: 0,
        transferredBytes: 1024,
        ttfbMs: 30,
        pageLoadTimeMs: 120,
        totalTimeMs: 180,
        accessibilityAudit: browserAuditPayload,
        pageInspection: { htmlSnapshot: domHtml },
        error: null,
      },
    });
    expect(validated.accessibilityAuditPayload?.engine).toBe('axe-core');
    expect(validated.rawHtmlSnapshot).toContain('Contrast Test');
  });

  it('persists accessibilityAudit across settleTaskResult, computes history diff & exports (PDF/HTML/MD/JSON/CSV), caches AI insight, and blocks unauthorized access', async () => {
    const createAndSettleStaticScan = async (html, targetUrl) => {
      const task = await TestingTask.create({
        clientId: clientA._id,
        serviceType: 'accessibility_testing',
        targetUrl,
        targetRegion: 'Pakistan',
        executionLimit: 1,
        method: 'GET',
        estimatedCost: 9,
        status: 'running',
        assignedNodeId: node._id,
      });
      createdTaskIds.push(task._id);
      await runTransaction((session) =>
        deductCredits({
          userId: clientA._id,
          taskId: task._id,
          amount: 9,
          description: `Reserve for ${task._id}`,
          idempotencyKey: `task-submission:${task._id}`,
          session,
        })
      );
      const route = (await createRoutingSession({ taskId: task._id, nodeId: node._id, clientId: clientA._id })).session;
      await RoutingSession.updateOne({ _id: route._id }, { status: 'active' });
      const settled = await settleTaskResult(route._id, {
        taskId: String(task._id),
        routingSessionId: String(route._id),
        nodeId: String(node._id),
        success: true,
        statusCode: 200,
        latencyMs: 210,
        bandwidthUsedMB: 0.03,
        uploadBandwidthMB: 0.005,
        successRate: 100,
        responseSizeBytes: Buffer.byteLength(html, 'utf8'),
        resultData: {
          executions: [
            {
              execution: 1,
              success: true,
              statusCode: 200,
              finalUrl: targetUrl,
              contentType: 'text/html; charset=utf-8',
              latencyMs: 210,
              responseSizeBytes: Buffer.byteLength(html, 'utf8'),
              serviceEvidence: {
                httpReachable: true,
                httpSuccess: true,
                hasHtmlLang: true,
                htmlLangValue: 'en',
                hasDocumentTitle: true,
                htmlSample: html,
              },
            },
          ],
        },
      });
      return { task, result: settled.taskResult };
    };

    const url = 'https://portal.example.org/checkout';
    const firstHtml = `<html lang=en><head><meta name=viewport content="width=device-width"><title>First</title></head><body><main><h1>Step 1</h1><img src="/icon.png"></main></body></html>`;
    const secondHtml = `<html lang=en><head><meta name=viewport content="width=device-width"><title>Second</title></head><body><main><h1>Step 2</h1><img src="/icon.png" alt="Fixed icon"><button></button></main></body></html>`;

    const firstScan = await createAndSettleStaticScan(firstHtml, url);
    expect(firstScan.result.accessibilityAudit?.schemaVersion).toBe(2);
    expect(firstScan.result.accessibilityAudit?.evidence?.sourceHtmlExcerpt).toContain('Step 1');
    // Raw htmlSample must NOT remain stored in TaskResult.resultData
    const firstExecEvidence = firstScan.result.resultData?.executions?.[0]?.serviceEvidence;
    expect(firstExecEvidence?.htmlSample).toBeUndefined();

    const secondScan = await createAndSettleStaticScan(secondHtml, url);

    // Authorization check: wrong client gets 403
    const forbiddenRes = buildMockRes();
    await getTaskById({ params: { id: String(secondScan.task._id) }, user: clientB }, forbiddenRes);
    expect(forbiddenRes.statusCode).toBe(403);

    // Owner getTaskById returns accessibilityReport + accessibilityHistory diff
    const ownerRes = buildMockRes();
    await getTaskById({ params: { id: String(secondScan.task._id) }, user: clientA }, ownerRes);
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.body.accessibilityReport?.overview?.counts?.failedChecks).toBe(1);
    expect(ownerRes.body.accessibilityHistory?.comparable).toBe(true);
    expect(ownerRes.body.accessibilityHistory?.resolved?.some((r) => r.ruleId === 'image-alt')).toBe(true);
    expect(ownerRes.body.accessibilityHistory?.newlyDetected?.some((r) => r.ruleId === 'button-name')).toBe(true);

    // Report exports: PDF, HTML, Markdown, JSON, CSV
    for (const fmt of ['pdf', 'html', 'md', 'json', 'csv']) {
      const exportRes = buildMockRes();
      await downloadTaskReport({ params: { id: String(secondScan.task._id) }, query: { format: fmt }, user: clientA }, exportRes);
      expect(exportRes.statusCode).toBe(200);
      if (fmt === 'pdf') {
        expect(exportRes.bufferBody?.toString('latin1', 0, 5)).toBe('%PDF-');
      } else if (fmt === 'html') {
        expect(exportRes.body).toContain('<!doctype html>');
        expect(exportRes.body).toContain('button');
      } else if (fmt === 'md') {
        expect(exportRes.body).toContain('# Website Accessibility Report');
      } else if (fmt === 'json') {
        const parsed = typeof exportRes.body === 'string' ? JSON.parse(exportRes.body) : exportRes.body;
        expect(Array.isArray(parsed.checks)).toBe(true);
        expect(parsed.overview?.testingMethod).toBe('static_html');
      } else if (fmt === 'csv') {
        expect(exportRes.body).toContain('ruleId');
        expect(exportRes.body).toContain('button-name');
      }
    }

    // AI Insight: fixes 10% completeness bug, caches accessibilityInsight on TaskResult
    const insight1 = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'ACCESSIBILITY_TESTING',
      targetId: String(secondScan.task._id),
    });
    expect(insight1.dataCompleteness?.scorePct).toBeGreaterThan(10);
    expect(insight1.dataCompleteness?.status).not.toBe('minimal');
    expect(insight1.measuredMetrics?.checkedRulesCount).toBeGreaterThan(5);

    const cachedDoc = await TaskResult.findById(secondScan.result._id).lean();
    expect(cachedDoc.accessibilityInsight?.summary).toBeTruthy();

    const insightCached = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'ACCESSIBILITY_TESTING',
      targetId: String(secondScan.task._id),
    });
    expect(insightCached.aiHealth?.cached).toBe(true);

    const insightForced = await generateClientServiceInsight({
      clientId: clientA._id,
      serviceType: 'ACCESSIBILITY_TESTING',
      targetId: String(secondScan.task._id),
      force: true,
    });
    expect(insightForced.aiHealth?.cached).not.toBe(true);
  });
});
