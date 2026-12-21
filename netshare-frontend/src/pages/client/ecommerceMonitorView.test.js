import test from 'node:test';
import assert from 'node:assert/strict';
import { getAvailableCountries, pickLiveTargetRegion, formatRegionOptionLabel } from '../../utils/regionOptions.js';
import {
  ECOMMERCE_SERVICE_TAGLINE,
  actualRefundCredits,
  buildEcommerceBusinessInsights,
  buildEcommerceChangeTimeline,
  buildFailureExplanation,
  classifyEcommerceHealth,
  compute30DayLow,
  computePricePosition,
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
  summarizeEcommerceDashboard,
  groupMonitorsByProject,
  describeLastChange,
  formatStock,
  buildSellerSeries,
  buildSellerTimeline,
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
  assert.equal(biz.rows[0].matchLabel, 'Verified Match');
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

test('computePricePosition ranks delivered vs item price, isolates currencies, and computes price index', () => {
  const pos = computePricePosition({
    currentMonitorId: 'm-you',
    group: {
      currency: 'PKR',
      currencyFractionDigits: 0,
      listings: [
        { monitorId: 'm-1', seller: 'TechHub', currency: 'PKR', listedPriceMinorUnits: 7699, deliveredPriceMinorUnits: 7699, stockAvailable: true, matchStatus: 'verified' },
        { monitorId: 'm-2', seller: 'GadgetPoint', currency: 'PKR', listedPriceMinorUnits: 8099, deliveredPriceMinorUnits: 8099, stockAvailable: true, matchStatus: 'verified' },
        { monitorId: 'm-you', seller: 'MyStore', currency: 'PKR', listedPriceMinorUnits: 8999, deliveredPriceMinorUnits: 8999, stockAvailable: true, matchStatus: 'verified' },
        { monitorId: 'm-4', seller: 'MegaMart', currency: 'PKR', listedPriceMinorUnits: 9299, deliveredPriceMinorUnits: 9299, stockAvailable: true, matchStatus: 'verified' },
        { monitorId: 'm-usd', seller: 'USStore', currency: 'USD', listedPriceMinorUnits: 4000, deliveredPriceMinorUnits: 4000, stockAvailable: true, matchStatus: 'verified' },
        { monitorId: 'm-diff', seller: 'WrongVariant', currency: 'PKR', listedPriceMinorUnits: 1000, deliveredPriceMinorUnits: 1000, stockAvailable: true, matchStatus: 'different' },
      ],
    },
  });
  assert.equal(pos.basis, 'delivered');
  assert.equal(pos.total, 4);
  assert.equal(pos.rank, 3);
  assert.equal(pos.diffFromCheapestMinor, 1300);
  // competitor average = (7699 + 8099 + 9299) / 3 = 8366; 8366 / 8999 * 100 = 93
  assert.equal(pos.competitorAvgMinor, 8366);
  assert.equal(pos.priceIndex, 93);
  assert.match(pos.headline, /Tracked listing is.*1,300 more expensive/);

  // Fallback to item price when any listing lacks shipping
  const itemPos = computePricePosition({
    currentMonitorId: 'a',
    group: {
      currency: 'USD',
      currencyFractionDigits: 2,
      listings: [
        { monitorId: 'a', seller: 'A', currency: 'USD', listedPriceMinorUnits: 10000, deliveredPriceMinorUnits: 10500, stockAvailable: true, matchStatus: 'verified' },
        { monitorId: 'b', seller: 'B', currency: 'USD', listedPriceMinorUnits: 9000, deliveredPriceMinorUnits: null, stockAvailable: true, matchStatus: 'verified' },
      ],
    },
  });
  assert.equal(itemPos.basis, 'item');
  assert.match(itemPos.basisLabel, /Item price/);
});

test('compute30DayLow, buildEcommerceChangeTimeline, and buildFailureExplanation work from real observations', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const obs = [
    { sequence: 3, status: 'observed', priceMinorUnits: 8500, previousPriceMinorUnits: 9000, priceDirection: 'decrease', priceChangePercent: '-5.56', stockChanged: true, stockAvailable: true, promotionChanged: true, promotionText: 'Holiday sale', descriptionChanged: true, triggeredAlerts: ['price_drop'], currency: 'PKR', currencyFractionDigits: 0, completedAt: '2026-12-20T10:00:00Z' },
    { sequence: 2, status: 'observed', priceMinorUnits: 9000, currency: 'PKR', currencyFractionDigits: 0, completedAt: '2026-12-10T10:00:00Z' },
    { sequence: 1, status: 'observed', priceMinorUnits: 5000, currency: 'PKR', currencyFractionDigits: 0, completedAt: '2026-10-01T10:00:00Z' },
  ];
  assert.equal(compute30DayLow(obs, now).priceMinorUnits, 8500);
  const timeline = buildEcommerceChangeTimeline(obs, 'PKR', 0);
  assert.equal(timeline.length, 4);
  assert.match(buildFailureExplanation('captcha_blocked'), /CAPTCHA/);
});

