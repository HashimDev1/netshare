import test from 'node:test';
import assert from 'node:assert/strict';
import { getAvailableCountries, pickLiveTargetRegion, formatRegionOptionLabel } from '../../utils/regionOptions.js';
import {
  ECOMMERCE_SERVICE_TAGLINE,
  actualRefundCredits,
  classifyEcommerceHealth,
  formatMinorUnits,
  formatPriceDelta,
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
  assert.equal(observedStock(increase), 'In stock');
  assert.equal(observedStock({ ...increase, stockAvailable: false }), 'Out of stock');
  assert.equal(observedPrice({ ...increase, status: 'failed', priceMinorUnits: null }), 'Not recorded');
  assert.equal(observedStock({ ...increase, status: 'failed' }), 'Unknown');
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
