import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { MemoryRouter } from 'react-router-dom';

let server;
let ui;
before(async () => {
  server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  ui = await server.ssrLoadModule('/src/components/client/results/signature/index.js');
});
after(async () => { await server?.close(); });

const render = (name, props, path = '/') =>
  renderToStaticMarkup(React.createElement(MemoryRouter, { initialEntries: [path] }, React.createElement(ui[name], props)));

test('frames show the honest line without a screenshot and the image with one', () => {
  for (const name of ['PhoneFrame', 'BrowserFrame']) {
    const empty = render(name, {});
    assert.ok(empty.includes('Screenshot not captured on this run'));
    assert.ok(!empty.includes('<img'));
    const real = render(name, { src: 'blob:real', alt: 'example.com on a phone' });
    assert.ok(real.includes('src="blob:real"') && real.includes('alt="example.com on a phone"'));
    assert.ok(!real.includes('not captured'));
  }
  assert.ok(render('PhoneFrame', { loading: true }).includes('Loading the screenshot'));
});

test('Seal accepts both minus signs, takes its tone from the value and never guesses', () => {
  assert.ok(render('Seal', { value: 'A-', caption: 'Grade' }).includes('aria-label="Grade: grade A minus"'));
  assert.ok(render('Seal', { value: 'A\u2212' }).includes('ps-emerald'));
  assert.ok(render('Seal', { value: 32, caption: 'Speed' }).includes('ps-accent-rose'));
  for (const value of [null, 140, 'E']) assert.ok(render('Seal', { value }).includes('Not enough data'));
  assert.ok(render('Seal', { text: 'UP', tone: 'good', caption: 'Status' }).includes('aria-label="Status: UP"'));
});

test('Gauge writes the status in words and shows no needle without a measurement', () => {
  const slow = render('Gauge', { label: 'Main image appears after', value: 4.1, display: '4.1 s', max: 8, thresholds: { good: 2.5, warn: 4 }, caption: 'Good under 2.5 s' });
  for (const part of ['4.1 s', 'Poor', 'Good under 2.5 s', 'needle']) assert.ok(slow.includes(part), part);
  const missing = render('Gauge', { label: 'Main image', value: null, max: 8 });
  assert.ok(missing.includes('Not measured') && !missing.includes('needle'));
});

test('Ribbon places measured markers and only names the others', () => {
  const html = render('Ribbon', { markers: [{ id: 'a', label: 'First text', seconds: 1 }, { id: 'b', label: 'Main image', seconds: 4 }, { id: 'c', label: 'Ready to use', seconds: null }], thresholds: { good: 2, warn: 3 } });
  assert.ok(html.includes('--ns-sig-at:25%') && html.includes('Too slow'));
  assert.ok(html.includes('Not measured: Ready to use.'));
  assert.ok(render('Ribbon', { markers: [] }).includes('No timings were measured'));
});

test('BeforeAfterSlider is a labelled slider, or one honest line without an earlier version', () => {
  const html = render('BeforeAfterSlider', { before: 'old', after: 'new', beforeLabel: 'Saved', afterLabel: 'Now', initial: 30 });
  for (const part of ['role="slider"', 'aria-valuenow="30"', 'aria-valuetext="30% Saved, 70% Now"', 'tabindex="0"']) assert.ok(html.includes(part), part);
  const single = render('BeforeAfterSlider', { before: null, after: 'new' });
  assert.ok(single.includes('no earlier version') && !single.includes('role="slider"'));
});

test('PriceLadder lists the highest price first and names sellers without a price', () => {
  const html = render('PriceLadder', { formatValue: (v) => `Rs ${v}`, items: [{ id: 'a', label: 'Cheap', value: 10, isCheapest: true }, { id: 'b', label: 'Mine', value: 20, isYou: true }, { id: 'c', label: 'Closed', value: null }] });
  assert.ok(html.indexOf('Mine') < html.indexOf('Cheap'));
  assert.ok(html.includes('>You<') && html.includes('>Cheapest<') && html.includes('No price recorded: Closed.'));
});

test('DaysLeftRing shows days, expiry and an unknown total honestly', () => {
  assert.ok(render('DaysLeftRing', { daysLeft: 12, totalDays: 90 }).includes('Renew soon'));
  assert.ok(render('DaysLeftRing', { daysLeft: 12 }).includes('is-unknown'));
  const expired = render('DaysLeftRing', { daysLeft: -3, totalDays: 90 });
  assert.ok(expired.includes('Expired') && expired.includes('days ago'));
  assert.ok(render('DaysLeftRing', {}).includes('Not measured'));
});

test('SignatureStage has one h1, the verdict and pills; optional parts disappear', () => {
  const html = render('SignatureStage', {
    eyebrow: ['Performance', null, 'example.com'], title: 'How fast is it?', visual: 'VISUAL', verdict: { lead: 'It is slow.' },
    pills: [{ tone: 'bad', label: 'Large image', drawerSection: 'images' }, { tone: 'good', label: 'Secure' }, null],
  });
  assert.equal(html.match(/<h1/g).length, 1);
  assert.ok(html.includes('Performance · example.com'));
  assert.equal(html.match(/data-details-opener/g).length, 1, 'only a pill with a section is a button');
  assert.ok(html.includes('Problem: '), 'tone is written out');
  const bare = render('SignatureStage', { title: 'Only a title' });
  assert.ok(!bare.includes('Findings') && !bare.includes('Verdict'));
});

test('BrowserFrame draws an outline instead of a screenshot, and a pill can run an action', () => {
  const outline = render('BrowserFrame', { url: 'https://example.com', caption: 'Simplified outline', children: 'OUTLINE' });
  assert.ok(outline.includes('OUTLINE') && outline.includes('Simplified outline') && !outline.includes('not captured'));
  const action = render('FindingPill', { label: 'Download CSV', onClick: () => {} });
  assert.ok(action.startsWith('<button') && !action.includes('data-details-opener'), 'an action pill does not announce a dialog');
  assert.ok(render('FindingPill', { label: 'Only text' }).startsWith('<span'));
});

test('DetailsDrawer renders its sections only when the address opens it', () => {
  const sections = [{ id: 'history', title: 'History', content: 'All runs' }, { id: 'raw', title: 'Raw data', evidence: { methodNotes: 'Measured once.' } }, { id: 'empty', title: 'Empty' }];
  assert.ok(!render('DetailsDrawer', { sections }).includes('All runs'));
  const open = render('DetailsDrawer', { sections }, '/x?details=history');
  assert.ok(open.includes('All runs') && open.includes('Measured once.') && !open.includes('>Empty<'));
});