test('dashboard totals, project groups and last change use stored data only', () => {
  const monitors = [
    { _id: 'a', projectId: 'p1', productGroupName: 'Q30', stockAvailable: true, activity: { priceChanges24h: 1, lastChange: { kind: 'price_down', percent: '-10.00', at: '2026-12-21T00:00:00Z' } } },
    { _id: 'b', projectId: 'p1', productGroupName: 'q30', stockAvailable: false, activity: { priceChanges24h: 0, lastChange: { kind: 'out_of_stock', at: '2026-12-21T00:00:00Z' } } },
    { _id: 'c', projectId: null, productName: 'Lamp', stockAvailable: null },
  ];
  assert.deepEqual(summarizeEcommerceDashboard(monitors), { products: 2, sellers: 3, priceChanges24h: 1, outOfStock: 1 });
  const groups = groupMonitorsByProject(monitors, [{ _id: 'p1', name: 'Audio' }, { _id: 'p2', name: 'Empty' }]);
  assert.deepEqual(groups.map((g) => [g.name, g.monitors.length, g.totals.products]), [['Audio', 2, 1], ['No project', 1, 1]]);
  assert.equal(describeLastChange(monitors[0]).text, 'Price down 10%');
  assert.equal(describeLastChange(monitors[1]).text, 'Went out of stock');
  assert.equal(describeLastChange(monitors[2]), null);
  assert.equal(formatStock({ stockAvailable: true, stockQuantity: 22 }), 'In stock (22)');
  assert.equal(formatStock({ stockAvailable: null }), 'Not stated');
});

test('currency may be left empty but not invalid', () => {
  const base = { productName: 'Lamp', productUrl: 'https://shop.example.com/x', targetRegion: 'Cloud', priceFieldPath: 'auto', stockFieldPath: 'auto', intervalMinutes: 60, maxRuns: 5, creditBudget: 10 };
  assert.equal(validateEcommerceInput({ ...base, currency: '' }).currency, undefined);
  assert.ok(validateEcommerceInput({ ...base, currency: 'XXX' }).currency);
});

test('seller series share rounds, and sold-out or failed checks are gaps', () => {
  const at = (minute) => `2026-12-21T10:${String(minute).padStart(2, '0')}:00Z`;
  const history = [
    { monitorId: 'a', seller: 'Audio Hub', observations: [
      { status: 'observed', completedAt: at(0), priceMinorUnits: 1850000, stockAvailable: true },
      { status: 'failed', completedAt: at(10), priceMinorUnits: null },
      { status: 'observed', completedAt: at(20), priceMinorUnits: 1665000, stockAvailable: true, sequence: 3, priceDirection: 'decrease', priceChangePercent: '-10.00', previousPriceMinorUnits: 1850000, triggeredAlerts: ['price_drop'], currency: 'PKR', currencyFractionDigits: 2 },
    ] },
    { monitorId: 'b', seller: 'Gadget Lane', observations: [
      { status: 'observed', completedAt: at(1), priceMinorUnits: 1790000, stockAvailable: true },
      { status: 'observed', completedAt: at(11), priceMinorUnits: 1790000, stockAvailable: false },
    ] },
  ];
  const { series, times } = buildSellerSeries(history, 'b');
  assert.equal(times.length, 3);
  assert.deepEqual(series.map((s) => s.values), [[1850000, null, 1665000], [1790000, null, null]]);
  assert.equal(series[1].label, 'Gadget Lane (this listing)');
  const timeline = buildSellerTimeline(history, 'PKR', 2);
  assert.equal(timeline.length, 1);
  assert.equal(timeline[0].title, 'Audio Hub: price down 10%');
  assert.match(timeline[0].sub, /alert sent$/);
});

test('a price that is no longer current is not compared', () => {
  const listing = (monitorId, price, isStale) => ({ monitorId, seller: monitorId, currency: 'PKR', matchStatus: 'verified', listedPriceMinorUnits: price, isStale });
  const group = { currency: 'PKR', currencyFractionDigits: 2, listings: [listing('old', 100, true), listing('mine', 300, false), listing('other', 200, false)] };
  const position = computePricePosition({ group, currentMonitorId: 'mine', trackedName: 'Sound Store' });
  assert.equal(position.total, 2);
  assert.equal(position.cheapest.monitorId, 'other');
  assert.match(position.headline, /^Sound Store is .* more expensive/);
});
