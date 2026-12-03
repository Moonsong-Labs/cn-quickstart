// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { test } from '../fixtures/workflow';
import { Button as TenantButton } from '../pages/sections/tenants.tab';
import { WALLET_URL } from './global.ts';

/** Second OIDC issuer available from LocalNet Keycloak. */
const APP_USER_ISSUER = 'http://keycloak.localhost:8082/realms/AppUser';

test.describe('Tenant Registrations (E2E)', () => {
  test.beforeEach(async ({ provider }) => {
    await provider.tenants.stubConfirmAlwaysTrue();
  });

  test('Create tenant (happy path) -> success toast & row appears', async ({ provider }) => {
    const tenantId = `e2e-tenant-${Date.now()}`;
    const partyId = `party-${Math.floor(Math.random() * 1e6)}`;
    const walletUrl = WALLET_URL;

    await provider.tenants.goto();
    await provider.tenants.fillCommon({ tenantId, partyId, walletUrl });
    await provider.tenants.fillSecuritySection({});
    await provider.tenants.clickSubmit();
    await provider.waitForSuccessMessage('Tenant registration created');
    await provider.tenants.withRowMatching(tenantId, async () => {
      await provider.tenants.assertMatchingRowCountIs(1);
    });
    await provider.tenants.assertSubmitEnabled();
  });

  test('409 conflict, ClientId-IssuerUrl combination should be unique -> shows reason', async ({
    provider,
  }) => {
    const tenantId = `e2e-tenant-400-${Date.now()}`;
    const partyId = `party-${Math.floor(Math.random() * 1e6)}`;
    const walletUrl = 'http://wallet.localhost:2000/';
    const clientId = `client-${Date.now()}`;

    await provider.tenants.goto();
    // First creation (should succeed)
    await provider.tenants.fillCommon({ tenantId, partyId, walletUrl });
    await provider.tenants.fillSecuritySection({ clientId: clientId });
    await provider.tenants.clickSubmit();
    await provider.waitForSuccessMessage('Tenant registration created');
    await provider.tenants.withRowMatching(tenantId, async () => {
      await provider.tenants.assertMatchingRowCountIs(1);
    });
    // Second creation with the same ClientId-IssuerUrl combination (should trigger 409)
    const tenantId2 = `e2e-tenant-400-2-${Date.now()}`;
    const partyId2 = `party-2-${Math.floor(Math.random() * 1e6)}`;

    await provider.tenants.fillCommon({ tenantId: tenantId2, partyId: partyId2, walletUrl });
    await provider.tenants.fillSecuritySection({ clientId: clientId });
    await provider.tenants.clickSubmit();
    await provider.tenants.assertErrorVisible(/ClientId-IssuerUrl combination already exists/i);
    // Cleanup: delete the first-created
    // Find the row for tenantId and click its Delete button (disabled if internal)
    await provider.tenants.withRowMatching(tenantId, async () => {
      await provider.tenants.clickButton(TenantButton.Delete);
      await provider.waitForSuccessMessage('Tenant registration deleted');
      await provider.tenants.assertNoMatchingRowExists();
    });
  });

  test('two tenants that share a client id both appear and remain after reload', async ({
    provider,
  }) => {
    /** Chooses OAuth fields or local users for the auth mode this run started with. */
    const authMode = await provider.tenants.getAuthMode();
    /** Keeps tenant ids, local users, and the shared client id unique for this run. */
    const stamp = Date.now();
    /** Client id used by both OIDC tenants. Shared-secret mode does not display it. */
    const clientId = `shared-client-${stamp}`;
    /** First tenant. In OIDC mode it uses the AppProvider issuer. */
    const first = {
      tenantId: `e2e-tenant-a-${stamp}`,
      partyId: `party-a-${stamp}`,
      walletUrl: WALLET_URL,
    };
    /** Second tenant. In OIDC mode it reuses the client id on the AppUser issuer. */
    const second = {
      tenantId: `e2e-tenant-b-${stamp}`,
      partyId: `party-b-${stamp}`,
      walletUrl: WALLET_URL,
    };

    await provider.tenants.goto();
    await provider.tenants.fillCommon(first);
    if (authMode === 'oauth2') {
      await provider.tenants.fillOAuth2({ clientId });
    } else {
      await provider.tenants.fillSharedSecret({ users: `alice-${stamp}` });
    }
    await provider.tenants.clickSubmit();
    await provider.waitForSuccessMessage('Tenant registration created');

    await provider.tenants.fillCommon(second);
    if (authMode === 'oauth2') {
      // The second tenant reuses the client id on the AppUser issuer.
      await provider.tenants.fillOAuth2({ clientId, issuerUrl: APP_USER_ISSUER });
    } else {
      await provider.tenants.fillSharedSecret({ users: `bob-${stamp}` });
    }
    await provider.tenants.clickSubmit();
    await provider.waitForSuccessMessage('Tenant registration created');
    await provider.tenants.withRowMatching(first.tenantId, async () => {
      await provider.tenants.assertMatchingRowCountIs(1);
    });
    await provider.tenants.withRowMatching(second.tenantId, async () => {
      await provider.tenants.assertMatchingRowCountIs(1);
    });

    await provider.tenants.goto();
    await provider.tenants.withRowMatching(first.tenantId, async () => {
      await provider.tenants.assertMatchingRowCountIs(1);
    });
    await provider.tenants.withRowMatching(second.tenantId, async () => {
      await provider.tenants.assertMatchingRowCountIs(1);
    });

    /** Removes both tenants so later tests start from the same directory. */
    for (const tenantId of [second.tenantId, first.tenantId]) {
      await provider.tenants.withRowMatching(tenantId, async () => {
        await provider.tenants.clickButton(TenantButton.Delete);
        await provider.waitForSuccessMessage('Tenant registration deleted');
        await provider.tenants.assertNoMatchingRowExists();
      });
    }
  });

  test('409 conflict on duplicate tenantId -> shows reason + delete confirmation flow', async ({
    provider,
  }) => {
    await provider.tenants.getAuthMode();
    const tenantId = `e2e-tenant-dup-${Date.now()}`;
    const partyId = `party-${Math.floor(Math.random() * 1e6)}`;
    const walletUrl = WALLET_URL;

    await provider.tenants.goto();
    // First creation (should succeed)
    await provider.tenants.fillCommon({ tenantId, partyId, walletUrl });
    await provider.tenants.fillSecuritySection({});
    await provider.tenants.clickSubmit();
    await provider.waitForSuccessMessage('Tenant registration created');
    await provider.tenants.withRowMatching(tenantId, async () => {
      await provider.tenants.assertMatchingRowCountIs(1);
    });
    // Second creation with the same tenantId (should trigger 409)
    await provider.tenants.fillCommon({
      tenantId,
      partyId: `party-${Math.floor(Math.random() * 1e6)}`,
      walletUrl,
    });
    await provider.tenants.fillSecuritySection({});
    await provider.tenants.clickSubmit();
    await provider.tenants.assertErrorVisible(/TenantId already exists/i);
    // Cleanup: delete the first-created
    // Find the row for tenantId and click its Delete button (disabled if internal)
    await provider.tenants.withRowMatching(tenantId, async () => {
      await provider.tenants.clickButton(TenantButton.Delete);
      await provider.waitForSuccessMessage('Tenant registration deleted');
      await provider.tenants.assertNoMatchingRowExists();
    });
  });
});
