import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter } from 'react-router-dom';

let server;
let AuthContext;
let CartContext;
let SocketContext;
let ClientLayout;
let IntelligenceDashboard;
let UniversalAgentWorkspace;
let IntelligenceWorkspace;
let InfrastructureIntegrationsPanel;
let apiMod;

const fakeAuthValue = {
  user: { _id: 'u1', name: 'Test Customer', role: 'platform_client', email: 'c@netshare.test' },
  token: 'tok-test',
  loading: false,
  logout: () => {},
};

const fakeCartValue = {
  cart: null,
  itemCount: 2,
  loading: false,
  error: '',
  refreshCart: async () => null,
};

const fakeSocketValue = {
  socket: null,
  isConnected: false,
};

const renderWithProviders = (element, initialRoute = '/client/agent') =>
  renderToStaticMarkup(
    React.createElement(
      AuthContext.Provider,
      { value: fakeAuthValue },
      React.createElement(
        SocketContext.Provider,
        { value: fakeSocketValue },
        React.createElement(
          CartContext.Provider,
          { value: fakeCartValue },
          React.createElement(MemoryRouter, { initialEntries: [initialRoute] }, element)
        )
      )
    )
  );

before(async () => {
  server = await createServer({
    configFile: false,
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    plugins: [react()],
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
  });
  ({ AuthContext } = await server.ssrLoadModule('/src/context/authState.js'));
  ({ CartContext } = await server.ssrLoadModule('/src/context/cartState.js'));
  ({ SocketContext } = await server.ssrLoadModule('/src/context/socketState.js'));
  ClientLayout = (await server.ssrLoadModule('/src/layouts/ClientLayout.jsx')).default;
  IntelligenceDashboard = (await server.ssrLoadModule('/src/pages/client/IntelligenceDashboard.jsx')).default;
  UniversalAgentWorkspace = (await server.ssrLoadModule('/src/pages/client/UniversalAgentWorkspace.jsx')).default;
  IntelligenceWorkspace = (await server.ssrLoadModule('/src/pages/client/IntelligenceWorkspace.jsx')).default;
  InfrastructureIntegrationsPanel = (await server.ssrLoadModule('/src/components/admin/InfrastructureIntegrationsPanel.jsx')).default;
  apiMod = await server.ssrLoadModule('/src/api/intelligenceApi.js');
});

after(async () => {
  await server?.close();
});

test('Universal API Client exports project update & global agent session helpers', () => {
  for (const fn of [
    'updateIntelligenceProject',
    'listUniversalAgentSessions',
    'createUniversalAgentSession',
    'getUniversalAgentSession',
    'updateUniversalAgentSession',
    'deleteUniversalAgentSession',
    'askUniversalAgent',
    'askUniversalAgentStream',
    'cancelUniversalAgent',
    'suggestMatchingProjects',
  ]) {
    assert.equal(typeof apiMod[fn], 'function', `Expected ${fn} to be exported`);
  }
});

test('ClientLayout renders restructured navigation including Overview, Projects, AI Agent, Monitoring, and Reports & Evidence', () => {
  const html = renderWithProviders(
    React.createElement(ClientLayout, { pageTitle: 'Projects' }, React.createElement('div', null, 'Body')),
    '/client/intelligence'
  );
  assert.ok(html.includes('Overview'));
  assert.ok(html.includes('Projects'));
  assert.ok(html.includes('AI Agent'));
  assert.ok(html.includes('/client/agent'));
  assert.ok(html.includes('Intelligence Services'));
  assert.ok(html.includes('Monitoring'));
  assert.ok(html.includes('Reports &amp; Evidence') || html.includes('Reports & Evidence'));
  assert.ok(html.includes('Notifications'));
  assert.ok(html.includes('Wallet &amp; Billing') || html.includes('Wallet & Billing'));
  assert.ok(html.includes('Settings'));
});

test('UniversalAgentWorkspace renders left conversation sidebar, Back to Workspace, starters, and composer', () => {
  const html = renderWithProviders(
    React.createElement(UniversalAgentWorkspace),
    '/client/agent'
  );
  assert.ok(html.includes('full-bleed'));
  assert.ok(html.includes('Back to Workspace'));
  assert.ok(html.includes('New Chat'));
  assert.ok(html.includes('Attach project'));
  assert.ok(html.includes('Research a website'));
  assert.ok(html.includes('Compare product prices'));
  assert.ok(!html.includes('client-topbar-right'));
});

