/**
 * Local test shop for live monitor checks (development only).
 *
 * Serves three sellers of one product and two content pages. POST /admin/state changes prices, stock,
 * promotions and page sections between checks, so a test knows exactly which changes to expect.
 */
import express from 'express';

const initialState = () => ({
  product: {
    name: 'Anker Soundcore Life Q30 Headphones', sku: 'A3028011', gtin13: '0194644022419', brand: 'Anker',
    description: 'Wireless over-ear headphones with hybrid noise cancelling and 40 hours of playtime.',
  },
  sellers: {
    'audio-hub': { name: 'Audio Hub', price: '18500.00', currency: 'PKR', inStock: true, quantity: 14, promotion: null },
    'gadget-lane': { name: 'Gadget Lane', price: '17900.00', currency: 'PKR', inStock: true, quantity: 6, promotion: null },
    'sound-store': { name: 'Sound Store', price: '19999.00', currency: 'PKR', inStock: true, quantity: 25, promotion: null },
  },
  pricing: {
    updated: 'December 1, 2026',
    intro: 'Simple plans for teams of every size. Change or cancel at any time.',
    extraWhitespace: false,
    tiers: [
      { name: 'Starter', price: '$9', note: '1 user and 3 projects' },
      { name: 'Pro', price: '$29', note: 'up to 5 users and unlimited projects' },
    ],
    faq: 'You can upgrade at any time. We charge the difference for the rest of the month.',
  },
  news: {
    updated: 'December 1, 2026',
    articles: [
      { title: 'Warehouse opens in Karachi', body: 'Our new warehouse shortens delivery times across Sindh.' },
      { title: 'Support hours extended', body: 'You can now reach the support team until 10 PM every day.' },
    ],
  },
  /** Force a failure for one path, e.g. { "/shop/audio-hub": 503 }. */
  failures: {},
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const merge = (target, patch) => {
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
    if (isPlainObject(value) && isPlainObject(target[key])) merge(target[key], value);
    else target[key] = value;
  }
  return target;
};

const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const layout = (title, body, head = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>${head}</head>
<body><nav><a href="/">Home</a> <a href="/pricing">Pricing</a> <a href="/news">News</a></nav>${body}
<footer><p>Test shop for local development</p></footer></body></html>`;

const productPage = (product, seller, path) => {
  const amount = `Rs. ${Number(seller.price).toLocaleString('en-US')}`;
  const jsonLd = {
    '@context': 'https://schema.org', '@type': 'Product', name: product.name, sku: product.sku, gtin13: product.gtin13,
    description: product.description, brand: { '@type': 'Brand', name: product.brand }, image: '/product.svg',
    offers: {
      '@type': 'Offer', url: path, price: seller.price, priceCurrency: seller.currency,
      availability: `https://schema.org/${seller.inStock ? 'InStock' : 'OutOfStock'}`,
      itemCondition: 'https://schema.org/NewCondition', seller: { '@type': 'Organization', name: seller.name },
    },
  };
  return layout(`${product.name} | ${seller.name}`, `
<main class="product">
  <h1>${esc(product.name)}</h1>
  <p class="price">${esc(amount)}</p>
  <p class="stock">${seller.inStock ? `In stock (${esc(seller.quantity)} available)` : 'Out of stock'}</p>
  ${seller.promotion ? `<p class="promotion">${esc(seller.promotion)}</p>` : ''}
  <p>${esc(product.description)}</p>
</main>`, `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`);
};

const pricingPage = ({ updated, intro, extraWhitespace, tiers, faq }) => {
  const gap = extraWhitespace ? '\n\n      \t  ' : ' ';
  return layout('Plans and pricing', `
<main>
  <h1>Plans and pricing</h1>
  <p>${esc(intro).split(' ').join(gap)}</p>
  <h2>Plans</h2>
  <ul>${tiers.map((tier) => `<li><strong>${esc(tier.name)}</strong>${gap}${esc(tier.price)} per month, ${esc(tier.note)}</li>`).join('\n')}</ul>
  <h2>Questions</h2>
  <p>${esc(faq)}</p>
  <p>Last updated: ${esc(updated)}</p>
</main>`);
};

const newsPage = ({ updated, articles }) => layout('Company news', `
<main>
  <h1>Company news</h1>
  ${articles.map((article) => `<article><h2>${esc(article.title)}</h2><p>${esc(article.body)}</p></article>`).join('\n')}
  <p>Last updated: ${esc(updated)}</p>
</main>`);

export const createTestShop = () => {
  let state = initialState();
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  app.get('/admin/state', (_req, res) => res.json(state));
  app.post('/admin/state', (req, res) => {
    if (!isPlainObject(req.body)) return res.status(400).json({ message: 'Send a JSON object to merge into the state.' });
    state = merge(state, req.body);
    return res.json(state);
  });
  app.post('/admin/reset', (_req, res) => { state = initialState(); res.json(state); });

  app.use((req, res, next) => {
    const status = Number(state.failures[req.path]);
    if (status >= 400 && status <= 599) return res.status(status).type('html').send(layout('Error', `<h1>Error ${status}</h1>`));
    return next();
  });
  app.get('/', (_req, res) => res.type('html').send(layout('Test shop', `<main><h1>Test shop</h1><ul>${
    Object.entries(state.sellers).map(([id, seller]) => `<li><a href="/shop/${esc(id)}">${esc(seller.name)}</a></li>`).join('')}</ul></main>`)));
  app.get('/shop/:seller', (req, res) => {
    if (!Object.hasOwn(state.sellers, req.params.seller)) return res.status(404).type('html').send(layout('Not found', '<h1>Not found</h1>'));
    return res.type('html').send(productPage(state.product, state.sellers[req.params.seller], req.path));
  });
  app.get('/pricing', (_req, res) => res.type('html').send(pricingPage(state.pricing)));
  app.get('/news', (_req, res) => res.type('html').send(newsPage(state.news)));
  app.get('/product.svg', (_req, res) => res.type('image/svg+xml').send(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#e2e8f0"/><path d="M22 54V46a26 26 0 0 1 52 0v8" fill="none" stroke="#334155" stroke-width="6"/><rect x="16" y="50" width="14" height="24" rx="6" fill="#334155"/><rect x="66" y="50" width="14" height="24" rx="6" fill="#334155"/></svg>'
  ));
  return app;
};
