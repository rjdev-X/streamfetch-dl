import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    pool: 'forks',
    // Unit tests must never reach the real cookie server.
    env: { STREAMFETCH_COOKIES_URL: 'off' },
  },
});
