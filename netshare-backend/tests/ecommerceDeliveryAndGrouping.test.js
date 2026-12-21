import { describe, expect, it } from 'vitest';
import { buildPriceComparisonGroups, extractShippingDetails, readDeliveryFee } from '../services/ecommerceIdentityService.js';

describe('delivery fee', () => {
  it.each([
    ['Estimated delivery: 2 - 5 days across the country', null],
    ['Delivery in 24 hours', null],
    ['delivery in 3 to 5 working days', null],
    ['Free delivery on orders over Rs 3000', null],
    ['Shipping fee 50% off', null],
    ['Delivery: Rs. 250', '250'],
    ['Shipping Rs 1,200.00', '1,200.00'],
    ['Shipping 250 PKR', '250'],
    ['Delivery fee: 199', '199'],
    ['Free Delivery', '0'],
    [null, null],
  ])('reads %s as %s', (text, fee) => expect(readDeliveryFee(text)).toBe(fee));

  const read = (html, deliveryInfo = null) => extractShippingDetails({
    html, deliveryInfo, currency: 'PKR',
    normalizeHtmlPriceToken: value => String(value).replace(/,/g, ''),
    priceToMinorUnits: value => Math.round(Number(value) * 100),
  });

  it('never turns delivery days into a price', () => {
    expect(read('', 'Estimated delivery: 2 - 5 days across the country')).toEqual({ shippingMinorUnits: null, deliveryPricingStatus: 'listed_only', shippingSource: null });
    expect(read('<p class="shipping-cost">2-5 days</p>').shippingMinorUnits).toBeNull();
  });

  it('still reads a real fee from the text or a fee element', () => {
    expect(read('', 'Delivery: Rs. 250').shippingMinorUnits).toBe(25000);
    expect(read('<p class="delivery-fee"> Rs. 1,250 </p>')).toMatchObject({ shippingMinorUnits: 125000, shippingSource: 'html_shipping_element' });
    expect(read('<p class="shipping-cost">Free</p>')).toMatchObject({ shippingMinorUnits: 0, deliveryPricingStatus: 'free' });
  });
});

describe('seller groups', () => {
  const now = new Date();
  const shop = (_id, extractedTitle, extra = {}) => ({ _id, productGroupName: 'R50i', productName: 'R50i', extractedTitle, currency: 'PKR', currentPriceMinorUnits: 520000, lastObservedAt: now, ...extra });

  it('keeps shops together when only one of them states a size or a condition', () => {
    const groups = buildPriceComparisonGroups([
      shop('1', 'Anker Soundcore R50i Earbuds, 10mm Drivers', { condition: 'new' }),
      shop('2', 'Anker Soundcore R50i Earbuds'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].listings.map(l => l.monitorId)).toEqual(['1', '2']);
  });

  it('keeps two stated sizes apart and does not guess for a shop that states none', () => {
    const groups = buildPriceComparisonGroups([shop('1', 'Phone 128GB'), shop('2', 'Phone 256GB'), shop('3', 'Phone')]);
    expect(groups.map(g => g.variant).sort()).toEqual(['128gb', '256gb', 'default']);
  });
});
