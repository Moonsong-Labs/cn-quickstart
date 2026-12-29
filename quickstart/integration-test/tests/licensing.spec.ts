// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, type Locator, test } from '@playwright/test';
import { logIn, tapCoins } from '../utils/appUser';
import { addTestWallet, TEST_WALLET } from '../utils/testWallet';

const LICENSE_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

test('a user buys and renews a license with only a wallet', async ({ context, page, request }) => {
  const user = await logIn(request);
  await tapCoins(user, '1000.0');
  await addTestWallet(context, user);

  await page.goto('/');
  const walletPicker = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await (await walletPicker).getByText(TEST_WALLET).click();
  await expect(page.getByText(user.party)).toBeVisible();

  const buy = page.getByRole('button', { name: 'Buy for 100 Amulet' });
  await expect(buy).toBeEnabled();
  const licenses = page.locator('tbody tr');
  const idsBefore = await readIds(licenses);
  await buy.click();
  await expect(page.getByRole('alert')).toContainText('You bought a license.');
  await expect(licenses).toHaveCount(idsBefore.length + 1);

  const id = (await readIds(licenses)).find((it) => !idsBefore.includes(it));
  const license = licenses.filter({ hasText: id });
  await expect(license).toContainText('Active');
  const boughtUntil = await readExpiry(license);

  await license.getByRole('button', { name: 'Renew for 100 Amulet' }).click();
  await expect(page.getByRole('alert')).toContainText('You renewed the license for 30 days.');
  await expect(licenses).toHaveCount(idsBefore.length + 1);
  expect((await readExpiry(license)) - boughtUntil).toBe(LICENSE_PERIOD_MS);
});

function readIds(licenses: Locator): Promise<string[]> {
  return licenses.locator('td:first-child').allInnerTexts();
}

async function readExpiry(license: Locator): Promise<number> {
  return Date.parse(await license.getByRole('cell').nth(2).innerText());
}
