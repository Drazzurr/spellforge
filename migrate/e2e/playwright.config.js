'use strict';
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '*.spec.js',
  timeout: 120000,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173',
    // The live app's service worker would fetch Card Conjurer from the internet; the
    // storage being tested doesn't need it.
    serviceWorkers: 'block',
    acceptDownloads: true,
  },
  webServer: { command: 'node server.js', cwd: __dirname, url: 'http://localhost:4173/test/check.html', reuseExistingServer: false, timeout: 60000 },
});
