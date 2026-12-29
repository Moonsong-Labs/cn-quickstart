// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { APIRequestContext } from '@playwright/test';

/** The App User's party on its own node, with a token that can act as the party. */
export interface AppUser {
  party: string;
  ledgerUrl: string;
  token: string;
}

/** Logs in as the App User of the running LocalNet. The token is valid for a few minutes. */
export async function logIn(request: APIRequestContext): Promise<AppUser> {
  const response = await request.post(
    `${requiredEnv('KEYCLOAK_BASE_URL')}/realms/AppUser/protocol/openid-connect/token`,
    {
      // The node accepts only tokens that Keycloak issues under this name.
      headers: { Host: 'keycloak.localhost' },
      form: {
        grant_type: 'password',
        scope: 'openid',
        client_id: requiredEnv('AUTH_APP_USER_AUTO_CONFIG_CLIENT_ID'),
        username: requiredEnv('AUTH_APP_USER_WALLET_ADMIN_USER_NAME'),
        password: requiredEnv('AUTH_APP_USER_WALLET_ADMIN_USER_PASSWORD'),
      },
    },
  );
  if (!response.ok()) throw new Error(`The login failed: ${await response.text()}`);
  const { access_token: token } = await response.json();
  return {
    party: requiredEnv('APP_USER_PARTY'),
    ledgerUrl: `http://localhost:2${requiredEnv('PARTICIPANT_JSON_API_PORT_SUFFIX')}`,
    token,
  };
}

/** Gives the App User test coins. Only LocalNet and DevNet allow this. */
export async function tapCoins({ token }: AppUser, amount: string): Promise<void> {
  const validatorUrl = `http://localhost:2${requiredEnv('VALIDATOR_ADMIN_API_PORT_SUFFIX')}`;
  await readJson(
    await fetch(`${validatorUrl}/api/validator/v0/wallet/tap`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount }),
    }),
  );
}

/** Returns the body of a successful response. Otherwise throws the server's answer. */
export async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.url} returned HTTP ${response.status}: ${text}`);
  return JSON.parse(text) as T;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}
