// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

const ATTEMPTS = 20;
const DELAY_MS = 250;

/**
 * Fetches until the data shows the effect of a command. The backend's query store follows the ledger
 * with a delay, and stale data still offers the command that just succeeded.
 *
 * Resolves to `true` when the data shows the effect. Resolves to `false` when `fetch` resolves to
 * `undefined`, which means that it failed, and after a few seconds without the effect.
 */
export async function refreshUntil<T>(
  fetch: () => Promise<T | undefined>,
  showsEffect: (data: T) => boolean,
): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const data = await fetch();
    if (data === undefined) return false;
    if (showsEffect(data)) return true;
    await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
  }
  return false;
}
