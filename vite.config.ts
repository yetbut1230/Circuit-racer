import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: {
    host: true,
    allowedHosts: ['.trycloudflare.com'],
  },
  test: {
    globals: true,
    environment: 'node',
  },
});
