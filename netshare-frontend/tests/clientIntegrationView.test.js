import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { serviceLabel, validateResultsPage } from '../src/pages/client/resultFormatting.js';
import { getMonitorLifecycleActions as getUptimeActions, getMonitorStatusMeta as getUptimeStatusMeta } from '../src/pages/client/regionalUptimeView.js';
import { getMonitorLifecycleActions as getContentActions, getMonitorStatusMeta as getContentStatusMeta } from '../src/pages/client/contentChangeMonitorView.js';
import { actualRefundCredits, observedPrice, observedStock } from '../src/pages/client/ecommerceMonitorView.js';
import {
  buildCheckoutIdempotencyKey,
  canAdjustQuantity,
  canRetryOrderPayment,
  formatOrderStatusLabel,
  formatPaymentStatusLabel,
  formatPkr,
} from '../src/pages/client/marketplaceCartView.js';

describe('Client integration & monitor state helpers', () => {
  it('labels ECOMMERCE_MONITOR and validates persisted Results Center payloads', () => {
    assert.equal(serviceLabel('ECOMMERCE_MONITOR'), 'E-commerce monitoring');
    const valid = validateResultsPage({
      tasks: [{
        task: { _id: 'task_1', targetUrl: 'https://example.com', targetRegion: 'Pakistan', status: 'settled' },
        evidence: { hasResult: true, metrics: { averageLatencyMs: 95 } },
      }],
      services: ['performance_testing', 'ECOMMERCE_MONITOR'],
      regions: ['Pakistan'],
      summary: { total: 1, completed: 1, failed: 0, pending: 0 },
      total: 1,
      page: 1,
      pages: 1,
    });
    assert.equal(valid.total, 1);
    assert.throws(() => validateResultsPage({ tasks: [] }), /incomplete result evidence/i);
  });

  it('exposes accurate pause/resume/cancel capabilities on uptime and content monitors', () => {
    assert.deepEqual(getUptimeActions('active'), { canPause: true, canResume: false, canCancel: true });
    assert.deepEqual(getUptimeActions('paused'), { canPause: false, canResume: true, canCancel: true });
    assert.deepEqual(getContentActions('paused'), { canPause: false, canResume: true, canCancel: true });
    assert.equal(getUptimeStatusMeta('paused').label, 'Paused');
    assert.equal(getContentStatusMeta('cancelled').canCancel, false);
  });

  it('formats ecommerce refunds, prices, and stock cleanly without inventing failed metrics', () => {
    assert.equal(actualRefundCredits({ monitor: { refundedCredits: 60 } }), 60);
    assert.equal(actualRefundCredits({}), null);
    assert.equal(observedPrice({ status: 'failed' }, 'USD', 2), 'Not recorded');
    assert.equal(observedStock({ status: 'failed', stockAvailable: true }), 'Unknown');
  });

  it('validates PKR cart formatting, quantity locks, checkout idempotency key, and Safepay retry rules', () => {
    assert.equal(formatPkr(1500), 'Rs. 1,500 PKR');
    assert.equal(canAdjustQuantity({ allowsQuantity: true }), true);
    assert.equal(canAdjustQuantity({ allowsQuantity: false }), false);
    assert.equal(canRetryOrderPayment({ paymentProvider: 'safepay', paymentStatus: 'failed', orderStatus: 'pending_payment' }), true);
    assert.equal(canRetryOrderPayment({ paymentProvider: 'safepay', paymentStatus: 'paid', orderStatus: 'confirmed' }), false);
    assert.equal(formatPaymentStatusLabel('paid'), 'Paid');
    assert.equal(formatOrderStatusLabel('pending_payment'), 'Pending Payment');
    const key1 = buildCheckoutIdempotencyKey({ cartId: 'c1', items: [{ productId: 'p1', quantity: 2, configKey: 'default' }] });
    const key2 = buildCheckoutIdempotencyKey({ cartId: 'c1', items: [{ productId: 'p1', quantity: 2, configKey: 'default' }] });
    assert.equal(key1, key2);
  });
});
