import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import {
  buildTaskActivitySeries,
  buildUnifiedRecentActivity,
  computeTaskSummaryMetrics,
  sanitizeCustomerText,
} from '../src/pages/client/clientDashboardView.js';

let server;
let AuthContext;
let CartContext;
let SocketContext;
let ClientDashboard;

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
  ClientDashboard = (await server.ssrLoadModule('/src/pages/client/ClientDashboard.jsx')).default;
});

after(async () => {
  await server?.close();
});

test('computeTaskSummaryMetrics never fabricates zero credits on wallet error and computes real success rate', () => {
  const errState = computeTaskSummaryMetrics({
    dashboard: null,
    tasks: [],
    wallet: null,
    loading: false,
    hasFinanceError: true,
    hasTaskError: true,
  });
  assert.equal(errState.availableCredits.value, 'Unavailable');
  assert.equal(errState.creditsConsumed.value, 'Unavailable');
  assert.equal(errState.completedTasks.value, 'Unavailable');
  assert.equal(errState.taskSuccessRate.value, 'Unavailable');

  const noOutcomes = computeTaskSummaryMetrics({
    dashboard: { availableCredits: 0, spentCredits: 0, completedTasks: 0, failedTasks: 0, totalTasks: 1 },
    tasks: [],
    wallet: { balance: 0, spentCredits: 0 },
    loading: false,
    hasFinanceError: false,
    hasTaskError: false,
  });
  assert.equal(noOutcomes.availableCredits.value, '0 credits');
  assert.equal(noOutcomes.taskSuccessRate.value, 'No data');

  const realStats = computeTaskSummaryMetrics({
    dashboard: { availableCredits: 420, spentCredits: 180, completedTasks: 9, failedTasks: 1, totalTasks: 11 },
    tasks: [],
    wallet: { balance: 420, spentCredits: 180 },
    loading: false,
    hasFinanceError: false,
    hasTaskError: false,
  });
  assert.equal(realStats.availableCredits.value, '420 credits');
  assert.equal(realStats.creditsConsumed.value, '180 credits');
  assert.equal(realStats.completedTasks.value, '9');
  assert.equal(realStats.taskSuccessRate.value, '90%');
});

test('buildTaskActivitySeries groups tasks across 14 UTC days and omits empty bars cleanly', () => {
  const ref = new Date('2026-12-08T00:00:00Z');
  const series = buildTaskActivitySeries(
    [
      { _id: '1', createdAt: '2026-12-08T10:00:00Z' },
      { _id: '2', createdAt: '2026-12-08T14:00:00Z' },
      { _id: '3', createdAt: '2026-12-05T08:00:00Z' },
    ],
    ref
  );
  assert.equal(series.days.length, 14);
  assert.equal(series.totalInPeriod, 3);
  assert.equal(series.hasActivity, true);
  assert.equal(series.timezoneLabel, 'UTC');
  assert.equal(series.days[13].count, 2);
  assert.equal(series.days[0].count, 0);

  const emptySeries = buildTaskActivitySeries([], ref);
  assert.equal(emptySeries.hasActivity, false);
  assert.equal(emptySeries.totalInPeriod, 0);
});

