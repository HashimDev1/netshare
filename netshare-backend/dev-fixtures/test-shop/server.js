/** Starts the test shop on 127.0.0.1 only: `npm run fixtures:shop` (port 8099). */
import { createTestShop } from './app.js';

if (process.env.NODE_ENV === 'production') {
  console.error('The test shop is for development only.');
  process.exit(1);
}

const port = Number(process.env.TEST_SHOP_PORT) || 8099;
createTestShop().listen(port, '127.0.0.1', () => {
  console.log(`Test shop: http://127.0.0.1:${port}`);
  console.log(`To let the backend open it, start the backend with CLOUD_FETCH_DEV_ALLOW_HOSTS=127.0.0.1:${port}`);
});
