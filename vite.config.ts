import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: {
    host: true,
    allowedHosts: ['.trycloudflare.com'],
    watch: {
      ignored: ['**/raw_assets/**', '**/raw.assets/**'],
    },
  },
  test: {
    globals: true,
    environment: 'node',
  },
});
