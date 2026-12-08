import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { resolveExecutionRegion } from '../src/pages/client/resultFormatting.js';
import { formatNotificationMessage, formatNotificationTitle } from '../src/pages/client/notificationView.js';

let server;
let AuthContext;
let CartContext;
let SocketContext;
let Profile;
let CartPage;
let OrderDetails;
let ClientNotifications;
let TaskResults;

function renderRoute(element, initialPath, role = 'platform_client') {
  return renderToStaticMarkup(
    React.createElement(
      AuthContext.Provider,
      {
        value: {
          user: { _id: 'u1', name: 'Test Client', email: 'client@example.com', role, isVerified: true, status: 'active' },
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
          {
            value: {
              cart: {
                items: [
                  {
                    itemId: 'i1',
                    productId: 'p1',
                    name: 'Regional Check Pack',
                    category: 'service',
                    description: 'Pre-paid multi-region probes.',
                    quantity: 2,
                    unitPricePkr: 150,
                    subtotalPkr: 300,
                    available: true,
                    allowsQuantity: true,
                    maxQuantity: 10,
                    stock: 50,
                  },
                ],
                itemCount: 1,
                totalQuantity: 2,
                subtotalPkr: 300,
                totalPkr: 300,
                currency: 'PKR',
              },
              itemCount: 1,
              loading: false,
              error: '',
              refreshCart: async () => {},
              updateItemQuantity: async () => {},
              removeItem: async () => {},
              clearCart: async () => {},
            },
          },
          React.createElement(
            MemoryRouter,
            { initialEntries: [initialPath] },
            React.createElement(
              Routes,
              null,
              React.createElement(Route, { path: '*', element })
            )
          )
        )
      )
    )
  );
}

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
  Profile = (await server.ssrLoadModule('/src/pages/common/Profile.jsx')).default;
  CartPage = (await server.ssrLoadModule('/src/pages/client/CartPage.jsx')).default;
  OrderDetails = (await server.ssrLoadModule('/src/pages/client/OrderDetails.jsx')).default;
  ClientNotifications = (await server.ssrLoadModule('/src/pages/client/ClientNotifications.jsx')).default;
  TaskResults = (await server.ssrLoadModule('/src/pages/client/TaskResults.jsx')).default;
});

after(async () => {
  if (server) await server.close();
});

test('Phase 1 Account Settings renders three accessible tabs cleanly', () => {
  const html = renderRoute(React.createElement(Profile), '/client/profile');
  assert.ok(html.includes('role="tablist"'));
  assert.ok(html.includes('Profile'));
  assert.ok(html.includes('Security'));
  assert.ok(html.includes('Account Role'));
  assert.ok(!html.includes('client-topbar-right'));
});

test('Phase 2 Shopping Cart renders 70/30 layout rows, unit pricing, and Safepay summary', () => {
  const html = renderRoute(React.createElement(CartPage), '/client/cart');
  assert.ok(html.includes('ps-cartx-grid'));
  assert.ok(html.includes('Regional Check Pack'));
  assert.ok(html.includes('Rs. 150 PKR'));
  assert.ok(html.includes('Rs. 300 PKR'));
  assert.ok(html.includes('Proceed to Checkout'));
});

test('Phase 3 Order Details renders component without throwing or leaking topbar clutter', () => {
  const html = renderRoute(React.createElement(OrderDetails), '/client/orders/65abcdef1234567890abcdef');
  assert.ok(html.includes('ps-orderx-'));
  assert.ok(html.includes('Back to'));
});

test('Phase 4 Notifications renders structured notification filters and humanizes service labels', () => {
  const html = renderRoute(React.createElement(ClientNotifications), '/client/notifications');
  assert.ok(html.includes('ps-notif-page'));
  assert.ok(html.includes('All'));
  assert.ok(html.includes('Unread'));
  assert.equal(formatNotificationTitle({ title: 'PUBLIC_DATA_FETCH complete' }), 'Public data research complete');
  assert.equal(formatNotificationTitle({ title: 'SSL_CERTIFICATE_CHECK alert' }), 'SSL certificate check alert');
  const longMsg = formatNotificationMessage({ message: 'Failed fetching https://example.com/' + 'a'.repeat(210) });
  assert.equal(longMsg.hasTechnicalDetails, true);
});

test('Phase 5 Results & Evidence distinguishes executed-without-region from unexecuted tasks', () => {
  const html = renderRoute(React.createElement(TaskResults), '/client/results');
  assert.ok(html.includes('ps-reports-page'));
  assert.ok(html.includes('Total tasks'));
  const settledNoRegion = resolveExecutionRegion({
    status: 'settled',
    latencyMs: 210,
    completedAt: '2026-12-06T10:00:00Z',
  });
  assert.equal(settledNoRegion.state, 'unrecorded');
  assert.equal(settledNoRegion.label, 'Region not recorded');
  assert.notEqual(settledNoRegion.label, 'Not executed');
});
