import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    testTimeout: 60000,
    hookTimeout: 60000,
    fileParallelism: false,
    setupFiles: ['./tests/vitest.setup.js'],
    sequence: {
      setupFiles: 'list',
    },
  },
});
