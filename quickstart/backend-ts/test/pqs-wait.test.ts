// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, mock, test } from 'bun:test';
import { DatabaseError } from 'pg';
import { waitForPqs } from '../integration/fixtures/pqs';
import { SqlState } from '../src/integrations/postgres/sqlstate';

test.each([
  [SqlState.INTERNAL_ERROR, 'unrelated internal error'],
  [SqlState.UNDEFINED_COLUMN, 'column does not exist'],
])('Propagates unexpected PQS errors immediately (%s)', async (code, message) => {
  const error = new DatabaseError(message, 0, 'error');
  error.code = code;
  const check = mock(async () => true).mockRejectedValueOnce(error);

  await expect(waitForPqs('the fixture', check, { retrySchemaErrors: 'standard' })).rejects.toBe(
    error,
  );
  expect(check).toHaveBeenCalledTimes(1);
});

test.each([
  [SqlState.INTERNAL_ERROR, 'cache lookup failed for function 123', 'standard'],
  [SqlState.UNDEFINED_COLUMN, 'column does not exist', 'include-undefined-column'],
] as const)(
  'Retries a recognized PQS schema error (%s)',
  async (code, message, retrySchemaErrors) => {
    const error = new DatabaseError(message, 0, 'error');
    error.code = code;
    const check = mock(async () => true).mockRejectedValueOnce(error);

    await waitForPqs('the fixture', check, { retrySchemaErrors, pollIntervalMs: 1 });
    expect(check).toHaveBeenCalledTimes(2);
  },
);
