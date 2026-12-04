import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { buildSideBySideDiff } from '../src/pages/client/monitorExport.js';

let server;
let JsonStructuredViewer;
let ResultEvidence;

before(async () => {
  server = await createServer({
    configFile: false,
    plugins: [react()],
    server: { middlewareMode: true },
    appType: 'custom',
  });
  JsonStructuredViewer = (await server.ssrLoadModule('/src/components/client/JsonStructuredViewer.jsx')).default;
  ResultEvidence = (await server.ssrLoadModule('/src/pages/client/ResultEvidence.jsx')).ResultEvidence;
});

after(async () => {
  await server?.close();
});

test('buildSideBySideDiff splits additions and removals across aligned columns cleanly', () => {
  const res = buildSideBySideDiff('Alpha\nOld Price: 500\nFooter', 'Alpha\nNew Price: 450\n20% Discount\nFooter');
  assert.equal(res.addedCount, 2);
  assert.equal(res.removedCount, 1);
  assert.ok(res.left.some(r => r.type === 'removed' && r.text.includes('Old Price: 500')));
  assert.ok(res.right.some(r => r.type === 'added' && r.text.includes('New Price: 450')));
});

test('JsonStructuredViewer renders structured client tables cleanly and isolates raw JSON in details', () => {
  const markup = renderToStaticMarkup(
    React.createElement(JsonStructuredViewer, {
      title: 'Product Snapshot',
      data: {
        storeName: 'TechShop <script>alert(1)</script>',
        pricePkr: 185000,
        items: [{ model: 'Galaxy Book', stock: 'in_stock' }],
      },
      advancedLabel: 'Advanced Details (Raw JSON)',
    })
  );
  assert.ok(markup.includes('Store Name'));
  assert.ok(markup.includes('185000'));
  assert.ok(markup.includes('Galaxy Book'));
  assert.ok(markup.includes('<details'));
  assert.ok(markup.includes('Advanced Details (Raw JSON)'));
  assert.ok(!markup.includes('<script>alert(1)</script>'));
});

test('ResultEvidence SSL_CERTIFICATE_CHECK hides raw certificate JSON inside Advanced Details', () => {
  const markup = renderToStaticMarkup(
    React.createElement(ResultEvidence, {
      task: { serviceType: 'SSL_CERTIFICATE_CHECK', status: 'settled' },
      evidence: {
        hasResult: true,
        httpStatus: 200,
        metrics: {},
        executions: [],
        tun: {},
        sslCheck: {
          hostname: 'example.com',
          port: 443,
          trusted: true,
          daysRemaining: 60,
          tlsProtocol: 'TLSv1.3',
          tlsHandshakeMs: 42,
          issuer: 'DigiCert',
          subject: 'CN=example.com',
          fingerprintSha256: 'a'.repeat(64),
        },
      },
    })
  );
  assert.ok(markup.includes('SSL / TLS Certificate Evidence'));
  assert.ok(markup.includes('60 days'));
  assert.ok(markup.includes('Advanced Details (Certificate Technical Data)'));
});
