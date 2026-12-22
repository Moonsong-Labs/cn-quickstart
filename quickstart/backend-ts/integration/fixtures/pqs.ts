// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseError, type Pool } from 'pg';

const POLL_INTERVAL_MS = 250;

/**
 * Polls until the check returns a truthy value, and returns that value. Also retries after a database error, because
 * PQS creates its tables and functions while the first tests run. A timeout error has the last one as its cause.
 */
export async function waitForPqs<T>(
  description: string,
  check: () => Promise<T | false | undefined>,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let cause: unknown;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      if (!(error instanceof DatabaseError)) throw error;
      cause = error;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`PQS did not index ${description} within ${timeoutMs} ms`, { cause });
}

/** Counts the contracts that PQS lists as active, also before it has indexed their templates. */
export async function countActive(pqs: Pool, contractIds: string[]) {
  // An active contract may also appear through one or more interface views.
  const { rows } = await pqs.query(
    'SELECT DISTINCT contract_id FROM active() WHERE contract_id = ANY($1::text[])',
    [contractIds],
  );
  return rows.length;
}

/** Waits until PQS lists every contract as active. */
export async function waitForActive(pqs: Pool, contractIds: string[], timeoutMs?: number) {
  await waitForPqs(
    `active contracts ${contractIds.join(', ')}`,
    async () => (await countActive(pqs, contractIds)) === contractIds.length,
    timeoutMs,
  );
}