test('IntelligenceDashboard renders clean project-focused landing view and supports New Project modal', () => {
  const html = renderWithProviders(
    React.createElement(IntelligenceDashboard),
    '/client/intelligence'
  );
  assert.ok(html.includes('Projects'));
  assert.ok(html.includes('Manage intelligence projects and continue research.'));
  assert.ok(html.includes('New Project'));
  assert.ok(html.includes('Open AI Agent'));
  assert.ok(html.includes('Search projects...'));
  assert.ok(html.includes('All Statuses'));
  assert.ok(html.includes('All Categories'));
  // Clutter removed from main Intelligence landing view
  assert.ok(!html.includes('Eligible Nodes Online'));
  assert.ok(!html.includes('Verified Regions'));
  assert.ok(!html.includes('What do you want to investigate?'));
  assert.ok(!html.includes('Website Health'));
  assert.ok(!html.includes('Business Monitoring'));
  assert.ok(!html.includes('Stored project analysis uses 0 node credits'));
  assert.ok(!html.includes('Direct Intelligence Tools'));
  assert.ok(!html.includes('client-topbar-right'));

  // /client/intelligence/new opens the New Intelligence Project modal
  const modalHtml = renderWithProviders(
    React.createElement(IntelligenceDashboard, { initialCreateOpen: true }),
    '/client/intelligence/new'
  );
  assert.ok(modalHtml.includes('New Intelligence Project'));
  assert.ok(modalHtml.includes('role="dialog"'));
  assert.ok(modalHtml.includes('Research'));
  assert.ok(modalHtml.includes('Compare'));
  assert.ok(modalHtml.includes('Monitor'));
  assert.ok(modalHtml.includes('Inspect'));
  assert.ok(typeof IntelligenceWorkspace === 'function');
});

test('intelligenceView helpers support all 4 composer modes, next actions, and customer activity', async () => {
  const view = await server.ssrLoadModule('/src/pages/client/intelligenceView.js');

  const researchUrlPlan = view.buildInvestigationPlanRoute({
    mode: 'research',
    objective: 'Investigate public docs',
    startUrl: 'https://example.com',
  });
  assert.equal(researchUrlPlan.kind, 'create_project');

  const comparePlan = view.buildInvestigationPlanRoute({
    mode: 'compare',
    objective: 'Compare pricing',
    compareUrls: ['https://a.example.com', 'https://b.example.com'],
    selectedProjectIds: ['p1', 'p2'],
    targetRegion: 'Pakistan',
  });
  assert.equal(comparePlan.kind, 'agent');
  assert.ok(comparePlan.to.includes('importProjectIds=p1%2Cp2'));
  assert.ok(comparePlan.prompt.includes('https://a.example.com'));
  assert.ok(comparePlan.prompt.includes('https://b.example.com'));

  const monitorPlan = view.buildInvestigationPlanRoute({
    mode: 'monitor',
    startUrl: 'https://shop.example.com/item',
    targetRegion: 'Pakistan',
    monitorService: 'ecommerce',
    monitorIntervalMinutes: 60,
    monitorMaxRuns: 24,
    monitorCreditBudget: 120,
  });
  assert.equal(monitorPlan.kind, 'navigate');
  assert.ok(monitorPlan.to.startsWith('/client/ecommerce-monitors/new?'));

  const inspectPlan = view.buildInvestigationPlanRoute({
    mode: 'inspect',
    startUrl: 'https://example.com',
    targetRegion: 'Pakistan',
    inspectService: 'PUBLIC_DATA_FETCH',
  });
  assert.equal(inspectPlan.kind, 'navigate');
  assert.ok(inspectPlan.to.includes('/client/submit-task?serviceType=PUBLIC_DATA_FETCH'));

  const nextEcommerce = view.deriveProjectNextAction({
    _id: 'p1',
    category: 'market_pricing',
    objective: 'Track laptop prices on retail store',
    collectedDocumentsCount: 1,
    displayStatus: 'Completed',
  });
  assert.ok(nextEcommerce.text.includes('product listing pages'));

  const activity = view.formatRecentCustomerActivity({
    projects: [{ _id: 'p1', title: 'Store Audit', displayStatus: 'Completed', collectedDocumentsCount: 4, updatedAt: '2026-12-06T12:00:00Z' }],
    recentExports: [{ exportId: 'e1', projectId: 'p1', format: 'pdf', filename: 'netshare_raw_internal_123.pdf', createdAt: '2026-12-06T13:00:00Z' }],
  });
  assert.equal(activity[0].title, 'Report generated');
  assert.ok(!activity[0].title.includes('netshare_raw_internal_123.pdf'));
});

