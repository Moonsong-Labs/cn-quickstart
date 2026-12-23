import { expect, test } from 'vitest';
import { readApplicationConfig } from '../src/config/application.ts';
import { AuthMode } from '../src/config/auth-mode.ts';

test('Reads and trims the App Provider party independently of Ledger API settings', () => {
  expect(readApplicationConfig({ APP_PROVIDER_PARTY: ' provider::test ' })).toEqual({
    authMode: AuthMode.SharedSecret,
    appProvider: {
      tenantId: 'AppProvider',
      internal: true,
      partyId: 'provider::test',
      users: ['app-provider'],
    },
  });
});

test('Requires an App Provider party when loading Quickstart application settings', () => {
  for (const party of [undefined, '', '   ']) {
    expect(() => readApplicationConfig({ APP_PROVIDER_PARTY: party })).toThrow(
      'APP_PROVIDER_PARTY is required for the Quickstart application',
    );
  }
});

test('Enables the OIDC test profile only through TEST_MODE', () => {
  const env = {
    AUTH_MODE: AuthMode.OAuth2,
    APP_PROVIDER_PARTY: 'provider::test',
    AUTH_APP_PROVIDER_ISSUER_URL: 'https://issuer.example.com',
    AUTH_APP_PROVIDER_BACKEND_OIDC_CLIENT_ID: 'backend-oidc',
    SPRING_PROFILES_ACTIVE: 'oauth2,test',
  };
  expect(readApplicationConfig({ ...env, TEST_MODE: 'off' }).oidc?.testProfile).toBe(false);
  expect(readApplicationConfig({ ...env, TEST_MODE: 'on' }).oidc?.testProfile).toBe(true);
});
