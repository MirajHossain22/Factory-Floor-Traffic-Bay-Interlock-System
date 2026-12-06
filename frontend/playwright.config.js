import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './test', workers: 1, timeout: 60000,
  use: { baseURL: 'http://127.0.0.1:43174', headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome', screenshot: 'only-on-failure' },
  webServer: [
    { command: 'node ../backend/src/server.js', url: 'http://127.0.0.1:43100/api/health', env: { PORT: '43100', DB_PATH: ':memory:' }, reuseExistingServer: false },
    { command: 'npm run dev -- --host 127.0.0.1 --port 43174 --strictPort --bypass-lock', url: 'http://127.0.0.1:43174', env: { API_TARGET: 'http://127.0.0.1:43100' }, reuseExistingServer: false },
  ],
});
