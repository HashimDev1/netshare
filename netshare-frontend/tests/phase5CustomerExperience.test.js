import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter } from 'react-router-dom';
import { parseInlineTokens, parseMarkdownBlocks } from '../src/pages/client/intelligenceMarkdown.js';

let server;
let IntelligenceMarkdownRenderer;
let TabsModule;
let ResultEvidence;
let MonitorEvidence;
let RegionAvailabilityPanel;

before(async () => {
  server = await createServer({
    configFile: false,
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    plugins: [react()],
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
  });
  IntelligenceMarkdownRenderer = (await server.ssrLoadModule('/src/components/client/IntelligenceMarkdownRenderer.jsx')).default;
  TabsModule = await server.ssrLoadModule('/src/components/client/IntelligenceWorkspaceTabs.jsx');
  ({ ResultEvidence, MonitorEvidence } = await server.ssrLoadModule('/src/pages/client/ResultEvidence.jsx'));
  RegionAvailabilityPanel = (await server.ssrLoadModule('/src/components/client/RegionAvailabilityPanel.jsx')).default;
});

after(async () => {
  await server?.close();
});

test('Phase 5 Markdown: parses and renders clickable citations [S1], strikethrough, task lists, nested lists & safe images', () => {
  const md = [
    'Verified price dropped ~~PKR 5,000~~ to **PKR 4,250** [S1].',
    '',
    '- [x] Checked SSL trust',
    '  - [ ] Verify HSTS header',
    '',
    '![Product Photo](https://cdn.example.com/item.png)',
    '![Blocked](javascript:alert(1))',
    '',
    '---',
  ].join('\n');

  const inline = parseInlineTokens('Verified price [S1] and ~~old~~');
  assert.equal(inline.some(t => t.type === 'citation' && t.ref === 'S1'), true);
  assert.equal(inline.some(t => t.type === 'strike' && t.value === 'old'), true);

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.some(b => b.type === 'hr'), true);
  const ul = blocks.find(b => b.type === 'ul');
  assert.equal(ul.structuredItems[0].checked, true);
  assert.equal(ul.structuredItems[0].children[0].checked, false);

  const html = renderToStaticMarkup(
    React.createElement(IntelligenceMarkdownRenderer, {
      content: md,
      onCitationClick: () => {},
    })
  );
  assert.ok(html.includes('ns-ai-citation-pill'));
  assert.ok(html.includes('<del>PKR 5,000</del>'));
  assert.ok(html.includes('https://cdn.example.com/item.png'));
  assert.equal(html.includes('javascript:alert(1)'), false);
});

test('Phase 5 Workspace Tabs: renders Overview, Progress, Services, Findings, Alerts, History, and Historical views', () => {
  const { OverviewTab, ProgressTab, ServicesTab, FindingsTab, AlertsTab, HistoryTab, HistoricalTab } = TabsModule;

  const markup = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement('div', null,
        React.createElement(OverviewTab, {
          project: { _id: 'p1', title: 'Test Project', objective: 'Compare', startUrl: 'https://example.com', targetRegion: 'Pakistan', collectionMode: 'controlled', maxPages: 10, maxCreditBudget: 100, spentCredits: 10 },
          frontierStats: { total: 4, selected: 1, failed: 0 },
          documents: [{ _id: 'd1' }],
          exportsList: [],
          researchState: { label: 'Ready' },
          onSaveSchedule: () => {},
          busyAction: '',
          onNavigate: () => {},
          onGenerateExport: () => {},
        }),
        React.createElement(ProgressTab, {
          project: { status: 'completed' },
          frontierStats: { collected: 2, total: 4, queuedOrRunning: 0 },
          pendingApprovals: [],
          liveActivities: [{ label: 'Collected 2 pages', status: 'completed', toolName: 'CollectWebPage' }],
          tasks: [{ status: 'settled' }],
        }),
        React.createElement(ServicesTab, {
          tasks: [{ taskId: 't1', service: 'performance_testing', targetUrl: 'https://example.com', region: 'Pakistan', status: 'settled', estimatedCost: 2 }],
          evidenceLayer: { performanceSummaries: [{ taskId: 't1', targetUrl: 'https://example.com', metrics: { averageLatencyMs: 140, p95LatencyMs: 210, averageTtfbMs: 50 } }], accessibilityAudits: [], localizationAudits: [] },
        }),
        React.createElement(FindingsTab, {
          mergedReportAnalysis: { keyFindings: [{ ref: 'S1', finding: 'Verified fact', citationUrl: 'https://example.com' }] },
          latestAssistantMsg: { structuredEvidence: { interpretations: ['Clear trend'] } },
          evidenceLayer: { products: [], uptimeSummaries: [] },
          onNavigate: () => {},
        }),
        React.createElement(AlertsTab, {
          alertsData: { signals: [{ id: 'a1', severity: 'warning', title: 'SSL Expiring', message: '4 days left', link: '/client/ssl-monitors/1' }], notifications: [] },
          alertsLoading: false,
          alertsError: '',
          onRefresh: () => {},
          onMarkRead: () => {},
        }),
        React.createElement(HistoryTab, {
          sessionsList: [{ _id: 's1', title: 'Initial Thread', messageCount: 2, runStatus: 'completed', updatedAt: new Date().toISOString() }],
          approvals: [{ _id: 'ap1', title: 'Collect Seed', actionType: 'collect_page', estimatedCredits: 4, status: 'approved', createdAt: new Date().toISOString() }],
          onSelectSession: () => {},
        }),
        React.createElement(HistoricalTab, {
          projectId: 'p1',
          otherProjects: [{ _id: 'p2', title: 'Baseline Study', seedDomain: 'example.com' }],
          compareProjectId: 'p2',
          onChangeCompareProjectId: () => {},
          onRunCompare: () => {},
          compareBusy: false,
          compareError: '',
          docComparison: { agreements: ['Both cite example.com'], disagreements: [] },
          historicalChanges: { internalChanges: [{ url: 'https://example.com', previousHash: 'aaaa1111bbbb', latestHash: 'cccc2222dddd', previousWordCount: 10, latestWordCount: 15 }], crossProjectDiffs: [] },
        })
      )
    )
  );

  assert.ok(markup.includes('Pause') || markup.includes('Investigation Schedule'));
  assert.ok(markup.includes('Collected 2 pages'));
  assert.ok(markup.includes('Performance: https://example.com'));
  assert.ok(markup.includes('Verified fact'));
  assert.ok(markup.includes('SSL Expiring'));
  assert.ok(markup.includes('Initial Thread'));
  assert.ok(markup.includes('Internal Re-Collection Deltas (1)'));
});

