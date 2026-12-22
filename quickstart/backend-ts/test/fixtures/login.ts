// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect } from 'vitest';
import type { createApp } from '../../src/app.ts';

/** Logs in to an application in shared-secret mode and returns the session cookie. */
export async function login(app: Pick<ReturnType<typeof createApp>, 'handle'>, username: string) {
  const response = await app.handle(
    new Request('http://localhost/login', {
      method: 'POST',
      body: new URLSearchParams({ username }),
    }),
  );
  expect(response.status).toBe(302);
  const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
  expect(cookie).toMatch(/^JSESSIONID=/);
  return cookie;
}
