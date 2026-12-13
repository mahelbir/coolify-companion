import './tests/setup/env.js';
import {defineConfig, devices} from '@playwright/test';
import {PANEL_URL, SESSION_FILE} from './tests/e2e/stack.js';

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results/e2e',
  globalSetup: './tests/e2e/global-setup.js',
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  timeout: 60000,
  expect: {timeout: 15000},
  use: {
    ...devices['Desktop Chrome'],
    baseURL: PANEL_URL,
    trace: 'retain-on-failure',
  },
  projects: [
    {name: 'session', testMatch: /session\.setup\.js$/},
    {
      name: 'panel',
      testMatch: /\.spec\.js$/,
      dependencies: ['session'],
      use: {storageState: SESSION_FILE},
    },
  ],
});
