// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { AxiosError, type AxiosResponse } from 'axios';
import { expect, test } from 'vitest';
import { withRetryCommandId } from '../src/utils/retryCommandId';

/** Builds the error axios throws for this status, or for a lost connection when it is undefined. */
function failure(status?: number, headers: Record<string, string> = {}) {
  const response = status === undefined ? undefined : ({ status, headers } as AxiosResponse);
  return new AxiosError('failed', undefined, undefined, undefined, response);
}

/** Submits twice for one license, failing the first time, and returns both command IDs. */
async function retryAfter(error: unknown) {
  const pending = new Map<string, string>();
  const ids: string[] = [];
  const first = withRetryCommandId(pending, 'license', async (id) => {
    ids.push(id);
    throw error;
  });
  await expect(first).rejects.toBe(error);
  await withRetryCommandId(pending, 'license', async (id) => ids.push(id));
  expect(pending.size).toBe(0);
  return ids;
}

test.each([
  ['a lost connection', failure()],
  ['a 502', failure(502)],
  ['a 504', failure(504)],
  ['a command in progress', failure(409, { 'retry-after': '5' })],
])('reuses the command ID after %s', async (_label, error) => {
  const [first, second] = await retryAfter(error);
  expect(second).toBe(first);
});

test.each([
  ['a final duplicate', failure(409)],
  ['a bad request', failure(400)],
  ['a server error', failure(500)],
  ['a failure before sending', new Error('no client')],
])('uses a new command ID after %s', async (_label, error) => {
  const [first, second] = await retryAfter(error);
  expect(second).not.toBe(first);
});

test('keeps licenses separate and starts over after a success', async () => {
  const pending = new Map([['other', 'other-id']]);
  const submit = async (id: string) => id;
  const first = await withRetryCommandId(pending, 'license', submit);
  expect(await withRetryCommandId(pending, 'license', submit)).not.toBe(first);
  expect(await withRetryCommandId(pending, 'other', submit)).toBe('other-id');
});
