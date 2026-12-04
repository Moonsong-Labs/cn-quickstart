// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { defineConfig } from '@playwright/test';

const baseURL = process.env.M5_APP_URL;
if (!baseURL) {
  throw new Error('Set M5_APP_URL to the isolated TypeScript application URL.');
}

export default defineConfig({
  testDir: './tests',
  testMatch: 'license-management-ts.spec.ts',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL,
    browserName: 'chromium',
    headless: true,
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
  },
});
