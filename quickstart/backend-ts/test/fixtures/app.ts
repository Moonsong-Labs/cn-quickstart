// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { LedgerClient } from '@canton-network/core-ledger-client';
import { Pool } from 'pg';
import { expect, vi } from 'vitest';
import { type AppDependencies, createApp } from '../../src/app.ts';
import { readApplicationConfig } from '../../src/config/application.ts';
import { appDependencies } from './dependencies.ts';
import { login } from './login.ts';

/** Builds a pool whose `query` returns `rows`, so it never opens a connection. */
export function stubPool(rows: readonly object[] = []) {
  const pool = new Pool();
  const query = vi.spyOn(pool, 'query').mockResolvedValue({ rows } as never);
  return { pool, query };
}

/** Builds a ledger connection whose `post` records each submission and returns `response`. */
export function stubLedger(response: unknown) {
  const post = vi.fn(async (_path: string, _body: unknown) => response);
  const client = { post } as unknown as LedgerClient;
  return { ledger: { ...appDependencies.ledger, client }, post };
}

/** Builds the ledger's response to one exercise, with only the fields that the backend reads. */
export function exerciseResponse(contractId: string, choice: string, exerciseResult: unknown) {
  return {
    transaction: {
      updateId: 'exercise-update',
      events: [{ ExercisedEvent: { contractId, choice, nodeId: 0, exerciseResult } }],
    },
  };
}

/** Builds an application in shared-secret mode, with helpers to send requests and open sessions. */
export function sharedSecretApp(providerParty: string, dependencies: Partial<AppDependencies>) {
  const application = readApplicationConfig({
    AUTH_MODE: 'shared-secret',
    APP_PROVIDER_PARTY: providerParty,
  });
  const app = createApp({ ...appDependencies, application, ...dependencies });
  const request = (path: string, init?: RequestInit) =>
    app.handle(new Request(`http://localhost${path}`, init));
  return {
    app,
    request,
    login: (username: string) => login(app, username),
    /** Registers a tenant that has one user, with an administrator's session cookie. */
    async register(cookie: string, username: string, partyId: string) {
      const response = await request('/admin/tenant-registrations', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: username, partyId, users: [username] }),
      });
      expect(response.status).toBe(201);
    },
  };
}
