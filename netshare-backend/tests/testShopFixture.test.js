import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestShop } from '../dev-fixtures/test-shop/app.js';
import { extractEcommerceProductFromResponse } from '../services/ecommerceMonitorService.js';

const read = async (app, path) => {
  const res = await request(app).get(path);
  return extractEcommerceProductFromResponse({
    publicFetch: { httpStatus: res.status, contentType: 'text/html', content: res.text, finalUrl: `http://127.0.0.1:8099${path}` },
    targetUrl: `http://127.0.0.1:8099${path}`,
  });
};

describe('local test shop', () => {
  it('serves readable products and applies admin changes', async () => {
    const app = createTestShop();
    expect(await read(app, '/shop/audio-hub')).toMatchObject({
      ok: true, extractedTitle: 'Anker Soundcore Life Q30 Headphones', seller: 'Audio Hub', currency: 'PKR',
      priceMinorUnits: 1850000, stockAvailable: true, stockQuantity: 14, promotionText: null,
    });
    await request(app).post('/admin/state').send({ sellers: { 'audio-hub': { price: '16650.00', inStock: false, promotion: 'Winter sale' } } }).expect(200);
    expect(await read(app, '/shop/audio-hub')).toMatchObject({ priceMinorUnits: 1665000, stockAvailable: false, promotionText: 'Winter sale' });
    await request(app).post('/admin/state').send({ failures: { '/shop/audio-hub': 503 } });
    expect(await read(app, '/shop/audio-hub')).toMatchObject({ ok: false, failureCategory: 'http_error' });
    await request(app).post('/admin/reset').expect(200);
    expect((await read(app, '/shop/audio-hub')).priceMinorUnits).toBe(1850000);
  });

  it('serves the content pages and rejects a bad admin body', async () => {
    const app = createTestShop();
    expect((await request(app).get('/pricing')).text).toContain('$29 per month');
    expect((await request(app).get('/news')).text).toContain('Warehouse opens in Karachi');
    await request(app).post('/admin/state').send([1]).expect(400);
    await request(app).get('/shop/__proto__').expect(404);
  });
});
