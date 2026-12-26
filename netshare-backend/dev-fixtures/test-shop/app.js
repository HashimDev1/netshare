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
  /** Two shops with a category page. Many products are sold by both, some by only one. */
  stores: {
    north: {
      name: 'North Audio', currency: 'PKR', pageSize: 6,
      products: {
        'soundcore-r50i': { title: 'Anker Soundcore R50i True Wireless Earbuds', price: 5200, inStock: true },
        'soundcore-r50i-nc': { title: 'Anker Soundcore R50i NC Earbuds, Black', price: 7990, oldPrice: 8900, inStock: true },
        'soundcore-p40i': { title: 'Anker Soundcore P40i Noise Cancelling Earbuds', price: 13500, inStock: true },
        'soundcore-liberty-4-nc': { title: 'Anker Soundcore Liberty 4 NC Earbuds', price: 21999, inStock: false },
        'buds-3-pro': { title: 'Samsung Galaxy Buds 3 Pro', price: 48500, inStock: true },
        'buds-fe': { title: 'Samsung Galaxy Buds FE', price: 19500, inStock: true },
        'airpods-4': { title: 'Apple AirPods 4', price: 39999, inStock: true },
        'airpods-pro-2': { title: 'Apple AirPods Pro 2 USB-C', price: 64999, inStock: true },
        'redmi-buds-6': { title: 'Xiaomi Redmi Buds 6 Active', price: 4300, inStock: true },
        'nothing-ear-a': { title: 'Nothing Ear (a) Wireless Earbuds', price: 18999, inStock: true },
        'jbl-wave-beam': { title: 'JBL Wave Beam Earbuds', price: 11500, inStock: true },
        'qcy-t13': { title: 'QCY T13 ANC Earbuds', price: 4100, inStock: true },
        'baseus-bowie-e19': { title: 'Baseus Bowie E19 Earbuds', price: 4900, inStock: true },
      },
    },
    south: {
      name: 'South Sound', currency: 'PKR', pageSize: 8,
      products: {
        'r50i-nc': { title: 'Soundcore R50i NC by Anker Wireless Earbuds', price: 7450, inStock: true },
        'p40i': { title: 'Anker Soundcore P40i ANC Earbuds', price: 13999, inStock: true },
        'liberty-4-nc': { title: 'Anker Soundcore Liberty 4 NC', price: 22500, inStock: true },
        'galaxy-buds-3-pro': { title: 'Samsung Galaxy Buds 3 Pro (White)', price: 47200, inStock: true },
        'galaxy-buds-3': { title: 'Samsung Galaxy Buds 3', price: 35500, inStock: true },
        'airpods-4-anc': { title: 'Apple AirPods 4 with Active Noise Cancellation', price: 51500, inStock: true },
        'airpods-pro-2': { title: 'Apple AirPods Pro 2 (USB-C)', price: 66500, inStock: false },
        'redmi-buds-6-active': { title: 'Redmi Buds 6 Active by Xiaomi', price: 3999, inStock: true },
        'jbl-wave-beam': { title: 'JBL Wave Beam True Wireless Earbuds', price: 11500, inStock: true },
        'soundpeats-air-5': { title: 'SoundPEATS Air5 Earbuds', price: 9800, inStock: true },
      },
    },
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
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>${/ \| /.test(title) ? `<meta property="og:site_name" content="${esc(title.split(" | ").pop())}">` : ""}${head}</head>
<body><nav><a href="/">Home</a> <a href="/pricing">Pricing</a> <a href="/news">News</a></nav>${body}
<footer><p>Test shop for local development</p></footer></body></html>`;

const productPage = (product, seller, path) => {
  const amount = `Rs. ${Number(seller.price).toLocaleString('en-US')}`;
  const jsonLd = {
    '@context': 'https://schema.org', '@type': 'Product', name: product.name, sku: product.sku, gtin13: product.gtin13,
    description: product.description, brand: { '@type': 'Brand', name: product.brand }, image: product.image || '/product.svg',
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

const storePath = (id, rest = '') => `/store/${id}${rest}`;
const rupees = (value) => `Rs. ${Number(value).toLocaleString('en-US')}`;

/** Category page: printed cards in one shop, structured data in the other, like real shops. */
const categoryPage = (id, store, page) => {
  const all = Object.entries(store.products);
  const pages = Math.max(1, Math.ceil(all.length / store.pageSize));
  const shown = all.slice((page - 1) * store.pageSize, page * store.pageSize);
  const list = {
    '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: shown.map(([slug, item], index) => ({
      '@type': 'ListItem', position: index + 1, item: {
        '@type': 'Product', name: item.title, url: storePath(id, `/product/${slug}`), image: `/picture/${slug}.svg`,
        offers: { '@type': 'Offer', price: item.price, priceCurrency: store.currency, availability: `https://schema.org/${item.inStock ? 'InStock' : 'OutOfStock'}` },
      },
    })),
  };
  const structured = id === 'south';
  return layout(`Earbuds | ${store.name}`, `
<main>
  <h1>Earbuds</h1>
  <ul class="products">${shown.map(([slug, item]) => `
    <li class="product ${item.inStock ? 'instock' : 'outofstock'}">
      <a href="${esc(storePath(id, `/product/${slug}`))}"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/picture/${esc(slug)}.svg" alt=""><h2>${esc(item.title)}</h2></a>
      ${structured ? '' : `<span class="price">${item.oldPrice ? `<del>${rupees(item.oldPrice)}</del> ` : ''}<ins>${rupees(item.price)}</ins></span>`}
      ${item.inStock ? '<a class="button" href="?add-to-cart=1">Add to cart</a>' : '<span class="badge">Sold out</span>'}
    </li>`).join('')}
  </ul>
  <nav class="pagination">${page < pages ? `<a class="next" rel="next" href="${storePath(id, `/earbuds?page=${page + 1}`)}">Next</a>` : ''}</nav>
</main>`, structured ? `<script type="application/ld+json">${JSON.stringify(list).replace(/</g, '\\u003c')}</script>` : '');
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
    Object.entries(state.stores).map(([id, store]) => `<li><a href="/store/${esc(id)}/earbuds">Earbuds at ${esc(store.name)}</a></li>`).join('')}${
    Object.entries(state.sellers).map(([id, seller]) => `<li><a href="/shop/${esc(id)}">${esc(seller.name)}</a></li>`).join('')}</ul></main>`)));
  app.get('/shop/:seller', (req, res) => {
    if (!Object.hasOwn(state.sellers, req.params.seller)) return res.status(404).type('html').send(layout('Not found', '<h1>Not found</h1>'));
    return res.type('html').send(productPage(state.product, state.sellers[req.params.seller], req.path));
  });
  app.get('/store/:store/earbuds', (req, res) => {
    if (!Object.hasOwn(state.stores, req.params.store)) return res.status(404).type('html').send(layout('Not found', '<h1>Not found</h1>'));
    return res.type('html').send(categoryPage(req.params.store, state.stores[req.params.store], Math.max(1, Number(req.query.page) || 1)));
  });
  app.get('/store/:store/product/:slug', (req, res) => {
    const store = Object.hasOwn(state.stores, req.params.store) ? state.stores[req.params.store] : null;
    if (!store || !Object.hasOwn(store.products, req.params.slug)) return res.status(404).type('html').send(layout('Not found', '<h1>Not found</h1>'));
    const item = store.products[req.params.slug];
    return res.type('html').send(productPage(
      { name: item.title, sku: `${req.params.store}-${req.params.slug}`, brand: item.title.split(' ')[0], description: `${item.title}, sold by ${store.name}.`, image: `/picture/${req.params.slug}.svg` },
      { name: store.name, price: Number(item.price).toFixed(2), currency: store.currency, inStock: item.inStock, quantity: 5 }, req.path,
    ));
  });
  app.get('/pricing', (_req, res) => res.type('html').send(pricingPage(state.pricing)));
  app.get('/news', (_req, res) => res.type('html').send(newsPage(state.news)));
  // Each product has its own colour, so a gallery of them can be told apart.
  app.get('/picture/:name', (req, res) => {
    const hue = [...req.params.name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);
    const bud = (x, turn) => `<g transform="translate(${x} 150) rotate(${turn})"><rect x="-13" y="0" width="26" height="92" rx="13" fill="hsl(${hue} 32% 34%)"/><circle r="36" fill="hsl(${hue} 34% 42%)"/><circle cx="-9" cy="-9" r="13" fill="hsl(${hue} 40% 66%)"/></g>`;
    res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="hsl(${hue} 30% 92%)"/><rect x="95" y="262" width="210" height="84" rx="40" fill="hsl(${hue} 24% 80%)"/>${bud(150, 14)}${bud(250, -14)}</svg>`);
  });
  app.get('/product.svg', (_req, res) => res.type('image/svg+xml').send(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#e2e8f0"/><path d="M22 54V46a26 26 0 0 1 52 0v8" fill="none" stroke="#334155" stroke-width="6"/><rect x="16" y="50" width="14" height="24" rx="6" fill="#334155"/><rect x="66" y="50" width="14" height="24" rx="6" fill="#334155"/></svg>'
  ));
  return app;
};
