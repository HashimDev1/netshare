import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { changeSummary, closingNote, compareWithOwn, describeChange, editsBySection, groupChanges, monthlyDifference, newerPrices, percentText, reviewPath } from '../src/pages/client/changeReview/changeReviewView.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const change = (extra = {}) => ({
  sequence: 7, state: 'review', at: new Date(NOW - 20 * 60_000).toISOString(), headline: 'Pro plan price lowered from $29 to $25 (−13.8%)', category: 'Pricing', importance: 'high',
  suggestion: 'Compare the new price with your own and decide whether to react.', keywords: ['Pro', 'price'], prices: [], moreEdits: 0, sections: ['Plans'],
  edits: [{ section: 'Plans', before: 'Pro plan $29', after: 'Pro plan $25' }], ...extra,
});
const price = (extra = {}) => ({ item: 'Pro plan', currency: 'USD', fromAmount: 29, toAmount: 25, fromText: '$29', toText: '$25', percentChange: -13.79, ...extra });

let server;
let PriceMeaning;
before(async () => {
  server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  ({ default: PriceMeaning } = await server.ssrLoadModule('/src/pages/client/changeReview/PriceMeaning.jsx'));
});
after(async () => { await server?.close(); });

test('a change says its state in a word, never only with a colour', () => {
  assert.deepEqual([describeChange(change(), NOW)].map(({ tone, label, note }) => [tone, label, note])[0], ['warn', 'Important', 'Important · 20 min ago']);
  assert.match(describeChange(change(), NOW).lead, /It mentions Pro and price, which you watch for\.$/);
  assert.equal(describeChange(change({ importance: 'medium' })).label, 'Changed');
  assert.equal(describeChange(change({ importance: 'low', state: 'small' })).label, 'Small');
  assert.equal(describeChange(change({ state: 'muted' })).label, 'Muted');
  assert.equal(describeChange(change({ headline: null })).title, 'The page text changed');
  assert.equal(closingNote(change()), null);
});

test('changes are listed by what is left to do, without empty groups', () => {
  const groups = groupChanges([change(), change({ sequence: 6, state: 'small' }), change({ sequence: 5, state: 'muted' })]);
  assert.deepEqual(groups.map((group) => [group.label, group.changes.map((entry) => entry.sequence)]), [['To review', [7]], ['Small or muted', [6, 5]]]);
  assert.deepEqual(editsBySection([{ section: 'A', after: '1' }, { section: null, after: '2' }, { section: 'A', after: '3' }]).map((group) => [group.section, group.edits.length]), [['A', 2], [null, 1]]);
});

test('a new price is compared with the price of the client', () => {
  assert.deepEqual(compareWithOwn(price(), '27'), { result: '$2 cheaper than you', note: 'Before this change: $2 more expensive than you.' });
  assert.equal(compareWithOwn(price(), '25').result, 'The same price as you');
  assert.equal(compareWithOwn(price({ currency: 'PKR', fromAmount: 18500, toAmount: 17500 }), '17,900.50').result.replace(/\s/g, ' '), 'Rs400.50 cheaper than you');
  for (const nothing of ['', ' ', '0', '-3', 'abc', undefined]) assert.equal(compareWithOwn(price(), nothing), null);
});

test('a price the client pays becomes a monthly difference', () => {
  assert.deepEqual(monthlyDifference(price({ fromAmount: 200, toAmount: 250 }), '120'), { result: '$6,000 more a month', note: '120 × $50.' });
  assert.equal(monthlyDifference(price({ fromAmount: 0.3, toAmount: 0.1 }), '10').result, '$2 less a month');
  assert.equal(monthlyDifference(price(), ''), null);
  assert.equal(percentText(price()), '−13.8%');
  assert.equal(percentText(price({ percentChange: 25 })), '+25%');
});

test('an old price change says when the price moved again', () => {
  const old = change({ sequence: 3, prices: [price(), price({ item: 'Starter' }), price({ item: null })] });
  const list = [change({ sequence: 9, prices: [price({ toText: '$31' })] }), change({ prices: [price({ toText: '$27' })] }), old, change({ sequence: 2, prices: [price({ item: 'Starter' })] })];
  assert.deepEqual(newerPrices(old, list), ['Pro plan changed again later. The last price found is $31.']);
  assert.deepEqual(newerPrices(list[0], list), []);
});

test('the calculator starts with the question that fits the goal', () => {
  const html = (goal, prices = [price()]) => renderToStaticMarkup(React.createElement(PriceMeaning, { prices, monitorId: '1', goal }));
  assert.match(html('competitor_pricing'), /Your own price/);
  assert.match(html('general'), /Times you pay it each month/);
  assert.doesNotMatch(html('general'), /<select/);
  assert.match(html('general', [price(), price({ item: null })]), /<option value="1">\$29 to \$25<\/option>/);
});

test('the message for a colleague holds the exact old and new text', () => {
  const text = changeSummary(change({ edits: [{ section: 'Plans', before: 'Pro plan $29', after: 'Pro plan $25' }, { section: null, before: 'Free trial', after: null }, { section: 'News', before: null, after: 'Hello' }], moreEdits: 1 }), { name: 'Rival prices', url: 'https://rival.example/pricing' });
  assert.match(text, /Rival prices: https:\/\/rival\.example\/pricing/);
  assert.match(text, /\[Plans\]\nBefore: Pro plan \$29\nAfter: Pro plan \$25/);
  assert.match(text, /Before: Free trial\nAfter: removed/);
  assert.match(text, /\[News\]\nNew: Hello/);
  assert.match(text, /And 1 more edit\./);
  assert.equal(reviewPath('9', 3), '/client/content-monitors/9/review?change=3');
  assert.equal(reviewPath('9'), '/client/content-monitors/9/review');
});
