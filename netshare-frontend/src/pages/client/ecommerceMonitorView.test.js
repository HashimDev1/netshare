import test from 'node:test';
import assert from 'node:assert/strict';
import { getAvailableCountries, pickLiveTargetRegion, formatRegionOptionLabel } from '../../utils/regionOptions.js';
import {
  ECOMMERCE_SERVICE_TAGLINE,
  actualRefundCredits,
  buildEcommerceBusinessInsights,
  classifyEcommerceHealth,
  formatMinorUnits,
  formatPriceDelta,
  getAvailabilityBadgeMeta,
  isEcommerceCreationEnabled,
  observedPrice,
  observedStock,
  summarizeMonitors,
  validateEcommerceInput,
  validateJsonFieldPath,
  validateProductUrl,
} from './ecommerceMonitorView.js';

test('creation requires both backend capabilities', () => {
  assert.equal(isEcommerceCreationEnabled({ ecommerceMonitorEnabled: true, publicDataFetchEnabled: true }), true);
  assert.equal(isEcommerceCreationEnabled({ ecommerceMonitorEnabled: true, publicDataFetchEnabled: false }), false);
  assert.equal(isEcommerceCreationEnabled({ ecommerceMonitorEnabled: false, publicDataFetchEnabled: true }), false);
  assert.equal(isEcommerceCreationEnabled(null), false);
});

test('validates public HTTPS URLs and rejects unsafe paths', () => {
  assert.equal(validateProductUrl('https://shop.example/products/1'), true);
  assert.equal(validateProductUrl('http://shop.example/product'), false);
  assert.equal(validateProductUrl('https://user:pass@shop.example/a'), false);
  assert.equal(validateJsonFieldPath('items[0].price.amount'), true);
  assert.equal(validateJsonFieldPath('auto'), true);
  assert.equal(validateJsonFieldPath('meta:og:price:amount'), true);
  assert.equal(validateJsonFieldPath('css:.price_color'), true);
  assert.equal(validateJsonFieldPath('css:<script>'), false);
  assert.equal(validateJsonFieldPath('meta:__proto__'), false);
  assert.equal(validateJsonFieldPath('product.__proto__.price'), false);
  assert.equal(validateJsonFieldPath('product.$where'), false);
  assert.equal(validateJsonFieldPath(''), false);
  assert.equal(validateJsonFieldPath('', { optional: true }), true);
});

test('maps aggregate cards only from persisted monitor properties', () => {
  assert.deepEqual(summarizeMonitors([
    { status: 'active', stockAvailable: true, priceDirection: 'increase', completedRuns: 4, failedRuns: 1, spentCredits: 28 },
    { status: 'completed', stockAvailable: false, priceDirection: 'unchanged', completedRuns: 2, failedRuns: 0, spentCredits: 14 },
    { status: 'cancelled', stockAvailable: null, priceDirection: null, completedRuns: null, spentCredits: null },
  ]), { total: 3, active: 1, inStock: 1, outOfStock: 1, changes: 1, checks: 6, credits: 42 });
});

test('formats safe minor units with currency-specific exponents and never displays missing values as zero', () => {
  assert.match(formatMinorUnits(123456, 'PKR', 2), /1,234\.56/);
  assert.match(formatMinorUnits(123456, 'JPY', 0), /123,456/);
  assert.equal(formatMinorUnits(null, 'USD', 2), 'Not recorded');
  assert.equal(formatMinorUnits(Number.MAX_SAFE_INTEGER + 1, 'USD', 2), 'Not recorded');
});

test('only validated observations contribute real price changes and stock state', () => {
  const increase = { status: 'observed', priceMinorUnits: 1500, currency: 'USD', currencyFractionDigits: 2, direction: 'increase', priceChangePercent: '25.00', stockAvailable: true };
  assert.equal(observedPrice(increase), '$15.00');
  assert.equal(increase.direction, 'increase');
  assert.equal(observedStock(increase), 'In Stock');
  assert.equal(observedStock({ ...increase, stockAvailable: false }), 'Out of Stock');
  assert.equal(observedPrice({ ...increase, status: 'failed', priceMinorUnits: null }), 'Not recorded');
  assert.equal(observedStock({ ...increase, status: 'failed' }), 'Unverified');
  assert.equal(actualRefundCredits({ monitor: { refundedCredits: 32 } }), 32);
  assert.equal(actualRefundCredits({ monitor: {} }), null);
});

test('validates form bounds and required product configuration', () => {
  const valid = { productName: 'Widget', productUrl: 'https://shop.example/p.json', targetRegion: 'Germany', priceFieldPath: 'product.price', currency: 'pkr', stockFieldPath: 'product.stock', intervalMinutes: 60, maxRuns: 24, creditBudget: 200 };
  assert.deepEqual(validateEcommerceInput(valid), {});
  assert.ok(validateEcommerceInput({ ...valid, targetRegion: '' }).targetRegion);
  assert.ok(validateEcommerceInput({ ...valid, productUrl: 'http://localhost:3000', priceFieldPath: '__proto__', maxRuns: 900 }).productUrl);
  assert.ok(validateEcommerceInput({ ...valid, priceFieldPath: '__proto__', maxRuns: 900 }).priceFieldPath);
});