test('buildUnifiedRecentActivity merges and deduplicates events without exposing DB IDs or internal enums', () => {
  const oidTask = '507f1f77bcf86cd799439011';
  const oidOrder = '507f1f77bcf86cd799439022';
  const oidProj = '507f1f77bcf86cd799439033';

  const events = buildUnifiedRecentActivity({
    tasks: [
      {
        _id: oidTask,
        serviceType: 'PUBLIC_DATA_FETCH',
        targetUrl: 'https://example.com/pricing',
        status: 'settled',
        updatedAt: '2026-12-08T08:00:00Z',
      },
      {
        _id: '507f1f77bcf86cd799439019',
        serviceType: 'performance_testing',
        targetUrl: 'https://slow.example.org/app',
        status: 'failed',
        updatedAt: '2026-12-08T07:00:00Z',
      },
    ],
    notifications: [
      {
        _id: 'n1',
        type: 'task_status',
        relatedType: 'task',
        relatedId: oidTask,
        title: 'Task Update',
        message: `Task ${oidTask} settled for PUBLIC_DATA_FETCH`,
        createdAt: '2026-12-08T08:00:05Z',
      },
      {
        _id: 'n2',
        type: 'monitor_outage',
        relatedType: 'uptime_monitor',
        relatedId: '507f1f77bcf86cd799439044',
        title: 'Uptime outage',
        message: 'api.example.com failed TLS check in US',
        createdAt: '2026-12-08T09:00:00Z',
      },
      {
        _id: 'n3',
        type: 'topup_status',
        relatedType: 'topup',
        relatedId: '507f1f77bcf86cd799439055',
        title: 'Top-up approved',
        message: 'Added 500 credits to your wallet',
        createdAt: '2026-12-08T06:00:00Z',
      },
    ],
    transactions: [
      {
        _id: 't1',
        category: 'topup',
        type: 'credit',
        amount: 500,
        description: 'Top-up approved (+500 credits)',
        createdAt: '2026-12-08T06:00:10Z',
      },
      {
        _id: 't2',
        category: 'marketplace_order',
        orderId: oidOrder,
        amount: 120,
        description: `Marketplace order ${oidOrder} completed`,
        createdAt: '2026-12-08T05:00:00Z',
      },
    ],
    projects: [
      {
        _id: oidProj,
        title: 'Competitor Pricing Q4',
        status: 'completed',
        latestReportAt: '2026-12-08T10:00:00Z',
      },
    ],
    limit: 5,
  });

  assert.equal(events.length, 5);
  assert.deepEqual(
    events.map((e) => e.title),
    [
      'Report generated',
      'Monitoring alert',
      'Task completed',
      'Task failed',
      'Credit purchase',
    ]
  );

  for (const ev of events) {
    assert.ok(!/\b[0-9a-f]{24}\b/.test(ev.title), `Unexpected ObjectId in title: ${ev.title}`);
    assert.ok(!/\b[0-9a-f]{24}\b/.test(ev.secondary), `Unexpected ObjectId in secondary: ${ev.secondary}`);
    assert.ok(!ev.secondary.includes('PUBLIC_DATA_FETCH'), `Raw enum leaked: ${ev.secondary}`);
  }

  assert.equal(sanitizeCustomerText('PUBLIC_DATA_FETCH 507f1f77bcf86cd799439011'), 'Public data research');
});

test('ClientDashboard renders compact 5-section overview without legacy clutter sections', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      AuthContext.Provider,
      {
        value: {
          user: { _id: 'u1', name: 'Test Client', email: 'client@example.com', role: 'platform_client', isVerified: true },
          isAuthenticated: true,
          authLoading: false,
          logout: () => {},
        },
      },
      React.createElement(
        SocketContext.Provider,
        { value: { socket: null, connected: false } },
        React.createElement(
          CartContext.Provider,
          { value: { itemCount: 0 } },
          React.createElement(
            MemoryRouter,
            { initialEntries: ['/client/dashboard'] },
            React.createElement(
              Routes,
              null,
              React.createElement(Route, { path: '/client/dashboard', element: React.createElement(ClientDashboard) })
            )
          )
        )
      )
    )
  );

  assert.ok(html.includes('Manage your research and monitoring activity.'));
  assert.ok(html.includes('New Task'));
  assert.ok(html.includes('Available Credits'));
  assert.ok(html.includes('Credits Consumed'));
  assert.ok(html.includes('Completed Tasks'));
  assert.ok(html.includes('Task Success Rate'));
  assert.ok(html.includes('New Project'));
  assert.ok(html.includes('Open AI Agent'));
  assert.ok(html.includes('Add Credits'));
  assert.ok(html.includes('Task Activity'));
  assert.ok(html.includes('Recent Activity'));
  assert.ok(!html.includes('Service Status &amp; Allocation'));
  assert.ok(!html.includes('ANALYTICAL FALLBACK'));
  assert.ok(!html.includes('ML PRIMARY'));
  assert.ok(!html.includes('Recent Results'));
  assert.ok(!html.includes('Recent Transactions'));
  assert.ok(!html.includes('ps-card-decor'));
});