test('Phase 5 Visualizations: renders Accessibility progress, Localization KPIs, SSL validity bar, Content latency chart, and Regional capacity chart', () => {
  const a11yHtml = renderToStaticMarkup(
    React.createElement(ResultEvidence, {
      task: { serviceType: 'accessibility_testing', status: 'settled', targetRegion: 'Pakistan' },
      evidence: {
        hasResult: true,
        httpStatus: 200,
        success: true,
        metrics: {},
        executions: [{ execution: 1, success: true, statusCode: 200, serviceEvidence: { hasHtmlLang: true, hasDocumentTitle: true, hasMainLandmark: false, hasViewportMeta: true, hasH1Heading: false, imageCount: 2, imagesMissingAlt: 1 } }],
        tun: { samples: 0 },
      },
    })
  );
  assert.ok(a11yHtml.includes('Static Structural Checks Passed (3 / 5)'));

  const l10nHtml = renderToStaticMarkup(
    React.createElement(ResultEvidence, {
      task: { serviceType: 'localization_testing', status: 'settled', targetRegion: 'Pakistan' },
      evidence: {
        hasResult: true,
        httpStatus: 200,
        languages: ['ur-PK'],
        metrics: {},
        executions: [{ execution: 1, serviceEvidence: { contentLanguage: 'ur-PK', htmlLanguage: 'ur-PK', textDirection: 'rtl', hreflangCount: 3, hreflangLocales: ['ur-PK', 'en-PK', 'en-US'] } }],
        tun: { samples: 0 },
      },
    })
  );
  assert.ok(l10nHtml.includes('Hreflang alternates'));
  assert.ok(l10nHtml.includes('Text direction'));

  const sslHtml = renderToStaticMarkup(
    React.createElement(ResultEvidence, {
      task: { serviceType: 'SSL_CERTIFICATE_CHECK', status: 'settled' },
      evidence: {
        hasResult: true,
        httpStatus: 200,
        metrics: {},
        sslCheck: { hostname: 'example.com', trusted: true, daysRemaining: 45, tlsHandshakeMs: 32, tlsProtocol: 'TLSv1.3' },
        executions: [],
        tun: { samples: 0 },
      },
    })
  );
  assert.ok(sslHtml.includes('Certificate Remaining Validity'));
  assert.ok(sslHtml.includes('Leaf X.509 certificate'));

  const contentMonitorHtml = renderToStaticMarkup(
    React.createElement(MonitorEvidence, {
      kind: 'content',
      data: {
        summary: {},
        runs: [
          { sequence: 1, status: 'first_observation', responseLatencyMs: 90, completedAt: new Date().toISOString() },
          { sequence: 2, status: 'changed', responseLatencyMs: 110, completedAt: new Date().toISOString() },
        ],
      },
    })
  );
  assert.ok(contentMonitorHtml.includes('Content probe latency'));

  const regionHtml = renderToStaticMarkup(
    React.createElement(RegionAvailabilityPanel, {
      availability: [
        { countryName: 'Pakistan', countryCode: 'PK', available: true, onlineNodes: 4, eligibleNodes: 3, availableSlots: 6, averageLatencyMs: 42, averageReliability: 99 },
        { countryName: 'Germany', countryCode: 'DE', available: true, onlineNodes: 2, eligibleNodes: 2, availableSlots: 4, averageLatencyMs: 65, averageReliability: 98 },
      ],
      summary: { totalOnlineNodes: 6, totalEligibleNodes: 5, totalBusyNodes: 0, countriesWithAvailableNodes: 2 },
      loading: false,
      compact: false,
    })
  );
  assert.ok(regionHtml.includes('Regional Node Capacity Comparison (2 regions)'));
});
