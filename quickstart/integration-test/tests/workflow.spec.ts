// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from '../fixtures/workflow';
import {
  Button as InstallButton,
  Status as InstallStatus,
} from '../pages/sections/appInstalls.tab';
import {
  Button as LicenseButton,
  Status as LicenseStatus,
} from '../pages/sections/licenses/licenses.tab';

test.describe('AppInstall and Licensing workflow', () => {
  test('Users can see newly added AppInstallRequest', async ({ requestTag, provider, user }) => {
    await provider.installs.goto();
    await provider.installs.assertMatchingRowCountIs(1, provider.installs.findRowBy(requestTag));
    await user.installs.goto();
    await user.installs.assertMatchingRowCountIs(1, user.installs.findRowBy(requestTag));
  });

  test('AppProvider can accept an AppInstallRequest', async ({ requestTag, provider }) => {
    await provider.installs.goto();
    await provider.installs.withRowMatching(requestTag, async () => {
      await provider.installs.assertStatus(InstallStatus.Requested);
      await provider.installs.clickButton(InstallButton.Accept);
      await provider.installs.assertStatus(InstallStatus.Installed);
    });
  });

  test('AppProvider can reject an AppInstallRequest', async ({ requestTag, provider }) => {
    await provider.installs.goto();
    await provider.installs.withRowMatching(requestTag, async () => {
      await provider.installs.assertStatus(InstallStatus.Requested);
      await provider.installs.clickButton(InstallButton.Reject);
      await provider.installs.assertNoMatchingRowExists();
    });
  });

  test('AppProvider can cancel an AppInstall', async ({ requestTag, provider }) => {
    await provider.installs.goto();
    await provider.installs.withRowMatching(requestTag, async () => {
      await provider.installs.assertStatus(InstallStatus.Requested);
      await provider.installs.clickButton(InstallButton.Accept);
      await provider.installs.assertStatus(InstallStatus.Installed);
      await provider.installs.clickButton(InstallButton.CancelInstallation);
      await provider.installs.assertNoMatchingRowExists();
    });
  });

  test('AppUser can see accepted AppInstall', async ({ requestTag, provider, user }) => {
    await provider.installs.goto();
    await provider.installs.withRowMatching(requestTag, async () => {
      await provider.installs.clickButton(InstallButton.Accept);
      await provider.installs.assertStatus(InstallStatus.Installed);
    });
    await user.installs.goto();
    await user.installs.assertMatchingRowCountIs(1, user.installs.findRowBy(requestTag));
  });

  test('AppUser can cancel an AppInstall', async ({ requestTag, provider, user }) => {
    await provider.installs.goto();
    await provider.installs.withRowMatching(requestTag, async () => {
      await provider.installs.clickButton(InstallButton.Accept);
      await provider.installs.assertStatus(InstallStatus.Installed);
    });

    await user.installs.goto();
    await user.installs.withRowMatching(requestTag, async () => {
      await user.installs.clickButton(InstallButton.CancelInstallation);
      await user.installs.assertNoMatchingRowExists();
    });
  });

  test('AppProvider can create licenses', async ({ requestTag, provider }) => {
    await provider.installs.goto();
    await provider.installs.withRowMatching(requestTag, async () => {
      await provider.installs.clickButton(InstallButton.Accept);
      await provider.installs.assertStatus(InstallStatus.Installed);
      await provider.installs.clickButton(InstallButton.CreateLicense);
      await provider.installs.captureLicenseId();
      await provider.installs.assertLicenseCountIs(1);
      await provider.installs.clickButton(InstallButton.CreateLicense);
      await provider.installs.captureLicenseId();
      await provider.installs.assertLicenseCountIs(2);
    });
  });

  test('AppProvider cannot repeat an action before the list shows its effect', async ({
    requestTag,
    provider,
  }) => {
    await provider.installs.goto();
    await provider.installs.withRowMatching(requestTag, async () => {
      await provider.installs.clickButton(InstallButton.Accept);
      await provider.waitForSuccessMessage('Accepted AppInstallRequest');
      await provider.installs.assertLicenseCountIs(0);

      const release = await provider.installs.holdInstallations();
      await provider.installs.submitCommand(InstallButton.CreateLicense);
      // The second read shows that the page saw a stale list and did not accept it.
      await provider.installs.waitForInstallationsRead();
      await provider.installs.waitForInstallationsRead();
      await provider.installs.assertButtonDisabled(InstallButton.CreateLicense);
      await provider.installs.assertButtonDisabled(InstallButton.CancelInstallation);

      await release();
      await provider.installs.captureLicenseId();
      await provider.installs.assertLicenseCountIs(1);
      await provider.installs.clickButton(InstallButton.CreateLicense);
      await provider.installs.assertLicenseCountIs(2);
    });
  });

  test('AppUser can see created licenses', async ({ requestTag, provider, user }) => {
    const licenseIds: string[] = [];
    await provider.installs.goto();
    await provider.installs.withRowMatching(requestTag, async () => {
      await provider.installs.clickButton(InstallButton.Accept);
      await provider.installs.assertStatus(InstallStatus.Installed);
      await provider.installs.clickButton(InstallButton.CreateLicense);
      licenseIds[0] = await provider.installs.captureLicenseId();
      await provider.installs.assertLicenseCountIs(1);
      await provider.installs.clickButton(InstallButton.CreateLicense);
      licenseIds[1] = await provider.installs.captureLicenseId();
      await provider.installs.assertLicenseCountIs(2);
    });

    await user.licenses.goto();
    for (const licenseId of licenseIds) {
      await user.licenses.assertMatchingRowCountIs(1, user.licenses.findRowBy(licenseId));
    }
  });

  test('AppProvider can archive a license', async ({ requestTag, provider }) => {
    const licenseIds: string[] = [];
    await provider.installs.goto();
    await provider.installs.withRowMatching(requestTag, async () => {
      await provider.installs.clickButton(InstallButton.Accept);
      await provider.installs.assertStatus(InstallStatus.Installed);
      await provider.installs.clickButton(InstallButton.CreateLicense);
      licenseIds[0] = await provider.installs.captureLicenseId();
      await provider.installs.assertLicenseCountIs(1);
      await provider.installs.clickButton(InstallButton.CreateLicense);
      licenseIds[1] = await provider.installs.captureLicenseId();
      await provider.installs.assertLicenseCountIs(2);
    });

    await provider.licenses.goto();
    await provider.licenses.withRowMatching(licenseIds[1], async () => {
      await provider.licenses.clickButton(LicenseButton.Archive);
      await provider.licenses.archiveDialog.fillReason('Testing license archival');
      await provider.licenses.archiveDialog.confirm();
      await provider.licenses.assertPanelFocused();
      await provider.waitForSuccessMessage('License archived successfully');
      await provider.licenses.assertNoMatchingRowExists();
    });
  });

  for (const { field, selector } of [
    { field: 'fee', selector: '#renew-fee' },
    { field: 'extension', selector: '#renew-extension' },
    { field: 'settlement duration', selector: '#renew-settle' },
  ]) {
    test(`AppProvider cannot issue a renewal with zero ${field}`, async ({
      requestTag,
      provider,
    }) => {
      const installs = provider.installs;
      await installs.goto();
      let licenseId!: string;
      await installs.withRowMatching(requestTag, async () => {
        await installs.clickButton(InstallButton.Accept);
        await installs.assertStatus(InstallStatus.Installed);
        await installs.clickButton(InstallButton.CreateLicense);
        licenseId = await installs.captureLicenseId();
      });

      const licenses = provider.licenses;
      await licenses.goto();
      await licenses.withRowMatching(licenseId, async () => {
        const submit = licenses.button(LicenseButton.RequestPayment);
        await expect(submit).toBeEnabled();

        await licenses.clickButton(LicenseButton.EditTerms);
        const input = licenses.page.locator(selector);
        const validValue = await input.inputValue();
        await input.fill('0');
        await expect(input).toHaveValue('0');
        await expect(submit).toBeDisabled({ timeout: 2_000 });

        await input.fill(validValue);
        await expect(submit).toBeEnabled();
      });
    });
  }

  test('Full License Lifecycle should pass', async ({
    requestTag,
    keycloak,
    provider,
    user,
    appUserSetup,
  }) => {
    let licenseId!: string;
    await test.step('AppProvider can accept AppInstallRequest and create License', async () => {
      await provider.installs.goto();
      await provider.installs.withRowMatching(requestTag, async () => {
        await provider.installs.clickButton(InstallButton.Accept);
        await provider.installs.assertStatus(InstallStatus.Installed);
        await provider.installs.clickButton(InstallButton.CreateLicense);
        licenseId = await provider.installs.captureLicenseId();
      });
    });

    await test.step('AppProvider can create License Renewal', async () => {
      const licenses = provider.licenses;
      await licenses.goto();
      await licenses.withRowMatching(licenseId, async () => {
        await licenses.assertStatus(LicenseStatus.PaymentNotRequested);
        await licenses.clickButton(LicenseButton.RequestPayment);
        await provider.waitForSuccessMessage('Payment requested');
      });
    });

    await test.step('Onboard AppUser and tap some funds to wallet', async () => {
      await user.wallet.onboardWalletUser(keycloak, appUserSetup.userId, appUserSetup.partyId);
      await user.wallet.login();
      await user.wallet.tap(1000);
    });

    let renewalRequestId!: string;
    await test.step('AppUser can pay License Renewal through wallet', async () => {
      const licenses = user.licenses;
      await licenses.goto();
      await licenses.withRowMatching(licenseId, async () => {
        await licenses.assertStatus(LicenseStatus.PaymentDue);
        renewalRequestId = await licenses.getRequestId();
        const wallet = await licenses.pay();
        await wallet.waitForURL(/.*wallet.localhost.*allocations/);
        await wallet.acceptAllocationRequest(
          100,
          'Renewal of license #1 for 30 days',
          renewalRequestId,
        );
        await licenses.assertStatus(LicenseStatus.Paid);
      });
    });

    await test.step('AppProvider can complete License Renewal', async () => {
      const licenses = provider.licenses;
      const original = (await licenses.list()).find((license) => license.contractId === licenseId);
      if (!original) throw new Error('Original license is missing');
      let replacementId!: string;
      await licenses.withRowMatching(licenseId, async () => {
        expect(await licenses.getRequestId()).toBe(renewalRequestId);
        replacementId = await licenses.completeRenewal();
        await provider.waitForSuccessMessage('License renewal completed successfully');
        // The panel follows the license to its new contract.
        await licenses.assertStatus(LicenseStatus.Active, replacementId);
      });
      expect(replacementId).not.toBe(licenseId);
      await expect
        .poll(async () => {
          const active = (await licenses.list()).filter(
            (license) => license.uuid === original.uuid,
          );
          return active.map((license) => ({
            id: license.contractId,
            extended: Date.parse(license.expiresAt) > Date.parse(original.expiresAt),
            pending: license.renewalRequests.some(
              (request) => request.requestId === renewalRequestId,
            ),
          }));
        })
        .toEqual([{ id: replacementId, extended: true, pending: false }]);
    });

    await test.step('AppProvider sees each licensing step on the Rewards page', async () => {
      /** The Rewards page, opened as the App Provider. */
      const rewards = provider.rewards;
      await rewards.goto();
      // Only the TypeScript backend serves rewards. CI sets BACKEND for each backend's job.
      if (process.env.BACKEND !== 'ts') {
        await rewards.assertNeedsTypeScriptBackend();
        return;
      }
      await rewards.assertStep('Accept install request', 'Submitted');
      await rewards.assertStep('Create license', 'Submitted');
      await rewards.assertStep('Request license renewal', 'Submitted');
      await rewards.assertStep('Pay for license renewal', 'Observed');
      await rewards.assertStep('Complete license renewal', 'Submitted');
    });
  });
});
