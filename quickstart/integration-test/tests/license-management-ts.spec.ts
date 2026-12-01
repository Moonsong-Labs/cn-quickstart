// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { type BrowserContext, expect, test } from '@playwright/test';
import type { License } from '../../frontend/src/openapi';
import { formatDateTime } from '../../frontend/src/utils/format';
import QS from '../pages/qs.page';
import {
  Button as InstallButton,
  Status as InstallStatus,
} from '../pages/sections/appInstalls.tab';
import { Button as ArchiveModalButton } from '../pages/sections/licenses/archive.modal';
import { Button as LicenseButton } from '../pages/sections/licenses/licenses.tab';

const { M5_REQUEST_TAG: requestTag, M5_FIXTURE_CONTAINER: fixtureContainer } = process.env;
if (!requestTag || !fixtureContainer) throw new Error('Missing LocalNet browser fixture settings');
const fixture = { container: fixtureContainer, requestTag };
const renewalDescription = 'M5 browser renewal';
const exec = promisify(execFile);

async function signIn(context: BrowserContext, username: 'app-provider' | 'app-user') {
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'User:' }).fill(username);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/');
  return page;
}

test('creates, lists and archives a license through the TypeScript backend', async ({
  browser,
  baseURL,
}) => {
  const providerContext = await browser.newContext({ baseURL });
  const userContext = await browser.newContext({ baseURL });
  try {
    const providerPage = await signIn(providerContext, 'app-provider');
    const userPage = await signIn(userContext, 'app-user');
    const provider = new QS(providerPage);
    const user = new QS(userPage);

    await providerPage.goto('/app-installs');
    let licenseId = '';
    await provider.installs.withRowMatching(fixture.requestTag, async () => {
      await provider.installs.assertStatus(InstallStatus.Requested);
      await provider.installs.clickButton(InstallButton.Accept);
      await provider.installs.assertStatus(InstallStatus.Installed);
      await provider.installs.clickButton(InstallButton.CreateLicense);
      licenseId = await provider.installs.captureLicenseId();
      await provider.installs.assertLicenseCountIs(1);
    });

    await userPage.goto('/licenses');
    const userLicense = user.licenses.findRowBy(licenseId);
    await expect(userLicense.getByRole('cell', { name: 'EXPIRED', exact: true })).toBeVisible();

    // Seed on the ledger so this browser check needs only the license management API.
    await exec(
      'docker',
      [
        'exec',
        fixture.container,
        'bun',
        '--no-env-file',
        '/workspace/quickstart/backend-ts/integration/frontend-fixtures.ts',
        'renewal',
        licenseId,
      ],
      { timeout: 25_000 },
    );
    await user.licenses.clickButton(LicenseButton.Renewals, userLicense);
    const renewals = userPage.getByRole('dialog', { name: 'License Renewal Requests' });
    const renewalRow = renewals.getByRole('row').filter({ hasText: renewalDescription });
    await expect(renewalRow.getByText('AWAITING_ACCEPTANCE')).toBeVisible();
    await expect(renewalRow.getByRole('cell', { name: '1.25', exact: true })).toBeVisible();

    const list = await userContext.request.get('/api/licenses');
    expect(list.ok()).toBe(true);
    const license = ((await list.json()) as License[]).find(
      ({ contractId }) => contractId === licenseId,
    );
    expect(license).toMatchObject({
      isExpired: true,
      licenseNum: 1,
      params: { meta: { data: {} } },
    });
    const renewal = license?.renewalRequests?.find(
      ({ description }) => description === renewalDescription,
    );
    if (!renewal) throw new Error('The listed license does not contain the seeded renewal');
    expect(renewal).toMatchObject({
      settleDeadlinePassed: false,
      licenseExtensionDuration: '1 days',
    });
    expect(renewal.allocationCid).toBeUndefined();
    await expect(renewalRow.getByRole('cell', { name: '1 days', exact: true })).toBeVisible();
    const deadline = await userPage.evaluate(formatDateTime, renewal.settleBefore);
    await expect(renewalRow.getByRole('cell', { name: deadline, exact: true })).toBeVisible();
    await userPage.keyboard.press('Escape');

    await providerPage.goto('/licenses');
    const providerLicense = provider.licenses.findRowBy(licenseId);
    await provider.licenses.clickButton(LicenseButton.Archive, providerLicense);
    const archiveModal = provider.licenses.archiveModal;
    await archiveModal.fillDescription('M5 browser archive');
    await archiveModal.clickButton(ArchiveModalButton.Archive);
    await provider.waitForSuccessMessage('License archived successfully');
    await provider.licenses.assertNoMatchingRowExists(providerLicense);
    await user.licenses.assertNoMatchingRowExists(userLicense);
  } finally {
    await Promise.all([providerContext.close(), userContext.close()]);
  }
});