test('selects only live verified available countries for regional monitoring forms', () => {
  const regions = [
    { countryCode: 'DE', countryName: 'Germany', available: false, onlineNodes: 1, eligibleNodes: 0, availableSlots: 0 },
    { countryCode: 'CA', countryName: 'Canada', available: true, onlineNodes: 1, eligibleNodes: 1, availableSlots: 2 },
  ];
  assert.equal(getAvailableCountries(regions).length, 1);
  assert.equal(pickLiveTargetRegion(regions, 'Germany'), 'Canada');
  assert.equal(pickLiveTargetRegion([], 'Pakistan'), '');
  assert.match(formatRegionOptionLabel(regions[1]), /Canada \(CA\).*1 node available/);
});

test('formats price deltas, discount metadata, and failure diagnostics honestly', () => {
  assert.ok(ECOMMERCE_SERVICE_TAGLINE.includes('Track public product prices'));
  assert.equal(formatPriceDelta(8500, 10000, 'USD', 2), '-$15.00');
  assert.equal(formatPriceDelta(12500, 10000, 'USD', 2), '+$25.00');
  const jsDiag = classifyEcommerceHealth({ lastFailureCategory: 'js_rendered', lastErrorReason: 'SPA root found' });
  assert.equal(jsDiag.severity, 'warning');
  assert.match(jsDiag.headline, /JavaScript/i);
  const captchaDiag = classifyEcommerceHealth({ lastFailureCategory: 'captcha_blocked', lastErrorReason: 'Cloudflare challenge' });
  assert.equal(captchaDiag.severity, 'critical');
  assert.match(captchaDiag.action, /never bypasses CAPTCHAs/i);
});

test('buildEcommerceBusinessInsights produces clear Store comparison, unverified stock badges, and variant caution', () => {
  assert.deepEqual(getAvailabilityBadgeMeta(true), { label: 'In Stock', tone: 'completed' });
  assert.deepEqual(getAvailabilityBadgeMeta(false), { label: 'Out of Stock', tone: 'failed' });
  assert.deepEqual(getAvailabilityBadgeMeta(null), { label: 'Unverified', tone: 'pending' });

  const primary = {
    productGroupName: 'Wireless Headphones',
    currency: 'PKR',
    currencyFractionDigits: 0,
    condition: 'new',
    variant: 'black',
    listings: [
      { monitorId: 'm1', productName: 'WH-1000', extractedTitle: 'Wireless Headphones A', seller: 'Store A', websiteDomain: 'store-a.test', currency: 'PKR', listedPriceMinorUnits: 12500, stockAvailable: true, matchStatus: 'verified', matchConfidence: 98, lastObservedAt: '2026-12-20T08:00:00Z' },
      { monitorId: 'm2', productName: 'WH-1000', extractedTitle: 'Wireless Headphones B', seller: 'Store B', websiteDomain: 'store-b.test', currency: 'PKR', listedPriceMinorUnits: 14000, stockAvailable: true, matchStatus: 'verified', matchConfidence: 95, lastObservedAt: '2026-12-20T08:00:00Z' },
      { monitorId: 'm3', productName: 'WH-1000', extractedTitle: 'Wireless Headphones C', seller: 'Store C', websiteDomain: 'store-c.test', currency: 'PKR', listedPriceMinorUnits: 11900, stockAvailable: null, matchStatus: 'probable', matchConfidence: 76, lastObservedAt: '2026-12-20T08:00:00Z' },
      { monitorId: 'm4', productName: 'WH-1000 256', extractedTitle: 'Different Variant', seller: 'Store D', websiteDomain: 'store-d.test', currency: 'PKR', listedPriceMinorUnits: 9000, stockAvailable: true, matchStatus: 'different', matchConfidence: 15, lastObservedAt: '2026-12-20T08:00:00Z' },
    ],
  };
  const usdGroup = {
    productGroupName: 'Wireless Headphones',
    currency: 'USD',
    currencyFractionDigits: 2,
    condition: 'new',
    variant: 'black',
    listings: [{ monitorId: 'm5', seller: 'US Store', currency: 'USD', listedPriceMinorUnits: 29900, stockAvailable: true, matchStatus: 'verified' }],
  };

  const biz = buildEcommerceBusinessInsights(primary, [primary, usdGroup]);

  assert.equal(biz.rows.length, 4);
  assert.equal(biz.rows[2].availability.label, 'Unverified');
  assert.equal(biz.rows[3].excludedFromComparison, true);
  assert.equal(biz.rows[0].currency, 'PKR');
  assert.equal(biz.rows[0].productTitle, 'Wireless Headphones A');
  assert.match(biz.rows[0].matchConfidence, /Verified Match \(98%\)/);
  // Incompatible variant Store D (9000) must NOT be picked as lowest comparable price!
  assert.ok(biz.insights.some(line => /Store C has the lowest comparable observed listing/.test(line)));
  assert.ok(biz.insights.some(line => /Store A is.*cheaper than Store B/.test(line)));
  assert.ok(biz.insights.some(line => /Store C has unverified availability/.test(line)));
  assert.ok(biz.insights.some(line => /excluded from price comparisons/.test(line)));
  assert.ok(biz.insights.some(line => /USD.*not compare different currencies/.test(line)));
  assert.match(biz.recommendedAction, /model, storage\/colour, and warranty/);
});

test('buildEcommerceBusinessInsights flags stale observations and recommends rechecking', () => {
  const biz = buildEcommerceBusinessInsights({
    productGroupName: 'Laptop',
    currency: 'USD',
    currencyFractionDigits: 2,
    listings: [
      { monitorId: 's1', seller: 'Old Store', currency: 'USD', listedPriceMinorUnits: 79900, stockAvailable: true, matchStatus: 'verified', isStale: true },
    ],
  });
  assert.ok(biz.insights.some(line => /stale observation/.test(line)));
  assert.match(biz.recommendedAction, /Recheck Old Store/);
});
