// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseError } from 'pg';
import { SqlState } from '../../src/integrations/postgres/sqlstate.ts';

interface PqsWaitOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  retrySchemaErrors?: 'standard' | 'include-undefined-column';
}

function isTransientSchemaError(error: DatabaseError, includeUndefinedColumn: boolean) {
  if (error.code === SqlState.UNDEFINED_TABLE || error.code === SqlState.UNDEFINED_FUNCTION)
    return true;
  if (includeUndefinedColumn && error.code === SqlState.UNDEFINED_COLUMN) return true;
  // PQS can replace active() while PostgreSQL is planning the lookup.
  return (
    error.code === SqlState.INTERNAL_ERROR &&
    /^cache lookup failed for function \d+$/.test(error.message)
  );
}

/** Polls for a ledger transition in PQS, with optional retries during schema setup. */
export async function waitForPqs(
  description: string,
  check: () => Promise<boolean>,
  { timeoutMs = 30_000, pollIntervalMs = 250, retrySchemaErrors }: PqsWaitOptions = {},
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      if (
        !retrySchemaErrors ||
        !(error instanceof DatabaseError) ||
        !isTransientSchemaError(error, retrySchemaErrors === 'include-undefined-column')
      )
        throw error;
    }
    await sleep(pollIntervalMs);
  }
  throw new Error(`PQS did not index ${description} within ${timeoutMs} ms`);
}
