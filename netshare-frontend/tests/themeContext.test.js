import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter } from 'react-router-dom';

let server;
let themeState;
let ThemeProvider;
let ThemeToggle;
let LandingPage;
let ClientLayout;
let NodeLayout;
let AdminLayout;
let Login;
let AuthContext;
let CartContext;
let SocketContext;

const fakeAuthValue = {
  user: { _id: 'u1', name: 'Test User', role: 'platform_client', email: 'test@netshare.local' },
  token: 'tok-test',
  loading: false,
  login: () => true,
  logout: () => {},
};

const fakeCartValue = {
  cart: null,
  itemCount: 0,
  loading: false,
  error: '',
  refreshCart: async () => null,
};

const fakeSocketValue = {
  socket: null,
  isConnected: false,
  emit: () => {},
  on: () => () => {},
};

function renderWithProviders(element, route = '/') {
  return renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: [route] },
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          AuthContext.Provider,
          { value: fakeAuthValue },
          React.createElement(
            SocketContext.Provider,
            { value: fakeSocketValue },
            React.createElement(
              CartContext.Provider,
              { value: fakeCartValue },
              element
            )
          )
        )
      )
    )
  );
}

before(async () => {
  server = await createServer({
    root: path.resolve('f:/NetshareCode/NetshareCode/netshare-frontend'),
    plugins: [react()],
    server: { middlewareMode: true },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    logLevel: 'error',
  });

  themeState = await server.ssrLoadModule('/src/context/themeState.js');
  const themeMod = await server.ssrLoadModule('/src/context/ThemeContext.jsx');
  ThemeProvider = themeMod.ThemeProvider;
  ThemeToggle = (await server.ssrLoadModule('/src/components/common/ThemeToggle.jsx')).default;
  LandingPage = (await server.ssrLoadModule('/src/pages/LandingPage.jsx')).default;
  ClientLayout = (await server.ssrLoadModule('/src/layouts/ClientLayout.jsx')).default;
  NodeLayout = (await server.ssrLoadModule('/src/layouts/NodeLayout.jsx')).default;
  AdminLayout = (await server.ssrLoadModule('/src/layouts/AdminLayout.jsx')).default;
  Login = (await server.ssrLoadModule('/src/pages/auth/Login.jsx')).default;
  AuthContext = (await server.ssrLoadModule('/src/context/authState.js')).AuthContext;
  CartContext = (await server.ssrLoadModule('/src/context/cartState.js')).CartContext;
  SocketContext = (await server.ssrLoadModule('/src/context/socketState.js')).SocketContext;
});

after(async () => {
  await server?.close();
});

test('themeState helpers remain SSR-safe and persist valid themes only', () => {
  assert.equal(themeState.getInitialTheme(), 'dark');
  assert.equal(themeState.normalizeTheme('light'), 'light');
  assert.equal(themeState.normalizeTheme('sepia', 'dark'), 'dark');

  const store = new Map();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    },
  };
  globalThis.document = {
    documentElement: {
      dataset: {},
      style: {},
    },
  };

  try {
    const applied = themeState.applyThemeToDocument('light');
    assert.equal(applied, 'light');
    assert.equal(globalThis.document.documentElement.dataset.theme, 'light');
    assert.equal(globalThis.document.documentElement.style.colorScheme, 'light');
    assert.equal(store.get(themeState.THEME_STORAGE_KEY), 'light');
    assert.equal(themeState.getInitialTheme(), 'light');

    const fallback = themeState.applyThemeToDocument('unexpected');
    assert.equal(fallback, 'dark');
    assert.equal(globalThis.document.documentElement.dataset.theme, 'dark');
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test('ThemeToggle renders accessible toggle markup across public, client, node, and admin shells', () => {
  const toggleHtml = renderWithProviders(React.createElement(ThemeToggle));
  assert.match(toggleHtml, /data-theme-toggle="dark"/);
  assert.match(toggleHtml, /Switch to light theme/);

  const landingHtml = renderWithProviders(React.createElement(LandingPage), '/');
  assert.match(landingHtml, /data-theme-toggle="dark"/);

  const loginHtml = renderWithProviders(React.createElement(Login), '/login');
  assert.match(loginHtml, /data-theme-toggle="dark"/);

  const clientHtml = renderWithProviders(
    React.createElement(ClientLayout, { pageTitle: 'Overview' }, React.createElement('div', null, 'Body')),
    '/client/dashboard'
  );
  assert.match(clientHtml, /data-theme-toggle="dark"/);

  const nodeHtml = renderWithProviders(
    React.createElement(NodeLayout, { pageTitle: 'Node' }, React.createElement('div', null, 'Node Body')),
    '/node/dashboard'
  );
  assert.match(nodeHtml, /data-theme-toggle="dark"/);

  const adminHtml = renderWithProviders(
    React.createElement(AdminLayout, null, React.createElement('div', null, 'Admin Body')),
    '/admin/dashboard'
  );
  assert.match(adminHtml, /data-theme-toggle="dark"/);
});

test('index.html pre-hydrates stored netshare_theme to prevent flash on load', () => {
  const html = fs.readFileSync('f:/NetshareCode/NetshareCode/netshare-frontend/index.html', 'utf8');
  assert.match(html, /localStorage\.getItem\("netshare_theme"\)/);
  assert.match(html, /document\.documentElement\.dataset\.theme\s*=\s*theme/);
});