test('ClientLayout scopes topbar-right controls per route need', () => {
  const dashboardHtml = renderWithProviders(
    React.createElement(ClientLayout, { pageTitle: 'Dashboard' }, React.createElement('div', null, 'Body')),
    '/client/dashboard'
  );
  assert.ok(dashboardHtml.includes('client-topbar-right'));
  assert.ok(dashboardHtml.includes('Submit Task'));

  const marketHtml = renderWithProviders(
    React.createElement(ClientLayout, { pageTitle: 'Marketplace' }, React.createElement('div', null, 'Body')),
    '/client/marketplace'
  );
  assert.ok(marketHtml.includes('client-topbar-right'));
  assert.ok(marketHtml.includes('client-cart-pill'));
  assert.ok(!marketHtml.includes('client-profile-trigger'));

  const resultsHtml = renderWithProviders(
    React.createElement(ClientLayout, { pageTitle: 'Task Results' }, React.createElement('div', null, 'Body')),
    '/client/results'
  );
  assert.ok(!resultsHtml.includes('client-topbar-right'));
});

test('InfrastructureIntegrationsPanel renders TURN, Redis, ML, and SMTP cards with admin actions', () => {
  const items = [
    {
      id: 'webrtc_turn',
      name: 'WebRTC TURN Relay',
      status: 'available',
      health: 'healthy',
      statusLabel: 'Relay Verified (coturn)',
      detail: 'TURN relay allocation and DataChannel verified.',
      diagnostics: { provider: 'coturn', status: 'relay_verified', observedConnectionTypes: ['direct', 'relay'] },
    },
    {
      id: 'task_queue',
      name: 'Redis Task Queue',
      status: 'available',
      health: 'healthy',
      statusLabel: 'Connected (Redis BullMQ)',
      detail: 'Redis BullMQ active at 127.0.0.1:6379.',
      diagnostics: { connected: true, provider: 'redis-bullmq', workerRunning: true, counts: { pending: 1, active: 0, failed: 0 } },
    },
    {
      id: 'ml_allocation',
      name: 'ML Node Ranking',
      status: 'available',
      health: 'healthy',
      statusLabel: 'Connected (RandomForestRegressor)',
      detail: 'Python ML microservice ready.',
      diagnostics: { lastRankingEngine: 'ml_service', probe: { modelLoaded: true, modelType: 'RandomForestRegressor', modelVersion: '1.0.0-synthetic-validated', latencyMs: 12 }, breaker: { state: 'CLOSED' } },
    },
    {
      id: 'email_smtp',
      name: 'Email Delivery (SMTP)',
      status: 'available',
      health: 'healthy',
      statusLabel: 'Development Capture (Mailpit)',
      detail: 'Mailpit SMTP capture verified at 127.0.0.1:1025.',
      diagnostics: { mode: 'development_capture', lastVerificationOk: true, acceptedCount: 2, failedCount: 0 },
    },
  ];
  const html = renderToStaticMarkup(React.createElement(InfrastructureIntegrationsPanel, { isAdmin: true, items }));
  assert.ok(html.includes('WebRTC TURN Relay'));
  assert.ok(html.includes('Redis Task Queue'));
  assert.ok(html.includes('ML Node Ranking'));
  assert.ok(html.includes('Email Delivery (SMTP)'));
  assert.ok(html.includes('Test TURN'));
  assert.ok(html.includes('Test Redis'));
  assert.ok(html.includes('Test ML'));
  assert.ok(html.includes('Send Test Email'));
});
